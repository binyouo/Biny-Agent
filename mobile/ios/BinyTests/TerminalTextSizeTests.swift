import XCTest
@testable import Biny

/// The terminal's text size: a pinch and a stored size stay in range.
final class TerminalTextSizeTests: XCTestCase {
    func testPinchStaysInRange() {
        XCTAssertEqual(TerminalTextSize.pinched(from: 12, magnification: 1.5), 18)
        XCTAssertEqual(TerminalTextSize.pinched(from: 12, magnification: 0.1), TerminalTextSize.range.lowerBound)
        XCTAssertEqual(TerminalTextSize.pinched(from: 12, magnification: 10), TerminalTextSize.range.upperBound)
    }

    func testAnOlderBuildsTinySizeReadsAsTheSmallest() {
        // An older pinch could store 4 pt.
        XCTAssertEqual(TerminalTextSize.clamped(4), TerminalTextSize.range.lowerBound)
        XCTAssertEqual(TerminalTextSize.clamped(.nan), TerminalTextSize.standard)
    }
}
