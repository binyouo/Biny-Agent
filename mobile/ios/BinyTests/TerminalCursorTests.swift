import SwiftUI
import XCTest
@testable import Biny

/// The terminal's cursor on an agent's screen: marked where herdr says it
/// is, kept with its cell through reflow, drawn as a block.
@MainActor
final class TerminalCursorTests: XCTestCase {
    private let mark = TerminalCursor.mark
    private let blank = String(TerminalCursor.blank)

    func testFromReadsRowColAndHidesWhenInvisible() {
        XCTAssertEqual(TerminalCursor.from(["row": 3, "col": 7, "visible": true]), TerminalCursor(row: 3, col: 7))
        XCTAssertEqual(TerminalCursor.from(["row": 0, "col": 0]), TerminalCursor(row: 0, col: 0))
        XCTAssertNil(TerminalCursor.from(["row": 3, "col": 7, "visible": false]))
        XCTAssertNil(TerminalCursor.from(nil))
        XCTAssertNil(TerminalCursor.from(.null))
    }

    func testMarksTheCellUnderTheCursor() {
        XCTAssertEqual(TerminalCursor(row: 0, col: 2).marking("abcd"), "ab" + mark + "cd")
        // A space under the cursor becomes the blank no reflow trims.
        XCTAssertEqual(TerminalCursor(row: 0, col: 1).marking("a b"), "a" + mark + blank + "b")
        // Escapes take no cells.
        XCTAssertEqual(TerminalCursor(row: 0, col: 1).marking("\u{1B}[31mab\u{1B}[0m"), "\u{1B}[31ma" + mark + "b\u{1B}[0m")
        // The second half of a wide character is still that character.
        XCTAssertEqual(TerminalCursor(row: 0, col: 1).marking("中x"), mark + "中x")
    }

    func testPastTheEndAddsRowsAndCells() {
        XCTAssertEqual(TerminalCursor(row: 0, col: 4).marking("❯ ls"), "❯ ls" + mark + blank)
        XCTAssertEqual(TerminalCursor(row: 0, col: 6).marking("❯ ls"), "❯ ls  " + mark + blank)
        XCTAssertEqual(TerminalCursor(row: 2, col: 0).marking("a"), "a\n\n" + mark + blank)
        XCTAssertEqual(TerminalCursor(row: 0, col: 2).marking("\u{1B}[32m❯\u{1B}[0m"), "\u{1B}[32m❯\u{1B}[0m\u{1B}[0m " + mark + blank)
    }

    func testReflowKeepsTheCursorAtTheEndOfALine() {
        let raw = TerminalCursor(row: 1, col: 2).marking("hello\n❯ ")
        let out = TerminalReflow.reflow(raw, paneColumns: 80, to: 40)
        XCTAssertTrue(out.hasSuffix("❯ " + mark + blank), out.debugDescription)
    }

    func testDrawsTheCellAsABlock() {
        let scheme = TerminalScheme.binyDark
        let parsed = ANSIText.parse("ab" + mark + "cd", scheme: scheme)
        XCTAssertEqual(String(parsed.characters), "abcd")
        let runs = parsed.runs.map { (String(parsed[$0.range].characters), $0.backgroundColor) }
        let cursor = runs.first { $0.0 == "c" }
        XCTAssertNotNil(cursor?.1 ?? nil, "\(runs)")
        XCTAssertNil(runs.first { $0.0 == "ab" }?.1 ?? nil)
        XCTAssertNil(runs.first { $0.0 == "d" }?.1 ?? nil)
    }

    func testAMarkAtTheEndOfALineStaysOnIt() {
        // A mark with no cell after it never moves to the next line.
        let parsed = ANSIText.parse("ab" + mark + "\ncd", scheme: TerminalScheme.binyDark)
        XCTAssertTrue(parsed.runs.allSatisfy { $0.backgroundColor == nil })
    }

    func testStripLeavesNoMark() {
        XCTAssertEqual(ANSIText.strip("❯ ls" + mark + blank), "❯ ls" + blank)
    }
}
