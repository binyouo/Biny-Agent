import XCTest
@testable import Biny

/// Rewind (AgentRewind.swift): what the Mac's /api/herdr/rewind* answers
/// read as, its errors as sentences, and a rewind that outlasts a request
/// asked again under the same key. Port of desktop-native's herdr
/// rewind_test.go.
@MainActor
final class HerdrRewindTests: XCTestCase {
    func testPointsParse() {
        let info = HerdrRewind.Info(JSONValue.parse(#"""
        {"supported": true, "conversation": true, "code": true, "agent": "claude", "points": [
          {"id": "u1", "text": "Raise the target\nto 17", "time": "2026-11-30T08:00:00.123Z", "code": true, "modes": ["both", "conversation", "code"]},
          {"id": "u2", "text": "Now the tests", "code": false, "modes": ["conversation", "later"]},
          {"id": "", "text": "no id", "modes": []},
          {"id": "u3", "text": "Too early", "modes": []}
        ]}
        """#))
        XCTAssertTrue(info.supported)
        XCTAssertEqual(info.points.map(\.id), ["u1", "u2", "u3"])
        XCTAssertEqual(info.points[0].modes, [.both, .conversation, .code])
        XCTAssertNotNil(info.points[0].time)
        XCTAssertEqual(info.points[0].summary, "Raise the target")
        // A mode this app doesn't know is left out.
        XCTAssertEqual(info.points[1].modes, [.conversation])
        XCTAssertNil(info.points[1].time)
        XCTAssertEqual(info.points[2].modes, [])
        XCTAssertEqual(info.point("u2")?.text, "Now the tests")
        // A quote on top is its cite card; the row reads what was typed.
        let quoting = HerdrRewind.Point(id: "u4", text: "> ld: framework not found\n\nSame error on the Mac?\nAnd on CI?", time: nil, modes: [])
        XCTAssertEqual(quoting.said, "Same error on the Mac?\nAnd on CI?")
        XCTAssertEqual(quoting.summary, "Same error on the Mac?")

        let no = HerdrRewind.Info(JSONValue.parse(#"{"supported": false, "reason": "remote", "points": []}"#))
        XCTAssertFalse(no.supported)
        XCTAssertEqual(no.reason, "remote")
        XCTAssertEqual(HerdrRewind.reason(no.reason), String(localized: "Chats on another computer can't be rewound yet."))
        XCTAssertEqual(HerdrRewind.reason("transcript_not_found"), String(localized: "This chat has nothing to rewind to yet."))
    }

    func testPreviewLine() {
        XCTAssertNil(HerdrRewind.Changes(JSONValue.parse(#"{"changes": null}"#)?["changes"]))
        let c = HerdrRewind.Changes(JSONValue.parse(#"{"files": 7, "insertions": 12, "deletions": 4, "paths": ["a.swift", "b.swift", "c.swift", "d.swift", "e.swift"]}"#))
        XCTAssertEqual(c?.line, String(localized: "\(7) files go back (+\(12) −\(4)): \("a.swift, b.swift, c.swift, d.swift, e.swift +2")"))
        XCTAssertEqual(HerdrRewind.Changes(files: 1, insertions: 0, deletions: 3, paths: ["x.go"]).line, String(localized: "\(1) files go back (+\(0) −\(3)): \("x.go")"))
        XCTAssertEqual(HerdrRewind.Changes(files: 0).line, String(localized: "The code hasn't changed since then."))
    }

    func testErrorSentences() {
        XCTAssertEqual(HerdrRewind.message(code: "agent_busy", detail: "claude is working; stop it first"), String(localized: "The agent is working. Stop it, then rewind."))
        XCTAssertEqual(HerdrRewind.message(code: "no_checkpoint", detail: nil), String(localized: "There's no snapshot of the code from then."))
        XCTAssertEqual(HerdrRewind.message(code: "message_not_found", detail: "x"), String(localized: "That message isn't in the chat any more."))
        XCTAssertEqual(HerdrRewind.message(code: "unsupported_agent", detail: nil), String(localized: "This agent's chats can't be rewound."))
        XCTAssertEqual(HerdrRewind.message(code: "unsupported", detail: "chats on another computer can't be rewound yet"), "Chats on another computer can't be rewound yet.")
        XCTAssertEqual(HerdrRewind.message(code: "unsupported", detail: ""), String(localized: "This chat can't be rewound."))
        XCTAssertEqual(HerdrRewind.message(code: "herdr_unavailable", detail: "socket closed"), String(localized: "Couldn't reach the agent's terminal."))
        XCTAssertEqual(HerdrRewind.message(code: "rewind_failed", detail: "agy's rewind list didn't open"), "Agy's rewind list didn't open")
        XCTAssertEqual(HerdrRewind.message(code: "rewind_failed", detail: nil), String(localized: "Couldn't rewind."))
    }

    func testRewindAnswer() throws {
        let done = try HerdrRewind.done(status: 200, json: JSONValue.parse(#"{"ok": true, "text": "Raise the target", "conversation": true, "code": true, "files": 3, "session_id": "s2"}"#))
        XCTAssertEqual(done, HerdrRewind.Done(text: "Raise the target", files: 3, sessionID: "s2"))

        XCTAssertThrowsError(try HerdrRewind.done(status: 200, json: JSONValue.parse(#"{"error": {"code": "agent_busy", "message": "claude is working"}}"#))) {
            XCTAssertEqual($0.localizedDescription, String(localized: "The agent is working. Stop it, then rewind."))
        }
        // herdr down answers 502 with the error.
        XCTAssertThrowsError(try HerdrRewind.done(status: 502, json: JSONValue.parse(#"{"error": {"code": "herdr_unavailable", "message": "x"}}"#))) {
            XCTAssertEqual($0.localizedDescription, String(localized: "Couldn't reach the agent's terminal."))
        }
        // A Biny from before rewind.
        XCTAssertThrowsError(try HerdrRewind.done(status: 404, json: nil)) {
            XCTAssertEqual($0.localizedDescription, String(localized: "Update Biny on that computer to rewind its chats."))
        }
    }

    func testDoneNotice() {
        XCTAssertEqual(HerdrRewind.notice(.code, files: 4), String(localized: "The code is back as it was. \(4) files changed."))
        XCTAssertEqual(HerdrRewind.notice(.conversation, files: nil), String(localized: "Rewound the conversation. Your message is back in the box."))
        XCTAssertEqual(HerdrRewind.notice(.both, files: 2), String(localized: "Rewound the conversation and the code. Your message is back in the box."))
    }

    /// The desktop's hdcRewindable: agents with builtin slash commands,
    /// omp by its own name though its session reads as pi's.
    func testWhichChatsRewind() {
        XCTAssertTrue(HerdrRewind.rewindable(agent: "claude", sessionAgent: "claude"))
        XCTAssertTrue(HerdrRewind.rewindable(agent: "codex", sessionAgent: nil))
        XCTAssertTrue(HerdrRewind.rewindable(agent: "omp", sessionAgent: "pi"))
        XCTAssertTrue(HerdrRewind.rewindable(agent: "pi", sessionAgent: nil))
        XCTAssertTrue(HerdrRewind.rewindable(agent: "agy", sessionAgent: nil))
        XCTAssertFalse(HerdrRewind.rewindable(agent: "gemini", sessionAgent: nil))
        XCTAssertFalse(HerdrRewind.rewindable(agent: nil, sessionAgent: nil))
    }

    func testRewindCommand() {
        XCTAssertTrue(AgentCommand.isRewind("/rewind"))
        XCTAssertTrue(AgentCommand.isRewind("  /rewind \n"))
        XCTAssertFalse(AgentCommand.isRewind("/rewind now"))
        XCTAssertFalse(AgentCommand.isRewind("/rewinds"))

        let own = [AgentCommand("compact", "c"), AgentCommand("rewind", "the agent's own")]
        let list = AgentCommand.withRewind(own, true)
        XCTAssertEqual(list.map(\.name), ["compact", "rewind"])
        XCTAssertEqual(list.last, AgentCommand.rewind)
        XCTAssertEqual(AgentCommand.withRewind(own, false), own)
        // agy has no list of its own on the phone: /rewind still shows.
        XCTAssertEqual(AgentCommand.withRewind(AgentCommand.builtIn("agy"), true).map(\.name), ["rewind"])
        // pi has its own (Discord: -。-), with /rewind after them.
        let pi = AgentCommand.withRewind(AgentCommand.builtIn("pi"), true).map(\.name)
        XCTAssertEqual(Array(pi.prefix(2)), ["model", "thinking"])
        XCTAssertEqual(pi.last, "rewind")
    }

    /// Answers the rewind's POST: the first one times out (the agent still
    /// restarting), the second with the result.
    private final class SlowMac: Backend, @unchecked Sendable {
        private let lock = NSLock()
        private var posts: [(path: String, key: String?, body: JSONValue?)] = []
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        var seen: [(path: String, key: String?, body: JSONValue?)] { lock.withLock { posts } }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let n = lock.withLock {
                posts.append((path, headers[Idempotency.header], body.flatMap { JSONValue.parse($0) }))
                return posts.count
            }
            if n == 1 { throw URLError(.timedOut) }
            return HTTPResponse(status: 200, headers: [:], body: Data(#"{"ok": true, "text": "Raise the target", "conversation": true, "code": false, "session_id": "s2"}"#.utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    func testARewindThatOutlastsARequestIsAskedAgainUnderOneKey() async throws {
        let mac = SlowMac()
        let done = try await HerdrRewind.rewind(mac, pane: "w1:p1", message: "u1", mode: .conversation)
        XCTAssertEqual(done.text, "Raise the target")
        XCTAssertEqual(done.sessionID, "s2")
        let posts = mac.seen
        XCTAssertEqual(posts.count, 2)
        XCTAssertEqual(posts.map(\.path), ["/api/herdr/rewind", "/api/herdr/rewind"])
        XCTAssertNotNil(posts[0].key)
        XCTAssertEqual(posts[0].key, posts[1].key)
        XCTAssertEqual(posts[0].body?["pane_id"]?.string, "w1:p1")
        XCTAssertEqual(posts[0].body?["message_id"]?.string, "u1")
        XCTAssertEqual(posts[0].body?["mode"]?.string, "conversation")
    }
}
