import XCTest
@testable import Biny

/// An edit's tool sheet showed its raw old/new strings; it is now the
/// desktop's diff, numbered from the line the edit starts at (Discord:
/// tangcuyu).
final class ToolEditDiffTests: XCTestCase {
    private func j(_ s: String) -> JSONValue { JSONValue.parse(s)! }

    func testEditIsOneChangeFromItsStartLine() {
        let c = ToolDetailSheet.editChanges(
            tool: "Edit",
            input: j(#"{"file_path":"/a.go","old_string":"a\nb","new_string":"a\nc"}"#),
            output: j(#"{"file_path":"/a.go","replacements":1,"start_line":42}"#))
        XCTAssertEqual(c?.count, 1)
        XCTAssertEqual(c?.first?.old, "a\nb")
        XCTAssertEqual(c?.first?.new, "a\nc")
        XCTAssertEqual(c?.first?.start, 42)
    }

    func testEditWithAStringResultStartsAtOne() {
        let c = ToolDetailSheet.editChanges(tool: "Edit", input: j(#"{"old_string":"x","new_string":"y"}"#), output: .string("done"))
        XCTAssertEqual(c?.first?.start, 1)
    }

    func testWriteIsAllAdded() {
        let c = ToolDetailSheet.editChanges(tool: "Write", input: j(#"{"file_path":"/b.md","content":"hi\nthere"}"#), output: .null)
        XCTAssertEqual(c?.first?.old, "")
        XCTAssertEqual(c?.first?.new, "hi\nthere")
    }

    func testMultiEditIsOneChangeEach() {
        let c = ToolDetailSheet.editChanges(
            tool: "MultiEdit",
            input: j(#"{"edits":[{"old_string":"1","new_string":"2"},{"old_string":"3","new_string":"4"}]}"#),
            output: .null)
        XCTAssertEqual(c?.count, 2)
        XCTAssertEqual(c?.last?.new, "4")
    }

    func testOtherToolsAndBrokenInputsStayRaw() {
        XCTAssertNil(ToolDetailSheet.editChanges(tool: "Bash", input: j(#"{"command":"ls"}"#), output: .null))
        XCTAssertNil(ToolDetailSheet.editChanges(tool: "Edit", input: j(#"{"old_string":"x"}"#), output: .null))
        XCTAssertNil(ToolDetailSheet.editChanges(tool: "MultiEdit", input: j(#"{"edits":[]}"#), output: .null))
    }
}
