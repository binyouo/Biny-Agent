import XCTest
@testable import Biny

/// The Remote Browser's page moves under the finger before the computer's
/// frame shows it, and the frames catch up without a jump.
@MainActor
final class BrowserPageScrollTests: XCTestCase {
    private func tagged(maxY: CGFloat = 3000) -> BrowserPageScroll {
        let s = BrowserPageScroll()
        s.viewHeight = 700
        s.frameShown(scrolled: 0, sy: 0)
        s.extent(maxY: maxY)
        return s
    }

    func testAnOlderComputerMovesNothingAhead() {
        let s = BrowserPageScroll()
        s.frameShown(scrolled: nil, sy: nil)
        _ = s.send(dy: 40)
        XCTAssertEqual(s.offset, 0)
    }

    func testTheFingerMovesThePageAtOnce() {
        let s = tagged()
        let a = s.send(dy: 30)
        let b = s.send(dy: 20)
        XCTAssertEqual(b, a + 1)
        XCTAssertEqual(s.offset, 50)
    }

    func testAFrameThatShowsTheScrollsTakesTheirPlaceWithoutAJump() {
        let s = tagged()
        _ = s.send(dy: 30)
        let b = s.send(dy: 20)
        s.frameShown(scrolled: b - 1, sy: 30)
        XCTAssertEqual(s.offset, 20)
        s.frameShown(scrolled: b, sy: 50)
        XCTAssertEqual(s.offset, 0)
    }

    func testAFrameThatDisagreesEasesInsteadOfJumping() {
        let s = tagged()
        let id = s.send(dy: 50)
        // The page only went 40 (the frame disagrees by 10): the screen's
        // top stays where it was, then eases to the frame.
        s.frameShown(scrolled: id, sy: 40)
        XCTAssertEqual(s.offset, 10, accuracy: 0.01)
        let done = expectation(description: "eased")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { done.fulfill() }
        wait(for: [done], timeout: 2)
        XCTAssertEqual(s.offset, 0)
    }

    func testThePageTopStretchesLikeARubberBand() {
        let s = tagged()
        _ = s.send(dy: -300)
        XCTAssertLessThan(s.offset, 0)
        XCTAssertGreaterThan(s.offset, -300)
    }

    func testThePageEndHoldsAndSettlesBackWhenTheFingerStops() {
        let s = tagged(maxY: 100)
        _ = s.send(dy: 400)
        XCTAssertGreaterThan(s.offset, 100)
        XCTAssertLessThan(s.offset, 400)
        let done = expectation(description: "settled")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { done.fulfill() }
        wait(for: [done], timeout: 2)
        XCTAssertEqual(s.offset, 100, accuracy: 0.5)
    }

    func testAnInnerScrollersFrameIsShownAsItIs() {
        let s = tagged()
        let id = s.send(dy: 60)
        // The document did not move: the frame shows the inner scroller's own move.
        s.frameShown(scrolled: id, sy: 0)
        XCTAssertEqual(s.offset, 0)
    }

    func testScrollsTakenWithoutAFrameLetGo() {
        let s = tagged()
        let id = s.send(dy: 60)
        s.scrolled(id)
        let done = expectation(description: "eased")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { done.fulfill() }
        wait(for: [done], timeout: 2)
        XCTAssertEqual(s.offset, 0)
    }
}
