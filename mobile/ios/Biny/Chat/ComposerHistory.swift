// A shell's history for a message box, as on the desktop
// (desktop-native composer_history.go): a quick swipe up on the field
// brings back the last message sent, another the one before; a swipe down
// walks back towards the newest and then to the empty field. It only acts
// while the field is empty or still shows the message it brought back, so
// nothing being written is ever replaced. Each box keeps its own: a chat
// brings back what was sent in that chat, an agent's pane what was sent to
// that pane, never another chat's messages.

import SwiftUI
import UIKit

@MainActor final class ComposerHistory {
    // The one global list each was before stays behind under
    // "composer.history" / "herdr.composer.history".
    static let biny = ComposerHistory(key: "composer.history.byChat")
    static let herdr = ComposerHistory(key: "herdr.composer.history.byPane")

    /// Messages a box keeps.
    static let limit = 100
    /// Boxes kept, the ones written to last.
    static let boxLimit = 60

    private struct Box: Codable {
        var box: String
        var items: [String] // oldest first
    }

    private let key: String
    private let defaults: UserDefaults
    private var boxes: [Box] // least recently written to first
    /// By field (a thread, a pane): the entry shown and its text.
    private var nav: [String: (pos: Int, shown: String)] = [:]

    init(key: String, defaults: UserDefaults = .standard) {
        self.key = key
        self.defaults = defaults
        boxes = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode([Box].self, from: $0) } ?? []
    }

    /// What was sent from box, oldest first.
    func items(box: String) -> [String] {
        boxes.last(where: { $0.box == box })?.items ?? []
    }

    /// Records a message that was sent from box.
    func add(_ text: String, box: String) {
        nav[box] = nil
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var items = items(box: box)
        guard !t.isEmpty, items.last != t else { return }
        items.append(t)
        put(box, items)
    }

    /// Hands what was sent from box `from` to box `to`: a new chat's draft,
    /// once its first message has made the thread.
    func rename(_ from: String, to: String) {
        guard from != to, let i = boxes.lastIndex(where: { $0.box == from }) else { return }
        let moved = boxes.remove(at: i).items
        nav[from] = nil
        nav[to] = nil
        var items = items(box: to)
        for s in moved where items.last != s { items.append(s) }
        put(to, items)
    }

    private func put(_ box: String, _ items: [String]) {
        boxes.removeAll { $0.box == box }
        boxes.append(Box(box: box, items: Array(items.suffix(Self.limit))))
        if boxes.count > Self.boxLimit { boxes.removeFirst(boxes.count - Self.boxLimit) }
        if let data = try? JSONEncoder().encode(boxes) { defaults.set(data, forKey: key) }
    }

    /// The text that replaces what the field holds, or nil when the swipe
    /// is not the history's.
    func step(box: String, older: Bool, text: String) -> String? {
        let items = items(box: box)
        let browsing = nav[box].map { $0.shown == text } ?? false
        if !browsing { nav[box] = nil }
        if older {
            guard browsing || text.isEmpty, !items.isEmpty else { return nil }
            let pos = browsing ? nav[box]!.pos - 1 : items.count - 1
            guard pos >= 0 else { return nil } // the oldest: stay
            return show(box, items, pos)
        }
        guard browsing, let n = nav[box] else { return nil }
        if n.pos + 1 >= items.count {
            nav[box] = nil
            return ""
        }
        return show(box, items, n.pos + 1)
    }

    private func show(_ box: String, _ items: [String], _ pos: Int) -> String {
        nav[box] = (pos, items[pos])
        return items[pos]
    }
}

/// Watches for a quick vertical swipe over the view behind the field. Like
/// `FocusedFieldHold` it watches from the window, alongside the field's own
/// gestures, and never takes the touch: the caret, selection, the loupe and
/// the hold to talk carry on as before. Only a flick counts: short from
/// touch to lift, mostly vertical, so a press that rests first (the loupe,
/// a drag-select) is left alone.
struct HistorySwipe: UIViewRepresentable {
    var enabled = true
    /// `older`: up, as ↑ on a keyboard.
    let onSwipe: (_ older: Bool) -> Void

    static let minDistance: CGFloat = 24
    static let maxDuration: TimeInterval = 0.5

    /// Up (true), down (false), or not a swipe.
    static func direction(translation t: CGSize, duration: TimeInterval) -> Bool? {
        guard duration <= maxDuration, abs(t.height) >= minDistance, abs(t.height) > abs(t.width) * 1.5 else { return nil }
        return t.height < 0
    }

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

    /// Follows one touch from down to up and never recognizes, so no other
    /// gesture waits on it or is cancelled by it.
    final class Watcher: UIGestureRecognizer {
        var onLift: ((_ translation: CGSize, _ duration: TimeInterval) -> Void)?
        private var from: CGPoint = .zero
        private var at: TimeInterval = 0
        private var tracking = false

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            guard !tracking, touches.count == 1, let t = touches.first else {
                tracking = false
                state = .failed
                return
            }
            tracking = true
            from = t.location(in: nil)
            at = t.timestamp
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            if tracking, let t = touches.first {
                let p = t.location(in: nil)
                onLift?(CGSize(width: p.x - from.x, height: p.y - from.y), t.timestamp - at)
            }
            tracking = false
            state = .failed
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
            tracking = false
            state = .failed
        }

        override func reset() {
            super.reset()
            tracking = false
        }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: HistorySwipe?
        weak var anchor: UIView?

        lazy var recognizer: Watcher = {
            let r = Watcher()
            r.cancelsTouchesInView = false
            r.delaysTouchesBegan = false
            r.delaysTouchesEnded = false
            r.delegate = self
            r.onLift = { [weak self] t, duration in
                guard let older = HistorySwipe.direction(translation: t, duration: duration) else { return }
                self?.parent?.onSwipe(older)
            }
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
    }
}
