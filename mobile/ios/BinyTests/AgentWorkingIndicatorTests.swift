import XCTest
@testable import Biny

/// The working matrix, as desktop-native's TestHdsWorkingLevels: the light
/// goes round with no jump, each step of the 25 fps clock moves every dot
/// only a little, and the band is always somewhere in the matrix.
final class AgentWorkingIndicatorTests: XCTestCase {
    func testTheLightGoesRoundWithNoJump() {
        let first = AgentWorkingIndicator.levels(0), last = AgentWorkingIndicator.levels(0.99999)
        for i in 0..<9 {
            XCTAssertEqual(first[i], last[i], accuracy: 1e-3, "dot \(i) jumps at the wrap")
        }
        let steps = 40 // a 1.6s pass on the 25 fps clock
        var prev = AgentWorkingIndicator.levels(0)
        for s in 1...steps {
            let lv = AgentWorkingIndicator.levels(Double(s) / Double(steps))
            for i in 0..<9 {
                XCTAssertLessThanOrEqual(abs(lv[i] - prev[i]), 0.45, "step \(s): dot \(i) moves too far in one tick")
            }
            XCTAssertGreaterThanOrEqual(lv.max() ?? 0, 0.2, "step \(s): the matrix is dark")
            prev = lv
        }
        let early = AgentWorkingIndicator.levels(1.0 / 7)
        XCTAssertGreaterThan(early[0], early[8], "the top-left dot lights before the bottom-right")
    }
}
