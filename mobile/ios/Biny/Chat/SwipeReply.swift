// Swipe left (right-to-left) on a message bubble to reply (WeChat/Telegram/Feishu-style):
// pulls the bubble left with C1-continuous rubber-band physics, reveals a
// circular reply arrow badge on the trailing (right) side, ticks haptics once
// when crossing the trigger threshold, and on release invokes
// `thread.beginReply(...)` so the composer shows the quote strip and opens
// the keyboard. Left-to-right swipes are intentionally ignored so system
// back-navigation and sidebar gestures stay completely conflict-free.
//
// Driven by a lightweight UIKit UIPanGestureRecognizer attached to the
// enclosing chat UIScrollView (never a SwiftUI DragGesture on the row)
// so vertical scrolling, left-to-right back swipes, right-edge system /
// LeadingPush gestures, TurnRail scrubbing, horizontal scrolling in code
// blocks / tables / math blocks, WebView widgets, text selection, and
// long-press context menus stay completely conflict-free.

import SwiftUI
import UIKit
import WebKit

/// Pure geometry, gating, rubber-band physics, and eligibility rules for
/// right-to-left swipe-to-reply. Shared conceptually with Android's
/// `SwipeReplyMetrics`.
enum SwipeReplyMetrics {
    /// Right-edge bezel (pt) reserved for right-edge system / `LeadingPush` gestures.
    static let edgeExclusion: CGFloat = 28
    /// Trailing-edge strip (pt) reserved when `TurnRail` is installed so
    /// grabbing or scrubbing the turn rail never triggers swipe-to-reply.
    static let turnRailExclusion: CGFloat = TurnRail.touchWidth
    /// Minimum horizontal travel (pt) before locking a swipe.
    static let activationSlop: CGFloat = 12
    /// Required `|dx| / |dy|` ratio so diagonal vertical scrolls never lock.
    static let horizontalSlopeRatio: CGFloat = 1.35
    /// Leftward pull distance (pt) past lock at which reply arms & ticks.
    static let triggerThreshold: CGFloat = 52
    /// Retreat hysteresis threshold (pt): dragging back below this disarms
    /// the reply so micro-jitter at the trigger point cannot spam haptics or
    /// fail on thumb lift-off, while sliding back cancels cleanly.
    static let disarmThreshold: CGFloat = 44
    /// Asymptotic upper bound (pt) for visual rubber-band pull offset magnitude.
    static let maxTranslation: CGFloat = 68
    /// Circular reply arrow badge diameter (pt).
    static let badgeSize: CGFloat = 32
    /// Messages taller than this anchor the badge near the finger's start Y
    /// instead of dead-center (which could sit off-screen on long replies).
    static let tallContentThreshold: CGFloat = 120
    static let badgeVerticalPadding: CGFloat = 6

    enum LockDecision: Equatable, Sendable {
        case undecided
        case lockHorizontal
        case reject
    }

    /// Trailing-edge exclusion width (pt), widened to cover `TurnRail` when
    /// the scrubber is visible on the chat pane.
    static func rightEdgeInset(hasTurnRail: Bool) -> CGFloat {
        hasTurnRail ? max(edgeExclusion, turnRailExclusion) : edgeExclusion
    }

    /// True when the touch starts inside the right-edge exclusion zone.
    static func isInRightEdgeZone(
        startX: CGFloat,
        containerWidth: CGFloat,
        edgeInset: CGFloat = edgeExclusion
    ) -> Bool {
        guard containerWidth > 0 else { return false }
        return startX > containerWidth - edgeInset
    }

    /// True when an inner horizontal scroller overflows its visible bounds
    /// (accounting for content insets) and therefore owns horizontal drags.
    static func isHorizontallyScrollable(
        contentWidth: CGFloat,
        boundsWidth: CGFloat,
        horizontalInsets: CGFloat = 0
    ) -> Bool {
        contentWidth + horizontalInsets > boundsWidth + 1
    }

    /// Decides whether an accumulated `(dx, dy)` drag locks horizontal
    /// (right-to-left only, `dx < 0`), rejects (yielding to vertical scroll
    /// or left-to-right back/sidebar gestures), or waits.
    static func evaluateLock(dx: CGFloat, dy: CGFloat, slop: CGFloat = activationSlop) -> LockDecision {
        if dx >= slop { return .reject }
        let adx = abs(dx)
        let ady = abs(dy)
        if dx < -slop && adx > ady * horizontalSlopeRatio {
            return .lockHorizontal
        }
        if ady > slop && adx <= ady * horizontalSlopeRatio {
            return .reject
        }
        return .undecided
    }

    /// UIKit `gestureRecognizerShouldBegin` direction check once pan
    /// hysteresis has passed: right-to-left (`dx < 0`) only.
    static func shouldBeginPan(dx: CGFloat, dy: CGFloat) -> Bool {
        dx < 0 && -dx > abs(dy) * horizontalSlopeRatio
    }

    /// Smooth C1-continuous rubber-band curve for right-to-left pull (`rawTranslation < 0`):
    /// 1:1 linear down to `-triggerThreshold`, then hyperbolically damped toward
    /// `-maxTranslation`. Positive (left-to-right) translations clamp to `0`.
    static func visualOffset(rawTranslation: CGFloat) -> CGFloat {
        guard rawTranslation < 0 else { return 0 }
        let mag = -rawTranslation
        if mag <= triggerThreshold { return -mag }
        let extra = mag - triggerThreshold
        let headroom = maxTranslation - triggerThreshold
        guard headroom > 0 else { return -triggerThreshold }
        return -(triggerThreshold + headroom * (extra / (extra + headroom)))
    }

    /// Normalized right-to-left pull progress in `[0, 1]`. Positive
    /// (left-to-right) translations yield `0`.
    static func progress(rawTranslation: CGFloat) -> CGFloat {
        guard rawTranslation < 0, triggerThreshold > 0 else { return 0 }
        return min(max(-rawTranslation / triggerThreshold, 0), 1)
    }

    /// Distance inward from the trailing (right) edge to the badge center so
    /// it glides cleanly into the gap opened by a left swipe without overlapping
    /// the bubble.
    static func badgeCenterInset(visualOffset: CGFloat, progress: CGFloat) -> CGFloat {
        let mag = max(0, -visualOffset)
        if mag <= triggerThreshold {
            return -8 + progress * 26
        }
        return 18 + (mag - triggerThreshold) * 0.25
    }

    /// Trailing-side badge center X in row coordinates (`contentWidth - inset`).
    static func badgeCenterX(visualOffset: CGFloat, progress: CGFloat, contentWidth: CGFloat) -> CGFloat {
        contentWidth - badgeCenterInset(visualOffset: visualOffset, progress: progress)
    }

    /// Vertical badge center Y: centered on normal bubbles, or anchored near
    /// the finger's start Y (clamped inside the row) on tall messages.
    static func badgeCenterY(touchY: CGFloat?, contentHeight: CGFloat) -> CGFloat {
        guard contentHeight > 0 else { return 0 }
        guard contentHeight > tallContentThreshold, let touchY else {
            return contentHeight / 2
        }
        let margin = badgeSize / 2 + badgeVerticalPadding
        guard contentHeight > margin * 2 else { return contentHeight / 2 }
        return min(max(touchY, margin), contentHeight - margin)
    }

    /// Badge opacity in `[0, 1]` from pull progress.
    static func badgeAlpha(progress: CGFloat) -> Double {
        let normalized = (progress - 0.08) / 0.55
        return Double(min(max(normalized, 0), 1))
    }

    /// Badge scale: grows smoothly with progress and pops slightly on arm;
    /// stays steady (`1.0`) under Reduce Motion.
    static func badgeScale(progress: CGFloat, armed: Bool, reduceMotion: Bool) -> CGFloat {
        if reduceMotion { return 1 }
        if armed { return 1.12 }
        return 0.55 + 0.45 * min(max(progress, 0), 1)
    }

    /// Eligibility for swipe-to-reply: non-optimistic, non-streaming,
    /// not currently editing, non-system role, and non-empty quotable text.
    static func canReply(
        hasThread: Bool,
        isOptimistic: Bool,
        isStreaming: Bool,
        isEditing: Bool,
        role: MessageRole,
        replyText: String?
    ) -> Bool {
        guard hasThread, !isOptimistic, !isStreaming, !isEditing, role != .system else { return false }
        guard let text = replyText else { return false }
        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// Pure right-to-left swipe-to-reply interaction state machine (tracks negative
/// drag offset, threshold arming, retreat/re-arm haptic transitions, and
/// release commit).
struct SwipeReplyState: Equatable, Sendable {
    private(set) var active = false
    private(set) var rawTranslation: CGFloat = 0
    private(set) var armed = false

    var visualOffset: CGFloat { SwipeReplyMetrics.visualOffset(rawTranslation: rawTranslation) }
    var progress: CGFloat { SwipeReplyMetrics.progress(rawTranslation: rawTranslation) }

    mutating func begin() {
        active = true
        rawTranslation = 0
        armed = false
    }

    /// Updates horizontal pull distance (right-to-left, `dx <= 0`). Positive
    /// (left-to-right) values clamp to `0` and never arm. Returns `true` on the
    /// exact crossing where a threshold haptic tick should fire.
    @discardableResult
    mutating func update(rawTranslation dx: CGFloat) -> Bool {
        guard active else { return false }
        let clamped = min(0, dx)
        rawTranslation = clamped
        let mag = -clamped
        if !armed, mag >= SwipeReplyMetrics.triggerThreshold {
            armed = true
            return true
        }
        if armed, mag < SwipeReplyMetrics.disarmThreshold {
            armed = false
        }
        return false
    }

    /// Ends the gesture on finger lift. Returns `true` if reply should trigger.
    @discardableResult
    mutating func end() -> Bool {
        let shouldReply = active && armed
        active = false
        rawTranslation = 0
        armed = false
        return shouldReply
    }

    /// Cancels an interrupted gesture without triggering reply.
    mutating func cancel() {
        active = false
        rawTranslation = 0
        armed = false
    }
}

// MARK: - SwiftUI Modifier & Badge

extension View {
    /// Right-to-left horizontal swipe gesture on a message bubble / text block
    /// to quick-reply.
    func swipeToReply(enabled: Bool, onReply: @escaping () -> Void) -> some View {
        modifier(SwipeReplyModifier(enabled: enabled, onReply: onReply))
    }
}

private struct SwipeReplyModifier: ViewModifier {
    let enabled: Bool
    let onReply: () -> Void

    @State private var state = SwipeReplyState()
    @State private var touchY: CGFloat?
    @State private var contentHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var snapBackAnimation: Animation {
        reduceMotion ? .easeOut(duration: 0.15) : Motion.snappy
    }

    func body(content: Content) -> some View {
        let offset = state.visualOffset
        let progress = state.progress
        let armed = state.armed
        content
            .offset(x: offset)
            .background(alignment: .topTrailing) {
                if offset < -0.5 {
                    let inset = SwipeReplyMetrics.badgeCenterInset(visualOffset: offset, progress: progress)
                    let cy = SwipeReplyMetrics.badgeCenterY(touchY: touchY, contentHeight: contentHeight)
                    let half = SwipeReplyMetrics.badgeSize / 2
                    SwipeReplyBadge(progress: progress, armed: armed, reduceMotion: reduceMotion)
                        .offset(x: half - inset, y: cy - half)
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.6)))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            .background {
                SwipeReplyAnchor(
                    enabled: enabled,
                    onBegan: { y in
                        touchY = y
                        state.begin()
                    },
                    onChanged: { dx in
                        if state.update(rawTranslation: dx) {
                            Haptics.impact(.light)
                        }
                    },
                    onEnded: {
                        var shouldReply = false
                        withAnimation(snapBackAnimation) {
                            shouldReply = state.end()
                        }
                        if shouldReply {
                            onReply()
                        }
                    },
                    onCancelled: {
                        withAnimation(snapBackAnimation) {
                            state.cancel()
                        }
                    }
                )
            }
            .onChange(of: enabled) { _, now in
                if !now, state.active || state.visualOffset < 0 {
                    withAnimation(snapBackAnimation) {
                        state.cancel()
                    }
                }
            }
            .onDisappear {
                if state.active || state.visualOffset < 0 {
                    state.cancel()
                }
            }
    }
}

private struct SwipeReplyBadge: View {
    let progress: CGFloat
    let armed: Bool
    let reduceMotion: Bool

    var body: some View {
        let size = SwipeReplyMetrics.badgeSize
        let scale = SwipeReplyMetrics.badgeScale(progress: progress, armed: armed, reduceMotion: reduceMotion)
        let alpha = SwipeReplyMetrics.badgeAlpha(progress: progress)
        ZStack {
            Circle()
                .fill(armed ? Theme.Personal.primary : Theme.Personal.glassLight)
                .overlay {
                    Circle().strokeBorder(armed ? Color.clear : Theme.Personal.glassEdge, lineWidth: 0.5)
                }
            Image(systemName: "arrowshape.turn.up.left.fill")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(armed ? Theme.Personal.onPrimary : Theme.Text.secondary)
        }
        .frame(width: size, height: size)
        .scaleEffect(scale)
        .opacity(alpha)
        .animation(reduceMotion ? .easeOut(duration: 0.12) : Motion.pop, value: armed)
    }
}

// MARK: - UIKit Pan Gesture Bridge

/// Dedicated pan recognizer subclass so delegates (including `TurnRailGrip`)
/// can distinguish it cleanly.
final class SwipeReplyPanGestureRecognizer: UIPanGestureRecognizer {}

/// Non-hit-blocking UIKit anchor that attaches a single-finger right-to-left
/// pan recognizer to the enclosing chat `UIScrollView`, scoped strictly to
/// this view's bounds. Keeps vertical scrolling, left-to-right navigation back
/// and sidebar gestures, right-edge system / LeadingPush gestures, TurnRail
/// scrubbing, inner horizontal scrollers (code blocks / tables / math),
/// WebView widgets, text selection, and long-press context menus untouched.
private struct SwipeReplyAnchor: UIViewRepresentable {
    let enabled: Bool
    let onBegan: (CGFloat) -> Void
    let onChanged: (CGFloat) -> Void
    let onEnded: () -> Void
    let onCancelled: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> AnchorView {
        let view = AnchorView()
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.coordinator = context.coordinator
        context.coordinator.anchor = view
        context.coordinator.parent = self
        return view
    }

    func updateUIView(_ view: AnchorView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.setEnabled(enabled)
        context.coordinator.attachIfNeeded(from: view)
    }

    static func dismantleUIView(_ view: AnchorView, coordinator: Coordinator) {
        coordinator.detach()
    }

    final class AnchorView: UIView {
        weak var coordinator: Coordinator?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil {
                coordinator?.attachIfNeeded(from: self)
            } else {
                coordinator?.detach()
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if window != nil {
                coordinator?.attachIfNeeded(from: self)
            }
        }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: SwipeReplyAnchor?
        weak var anchor: AnchorView?
        private weak var scrollView: UIScrollView?
        private weak var navController: UINavigationController?
        private var pan: SwipeReplyPanGestureRecognizer?
        private var enabled = false

        func setEnabled(_ on: Bool) {
            enabled = on
            pan?.isEnabled = on
        }

        func attachIfNeeded(from view: UIView) {
            guard view.window != nil else { return }
            if let sv = scrollView, pan != nil, view.isDescendant(of: sv) {
                pan?.isEnabled = enabled
                return
            }
            guard let sv = Self.findChatScrollView(from: view) else { return }
            navController = Self.findNavController(from: sv)
            if scrollView === sv, pan != nil {
                pan?.isEnabled = enabled
                return
            }
            detach()
            let g = SwipeReplyPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            g.maximumNumberOfTouches = 1
            g.cancelsTouchesInView = true
            g.delaysTouchesBegan = false
            g.delaysTouchesEnded = false
            g.isEnabled = enabled
            g.delegate = self
            sv.addGestureRecognizer(g)
            scrollView = sv
            pan = g
        }

        func detach() {
            if let g = pan {
                g.view?.removeGestureRecognizer(g)
                pan = nil
            }
            scrollView = nil
            navController = nil
        }

        private static func findChatScrollView(from view: UIView) -> UIScrollView? {
            var cur = view.superview
            var fallback: UIScrollView?
            while let v = cur {
                // A row built ahead waits beside the list (RowsAhead).
                if let room = v as? RowRoom { return room.list }
                if let sv = v as? UIScrollView {
                    if sv.alwaysBounceVertical || !sv.alwaysBounceHorizontal {
                        return sv
                    }
                    if fallback == nil { fallback = sv }
                }
                cur = v.superview
            }
            return fallback
        }

        private static func findNavController(from view: UIView) -> UINavigationController? {
            var r: UIResponder? = view
            while let cur = r {
                if let nav = cur as? UINavigationController { return nav }
                r = cur.next
            }
            return nil
        }

        private static func turnRailRecognizers(in window: UIWindow) -> [TurnRailPress] {
            let windows = window.windowScene?.windows ?? [window]
            return windows.flatMap { ($0.gestureRecognizers ?? []).compactMap { $0 as? TurnRailPress } }
        }

        private static func hasTurnRail(in window: UIWindow) -> Bool {
            turnRailRecognizers(in: window).contains { $0.isEnabled }
        }

        private static func isTurnRailActive(in window: UIWindow) -> Bool {
            turnRailRecognizers(in: window).contains {
                $0.isEnabled && ($0.state == .began || $0.state == .changed)
            }
        }

        private static func isTouchInTurnRailStrip(_ touch: UITouch, in window: UIWindow) -> Bool {
            turnRailRecognizers(in: window).contains { press in
                guard press.isEnabled, let grip = press.delegate as? TurnRailGrip else { return false }
                return grip.containsTouchInStrip(touch)
            }
        }

        private static func isHorizontallyScrollable(_ sv: UIScrollView) -> Bool {
            guard sv.isScrollEnabled else { return false }
            let insets = sv.adjustedContentInset.left + sv.adjustedContentInset.right
            return SwipeReplyMetrics.isHorizontallyScrollable(
                contentWidth: sv.contentSize.width,
                boundsWidth: sv.bounds.width,
                horizontalInsets: insets
            )
        }

        /// True if `touched` sits inside a horizontally scrollable inner
        /// view (code block, markdown table, math formula, media carousel),
        /// WebView widget, active text selection, or interactive slider that
        /// owns horizontal drags.
        private static func shouldIgnoreTouchView(_ touched: UIView?, stoppingAt chatScroll: UIScrollView) -> Bool {
            guard let touched, touched.isDescendant(of: chatScroll) else { return true }
            var cur: UIView? = touched
            while let v = cur, v !== chatScroll {
                if let inner = v as? UIScrollView, isHorizontallyScrollable(inner) {
                    return true
                }
                if v is WKWebView || v is UISlider || v is UISwitch {
                    return true
                }
                if let tv = v as? UITextView, tv.selectedRange.length > 0 {
                    return true
                }
                let viewName = String(describing: type(of: v))
                if viewName.contains("SelectionGrabber") || viewName.contains("SelectionHandle") {
                    return true
                }
                cur = v.superview
            }
            return false
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled,
                  let anchor,
                  let window = anchor.window,
                  !anchor.isHidden,
                  anchor.alpha >= 0.01,
                  let scrollView,
                  !scrollView.isDecelerating else { return false }
            // Never start a swipe while TurnRail scrubbing is active or when
            // the touch lands inside TurnRail's live touch strip (including
            // safe-area-inset rails on landscape / iPhone Duo).
            if Self.isTurnRailActive(in: window) || Self.isTouchInTurnRailStrip(touch, in: window) {
                return false
            }
            // Ignore touches outside this bubble/row's bounds.
            let local = touch.location(in: anchor)
            guard anchor.bounds.contains(local) else { return false }
            // Ignore touches in the right-edge bezel (both window & pane edges),
            // extending the pane's right exclusion over TurnRail's touch strip
            // whenever the turn rail is visible.
            let windowX = touch.location(in: window).x
            let windowWidth = window.bounds.width
            let paneFrame = scrollView.convert(scrollView.bounds, to: window)
            let paneX = windowX - paneFrame.minX
            let paneWidth = paneFrame.width
            let paneRightEdge = SwipeReplyMetrics.rightEdgeInset(hasTurnRail: Self.hasTurnRail(in: window))
            if SwipeReplyMetrics.isInRightEdgeZone(
                startX: windowX,
                containerWidth: windowWidth,
                edgeInset: SwipeReplyMetrics.edgeExclusion
            ) || SwipeReplyMetrics.isInRightEdgeZone(
                startX: paneX,
                containerWidth: paneWidth,
                edgeInset: paneRightEdge
            ) {
                return false
            }
            // Never steal from inner horizontal scrollers (code blocks / tables /
            // math / carousels), WebView widgets, text selection, or overlays
            // outside `scrollView`.
            if Self.shouldIgnoreTouchView(touch.view, stoppingAt: scrollView) {
                return false
            }
            return true
        }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard enabled, let pan = g as? UIPanGestureRecognizer, let view = pan.view else { return false }
            if let window = anchor?.window, Self.isTurnRailActive(in: window) { return false }
            let t = pan.translation(in: view)
            if t != .zero {
                return SwipeReplyMetrics.shouldBeginPan(dx: t.x, dy: t.y)
            }
            let v = pan.velocity(in: view)
            return SwipeReplyMetrics.shouldBeginPan(dx: v.x, dy: v.y)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
            if other is UIScreenEdgePanGestureRecognizer { return true }
            if let inner = other.view as? UIScrollView,
               let scrollView,
               inner !== scrollView,
               other === inner.panGestureRecognizer,
               Self.isHorizontallyScrollable(inner) {
                return true
            }
            if String(describing: type(of: other)).contains("TextRangeAdjustment") {
                return true
            }
            if let nav = navController {
                if other === nav.interactivePopGestureRecognizer { return true }
                // EdgeSwipeBack installs its own left-edge UIPanGestureRecognizer on the nav bar's pop view.
                if other is UIPanGestureRecognizer, other.view === nav.interactivePopGestureRecognizer?.view {
                    if #available(iOS 26.0, *), other === nav.interactiveContentPopGestureRecognizer {
                        return false
                    }
                    return true
                }
            }
            return false
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            // Only the chat scroll view waits for this right-to-left pan;
            // left-to-right navigation / interactiveContentPop recognizers are
            // never delayed because LTR is disabled here.
            other === scrollView?.panGestureRecognizer
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            if other === scrollView?.panGestureRecognizer { return false }
            if other is UIPanGestureRecognizer, other.view is UIScrollView { return false }
            if other is SwipeReplyPanGestureRecognizer { return false }
            if other is TurnRailPress || other is UILongPressGestureRecognizer || other is UITapGestureRecognizer { return false }
            if other is UIScreenEdgePanGestureRecognizer { return false }
            if let nav = navController {
                if other === nav.interactivePopGestureRecognizer { return false }
                if other is UIPanGestureRecognizer, other.view === nav.interactivePopGestureRecognizer?.view { return false }
                if #available(iOS 26.0, *), other === nav.interactiveContentPopGestureRecognizer { return false }
            }
            // Never coexist with UIKit context menus, text selection, or drag-lift recognizers.
            let name = String(describing: type(of: other))
            if name.contains("ContextMenu")
                || name.contains("ClickPresentation")
                || name.contains("TextSelection")
                || name.contains("TextRangeAdjustment")
                || name.contains("Loupe")
                || name.contains("DragLift")
                || name.contains("LongPress") {
                return false
            }
            // Allow ChatView's own lightweight scroll-follow DragGesture to coexist
            // (as EdgeSwipeBack does) so it does not block this pan from beginning
            // and cleanly receives its own onEnded.
            return true
        }

        @objc private func handlePan(_ g: UIPanGestureRecognizer) {
            guard let view = g.view else { return }
            switch g.state {
            case .began:
                let startY = anchor.map { g.location(in: $0).y } ?? 0
                // Zero out UIKit's pan hysteresis so the bubble starts gliding from 0pt.
                g.setTranslation(.zero, in: view)
                parent?.onBegan(startY)
            case .changed:
                parent?.onChanged(g.translation(in: view).x)
            case .ended:
                parent?.onEnded()
            case .cancelled, .failed:
                parent?.onCancelled()
            default:
                break
            }
        }
    }
}
