import XCTest
@testable import Biny

final class ControlKeyTests: XCTestCase {
    @MainActor
    func testTerminalBacktickKeyGoesAfterTheLineAndAsNULWithCtrl() {
        let state = TerminalSessionState()
        var sent: [String] = []
        state.send = { sent.append($0); return true }
        state.line = "echo "
        state.press(.backtick)
        XCTAssertEqual(sent, ["echo `"])
        XCTAssertEqual(state.line, "")
        state.ctrlArmed = true
        state.press(.backtick)
        XCTAssertEqual(sent.last, "\u{00}")
        XCTAssertFalse(state.ctrlArmed)
        XCTAssertEqual(TerminalKey.backtick.sequence(applicationCursor: true), "`")
    }
}
