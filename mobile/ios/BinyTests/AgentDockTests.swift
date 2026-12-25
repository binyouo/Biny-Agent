import XCTest
@testable import Biny

/// The herdr chat's dock: git's diff read into rows, the files a chat made,
/// the shells' owner id, and every call going to the pane's own computer.
@MainActor
final class AgentDockTests: XCTestCase {
    private final class Scripted: Backend, @unchecked Sendable {
        var routes: [String: (Int, JSONValue)] = [:]
        private(set) var calls: [String] = []
        private(set) var bodies: [String: JSONValue] = [:]
        var displayName: String { "test" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let key = "\(method) \(path)"
            calls.append(key)
            if let body, let j = JSONValue.parse(body) { bodies[key] = j }
            guard let route = routes[key] else {
                return HTTPResponse(status: 404, headers: [:], body: Data("Cannot \(key)".utf8))
            }
            return HTTPResponse(status: route.0, headers: ["content-type": "application/json"], body: route.1.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw URLError(.unsupportedURL)
        }
        func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
        func shutdown() async {}
    }

    private func tool(_ id: String, _ name: String, done: Bool = true, error: Bool = false, _ input: [String: JSONValue]) -> JSONValue {
        .object(["id": .string(id), "name": .string(name), "done": .bool(done), "is_error": .bool(error), "input": .object(input)])
    }

    private func item(_ id: String, time: String? = nil, tool: JSONValue? = nil, kind: String = "tool") -> HerdrChatItem {
        var j: [String: JSONValue] = ["id": .string(id), "kind": .string(kind), "text": ""]
        if let tool { j["tool"] = tool }
        if let time { j["time"] = .string(time) }
        return HerdrChatItem(.object(j))!
    }

    // MARK: - Unified diff

    func testUnifiedDiffNumbersHunksAndGaps() {
        let diff = """
        diff --git a/a.swift b/a.swift
        index 1..2 100644
        --- a/a.swift
        +++ b/a.swift
        @@ -3,3 +3,4 @@ func f()
         keep
        -old
        +new
        +more
         tail
        @@ -20,2 +21,1 @@
        -gone
         last
        \\ No newline at end of file

        """
        let rows = UnifiedDiff.rows(diff)
        // gap(2) · keep, -old, +new, +more, tail · gap(15) · -gone, last
        XCTAssertEqual(rows.count, 9)
        guard case .gap(_, let first) = rows[0] else { return XCTFail("expected a gap first") }
        XCTAssertEqual(first, 2)
        guard case .line(let keep) = rows[1], case .line(let old) = rows[2], case .line(let new) = rows[3], case .line(let tail) = rows[5] else {
            return XCTFail("expected lines")
        }
        XCTAssertEqual(keep.op, .equal)
        XCTAssertEqual(keep.oldNumber, 3)
        XCTAssertEqual(keep.newNumber, 3)
        XCTAssertEqual(old.op, .delete)
        XCTAssertEqual(old.text, "old")
        XCTAssertEqual(old.oldNumber, 4)
        XCTAssertNil(old.newNumber)
        XCTAssertEqual(new.op, .insert)
        XCTAssertEqual(new.newNumber, 4)
        XCTAssertEqual(tail.newNumber, 6)
        XCTAssertEqual(tail.oldNumber, 5)
        guard case .gap(_, let between) = rows[6] else { return XCTFail("expected a gap between hunks") }
        XCTAssertEqual(between, 21 - 1 - 6)
        guard case .line(let last) = rows[8] else { return XCTFail() }
        XCTAssertEqual(last.text, "last")
        XCTAssertEqual(last.oldNumber, 21)
        XCTAssertEqual(last.newNumber, 21)
        XCTAssertEqual(UnifiedDiff.counts(diff).added, 2)
        XCTAssertEqual(UnifiedDiff.counts(diff).removed, 2)
    }

    func testUnifiedDiffOfANewFile() {
        let diff = "--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n"
        let rows = UnifiedDiff.rows(diff)
        XCTAssertEqual(rows.count, 2)
        guard case .line(let one) = rows[0], case .line(let two) = rows[1] else { return XCTFail() }
        XCTAssertEqual(one.newNumber, 1)
        XCTAssertEqual(two.newNumber, 2)
        XCTAssertEqual(two.text, "two")
        XCTAssertTrue(UnifiedDiff.rows("").isEmpty)
        XCTAssertTrue(UnifiedDiff.rows("Binary files a/x and b/x differ").isEmpty)
    }

    func testGitStatusPayload() {
        let s = GitStatus([
            "isGitRepo": true, "branch": "main", "upstream": "origin/main", "ahead": 2, "behind": 0,
            "staged": [["path": "src/a.ts", "status": "added"]],
            "unstaged": [["path": "b.md", "status": "modified"], ["path": "new.txt", "status": "untracked"], ["path": ""]],
            "conflicted": [],
        ])
        XCTAssertTrue(s.isRepo)
        XCTAssertEqual(s.branch, "main")
        XCTAssertEqual(s.ahead, 2)
        XCTAssertEqual(s.staged.map(\.id), ["s:src/a.ts"])
        XCTAssertEqual(s.staged[0].letter, "A")
        XCTAssertEqual(s.staged[0].folder, "src")
        XCTAssertEqual(s.unstaged.map(\.letter), ["M", "U"])
        XCTAssertFalse(s.isClean)
        XCTAssertTrue(GitStatus(["isGitRepo": true, "staged": [], "unstaged": [], "conflicted": []]).isClean)
    }

    // MARK: - Paths

    func testPaths() {
        XCTAssertEqual(AgentDockPaths.terminalThread(pane: "w1-3"), "hd:local:w1-3")
        XCTAssertEqual(AgentDockPaths.resolve("src/a.ts", cwd: "/r"), "/r/src/a.ts")
        XCTAssertEqual(AgentDockPaths.resolve("./a.ts", cwd: "/r/"), "/r/a.ts")
        XCTAssertEqual(AgentDockPaths.resolve("/abs/a", cwd: "/r"), "/abs/a")
        XCTAssertEqual(AgentDockPaths.resolve("~/a", cwd: "/r"), "~/a")
        XCTAssertEqual(AgentDockPaths.resolve("~/biny/out/a.png", cwd: "/Users/me/biny"), "/Users/me/biny/out/a.png")
        XCTAssertEqual(AgentDockPaths.resolve("~/x", cwd: "/home/me"), "/home/me/x")
        XCTAssertTrue(AgentDockPaths.isInside(AgentDockPaths.resolve("~/biny/out/a.png", cwd: "/Users/me/biny"), "/Users/me/biny"))
        XCTAssertEqual(AgentDockPaths.resolve("a", cwd: nil), "a")
        XCTAssertEqual(AgentDockPaths.relative("/r/src/a", to: "/r"), "src/a")
        XCTAssertEqual(AgentDockPaths.relative("/r", to: "/r/"), "")
        XCTAssertEqual(AgentDockPaths.relative("/rr/a", to: "/r"), "/rr/a")
        XCTAssertTrue(AgentDockPaths.isInside("/r/a", "/r"))
        XCTAssertFalse(AgentDockPaths.isInside("/rr/a", "/r"))
        XCTAssertFalse(AgentDockPaths.isInside("/r/a", nil))
    }

    // MARK: - Transcript

    func testTranscriptMergeLaysLiveOverFull() {
        let full = [item("1", kind: "user"), item("2", tool: tool("2", "Edit", done: false, [:])), item("3", kind: "assistant")]
        let live = [item("2", tool: tool("2", "Edit", done: true, [:])), item("3", kind: "assistant"), item("4", kind: "user")]
        let merged = AgentDockTranscript.merge(full, live)
        XCTAssertEqual(merged.map(\.id), ["1", "2", "3", "4"])
        XCTAssertEqual(merged[1].tool?.done, true)
        XCTAssertEqual(AgentDockTranscript.merge([], live).map(\.id), ["2", "3", "4"])
        XCTAssertEqual(AgentDockTranscript.merge(full, []).map(\.id), ["1", "2", "3"])
    }

    // MARK: - Outputs

    func testOutputsDedupeNewestFirstWithSendsAndSubagents() {
        let items = [
            item("a", time: "2026-11-29T10:00:00Z", tool: tool("a", "Write", ["file_path": "src/a.ts", "content": "x\ny"])),
            item("b", time: "2026-11-30T09:00:00Z", tool: tool("b", "Bash", ["command": "biny send file /tmp/report.pdf"])),
            item("c", time: "2026-11-30T10:00:00Z", tool: tool("c", "Task", done: false, ["description": "Review the diff", "subagent_type": "reviewer", "prompt": "…"])),
            item("d", time: "2026-12-01T08:00:00Z", tool: tool("d", "Edit", ["file_path": "/r/src/a.ts", "old_string": "x", "new_string": "z"])),
            item("e", time: "2026-12-01T08:00:00Z", tool: tool("e", "Edit", error: true, ["file_path": "/r/failed", "old_string": "a", "new_string": "b"])),
            item("f", time: "2026-11-28T08:00:00Z", tool: tool("f", "Agent", error: true, ["prompt": "x"])),
        ]
        let out = HerdrOutputs(items, cwd: "/r")
        // a.ts written then edited: once, at its last edit, with both counted.
        XCTAssertEqual(out.files.map(\.path), ["/r/src/a.ts", "/tmp/report.pdf"])
        XCTAssertEqual(out.files[0].added, 3)
        XCTAssertEqual(out.files[0].removed, 1)
        XCTAssertTrue(out.files[0].changed)
        XCTAssertFalse(out.files[0].sent)
        XCTAssertTrue(out.files[1].sent)
        XCTAssertFalse(out.files[1].changed)
        XCTAssertEqual(out.files[1].name, "report.pdf")
        // Subagents newest first, titled by their description.
        XCTAssertEqual(out.subagents.map(\.id), ["f", "c"])
        XCTAssertEqual(out.subagents[1].title, "Review the diff")
        XCTAssertEqual(out.subagents[1].kind, "reviewer")
        XCTAssertTrue(out.subagents[1].running)
        XCTAssertTrue(out.subagents[0].failed)
        XCTAssertEqual(out.subagents[0].title, String(localized: "Subagent"))
    }

    func testOutputsByDay() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        func at(_ s: String) -> Date { try! Date.ISO8601FormatStyle().parse(s) }
        let files = [
            HerdrOutputs.File(path: "/a", at: at("2026-12-01T09:00:00Z")),
            HerdrOutputs.File(path: "/b", at: nil),
            HerdrOutputs.File(path: "/c", at: at("2026-11-30T23:00:00Z")),
            HerdrOutputs.File(path: "/d", at: at("2026-12-01T01:00:00Z")),
        ]
        let days = HerdrOutputs.days(files, calendar: cal)
        XCTAssertEqual(days.map { $0.files.map(\.path) }, [["/a", "/d"], ["/c"], ["/b"]])
        XCTAssertNil(days.last?.day)
    }

    func testChangesKeepEveryEditInOrder() {
        // PM-209: Changes are an op log; two edits to one file stay two.
        let model = AgentDockModel(paneID: "p1", cwd: "/r", backend: Scripted())
        let items = [
            item("1", tool: tool("1", "Edit", ["file_path": "/r/a", "old_string": "a", "new_string": "b"])),
            item("2", tool: tool("2", "Edit", ["file_path": "/r/a", "old_string": "b", "new_string": "c"])),
        ]
        let changes = model.changes(items)
        XCTAssertEqual(changes.files.count, 1)
        XCTAssertEqual(changes.files[0].changes.map(\.new), ["b", "c"])
    }

    // MARK: - Routing

    func testEveryCallGoesToThePanesComputerWithItsOwnId() async {
        let here = Scripted()
        let other = Scripted()
        let ws: JSONValue = ["id": "ws9", "name": "proj", "path": "/r"]
        other.routes["POST /api/workspaces/resolve-path"] = (200, ws)
        other.routes["GET /api/workspaces/ws9/git/status"] = (200, [
            "isGitRepo": true, "branch": "main", "ahead": 0, "behind": 0,
            "staged": [["path": "a", "status": "modified"]], "unstaged": [["path": "b c+d", "status": "modified"]], "conflicted": [],
        ])
        other.routes["GET /api/workspaces/ws9/git/log?limit=10"] = (200, ["commits": [["hash": "abcdef1234", "message": "first\n\nbody"]]])
        other.routes["POST /api/workspaces/ws9/git/stage"] = (200, ["success": true])
        other.routes["POST /api/workspaces/ws9/git/commit"] = (200, ["success": true])
        other.routes["GET /api/workspaces/ws9/git/diff?path=b%20c%2Bd&staged=false"] = (200, ["diff": "@@ -1 +1 @@\n-x\n+y\n"])
        other.routes["GET /api/terminal/sessions?threadId=hd:local:w2-1"] = (200, ["sessions": [["id": "t1", "name": "Terminal 1"]]])
        other.routes["POST /api/terminal/create"] = (200, ["sessionId": "t2"])
        other.routes["GET /api/herdr/chat?pane=w2-1&limit=400"] = (200, ["page": ["start": 0, "end": 1, "items": [["id": "1", "kind": "user", "text": "hi"]]]])

        // The pane "w2-1" as the second computer knows it: never its scoped id.
        let model = AgentDockModel(paneID: "w2-1", cwd: "/r/sub", backend: other)
        await model.resolve()
        XCTAssertEqual(model.workspaceId, "ws9")
        XCTAssertEqual(other.bodies["POST /api/workspaces/resolve-path"]?["path"]?.string, "/r/sub")

        await model.refreshGit()
        XCTAssertEqual(model.status?.branch, "main")
        XCTAssertEqual(model.commits.first?.subject, "first")

        let unstaged = model.status!.unstaged[0]
        let diff = try? await model.diff(unstaged)
        XCTAssertEqual(UnifiedDiff.counts(diff ?? "").added, 1)
        XCTAssertEqual(UnifiedDiff.counts(diff ?? "").removed, 1)
        await model.stage(unstaged)
        XCTAssertEqual(other.bodies["POST /api/workspaces/ws9/git/stage"]?["paths"], ["b c+d"])

        model.message = "  ship it "
        XCTAssertTrue(model.canCommit)
        let committed = await model.commit()
        XCTAssertTrue(committed)
        XCTAssertEqual(other.bodies["POST /api/workspaces/ws9/git/commit"]?["message"]?.string, "ship it")
        XCTAssertEqual(model.message, "")

        await model.loadTerminals()
        XCTAssertEqual(model.terminals.map(\.id), ["t1"])
        await model.createTerminal()
        let create = other.bodies["POST /api/terminal/create"]
        XCTAssertEqual(create?["threadId"]?.string, "hd:local:w2-1")
        XCTAssertEqual(create?["workspaceId"]?.string, "ws9")
        XCTAssertEqual(create?["cwd"]?.string, "/r/sub")
        XCTAssertEqual(model.activeTerminalId, "t2")
        XCTAssertEqual(model.activeTerminal?.id, "t2")

        await model.loadHistory()
        XCTAssertEqual(model.items.map(\.id), ["1"])

        // Nothing went to the computer on screen.
        XCTAssertTrue(here.calls.isEmpty)
        XCTAssertFalse(other.calls.contains { $0.contains("scoped") })
        XCTAssertNil(model.failure)
    }

    func testAFailedActionSaysSoAndNoFolderIsMissing() async {
        let mac = Scripted()
        mac.routes["POST /api/workspaces/resolve-path"] = (200, ["id": "ws1", "path": "/r"])
        mac.routes["POST /api/workspaces/ws1/git/push"] = (500, ["error": "rejected"])
        let model = AgentDockModel(paneID: "p", cwd: "/r", backend: mac)
        await model.resolve()
        await model.push()
        XCTAssertEqual(model.failure, "rejected")
        XCTAssertEqual(mac.bodies["POST /api/workspaces/ws1/git/push"]?["setUpstream"], true)

        let none = AgentDockModel(paneID: "p", cwd: nil, backend: mac)
        await none.resolve()
        XCTAssertTrue(none.workspaceMissing)
        XCTAssertTrue(none.resolved)
    }
}
