import XCTest
@testable import Biny

/// A few bubbles on a sheet are under-filled (X: @Gyteng): they take a firm
/// hold, less with every try, and the same ones come back with a saved sheet.
final class BubbleSoftTests: XCTestCase {
    func testAboutOneInNineIsUnderFilled() {
        let n = 20_000
        var soft = 0
        for k in 0..<n where BubbleFilmView.Bubble.isSoft(seed: (0xA1B2_C3D4 ^ (UInt64(k) &* 0x9E37_79B9_7F4A_7C15)) >> 7) { soft += 1 }
        let share = Double(soft) / Double(n)
        XCTAssert((0.08...0.14).contains(share), "share \(share)")
        // A sheet brought back has the same soft ones.
        XCTAssertEqual(BubbleFilmView.Bubble.isSoft(seed: 12345), BubbleFilmView.Bubble.isSoft(seed: 12345))
    }

    func testEachTryLeavesLessAirToPushAside() {
        let first = BubbleFilmView.Bubble.softNeed(tries: 0, 0)
        XCTAssertGreaterThan(first, 0.26, "a soft bubble gave as fast as a full one")
        var last = first
        for t in 1...4 {
            let need = BubbleFilmView.Bubble.softNeed(tries: t, 0)
            XCTAssertLessThan(need, last)
            last = need
        }
        XCTAssertEqual(BubbleFilmView.Bubble.softNeed(tries: 9, 0), last, "it stops getting easier after four tries")
        XCTAssertLessThanOrEqual(BubbleFilmView.Bubble.softNeed(tries: 0, 1), 0.8 + 1e-9)
    }
}
