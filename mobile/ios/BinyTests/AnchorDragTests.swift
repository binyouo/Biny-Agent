import XCTest
@testable import Biny

/// One finger held, another dragging: a drag on the computer; anything
/// else two fingers do stays a pinch, a scroll or a tap.
final class AnchorDragTests: XCTestCase {
    private let a = CGPoint(x: 100, y: 400), b = CGPoint(x: 200, y: 200)

    private func moved(_ p: CGPoint, _ dx: CGFloat, _ dy: CGFloat = 0) -> CGPoint { CGPoint(x: p.x + dx, y: p.y + dy) }

    func testHeldThenDraggedDrags() {
        var m = AnchorDrag()
        XCTAssertEqual(m.began(0, at: a, time: 0), [])
        XCTAssertEqual(m.began(1, at: b, time: 0.5), [])
        XCTAssertEqual(m.moved(1, to: moved(b, 4)), [], "within the slop")
        XCTAssertEqual(m.moved(1, to: moved(b, 20)), [.start(b), .move(moved(b, 20))])
        XCTAssertEqual(m.verdict, .dragging)
        XCTAssertEqual(m.moved(0, to: moved(a, 30)), [], "the held finger wandering moves nothing")
        XCTAssertEqual(m.moved(1, to: moved(b, 60, 10)), [.move(moved(b, 60, 10))])
        XCTAssertEqual(m.ended(1, at: moved(b, 60, 10)), [.moverUp(moved(b, 60, 10))])
        XCTAssertEqual(m.ended(0, at: a), [.anchorUp, .done])
    }

    func testFingerBackCarriesOn() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.began(1, at: b, time: 0.3)
        _ = m.moved(1, to: moved(b, 30))
        _ = m.ended(1, at: moved(b, 30))
        XCTAssertEqual(m.began(2, at: b, time: 1), [.moverBack(b)])
        XCTAssertEqual(m.moved(2, to: moved(b, 1)), [.move(moved(b, 1))], "no slop the second time")
        XCTAssertEqual(m.ended(0, at: a), [.anchorUp])
        XCTAssertEqual(m.moved(2, to: moved(b, 50)), [], "the held finger up: over")
        XCTAssertEqual(m.began(3, at: a, time: 2), [], "no coming back once it is over")
        XCTAssertEqual(m.ended(3, at: a), [])
        XCTAssertEqual(m.ended(2, at: moved(b, 50)), [.done])
        XCTAssertTrue(m.allUp)
    }

    func testTwoTogetherIsAPinch() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        XCTAssertEqual(m.began(1, at: b, time: 0.05), [])
        XCTAssertEqual(m.verdict, .failed)
        XCTAssertEqual(m.moved(1, to: moved(b, 40)), [])
    }

    func testHeldFingerMovingIsNotOurs() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.began(1, at: b, time: 0.5)
        XCTAssertEqual(m.moved(0, to: moved(a, 0, 25)), [])
        XCTAssertEqual(m.verdict, .failed, "both moving: a pinch")
        XCTAssertEqual(m.moved(1, to: moved(b, 40)), [])
    }

    func testOneFingerAloneIsNotOurs() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.moved(0, to: moved(a, 40))
        XCTAssertEqual(m.verdict, .failed, "a one-finger drag scrolls or moves the pointer")

        var tap = AnchorDrag()
        _ = tap.began(0, at: a, time: 0)
        XCTAssertEqual(tap.ended(0, at: a), [])
        XCTAssertEqual(tap.verdict, .failed)
    }

    func testSecondFingerTappedIsNotOurs() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.began(1, at: b, time: 0.5)
        XCTAssertEqual(m.ended(1, at: b), [])
        XCTAssertEqual(m.verdict, .failed)
    }

    func testThirdFingerIsNotOurs() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.began(1, at: b, time: 0.5)
        _ = m.began(2, at: moved(b, 50), time: 0.6)
        XCTAssertEqual(m.verdict, .failed)
    }

    func testAllUpAtOnceEnds() {
        var m = AnchorDrag()
        _ = m.began(0, at: a, time: 0)
        _ = m.began(1, at: b, time: 0.5)
        _ = m.moved(1, to: moved(b, 30))
        XCTAssertEqual(m.ended(0, at: a), [.anchorUp])
        XCTAssertEqual(m.ended(1, at: moved(b, 30)), [.done])
    }
}
