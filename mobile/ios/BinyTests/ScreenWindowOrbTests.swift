import XCTest
@testable import Biny

/// The window orb's rules: which app is in front, which one its lower half
/// goes back to, the list once a window comes forward, and where a dropped
/// orb settles.
@MainActor
final class ScreenWindowOrbTests: XCTestCase {
    private func w(_ id: Int, _ app: String, focused: Bool = false) -> ScreenWindowChoice {
        ScreenWindowChoice(id: id, app: app, title: "", width: 800, height: 600, focused: focused, icon: nil, thumb: nil)
    }

    func testFrontIsTheFocusedOneOrTheFirst() {
        XCTAssertEqual(ScreenWindowOrb.front([w(1, "Dock"), w(2, "Safari", focused: true)])?.id, 2)
        XCTAssertEqual(ScreenWindowOrb.front([w(1, "Safari"), w(2, "Xcode")])?.id, 1)
        XCTAssertNil(ScreenWindowOrb.front([]))
    }

    func testPreviousIsTheFirstWindowOfAnotherApp() {
        let ws = [w(1, "Safari", focused: true), w(2, "Safari"), w(3, "Xcode"), w(4, "Notes")]
        XCTAssertEqual(ScreenWindowOrb.previous(ws)?.id, 3)
    }

    func testOneAppHasNoPrevious() {
        XCTAssertNil(ScreenWindowOrb.previous([w(1, "Safari", focused: true), w(2, "Safari")]))
        XCTAssertNil(ScreenWindowOrb.previous([]))
    }

    func testBackAndForthBetweenTwoApps() {
        var ws = [w(1, "Safari", focused: true), w(2, "Xcode"), w(3, "Notes")]
        for expected in [2, 1, 2, 1] {
            let prev = ScreenWindowOrb.previous(ws)!
            XCTAssertEqual(prev.id, expected)
            ws = ScreenWindowOrb.forward(ws, at: ws.firstIndex { $0.id == prev.id }!)
            XCTAssertEqual(ScreenWindowOrb.front(ws)?.id, expected)
            XCTAssertEqual(ws.filter(\.focused).map(\.id), [expected])
        }
        XCTAssertEqual(ws.last?.id, 3)
    }

    func testDroppedOrbSettlesOnTheNearerSide() {
        let room = CGRect(x: 0, y: 60, width: 400, height: 700)
        let left = ScreenWindowOrb.settle(CGPoint(x: 120, y: 350), in: room)
        XCTAssertFalse(left.trailing)
        XCTAssertEqual(left.y, 0.5, accuracy: 0.01)
        let right = ScreenWindowOrb.settle(CGPoint(x: 290, y: -40), in: room)
        XCTAssertTrue(right.trailing)
        XCTAssertEqual(right.y, 0)
        XCTAssertEqual(ScreenWindowOrb.settle(CGPoint(x: 10, y: 9999), in: room).y, 1)
    }
}
