import AVFoundation
import CoreMotion
import ImageIO
import SwiftUI
import UIKit

/// The games offered while an agent works.
enum AgentGame: String, CaseIterable {
    case bubbles, firewood, cookie, cat

    static let storageKey = "agentGames.game"

    var title: LocalizedStringResource {
        switch self {
        case .bubbles: "Bubble Wrap"
        case .firewood: "Firewood"
        case .cookie: "Chocolate Chips"
        case .cat: "Catch the Cat"
        }
    }

    var symbol: String {
        switch self {
        case .bubbles: "circle.grid.2x2"
        case .firewood: "flame"
        case .cookie: "circle.hexagongrid"
        case .cat: "cat"
        }
    }

    var tip: LocalizedStringResource {
        switch self {
        case .bubbles: "Restless? Pop some bubbles"
        case .firewood: "Restless? Split some firewood"
        case .cookie: "Restless? Pick some chocolate chips"
        case .cat: "Restless? Catch the cat"
        }
    }
}

/// A game to play while an agent works, opened from the working bar, or
/// from the agents list's More → Games at any time:
/// a sheet of bubble wrap to squeeze, shapiro500's Firewood, played on
/// its own page, a cookie to pick the chocolate chips out of, or a cat to
/// fence in with stones. The header switches between them.
/// Opened for an agent, the strip on top keeps it in view and says when
/// it's done; opened from Games there is no agent and no strip.
struct BubbleWrapSheet: View {
    var agentName: String? = nil
    var status: AgentStatus = .idle
    var working = false
    /// The agent waits on the reader: a permission to give or a question to
    /// answer, the chat's prompt card. It may still count as working (a
    /// question asked from inside a turn), and it outranks that: popping on
    /// while it waits for an Allow is the wait the game was meant to ease
    /// (X: @lanyang_ai).
    var needsYou = false
    var activity: String? = nil
    var start: Date = .now
    @Environment(\.dismiss) private var dismiss
    @AppStorage(AgentGame.storageKey) private var game: AgentGame = .bubbles
    @AppStorage("bubbleWrap.total") private var total = 0
    @State private var popped = 0
    @State private var count = 0
    @State private var fresh = 0
    @State private var rolled = false
    @State private var sound = PopSound()
    @State private var cookieScore = ""
    @State private var catScore = ""
    /// Every sheet popped to the last bubble, kept to look back on.
    @State private var kept = BubbleKeepsakes.load()
    @State private var showKept = false
    /// The kept sheet open large, by its place in `kept`.
    @State private var viewing: Int?
    /// A sheet was just popped clean and put with the others.
    @State private var justKept = false
    #if DEBUG
    /// BINY_DEV_BUBBLES=…,ask: the agent stops to ask a moment after the sheet opens.
    @State private var devAsk = false
    #endif

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    switcher
                    Group {
                        switch game {
                        case .bubbles: Text(verbatim: "\(popped) / \(count)")
                        case .firewood: Text("by shapiro500")
                        case .cookie: Text(verbatim: cookieScore)
                        case .cat: Text(verbatim: catScore)
                        }
                    }
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
                    .contentTransition(.numericText())
                    .accessibilityIdentifier("agentGameScore")
                }
                Spacer()
                Button("Close", systemImage: "xmark") { dismiss() }
                    .labelStyle(.iconOnly)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 30, height: 30)
                    .background(Theme.Text.primary.opacity(0.07), in: Circle())
                    .buttonStyle(.pressable)
                    .accessibilityIdentifier("bubbleWrapClose")
            }
            .padding(.horizontal, 20)
            .padding(.top, 20)
            .padding(.bottom, 10)

            if agentName != nil {
                strip
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
            }

            switch game {
            case .bubbles:
                BubbleFilm(fresh: fresh, rolled: $rolled, sound: sound) { popped, count in
                    self.popped = popped
                    self.count = count
                } onPop: {
                    total += 1
                    justKept = false
                } onKept: {
                    kept = BubbleKeepsakes.load()
                    justKept = true
                }
                .accessibilityIdentifier("bubbleWrapFilm")
                // The keepsakes lie over the film, which stays as it was
                // under them.
                .overlay {
                    if showKept {
                        BubbleKeepsakesView(kept: kept, viewing: $viewing)
                            .transition(.opacity)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .padding(.horizontal, 12)

                HStack(spacing: 8) {
                    Group {
                        if let viewing, kept.indices.contains(viewing) {
                            Text(verbatim: BubbleKeepsakes.caption(viewing, kept[viewing]))
                        } else if showKept {
                            Text("Sheets kept: \(kept.count)")
                        } else if rolled {
                            Text("Turn the phone to wring it")
                        } else if justKept {
                            Text("Sheet kept")
                        } else {
                            Text("\(total) popped in all")
                        }
                    }
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                    .lineLimit(2)
                    .accessibilityIdentifier("bubbleWrapFooter")
                    Spacer(minLength: 4)
                    if showKept {
                        footerButton("Back", id: "bubbleWrapKeptBack") {
                            withAnimation(Self.fade) {
                                if viewing != nil { viewing = nil } else { showKept = false }
                            }
                        }
                    } else {
                        if !kept.isEmpty {
                            footerButton("Keepsakes", id: "bubbleWrapKept") {
                                withAnimation(Self.fade) { showKept = true }
                            }
                        }
                        footerButton(rolled ? "Unroll" : "Roll Up", id: "bubbleWrapRoll") {
                            rolled.toggle()
                        }
                        footerButton("New Sheet", id: "bubbleWrapFresh") {
                            fresh += 1
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
            case .firewood:
                FirewoodWeb()
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
                    .accessibilityIdentifier("firewoodYard")
            case .cookie:
                CookieChips(score: $cookieScore)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
                    .accessibilityIdentifier("cookieTable")
            case .cat:
                CatTrap(score: $catScore)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.horizontal, 12)
                    .padding(.bottom, 12)
                    .accessibilityIdentifier("catBoard")
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .onAppear { sound.start() }
        #if DEBUG
        .task {
            guard ProcessInfo.processInfo.environment["BINY_DEV_BUBBLES"]?.contains("ask") == true else { return }
            try? await Task.sleep(for: .seconds(2))
            devAsk = true
        }
        #endif
        .onDisappear { sound.stop() }
        .onChange(of: game) { showKept = false; viewing = nil }
        #if DEBUG
        .onAppear {
            // BINY_DEV_BUBBLES=kept: a few sheets kept already, for a still.
            guard ProcessInfo.processInfo.environment["BINY_DEV_BUBBLES"]?.contains("kept") == true else { return }
            BubbleKeepsakes.devFill()
            kept = BubbleKeepsakes.load()
        }
        #endif
        .onChange(of: working) { was, now in
            if was && !now && !needsYou { Haptics.notify(status == .blocked ? .warning : .success) }
        }
        .onChange(of: needsYou) { was, now in
            if !was && now { Haptics.notify(.warning) }
        }
    }

    static let fade = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)

    private func footerButton(_ title: LocalizedStringKey, id: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Theme.Text.primary.opacity(0.07), in: Capsule())
                .fixedSize()
        }
        .buttonStyle(.pressable)
        .accessibilityIdentifier(id)
    }

    /// The title, which is also the way to the other game.
    private var switcher: some View {
        Menu {
            Picker(selection: $game) {
                ForEach(AgentGame.allCases, id: \.self) { g in
                    Label { Text(g.title) } icon: { Image(systemName: g.symbol) }.tag(g)
                }
            } label: {
                EmptyView()
            }
        } label: {
            HStack(spacing: 4) {
                Text(game.title)
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
            }
            .contentShape(Rectangle())
        }
        .onChange(of: game) { Haptics.selection() }
        .accessibilityIdentifier("agentGameSwitcher")
    }

    /// What the agent is up to, the way the working bar says it; once it
    /// stops, a way back to the chat.
    @ViewBuilder private var strip: some View {
        let agentName = agentName ?? ""
        HStack(spacing: 8) {
            if working && !waits {
                BinyBusy(side: 20)
                Text(verbatim: "\(agentName) · \(activity ?? String(localized: "Working…"))")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
                Text(timerInterval: start...Date.distantFuture, countsDown: false)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                    .fixedSize()
                    .padding(.trailing, 6)
            } else {
                Image(systemName: waits ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                    .font(.body)
                    .foregroundStyle(waits ? AgentStatus.blocked.color : AgentStatus.done.color)
                Text(waits ? String(localized: "\(agentName) needs you") : String(localized: "\(agentName) is done"))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button {
                    dismiss()
                } label: {
                    Text("Back to Chat")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Palette.primaryForeground)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 5)
                        .background(Theme.Text.primary, in: Capsule())
                }
                .buttonStyle(.pressable)
                .accessibilityIdentifier("bubbleWrapBack")
            }
        }
        .padding(.leading, 10)
        .padding(.trailing, 4)
        .frame(height: 36)
        // Waiting on the reader, the strip takes the colour of "needs you"
        // in the agents list, so it reads from the corner of an eye that is
        // on the bubbles.
        .background(AgentStatus.blocked.color.opacity(waits ? 0.12 : 0), in: Capsule())
        .overlay(Capsule().strokeBorder(waits ? AgentStatus.blocked.color.opacity(0.5) : Theme.Surface.separator, lineWidth: 1))
        .animation(Motion.settle, value: working)
        .animation(Motion.settle, value: waits)
    }

    /// Waiting on the reader: herdr calls the agent blocked, or the chat holds its question.
    private var waits: Bool {
        #if DEBUG
        if devAsk { return true }
        #endif
        return needsYou || (!working && status == .blocked)
    }
}

/// Whether the working bar offers a game: off for good in Settings, or put
/// away for a day by the hint's ×. The games stay a tap on Biny away either
/// way (X: @Orz_C).
enum GamesHint {
    static let offKey = "agentGames.hintOff"
    static let snoozedUntilKey = "agentGames.hintSnoozedUntil"
    static let snooze: TimeInterval = 24 * 3600

    static func shows(off: Bool, snoozedUntil: Double, now: Date = .now) -> Bool {
        !off && now.timeIntervalSince1970 >= snoozedUntil
    }
}

/// The working bar's hint: a small glass tip rising off Biny's animation.
struct BubbleWrapTip: View {
    /// Where its tail is, from its leading edge: past the rounded end, on
    /// the flat of the bottom edge, so the hint's leading edge lines up
    /// with the working bar's.
    static let tailX: CGFloat = 26
    let open: () -> Void
    /// The ×: the hint goes for a day.
    var close: () -> Void = {}
    @AppStorage(AgentGame.storageKey) private var game: AgentGame = .bubbles
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale

    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 6) {
                    Image(systemName: game.symbol)
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                    Text(game.tip)
                        .font(.caption)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                }
                .padding(.leading, 9)
                .padding(.trailing, 4)
                .padding(.top, 6)
                .padding(.bottom, 6 + TipShape.tail)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .padding(.leading, 4)
                    .padding(.trailing, 10)
                    .padding(.top, 6)
                    .padding(.bottom, 6 + TipShape.tail)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(Text("Not now"))
            .accessibilityIdentifier("bubbleWrapTipClose")
        }
        .floatingChrome(TipShape(), interactive: false)
        .fixedSize()
        // The art is loaded once; start while the game is only offered.
        .task(id: "\(game)-\(scheme)") {
            if game == .bubbles { _ = await BubbleArt.make(dark: scheme == .dark, scale: scale) }
        }
        .accessibilityIdentifier("bubbleWrapTip")
    }
}

/// A capsule with a small tail under its leading end, pointing down at Biny.
/// One outline, the tail grown out of the flat of the bottom edge: drawn
/// as a capsule plus a separate tail, the glass ringed each piece with its
/// own rim and a seam showed where they met, worst where the tail sat in
/// the capsule's rounded end.
private struct TipShape: Shape {
    static let tail: CGFloat = 5
    /// Half the tail's base.
    static let base: CGFloat = 6

    func path(in rect: CGRect) -> Path {
        let b = rect.maxY - Self.tail, r = (b - rect.minY) / 2
        // Kept on the flat even when large type makes the ends rounder.
        let x = min(max(rect.minX + BubbleWrapTip.tailX, rect.minX + r + Self.base + 1), rect.maxX - r - Self.base - 1)
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + r, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY + r), radius: r)
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: b), tangent2End: CGPoint(x: rect.maxX - r, y: b), radius: r)
        p.addLine(to: CGPoint(x: x + Self.base, y: b))
        p.addQuadCurve(to: CGPoint(x: x, y: rect.maxY), control: CGPoint(x: x + 2, y: b + 1))
        p.addQuadCurve(to: CGPoint(x: x - Self.base, y: b), control: CGPoint(x: x - 2, y: b + 1))
        p.addLine(to: CGPoint(x: rect.minX + r, y: b))
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: b), tangent2End: CGPoint(x: rect.minX, y: b - r), radius: r)
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX + r, y: rect.minY), radius: r)
        p.closeSubpath()
        return p
    }
}

// MARK: - The film

private struct BubbleFilm: UIViewRepresentable {
    /// Bumped for a new sheet.
    let fresh: Int
    /// Rolled up into a tube, to be wrung.
    @Binding var rolled: Bool
    let sound: PopSound
    let onCount: (_ popped: Int, _ count: Int) -> Void
    let onPop: () -> Void
    let onKept: () -> Void

    func makeUIView(context: Context) -> BubbleFilmView {
        let v = BubbleFilmView()
        v.sound = sound
        v.fresh = fresh
        return v
    }

    func updateUIView(_ v: BubbleFilmView, context: Context) {
        v.onCount = onCount
        v.onPop = onPop
        v.onKept = onKept
        let rolled = $rolled
        v.onRolled = { rolled.wrappedValue = $0 }
        if v.rolledUp != rolled.wrappedValue { v.setRolled(rolled.wrappedValue, notify: false) }
        if v.fresh != fresh {
            v.fresh = fresh
            // Not inside the view update: the count it reports back is
            // state, and SwiftUI drops state set during an update.
            DispatchQueue.main.async { v.newSheet() }
        }
    }
}

final class BubbleFilmView: UIView {
    struct Bubble {
        var center: CGPoint
        var seed: UInt64
        var popped = false
        /// When the finger came down on it; nil while not held.
        var pressedAt: CFTimeInterval?
        /// How long it holds before it gives (seconds).
        var need: CFTimeInterval = 0.15
        /// How flat it is, 0...1.
        var squeeze: CGFloat = 0
        /// Under-filled, as a few are on a real sheet: it sits a little
        /// flat, a quick press only pushes its air aside, and it takes a
        /// firm hold (shorter with every try) before it gives, quietly.
        var soft = false
        var tries = 0
        /// Still swelling back after a refill: it can't be pressed before.
        var readyAt: CFTimeInterval = 0
        var rest: CGFloat { soft ? Self.softRest : 0 }
        static let softRest: CGFloat = 0.3
        let layer = CALayer()

        /// Whether the bubble with this seed is an under-filled one —
        /// about one in nine, the same ones on a sheet brought back.
        nonisolated static func isSoft(seed: UInt64) -> Bool {
            var g = SeededRandom(seed: seed | 1)
            _ = g.next(); _ = g.next()
            return g.next() < 0.11
        }

        /// How long a soft bubble must be held before it gives, after
        /// `tries` presses that didn't burst it.
        nonisolated static func softNeed(tries: Int, _ r: CGFloat) -> CFTimeInterval {
            CFTimeInterval((0.55 + 0.25 * r) * pow(0.6, CGFloat(min(tries, 4))))
        }
    }

    nonisolated static let radius: CGFloat = 18
    static let gap: CGFloat = 6
    /// Shorter than this is a graze, and the bubble springs back.
    static let graze: CFTimeInterval = 0.045
    /// A finger rolling across the film bursts every bubble whose middle
    /// it passes this close to, however fast it goes.
    static let core: CGFloat = radius * 0.6
    nonisolated static let levels = 8
    /// A finished sheet fills again where it lies (X: @ggnnggez): the wave
    /// spreads out from the last bubble popped and reaches the farthest one
    /// after `inflateSpread`; each bubble takes `inflateTime` to swell from a
    /// flat, slightly small one past full and settle.
    static let inflateSpread: CFTimeInterval = 0.3
    static let inflateTime: CFTimeInterval = 0.34
    /// Each bubble's size as it fills: under, a hair over, then full.
    static let inflateScale: [CGFloat] = [0.9, 1.035, 1]
    static let inflatePeak: CGFloat = 0.55
    /// BINY_DEV_BUBBLES=soft: every bubble under-filled, for a test.
    private static let allSoft = (ProcessInfo.processInfo.environment["BINY_DEV_BUBBLES"] ?? "").contains("soft")

    var sound: PopSound?
    var fresh = 0
    var onCount: ((Int, Int) -> Void)?
    var onPop: (() -> Void)?
    var onKept: (() -> Void)?

    private var bubbles: [Bubble] = []
    private var sheet = CALayer()
    private var grid: (cols: Int, rows: Int) = (0, 0)
    private var held: [ObjectIdentifier: Int] = [:]
    /// How close each finger has come to the middle of the bubble it holds.
    private var nearest: [ObjectIdentifier: CGFloat] = [:]
    private var link: CADisplayLink?
    private var art: BubbleArt?
    private let press = UIImpactFeedbackGenerator(style: .soft)
    private let burst = UIImpactFeedbackGenerator(style: .rigid)
    private var refilling = false
    /// The finished sheet, left under the new one while it fills.
    private var inflating: CALayer?
    /// The wave of a refill starts here.
    private var lastPopped: Int?

    // Rolled up: the film curls into a tube along its width, and wringing
    // it (the phone turned, or two fingers moved apart up and down) pops
    // what's squeezed too tight.
    private(set) var rolledUp = false
    var onRolled: ((Bool) -> Void)?
    /// How far it's rolled, 0 flat ... 1 a tube.
    private var roll: CGFloat = 0
    private var rollFrom: CGFloat = 0
    private var rollStart: CFTimeInterval = 0
    /// The tube turned about its axis, and the right end against the left.
    private var spin: CGFloat = 0
    private var twist: CGFloat = 0
    /// Wringing done so far; a bubble gives when it passes its own limit.
    private var strain: CGFloat = 0
    private var limits: [CGFloat] = []
    /// Bubbles that have given and are waiting their turn to sound.
    private var cracking: [Int] = []
    private var nextCrack: CFTimeInterval = 0
    private var lastWring: CFTimeInterval = 0
    private var lastTick: CFTimeInterval = 0
    private var fingers: [ObjectIdentifier: CGPoint] = [:]
    private let motion = CMMotionManager()
    private let body = CALayer()
    private let bodyShape = CAShapeLayer()
    static let maxTwist: CGFloat = 2.4
    static let rollTime: CFTimeInterval = 0.45

    init() {
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
        body.actions = ["backgroundColor": NSNull(), "bounds": NSNull(), "position": NSNull(), "hidden": NSNull()]
        bodyShape.actions = ["path": NSNull()]
        body.mask = bodyShape
        body.isHidden = true
        layer.addSublayer(body)
        layer.addSublayer(sheet)
        // Claims drags that start on the film, so the sheet doesn't pull
        // down while a finger rolls from one bubble to the next.
        let hold = UIPanGestureRecognizer(target: nil, action: nil)
        hold.cancelsTouchesInView = false
        hold.delaysTouchesEnded = false
        addGestureRecognizer(hold)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: BubbleFilmView, _: UITraitCollection) in
            self.finishRefill()
            self.art = nil
            self.redraw()
        }
        isAccessibilityElement = true
        accessibilityTraits = .allowsDirectInteraction
        accessibilityLabel = String(localized: "Bubble Wrap")
        accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: String(localized: "Wring")) { [weak self] _ in
                guard let self, self.rolledUp else { return false }
                self.wring(to: self.twist >= 0 ? -1.6 : 1.6)
                return true
            },
        ]
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let fit = Self.grid(for: bounds.size)
        guard bounds.width > 0, bounds.height > 0 else { return }
        if fit != grid || bubbles.isEmpty {
            finishRefill()
            grid = fit
            sheet.removeFromSuperlayer()
            sheet = makeSheet(resume: true)
            layer.addSublayer(sheet)
            report()
            save()
        }
        sheet.frame = bounds
        body.frame = bounds
        bodyShape.frame = bounds
        redraw()
        shape()
        #if DEBUG
        devPlay()
        #endif
    }

    private var devHold = false

    #if DEBUG
    private var devPlayed = false
    /// BINY_DEV_BUBBLES=open,play: some bubbles popped and two held down
    /// part way, for a still; =open,all: every one popped, so a new sheet
    /// comes in; =refill: all but one popped, then that one, so the sheet
    /// fills again (=refill,loop: again every few seconds, for a recording).
    private func devPlay() {
        let dev = ProcessInfo.processInfo.environment["BINY_DEV_BUBBLES"] ?? ""
        guard !devPlayed, !bubbles.isEmpty, dev.contains("play") || dev.contains("all") || dev.contains("twist") || dev.contains("refill") else { return }
        devPlayed = true
        if dev.contains("refill") {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                repeat {
                    // The last one low on the left, so the wave has far to go.
                    let last = min(bubbles.count - 1, (grid.rows * 2 / 3) * grid.cols + grid.cols / 4)
                    for i in bubbles.indices where i != last { pop(i) }
                    // Long enough for a test to read the count before it goes.
                    try? await Task.sleep(for: .seconds(dev.contains("loop") ? 1.2 : 4))
                    pop(last)
                    try? await Task.sleep(for: .seconds(3))
                } while dev.contains("loop") && window != nil
            }
            return
        }
        if dev.contains("twist") {
            // BINY_DEV_BUBBLES=twist: rolled up and wrung, then held twisted
            // for a still.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                setRolled(true, notify: true)
                try? await Task.sleep(for: .seconds(0.8))
                for k in 0..<5 {
                    wring(to: k % 2 == 0 ? Self.maxTwist : -Self.maxTwist)
                    try? await Task.sleep(for: .seconds(0.5))
                }
                devHold = true
                wring(to: 1.9)
            }
            return
        }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            var g = SeededRandom(seed: 42)
            for i in bubbles.indices where dev.contains("all") || g.next() < 0.35 { pop(i) }
            if dev.contains("play"), let art {
                for (i, sq) in [(bubbles.count / 2, 0.55), (bubbles.count / 2 + 3, 1.0)] where !bubbles[i].popped {
                    bubbles[i].squeeze = sq
                    paint(bubbles[i], art)
                }
            }
        }
    }
    #endif

    // MARK: Sheets

    static func grid(for size: CGSize) -> (cols: Int, rows: Int) {
        let r = radius, pitch = 2 * r + gap, rowH = pitch * 0.866
        let cols = Int(floor((size.width - 12 - 2 * r - pitch / 2) / pitch)) + 1
        let rows = Int(floor((size.height - 12 - 2 * r) / rowH)) + 1
        return (max(cols, 1), max(rows, 1))
    }

    /// The sheet in hand, kept so it's the same one next time: which
    /// bubbles are gone and the seed their crinkles come from.
    struct Saved: Codable {
        var cols: Int
        var rows: Int
        var seed: UInt64
        var popped: [Int]
    }

    static let savedKey = "agentGames.bubbles.sheet"

    static func loadSaved() -> Saved? {
        guard let data = UserDefaults.standard.data(forKey: savedKey) else { return nil }
        return try? JSONDecoder().decode(Saved.self, from: data)
    }

    private var sheetSeed: UInt64 = 0

    private func save() {
        let s = Saved(cols: grid.cols, rows: grid.rows, seed: sheetSeed, popped: bubbles.indices.filter { bubbles[$0].popped })
        if let data = try? JSONEncoder().encode(s) { UserDefaults.standard.set(data, forKey: Self.savedKey) }
    }

    private func makeSheet(resume: Bool = false) -> CALayer {
        let s = CALayer()
        s.frame = bounds
        let r = Self.radius, pitch = 2 * r + Self.gap, rowH = pitch * 0.866
        let used = CGFloat(grid.cols - 1) * pitch + pitch / 2 + 2 * r
        let left = (bounds.width - used) / 2 + r
        let top = (bounds.height - CGFloat(grid.rows - 1) * rowH) / 2
        let saved = resume ? Self.loadSaved().flatMap { $0.cols == grid.cols && $0.rows == grid.rows ? $0 : nil } : nil
        sheetSeed = saved?.seed ?? UInt64.random(in: 1...UInt64.max)
        let gone = Set(saved?.popped ?? [])
        bubbles = []
        for j in 0..<grid.rows {
            for i in 0..<grid.cols {
                let n = UInt64(j * grid.cols + i)
                var b = Bubble(center: CGPoint(x: left + CGFloat(i) * pitch + (j % 2 == 1 ? pitch / 2 : 0), y: top + CGFloat(j) * rowH),
                               seed: (sheetSeed ^ (n &* 0x9E37_79B9_7F4A_7C15)) >> 7)
                b.popped = gone.contains(Int(n))
                b.soft = Self.allSoft || Bubble.isSoft(seed: b.seed)
                b.squeeze = b.rest
                b.layer.bounds = CGRect(x: 0, y: 0, width: BubbleArt.box, height: BubbleArt.box)
                b.layer.position = b.center
                b.layer.contentsScale = traitCollection.displayScale
                b.layer.actions = ["contents": NSNull(), "position": NSNull(), "bounds": NSNull()]
                s.addSublayer(b.layer)
                bubbles.append(b)
            }
        }
        held = [:]
        limits = bubbles.map { b in
            // Each bubble's share of the wringing it takes: those in the
            // middle of the tube, where it's squeezed most, give first.
            var g = SeededRandom(seed: b.seed | 1)
            _ = g.next()
            let u = (b.center.x - left + r) / max(used, 1)
            return (0.3 + 12.7 * g.next()) * (0.7 + 1.2 * abs(u - 0.5)) * (b.soft ? 1.5 : 1)
        }
        strain = 0
        cracking = []
        return s
    }

    /// The used sheet slides up and away and a new one is pushed up under
    /// it: New Sheet, a fresh one whatever was left of this.
    func newSheet() {
        guard bounds.height > 0 else { return }
        finishRefill()
        if rolledUp || roll > 0 {
            rolledUp = false
            roll = 0
            spin = 0
            twist = 0
            stopMotion()
            onRolled?(false)
        }
        let old = sheet
        sheet = makeSheet()
        layer.addSublayer(sheet)
        redraw()
        report()
        save()
        let h = bounds.height
        let curve = CAMediaTimingFunction(controlPoints: 0.23, 1, 0.32, 1)
        CATransaction.begin()
        CATransaction.setAnimationDuration(UIAccessibility.isReduceMotionEnabled ? 0 : 0.42)
        CATransaction.setAnimationTimingFunction(curve)
        CATransaction.setCompletionBlock { old.removeFromSuperlayer() }
        let out = CABasicAnimation(keyPath: "position.y")
        out.fromValue = h / 2
        out.toValue = -h / 2
        old.position.y = -h / 2
        old.add(out, forKey: "out")
        let into = CABasicAnimation(keyPath: "position.y")
        into.fromValue = h * 1.5
        into.toValue = h / 2
        sheet.add(into, forKey: "in")
        if UIAccessibility.isReduceMotionEnabled {
            old.removeFromSuperlayer()
        }
        CATransaction.commit()
        shape()
        refilling = false
    }

    /// Popped to the last bubble: the same film fills again. It's a new
    /// sheet all the same (a new seed, the count back to none), laid over
    /// the finished one, and each of its bubbles swells up out of the flat
    /// one under it in a wave from the last one popped. A bubble can be
    /// pressed once it's full.
    func refill() {
        guard bounds.height > 0, !bubbles.isEmpty else { return }
        finishRefill()
        let origin = lastPopped.flatMap { $0 < bubbles.count ? bubbles[$0].center : nil } ?? CGPoint(x: bounds.midX, y: bounds.midY)
        let flat = bubbles
        let old = sheet
        sheet = makeSheet()
        layer.addSublayer(sheet)
        redraw()
        report()
        save()
        refilling = false
        lastPopped = nil
        shape()

        let now = CACurrentMediaTime()
        let out = CAMediaTimingFunction(controlPoints: 0.23, 1, 0.32, 1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        var last: CFTimeInterval = 0
        var done: CFTimeInterval = 0.2
        if UIAccessibility.isReduceMotionEnabled {
            // A quick crossfade, nothing moving.
            for (layer, from) in [(sheet, 0.0), (old, 1.0)] {
                let fade = CABasicAnimation(keyPath: "opacity")
                fade.fromValue = from
                fade.toValue = 1 - from
                fade.duration = 0.2
                fade.timingFunction = out
                fade.fillMode = .forwards
                fade.isRemovedOnCompletion = false
                layer.add(fade, forKey: "inflate")
            }
        } else {
            let far = max(1, bubbles.map { hypot($0.center.x - origin.x, $0.center.y - origin.y) }.max() ?? 1)
            for i in bubbles.indices {
                let b = bubbles[i]
                // Out at an even pace, a few ms either way so it reads as air
                // finding its way back rather than a ruled line.
                var g = SeededRandom(seed: b.seed ^ 0x5BD1_E995)
                let d = hypot(b.center.x - origin.x, b.center.y - origin.y)
                let delay = max(0, Self.inflateSpread * CFTimeInterval(d / far) + CFTimeInterval(g.next() - 0.5) * 0.024)
                last = max(last, delay)
                bubbles[i].readyAt = now + delay + Self.inflateTime
                b.layer.add(Self.swell(b, art: art, out: out, at: b.layer.convertTime(now, from: nil) + delay), forKey: "inflate")
                if i < flat.count {
                    // The flat one under it goes as it fills.
                    let gone = CABasicAnimation(keyPath: "opacity")
                    gone.fromValue = 1
                    gone.toValue = 0
                    gone.duration = 0.2
                    gone.timingFunction = out
                    gone.beginTime = flat[i].layer.convertTime(now, from: nil) + delay
                    gone.fillMode = .both
                    gone.isRemovedOnCompletion = false
                    flat[i].layer.add(gone, forKey: "inflate")
                }
            }
            done = last + Self.inflateTime
            // A soft tick as it starts, a fainter one as the wave reaches
            // the far edge.
            press.impactOccurred(intensity: 0.35)
        }
        inflating = old
        CATransaction.commit()
        let motion = !UIAccessibility.isReduceMotionEnabled
        Task { @MainActor [weak self] in
            if motion {
                try? await Task.sleep(for: .seconds(last))
                guard let self, self.inflating === old else { return }
                self.press.impactOccurred(intensity: 0.2)
            }
            try? await Task.sleep(for: .seconds(done - (motion ? last : 0) + 0.03))
            guard let self, self.inflating === old else { return }
            self.finishRefill()
        }
    }

    /// One bubble filling: it comes in flat (the most pressed picture) and a
    /// little small, swells a hair past full and settles, its picture
    /// rounding out on the way.
    private static func swell(_ b: Bubble, art: BubbleArt?, out: CAMediaTimingFunction, at begin: CFTimeInterval) -> CAAnimation {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0
        fade.toValue = 1
        fade.duration = 0.14
        fade.timingFunction = out
        fade.fillMode = .backwards

        let size = CAKeyframeAnimation(keyPath: "transform.scale")
        size.values = inflateScale
        size.keyTimes = [0, NSNumber(value: Double(inflatePeak)), 1]
        size.timingFunctions = [out, CAMediaTimingFunction(controlPoints: 0.77, 0, 0.175, 1)]
        size.duration = inflateTime
        size.fillMode = .backwards

        var parts: [CAAnimation] = [fade, size]
        if let art {
            // Flat to round over the first 60%, then held.
            let rest = Int((b.rest * CGFloat(levels - 1)).rounded())
            let steps = Array(stride(from: levels - 1, through: rest, by: -1))
            let pictures = steps.compactMap { art.intact(seed: b.seed, level: $0) }
            if pictures.count == steps.count, let full = pictures.last {
                let look = CAKeyframeAnimation(keyPath: "contents")
                look.values = pictures + [full]
                let n = Double(max(steps.count - 1, 1))
                look.keyTimes = steps.indices.map { NSNumber(value: 0.6 * Double($0) / n) } + [1]
                look.duration = inflateTime
                look.fillMode = .backwards
                parts.append(look)
            }
        }
        let group = CAAnimationGroup()
        group.animations = parts
        group.duration = inflateTime
        group.beginTime = begin
        group.fillMode = .backwards
        return group
    }

    /// Ends a refill at once: the finished sheet goes and every bubble is
    /// as it is.
    private func finishRefill() {
        guard let old = inflating else { return }
        inflating = nil
        old.removeFromSuperlayer()
        sheet.removeAnimation(forKey: "inflate")
        for i in bubbles.indices {
            bubbles[i].layer.removeAnimation(forKey: "inflate")
            bubbles[i].readyAt = 0
        }
    }

    private func report() {
        onCount?(bubbles.filter(\.popped).count, bubbles.count)
    }

    // MARK: Drawing

    private func redraw() {
        let dark = traitCollection.userInterfaceStyle == .dark, scale = traitCollection.displayScale
        let film = BubbleArt.film(dark: dark).cgColor
        body.backgroundColor = film
        layer.backgroundColor = roll > 0 ? nil : film
        if let art = BubbleArt.cached(dark: dark, scale: scale) {
            apply(art)
            return
        }
        // First time in this look: the pictures are shaded off the main
        // thread, and the bubbles fade in when they're ready.
        Task { @MainActor [weak self] in
            let art = await BubbleArt.make(dark: dark, scale: scale)
            guard let self, (self.traitCollection.userInterfaceStyle == .dark) == dark else { return }
            let fade = CATransition()
            fade.type = .fade
            fade.duration = 0.18
            self.sheet.add(fade, forKey: "art")
            self.apply(art)
        }
    }

    private func apply(_ art: BubbleArt) {
        self.art = art
        for b in bubbles { paint(b, art) }
    }

    private func paint(_ b: Bubble, _ art: BubbleArt) {
        if b.popped {
            b.layer.contents = art.popped(seed: b.seed)
        } else {
            let level = Int((b.squeeze * CGFloat(Self.levels - 1)).rounded())
            b.layer.contents = art.intact(seed: b.seed, level: level)
        }
    }

    // MARK: Touch

    private func index(at p: CGPoint) -> Int? {
        let r = Self.radius + 3, now = CACurrentMediaTime()
        return bubbles.firstIndex { !$0.popped && $0.readyAt <= now && hypot($0.center.x - p.x, $0.center.y - p.y) <= r }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if rolledUp {
            for t in touches { fingers[ObjectIdentifier(t)] = t.location(in: self) }
            sound?.prime()
            burst.prepare()
            return
        }
        for t in touches { take(t, at: t.location(in: self)) }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if rolledUp {
            turn(touches)
            return
        }
        for t in touches {
            let key = ObjectIdentifier(t)
            let from = t.previousLocation(in: self), p = t.location(in: self)
            // A quick finger skips past whole bubbles between two samples:
            // each one it rolled over bursts, in the order it crossed them.
            var rolled: [(i: Int, along: CGFloat)] = []
            let now = CACurrentMediaTime()
            for i in bubbles.indices where !bubbles[i].popped && !bubbles[i].soft && held[key] != i && bubbles[i].readyAt <= now {
                let c = bubbles[i].center
                guard hypot(c.x - p.x, c.y - p.y) > Self.radius + 3 else { continue }
                let (d, along) = Self.distance(c, from, p)
                if d <= Self.core { rolled.append((i, along)) }
            }
            for r in rolled.sorted(by: { $0.along < $1.along }) { pop(r.i) }

            let under = index(at: p)
            if let cur = held[key] {
                let near = min(nearest[key] ?? .infinity, Self.distance(bubbles[cur].center, from, p).d)
                nearest[key] = near
                if under == cur { continue }
                if near <= Self.core && !bubbles[cur].soft {
                    // Rolled over its middle: it gives as the finger leaves.
                    held.removeValue(forKey: key)
                    nearest.removeValue(forKey: key)
                    pop(cur)
                } else {
                    release(key, burst: false)
                }
            }
            if under != nil { take(t, at: p) }
        }
    }

    /// How far `c` is from the segment `a`–`b`, and where along it (0...1)
    /// it comes nearest.
    private static func distance(_ c: CGPoint, _ a: CGPoint, _ b: CGPoint) -> (d: CGFloat, along: CGFloat) {
        let dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy
        let along = len2 > 0 ? max(0, min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2)) : 0
        return (hypot(a.x + along * dx - c.x, a.y + along * dy - c.y), along)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches { fingers.removeValue(forKey: ObjectIdentifier(t)) }
        for t in touches { release(ObjectIdentifier(t), burst: true) }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches { fingers.removeValue(forKey: ObjectIdentifier(t)) }
        for t in touches { release(ObjectIdentifier(t), burst: false) }
    }

    /// On the tube: one finger up or down turns it; two fingers, one on
    /// each side, moved opposite ways wring it.
    private func turn(_ touches: Set<UITouch>) {
        let moved = Dictionary(touches.map { (ObjectIdentifier($0), $0.location(in: self)) }, uniquingKeysWith: { a, _ in a })
        var delta: [(x: CGFloat, dy: CGFloat)] = []
        for (k, was) in fingers {
            let now = moved[k] ?? was
            delta.append((now.x, now.y - was.y))
            fingers[k] = now
        }
        guard !delta.isEmpty else { return }
        let r = tubeRadius
        let mean = delta.map(\.dy).reduce(0, +) / CGFloat(delta.count)
        spin += mean / r
        if delta.count >= 2 {
            let sorted = delta.sorted { $0.x < $1.x }
            wring(to: twist + (sorted.last!.dy - sorted.first!.dy) / r)
        }
        animate()
        shape()
    }

    private func take(_ t: UITouch, at p: CGPoint) {
        guard let i = index(at: p), bubbles[i].pressedAt == nil else { return }
        held[ObjectIdentifier(t)] = i
        nearest[ObjectIdentifier(t)] = hypot(bubbles[i].center.x - p.x, bubbles[i].center.y - p.y)
        bubbles[i].pressedAt = CACurrentMediaTime()
        bubbles[i].need = bubbles[i].soft ? Bubble.softNeed(tries: bubbles[i].tries, .random(in: 0...1)) : .random(in: 0.08...0.26)
        press.impactOccurred(intensity: 0.35)
        burst.prepare()
        sound?.prime()
        animate()
    }

    @discardableResult
    private func release(_ key: ObjectIdentifier, burst popIt: Bool) -> Bool {
        nearest.removeValue(forKey: key)
        guard let i = held.removeValue(forKey: key), i < bubbles.count, let at = bubbles[i].pressedAt else { return false }
        bubbles[i].pressedAt = nil
        if bubbles[i].soft {
            // Let go too soon: the air slides back, a little less of it.
            if CACurrentMediaTime() - at >= Self.graze {
                bubbles[i].tries += 1
                press.impactOccurred(intensity: 0.2)
            }
        } else if popIt && CACurrentMediaTime() - at >= Self.graze {
            pop(i)
            return true
        }
        animate()
        return false
    }

    private func pop(_ i: Int, wrung: Bool = false) {
        guard !bubbles[i].popped else { return }
        bubbles[i].popped = true
        bubbles[i].pressedAt = nil
        lastPopped = i
        held = held.filter { $0.value != i }
        let dull = bubbles[i].soft
        burst.impactOccurred(intensity: wrung || dull ? .random(in: 0.45...0.7) : .random(in: 0.75...1))
        sound?.pop(volume: wrung ? .random(in: 0.45...0.85) : dull ? .random(in: 0.5...0.65) : 1)
        if let art {
            let fade = CATransition()
            fade.type = .fade
            fade.duration = 0.11
            bubbles[i].layer.add(fade, forKey: "pop")
            paint(bubbles[i], art)
        }
        onPop?()
        report()
        save()
        if !refilling, !bubbles.isEmpty, bubbles.allSatisfy(\.popped) {
            refilling = true
            // Popped to the last bubble: this sheet goes with the others.
            if BubbleKeepsakes.keep(BubbleKeepsakes.Sheet(cols: grid.cols, rows: grid.rows, seed: sheetSeed, at: .now)) { onKept?() }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(650))
                guard let self, self.refilling else { return }
                if self.rolledUp {
                    // Wrung out: open it to show, then fill it again.
                    self.setRolled(false, notify: true)
                    try? await Task.sleep(for: .milliseconds(900))
                    guard self.refilling else { return }
                }
                self.refill()
            }
        }
    }

    // MARK: Frames

    private func animate() {
        guard link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(tick))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }

    @objc private func tick() {
        let now = CACurrentMediaTime()
        var busy = rolledUp || roll > 0 || !cracking.isEmpty
        let dt = CGFloat(min(0.05, lastTick > 0 ? now - lastTick : 1.0 / 60))
        lastTick = now
        stepRoll(now, dt)
        for i in bubbles.indices where !bubbles[i].popped {
            let before = bubbles[i].squeeze
            if let at = bubbles[i].pressedAt {
                let t = min(1, (now - at) / bubbles[i].need)
                let rest = bubbles[i].rest
                bubbles[i].squeeze = rest + (1 - rest) * (1 - pow(1 - CGFloat(t), 4))
                busy = true
                if t >= 1 { pop(i); continue }
            } else if bubbles[i].squeeze > bubbles[i].rest {
                // Springs back.
                bubbles[i].squeeze = max(bubbles[i].rest, bubbles[i].squeeze - 12 * dt)
                busy = true
            }
            if bubbles[i].squeeze != before, let art { paint(bubbles[i], art) }
        }
        if !busy {
            link?.invalidate()
            link = nil
            lastTick = 0
        }
    }

    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil {
            finishRefill()
            link?.invalidate()
            link = nil
            lastTick = 0
            stopMotion()
        } else if rolledUp {
            startMotion()
            animate()
        }
    }

    // MARK: Rolled up

    private var tubeRadius: CGFloat {
        let rowH = (2 * Self.radius + Self.gap) * 0.866
        return max(CGFloat(grid.rows), 3) * rowH / (2 * .pi)
    }

    func setRolled(_ on: Bool, notify: Bool) {
        guard on != rolledUp else { return }
        rolledUp = on
        rollFrom = roll
        rollStart = CACurrentMediaTime()
        fingers = [:]
        if on {
            finishRefill()
            // Whatever was held lets go: the tube is wrung, not pressed.
            for k in Array(held.keys) { release(k, burst: false) }
            spin = 0
            twist = 0
            startMotion()
            sound?.prime()
        } else {
            stopMotion()
            devHold = false
            // Unwinds the shortest way round.
            spin = spin.remainder(dividingBy: 2 * .pi)
        }
        if notify { onRolled?(on) }
        animate()
    }

    /// Turns to `t`; only tightening wrings, so letting go and twisting
    /// back the other way squeezes again from flat.
    private func wring(to t: CGFloat) {
        let new = max(-Self.maxTwist, min(Self.maxTwist, t))
        let tighter = (new >= 0) == (twist >= 0) ? max(0, abs(new) - abs(twist)) : abs(new)
        twist = new
        lastWring = CACurrentMediaTime()
        guard rolledUp, tighter > 0 else { return }
        strain += tighter
        var gave: [Int] = []
        for i in bubbles.indices where !bubbles[i].popped && i < limits.count && limits[i] <= strain && !cracking.contains(i) {
            gave.append(i)
        }
        cracking.append(contentsOf: gave.shuffled())
        if !gave.isEmpty { animate() }
    }

    private func startMotion() {
        guard motion.isDeviceMotionAvailable, !motion.isDeviceMotionActive else { return }
        motion.deviceMotionUpdateInterval = 1.0 / 60
        motion.startDeviceMotionUpdates()
    }

    private func stopMotion() {
        if motion.isDeviceMotionActive { motion.stopDeviceMotionUpdates() }
    }

    private func stepRoll(_ now: CFTimeInterval, _ dt: CGFloat) {
        let target: CGFloat = rolledUp ? 1 : 0
        if roll != target {
            if UIAccessibility.isReduceMotionEnabled {
                roll = target
            } else {
                let t = min(1, (now - rollStart) / Self.rollTime)
                roll = rollFrom + (target - rollFrom) * Self.inOut(CGFloat(t))
                if t >= 1 { roll = target }
            }
            if roll == 0 { spin = 0; twist = 0 }
            layer.backgroundColor = roll > 0 ? nil : body.backgroundColor
        }
        if rolledUp {
            // The phone turned like a wheel, or tipped about the tube, wrings it.
            if let rate = motion.deviceMotion?.rotationRate {
                let a = abs(rate.z) >= abs(rate.x) ? rate.z : -rate.x
                let live = abs(a) - 0.35
                if live > 0 { wring(to: twist + CGFloat(live * (a > 0 ? 1 : -1)) * 1.4 * dt) }
            }
            if !devHold, now - lastWring > 0.4, twist != 0 {
                // Let go: it unwinds.
                twist *= exp(-dt * 4)
                if abs(twist) < 0.005 { twist = 0 }
            }
        }
        if !cracking.isEmpty, now >= nextCrack {
            let i = cracking.removeFirst()
            pop(i, wrung: true)
            nextCrack = now + .random(in: 0.012...0.045)
        }
        shape()
    }

    /// Strong ease-in-out, cubic-bezier(.77, 0, .175, 1).
    private static func inOut(_ x: CGFloat) -> CGFloat {
        let (x1, y1, x2, y2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0.77, 0, 0.175, 1)
        func bez(_ t: CGFloat, _ a: CGFloat, _ b: CGFloat) -> CGFloat {
            let u = 1 - t
            return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t
        }
        var lo: CGFloat = 0, hi: CGFloat = 1
        for _ in 0..<24 {
            let mid = (lo + hi) / 2
            if bez(mid, x1, x2) < x { lo = mid } else { hi = mid }
        }
        return bez((lo + hi) / 2, y1, y2)
    }

    /// Places the bubbles and the backing for how far it's rolled: each
    /// row bends round a circle as the curl tightens, so flat is flat and
    /// fully rolled is a tube as long as the sheet is wide.
    private func shape() {
        guard bounds.width > 0, !bubbles.isEmpty else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        if roll <= 0 {
            for b in bubbles where b.layer.transform.m22 != 1 || b.layer.isHidden || b.layer.position != b.center {
                b.layer.position = b.center
                b.layer.transform = CATransform3DIdentity
                b.layer.isHidden = false
                b.layer.opacity = 1
            }
            body.isHidden = true
            return
        }
        let R = tubeRadius, k = roll / R, cy = bounds.midY
        let left = bubbles.first?.center.x ?? 0, right = bubbles.map(\.center.x).max() ?? bounds.width
        let span = max(right - left, 1)
        let turn = spin * roll * roll
        /// How much the waist pulls in at the middle when wrung.
        let pinch = 0.16 * abs(twist) / Self.maxTwist * roll
        func waist(_ u: CGFloat) -> CGFloat { 1 - pinch * sin(.pi * max(0, min(1, u))) }
        for b in bubbles {
            let u = (b.center.x - left) / span
            let s = b.center.y - cy
            let phi = s * k + (turn + twist * (u - 0.5)) * roll
            let y = cy + sin(phi) / k * waist(u)
            let facing = cos(phi)
            b.layer.position = CGPoint(x: b.center.x, y: y)
            b.layer.isHidden = facing < 0.04
            b.layer.transform = CATransform3DMakeScale(1, max(0.04, facing) * (0.9 + 0.1 * waist(u)), 1)
            b.layer.opacity = Float(min(1, facing / 0.3))
        }
        // The backing: as tall as the curl reaches, pinched to the waist.
        let flatHalf = bounds.height / 2
        let reach = min(.pi / 2, CGFloat(grid.rows) * (2 * Self.radius + Self.gap) * 0.866 / 2 * k)
        let curled = sin(reach) / k + Self.radius * 0.6
        let half = curled + (flatHalf - curled) * (1 - roll) * (1 - roll)
        let corner = min(14, half) * roll
        let path = CGMutablePath()
        let x0: CGFloat = 0, x1 = bounds.width, steps = 24
        func edge(_ i: Int) -> (x: CGFloat, h: CGFloat) {
            let x = x0 + (x1 - x0) * CGFloat(i) / CGFloat(steps)
            return (x, half * waist((x - left) / span))
        }
        path.move(to: CGPoint(x: x0 + corner, y: cy - edge(0).h))
        for i in 1...steps { let e = edge(i); path.addLine(to: CGPoint(x: min(e.x, x1 - corner), y: cy - e.h)) }
        path.addQuadCurve(to: CGPoint(x: x1, y: cy - edge(steps).h + corner), control: CGPoint(x: x1, y: cy - edge(steps).h))
        path.addLine(to: CGPoint(x: x1, y: cy + edge(steps).h - corner))
        path.addQuadCurve(to: CGPoint(x: x1 - corner, y: cy + edge(steps).h), control: CGPoint(x: x1, y: cy + edge(steps).h))
        for i in stride(from: steps - 1, through: 0, by: -1) { let e = edge(i); path.addLine(to: CGPoint(x: max(e.x, x0 + corner), y: cy + e.h)) }
        path.addQuadCurve(to: CGPoint(x: x0, y: cy + edge(0).h - corner), control: CGPoint(x: x0, y: cy + edge(0).h))
        path.addLine(to: CGPoint(x: x0, y: cy - edge(0).h + corner))
        path.addQuadCurve(to: CGPoint(x: x0 + corner, y: cy - edge(0).h), control: CGPoint(x: x0, y: cy - edge(0).h))
        path.closeSubpath()
        bodyShape.path = path
        body.isHidden = false
    }
}

// MARK: - Keepsakes

/// Sheets popped to the last bubble, kept: the grid, the seed every
/// bubble's crinkles come from and the day, which is all it takes to draw
/// one again just as it was left.
enum BubbleKeepsakes {
    struct Sheet: Codable, Equatable {
        var cols: Int
        var rows: Int
        var seed: UInt64
        var at: Date
    }

    static let key = "agentGames.bubbles.kept"

    static func load() -> [Sheet] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Sheet].self, from: data)) ?? []
    }

    /// Adds a sheet, once: false when it's already kept.
    @discardableResult static func keep(_ s: Sheet) -> Bool {
        var all = load()
        guard !all.contains(where: { $0.seed == s.seed }) else { return false }
        all.append(s)
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: key) }
        return true
    }

    static func caption(_ i: Int, _ s: Sheet) -> String {
        String(localized: "Sheet \(i + 1)") + " · " + s.at.formatted(date: .abbreviated, time: .omitted)
    }

    #if DEBUG
    static func devFill() {
        var g = SeededRandom(seed: 7)
        let day: TimeInterval = 86400
        let all = (0..<5).map { k in
            Sheet(cols: 8, rows: 13, seed: UInt64(g.next() * 1e15) + 1, at: Date(timeIntervalSinceNow: -day * Double(5 - k) * 3))
        }
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: key) }
    }
    #endif

    @MainActor private static var pictures: [String: UIImage] = [:]

    /// The sheet as it was left: every bubble burst, over its backing.
    @MainActor static func picture(_ s: Sheet, art: BubbleArt, scale: CGFloat) -> UIImage {
        let k = "\(s.seed)-\(s.cols)x\(s.rows)-\(art.dark)-\(scale)"
        if let hit = pictures[k] { return hit }
        if pictures.count > 64 { pictures.removeAll() }
        let img = draw(s, art: art, scale: scale)
        pictures[k] = img
        return img
    }

    @MainActor private static func draw(_ s: Sheet, art: BubbleArt, scale: CGFloat) -> UIImage {
        let r = BubbleFilmView.radius, pitch = 2 * r + BubbleFilmView.gap, rowH = pitch * 0.866
        let used = CGFloat(s.cols - 1) * pitch + pitch / 2 + 2 * r
        let size = CGSize(width: used + 12, height: CGFloat(s.rows - 1) * rowH + 2 * r + 12)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            art.film.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let box = BubbleArt.box
            for j in 0..<s.rows {
                for i in 0..<s.cols {
                    let n = UInt64(j * s.cols + i)
                    guard let img = art.popped(seed: (s.seed ^ (n &* 0x9E37_79B9_7F4A_7C15)) >> 7) else { continue }
                    let c = CGPoint(x: 6 + r + CGFloat(i) * pitch + (j % 2 == 1 ? pitch / 2 : 0), y: 6 + r + CGFloat(j) * rowH)
                    UIImage(cgImage: img).draw(in: CGRect(x: c.x - box / 2, y: c.y - box / 2, width: box, height: box))
                }
            }
        }
    }
}

/// The kept sheets, newest first; one tapped opens large.
private struct BubbleKeepsakesView: View {
    let kept: [BubbleKeepsakes.Sheet]
    @Binding var viewing: Int?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var art: BubbleArt?
    @State private var shown = false

    var body: some View {
        ZStack {
            Theme.Surface.background
            if let art {
                if let i = viewing, kept.indices.contains(i) {
                    Image(uiImage: BubbleKeepsakes.picture(kept[i], art: art, scale: displayScale))
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .padding(12)
                        .transition(.opacity)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(BubbleKeepsakes.caption(i, kept[i]))
                        .accessibilityIdentifier("bubbleKeepsakeLarge")
                } else {
                    grid(art)
                }
            }
        }
        .task(id: scheme) {
            art = await BubbleArt.make(dark: scheme == .dark, scale: displayScale)
        }
    }

    private func grid(_ art: BubbleArt) -> some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 136), spacing: 14, alignment: .top)], spacing: 20) {
                ForEach(Array(kept.indices.reversed().enumerated()), id: \.element) { pair in
                    let k = pair.offset, i = pair.element
                    Button {
                        Haptics.selection()
                        withAnimation(BubbleWrapSheet.fade) { viewing = i }
                    } label: {
                        VStack(spacing: 6) {
                            Image(uiImage: BubbleKeepsakes.picture(kept[i], art: art, scale: displayScale / 2))
                                .resizable()
                                .scaledToFit()
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            VStack(spacing: 1) {
                                Text("Sheet \(i + 1)")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(Theme.Text.primary)
                                Text(kept[i].at.formatted(date: .abbreviated, time: .omitted))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(Theme.Text.tertiary)
                            }
                        }
                    }
                    .buttonStyle(.pressable)
                    .accessibilityIdentifier("bubbleKeepsake")
                    // They come onto the shelf one after another.
                    .opacity(shown ? 1 : 0)
                    .offset(y: shown || reduce ? 0 : 6)
                    .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22).delay(Double(min(k, 12)) * 0.025), value: shown)
                }
            }
            .padding(14)
        }
        .scrollIndicators(.hidden)
        .onAppear { DispatchQueue.main.async { shown = true } }
        .onDisappear { shown = false }
    }
}

// MARK: - Art

/// Bubble pictures: photographs of real bubble wrap, intact and popped,
/// shot on a flat colour and keyed out to the least opacity that gives the
/// photo back, so the film's own backing shows through them in either look.
/// Two sheets in `AgentGames/`; a squeezed bubble is drawn from an
/// intact one, lower and wider with a dent under the finger. Drawn once per
/// look, off the main thread, and kept.
final class BubbleArt: @unchecked Sendable {
    /// Sprite cells are 192px with the bubble 75px in radius.
    static let box: CGFloat = BubbleFilmView.radius * 192 / 75
    let dark: Bool
    let scale: CGFloat
    /// The flat film between bubbles over its backing.
    let film: UIColor
    /// Per photo, per squeeze level.
    let intact: [[CGImage]]
    let poppedArt: [CGImage]

    @MainActor private static var cache: [String: BubbleArt] = [:]
    @MainActor private static var making: [String: Task<BubbleArt, Never>] = [:]

    @MainActor static func cached(dark: Bool, scale: CGFloat) -> BubbleArt? { cache[key(dark, scale)] }

    @MainActor static func make(dark: Bool, scale: CGFloat) async -> BubbleArt {
        let k = key(dark, scale)
        if let hit = cache[k] { return hit }
        let task = making[k] ?? Task.detached(priority: .userInitiated) { BubbleArt(dark: dark, scale: scale) }
        making[k] = task
        let art = await task.value
        cache[k] = art
        making[k] = nil
        return art
    }

    private static func key(_ dark: Bool, _ scale: CGFloat) -> String { "\(dark)-\(scale)" }

    func popped(seed: UInt64) -> CGImage? {
        poppedArt.isEmpty ? nil : poppedArt[Int(seed % UInt64(poppedArt.count))]
    }

    func intact(seed: UInt64, level: Int) -> CGImage? {
        guard !intact.isEmpty else { return nil }
        let film = intact[Int((seed >> 9) % UInt64(intact.count))]
        return film[min(max(level, 0), film.count - 1)]
    }

    /// The backing seen through the flat film: a printed sheet with a fine
    /// grid of lighter dots, as a pattern colour.
    static func film(dark: Bool) -> UIColor {
        let f: (CGFloat, CGFloat, CGFloat) = dark ? (0.180, 0.236, 0.310) : (0.409, 0.551, 0.676)
        let g: (CGFloat, CGFloat, CGFloat) = dark ? (0.211, 0.267, 0.341) : (0.471, 0.613, 0.738)
        let pitch: CGFloat = 10, dot: CGFloat = 2.3
        let format = UIGraphicsImageRendererFormat()
        format.opaque = true
        let tile = UIGraphicsImageRenderer(size: CGSize(width: pitch, height: pitch), format: format).image { ctx in
            UIColor(red: f.0, green: f.1, blue: f.2, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: pitch, height: pitch))
            UIColor(red: g.0, green: g.1, blue: g.2, alpha: 1).setFill()
            ctx.cgContext.fillEllipse(in: CGRect(x: pitch / 2 - dot, y: pitch / 2 - dot, width: dot * 2, height: dot * 2))
        }
        return UIColor(patternImage: tile)
    }

    /// The cells of a sprite sheet in the app's `AgentGames` folder: four
    /// across, as many rows as it has.
    static func sheet(_ name: String) -> [CGImage] {
        guard let url = Bundle.main.url(forResource: name, withExtension: "webp", subdirectory: "AgentGames"),
              let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return [] }
        let cell = image.width / 4
        return (0..<(4 * (image.height / cell))).compactMap { k in
            image.cropping(to: CGRect(x: (k % 4) * cell, y: (k / 4) * cell, width: cell, height: cell))
        }
    }

    private init(dark: Bool, scale: CGFloat) {
        self.dark = dark
        self.scale = scale
        film = Self.film(dark: dark)
        let side = Int(ceil(Self.box * scale))
        intact = Self.sheet("intact").map { photo in
            (0..<BubbleFilmView.levels).compactMap { level in
                Self.draw(photo, side: side, press: CGFloat(level) / CGFloat(BubbleFilmView.levels - 1))
            }
        }
        poppedArt = Self.sheet("popped").compactMap { Self.draw($0, side: side, press: 0) }
    }

    /// A photo at the sprite's size; pressed (0...1) it sinks: a little
    /// wider and fainter, its highlights going flat, with a soft dent where
    /// the finger is.
    private static func draw(_ photo: CGImage, side: Int, press p: CGFloat) -> CGImage? {
        guard let ctx = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.interpolationQuality = .high
        let s = CGFloat(side), k = 1 + 0.05 * p
        ctx.setAlpha(1 - 0.22 * p)
        ctx.draw(photo, in: CGRect(x: s * (1 - k) / 2, y: s * (1 - k) / 2, width: s * k, height: s * k))
        if p > 0 {
            ctx.setAlpha(1)
            ctx.setBlendMode(.sourceAtop)
            let r = s * 75 / 192, c = CGPoint(x: s / 2, y: s / 2)
            let colors = [UIColor(white: 0, alpha: 0.28 * p).cgColor, UIColor(white: 0, alpha: 0).cgColor] as CFArray
            if let g = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: [0, 1]) {
                ctx.drawRadialGradient(g, startCenter: c, startRadius: 0, endCenter: c, endRadius: r * 0.75, options: [])
            }
        }
        return ctx.makeImage()
    }
}

struct SeededRandom {
    var state: UInt64
    init(seed: UInt64) { state = seed == 0 ? 0x9E37_79B9_7F4A_7C15 : seed }
    /// 0..<1
    mutating func next() -> CGFloat {
        state ^= state << 13
        state ^= state >> 7
        state ^= state << 17
        return CGFloat(state >> 11) / CGFloat(1 << 53)
    }
}

// MARK: - Sound

/// The bubbles' pop, recorded: twelve real pops of bubble wrap
/// (`AgentGames/pop01…12.wav`, cut from CC0 recordings on Freesound —
/// "Bubble wrap" by Macif and "Popping Bubble Wrap" by Dwums96), because a
/// real pop is an instant crack, bright around 6–8 kHz, gone to -20 dB in
/// two or three milliseconds, then a faint plastic tail, and nothing made up
/// from noise or a tone sounded like it.
/// Ambient audio: it obeys the silent switch and mixes with music.
@MainActor
final class PopSound {
    private let engine = AVAudioEngine()
    private var players: [AVAudioPlayerNode] = []
    private var buffers: [AVAudioPCMBuffer] = []
    private var next = 0
    private var running = false
    private let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!

    func start() {
        guard !running else { return }
        let session = AVAudioSession.sharedInstance()
        // Only take over the default; a chat reading aloud keeps its own.
        if session.category == .soloAmbient {
            try? session.setCategory(.ambient, options: [.mixWithOthers])
        }
        try? session.setActive(true, options: [])
        if buffers.isEmpty {
            buffers = (1...12).compactMap { Self.recorded(String(format: "pop%02d", $0), format) }
        }
        if players.isEmpty {
            for _ in 0..<6 {
                let p = AVAudioPlayerNode()
                engine.attach(p)
                engine.connect(p, to: engine.mainMixerNode, format: format)
                players.append(p)
            }
        }
        do {
            try engine.start()
            players.forEach { $0.play() }
            running = true
        } catch {
            running = false
        }
    }

    /// The engine can stop under us (a call, a route change).
    func prime() {
        if !running || !engine.isRunning { running = false; start() }
    }

    /// Below 1 for the softer crackle of a wrung tube.
    func pop(volume: Float = 1) {
        prime()
        guard running, let buf = buffers.randomElement() else { return }
        let p = players[next % players.count]
        next &+= 1
        p.volume = volume
        p.scheduleBuffer(buf, at: nil, options: .interrupts)
        if !p.isPlaying { p.play() }
    }

    func stop() {
        guard running else { return }
        players.forEach { $0.stop() }
        engine.stop()
        running = false
    }

    /// A recording in `AgentGames/`, read into the players' format.
    private static func recorded(_ name: String, _ format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "AgentGames"),
              let file = try? AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false),
              file.processingFormat.sampleRate == format.sampleRate, file.processingFormat.channelCount == format.channelCount,
              let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buf)) != nil
        else { return nil }
        return buf
    }
}
