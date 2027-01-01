import UIKit
import XCTest
@testable import Biny

/// A chat's message rail: which mark is lit as the rows go by.
@MainActor
final class TurnRailTests: XCTestCase {
    private func mark(_ id: String) -> TurnRailMark { TurnRailMark(id: id, text: "m \(id)") }

    func testAboveTheFirstLoadedMessageTheOneBeforeItIsBeingRead() {
        let tracker = TurnRailTracker()
        let marks = ["u1", "u2", "u3", "u4"].map(mark)
        // Only u3 and u4 are laid out, both below the reading line.
        _ = tracker.report("u3", top: 500, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u4", top: 900, marks: marks, viewport: 1000, atEnd: false), 1)
        XCTAssertEqual(tracker.report("u3", top: 100, marks: marks, viewport: 1000, atEnd: false), 2)
    }

    /// A jump down the rail: the rows read before it leave the lazy stack
    /// and are forgotten, so the lit tick follows to the message jumped to
    /// (Discord: Been: it stayed on the one read before).
    func testRowsThatLeftTheStackDoNotHoldTheLitTick() {
        let tracker = TurnRailTracker()
        let marks = (1...8).map { mark("u\($0)") }
        _ = tracker.report("u2", top: -300, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u3", top: 200, marks: marks, viewport: 1000, atEnd: false), 2)
        _ = tracker.report("u4", top: 900, marks: marks, viewport: 1000, atEnd: false)
        // The jump to u7.
        _ = tracker.report("u6", top: -200, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u7", top: 100, marks: marks, viewport: 1000, atEnd: false)
        for id in ["u2", "u3"] { _ = tracker.report(id, top: .nan, marks: marks, viewport: 1000, atEnd: false) }
        XCTAssertEqual(tracker.report("u4", top: .nan, marks: marks, viewport: 1000, atEnd: false), 6)
    }

    /// A weeks-long agy loop (X: @Orz_C): thousands of messages on the rail,
    /// the last few laid out. The lit tick is found from those rows, and a
    /// message sent since moves it on.
    func testALongRailFindsTheMessageFromTheRowsLaidOut() {
        let tracker = TurnRailTracker()
        var marks = (0..<6000).map { mark("u\($0)") }
        _ = tracker.report("u5997", top: -400, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u5998", top: 150, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u5999", top: 700, marks: marks, viewport: 1000, atEnd: false), 5998)
        marks.append(mark("u6000"))
        _ = tracker.report("u5998", top: -300, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u5999", top: 100, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u6000", top: 300, marks: marks, viewport: 1000, atEnd: false), 6000)
    }

    /// A long active turn whose opening user message is older than the loaded
    /// page (so zero user rows are laid out) lights the last tick, never tick 0.
    func testEmptyLaidOutAtEndOrInTailTurnLightsLastTick() {
        let tracker = TurnRailTracker()
        let marks = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: marks, viewport: 515, atEnd: true), 101)
        XCTAssertEqual(tracker.current(marks: marks, viewport: 515, atEnd: false, firstLoadedId: nil), 101)
    }

    /// Scrolling inside a huge turn mid-history whose user row left the lazy
    /// stack keeps that turn lit, and tracks its new index when earlier turns
    /// prepend asynchronously.
    func testEmptyLaidOutMidHistoryKeepsLastKnownTurnAcrossTurnsLoad() {
        let tracker = TurnRailTracker()
        let initial = [mark("u98"), mark("u99")]
        XCTAssertEqual(tracker.report("u99", top: -120, marks: initial, viewport: 600, atEnd: false), 1)
        // u99 leaves the lazy stack while reading its long reply.
        XCTAssertEqual(tracker.report("u99", top: .nan, marks: initial, viewport: 600, atEnd: false), 1)
        // Server returns all 102 turns: u99 resolves to index 99, not 0 or 1.
        let full = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: full, viewport: 600, atEnd: false, firstLoadedId: "u98"), 99)
    }

    /// Above the first loaded user row with nothing laid out yet lights the
    /// turn right before it, not tick 0.
    func testEmptyLaidOutAboveFirstLoadedUsesFirstLoadedPredecessor() {
        let tracker = TurnRailTracker()
        let marks = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: marks, viewport: 600, atEnd: false, firstLoadedId: "u80"), 79)
    }

    /// Beside an iPhone Duo's vertical bar, the trailing hit gutter extends up
    /// to `trailingGutterReach` in empty gaps and clamps 2pt short of a bar button.
    func testTrailingAllowanceStopsBeforeVisibleBarButtons() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 466, height: 678))
        let btn = UIButton(frame: CGRect(x: 394, y: 240, width: 44, height: 44))
        window.addSubview(btn)
        // Beside the button (x=394): stops 2pt short (392 - 382 = 10pt).
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 260, in: window), 10, accuracy: 0.01)
        // In open margin above the button: reaches full trailingGutterReach (12pt).
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 140, in: window), TurnRailGrip.trailingGutterReach, accuracy: 0.01)
        // Button overlapping anchorMaxX never returns a negative allowance.
        let close = UIButton(frame: CGRect(x: 383, y: 400, width: 44, height: 44))
        window.addSubview(close)
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 420, in: window), 0, accuracy: 0.01)
    }

    /// Over a keyboard the resting page of ticks is as long as the area,
    /// so the lit one at its end is on screen.
    func testTheRestingTicksFitTheAreaOverAKeyboard() {
        XCTAssertEqual(TurnRail.restingTicks(fitting: 700), TurnRail.restTicks)
        for height in stride(from: 80.0, through: 320.0, by: 20.0) {
            let ticks = TurnRail.restingTicks(fitting: height)
            XCTAssertLessThanOrEqual(CGFloat(ticks - 1) * 15, height, "\(ticks) ticks in \(height) pt")
        }
        XCTAssertEqual(TurnRail.restingTicks(fitting: 0), TurnRail.restTicks)
    }
}
