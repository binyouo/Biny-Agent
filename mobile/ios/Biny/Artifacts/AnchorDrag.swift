import UIKit
import UIKit.UIGestureRecognizerSubclass

/// One finger held still on the picture, a second one dragging: the left
/// button held while the second finger moves, as a thumb holds a
/// trackpad's click while a finger drags. Touch drags from where the
/// second finger landed; the trackpad drags from the pointer.
///
/// The first finger has to have settled (down a moment, still) before the
/// second comes: two fingers landing together, or the first one moving,
/// are a pinch or a scroll as before. While the first stays down the
/// second may lift and come back to carry the drag on (`moverBack`); the
/// first lifting ends it.
///
/// Fed touches by id; the steps it returns are what the surface acts on.
struct AnchorDrag {
    enum Step: Equatable {
        /// The second finger moved off where it landed (`at`): the button
        /// goes down…
        case start(CGPoint)
        /// …the second finger is here…
        case move(CGPoint)
        /// …lifted here, the first still down…
        case moverUp(CGPoint)
        /// …a finger back down here, carrying the drag on…
        case moverBack(CGPoint)
        /// …the first finger lifted: the drag is over…
        case anchorUp
        /// …and every finger is off the glass.
        case done
    }

    enum Verdict: Equatable { case pending, dragging, failed }

    /// How long the first finger is down, still, before a second one
    /// counts as dragging rather than the other half of a pinch.
    static let settle: TimeInterval = 0.2
    /// How far the held finger may wander (points).
    static let anchorSlop: CGFloat = 10
    /// How far the second finger moves before the button goes down.
    static let moverSlop: CGFloat = 8

    private(set) var verdict = Verdict.pending
    private var anchor: (id: Int, at: CGPoint, time: TimeInterval)?
    private var mover: (id: Int, at: CGPoint)?
    private var anchorGone = false
    private var down: Set<Int> = []

    /// No finger of the gesture is on the glass.
    var allUp: Bool { down.isEmpty }

    mutating func began(_ id: Int, at p: CGPoint, time t: TimeInterval) -> [Step] {
        down.insert(id)
        switch verdict {
        case .failed:
            return []
        case .pending:
            guard let anchor else {
                self.anchor = (id, p, t)
                return []
            }
            // A third finger, or the second too soon after the first: not ours.
            guard mover == nil, t - anchor.time >= Self.settle else { verdict = .failed; return [] }
            mover = (id, p)
            return []
        case .dragging:
            guard !anchorGone, mover == nil else { return [] }
            mover = (id, p)
            return [.moverBack(p)]
        }
    }

    mutating func moved(_ id: Int, to p: CGPoint) -> [Step] {
        switch verdict {
        case .failed:
            return []
        case .pending:
            if let anchor, anchor.id == id, Self.distance(p, anchor.at) > Self.anchorSlop {
                verdict = .failed
                return []
            }
            guard let mover, mover.id == id, Self.distance(p, mover.at) > Self.moverSlop else { return [] }
            verdict = .dragging
            return [.start(mover.at), .move(p)]
        case .dragging:
            guard let mover, mover.id == id else { return [] }
            return [.move(p)]
        }
    }

    mutating func ended(_ id: Int, at p: CGPoint) -> [Step] {
        down.remove(id)
        switch verdict {
        case .failed:
            return []
        case .pending:
            // A finger lifted before anything dragged: a tap, a hold or a
            // two-finger tap, never this.
            verdict = .failed
            return []
        case .dragging:
            var steps: [Step] = []
            if let anchor, anchor.id == id, !anchorGone {
                anchorGone = true
                mover = nil
                steps.append(.anchorUp)
            } else if let mover, mover.id == id {
                self.mover = nil
                steps.append(.moverUp(p))
            }
            if down.isEmpty { steps.append(.done) }
            return steps
        }
    }

    private static func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }
}

/// `AnchorDrag` over a view's touches. Begins once the second finger
/// drags, and ends only when every finger is up, so the surface's other
/// gestures can tell a finger of this one from a fresh touch.
final class AnchorDragRecognizer: UIGestureRecognizer {
    var onStep: (AnchorDrag.Step) -> Void = { _ in }
    private var machine = AnchorDrag()
    private var ids: [ObjectIdentifier: Int] = [:]

    private func id(_ t: UITouch) -> Int {
        if let n = ids[ObjectIdentifier(t)] { return n }
        let n = ids.count
        ids[ObjectIdentifier(t)] = n
        return n
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for t in touches { machine.began(id(t), at: t.location(in: view), time: t.timestamp).forEach(onStep) }
        settle()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        for t in touches { machine.moved(id(t), to: t.location(in: view)).forEach(onStep) }
        settle()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        for t in touches { machine.ended(id(t), at: t.location(in: view)).forEach(onStep) }
        settle()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        touchesEnded(touches, with: event)
    }
    private var finished = false
    private func settle() {
        switch machine.verdict {
        case .pending:
            break
        case .failed:
            if state == .possible { state = .failed }
        case .dragging:
            if finished { return }
            if state == .possible {
                state = .began
            } else if machine.allUp {
                finished = true
                state = .ended
            } else {
                state = .changed
            }
        }
    }

    override func reset() {
        // UIKit may reset a recognizer mid-drag (system gesture, backgrounding,
        // recognizer disabled) without calling touchesEnded/touchesCancelled.
        // Always close out an active drag so PageTouchSurface never stays stuck
        // with anchorActive == true or an orphaned held mouse button.
        if machine.verdict == .dragging, !finished {
            finished = true
            onStep(.done)
        }
        super.reset()
        machine = AnchorDrag()
        ids = [:]
        finished = false
    }
}
