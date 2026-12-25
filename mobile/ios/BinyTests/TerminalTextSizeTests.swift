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

    func testFitStopsAtTheFloorForAWidePane() {
        // A Mac's full-width pane, 200 columns, would be ~3.1 pt.
        let fit = TerminalTextSize.fit(columns: 200, width: 373, perPoint: perPoint)
        XCTAssertEqual(fit.size, TerminalTextSize.fitFloor)
        XCTAssertTrue(fit.clamped, "past the floor the screen pans sideways")
        XCTAssertGreaterThanOrEqual(TerminalTextSize.fitFloor, 9)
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

    func testStepsGoAWholePointAndStayInRange() {
        XCTAssertEqual(TerminalTextSize.stepped(12, by: 1), 13)
        XCTAssertEqual(TerminalTextSize.stepped(12, by: -1), 11)
        // A pinched size steps to the next whole point that way.
        XCTAssertEqual(TerminalTextSize.stepped(12.4, by: 1), 13)
        XCTAssertEqual(TerminalTextSize.stepped(12.4, by: -1), 12)
        XCTAssertEqual(TerminalTextSize.stepped(12.6, by: -1), 12)
        XCTAssertEqual(TerminalTextSize.stepped(TerminalTextSize.range.upperBound, by: 1), TerminalTextSize.range.upperBound)
        XCTAssertEqual(TerminalTextSize.stepped(TerminalTextSize.range.lowerBound, by: -1), TerminalTextSize.range.lowerBound)
    }

    func testPinchingAFittedScreenGoesToThePanesWidthAtTheFittedSize() {
        let start = TerminalTextSize.pinchStart(mode: .fit, size: 14, fitted: 9)
        XCTAssertEqual(start.mode, .original)
        XCTAssertEqual(start.size, 9)
        let reflow = TerminalTextSize.pinchStart(mode: .reflow, size: 14, fitted: 9)
        XCTAssertEqual(reflow.mode, .reflow)
        XCTAssertEqual(reflow.size, 14)
    }
}
