import XCTest
@testable import Biny

/// A herdr chat's goal and loop (GET /api/herdr/ongoing): what the chip,
/// the sheet and the row read from the computer's answer, and the commands
/// the sheet and the editor send to the agent.
@MainActor
final class HerdrGoalTests: XCTestCase {
    private static let now = 1_800_000_000_000.0

    private static func claude(status: String = "active") -> JSONValue {
        ["goal": ["objective": "All tests pass", "status": .string(status), "since": .number(now - 32 * 60_000), "at": .number(now - 60_000),
                  "checks": 3, "last": ["at": .number(now - 60_000), "met": false, "reason": "One suite still fails."],
                  "earlier": [["at": .number(now - 600_000), "met": false, "reason": "Two fail."]]],
         "loop": ["prompt": "/babysit-prs", "every": 1800, "cron": .null, "next": .number(now + 540_000), "runs": 4,
                  "since": .number(now - 3_600_000), "last": .null]]
    }

    private static func codex(_ status: String) -> JSONValue {
        ["goal": ["objective": "Ship it", "status": .string(status), "since": .number(now), "at": .number(now), "checks": 0,
                  "last": .null, "earlier": [], "tokenBudget": 500_000, "tokensUsed": 182_000, "timeUsedSeconds": 1080],
         "loop": .null]
    }

    func testReadsAClaudeGoalAndLoop() throws {
        let o = try XCTUnwrap(HerdrOngoing(Self.claude()))
        let goal = try XCTUnwrap(o.goal)
        XCTAssertEqual(goal.objective, "All tests pass")
        XCTAssertEqual(goal.status, .active)
        XCTAssertEqual(goal.checks, 3)
        XCTAssertEqual(goal.last?.reason, "One suite still fails.")
        XCTAssertEqual(goal.last?.met, false)
        XCTAssertEqual(goal.earlier.count, 1)
        XCTAssertFalse(goal.isCodex)
        XCTAssertEqual(goal.since.timeIntervalSince1970, (Self.now - 32 * 60_000) / 1000, accuracy: 0.001)
        let loop = try XCTUnwrap(o.loop)
        XCTAssertEqual(loop.prompt, "/babysit-prs")
        XCTAssertEqual(loop.every, 1800)
        XCTAssertNil(loop.cron)
        XCTAssertEqual(loop.runs, 4)
        XCTAssertNil(loop.last)
        XCTAssertEqual(o.rowGoal?.objective, "All tests pass")
    }

    /// The computer's clock running ahead: its times land on the phone's.
    func testMovesTimesOntoThePhonesClock() throws {
        let o = try XCTUnwrap(HerdrOngoing(Self.claude(), skew: 120))
        XCTAssertEqual(o.loop?.next?.timeIntervalSince1970 ?? 0, (Self.now + 540_000) / 1000 - 120, accuracy: 0.001)
    }

    func testNothingToShowIsNil() {
        XCTAssertNil(HerdrOngoing(["goal": .null, "loop": .null]))
        XCTAssertNil(HerdrOngoing([:]))
    }

    func testCodexStatuses() throws {
        for (status, held) in [("paused", true), ("blocked", true), ("usage_limited", true), ("budget_limited", true), ("active", false), ("complete", false)] {
            let goal = try XCTUnwrap(HerdrOngoing(Self.codex(status))?.goal, status)
            XCTAssertEqual(goal.isHeld, held, status)
            XCTAssertTrue(goal.isCodex, status)
            XCTAssertEqual(goal.tokensUsed, 182_000)
            XCTAssertEqual(goal.timeUsed, 1080)
        }
        XCTAssertEqual(HerdrOngoing(Self.codex("budget_limited"))?.goal?.status, .budgetLimited)
        XCTAssertEqual(HerdrOngoing(Self.codex("usage_limited"))?.goal?.status, .usageLimited)
    }

    /// A goal met or failed stays in the chip and the sheet, but leaves the row alone.
    func testRowShowsOnlyAGoalAtWorkOrHeld() {
        XCTAssertNil(HerdrOngoing(Self.claude(status: "met"))?.rowGoal)
        XCTAssertNil(HerdrOngoing(Self.claude(status: "failed"))?.rowGoal)
        XCTAssertNil(HerdrOngoing(Self.codex("complete"))?.rowGoal)
        XCTAssertNotNil(HerdrOngoing(Self.codex("paused"))?.rowGoal)
        XCTAssertNotNil(HerdrOngoing(Self.claude())?.rowGoal)
        XCTAssertTrue(HerdrOngoing(Self.claude(status: "met"))?.goal?.isOver == true)
    }

    func testCommands() {
        XCTAssertEqual(GoalCommand.goal("  tests pass \n"), "/goal tests pass")
        XCTAssertEqual(GoalCommand.loop("/babysit-prs", pace: .m30), "/loop 30m /babysit-prs")
        XCTAssertEqual(GoalCommand.loop("check CI", pace: .h1), "/loop 1h check CI")
        XCTAssertEqual(GoalCommand.loop("check CI", pace: .m10), "/loop 10m check CI")
        XCTAssertEqual(GoalCommand.loop(" check CI ", pace: .selfPaced), "/loop check CI")
        XCTAssertEqual(GoalCommand.clearGoal, "/goal clear")
        XCTAssertEqual(GoalCommand.pauseGoal, "/goal pause")
        XCTAssertEqual(GoalCommand.resumeGoal, "/goal resume")
        XCTAssertEqual(GoalDraft(kind: .loop, text: "/babysit-prs", pace: .m30).command, "/loop 30m /babysit-prs")
        XCTAssertEqual(GoalDraft(kind: .goal, text: "done").command, "/goal done")
        // Codex has goals, not loops, and only Codex pauses one.
        XCTAssertTrue(GoalCommand.supports("claude"))
        XCTAssertTrue(GoalCommand.supports("codex"))
        XCTAssertFalse(GoalCommand.supports("pi"))
        XCTAssertFalse(GoalCommand.supports(nil))
        XCTAssertTrue(GoalCommand.loops("claude"))
        XCTAssertFalse(GoalCommand.loops("codex"))
        XCTAssertTrue(GoalCommand.pauses("codex"))
        XCTAssertFalse(GoalCommand.pauses("claude"))
    }

    func testLoopPaceText() throws {
        XCTAssertEqual(GoalText.pace(try XCTUnwrap(HerdrOngoing(Self.claude())?.loop)), String(localized: "Every \(GoalText.interval(1800))"))
        let cron = try XCTUnwrap(HerdrLoop(["prompt": "x", "every": .null, "cron": "*/15 * * * *"], skew: 0))
        XCTAssertEqual(GoalText.pace(cron), "*/15 * * * *")
    }

    // MARK: Loading

    private static func snapshot() -> JSONValue {
        .object([
            "workspaces": .array([["workspace_id": "w1", "label": "biny"]]),
            "tabs": .array([["tab_id": "t1", "workspace_id": "w1", "label": "a", "agent_status": "working"],
                            ["tab_id": "t2", "workspace_id": "w1", "label": "b", "agent_status": "idle"]]),
            "panes": .array([["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "agent_status": "working"],
                             ["pane_id": "p2", "workspace_id": "w1", "tab_id": "t2", "agent": "codex", "agent_status": "idle"]]),
        ])
    }

    func testLoadsEveryChatThenOne() async {
        let backend = OngoingBackend()
        backend.answer = (200, ["ongoing": ["p1": Self.claude(), "p2": Self.codex("paused"), "p9": ["goal": .null, "loop": .null]], "now": .number(Date.now.timeIntervalSince1970 * 1000)])
        let m = AgentsModel(backend: backend)
        m.devShow(Self.snapshot())
        await m.loadOngoing()
        XCTAssertEqual(Set(m.ongoing.keys), ["p1", "p2"])
        XCTAssertEqual(backend.paths.last, "/api/herdr/ongoing")
        let t1 = m.snapshot.tabs.first { $0.id == "t1" }!
        XCTAssertEqual(m.rowOngoing(for: t1)?.loop?.prompt, "/babysit-prs")

        // One pane asked after its goal was cleared: it goes, the others stay.
        backend.answer = (200, ["ongoing": [:], "now": .number(Date.now.timeIntervalSince1970 * 1000)])
        await m.loadOngoing(pane: "p2")
        XCTAssertEqual(backend.paths.last, "/api/herdr/ongoing?pane=p2")
        XCTAssertEqual(Set(m.ongoing.keys), ["p1"])
        XCTAssertTrue(m.ongoingSupported)
    }

    /// An older Biny: nothing shows, and it isn't asked again.
    func testAnOlderBinyIsNotAskedAgain() async {
        let backend = OngoingBackend()
        backend.answer = (404, ["error": "Not found"])
        let m = AgentsModel(backend: backend)
        await m.loadOngoing()
        XCTAssertFalse(m.ongoingSupported)
        XCTAssertTrue(m.ongoing.isEmpty)
        await m.loadOngoing(pane: "p1")
        XCTAssertEqual(backend.paths.count, 1)
    }
}

/// Answers GET /api/herdr/ongoing with what the test sets; nothing else.
private final class OngoingBackend: Backend, @unchecked Sendable {
    var answer: (Int, JSONValue) = (200, ["ongoing": [:]])
    var paths: [String] = []
    var displayName: String { "Test" }
    var isEncrypted: Bool { false }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        guard path.hasPrefix("/api/herdr/ongoing") else { throw URLError(.timedOut) }
        paths.append(path)
        return HTTPResponse(status: answer.0, headers: ["content-type": "application/json"], body: answer.1.encoded())
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.timedOut)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.timedOut) }
    func shutdown() async {}
}
