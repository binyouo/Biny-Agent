import UIKit
import UIKit.UIGestureRecognizerSubclass
import XCTest
@testable import Biny

/// The Mac screen's surface turning a held finger and a dragging one
/// (`AnchorDrag` steps) into a drag on the Mac: the button down, moved and
/// up once, and the held finger's own hold and lift neither right-click
/// nor click. Fed the steps as `AnchorDragRecognizer` hands them on, with
/// the hold and tap recognizers in the states UIKit puts them in around it.
@MainActor
final class AnchorDragSurfaceTests: XCTestCase {
    /// A 200×100 box showing a 1000×500 page, so a page point is 5× a box point.
    private func surface(pointer: (() -> CGPoint)? = nil) -> (PageTouchSurface.Coordinator, () -> [String]) {
        let c = PageTouchSurface.Coordinator()
        c.size = CGSize(width: 200, height: 100)
        c.viewport = c.size
        c.pageSize = CGSize(width: 1000, height: 500)
        c.perAxis = true
        c.anchorDrag = true
        c.pointer = pointer
        var events: [String] = []
        c.onEvent = { e in
            switch e {
            case .press(let p): events.append("press \(Int(p.x)),\(Int(p.y))")
            case .move(let p): events.append("move \(Int(p.x)),\(Int(p.y))")
            case .release(let p): events.append("release \(Int(p.x)),\(Int(p.y))")
            case .holdArmed: events.append("holdArmed")
            case .tap: events.append("tap")
            case .longPress: events.append("longPress")
            case .secondaryTap: events.append("secondaryTap")
            default: events.append("other")
            }
        }
        return (c, { events })
    }

    private let view = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
    private lazy var holdG: UILongPressGestureRecognizer = {
        let g = UILongPressGestureRecognizer()
        view.addGestureRecognizer(g)
        return g
    }()

    private func hold(_ c: PageTouchSurface.Coordinator, _ s: UIGestureRecognizer.State) {
        holdG.state = s
        XCTAssertEqual(holdG.state, s, "the stand-in hold took its state")
        c.hold(holdG)
    }

    private func tap(_ c: PageTouchSurface.Coordinator) {
        let g = UITapGestureRecognizer()
        view.addGestureRecognizer(g)
        g.state = .ended
        c.tap(g)
    }

    func testTouchDragsFromWhereTheSecondFingerLanded() {
        let (c, events) = surface()
        hold(c, .began) // the first finger, held a moment before the second came
        c.anchorStep(.start(CGPoint(x: 20, y: 20)))
        c.anchorStep(.move(CGPoint(x: 40, y: 30)))
        c.anchorStep(.move(CGPoint(x: 60, y: 40)))
        c.anchorStep(.moverUp(CGPoint(x: 60, y: 40)))
        c.anchorStep(.anchorUp)
        c.anchorStep(.done)
        hold(c, .ended)
        tap(c)
        XCTAssertEqual(events(), ["holdArmed", "press 100,100", "move 200,150", "move 300,200", "release 300,200"])
    }

    func testTouchFingerBackPressesAgainWhereItLands() {
        let (c, events) = surface()
        c.anchorStep(.start(CGPoint(x: 20, y: 20)))
        c.anchorStep(.move(CGPoint(x: 60, y: 20)))
        c.anchorStep(.moverUp(CGPoint(x: 60, y: 20)))
        c.anchorStep(.moverBack(CGPoint(x: 100, y: 60)))
        c.anchorStep(.move(CGPoint(x: 140, y: 60)))
        c.anchorStep(.anchorUp)
        c.anchorStep(.done)
        XCTAssertEqual(events(), ["press 100,100", "move 300,100", "release 300,100",
                                  "press 500,300", "move 700,300", "release 700,300"])
    }

    func testTrackpadDragsThePointerAndKeepsTheButtonThroughALift() {
        var cursor = CGPoint(x: 500, y: 250)
        let (c, events) = surface(pointer: { cursor })
        let base = c.onEvent
        c.onEvent = { e in
            if case .move(let p) = e { cursor = p }
            base(e)
        }
        hold(c, .began)
        c.anchorStep(.start(CGPoint(x: 100, y: 50)))
        c.anchorStep(.move(CGPoint(x: 120, y: 50)))
        c.anchorStep(.move(CGPoint(x: 140, y: 50)))
        c.anchorStep(.moverUp(CGPoint(x: 140, y: 50)))
        c.anchorStep(.moverBack(CGPoint(x: 100, y: 50)))
        c.anchorStep(.move(CGPoint(x: 120, y: 50)))
        c.anchorStep(.anchorUp)
        c.anchorStep(.done)
        hold(c, .ended)
        tap(c)
        let e = events()
        XCTAssertEqual(e.first, "holdArmed")
        XCTAssertEqual(e[1], "press 500,250", "down at the pointer: \(e)")
        XCTAssertEqual(e.filter { $0.hasPrefix("press") }.count, 1, "one press through the lift: \(e)")
        XCTAssertEqual(e.filter { $0.hasPrefix("release") }, ["release \(Int(cursor.x)),\(Int(cursor.y))"], "\(e)")
        XCTAssertEqual(e.last?.hasPrefix("release"), true, "nothing after the release: \(e)")
        XCTAssertGreaterThan(cursor.x, 500 + 3 * 60, "the pointer went right with the finger, three moves of 20: \(e)")
        XCTAssertEqual(cursor.y, 250, accuracy: 0.5)
    }

    func testOffSurfaceTouchDoesNotPress() {
        let (c, events) = surface()
        c.anchorStep(.start(CGPoint(x: 260, y: 20))) // beside the picture
        c.anchorStep(.move(CGPoint(x: 280, y: 20)))
        c.anchorStep(.anchorUp)
        c.anchorStep(.done)
        tap(c)
        XCTAssertEqual(events(), [])
    }

    func testAPlainTapStillClicks() {
        let (c, events) = surface()
        tap(c)
        XCTAssertEqual(events(), ["tap"])
    }
}
