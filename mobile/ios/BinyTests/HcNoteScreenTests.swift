import XCTest
@testable import Biny

/// A HERDR Core note typed into a lead Claude carries a child's last lines:
/// its numbered choice and "Esc to cancel" are the child's, not a dialog on
/// this screen (X: @Orz_C). desktop-native's prompt_hc_test.go.
final class HcNoteScreenTests: XCTestCase {
    private let screen = """
    ⏺ Started t7 on the build.

    ❯ <hc>t7 build exited (exit 0). Last lines:
      Do you want to proceed?
      ❯ 1. Yes
        2. No
      Esc to cancel
      Read: hc read t7</hc>
    ────────────────────────────────────────
    ❯ 
    ────────────────────────────────────────

    """

    func testHcNoteIsNoDialog() {
        XCTAssertFalse(PendingPrompt.screenAsks(screen))
        XCTAssertNil(PendingPrompt.parse(screen))
        let unmarked = screen.replacingOccurrences(of: "<hc>", with: "").replacingOccurrences(of: "</hc>", with: "")
        // Over the input box it is the transcript's, marks or not: a dialog
        // takes the input box's place (X: @Orz_C, agy's answer ending in a list).
        XCTAssertFalse(PendingPrompt.screenAsks(unmarked), "a list above the input box is no dialog")
        // In the input box's place, without the marks, it is a dialog: the
        // test reads what it means to.
        let rule = String(repeating: "─", count: 40)
        let box = "\(rule)\n❯ \n\(rule)\n"
        XCTAssertTrue(unmarked.hasSuffix(box))
        let bare = String(unmarked.dropLast(box.count))
        XCTAssertTrue(PendingPrompt.screenAsks(bare), "without the marks it is a dialog")
    }

    func testHcNoteCutOff() {
        let cut = "❯ <hc from=\"t6k\">pick one:\n  1. Yes\n  2. No\n  Enter to confirm\n────────────────\n❯ \n────────────────\n"
        XCTAssertFalse(PendingPrompt.screenAsks(cut))
    }

    func testDialogUnderAnHcMessageIsRead() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/ask-screens/cjk-56x47-core.ansi")
        let plain = ANSIText.strip(try String(contentsOf: file, encoding: .utf8))
        XCTAssertTrue(PendingPrompt.screenDialog(plain))
        let p = try XCTUnwrap(PendingPrompt.parse(plain))
        XCTAssertGreaterThanOrEqual(p.options.count, 4)
        XCTAssertTrue(p.options[0].label.hasPrefix("Android"))
    }
}
