// Hold to talk, as in WeChat: press and hold the composer's field, speak,
// let go and the words are sent. While held, the screen dims
// and a semicircle rises from the bottom under the finger, with Cancel,
// Edit and Polish above it and the words above them (HoldToTalkPanel):
// slide the holding finger onto one and let go there, or press it with a
// second finger; slid up out of the semicircle, letting go cancels. Edit
// stops and puts the words in the field to correct first; Polish has the
// computer's model clean them up (POST /api/dictation/polish) and puts
// that in the field. A quick tap is an ordinary tap on the field; a hold let go
// too soon was a slip and does nothing. VoiceOver
// gets the field's Dictate action instead, the review-first dictation pill
// (the words land in the field): holding is no gesture for a screen reader.
//
// Recognition is the same `Dictation` the agent composer and the screen
// pages use (ScreenDictation.swift), with the engine from Settings → Voice
// Input.

import SwiftUI
import UIKit

enum HoldToTalk {
    /// Held this long, a press is a hold and the microphone opens; shorter
    /// is a tap.
    static let holdAfter: Duration = .milliseconds(250)
    /// The same, on the focused field, where a press that moves first is
    /// the text's (selection, the loupe).
    static let focusedHoldAfter: TimeInterval = 0.3
    /// A hold let go sooner than this, counted from the touch, was a slip.
    static let minimumHold: TimeInterval = 0.5
    /// How far up the finger slides before letting go cancels.
    static let cancelDistance: CGFloat = 60

    /// The card's buttons take the holding finger over at least this much,
    /// whatever their drawn size,
    static let minimumTarget: CGFloat = 44
    /// and this much beyond: the finger hides what it is on.
    static let targetSlop: CGFloat = 8

    /// Where the holding finger is, and so what letting go there does.
    enum Aim: Equatable {
        /// Anywhere else: send.
        case none
        /// Slid up past `cancelDistance`, not on a button: cancel.
        case slideCancel
        /// On the card's Cancel.
        case cancelButton
        /// On the card's Edit.
        case editButton
        /// On the card's Polish.
        case polishButton

        var cancels: Bool { self == .slideCancel || self == .cancelButton }
        var onButton: Bool { self == .cancelButton || self == .editButton || self == .polishButton }
    }

    enum Outcome: Equatable {
        /// Let go before the hold began: an ordinary tap.
        case tap
        /// Held, but too briefly to be meant: nothing happens.
        case tooShort
        /// Let go in the cancel zone or on Cancel.
        case cancel
        /// Let go on Edit: the words go into the field.
        case edit
        /// Let go on Polish: the words, cleaned up, go into the field.
        case polish
        /// Let go: the words are sent.
        case send
    }

    static func inCancelZone(_ translation: CGSize) -> Bool {
        translation.height <= -cancelDistance
    }

    /// A button's frame grown to what a finger can hit.
    static func hitArea(_ frame: CGRect) -> CGRect {
        guard !frame.isNull, !frame.isEmpty else { return .null }
        return frame.insetBy(dx: -(max(0, (minimumTarget - frame.width) / 2) + targetSlop),
                             dy: -(max(0, (minimumTarget - frame.height) / 2) + targetSlop))
    }

    /// The buttons first (the nearest one where their areas meet), then the
    /// slide up: past `cancelDistance` and out of the semicircle (`arc`, the
    /// whole ellipse it is the top of; null: anywhere). `point` and the
    /// frames are in window points.
    static func aim(at point: CGPoint, translation: CGSize, cancel: CGRect, edit: CGRect,
                    polish: CGRect = .null, arc: CGRect = .null) -> Aim {
        func d(_ r: CGRect) -> CGFloat { hypot(point.x - r.midX, point.y - r.midY) }
        let hit = [(Aim.cancelButton, cancel), (.editButton, edit), (.polishButton, polish)]
            .filter { hitArea($0.1).contains(point) }
            .min { d($0.1) < d($1.1) }
        if let hit { return hit.0 }
        return inCancelZone(translation) && !inEllipse(arc, point) ? .slideCancel : .none
    }

    /// Inside the ellipse drawn in `frame`; never when it is null.
    static func inEllipse(_ frame: CGRect, _ p: CGPoint) -> Bool {
        guard !frame.isNull, frame.width > 0, frame.height > 0 else { return false }
        let x = (p.x - frame.midX) / (frame.width / 2), y = (p.y - frame.midY) / (frame.height / 2)
        return x * x + y * y <= 1
    }

    /// Coyote time for button aims on lift-off: if the holding thumb drifted
    /// off Cancel or Edit within the last 120ms before touch-up, honor that
    /// intentional button aim so lift-off jitter cannot accidentally send a
    /// recording the user meant to cancel or edit.
    static let aimCoyoteWindow: TimeInterval = 0.12

    struct AimCoyote: Sendable, Equatable {
        private(set) var latched: Aim = .none
        private(set) var latchedAt: Date?

        mutating func record(_ aim: Aim, now: Date = Date()) {
            if aim.onButton {
                latched = aim
                latchedAt = now
            } else if aim == .slideCancel {
                // Deliberately moved into slide-cancel: clear any edit latch.
                latched = .none
                latchedAt = nil
            }
        }

        /// Resolve the final aim on release, applying coyote forgiveness when
        /// touch-up slipped from Cancel/Edit back to `.none` within 120ms.
        func resolve(_ current: Aim, now: Date = Date()) -> Aim {
            if current != .none { return current }
            guard latched.onButton, let at = latchedAt, now.timeIntervalSince(at) <= HoldToTalk.aimCoyoteWindow else {
                return .none
            }
            return latched
        }

        mutating func reset() {
            latched = .none
            latchedAt = nil
        }
    }

    static func outcome(holding: Bool, heldFor: TimeInterval, aim: Aim) -> Outcome {
        guard holding else { return .tap }
        if aim.cancels { return .cancel }
        if heldFor < minimumHold { return .tooShort }
        switch aim {
        case .editButton: return .edit
        case .polishButton: return .polish
        default: return .send
        }
    }
}

/// Where the panel's Cancel, Edit, Polish and semicircle are while it
/// shows: their own views, measured in the window when the holding finger
/// moves. The panel has a window of its own over the app's, the same size
/// and place, so its points are the app window's.
@MainActor enum HoldToTalkTargets {
    static weak var cancel: UIView?
    static weak var edit: UIView?
    static weak var polish: UIView?
    static weak var arc: UIView?

    static func aim(at point: CGPoint, translation: CGSize) -> HoldToTalk.Aim {
        HoldToTalk.aim(at: point, translation: translation, cancel: frame(cancel), edit: frame(edit),
                       polish: frame(polish), arc: frame(arc))
    }

    private static func frame(_ v: UIView?) -> CGRect {
        guard let v, v.window != nil, !v.isHidden else { return .null }
        return v.convert(v.bounds, to: nil)
    }
}

/// The composer's field, as in WeChat: press and hold anywhere on it to
/// talk; a quick tap is a tap (it opens the keyboard). It lies over the
/// field transparently and owns the press: while the finger is down it must
/// stay in the hierarchy, even as the field turns into the strip, or the
/// touch is lost. Hidden from VoiceOver, which reaches dictation through the
/// field's own action.
struct HoldToTalkZone: View {
    let onTap: () -> Void
    let onHoldBegan: () -> Void
    let onMove: (_ aim: HoldToTalk.Aim) -> Void
    let onRelease: (_ outcome: HoldToTalk.Outcome) -> Void
    /// The system took the touch (an alert, the app leaving).
    let onInterrupted: () -> Void

    @GestureState private var pressing = false
    @State private var pressedAt: Date?
    @State private var holdTimer: Task<Void, Never>?
    @State private var began = false
    @State private var lastAim = HoldToTalk.Aim.none
    @State private var aimCoyote = HoldToTalk.AimCoyote()

    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .gesture(press)
            .onChange(of: pressing) { _, down in
                guard !down else { return }
                // onEnded runs in the same update when the finger lifts; a
                // touch the system cancelled never reaches it.
                Task { @MainActor in
                    guard pressedAt != nil else { return }
                    reset()
                    onInterrupted()
                }
            }
            .accessibilityHidden(true)
    }

    private var press: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($pressing) { _, state, _ in state = true }
            .onChanged { value in
                if pressedAt == nil {
                    pressedAt = Date()
                    holdTimer = Task { @MainActor in
                        try? await Task.sleep(for: HoldToTalk.holdAfter)
                        guard !Task.isCancelled, pressedAt != nil else { return }
                        began = true
                        onHoldBegan()
                    }
                    return
                }
                guard began else { return }
                let aim = HoldToTalkTargets.aim(at: value.location, translation: value.translation)
                aimCoyote.record(aim)
                if aim != lastAim {
                    lastAim = aim
                    onMove(aim)
                }
            }
            .onEnded { value in
                let held = pressedAt.map { Date().timeIntervalSince($0) } ?? 0
                // A flick before the hold began is the history's (HistorySwipe), not a tap.
                if !began, HistorySwipe.direction(translation: value.translation, duration: held) != nil {
                    reset()
                    return
                }
                let rawAim = began ? HoldToTalkTargets.aim(at: value.location, translation: value.translation) : .none
                let aim = began ? aimCoyote.resolve(rawAim) : .none
                let outcome = HoldToTalk.outcome(holding: began, heldFor: held, aim: aim)
                reset()
                onRelease(outcome)
            }
    }

    private func reset() {
        holdTimer?.cancel()
        holdTimer = nil
        pressedAt = nil
        began = false
        lastAim = .none
        aimCoyote.reset()
    }
}

/// The focused field's hold-to-talk. With the keyboard up the field owns
/// its touches (cursor, selection, the loupe), so nothing may lie over it:
/// instead a long press is watched from the window, for touches inside
/// this view's frame (put it behind the field), alongside the text view's
/// own gestures. Still for `HoldToTalk.focusedHoldAfter` and it is a hold;
/// moving first leaves the touch to the text (drag-select, the loupe).
struct FocusedFieldHold: UIViewRepresentable {
    var enabled: Bool
    let onBegan: () -> Void
    let onMove: (_ aim: HoldToTalk.Aim) -> Void
    let onEnded: (_ outcome: HoldToTalk.Outcome) -> Void
    let onCancelled: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> Anchor {
        let v = Anchor()
        v.isUserInteractionEnabled = false
        v.coordinator = context.coordinator
        context.coordinator.anchor = v
        return v
    }

    func updateUIView(_ v: Anchor, context: Context) {
        context.coordinator.parent = self
        context.coordinator.recognizer.isEnabled = enabled
    }

    static func dismantleUIView(_ v: Anchor, coordinator: Coordinator) {
        coordinator.recognizer.view?.removeGestureRecognizer(coordinator.recognizer)
    }

    final class Anchor: UIView {
        weak var coordinator: Coordinator?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            coordinator?.attach(to: window)
        }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: FocusedFieldHold?
        weak var anchor: UIView?
        private var start = CGPoint.zero
        private var touchedAt = Date()
        private var aim = HoldToTalk.Aim.none
        private var aimCoyote = HoldToTalk.AimCoyote()

        lazy var recognizer: UILongPressGestureRecognizer = {
            let r = UILongPressGestureRecognizer(target: self, action: #selector(handle(_:)))
            r.minimumPressDuration = HoldToTalk.focusedHoldAfter
            r.allowableMovement = 10
            r.delaysTouchesBegan = false
            r.delaysTouchesEnded = false
            r.isEnabled = false
            r.delegate = self
            return r
        }()

        func attach(to window: UIWindow?) {
            guard recognizer.view !== window else { return }
            recognizer.view?.removeGestureRecognizer(recognizer)
            window?.addGestureRecognizer(recognizer)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let anchor, anchor.window != nil, !anchor.isHidden else { return false }
            return anchor.bounds.contains(touch.location(in: anchor))
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        private func aimNow(_ r: UIGestureRecognizer) -> HoldToTalk.Aim {
            let p = r.location(in: nil)
            return HoldToTalkTargets.aim(at: p, translation: CGSize(width: p.x - start.x, height: p.y - start.y))
        }

        @objc private func handle(_ r: UILongPressGestureRecognizer) {
            switch r.state {
            case .began:
                start = r.location(in: nil)
                touchedAt = Date().addingTimeInterval(-HoldToTalk.focusedHoldAfter)
                aim = .none
                aimCoyote.reset()
                parent?.onBegan()
            case .changed:
                let now = aimNow(r)
                aimCoyote.record(now)
                if now != aim {
                    aim = now
                    parent?.onMove(now)
                }
            case .ended:
                let finalAim = aimCoyote.resolve(aimNow(r))
                aimCoyote.reset()
                parent?.onEnded(HoldToTalk.outcome(holding: true, heldFor: Date().timeIntervalSince(touchedAt), aim: finalAim))
            case .cancelled:
                aimCoyote.reset()
                parent?.onCancelled()
            default:
                break
            }
        }
    }
}

/// The words of hold-to-talk, in Chinese when the phone is (the app has no
/// string catalog yet; these follow WeChat's wording).
enum HoldToTalkWords {
    /// Read once: the composer's placeholder asks for it in every body, and
    /// `Locale.preferredLanguages` reads the preferences each time (PM-391).
    /// Changing the language restarts the app, so it can't go stale.
    static let zh: Bool = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    static var placeholder: String { zh ? "按住 说话" : "Hold to talk" }
    static var release: String { zh ? "松开 发送" : "Release to send" }
    static var releaseToCancel: String { zh ? "松开 取消" : "Release to cancel" }
    static var releaseToEdit: String { zh ? "松开 编辑" : "Release to edit" }
    static var releaseToPolish: String { zh ? "松开 润色" : "Release to polish" }
    static var cancel: String { zh ? "取消" : "Cancel" }
    static var edit: String { zh ? "编辑" : "Edit" }
    static var polish: String { zh ? "润色" : "Polish" }
    static var polishing: String { zh ? "正在润色…" : "Polishing…" }
    static var polishFailed: String { zh ? "没能润色，放入的是原话" : "Couldn't polish; these are your own words" }
    static var starting: String { zh ? "正在准备…" : "Starting…" }
    static var listening: String { zh ? "正在听…" : "Listening…" }
    static var sending: String { zh ? "正在识别…" : "Finishing…" }
}

/// In the field's place while the finger is down: the level and how long it
/// has been. The words are in the panel over the screen (`HoldToTalkPanel`).
struct HoldToTalkStrip: View {
    let dictation: Dictation
    let startedAt: Date
    let cancelArmed: Bool
    let sending: Bool

    var body: some View {
        ZStack {
            LevelMeter(level: dictation.level, active: (dictation.state == .listening || dictation.state == .starting) && !cancelArmed && !sending,
                       tint: cancelArmed ? Theme.Personal.muted : Theme.accent)
                .frame(width: 22, height: 18)
            if !sending {
                Text(timerInterval: startedAt...Date.distantFuture, countsDown: false)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Personal.muted)
                    .fixedSize()
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .accessibilityHidden(true)
    }
}

/// What the hold-to-talk panel shows, written by the composer
/// (`HoldToTalkPanelAnchor`).
@MainActor @Observable final class HoldToTalkPanelState {
    var shown = false
    var aim = HoldToTalk.Aim.none
    /// Let go: the last words are being settled, then sent or placed.
    var sending = false
    var polishing = false
    /// The words once listening stopped (`Dictation` clears its own), shown
    /// while Polish works on them.
    var settledWords: String?
    /// The app window's bottom safe area: the semicircle sits on the home
    /// indicator's strip.
    var bottomInset: CGFloat = 0
    var topInset: CGFloat = 0
    /// How far the field's top is from the window's bottom: the semicircle
    /// rises just past it (Discord: Alex). 0: not measured.
    var fieldRise: CGFloat = 0
}

/// Puts the panel up while `active`, in a window over the app's own, so the
/// dim covers the whole screen, the composer under the finger
/// included. The holding finger's touch stays with the app's window (a
/// touch belongs to the window it began in); a second finger lands on the
/// panel's and can press its buttons.
struct HoldToTalkPanelAnchor: UIViewRepresentable {
    let active: Bool
    let aim: HoldToTalk.Aim
    let sending: Bool
    let polishing: Bool
    let settledWords: String?
    let dictation: Dictation
    let onCancel: () -> Void
    let onEdit: () -> Void
    let onPolish: () -> Void
    let onSkipPolish: () -> Void

    func makeCoordinator() -> HoldToTalkPanelPresenter { HoldToTalkPanelPresenter() }

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        v.isAccessibilityElement = false
        return v
    }

    func updateUIView(_ v: UIView, context: Context) {
        let p = context.coordinator
        p.state.aim = aim
        p.state.sending = sending
        p.state.polishing = polishing
        p.state.settledWords = settledWords
        p.actions = .init(cancel: onCancel, edit: onEdit, polish: onPolish, skipPolish: onSkipPolish)
        // Not inside SwiftUI's update: a window made here would lay out in it.
        DispatchQueue.main.async { [weak v] in
            if active, let v { p.present(from: v, dictation: dictation) } else { p.dismiss() }
        }
    }

    static func dismantleUIView(_ v: UIView, coordinator: HoldToTalkPanelPresenter) {
        coordinator.dismiss(animated: false)
    }
}

@MainActor final class HoldToTalkPanelPresenter {
    struct Actions {
        var cancel: () -> Void = {}
        var edit: () -> Void = {}
        var polish: () -> Void = {}
        var skipPolish: () -> Void = {}
    }

    let state = HoldToTalkPanelState()
    var actions = Actions()
    private var window: UIWindow?
    private var removal: DispatchWorkItem?

    func present(from view: UIView, dictation: Dictation) {
        if let window {
            // Held again while the last one was fading out.
            guard !state.shown else { return }
            removal?.cancel()
            removal = nil
            window.isUserInteractionEnabled = true
            if let host = view.window { measure(view, in: host) }
            state.shown = true
            return
        }
        guard let host = view.window, let scene = host.windowScene else { return }
        state.bottomInset = host.safeAreaInsets.bottom
        state.topInset = host.safeAreaInsets.top
        measure(view, in: host)
        let panel = HoldToTalkPanel(state: state, dictation: dictation,
                                    onCancel: { [weak self] in self?.actions.cancel() },
                                    onEdit: { [weak self] in self?.actions.edit() },
                                    onPolish: { [weak self] in self?.actions.polish() },
                                    onSkipPolish: { [weak self] in self?.actions.skipPolish() })
        let controller = UIHostingController(rootView: panel)
        controller.view.backgroundColor = .clear
        let window = UIWindow(windowScene: scene)
        window.frame = host.frame
        window.windowLevel = host.windowLevel + 1
        window.backgroundColor = .clear
        window.overrideUserInterfaceStyle = host.overrideUserInterfaceStyle
        window.tintColor = host.tintColor
        window.rootViewController = controller
        window.isHidden = false
        self.window = window
        // A frame later, so the rise and the fade are seen.
        DispatchQueue.main.async { [weak self] in self?.state.shown = true }
    }

    /// The field's top, from the window's bottom.
    private func measure(_ view: UIView, in host: UIWindow) {
        let field = view.convert(view.bounds, to: host)
        state.fieldRise = max(0, host.bounds.height - field.minY)
    }

    func dismiss(animated: Bool = true) {
        guard let window else { return }
        guard state.shown || !animated else { return }
        state.shown = false
        window.isUserInteractionEnabled = false
        removal?.cancel()
        let work = DispatchWorkItem { [weak self] in
            window.isHidden = true
            window.rootViewController = nil
            if self?.window === window { self?.window = nil }
            self?.removal = nil
        }
        removal = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (animated ? HoldToTalkPanel.exit : 0), execute: work)
    }
}

/// The hold-to-talk panel, as Alex asked (Discord): the whole screen dims
/// (no blur: the chat stays readable, Discord: ivan_lu); a semicircle rises
/// from the bottom under the finger (let go in it: send what was heard);
/// above it Cancel, Edit and Polish, left to right (slide onto one and let
/// go there); above them, in the middle of the screen, the words as they
/// stream in. The semicircle is low, its top just over the field's
/// (Discord: Alex: the first one rose too high), and the panel comes up in
/// steps rather than all at once: the semicircle, then the buttons one
/// after another, rising into place, and the words. Monochrome: the
/// semicircle is lit while letting go sends, and goes dark when the finger
/// has left it.
struct HoldToTalkPanel: View {
    let state: HoldToTalkPanelState
    let dictation: Dictation
    let onCancel: () -> Void
    let onEdit: () -> Void
    let onPolish: () -> Void
    /// A tap while Polish works: the words as said, now.
    let onSkipPolish: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The app's own scheme: read here, outside the `.dark` the panel sets
    /// for its contents below.
    @Environment(\.colorScheme) private var appScheme
    private var look: HoldLook { HoldLook.of(dark: appScheme == .dark) }

    static let enter = 0.28
    static let exit = 0.18
    private static let button: CGFloat = 64
    /// How far the semicircle's top stands over the field's.
    static let domeOver: CGFloat = 18

    /// The semicircle's height, the home indicator's strip included: just
    /// over the field, never lower than its words need, never taller than
    /// the first one was.
    static func domeHeight(width w: CGFloat, fieldRise: CGFloat, bottomInset: CGFloat) -> CGFloat {
        let cap = min(w * 0.42, 176) + bottomInset
        guard fieldRise > 0 else { return cap }
        return min(max(fieldRise + domeOver, bottomInset + 84), cap)
    }

    private var aim: HoldToTalk.Aim { state.aim }
    private var busy: Bool { state.sending || state.polishing }
    /// Letting go here sends.
    private var lit: Bool { aim == .none && !busy }

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let dome = Self.domeHeight(width: w, fieldRise: state.fieldRise, bottomInset: state.bottomInset)
            ZStack(alignment: .bottom) {
                backdrop
                VStack(spacing: 0) {
                    // The words in the middle of what is left above the buttons.
                    Spacer(minLength: state.topInset + 24)
                    bubble
                        .padding(.horizontal, 24)
                        .modifier(PanelRise(shown: state.shown, delay: 0.07, lift: 10, scale: 0.94, anchor: .center))
                    Spacer(minLength: 24)
                    buttons(width: w)
                        .padding(.bottom, 18)
                        .opacity(busy ? 0 : 1)
                    semicircle(width: w, height: dome)
                        .offset(y: state.shown || reduceMotion ? 0 : dome)
                        .opacity(state.shown ? 1 : 0)
                }
            }
            .frame(width: w, height: geo.size.height)
        }
        .ignoresSafeArea()
        .animation(state.shown ? .timingCurve(0.23, 1, 0.32, 1, duration: Self.enter) : .timingCurve(0.23, 1, 0.32, 1, duration: Self.exit),
                   value: state.shown)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.18), value: aim)
        .animation(.easeOut(duration: 0.15), value: busy)
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("holdToTalkPanel")
    }

    private var backdrop: some View {
        // A dim, not a blur: the chat stays readable behind the panel, to
        // look back at while finding the words (Discord: ivan_lu).
        Color.black.opacity(0.5)
        .ignoresSafeArea()
        .opacity(state.shown ? 1 : 0)
        .contentShape(Rectangle())
        .onTapGesture { onSkipPolish() }
        .allowsHitTesting(state.polishing)
    }

    // MARK: Words

    private var words: String { state.settledWords ?? dictation.transcript }

    private var bubble: some View {
        Group {
            if case .failed(let message) = dictation.state {
                Text(message).foregroundStyle(Theme.Text.destructive)
            } else if words.isEmpty {
                Text(dictation.state == .starting ? HoldToTalkWords.starting : HoldToTalkWords.listening)
                    .foregroundStyle(look.ink.opacity(0.45))
            } else {
                Text(words).foregroundStyle(look.ink.opacity(aim.cancels ? 0.4 : 0.88))
            }
        }
        .font(.message)
        .lineSpacing(4)
        .lineLimit(9)
        .truncationMode(.head)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
        .frame(minWidth: 120, alignment: .leading)
        .background(look.bubble.opacity(aim.cancels ? 0.58 : 1), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .contentTransition(.opacity)
        .animation(.easeOut(duration: 0.15), value: dictation.transcript)
        .allowsHitTesting(false)
        .accessibilityAddTraits(.updatesFrequently)
        .accessibilityIdentifier("holdToTalkWords")
    }

    // MARK: Buttons

    private func buttons(width: CGFloat) -> some View {
        // One after another, left to right, 30 ms apart, as the semicircle
        // comes up under them.
        HStack(alignment: .top, spacing: 0) {
            PanelButton(title: HoldToTalkWords.cancel, symbol: "xmark", id: "holdToTalkCancel",
                        target: .cancelButton, armed: aim == .cancelButton, action: onCancel)
                .modifier(PanelRise(shown: state.shown, delay: 0.04, lift: 22, scale: 0.9, anchor: .bottom))
                .frame(maxWidth: .infinity)
            PanelButton(title: HoldToTalkWords.edit, symbol: "character.cursor.ibeam", id: "holdToTalkEdit",
                        target: .editButton, armed: aim == .editButton, action: onEdit)
                .modifier(PanelRise(shown: state.shown, delay: 0.07, lift: 22, scale: 0.9, anchor: .bottom))
                .frame(maxWidth: .infinity)
            PanelButton(title: HoldToTalkWords.polish, symbol: "wand.and.stars", id: "holdToTalkPolish",
                        target: .polishButton, armed: aim == .polishButton, action: onPolish)
                .modifier(PanelRise(shown: state.shown, delay: 0.10, lift: 22, scale: 0.9, anchor: .bottom))
                .frame(maxWidth: .infinity)
        }
        .padding(.horizontal, max(12, width * 0.06))
        .allowsHitTesting(!busy)
    }

    // MARK: Semicircle

    private func semicircle(width w: CGFloat, height dome: CGFloat) -> some View {
        ZStack(alignment: .top) {
            Ellipse()
                .fill(lit ? look.dome : look.domeOff)
                .frame(width: w * 1.3, height: dome * 2)
                .background { ArcProbe() }
            VStack(spacing: 10) {
                Text(status)
                    .font(.footnote.weight(.medium))
                    .tracking(0.4)
                    .foregroundStyle(lit ? look.domeInk : Color.white.opacity(0.85))
                    .contentTransition(.opacity)
                LevelMeter(level: dictation.level, active: dictation.state == .listening && !busy && !aim.cancels,
                           tint: lit ? look.domeInk : Color.white.opacity(0.85))
                    .scaleEffect(1.3)
                    .frame(height: 24)
            }
            .padding(.top, max(20, (dome - state.bottomInset) * 0.24))
        }
        .frame(width: w, height: dome, alignment: .top)
        .clipped()
        .allowsHitTesting(false)
    }

    private var status: String {
        if state.polishing { return HoldToTalkWords.polishing }
        if state.sending { return HoldToTalkWords.sending }
        switch aim {
        case .slideCancel, .cancelButton: return HoldToTalkWords.releaseToCancel
        case .editButton: return HoldToTalkWords.releaseToEdit
        case .polishButton: return HoldToTalkWords.releaseToPolish
        case .none: return dictation.state == .starting ? HoldToTalkWords.starting : HoldToTalkWords.release
        }
    }
}

/// Comes up into place when the panel shows, `delay` after the semicircle
/// starts; goes at once, all together, when it closes. Reduce Motion: the
/// fade alone.
/// The panel's light parts, the semicircle and the words' bubble: white in a
/// light theme; a raised grey with light words in a dark one, where a white
/// slab glared out of the dark app (Discord: tangcuyu). Same on Android.
struct HoldLook: Equatable {
    let dome: Color
    let domeOff: Color
    let domeInk: Color
    let bubble: Color
    let ink: Color

    static let light = HoldLook(dome: .white.opacity(0.94), domeOff: .white.opacity(0.14), domeInk: .black.opacity(0.72),
                                bubble: .white.opacity(0.94), ink: .black)
    static let dark = HoldLook(dome: Color(red: 0x48 / 255, green: 0x48 / 255, blue: 0x4A / 255), domeOff: .white.opacity(0.08),
                               domeInk: .white.opacity(0.92),
                               bubble: Color(red: 0x3A / 255, green: 0x3A / 255, blue: 0x3C / 255), ink: .white)
    static func of(dark: Bool) -> HoldLook { dark ? .dark : .light }
}

private struct PanelRise: ViewModifier {
    let shown: Bool
    let delay: Double
    let lift: CGFloat
    let scale: CGFloat
    let anchor: UnitPoint
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let still = shown || reduceMotion
        content
            .opacity(shown ? 1 : 0)
            .scaleEffect(still ? 1 : scale, anchor: anchor)
            .offset(y: still ? 0 : lift)
            .animation(shown ? .timingCurve(0.23, 1, 0.32, 1, duration: HoldToTalkPanel.enter).delay(delay)
                             : .timingCurve(0.23, 1, 0.32, 1, duration: HoldToTalkPanel.exit),
                       value: shown)
    }
}

/// Cancel, Edit or Polish: a round button with its name under it. The
/// holding finger slid onto it lights it (white, a size up) and letting go
/// there does it; a second finger can also press it, taken from the window
/// (`WindowTap`), which is also the view the finger is measured against.
private struct PanelButton: View {
    let title: String
    let symbol: String
    let id: String
    let target: HoldToTalk.Aim
    let armed: Bool
    let action: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.system(size: 21, weight: armed ? .semibold : .regular))
                .foregroundStyle(armed ? Color.black : Color.white)
                .frame(width: 64, height: 64)
                .background(armed ? Color.white : Color.white.opacity(0.14), in: Circle())
                .background { WindowTap(target: target, action: action) }
                .scaleEffect(armed ? 1.12 : 1)
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(Color.white.opacity(armed ? 1 : 0.72))
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { action() }
        .accessibilityIdentifier(id)
    }
}

/// The semicircle's whole ellipse, for `HoldToTalkTargets.arc`.
private struct ArcProbe: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        HoldToTalkTargets.arc = v
        return v
    }

    func updateUIView(_ v: UIView, context: Context) { HoldToTalkTargets.arc = v }

    static func dismantleUIView(_ v: UIView, coordinator: ()) {
        if HoldToTalkTargets.arc === v { HoldToTalkTargets.arc = nil }
    }
}

/// A tap on this view's frame, watched from the window, as
/// `FocusedFieldHold` watches the field: it fires whatever lies on top
/// there and whatever other touch is under way.
private struct WindowTap: UIViewRepresentable {
    let target: HoldToTalk.Aim
    let action: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> Anchor {
        let v = Anchor()
        v.isUserInteractionEnabled = false
        v.coordinator = context.coordinator
        context.coordinator.anchor = v
        switch target {
        case .cancelButton: HoldToTalkTargets.cancel = v
        case .editButton: HoldToTalkTargets.edit = v
        case .polishButton: HoldToTalkTargets.polish = v
        default: break
        }
        return v
    }

    func updateUIView(_ v: Anchor, context: Context) {
        context.coordinator.action = action
    }

    static func dismantleUIView(_ v: Anchor, coordinator: Coordinator) {
        coordinator.recognizer.view?.removeGestureRecognizer(coordinator.recognizer)
        if HoldToTalkTargets.cancel === v { HoldToTalkTargets.cancel = nil }
        if HoldToTalkTargets.edit === v { HoldToTalkTargets.edit = nil }
        if HoldToTalkTargets.polish === v { HoldToTalkTargets.polish = nil }
    }

    final class Anchor: UIView {
        weak var coordinator: Coordinator?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            coordinator?.attach(to: window)
        }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var action: (() -> Void)?
        weak var anchor: UIView?

        lazy var recognizer: UITapGestureRecognizer = {
            let r = UITapGestureRecognizer(target: self, action: #selector(fire))
            r.delegate = self
            return r
        }()

        func attach(to window: UIWindow?) {
            guard recognizer.view !== window else { return }
            recognizer.view?.removeGestureRecognizer(recognizer)
            window?.addGestureRecognizer(recognizer)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let anchor, anchor.window != nil else { return false }
            // A little beyond the capsule, for a finger that lands near it.
            return anchor.bounds.insetBy(dx: -4, dy: -8).contains(touch.location(in: anchor))
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        @objc private func fire() { action?() }
    }
}
