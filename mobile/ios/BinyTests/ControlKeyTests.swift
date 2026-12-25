import XCTest
@testable import Biny

final class ControlKeyTests: XCTestCase {
    func testLettersAreCtrlChordsInLowerCase() {
        XCTAssertEqual(ControlKey.herdrKey(for: "b"), "ctrl+b")
        XCTAssertEqual(ControlKey.herdrKey(for: "B"), "ctrl+b")
        XCTAssertEqual(ControlKey.herdrKey(for: "z"), "ctrl+z")
        XCTAssertEqual(ControlKey.byte(for: "a"), 0x01)
        XCTAssertEqual(ControlKey.byte(for: "B"), 0x02)
        XCTAssertEqual(ControlKey.byte(for: "z"), 0x1a)
    }

    func testPunctuationWithCommonControlMeanings() {
        XCTAssertEqual(ControlKey.herdrKey(for: "["), "esc")
        XCTAssertEqual(ControlKey.herdrKey(for: "{"), "esc")
        XCTAssertEqual(ControlKey.herdrKey(for: "\\"), "ctrl+backslash")
        XCTAssertEqual(ControlKey.herdrKey(for: "]"), "ctrl+]")
        XCTAssertEqual(ControlKey.herdrKey(for: " "), "ctrl+space")
        XCTAssertEqual(ControlKey.herdrKey(for: "@"), "ctrl+space")
        XCTAssertEqual(ControlKey.herdrKey(for: "^"), "ctrl+6")
        XCTAssertEqual(ControlKey.herdrKey(for: "_"), "ctrl+/")
        XCTAssertEqual(ControlKey.herdrKey(for: "/"), "ctrl+/")
        XCTAssertEqual(ControlKey.herdrKey(for: "?"), "backspace")
        XCTAssertEqual(ControlKey.byte(for: "["), 0x1b)
        XCTAssertEqual(ControlKey.byte(for: "\\"), 0x1c)
        XCTAssertEqual(ControlKey.byte(for: "]"), 0x1d)
        XCTAssertEqual(ControlKey.byte(for: "^"), 0x1e)
        XCTAssertEqual(ControlKey.byte(for: "_"), 0x1f)
        XCTAssertEqual(ControlKey.byte(for: "?"), 0x7f)
        XCTAssertEqual(ControlKey.byte(for: " "), 0x00)
    }

    func testOtherKeysLeaveItToHerdrAndTheRestHaveNoChord() {
        XCTAssertEqual(ControlKey.herdrKey(for: "."), "ctrl+.")
        XCTAssertEqual(ControlKey.herdrKey(for: "1"), "ctrl+1")
        XCTAssertNil(ControlKey.byte(for: "."))
        XCTAssertNil(ControlKey.herdrKey(for: "中"))
        XCTAssertNil(ControlKey.herdrKey(for: "é"))
        XCTAssertNil(ControlKey.byte(for: "é"))
        XCTAssertNil(ControlKey.herdrKey(for: "!"))
    }

    func testStripKeysGainCtrlOnce() {
        XCTAssertEqual(ControlKey.adding(to: "left"), "ctrl+left")
        XCTAssertEqual(ControlKey.adding(to: "shift+tab"), "ctrl+shift+tab")
        XCTAssertEqual(ControlKey.adding(to: "ctrl+c"), "ctrl+c")
    }

    func testOnlyASingleInsertedCharacterIsTaken() {
        XCTAssertEqual(ControlKey.typedCharacter(from: "", to: "b"), "b")
        XCTAssertEqual(ControlKey.typedCharacter(from: "git st", to: "git sta"), "a")
        XCTAssertEqual(ControlKey.typedCharacter(from: "ac", to: "abc"), "b")
        XCTAssertEqual(ControlKey.typedCharacter(from: "aa", to: "aaa"), "a")
        XCTAssertNil(ControlKey.typedCharacter(from: "abc", to: "ab"))
        XCTAssertNil(ControlKey.typedCharacter(from: "", to: "pasted"))
        XCTAssertNil(ControlKey.typedCharacter(from: "teh", to: "the "))
        XCTAssertNil(ControlKey.typedCharacter(from: "abc", to: "abc"))
    }

    func testBacktickStripKeyIsLiteralAndItsCtrlChordMatchesTheKeyboard() {
        // herdr names ` on its own (herdr-core keys.rs), so it goes as a key.
        XCTAssertEqual(ControlKey.withCtrl(key: "`"), ControlKey.herdrKey(for: "`"))
        XCTAssertEqual(ControlKey.withCtrl(key: "`"), "ctrl+space")
        XCTAssertEqual(ControlKey.byte(for: "`"), 0x00)
        XCTAssertEqual(ControlKey.withCtrl(key: "left"), "ctrl+left")
        XCTAssertEqual(ControlKey.withCtrl(key: "ctrl+c"), "ctrl+c")
    }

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
