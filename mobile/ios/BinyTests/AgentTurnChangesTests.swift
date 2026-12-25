import XCTest
@testable import Biny

/// A finished turn's "+N −M": read from its Edit/MultiEdit/Write calls and
/// Codex's apply_patch, whatever agent made them.
final class AgentTurnChangesTests: XCTestCase {
    private func tool(_ id: String, _ name: String, done: Bool = true, error: Bool = false, _ input: [String: JSONValue]) -> HerdrToolCall {
        HerdrToolCall(.object(["id": .string(id), "name": .string(name), "done": .bool(done), "is_error": .bool(error), "input": .object(input)]))!
    }

    private func item(_ id: String, _ kind: HerdrChatItem.Kind, _ text: String = "", tool: HerdrToolCall? = nil) -> HerdrChatItem {
        var j: [String: JSONValue] = ["id": .string(id), "kind": .string(kind.rawValue), "text": .string(text)]
        if let tool { j["tool"] = .object(["id": .string(tool.id), "name": .string(tool.name), "done": .bool(tool.done), "is_error": .bool(tool.isError), "input": .object(tool.input)]) }
        return HerdrChatItem(.object(j))!
    }

    func testEditsAndWritesCountPerFile() {
        let c = AgentTurnChanges([
            tool("1", "Edit", ["file_path": .string("/r/a.swift"), "old_string": .string("x\ny"), "new_string": .string("x\nz\nw")]),
            tool("2", "MultiEdit", ["file_path": .string("/r/a.swift"), "edits": .array([.object(["old_string": .string("q"), "new_string": .string("")])])]),
            tool("3", "Write", ["file_path": .string("/r/b.md"), "content": .string("one\ntwo")]),
            tool("4", "Edit", error: true, ["file_path": .string("/r/c"), "old_string": .string("a"), "new_string": .string("b")]),
            tool("5", "Edit", done: false, ["file_path": .string("/r/d"), "old_string": .string("a"), "new_string": .string("b")]),
        ])
        XCTAssertEqual(c.files.map(\.path), ["/r/a.swift", "/r/b.md"])
        XCTAssertEqual(c.files[0].changes.count, 2)
        XCTAssertEqual(c.files[0].added, 2)
        XCTAssertEqual(c.files[0].removed, 2)
        XCTAssertEqual(c.files[1].added, 2)
        XCTAssertEqual(c.added, 4)
        XCTAssertEqual(c.removed, 2)
    }

    func testMultiFileMultiEditCountsEachFile() {
        let c = AgentTurnChanges([
            tool("1", "MultiEdit", [
                "file_path": .string("/r/a.swift"),
                "edits": .array([
                    .object(["file_path": .string("/r/a.swift"), "old_string": .string("a"), "new_string": .string("b\nc")]),
                    .object(["file_path": .string("/r/b.swift"), "old_string": .string("x\ny"), "new_string": .string("z")]),
                ]),
            ]),
        ])
        XCTAssertEqual(c.files.map(\.path), ["/r/a.swift", "/r/b.swift"])
        XCTAssertEqual(c.files[0].added, 2)
        XCTAssertEqual(c.files[0].removed, 1)
        XCTAssertEqual(c.files[1].added, 1)
        XCTAssertEqual(c.files[1].removed, 2)
    }

    func testApplyPatch() {
        let patch = """
        *** Begin Patch
        *** Update File: src/a.ts
        @@ function f()
         keep
        -old
        +new
        +more
        *** Add File: src/b.ts
        +hello
        *** End Patch
        """
        let c = AgentTurnChanges([tool("1", "apply_patch", ["patch": .string(patch)])])
        XCTAssertEqual(c.files.map(\.path), ["src/a.ts", "src/b.ts"])
        XCTAssertEqual(c.files[0].added, 2)
        XCTAssertEqual(c.files[0].removed, 1)
        XCTAssertEqual(c.files[1].added, 1)
    }

    func testTurnEndCarriesItsOwnEdits() {
        let edit = tool("t1", "Edit", ["file_path": .string("/a"), "old_string": .string("a"), "new_string": .string("b")])
        let items = [
            item("u1", .user, "fix it"),
            item("t1", .tool, tool: edit),
            item("a1", .assistant, "done"),
            item("u2", .user, "thanks"),
            item("a2", .assistant, "welcome"),
        ]
        let ends = AgentTurnEnd.ends(items, working: false)
        XCTAssertEqual(ends["a1"]?.edits.map(\.id), ["t1"])
        XCTAssertEqual(ends["a2"]?.edits.count, 0)
        XCTAssertNil(AgentTurnEnd.ends(items, working: true)["a2"])
    }

    /// A changed file's diff is highlighted by its name; a name highlight.js
    /// has no grammar for stays plain, never auto-detected.
    func testDiffLanguageByFileName() {
        XCTAssertEqual(Highlighter.language(forPath: "/r/internal/app/e2e_park_hits_test.go"), "go")
        XCTAssertEqual(Highlighter.language(forPath: "/r/Biny/Chat/ChatView.swift"), "swift")
        XCTAssertEqual(Highlighter.language(forPath: "src/App.TSX"), "typescript")
        XCTAssertEqual(Highlighter.language(forPath: "/r/Dockerfile"), "dockerfile")
        XCTAssertEqual(Highlighter.language(forPath: "/r/notes.txt"), "")
        XCTAssertEqual(Highlighter.language(forPath: "/r/LICENSE"), "")
    }
}
