// The pace of a reply being written, and what of it shows. New text is
// parsed and laid out when it arrives, a few times a second; between
// arrivals a display link only moves the front of the reveal (ProseInk)
// over lines already drawn. The old way (Reveal) cut the text shorter or
// longer 30 times a second, and each cut was parsed, built and measured
// again, on the thread that scrolls.

import SwiftUI
import UIKit

/// How fast the reveal goes: what is pending is spread over the time until
/// the next text is due, so the front moves at an even speed and neither
/// stops between two arrivals nor falls behind.
struct ProsePace {
    /// Seconds between arrivals, averaged.
    private(set) var gap = 0.25
    /// Units a second, eased so a burst never reads as a jump.
    private(set) var rate = 0.0
    private var last: Double?
    private var due = 0.0

    static let least = 30.0
    static let ease = 0.08
    /// A whole reply, or the end of one, is out within this.
    static let catchUp = 0.35

    mutating func arrived(at now: Double) {
        if let last {
            // A pause of the model's is not its rhythm.
            let d = min(now - last, 0.6)
            gap += (d - gap) * 0.25
        }
        last = now
        due = now + min(max(gap, 0.15), 0.6)
    }

    /// Nothing more is coming.
    mutating func finish(at now: Double) { due = min(due, now + Self.catchUp) }

    /// How far the front goes in `dt`, with `pending` left before it.
    mutating func step(_ dt: Double, at now: Double, pending: Double) -> Double {
        guard pending > 0 else {
            rate *= exp(-dt / Self.ease)
            return 0
        }
        let target = max(Self.least, pending / max(due - now, Self.ease))
        rate += (target - rate) * (1 - exp(-dt / Self.ease))
        return min(pending, rate * dt)
    }
}

/// A prose block drawn by us while it is written.
@MainActor @Observable
final class ProseLive {
    @ObservationIgnored private(set) var doc: ProseDoc
    @ObservationIgnored var ink: ProseInk
    @ObservationIgnored private(set) var layout: ProseLayout?
    @ObservationIgnored private var metrics: ProseMetrics
    @ObservationIgnored private var scale: CGFloat = 3
    @ObservationIgnored weak var view: ProseUIView?
    /// The height as last told to SwiftUI. A change of it is the only thing
    /// a frame of the reveal asks SwiftUI to look at.
    private(set) var height: CGFloat = 0
    /// Counts the texts it has had.
    private(set) var version = 0

    /// Sites whose icons are on their way.
    @ObservationIgnored private var asked: Set<String> = []

    init(_ doc: ProseDoc, metrics: ProseMetrics, front: Double, growing: String? = nil) {
        self.doc = doc
        self.metrics = metrics
        ink = ProseInk(front: front)
        icons(but: growing)
    }

    /// Asks for the icons there are none of yet, but for the site whose name
    /// may not be all here.
    private func icons(but growing: String?) {
        for site in doc.sites where site != growing && Favicons.shared.cached(site) == nil && asked.insert(site).inserted {
            Task { [weak self] in
                _ = await Favicons.shared.glyph(for: site)
                self?.view?.came(site)
            }
        }
    }

    func set(_ doc: ProseDoc, metrics: ProseMetrics, growing: String? = nil) {
        self.doc = doc
        self.metrics = metrics
        icons(but: growing)
        if let l = layout { layout = ProseLayout(doc, width: l.width, metrics: metrics, scale: scale, last: metrics.size == l.metrics.size ? l : nil) }
        version += 1
        draw()
    }

    /// The layout at `width`, made if there is none.
    func fit(_ width: CGFloat, scale: CGFloat) -> CGFloat {
        if layout?.width != width || self.scale != scale {
            self.scale = scale
            layout = ProseLayout(doc, width: width, metrics: metrics, scale: scale)
        }
        return layout?.height(at: ink.front) ?? 0
    }

    func draw() {
        guard let layout else { return }
        let h = layout.height(at: ink.front)
        if h != height { height = h }
        view?.show(layout, ink)
    }
}

/// A reply on its way out: which block the front is in, how each shows.
@MainActor @Observable
final class ProseFlow {
    enum Show: Equatable {
        /// Written: MarkdownUI's own, as every reply that stands.
        case done
        /// The part written of a block we do not draw ourselves (code, a
        /// table, a picture), with its last `tail` characters fading.
        case cut(String, tail: Double)
        case live(ProseLive)

        static func == (a: Show, b: Show) -> Bool {
            switch (a, b) {
            case (.done, .done): true
            case (.cut(let x, let s), .cut(let y, let t)): s == t && x == y
            case (.live(let x), .live(let y)): x === y
            default: false
            }
        }
    }

    struct Row: Identifiable, Equatable {
        let block: MarkdownBlock
        let show: Show
        /// The front has gone on to the next: nothing more is written here,
        /// though its last words may still be coming up. What goes under a
        /// block that stands (the translate mark) comes with the next one,
        /// which it would push down if it came later.
        var written = false
        var id: Int { block.id }

        /// The block as it stands now.
        var shown: MarkdownBlock {
            if case .cut(let text, _) = show { MarkdownBlock(id: block.id, text: text, kind: block.kind) } else { block }
        }
        var tail: Double { if case .cut(_, let tail) = show { tail } else { 0 } }
        var prose: ProseLive? { if case .live(let live) = show { live } else { nil } }
    }

    /// It has had a text.
    var started: Bool { text != nil }
    /// The blocks out so far.
    private(set) var rows: [Row] = []
    /// All of it is out and nothing more comes.
    private(set) var settled = false

    @ObservationIgnored private var text: String?
    @ObservationIgnored private var streaming = false
    @ObservationIgnored private var native = true
    @ObservationIgnored private var typeSize = DynamicTypeSize.large
    @ObservationIgnored private var blocks: [MarkdownBlock] = []
    /// Characters in each block's source: its size until it is entered.
    @ObservationIgnored private var sizes: [Double] = []
    @ObservationIgnored private var pace = ProsePace()
    /// The block the front is in, and its front when we do not draw it.
    @ObservationIgnored private var at = 0
    @ObservationIgnored private var cut = ProseInk()
    @ObservationIgnored private var lives: [Int: ProseLive] = [:]
    /// What a block passed at once took over the pace, paid back before the
    /// front moves again.
    @ObservationIgnored private var owed = 0.0
    @ObservationIgnored private var idleFor = 0.0
    @ObservationIgnored private var cutAt = 0.0
    /// The text ends in the middle of a link, which waits for the rest.
    @ObservationIgnored private var held = false
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var visible = false
    @ObservationIgnored private var ticked = 0.0

    /// iOS versions whose SwiftUI text was checked line by line against
    /// ProseLayout (ProseParityTests).
    static let enabled: Bool = {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["BINY_DEV_STREAM_TEXT"] { return s != "old" }
        #endif
        if #available(iOS 26, *) { return true }
        return false
    }()

    private static func now() -> Double { CACurrentMediaTime() }

    // MARK: text

    /// The reply as it is now. `whole`: what is there on the first call
    /// stands at once, and only what comes after flows.
    func set(_ new: String, streaming: Bool, whole: Bool, native: Bool, typeSize: DynamicTypeSize, now: Double = ProseFlow.now()) {
        let first = text == nil
        guard first || new != text || streaming != self.streaming || native != self.native || typeSize != self.typeSize else { return }
        let look = native != self.native || typeSize != self.typeSize
        self.native = native
        self.typeSize = typeSize
        if self.streaming, !streaming { pace.finish(at: now) }
        self.streaming = streaming
        if first || new != text || look || (held && !streaming) { take(new, now: now) }
        if first, whole {
            jump()
        } else if !streaming {
            pace.finish(at: now)
        }
        publish(now)
        run()
    }

    private func take(_ new: String, now: Double) {
        if new != text { pace.arrived(at: now); settled = false }
        text = new
        let old = blocks, oldSizes = sizes
        // Where the front is, in characters of the block's source.
        let done = fraction * (sizes.indices.contains(at) ? sizes[at] : 0)
        blocks = MarkdownCache.blocks(new, streaming: true)
        sizes = blocks.enumerated().map { i, b in i < old.count && old[i].text.utf8.count == b.text.utf8.count && old[i].text == b.text ? oldSizes[i] : Double(b.text.count) }
        guard !blocks.isEmpty else {
            at = 0
            cut = ProseInk()
            lives = [:]
            return
        }
        guard !old.isEmpty else { return enter(0, front: 0) }
        // Blocks ran together, or went: the front stays where it was in
        // the source.
        if at >= blocks.count {
            let out = oldSizes[..<at].reduce(0, +) + done
            at = blocks.count - 1
            lives = lives.filter { $0.key < at }
            enter(at, front: min(1, max(0, (out - sizes[..<at].reduce(0, +)) / max(1, sizes[at]))))
            return
        }
        // One still coming up whose text changed after all.
        lives = lives.filter { i, _ in i == at || (blocks.indices.contains(i) && blocks[i].text == old[i].text) }
        refresh(from: done)
    }

    /// The front's block again, its text or look having changed, `done`
    /// characters of its source out.
    private func refresh(from done: Double) {
        if let (doc, growing) = doc(at) {
            if let live = lives[at] {
                if live.ink.front > Double(doc.units) { live.ink.place(Double(doc.units)) }
                live.set(doc, metrics: metrics, growing: growing)
            } else {
                lives[at] = ProseLive(doc, metrics: metrics, front: (min(1, done / max(1, sizes[at])) * Double(doc.units)).rounded(.up), growing: growing)
            }
        } else if lives.removeValue(forKey: at) != nil {
            cut = ProseInk(front: min(sizes[at], done.rounded(.up)))
        } else if cut.front > sizes[at] {
            cut.place(sizes[at])
        }
    }

    private var metrics: ProseMetrics { .of(typeSize.markdownBody, typeSize) }

    /// Block `i` drawn by us, but for a link it ends in the middle of, and
    /// the site whose name it ends in.
    private func doc(_ i: Int) -> (ProseDoc, growing: String?)? {
        held = false
        guard native, blocks[i].kind == .prose else { return nil }
        let all = blocks[i].text, metrics = metrics
        guard streaming, i == blocks.count - 1 else {
            return ProseDoc.make(MarkdownCache.rewritten(all), size: metrics.size, metrics: metrics).map { ($0, nil) }
        }
        let (text, growing) = WebLinks.unfinished(all)
        // A marker with nothing after it yet: nothing shows until it has.
        if text.allSatisfy({ $0.isWhitespace || "-*+#.)0123456789".contains($0) }) {
            held = true
            return (ProseDoc(), nil)
        }
        held = text.utf8.count < all.utf8.count
        return ProseDoc.make(MarkdownCache.rewritten(text), size: metrics.size, metrics: metrics).map { ($0, growing) }
    }

    /// Starts on block `i`, `front` (0…1) of it out already.
    private func enter(_ i: Int, front: Double) {
        at = i
        cut = ProseInk()
        if let (doc, growing) = doc(i) {
            lives[i] = ProseLive(doc, metrics: metrics, front: (front * Double(doc.units)).rounded(.up), growing: growing)
        } else {
            lives[i] = nil
            cut = ProseInk(front: (front * sizes[i]).rounded(.up))
        }
    }

    /// Everything stands.
    private func jump() {
        guard !blocks.isEmpty else { return }
        lives = [:]
        enter(blocks.count - 1, front: 1)
        settled = !streaming
    }

    // MARK: the front

    private var size: Double { lives[at].map { Double($0.doc.units) } ?? (sizes.indices.contains(at) ? sizes[at] : 0) }
    private var front: Double { lives[at]?.ink.front ?? cut.front }
    private var fraction: Double { size > 0 ? min(1, front / size) : 0 }
    private var pending: Double {
        guard !blocks.isEmpty else { return 0 }
        return max(0, size - front) + sizes[(at + 1)...].reduce(0, +)
    }

    /// One frame: `dt` seconds after the last.
    func tick(_ dt: Double, now: Double) {
        guard !blocks.isEmpty else { return run() }
        let left = pending
        var n = pace.step(dt, at: now, pending: left) - owed
        owed = 0
        if n < 0 { owed = -n; n = 0 }
        while n > 0 {
            let rest = max(0, size - front)
            if n < rest || at == blocks.count - 1 {
                move(front + min(n, rest))
                break
            }
            n -= rest
            move(size)
            let next = at + 1
            // Over before the eye is on it: not worth a layout of its own.
            if next < blocks.count - 1, sizes[next] < pace.rate * 0.12 {
                at = next
                cut = ProseInk(front: sizes[next])
                n -= sizes[next]
                if n < 0 { owed = -n }
            } else {
                enter(next, front: 0)
            }
        }
        let caughtUp = pending <= 0
        idleFor = caughtUp ? idleFor + dt : 0
        // A block left behind comes up whole and is handed over; the one
        // the front is in does when nothing follows for a while.
        for (i, live) in lives {
            if i != at || (caughtUp && (!streaming || idleFor > 0.2)) || live.ink.closing != nil {
                live.ink.close(dt)
            }
            live.draw()
            if i != at, live.ink.whole { lives[i] = nil }
        }
        if lives[at] == nil, caughtUp, !streaming || idleFor > 0.2 || cut.closing != nil { cut.close(dt) }
        if !streaming, caughtUp, lives.values.allSatisfy(\.ink.whole), lives[at] != nil || cut.whole {
            lives = [:]
            cut = ProseInk(front: sizes[at])
            settled = true
        }
        publish(now)
        run()
        #if DEBUG
        DevPerf.reveal(out)
        #endif
    }

    private func move(_ to: Double) {
        if let live = lives[at] { live.ink.move(to: to) } else { cut.move(to: to) }
    }

    /// Hands SwiftUI the rows when one of them is another: as a block
    /// starts or ends, and as the text cut for one goes on.
    private func publish(_ now: Double) {
        if !settled, case .cut? = rows.last?.show, rows.count == at + 1, now - cutAt < 0.03, pending > 0 {
            return
        }
        var out: [Row] = []
        out.reserveCapacity(at + 1)
        for i in blocks.indices.prefix(at + 1) {
            if let live = lives[i] {
                if live.doc.units == 0 { break }
                out.append(Row(block: blocks[i], show: .live(live), written: i < at))
            } else if i < at || settled {
                out.append(Row(block: blocks[i], show: .done, written: true))
            } else {
                // The user types, or the thread is loaded: as it stands.
                let hold = streaming && StreamPacer.holding
                let shown = hold || cut.front >= sizes[i] ? blocks[i].text : String(blocks[i].text.prefix(Int(cut.front)))
                cutAt = now
                if shown.isEmpty { break }
                out.append(Row(block: blocks[i], show: .cut(shown, tail: hold || cut.whole ? 0 : RevealMarkdown.tail * (1 - cut.lift))))
            }
        }
        if out != rows { rows = out }
    }

    // MARK: the clock

    func appear(_ on: Bool) {
        visible = on
        ticked = Self.now()
        run()
    }

    var busy: Bool {
        guard !settled, !blocks.isEmpty else { return false }
        if pending > 0 || !streaming || lives.count > (lives[at] == nil ? 0 : 1) { return true }
        return !(lives[at]?.ink.whole ?? cut.whole)
    }

    private func run() {
        let on = visible && busy
        if on, link == nil {
            let l = CADisplayLink(target: Ticker(self), selector: #selector(Ticker.tick))
            // The gradient's sweep, not motion: 60 is smooth.
            l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
            l.add(to: .main, forMode: .common)
            link = l
            ticked = Self.now()
        } else if !on, let l = link {
            l.invalidate()
            link = nil
        }
    }

    /// The link holds this, not the flow, which goes with its view.
    private final class Ticker {
        weak var flow: ProseFlow?
        init(_ flow: ProseFlow) { self.flow = flow }

        @MainActor @objc func tick(_ link: CADisplayLink) {
            guard let flow else { return link.invalidate() }
            let now = CACurrentMediaTime()
            let dt = now - flow.ticked
            flow.ticked = now
            flow.tick(dt, now: now)
        }
    }

    #if DEBUG
    /// For DevPerf and tests: the characters out so far.
    var out: Int { Int(sizes.prefix(at).reduce(0, +) + fraction * (sizes.indices.contains(at) ? sizes[at] : 0)) }
    func liveBlock(_ i: Int) -> ProseLive? { lives[i] }
    #endif
}

// MARK: - Views

/// RevealMarkdown's own drawing: the reply as `ProseFlow` lets it out.
struct FlowingMarkdown: View {
    let text: String
    let streaming: Bool
    let fromStart: Bool
    @State private var flow = ProseFlow()
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.liveTranslatable) private var translatable
    @Environment(\.agentFindMark) private var find

    private struct Given: Equatable { let text: String; let streaming, native: Bool; let typeSize: DynamicTypeSize }

    var body: some View {
        // A translation is written into the block's own view, and a find
        // mark drawn on it.
        let native = find == nil && !(translatable && LiveTranslator.shared.available && LiveTranslator.shared.active)
        let given = Given(text: text, streaming: streaming, native: native, typeSize: typeSize)
        let _ = flow.start(text, streaming: streaming, whole: !fromStart, native: native, typeSize: typeSize)
        let flows = flow.started && !flow.settled
        MarkdownText(text: text, streaming: flows, flow: flows ? flow : nil)
            .onChange(of: given) { _, g in
                guard flow.started else { return }
                flow.set(g.text, streaming: g.streaming, whole: false, native: g.native, typeSize: g.typeSize)
            }
            .onAppear { flow.appear(true) }
            .onDisappear { flow.appear(false) }
    }
}

extension ProseFlow {
    /// The first text, given while the view is first drawn so that frame
    /// has it. A reply that stands is not split and read here for nothing,
    /// in the frame it scrolls in: it has a flow once more of it comes.
    func start(_ text: String, streaming: Bool, whole: Bool, native: Bool, typeSize: DynamicTypeSize) {
        guard !started, streaming || !whole else { return }
        set(text, streaming: streaming, whole: whole, native: native, typeSize: typeSize)
    }
}

/// A live block in the reply's stack: redrawn when its height or text is
/// another, not when more of a line shows.
struct ProseBlockView: View {
    let live: ProseLive
    @Environment(\.openURL) private var openURL

    var body: some View {
        ProseSurface(live: live, height: live.height, version: live.version, open: { openURL($0) })
    }
}

private struct ProseSurface: UIViewRepresentable {
    let live: ProseLive
    let height: CGFloat
    let version: Int
    let open: (URL) -> Void

    func makeUIView(context: Context) -> ProseUIView { ProseUIView() }

    func updateUIView(_ view: ProseUIView, context: Context) {
        view.open = open
        live.view = view
        live.draw()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: ProseUIView, context: Context) -> CGSize? {
        guard let w = proposal.width, w.isFinite, w >= 40 else {
            return CGSize(width: live.layout?.width ?? proposal.width ?? 0, height: live.height)
        }
        return CGSize(width: w, height: live.fit(w, scale: context.environment.displayScale))
    }
}
