import SwiftUI

/// A page's title in the middle of the bar, drawn as Amp draws it on a
/// phone: a glass capsule floating over the conversation, the name on top
/// and, under it, what the page is about as small marked tokens — where it
/// lives (a folder), what answers (a model's or an agent's mark), whether it
/// is pinned. One grey line of words joined by dots read as a footnote; the
/// marks read at a glance and the capsule makes the whole thing one control.
///
/// The capsule hugs its content and never grows past `maxWidth`, so a short
/// title stays a small pill and a long one truncates instead of running
/// under the buttons either side.
struct TitleCapsule<Meta: View>: View {
    let title: String
    var chevron = false
    let maxWidth: CGFloat
    /// What a tap does: a capsule that acts is a button whose press dims it
    /// whole. A capsule with a menu takes none: it is the label of a UIKit
    /// button (`CapsuleMenuButton`), pressed and lifted by the system.
    var action: (() -> Void)? = nil
    /// The title alone, running right to left when it doesn't fit
    /// (`MarqueeText`): a conversation's title bar (Discord: Alex).
    var marquee = false
    @ViewBuilder var meta: Meta
    /// What the bar's slot lets the glass have (`BarSlotRoom`). A capsule
    /// not yet measured starts from the last slot any capsule measured: a
    /// page pushed onto the same bar opens at the right size.
    @State private var room: SlotRoom = SlotRoom.last

    /// The glass's height, nil where nothing clips (as tall as the circles
    /// either side, more if the type needs it). In a slot that clips
    /// shorter (an iPhone Duo's title strip, ~33pt) the glass fits inside
    /// it with `clearance` free above and below for the rim. Not measured
    /// yet, it takes a height no bar has been seen to clip: a capsule a
    /// little short for a frame beats one cut flat.
    private var glassHeight: CGFloat? {
        switch room.kind {
        case .free: nil
        case .unknown: TitleCapsuleHeight.unmeasured
        case .clipped(let h): min(Self.height, max(TitleCapsuleHeight.least, h - Self.rimClearance * 2))
        }
    }

    var body: some View {
        glass
            // A clip that hugs the capsule's own frame (the item's host, sized
            // by the capsule) moves with it: shrinking the frame only shrank
            // the clip, down and down, and the glass filled it edge to edge.
            // There the frame keeps its size and the glass is drawn inside it.
            //
            // Never the label of a SwiftUI Menu: the bar holds a Menu's button
            // at 36pt and shows the label through it around every open and
            // close. A capsule with a menu is a `CapsuleMenuButton`'s label.
            .padding(.vertical, room.hugged ? Self.rimClearance : 0)
            .contentShape(Capsule())
            // Held for its menu, the capsule lifts as a capsule. The default
            // preview is the view's rectangle with small corners, which cut
            // the glass's rounded top and bottom off.
            .contentShape(.contextMenuPreview, Capsule())
            .background(BarSlotRoom { new in
                guard room != new else { return }
                SlotRoom.last = new
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) { room = new }
            })
    }

    /// The content on its glass, still glass either way; a title that acts
    /// is a button over it.
    @ViewBuilder private var glass: some View {
        if TitleCapsuleHeight.flat {
            if let action {
                Button(action: action) { content.background(Capsule().fill(.regularMaterial)) }
                    .buttonStyle(PressableStyle(scale: 0.97, dim: 1))
            } else {
                content.background(Capsule().fill(.regularMaterial))
            }
        } else if let action {
            // A button over still glass, pressed as a row is: the whole
            // capsule dims under the finger, as it did when it was first a
            // title that acted. Interactive glass flashed bright and swelled
            // at once instead, and the capsule read stiff.
            Button(action: action) { content.floatingChrome(Capsule(), interactive: false) }
                .buttonStyle(.pressableRow)
        } else {
            content.floatingChrome(Capsule(), interactive: false)
        }
    }

    /// The title and its marks, sized as the glass.
    private var content: some View {
        CappedWidth(cap: max(80, maxWidth - Self.inset * 2)) {
            if let glassHeight {
                // Short glass: the roomiest layout whose height fits inside
                // it. Type that ran past the glass spilled over its rim,
                // where a clip cuts first.
                ViewThatFits(in: .vertical) {
                    lines(.subheadline, gap: 1, meta: true)
                    lines(.footnote, gap: 0, meta: true)
                    lines(.caption, gap: -2, meta: true)
                    lines(.footnote, gap: 0, meta: false)
                    lines(.caption2, gap: 0, meta: false).minimumScaleFactor(0.6)
                }
                .frame(maxHeight: max(0, glassHeight - TitleCapsuleHeight.inner * 2))
            } else {
                lines(.subheadline, gap: 1, meta: true)
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .padding(.horizontal, Self.inset)
        // As tall as the bar's circle buttons either side, so the three
        // read as one row of glass; fitted to a clipping slot, its room.
        .frame(height: glassHeight)
        .frame(minHeight: glassHeight == nil ? Self.height : nil)
    }

    /// The title and, under it, the meta tokens; `inner` free above and
    /// below, so the type never reaches the glass's rim.
    private func lines(_ titleStyle: Font.TextStyle, gap: CGFloat, meta showsMeta: Bool) -> some View {
        VStack(spacing: gap) {
            HStack(spacing: 3) {
                if marquee {
                    MarqueeText(text: title, style: titleStyle)
                } else {
                    Text(title)
                        .font(Font.system(titleStyle).weight(.semibold))
                        .lineLimit(1)
                }
                if chevron {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(Theme.Text.tertiary)
                }
            }
            if showsMeta && !marquee {
                HStack(spacing: 8) { meta }
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }
        }
    }

    static var inset: CGFloat { 14 }
    /// The bar's glass circle buttons (iOS 26 toolbar items).
    static var height: CGFloat { TitleCapsuleHeight.full }
    static var rimClearance: CGFloat { TitleCapsuleHeight.clearance }
}

/// How much height a bar's slot lets the title capsule's glass have.
struct SlotRoom: Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// Not in a window yet.
        case unknown
        /// Nothing clips it under 200pt.
        case free
        /// Centred on the capsule, this much is left uncut.
        case clipped(CGFloat)
    }
    var kind: Kind
    /// Something clips at the capsule's own frame and follows its size.
    var hugged = false

    static let unknown = SlotRoom(kind: .unknown)
    /// The last slot measured: where a new capsule starts. Read and
    /// written on the main thread only (view init, the probe's report).
    nonisolated(unsafe) static var last = SlotRoom.unknown
}

/// How tall a shape centred on this view can be before something above it
/// clips it. Every layer up to the window that clips to its bounds or
/// wears a mask cuts the room down — UIKit's views and the layers SwiftUI
/// and the bar draw without one. The bar's title slot does on an iPhone
/// Duo (its strip clipped the capsule to ~33pt), not on other phones.
///
/// Measured again whenever any of those layers moves or resizes (watched),
/// on every layout and update, and while one is animating once a frame
/// until it settles; mid-animation the room only shrinks, never grows, so
/// glass that grew ahead of a widening clip is never cut by it.
private struct BarSlotRoom: UIViewRepresentable {
    let report: (SlotRoom) -> Void

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        view.report = report
        return view
    }

    func updateUIView(_ view: Probe, context: Context) {
        view.report = report
        view.measure()
    }

    final class Probe: UIView {
        var report: (SlotRoom) -> Void = { _ in }
        private var last: SlotRoom?
        private var watches: [NSKeyValueObservation] = []
        private var watched: [ObjectIdentifier] = []
        private var measuring = false
        private var settleQueued = false
        private var awaitingTransition = false
        /// Frames left to re-measure through an animation: one that never
        /// ends (a shimmer above) must not keep the phone measuring.
        private var settleBudget = 60
        private var logged = 0
        private var healLogged = 0
        private var healQueued = false
        private var lastHeal: HealKey?
        /// Each clipping layer's height at the last measure, and ours: one
        /// that changes by just what we did is sized by us.
        private var seen: [ObjectIdentifier: CGFloat] = [:]
        private var ownHeight: CGFloat?
        private var follows: Set<ObjectIdentifier> = []

        private struct HealKey: Equatable {
            let barW: Int
            let avail: Int
            let wantW: Int
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            registerForTraitChanges([UITraitVerticalSizeClass.self, UITraitHorizontalSizeClass.self, UITraitPreferredContentSizeCategory.self]) { (probe: Probe, _: UITraitCollection) in
                probe.measure()
            }
        }

        required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() { super.didMoveToWindow(); measure() }
        override func didMoveToSuperview() { super.didMoveToSuperview(); measure() }
        override func layoutSubviews() { super.layoutSubviews(); measure() }
        override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); measure() }

        func measure() {
            guard !measuring else { return }
            guard let window else {
                watches = []
                watched = []
                return
            }
            measuring = true
            defer { measuring = false }
            #if DEBUG
            DevBarClip.apply(from: self)
            #endif
            let top = window.layer
            let me = layer.convert(layer.bounds, to: top)
            var room = CGFloat.infinity
            var hugged = false
            var animating = !(layer.animationKeys() ?? []).isEmpty
            var cutters: [String] = []
            var chain: [CALayer] = []
            var heights: [ObjectIdentifier: CGFloat] = [:]
            var current = layer.superlayer
            while let l = current, l !== top {
                chain.append(l)
                if !(l.animationKeys() ?? []).isEmpty { animating = true }
                var box: CGRect?
                if l.masksToBounds { box = l.convert(l.bounds, to: top) }
                if let mask = l.mask {
                    chain.append(mask)
                    if !(mask.animationKeys() ?? []).isEmpty { animating = true }
                    let m = l.convert(mask.frame, to: top)
                    box = box.map { $0.intersection(m) } ?? m
                }
                if let box, !box.isNull, me.height > 0 {
                    let id = ObjectIdentifier(l)
                    heights[id] = box.height
                    // Sized by us: it changed by what our frame changed by.
                    if let was = seen[id], let own = ownHeight, abs(own - me.height) > 0.5,
                       abs((box.height - was) - (me.height - own)) < 0.5 {
                        follows.insert(id)
                    }
                    let hugs = abs(box.minY - me.minY) < 0.5 && abs(box.maxY - me.maxY) < 0.5
                    if hugs || follows.contains(id) {
                        hugged = true
                    } else {
                        let r = 2 * min(me.midY - box.minY, box.maxY - me.midY)
                        if r < room { room = r }
                        if r < 200 { cutters.append("\(Self.name(of: l)) \(Int(box.height))") }
                    }
                }
                current = l.superlayer
            }
            seen = heights
            ownHeight = me.height
            watch(chain + [top])

            var value = SlotRoom(kind: room < 200 ? .clipped(max(0, room)) : .free, hugged: hugged)
            #if DEBUG
            // BINY_DEV_BAR_CLIP_NOFIT: the clip without the fit, as it was.
            if ProcessInfo.processInfo.environment["BINY_DEV_BAR_CLIP_NOFIT"] != nil { value = SlotRoom(kind: .free) }
            #endif
            // A page in flight (a push, a pop, a back swipe held or let go)
            // is clipped by the move — the page's rounded corners, the
            // containers the transition builds — not by its bar. Its room
            // is kept as it was, and measured again once the transition has
            // ended or been cancelled: what the transition takes down
            // (a mask, a container) changes no bounds or position, so
            // nothing else would ask again, and the capsule kept the clip
            // for good, in the tighter lines a clip calls for.
            if let coordinator = transitionCoordinator {
                if let last { value = last }
                awaitTransition(coordinator)
            }
            // While a layer above animates, its model is where it ends up,
            // not where it is: a clip on its way up from smaller still cuts.
            // Shrink at once, grow only once it has settled.
            if animating, settleBudget > 0 {
                if let last, Self.grows(from: last, to: value) { value = last }
                settle()
            } else if !animating {
                settleBudget = 60
            }
            // Horizontal bar growth leaves vertical `SlotRoom` unchanged, so
            // check for a stuck narrow `navigationItem.titleView` before the
            // vertical early return.
            if transitionCoordinator == nil, !animating {
                scheduleTitleViewHeal()
            }
            guard last != value else { return }
            last = value
            if case .clipped(let h) = value.kind, h < TitleCapsuleHeight.full + 2 * TitleCapsuleHeight.clearance || value.hugged, logged < 6 {
                logged += 1
                Log.view.info("title capsule: slot clips at \(Int(h))pt\(value.hugged ? ", hugged" : "") — \(cutters.joined(separator: ", "))")
            } else if value.hugged, logged < 6 {
                logged += 1
                Log.view.info("title capsule: a clip hugs the capsule")
            }
            DispatchQueue.main.async { [report] in report(value) }
        }

        /// The transition the bar's page is in, if any: the bar's
        /// navigation controller is up the responder chain.
        private var transitionCoordinator: UIViewControllerTransitionCoordinator? {
            var next: UIResponder? = self
            while let r = next {
                if let vc = r as? UIViewController, let c = vc.transitionCoordinator { return c }
                next = r.next
            }
            return nil
        }

        /// Measures again when the transition ends or is cancelled.
        private func awaitTransition(_ coordinator: UIViewControllerTransitionCoordinator) {
            guard !awaitingTransition else { return }
            awaitingTransition = true
            let queued = coordinator.animate(alongsideTransition: nil) { [weak self] _ in
                // After the completion UIKit takes the transition's views
                // down; measure once they are gone.
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        self?.awaitingTransition = false
                        self?.measure()
                    }
                }
            }
            if !queued {
                // Too late to queue on it: look again shortly.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                    MainActor.assumeIsolated {
                        self?.awaitingTransition = false
                        self?.measure()
                    }
                }
            }
        }

        /// Measured again next frame while anything above is animating.
        private func settle() {
            guard !settleQueued else { return }
            settleQueued = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60) { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.settleQueued = false
                    self.settleBudget -= 1
                    self.measure()
                }
            }
        }

        /// Watches every layer above (and their masks) for a move or a new
        /// size: a strip that shrinks doesn't lay this view out again.
        private func watch(_ chain: [CALayer]) {
            let ids = chain.map(ObjectIdentifier.init)
            guard ids != watched else { return }
            watched = ids
            watches = chain.flatMap { l -> [NSKeyValueObservation] in
                [l.observe(\.bounds) { [weak self] _, _ in self?.moved() },
                 l.observe(\.position) { [weak self] _, _ in self?.moved() }]
            }
        }

        private func moved() {
            MainActor.assumeIsolated { measure() }
        }

        private static func grows(from old: SlotRoom, to new: SlotRoom) -> Bool {
            switch (old.kind, new.kind) {
            case (.clipped, .free): true
            case (.clipped(let a), .clipped(let b)): b > a
            default: false
            }
        }

        private static func name(of layer: CALayer) -> String {
            if let view = layer.delegate as? UIView { return "\(type(of: view))" }
            return "\(type(of: layer))"
        }

        private func scheduleTitleViewHeal() {
            guard !healQueued else { return }
            healQueued = true
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.healQueued = false
                    self.healTitleViewIfStuck()
                }
            }
        }

        /// iOS 26/27 puts `ToolbarItem(placement: .principal)` in
        /// `navigationItem.titleView` (`UIKitBarItemHost`) with
        /// `translatesAutoresizingMaskIntoConstraints = true`. UIKit wraps it
        /// in `_UITAMICAdaptorView` with an active `width == <frame.width>`
        /// constraint. After any brief narrow pass (a push, Duo fold/split
        /// resize, or before buttons move to the right rail), that narrow width
        /// sticks even once the bar has room — until a later title change
        /// alters the ideal width. Even when `.fixedSize` visually widens the
        /// capsule past it, the narrow title control still drops taps at the
        /// capsule's edges.
        private func healTitleViewIfStuck() {
            guard let window, transitionCoordinator == nil else { return }
            guard let bar = sequence(first: superview, next: { $0?.superview }).lazy.compactMap({ $0 as? UINavigationBar }).first else { return }
            guard let item = bar.topItem, let tv = item.titleView,
                  isDescendant(of: tv), tv.translatesAutoresizingMaskIntoConstraints else { return }
            guard bar.bounds.width > 0, tv.bounds.width > 0 else { return }
            guard let avail = Self.availableTitleWidth(in: bar, item: item, titleView: tv, window: window),
                  avail > tv.bounds.width + 1 else {
                lastHeal = nil
                return
            }
            let queryH = bar.bounds.height > 0 ? bar.bounds.height : CGFloat.greatestFiniteMagnitude
            let target = tv.sizeThatFits(CGSize(width: avail, height: queryH))
            let wantW = ceil(min(target.width, avail))
            guard wantW > tv.bounds.width + 1 else {
                lastHeal = nil
                return
            }
            let key = HealKey(barW: Int(bar.bounds.width.rounded()), avail: Int(avail.rounded()), wantW: Int(wantW.rounded()))
            guard lastHeal != key else { return }
            lastHeal = key
            let oldW = Int(tv.bounds.width.rounded())
            let wantH: CGFloat = if tv.bounds.height > 0 {
                (last?.kind == .free && target.height > tv.bounds.height + 1) ? ceil(target.height) : tv.bounds.height
            } else {
                ceil(target.height)
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            tv.frame.size = CGSize(width: wantW, height: wantH)
            tv.invalidateIntrinsicContentSize()
            bar.setNeedsLayout()
            bar.layoutIfNeeded()
            CATransaction.commit()
            if healLogged < 6 {
                healLogged += 1
                Log.view.info("title capsule: widened stuck titleView \(oldW)pt -> \(Int(tv.bounds.width.rounded()))pt (avail \(Int(avail))pt, bar \(Int(bar.bounds.width))pt)")
            }
        }

        /// Horizontal width free for `titleView` inside `bar`, ignoring items
        /// stacked down iPhone Duo's vertical right rail.
        private static func availableTitleWidth(in bar: UINavigationBar, item: UINavigationItem, titleView: UIView, window: UIWindow) -> CGFloat? {
            let winInsets = window.safeAreaInsets
            let barRight = bar.convert(bar.bounds, to: window).maxX
            var onRail = winInsets.right > 40 && winInsets.left < 1
                && barRight >= window.bounds.width - winInsets.right - 1
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_RAIL"] != nil {
                onRail = winInsets.right > 40 && barRight >= window.bounds.width - winInsets.right - 1
            }
            #endif
            let railStartInWindow = window.bounds.maxX - winInsets.right
            let railOverlap = onRail ? max(0, barRight - railStartInWindow) : 0
            let rightBound = bar.bounds.maxX - max(bar.layoutMargins.right, railOverlap)

            let leading = item.leadingItemGroups.flatMap(\.barButtonItems) + (item.leftBarButtonItems ?? [])
            let trailing = item.trailingItemGroups.flatMap(\.barButtonItems) + (item.rightBarButtonItems ?? [])
            let titleRect = titleView.convert(titleView.bounds, to: bar)
            func sameRow(_ items: [UIBarButtonItem]) -> [CGRect] {
                items.filter { !$0.isHidden }
                    .compactMap { $0.frame(in: bar) }
                    .filter {
                        !$0.isNull && !$0.isEmpty && $0.origin != .zero
                            && $0.minY < titleRect.maxY && $0.maxY > titleRect.minY
                            && $0.minX < rightBound
                    }
            }
            let leadingFrames = sameRow(leading)
            let trailingFrames = sameRow(trailing)
            // On a horizontal bar, if visible buttons have no valid frame yet
            // (unlaid out or folded into overflow), wait rather than widening
            // across them. On a Duo rail they sit down the side, not on this row.
            if !onRail {
                if leading.contains(where: hasVisibleContent), leadingFrames.isEmpty { return nil }
                if trailing.contains(where: hasVisibleContent), trailingFrames.isEmpty { return nil }
            }
            let leftItemMax = leadingFrames.map(\.maxX).max()
            let backRight: CGFloat = (!onRail && bar.backItem != nil && !item.hidesBackButton) ? bar.layoutMargins.left + 44 : 0
            let leftEdge = max(bar.layoutMargins.left, leftItemMax ?? 0, backRight)
            let rightItemMin = trailingFrames.map(\.minX).min()
            let rightEdge = min(rightBound, rightItemMin ?? rightBound)
            let leftGap: CGFloat = (leftItemMax != nil || backRight > 0) ? 16 : 8
            let rightGap: CGFloat = rightItemMin != nil ? 16 : 8
            let gap = (rightEdge - leftEdge - leftGap - rightGap).rounded(.down)
            return gap > 0 ? gap : nil
        }

        private static func hasVisibleContent(_ item: UIBarButtonItem) -> Bool {
            guard !item.isHidden else { return false }
            if let view = item.customView {
                return !view.isHidden && view.bounds.width > 0.5 && view.bounds.height > 0.5
            }
            return item.image != nil || item.menu != nil || item.title?.isEmpty == false
        }
    }
}

/// TitleCapsule's sizes, shared with the probe.
private enum TitleCapsuleHeight {
    /// The bar's glass circle buttons (iOS 26 toolbar items).
    static let full: CGFloat = 44
    /// Kept between the glass and a clipping edge: the rim's highlight and
    /// shadow run a little past the shape.
    static let clearance: CGFloat = 2
    /// Kept between the type and the glass's rim.
    static let inner: CGFloat = 1.5
    /// Before the slot is measured: under the ~33pt the Duo's strip has
    /// been seen to clip at, less the clearance either side.
    static let unmeasured: CGFloat = 29
    /// Never less than this, however little the clip leaves.
    static let least: CGFloat = 16
    /// BINY_DEV_FLAT_CAPSULE=1 (debug): flat material in place of the glass,
    /// the control the header tests' glass check must fail on.
    #if DEBUG
    static let flat = ProcessInfo.processInfo.environment["BINY_DEV_FLAT_CAPSULE"] == "1"
    #else
    static let flat = false
    #endif
}

#if DEBUG
/// BINY_DEV_BAR_CLIP=<pt>: the bar's title slot clips to a band that tall,
/// centred, as an iPhone Duo's title strip does (~33pt) — the simulator's
/// bars don't. The mask goes on the nearest ancestor that holds the slot.
enum DevBarClip {
    static let height: CGFloat? = ProcessInfo.processInfo.environment["BINY_DEV_BAR_CLIP"].flatMap { Double($0) }.map { CGFloat($0) }

    static func apply(from probe: UIView) {
        guard let height else { return }
        var view = probe.superview
        // The toolbar item's host: the first ancestor that is a UIKit bar
        // part, not SwiftUI's own hosting views.
        while let v = view {
            let name = NSStringFromClass(type(of: v))
            if !name.contains("Hosting"), !name.contains("SwiftUI"), v.bounds.height > 0 {
                if v.layer.mask == nil || v.layer.mask?.name != "devBarClip" {
                    let mask = CALayer()
                    mask.name = "devBarClip"
                    mask.backgroundColor = UIColor.black.cgColor
                    v.layer.mask = mask
                }
                let mid = probe.convert(CGPoint(x: probe.bounds.midX, y: probe.bounds.midY), to: v).y
                let frame = CGRect(x: -2000, y: mid - height / 2, width: v.bounds.width + 4000, height: height)
                // Set only when it moved: the probe watches the mask.
                if v.layer.mask?.frame != frame {
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    v.layer.mask?.frame = frame
                    CATransaction.commit()
                }
                return
            }
            view = v.superview
        }
    }
}
#endif

/// One token under a capsule title: a small mark and, when there is one,
/// a word. The word gives way first when the capsule runs out of room,
/// down to a few letters, and then goes.
struct TitleToken<Icon: View>: View {
    var text: String?
    var icon: Icon

    init(text: String?, @ViewBuilder icon: () -> Icon) {
        self.text = text
        self.icon = icon()
    }

    var body: some View {
        TokenLayout {
            icon.imageScale(.small)
            if let text, !text.isEmpty {
                Text(text).truncationMode(.tail)
            }
        }
    }
}

/// A token's mark and word side by side. Too narrow for a few letters, the
/// word goes and the mark stays: an ellipsis alone after a folder read as a
/// stray dot.
private struct TokenLayout: Layout {
    static let gap: CGFloat = 3
    static let minWord: CGFloat = 24

    private func sizes(_ proposal: ProposedViewSize, _ subviews: Subviews) -> (CGSize, CGSize?) {
        let mark = subviews[0].sizeThatFits(.unspecified)
        guard subviews.count > 1 else { return (mark, nil) }
        guard let width = proposal.width else {
            return (mark, subviews[1].sizeThatFits(ProposedViewSize(width: nil, height: proposal.height)))
        }
        let room = width - mark.width - Self.gap
        // A short word ("模型") is narrower than the floor: it goes only
        // when it doesn't fit whole.
        let whole = subviews[1].sizeThatFits(ProposedViewSize(width: nil, height: proposal.height))
        guard room >= min(Self.minWord, whole.width) else { return (mark, nil) }
        return (mark, room >= whole.width ? whole : subviews[1].sizeThatFits(ProposedViewSize(width: room, height: proposal.height)))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let (mark, word) = sizes(proposal, subviews)
        guard let word else { return mark }
        return CGSize(width: mark.width + Self.gap + word.width, height: max(mark.height, word.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let (mark, word) = sizes(ProposedViewSize(width: bounds.width, height: proposal.height), subviews)
        subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(mark))
        guard subviews.count > 1 else { return }
        if let word {
            subviews[1].place(at: CGPoint(x: bounds.minX + mark.width + Self.gap, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(word))
        } else {
            // Out of room: the word is placed out of sight, with no size.
            subviews[1].place(at: CGPoint(x: -10_000, y: -10_000), proposal: .zero)
        }
    }
}

extension TitleToken where Icon == Image {
    init(_ text: String?, systemImage: String) {
        self.text = text
        icon = Image(systemName: systemImage)
    }
}

/// Lays its one child out at its own width, never wider than `cap` (or the
/// width offered, if less): a `.frame(maxWidth:)` would stretch to the cap
/// whenever more is offered, and the bar offers its middle item all it has.
private struct CappedWidth: Layout {
    let cap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let width = min(proposal.width ?? cap, cap)
        let size = child.sizeThatFits(ProposedViewSize(width: width, height: proposal.height))
        return CGSize(width: min(size.width, width), height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// A model's mark for a title token: Claude's for Claude models, a plain
/// sparkle for the rest. Drawn in the token's own colour.
struct ModelMark: View {
    let modelID: String?
    @ScaledMetric(relativeTo: .caption2) private var size: CGFloat = 10

    var body: some View {
        if let id = modelID?.lowercased(), id.contains("claude") || id.contains("anthropic") {
            Image("AgentClaude")
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            Image(systemName: "sparkle")
        }
    }
}
