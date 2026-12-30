import XCTest
@testable import Biny

/// The terminal's text size: Shrink to Fit stays readable, a pinch and a
/// step stay in range, and a pinch on a fitted screen starts from the size
/// it was fitted at (X: @Orz_C — a 200-column pane drew at ~4 pt).
final class TerminalTextSizeTests: XCTestCase {
    /// JetBrains Mono's cell is ~0.6 of the size.
    private let perPoint: CGFloat = 0.6

    func testFitFillsTheWidthWhenThatIsReadable() {
        // 60 columns on 373 pt: ~10.4 pt.
        let fit = TerminalTextSize.fit(columns: 60, width: 373, perPoint: perPoint)
        XCTAssertEqual(fit.size, 373 / (60 * perPoint), accuracy: 0.001)
        XCTAssertFalse(fit.clamped)
    }

    func testFitOfANarrowPaneIsNoLargerThanTheRange() {
        let fit = TerminalTextSize.fit(columns: 10, width: 373, perPoint: perPoint)
        XCTAssertEqual(fit.size, TerminalTextSize.range.upperBound)
        XCTAssertFalse(fit.clamped)
    }

    func testFitBeforeTheWidthIsKnown() {
        XCTAssertEqual(TerminalTextSize.fit(columns: 80, width: 0, perPoint: perPoint).size, TerminalTextSize.standard)
    }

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
