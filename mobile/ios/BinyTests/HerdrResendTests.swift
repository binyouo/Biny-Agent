import XCTest
@testable import Biny

/// Retry and Edit (AgentResend.swift): a rewind refused while the stopped
/// agent settles, and a prompt the reopened one isn't ready for, are asked
/// again; anything else fails at once. Port of desktop-native's herdr
/// resend.go.
@MainActor
final class HerdrResendTests: XCTestCase {
    func testRewindFailureKeepsItsCode() {
        XCTAssertThrowsError(try HerdrRewind.done(status: 200, json: JSONValue.parse(#"{"error": {"code": "agent_busy", "message": "claude is working"}}"#))) {
            XCTAssertTrue(HerdrResend.busy($0))
            XCTAssertEqual(($0 as? HerdrRewind.Failure)?.message, HerdrRewind.message(code: "agent_busy", detail: nil))
        }
        XCTAssertThrowsError(try HerdrRewind.done(status: 200, json: JSONValue.parse(#"{"error": {"code": "no_checkpoint", "message": "x"}}"#))) {
            XCTAssertFalse(HerdrResend.busy($0))
        }
        XCTAssertTrue(HerdrResend.notReady(AgentError(message: "agent is starting", code: "agent_not_ready")))
        XCTAssertFalse(HerdrResend.notReady(AgentError(message: "t13 is blocked (permission)", code: "agent_blocked")))
        XCTAssertFalse(HerdrResend.notReady(HerdrRewind.Failure(message: "x", code: "agent_not_ready")))
    }

    func testRetriesWhileTransient() async throws {
        var calls = 0
        let busy = HerdrRewind.Failure(message: "busy", code: "agent_busy")
        let text = try await HerdrResend.retrying(for: .seconds(5), every: .milliseconds(5), while: HerdrResend.busy) {
            calls += 1
            if calls < 3 { throw busy }
            return "Raise the target"
        }
        XCTAssertEqual(text, "Raise the target")
        XCTAssertEqual(calls, 3)
    }

    func testOtherFailuresAreNotRetried() async {
        var calls = 0
        do {
            _ = try await HerdrResend.retrying(for: .seconds(5), every: .milliseconds(5), while: HerdrResend.busy) { () async throws -> String in
                calls += 1
                throw HerdrRewind.Failure(message: "gone", code: "message_not_found")
            }
            XCTFail("expected a failure")
        } catch {
            XCTAssertEqual((error as? HerdrRewind.Failure)?.code, "message_not_found")
        }
        XCTAssertEqual(calls, 1)
    }

    func testGivesUpAfterTheWait() async {
        var calls = 0
        do {
            _ = try await HerdrResend.retrying(for: .milliseconds(60), every: .milliseconds(10), while: HerdrResend.notReady) { () async throws -> String in
                calls += 1
                throw AgentError(message: "not ready", code: "agent_not_ready")
            }
            XCTFail("expected a failure")
        } catch {
            XCTAssertTrue(HerdrResend.notReady(error))
        }
        XCTAssertGreaterThan(calls, 1)
        XCTAssertLessThan(calls, 20)
    }

    func testBranchableAndBranchParsing() throws {
        XCTAssertTrue(HerdrRewind.branchable(agent: "claude", sessionAgent: "claude"))
        XCTAssertTrue(HerdrRewind.branchable(agent: "codex", sessionAgent: nil))
        XCTAssertTrue(HerdrRewind.branchable(agent: "pi", sessionAgent: nil))
        XCTAssertTrue(HerdrRewind.branchable(agent: "omp", sessionAgent: "pi"))
        XCTAssertFalse(HerdrRewind.branchable(agent: "agy", sessionAgent: nil))
        XCTAssertFalse(HerdrRewind.branchable(agent: "gemini", sessionAgent: nil))

        let done = try HerdrRewind.branchDone(status: 200, json: JSONValue.parse(#"{"ok": true, "pane_id": "w1:p9", "session_id": "s2", "text": "hello"}"#))
        XCTAssertEqual(done, HerdrRewind.BranchDone(paneID: "w1:p9", sessionID: "s2", text: "hello"))
        XCTAssertThrowsError(try HerdrRewind.branchDone(status: 404, json: nil))
        XCTAssertThrowsError(try HerdrRewind.branchDone(status: 200, json: JSONValue.parse(#"{"error": {"code": "unsupported_agent", "message": "agy can't be branched"}}"#)))
    }

    private func item(_ id: String, _ kind: HerdrChatItem.Kind, _ text: String, time: Date? = nil, queued: Bool = false) -> HerdrChatItem {
        var j: [String: JSONValue] = ["id": .string(id), "kind": .string(kind.rawValue), "text": .string(text)]
        if queued { j["queued"] = .bool(true) }
        if let time { j["time"] = .string(Date.ISO8601FormatStyle().format(time)) }
        return HerdrChatItem(.object(j))!
    }

    func testTurnEndAndTurnUsersTrackOpeningUserMessage() {
        let t0 = Date(timeIntervalSince1970: 1_765_000_000)
        let items = [
            item("u1", .user, "first", time: t0),
            item("a1", .assistant, "thinking step", time: t0.addingTimeInterval(2)),
            item("a2", .assistant, "final answer", time: t0.addingTimeInterval(15)),
            item("u2", .user, "second", time: t0.addingTimeInterval(30)),
            item("q1", .user, "queued", time: t0.addingTimeInterval(32), queued: true),
            item("a3", .assistant, "reply two", time: t0.addingTimeInterval(45)),
        ]
        let ends = AgentTurnEnd.ends(items, working: false)
        XCTAssertEqual(ends["a2"]?.id, "a2")
        XCTAssertEqual(ends["a2"]?.userID, "u1")
        XCTAssertEqual(ends["a3"]?.userID, "u2")
        let tu = AgentTurnEnd.turnUsers(items)
        XCTAssertEqual(tu["a1"], "u1")
        XCTAssertEqual(tu["a2"], "u1")
        XCTAssertEqual(tu["a3"], "u2")
    }

    /// Asked by every turn on the page without working the text out.
    func testWhetherThereIsPlainTextToQuote() {
        for t in ["", " \n", "Done.", "## Title", "- one\n- two", "> said", "**Bold** words", "_so_", "1. first", "3 files", "好的", "👍",
                  "---", "***", "> ", "#", "```", "```swift\n```", "```swift\nlet x = 1\n```", "`x`", "``", "![shot](/tmp/a.png)", "- ![shot](/tmp/a.png)",
                  "[a](b)", "> ```\n> ```", "---\nAfter a line", "\r\nAfter a line", "(see `x`)"] {
            XCTAssertEqual(HerdrQuote.hasPlainText(t), !HerdrQuote.plainText(t).isEmpty, "\(t.debugDescription)")
            XCTAssertEqual(HerdrQuote.hasPlainText(t), HerdrQuote.replyQuote(id: "a", text: t, paneID: "p") != nil, "\(t.debugDescription)")
        }
    }

    func testPlainTextAndUserCite() {
        XCTAssertEqual(HerdrQuote.plainText("## Title\n**Bold** and `code` with [link](https://example.com)"), "Title\nBold and code with link")
        let q = HerdrQuote.replyQuote(id: "a1", text: "**Done!** All tests pass.", paneID: "p1")
        XCTAssertEqual(q?.cite.messageId, "a1")
        XCTAssertEqual(q?.text, "Done! All tests pass.")

        let items = [
            item("u1", .user, "Align Herdr chat message cards"),
            item("a1", .assistant, "Working on it."),
            item("u2", .user, "> Align Herdr chat message cards\n\nInclude mobile too."),
        ]
        let cites = HerdrQuote.cites(in: items, paneID: "p1")
        XCTAssertEqual(cites["u2"]?.first?.messageId, "u1")
    }
}
