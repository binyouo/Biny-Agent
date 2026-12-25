// The rail at a conversation's right edge: a tick for each message the
// reader sent, the one being read lit. Hold it and a card shows the message
// under the finger, the ticks nearest it swelling; letting go lands the
// conversation on that message. Biny's chats and herdr agents both have it.

import os
import SwiftUI
import UIKit

struct TurnRailMark: Identifiable, Equatable {
    let id: String
    /// What the card shows: the message on one line.
    let text: String

    init(id: String, text: String) {
        self.id = id
        let line = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        self.text = line.isEmpty ? String(localized: "Attachment") : String(line.prefix(400))
    }
}

/// The message being read and what it is worked out from. The rail alone
/// reads it: kept in the page's own state, each of the reader's messages that
/// went by under a scroll, and the first measure of the reading area, ran the
/// whole page and its composer again (PM-409).
@MainActor
@Observable
final class TurnRailReading {
    private(set) var current: Int?
    @ObservationIgnored private let tracker = TurnRailTracker()
    @ObservationIgnored private var opened = false
    /// The height of the reading area.
    @ObservationIgnored private(set) var viewport: CGFloat = 0

    /// Called as the page is made, before anything has drawn the rail: the
    /// message it opens on is lit from the first frame. Found out only once
    /// the rows were laid out, it had the whole page made again, often still
    /// inside the push (PM-433).
    func open(_ marks: [TurnRailMark], atEnd: Bool, firstLoadedId: String?) {
        guard !opened, !marks.isEmpty else { return }
        opened = true
        if current == nil { sync(marks, atEnd: atEnd, firstLoadedId: firstLoadedId) }
    }

    func sync(_ marks: [TurnRailMark], atEnd: Bool, firstLoadedId: String?) {
        take(tracker.current(marks: marks, viewport: viewport, atEnd: atEnd, firstLoadedId: firstLoadedId))
    }

    func resize(_ height: CGFloat, marks: [TurnRailMark], atEnd: Bool, firstLoadedId: String?) {
        guard abs(viewport - height) > 0.5 else { return }
        viewport = height
        sync(marks, atEnd: atEnd, firstLoadedId: firstLoadedId)
    }

    func report(_ id: String, top: CGFloat, marks: [TurnRailMark], atEnd: Bool, firstLoadedId: String?) {
        take(tracker.report(id, top: top, marks: marks, viewport: viewport, atEnd: atEnd, firstLoadedId: firstLoadedId))
    }

    func reset() { tracker.reset() }

    private func take(_ now: Int?) {
        if now != current { current = now }
    }
}

/// Where each sent message sits in the reading area, kept off the view's
/// state: rows report on every scroll frame, and only a different message
/// being read redraws anything.
final class TurnRailTracker {
    private var tops: [String: CGFloat] = [:]
    /// Where each mark is on the rail, kept for the marks it was made of.
    /// Every row's report on every scroll frame walked the whole rail, and
    /// a weeks-long agy loop's has thousands of marks (X: @Orz_C); only the
    /// rows laid out are looked at now.
    private var positions: [String: Int] = [:]
    private var positionsOf = TurnRailMarksKey.empty
    /// The last resolved mark id: kept so scrolling inside a long turn whose
    /// opening user row left the lazy stack (or before `turns` expanded the
    /// rail) holds its place instead of snapping to tick 0.
    private var lastId: String?

    /// Resets cached positions when switching to another conversation.
    func reset() {
        tops.removeAll(keepingCapacity: true)
        positions.removeAll(keepingCapacity: true)
        positionsOf = .empty
        lastId = nil
    }

    /// True while the row for `id` is currently laid out in the transcript.
    func hasLaidOut(_ id: String) -> Bool { tops[id] != nil }

    /// The message being read: the last one whose top is above the upper
    /// part of the reading area; at the end, the last one in view. A top
    /// that is not finite is a row that left the lazy stack: its place is
    /// forgotten. Kept, a row laid out once far below kept that old top
    /// after a jump took the conversation past it, and the lit tick stayed
    /// on the message before it whatever was read (Discord: Been).
    func report(_ id: String, top: CGFloat, marks: [TurnRailMark], viewport: CGFloat, atEnd: Bool, firstLoadedId: String? = nil) -> Int? {
        if top.isFinite {
            tops[id] = top
        } else {
            tops[id] = nil
        }
        return current(marks: marks, viewport: viewport, atEnd: atEnd, firstLoadedId: firstLoadedId)
    }

    func current(marks: [TurnRailMark], viewport: CGFloat, atEnd: Bool, firstLoadedId: String? = nil) -> Int? {
        guard !marks.isEmpty else { return nil }
        // At the end it is the last message, laid out or not: one that isn't
        // has yet to say where it is, or is far above its long reply. The
        // rows say so one by one as the page opens, and the rail went to
        // the message before it and back (PM-433).
        if atEnd, let last = marks.last, viewport <= 0 || tops[last.id] == nil {
            lastId = last.id
            return marks.count - 1
        }
        guard viewport > 0 else { return nil }
        let line = atEnd ? viewport : viewport * 0.4
        let key = TurnRailMarksKey(marks)
        if positionsOf != key {
            positions.removeAll(keepingCapacity: true)
            for (i, m) in marks.enumerated() where positions[m.id] == nil { positions[m.id] = i }
            positionsOf = key
        }
        // The rows laid out, in rail order: the last whose top is above the
        // line, before the first one below it.
        let laidOut = tops.compactMap { id, y in positions[id].map { (i: $0, y: y) } }.sorted { $0.i < $1.i }
        if let first = laidOut.first?.i {
            var found: Int?
            for row in laidOut {
                if row.y <= line { found = row.i } else { break }
            }
            // Above the first message laid out is the reply to the one before
            // it, which may be one not loaded yet.
            let picked = found ?? max(0, first - 1)
            lastId = marks[picked].id
            return picked
        }
        // No user message is currently laid out (e.g. a long active turn whose
        // opening message sits above the loaded page or left the lazy stack).
        if let lastId, let idx = positions[lastId] {
            return idx
        }
        if let firstLoadedId, let idx = positions[firstLoadedId] {
            let picked = max(0, idx - 1)
            lastId = marks[picked].id
            return picked
        }
        let last = marks.count - 1
        lastId = marks[last].id
        return last
    }
}

/// Cheap O(1) signature for recomputing `railCurrent` when the rail's mark
/// list changes (for instance when `/api/herdr/chat/turns` lands).
struct TurnRailMarksKey: Equatable {
    let count: Int
    let first: String?
    let middle: String?
    let last: String?

    static let empty = TurnRailMarksKey(count: 0, first: nil, middle: nil, last: nil)

    init(count: Int, first: String?, middle: String?, last: String?) {
        self.count = count
        self.first = first
        self.middle = middle
        self.last = last
    }

    init(_ marks: [TurnRailMark]) {
        self.count = marks.count
        self.first = marks.first?.id
        self.middle = marks.isEmpty ? nil : marks[marks.count / 2].id
        self.last = marks.last?.id
    }
}

/// How a finger takes hold of the rail: by resting a moment on the strip at
/// its edge, as a scroll indicator is grabbed. The strip used to take every
/// touch that landed on it, so a right thumb scrolling a long conversation
/// near the edge picked a message and jumped there on lifting (Discord:
/// Been). A finger that moves before the hold is up scrolls, as anywhere
/// else; a hold that is up first takes the touch from the scroll.
///
/// The press is the windows', not the scroll view's: on an iPhone Duo the
/// system's floating bar stands along the window's right edge, and its
/// touch area reaches over the rail's ticks, so a finger on them landed in
/// the bar, never in the conversation, and no hold there did anything
/// (reported by the user, three times). It takes touches on the strip that
/// land in the conversation or in the chrome beside it, in any window of
/// the scene; never ones in a sheet or menu laid over it.
@MainActor
final class TurnRailGrip: NSObject, UIGestureRecognizerDelegate {
    static let hold: TimeInterval = 0.22
    /// Slightly wider than 10pt so a thumb flattening onto the ticks beside a
    /// Duo side bar (where scroll.pan isn't attached) does not cancel the hold;
    /// inside the scroll view a quick swipe still trips `panGestureRecognizer`
    /// first because simultaneous recognition is off for it.
    static let movementSlop: CGFloat = 14
    /// Extra hit room to the right of the ticks when a vertical side bar sits
    /// beside the conversation (iPhone Duo): on a regular phone the screen's
    /// bezel clamps the thumb, while on a Duo 12+ pt of blank margin sit
    /// between the ticks and the bar's capsules, and thumbs routinely land
    /// just past `anchor.maxX`. Clamped before any visible bar button.
    static let trailingGutterReach: CGFloat = 12
    private var scroll: UIScrollView? {
        get { placed.scroll }
        set { placed.scroll = newValue }
    }
    private let placed = Placed()

    /// What the rail has put into the windows and changed in the
    /// conversation, apart from the rail so its plain `deinit` can take it
    /// back. An `isolated deinit` did that before, and iOS 26.3 could abort
    /// in it as a chat was let go ("pointer being freed was not allocated",
    /// inside the system's Swift runtime).
    @MainActor
    private final class Placed {
        weak var scroll: UIScrollView?
        /// One press on every window of the rail's scene, not only the rail's
        /// own: where a finger on the ticks lands is the system's to decide, and
        /// on an iPhone Duo the side bar beside them can take it in a window of
        /// its own. A press only sees touches hit-tested into its window, so one
        /// on the conversation's window alone saw none of those, and the hold
        /// did nothing on the real phone though it worked in the simulator.
        var presses: [ObjectIdentifier: TurnRailPress] = [:]
        var watching: [NSObjectProtocol] = []
        var pausedPan = false

        func restorePan() {
            guard pausedPan else { return }
            pausedPan = false
            scroll?.panGestureRecognizer.isEnabled = true
        }

        func takeBack() {
            restorePan()
            for p in presses.values { p.view?.removeGestureRecognizer(p) }
            for o in watching { NotificationCenter.default.removeObserver(o) }
        }
    }
    /// A view laid over the rail's box (`TurnRailAnchor`): touches are
    /// read in it. The box used to be SwiftUI's `.global` frame, which is
    /// only read again when SwiftUI lays the rail out; a page UIKit moved
    /// without resizing it (pushed onto the iPhone Duo's split view, the
    /// sidebar sliding away) kept the frame it had mid-slide, the strip
    /// sat off the screen, and no hold on the rail did anything.
    weak var anchor: UIView?
    /// The rail's size and mark count, kept live from both SwiftUI and
    /// `Anchor.layoutSubviews` so `strip` never lags a UIKit resize/move.
    var size: CGSize = .zero
    var markCount: Int = 0
    /// The press, at a place in the rail's box.
    var onPress: ((UIGestureRecognizer.State, CGPoint) -> Void)?

    /// The scroll view the rail is over (its list hands it over).
    func attach(_ s: UIScrollView) {
        if scroll !== s, placed.pausedPan {
            placed.restorePan()
        }
        scroll = s
    }

    /// The presses go to the windows of the rail's scene, and leave them
    /// with the rail. A window that shows up later (a bar's own) gets one
    /// as it does.
    func place() {
        let scene = anchor?.window?.windowScene
        let windows = scene.map { $0.windows.filter(Self.takesPress) } ?? []
        let wanted = Set(windows.map(ObjectIdentifier.init))
        for (key, p) in placed.presses where !wanted.contains(key) || p.view == nil {
            p.view?.removeGestureRecognizer(p)
            placed.presses[key] = nil
        }
        if placed.presses.isEmpty { placed.restorePan() }
        for window in windows where placed.presses[ObjectIdentifier(window)] == nil {
            let p = TurnRailPress(target: self, action: #selector(pressed(_:)))
            p.minimumPressDuration = Self.hold
            p.allowableMovement = Self.movementSlop
            p.delegate = self
            window.addGestureRecognizer(p)
            placed.presses[ObjectIdentifier(window)] = p
        }
        if windows.isEmpty {
            for o in placed.watching { NotificationCenter.default.removeObserver(o) }
            placed.watching = []
        } else if placed.watching.isEmpty {
            let center = NotificationCenter.default
            for name in [UIWindow.didBecomeVisibleNotification, UIWindow.didBecomeHiddenNotification] {
                placed.watching.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.place() }
                })
            }
        }
    }

    /// Windows a finger on the rail could land in: not the keyboard's.
    private static func takesPress(_ window: UIWindow) -> Bool {
        guard !window.isHidden else { return false }
        let name = baseTypeName(window)
        return !name.contains("Keyboard") && !name.contains("TextEffects")
    }

    deinit {
        let placed = placed
        if Thread.isMainThread {
            MainActor.assumeIsolated { placed.takeBack() }
        } else {
            DispatchQueue.main.async { placed.takeBack() }
        }
    }

    /// Live rail box size in `anchor`'s coordinate space.
    var liveSize: CGSize {
        if let b = anchor?.bounds.size, b.width > 0, b.height > 0 { return b }
        return size
    }

    /// True when `touch` lands inside this rail's live touch strip (including
    /// any blank trailing gutter beside a Duo side bar), so sibling gestures
    /// such as `SwipeReply` yield to the rail even when safe-area insets shift
    /// the rail inward from the scroll view's edge.
    func containsTouchInStrip(_ touch: UITouch) -> Bool {
        guard let anchor, let window = anchor.window, onPress != nil, markCount > 1,
              Self.isVisible(anchor)
        else { return false }
        let base = TurnRail.strip(liveSize, count: markCount)
        guard !base.isNull else { return false }
        let loc = touch.location(in: anchor)
        guard loc.y >= base.minY, loc.y <= base.maxY, loc.x >= base.minX else { return false }
        if loc.x > base.maxX {
            // Only reach into the blank gutter beside a vertical side rail,
            // never onto a bar button's own frame.
            let windowPt = touch.location(in: window)
            let anchorInWindow = anchor.convert(anchor.bounds, to: window)
            guard window.bounds.maxX - anchorInWindow.maxX >= 40 else { return false }
            let cap = Self.trailingAllowance(anchorMaxX: anchorInWindow.maxX, atWindowY: windowPt.y, in: window)
            guard loc.x <= base.maxX + cap else { return false }
        }
        return true
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard containsTouchInStrip(touch),
              let anchor, let window = anchor.window,
              let scroll = resolvedScroll(for: anchor, in: window)
        else { return false }
        let loc = touch.location(in: anchor)
        let windowPt = touch.location(in: window)
        guard let view = touch.view else { return false }
        guard Self.acceptsTouch(view, at: windowPt, anchor: anchor, scroll: scroll, in: window) else {
            Self.log.notice("rail: refused a touch at \(Int(loc.x)),\(Int(loc.y)) in \(Self.chain(view), privacy: .public)")
            return false
        }
        Self.log.info("rail: took a touch at \(Int(loc.x)),\(Int(loc.y)) in \(Self.chain(view), privacy: .public)")
        self.touch = touch
        return true
    }

    private static let log = Logger(subsystem: "com.biny.mobile", category: "turnRail")

    /// The touched view and the ones it sits in, by type, for the log.
    private static func chain(_ view: UIView) -> String {
        sequence(first: view, next: \.superview).prefix(6).map { String(baseTypeName($0)) }.joined(separator: " < ")
    }

    private func resolvedScroll(for anchor: UIView, in window: UIWindow) -> UIScrollView? {
        if let scroll, scroll.window === window { return scroll }
        // Not handed over yet, or of a list since replaced.
        let target = anchor.convert(anchor.bounds, to: window)
        var cursor: UIView? = anchor.superview
        for _ in 0..<5 {
            guard let cur = cursor else { break }
            if let found = Self.firstScrollView(in: cur, covering: target, window: window) {
                self.scroll = found
                return found
            }
            cursor = cur.superview
        }
        return nil
    }

    private static func firstScrollView(in root: UIView, covering target: CGRect, window: UIWindow) -> UIScrollView? {
        if let s = root as? UIScrollView, !s.isHidden, s.alpha >= 0.01 {
            let f = s.convert(s.bounds, to: window)
            if f.width >= target.width - 2, f.height >= target.height - 2, f.intersects(target) { return s }
        }
        for sub in root.subviews {
            if let found = firstScrollView(in: sub, covering: target, window: window) { return found }
        }
        return nil
    }

    /// Shown, and on its window: a page left in the window off to the side
    /// (a split view's column slid away) keeps its rail, which must not
    /// take a finger meant for the one in view.
    private static func isVisible(_ view: UIView) -> Bool {
        var v: UIView? = view
        while let cur = v {
            if cur.isHidden || cur.alpha < 0.01 { return false }
            v = cur.superview
        }
        guard let window = view.window else { return false }
        return view.convert(view.bounds, to: window).intersects(window.bounds)
    }

    /// How far past `anchorMaxX` the hit strip may extend into a side-rail
    /// gutter without stepping onto any visible bar button at `y`.
    static func trailingAllowance(anchorMaxX: CGFloat, atWindowY y: CGFloat, in window: UIWindow) -> CGFloat {
        let band = CGRect(x: anchorMaxX, y: y - 6, width: window.bounds.maxX - anchorMaxX, height: 12)
        guard band.width > 0 else { return 0 }
        var nearest = anchorMaxX + trailingGutterReach + 2
        func scan(_ v: UIView) {
            guard !v.isHidden, v.alpha >= 0.01 else { return }
            let f = v.convert(v.bounds, to: window)
            guard f.maxX > anchorMaxX, f.minX < nearest, f.maxY >= band.minY, f.minY <= band.maxY else { return }
            if isBarItemView(v) {
                if f.minX > anchorMaxX { nearest = min(nearest, f.minX) }
                return
            }
            for sub in v.subviews { scan(sub) }
        }
        // The bar may stand in a window of its own.
        let windows = window.windowScene?.windows.filter { !$0.isHidden } ?? [window]
        for w in windows.contains(window) ? windows : windows + [window] {
            for sub in w.subviews { scan(sub) }
        }
        return max(0, min(trailingGutterReach, nearest - 2 - anchorMaxX))
    }

    private static func baseTypeName(_ view: UIView) -> Substring {
        let raw = String(describing: type(of: view))
        return raw.split(separator: "<", maxSplits: 1).first ?? Substring(raw)
    }

    private static func isBarItemView(_ view: UIView) -> Bool {
        if view is UIControl { return true }
        let name = baseTypeName(view)
        return name.contains("ButtonBarButton") || name.contains("BarItemHost")
    }

    /// True only when `view` sits inside a modal/menu/dimming container above
    /// `scroll` (never matching shared ancestors of `scroll` or SwiftUI generic
    /// type parameters inside `<...>`).
    private static func isModalContainer(_ view: UIView, above scroll: UIScrollView) -> Bool {
        var shared: Set<ObjectIdentifier> = []
        for v in sequence(first: scroll as UIView, next: \.superview) {
            shared.insert(ObjectIdentifier(v))
        }
        return sequence(first: view, next: \.superview)
            .prefix { !shared.contains(ObjectIdentifier($0)) }
            .contains {
                let name = baseTypeName($0)
                return name.contains("ContextMenu") || name.contains("Popover") || name.contains("AlertController") || name.contains("DimmingView") || name.contains("SheetPresentation")
            }
    }

    private static func hasPresentationOver(_ anchor: UIView, in window: UIWindow) -> Bool {
        var r: UIResponder? = anchor
        while let cur = r {
            if let vc = cur as? UIViewController,
               let presented = vc.presentedViewController,
               !presented.isBeingDismissed,
               presented.viewIfLoaded?.window === window {
                return true
            }
            r = cur.next
        }
        return false
    }

    private static func isInTopNavigationPage(_ anchor: UIView) -> Bool {
        var r: UIResponder? = anchor
        while let cur = r {
            if let vc = cur as? UIViewController,
               let nav = vc.parent as? UINavigationController,
               let top = nav.topViewController,
               top !== vc,
               nav.viewControllers.contains(vc) {
                return false
            }
            r = cur.next
        }
        return true
    }

    /// True when a touch on the strip belongs to this conversation's page:
    /// in the conversation, or on the chrome standing beside the rail — on
    /// an iPhone Duo the bar along the window's right edge, whose touch area
    /// reaches over the ticks, in this window or in one of its own. The bar
    /// is told by where it stands (to the right of the ticks), not by its
    /// private class names: a system that named it otherwise left every hold
    /// beside it dead. Never a sheet, menu, popover or lightbox laid over the
    /// page, nor a control laid over the conversation (the scroll-to-end
    /// arrow, the rail's own card) unless the finger is exactly on the
    /// conversation.
    private static func acceptsTouch(_ view: UIView, at windowPt: CGPoint, anchor: UIView, scroll: UIScrollView, in window: UIWindow) -> Bool {
        if view.isDescendant(of: scroll) { return true }
        guard !isModalContainer(view, above: scroll), !isModal(view),
              !hasPresentationOver(anchor, in: window), isInTopNavigationPage(anchor)
        else { return false }
        if let exact = window.hitTest(windowPt, with: nil), exact.isDescendant(of: scroll) { return true }
        return standsBesideRail(view, anchor: anchor, scroll: scroll)
    }

    /// The touched view, or one it sits in short of the page the
    /// conversation is in, stands to the right of the ticks: the side bar,
    /// not something laid over the conversation.
    private static func standsBesideRail(_ view: UIView, anchor: UIView, scroll: UIScrollView) -> Bool {
        let ticksMinX = anchor.convert(anchor.bounds, to: nil).maxX - 14
        let page = Set(sequence(first: scroll as UIView, next: \.superview).map(ObjectIdentifier.init))
        for v in sequence(first: view, next: \.superview) {
            if page.contains(ObjectIdentifier(v)) { break }
            guard !v.isHidden, v.alpha >= 0.01, v.bounds.width > 0 else { continue }
            if v.convert(v.bounds, to: nil).minX >= ticksMinX { return true }
        }
        return false
    }

    /// Inside a view that keeps VoiceOver to itself: a sheet, an alert, a
    /// menu card (`GlassMenu`'s window), never the page under them.
    private static func isModal(_ view: UIView) -> Bool {
        sequence(first: view, next: \.superview).contains { $0.accessibilityViewIsModal }
    }

    /// A button under the strip — the "Collapse all" at the end of a turn's
    /// "N tools used" bar, a tool's row — took the touch on landing, and its
    /// SwiftUI recognizers kept the hold waiting for them, so it never began
    /// there: the rail's last ticks, over the latest turn's bar, would hardly
    /// take a finger, and the lift tapped the button (Discord: Been). The
    /// hold runs beside them, and when it is up it cancels them first. The
    /// scroll still goes first: a finger that moves before the hold is up
    /// scrolls.
    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        // Never another rail's press: two rails in one window (a split
        // view's pages) each have one on it, and resetting it here undid it.
        for other in touch?.gestureRecognizers ?? [] where other !== g && other.isEnabled && !(other is TurnRailPress) && other !== scroll?.panGestureRecognizer && other !== scroll?.pinchGestureRecognizer {
            other.isEnabled = false
            other.isEnabled = true
        }
        return true
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        other !== scroll?.panGestureRecognizer
            && other !== scroll?.pinchGestureRecognizer
            && !(other is SwipeReplyPanGestureRecognizer)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
        false
    }

    /// The finger the press is following.
    private weak var touch: UITouch?

    @objc private func pressed(_ g: UILongPressGestureRecognizer) {
        switch g.state {
        // Held: cancel any bar/button control tracking the touch and let the
        // scroll go until the finger lifts.
        case .began:
            if let v = touch?.view,
               let control = sequence(first: v, next: \.superview).first(where: { $0 is UIControl }) as? UIControl {
                control.cancelTracking(with: nil)
            }
            if let scroll {
                scroll.panGestureRecognizer.isEnabled = false
                placed.pausedPan = true
            }
        case .ended, .cancelled, .failed:
            placed.restorePan()
        default: break
        }
        onPress?(g.state, g.location(in: anchor))
    }
}

/// The rail's press, told apart from every other recognizer on a touch.
final class TurnRailPress: UILongPressGestureRecognizer {}

struct TurnRail: View {
    let marks: [TurnRailMark]
    let reading: TurnRailReading
    /// The message being read.
    private var current: Int? { reading.current }
    /// The finger on the rail (true) and off it again: the conversation's
    /// own drag handling leaves a rail drag alone.
    var hold: (Bool) -> Void = { _ in }
    let grip: TurnRailGrip
    let jump: (String) -> Void

    @State private var pick: Int?
    @State private var fingerY: CGFloat?
    /// Which way the last pick moved (1 down the rail), so the card's text
    /// leaves the way the finger went.
    @State private var direction: CGFloat = 1
    /// A swipe that began on the rail went sideways: it was never meant
    /// for the rail, which lets go of it until the finger lifts.
    @State private var dropped = false
    /// Where the hold took the rail.
    @State private var grabbed: CGPoint = .zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    nonisolated private static let gap: CGFloat = 15
    private static let edge: CGFloat = 4
    private static let tick: CGFloat = 6
    private static let litTick: CGFloat = 11
    private static let swell: CGFloat = 18
    private static let reach: CGFloat = 26
    nonisolated static let touchWidth: CGFloat = 30
    /// pt to the left, at least twice the way along the rail, that make a
    /// touch a sideways swipe rather than the rail's.
    private static let sideways: CGFloat = 14
    private static let cardHeight: CGFloat = 112
    private static let radius: CGFloat = 18
    private static var glass: Bool { if #available(iOS 26.1, *) { true } else { false } }

    private static let enter = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.22)
    private static let leave = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.15)
    /// Tick to tick under a scrubbing finger: a critically damped spring,
    /// which picks up from where and how fast the card is going when the
    /// next tick comes (an ease-in-out started again from rest every tick,
    /// so a fast scrub stuttered behind the finger).
    private static let glide = Animation.spring(response: 0.2, dampingFraction: 1)

    var body: some View {
        GeometryReader { box in
            let rail = railFrame(box.size)
            ZStack(alignment: .topLeading) {
                ticks(rail, box.size)
                if let pick, marks.indices.contains(pick) {
                    card(pick, rail, box.size)
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.95, anchor: .trailing)))
                }
                touchArea(rail, box.size)
            }
            .animation(pick == nil ? Self.leave : Self.enter, value: pick == nil)
        }
        .background { TurnRailAnchor(grip: grip, onSync: arm) }
        .onGeometryChange(for: CGSize.self) { $0.size } action: {
            grip.size = $0
            arm()
        }
        .onChange(of: marks) { arm() }
        .onAppear { arm() }
        .sensoryFeedback(.selection, trigger: pick) { _, new in new != nil }
        #if DEBUG
        // BINY_DEV_TURN_RAIL=<index>: the card open on that message;
        // BINY_DEV_TURN_RAIL_JUMP=<index>: a moment in, a jump to it.
        .onAppear {
            let env = ProcessInfo.processInfo.environment
            if let i = env["BINY_DEV_TURN_RAIL"].flatMap(Int.init), marks.indices.contains(i) { pick = i }
            if let i = env["BINY_DEV_TURN_RAIL_JUMP"].flatMap(Int.init), marks.indices.contains(i) {
                let id = marks[i].id
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(2))
                    jump(id)
                }
            }
        }
        #endif
    }

    // MARK: Layout

    /// The rail's span: a tick every 15pt, centred in the reading area,
    /// closer together when there are more than fit. It stays clear of the
    /// scroll-to-end arrow in the corner below it.
    private func railFrame(_ size: CGSize) -> (top: CGFloat, step: CGFloat) {
        // Mid-rotation the box can be empty or not yet sized.
        guard size.height.isFinite, size.height > 0 else { return (0, 0) }
        let room = max(size.height - 160, 40)
        let n = CGFloat(max(marks.count - 1, 1))
        let step = min(Self.gap, room / n)
        let span = step * CGFloat(marks.count - 1)
        return ((size.height - span) / 2, step)
    }

    private func y(_ i: Int, _ rail: (top: CGFloat, step: CGFloat)) -> CGFloat {
        rail.top + CGFloat(i) * rail.step
    }

    private func index(at y: CGFloat, _ rail: (top: CGFloat, step: CGFloat)) -> Int {
        let at = ((y - rail.top) / rail.step).rounded()
        guard rail.step > 0, at.isFinite, !marks.isEmpty else { return 0 }
        return min(marks.count - 1, max(0, Int(max(-1, min(at, CGFloat(marks.count))))))
    }

    // MARK: Ticks

    /// Past this many marks the ticks are drawn in one canvas, the lit one
    /// alone a view of its own (it glides). A view a tick, a weeks-long agy
    /// loop's thousands of them were laid out again on every update of the
    /// chat, and the phone lagged and ran hot (X: @Orz_C).
    static let viewTicks = 80

    /// At rest a long conversation shows this many ticks, a page of them
    /// around the one being read, at the usual spacing; the whole rail,
    /// packed close, only while held. Biny's own conversation runs to
    /// hundreds of messages, and packed into one column at rest its ticks
    /// made a long grey bar down the screen's edge (Discord: tangcuyu).
    nonisolated static let restTicks = 21

    /// Fewer where they don't fit: over a keyboard the page's two ends were
    /// cut off, and with them the lit tick at the end of the conversation.
    nonisolated static func restingTicks(fitting height: CGFloat) -> Int {
        guard height.isFinite, height > 0 else { return restTicks }
        return min(restTicks, max(3, Int((height - 16) / gap) + 1))
    }

    @ViewBuilder
    private func ticks(_ rail: (top: CGFloat, step: CGFloat), _ size: CGSize) -> some View {
        if pick == nil, fingerY == nil, marks.count > Self.restTicks {
            restingTicks(size)
        } else if marks.count > Self.viewTicks {
            drawnTicks(rail, size)
        } else {
            tickViews(rail, size)
        }
    }

    private func drawnTicks(_ rail: (top: CGFloat, step: CGFloat), _ size: CGSize) -> some View {
        let lit = pick ?? current
        let thin = rail.step < 5
        let height: CGFloat = thin ? 1.5 : 2
        let finger = fingerY
        let count = marks.count
        let color = Theme.Text.primary
        let near: (CGFloat) -> CGFloat = { ty in
            finger.map { f in
                let d = (ty - f) / Self.reach
                return exp(-d * d)
            } ?? 0
        }
        let litY = lit.map { y($0, rail) }
        let litWidth = Self.litTick + Self.swell * (litY.map(near) ?? 0)
        return ZStack(alignment: .topLeading) {
            Canvas { context, _ in
                // The ones the finger leaves alone in one path; past a few
                // hundred, ticks closer than half a point add nothing.
                var plain = Path()
                var lastY = -CGFloat.infinity
                for i in 0..<count where i != lit {
                    let ty = y(i, rail)
                    let n = near(ty)
                    let width = Self.tick + Self.swell * n
                    let rect = CGRect(x: size.width - Self.edge - width, y: ty - height / 2, width: width, height: height)
                    if n > 0.01 {
                        context.fill(Path(roundedRect: rect, cornerRadius: height / 2), with: .color(color.opacity(0.28 + 0.5 * Double(n))))
                    } else if ty - lastY >= 0.5 {
                        plain.addRoundedRect(in: rect, cornerSize: CGSize(width: height / 2, height: height / 2))
                        lastY = ty
                    }
                }
                context.fill(plain, with: .color(color.opacity(0.28)))
            }
            if let litY {
                Capsule()
                    .fill(color.opacity(0.95))
                    .frame(width: litWidth, height: height)
                    .position(x: size.width - Self.edge - litWidth / 2, y: litY)
                    .animation(reduceMotion ? nil : Self.glide, value: lit)
            }
        }
        .allowsHitTesting(false)
    }

    /// The page of `restTicks` that holds the lit tick, centred where the
    /// rail is; the page turns only when the reader leaves it, and its
    /// ends fade where the conversation goes on past them.
    private func restingTicks(_ size: CGSize) -> some View {
        let count = marks.count
        let cap = Self.restingTicks(fitting: size.height)
        let lit = current ?? count - 1
        let start = min((lit / cap) * cap, count - cap)
        let top = (size.height - Self.gap * CGFloat(cap - 1)) / 2
        let color = Theme.Text.primary
        let fade: (Int) -> Double = { k in
            let fromTop = start > 0 ? k : cap
            let fromBottom = start + cap < count ? cap - 1 - k : cap
            return min(1, Double(min(fromTop, fromBottom) + 1) / 4)
        }
        return ZStack(alignment: .topLeading) {
            Canvas { context, _ in
                for k in 0..<cap where start + k != current {
                    let ty = top + CGFloat(k) * Self.gap
                    let rect = CGRect(x: size.width - Self.edge - Self.tick, y: ty - 1, width: Self.tick, height: 2)
                    context.fill(Path(roundedRect: rect, cornerRadius: 1), with: .color(color.opacity(0.28 * fade(k))))
                }
            }
            if let current, current >= start, current < start + cap {
                Capsule()
                    .fill(color.opacity(0.95))
                    .frame(width: Self.litTick, height: 2)
                    .position(x: size.width - Self.edge - Self.litTick / 2, y: top + CGFloat(current - start) * Self.gap)
                    .animation(reduceMotion ? nil : Self.glide, value: current)
            }
        }
        .allowsHitTesting(false)
    }

    private func tickViews(_ rail: (top: CGFloat, step: CGFloat), _ size: CGSize) -> some View {
        let lit = pick ?? current
        let thin = rail.step < 5
        return ForEach(Array(marks.indices), id: \.self) { i in
            let ty = y(i, rail)
            // Near the finger the ticks swell, as a Dock does.
            let near: CGFloat = fingerY.map { f in
                let d = (ty - f) / Self.reach
                return exp(-d * d)
            } ?? 0
            let on = i == lit
            let width = (on ? Self.litTick : Self.tick) + Self.swell * near
            Capsule()
                .fill(Theme.Text.primary.opacity(on ? 0.95 : 0.28 + 0.5 * Double(near)))
                .frame(width: width, height: thin ? 1.5 : 2)
                .position(x: size.width - Self.edge - width / 2, y: ty)
        }
        // The swell is under the finger: it follows it with no animation
        // (a 120 ms ease on every touch kept it that far behind the finger),
        // and only settles away as the finger lifts.
        .animation(reduceMotion || fingerY != nil ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.16), value: fingerY)
        .animation(reduceMotion ? nil : Self.glide, value: lit)
        .allowsHitTesting(false)
    }

    // MARK: Card

    /// The message under the finger, its place among them over it; another
    /// card peeks out behind, the next ones in the pile.
    private func card(_ i: Int, _ rail: (top: CGFloat, step: CGFloat), _ size: CGSize) -> some View {
        let width = max(0, min(320, size.width - 16 - Self.edge - Self.litTick - Self.swell - 22))
        let right = size.width - Self.edge - Self.litTick - Self.swell - 14
        let half = Self.cardHeight / 2
        let cy = max(min(max(y(i, rail), half + 14), size.height - half - 8), 0)
        // The ones before it pile up behind, a few at most.
        let pile = min(i, 3)
        let shape = RoundedRectangle(cornerRadius: Self.radius, style: .continuous)
        return ZStack(alignment: .topLeading) {
            // The pile.
            ForEach((0..<pile).reversed(), id: \.self) { k in
                let depth = CGFloat(k + 1)
                Color.clear
                    .floatingChrome(shape, interactive: false, clear: !Self.glass)
                    .opacity(0.6 - 0.12 * Double(k))
                    .scaleEffect(x: 1 - 0.035 * depth, y: 1, anchor: .top)
                    .offset(y: -6 * depth)
                    .transition(.opacity)
            }
            Color.clear
                .floatingChrome(shape, interactive: false, clear: !Self.glass)
                .shadow(color: Theme.shade(0.12), radius: 14, y: 5)
            VStack(alignment: .leading, spacing: 6) {
                Text("\(i + 1) / \(marks.count)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
                    .contentTransition(.numericText(value: Double(i)))
                Text(marks[i].text)
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(4)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .id(i)
                    .transition(reduceMotion ? .opacity : .asymmetric(
                        insertion: .offset(y: 12 * direction).combined(with: .opacity),
                        removal: .offset(y: -12 * direction).combined(with: .opacity)))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            .clipped()
        }
        .frame(width: width, height: Self.cardHeight)
        .position(x: right - width / 2, y: cy)
        .animation(reduceMotion ? nil : Self.glide, value: cy)
        .animation(reduceMotion ? nil : Self.enter, value: i)
        .animation(reduceMotion ? nil : Self.glide, value: pile)
        .allowsHitTesting(false)
    }

    // MARK: Touch

    /// The strip a finger takes the rail by, in the rail's box: well past
    /// its first and last ticks (a hold there picks the end one). The
    /// scroll-to-end arrow is a separate overlay button outside the scroll
    /// view, so `TurnRailGrip` leaves taps on it alone even when the strip
    /// reaches closer to the bottom on a short screen (iPhone Duo).
    static func strip(_ size: CGSize, count: Int) -> CGRect {
        guard size.height.isFinite, size.height > 0, count > 1 else { return .null }
        let room = max(size.height - 160, 40)
        let step = min(gap, room / CGFloat(count - 1))
        let span = step * CGFloat(count - 1)
        let railTop = (size.height - span) / 2
        let top = max(railTop - 44, 0)
        let bottom = max(min(railTop + span + 44, size.height - 20), top + span)
        return CGRect(x: size.width - touchWidth, y: top, width: touchWidth, height: max(bottom - top, 0))
    }

    /// Hands the grip the mark count and what a press on the strip does.
    private func arm() {
        grip.markCount = marks.count
        grip.onPress = { state, at in press(state, at) }
    }

    private func press(_ state: UIGestureRecognizer.State, _ at: CGPoint) {
        let rail = railFrame(grip.liveSize)
        switch state {
        case .began:
            dropped = false
            grabbed = at
            hold(true)
            fingerY = at.y
            pick = index(at: at.y, rail)
        case .changed:
            if dropped { return }
            // Sideways, not along the rail: let go without a jump (Discord:
            // Been: a swipe to the left by the rail jumped the conversation
            // to whatever message the finger had landed on).
            let dx = at.x - grabbed.x, dy = at.y - grabbed.y
            if dx < -Self.sideways, abs(dx) > 2 * abs(dy) {
                dropped = true
                fingerY = nil
                pick = nil
                return
            }
            fingerY = at.y
            let i = index(at: at.y, rail)
            if i != pick {
                if let pick { direction = i > pick ? 1 : -1 }
                pick = i
            }
        case .ended, .cancelled, .failed:
            let to = state == .ended && !dropped ? pick : nil
            let wasHeld = pick != nil || dropped
            dropped = false
            fingerY = nil
            pick = nil
            if let to, marks.indices.contains(to) { jump(marks[to].id) }
            guard wasHeld else { return }
            // After the conversation's own drag has seen this touch end, so
            // it cannot take the lift for its own.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(120))
                hold(false)
            }
        default:
            break
        }
    }

    /// What VoiceOver reads and adjusts; fingers go through the grip.
    private func touchArea(_ rail: (top: CGFloat, step: CGFloat), _ size: CGSize) -> some View {
        let strip = Self.strip(size, count: marks.count)
        let frame = strip.isNull ? CGRect(x: size.width - Self.touchWidth, y: 0, width: Self.touchWidth, height: 0) : strip
        return Color.clear
            .frame(width: frame.width, height: frame.height)
            .position(x: frame.midX, y: frame.midY)
            .allowsHitTesting(false)
            .accessibilityElement()
            .accessibilityLabel("Your Messages")
            .accessibilityIdentifier("turnRail")
            .accessibilityValue(current.map { "\($0 + 1) / \(marks.count)" } ?? "")
            .accessibilityAdjustableAction { d in
                let now = current ?? marks.count - 1
                let to = d == .increment ? min(now + 1, marks.count - 1) : max(now - 1, 0)
                if to != now { jump(marks[to].id) }
            }
    }
}

/// The rail's box as a UIKit view, for the grip to read touches in.
private struct TurnRailAnchor: UIViewRepresentable {
    let grip: TurnRailGrip
    let onSync: () -> Void

    final class Anchor: UIView {
        weak var grip: TurnRailGrip?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if grip?.anchor === self { grip?.place() }
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            if grip?.anchor === self, bounds.width > 0, bounds.height > 0 {
                grip?.size = bounds.size
            }
        }
    }

    func makeUIView(context: Context) -> Anchor {
        let v = Anchor()
        v.isUserInteractionEnabled = false
        v.grip = grip
        grip.anchor = v
        onSync()
        grip.place()
        return v
    }

    func updateUIView(_ v: Anchor, context: Context) {
        v.grip = grip
        grip.anchor = v
        if v.bounds.width > 0, v.bounds.height > 0 {
            grip.size = v.bounds.size
        }
        onSync()
        grip.place()
    }

    /// Gone with its rail: the grip takes no touch until another rail is
    /// laid out. Only its own: a rail shown again while the last one fades
    /// out has already handed the grip its own anchor, and a clear on the
    /// old one's way out left the new one dead.
    static func dismantleUIView(_ v: Anchor, coordinator: ()) {
        if let grip = v.grip, grip.anchor === v { grip.anchor = nil; grip.place() }
    }
}

extension View {
    /// The turn rail over a conversation, when it has two messages sent or
    /// more. The scroll view's own indicator gives way to it: both sat at the
    /// same edge, and a finger there could take the indicator for the rail.
    func turnRail(_ marks: [TurnRailMark], reading: TurnRailReading, hidden: Bool = false, grip: TurnRailGrip, hold: @escaping (Bool) -> Void = { _ in }, jump: @escaping (String) -> Void) -> some View {
        let shown = marks.count > 1 && !hidden
        return scrollIndicators(shown ? .hidden : .automatic, axes: .vertical)
            .overlay {
                if shown {
                    TurnRail(marks: marks, reading: reading, hold: hold, grip: grip, jump: jump)
                        .coordinateSpace(.named("turnRail"))
                        .transition(.opacity)
                }
            }
    }
}

extension TurnRailMark {
    /// A long thread's rail: `loaded`, the marks of the messages held (the
    /// latest part of the path), over `all`, every message sent on the path
    /// as the Mac lists them. The ones before the first held message it
    /// lists come first; then the held ones, in their order (one it lacks,
    /// sent since it was asked for, stays where it is). A list that has
    /// none of the held ones (another path), or none at all, leaves the held
    /// ones alone.
    static func merged(_ loaded: [TurnRailMark], all: [TurnRailMark]?) -> [TurnRailMark] {
        guard let all, !loaded.isEmpty else { return loaded }
        var pos: [String: Int] = [:]
        for (i, m) in all.enumerated() where pos[m.id] == nil { pos[m.id] = i }
        guard let first = loaded.compactMap({ pos[$0.id] }).min() else { return loaded }
        let held = Set(loaded.map(\.id))
        return all[..<first].filter { !held.contains($0.id) } + loaded
    }
}
