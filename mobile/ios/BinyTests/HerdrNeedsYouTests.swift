import XCTest
@testable import Biny

/// What Needs You holds beyond herdr's status: what a blocked agent waits
/// for, an agent that quit mid-turn, and what the user swiped away.
@MainActor
final class HerdrNeedsYouTests: XCTestCase {
    private final class NoBackend: Backend, @unchecked Sendable {
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            HTTPResponse(status: 200, headers: [:], body: Data("{}".utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private static func snapshot(_ panes: [JSONValue]) -> JSONValue {
        .object([
            "type": "snapshot",
            "seq": 1,
            "snapshot": .object([
                "workspaces": .array([.object(["workspace_id": "w1", "label": "biny"])]),
                "tabs": .array(["t1", "t2", "t3"].map { .object(["tab_id": .string($0), "workspace_id": "w1"]) }),
                "panes": .array(panes),
            ]),
        ])
    }

    private static let asking: JSONValue = .object(["pane_id": "a", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "agent_status": "blocked", "blocked_kind": "ask"])
    private static let finished: JSONValue = .object(["pane_id": "b", "workspace_id": "w1", "tab_id": "t2", "agent": "codex", "agent_status": "done"])
    private static let quit: JSONValue = .object(["pane_id": "c", "workspace_id": "w1", "tab_id": "t3", "agent_status": "unknown", "agent_exited": .object(["agent": "claude", "at": 1_700_000_000_000])])

    func testReadsWhatAnAgentWaitsForAndOneThatQuit() {
        let snap = HerdrSnapshot(Self.snapshot([Self.asking, Self.finished, Self.quit])["snapshot"]!)
        XCTAssertEqual(snap.pane("a")?.blockedKind, "ask")
        XCTAssertEqual(snap.pane("c")?.exited, true)
        XCTAssertEqual(snap.pane("c")?.exitedAgent, "claude")
        // Questions, then agents that quit, then finished ones.
        XCTAssertEqual(snap.needsYou.map(\.id), ["a", "c", "b"])
    }

    func testHandledLeavesNeedsYouUntilThePaneWaitsAgain() {
        let model = AgentsModel(backend: NoBackend())
        _ = model.apply(Self.snapshot([Self.asking, Self.finished, Self.quit]))
        // A finished agent is news, not a request: it waits in Settled.
        XCTAssertEqual(model.needsYou.map(\.id), ["a", "c"])

        let key = model.markHandled(model.snapshot.pane("a")!)
        model.markHandled(model.snapshot.pane("c")!)
        XCTAssertEqual(model.needsYou.map(\.id), [])
        model.unmarkHandled(key!)
        XCTAssertEqual(model.needsYou.map(\.id), ["a"])

        // Back at work, then asking again: it is news again.
        model.markHandled(model.snapshot.pane("a")!)
        let working: JSONValue = .object(["pane_id": "a", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "agent_status": "working"])
        _ = model.apply(Self.snapshot([working, Self.finished, Self.quit]))
        _ = model.apply(Self.snapshot([Self.asking, Self.finished, Self.quit]))
        XCTAssertEqual(model.needsYou.map(\.id), ["a"])
    }

    func testOpeningAPaneWhoseAgentQuitIsSeeingIt() {
        let model = AgentsModel(backend: NoBackend())
        _ = model.apply(Self.snapshot([Self.quit]))
        model.markRead("c")
        XCTAssertEqual(model.needsYou.map(\.id), [])
    }

    func testLaterOffersAnHourTonightAndTomorrowMorning() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let morning = cal.date(from: DateComponents(year: 2026, month: 11, day: 15, hour: 10))!
        let choices = LaterChoice.all(from: morning, calendar: cal)
        XCTAssertEqual(choices.count, 3)
        XCTAssertEqual(choices[0].date, morning.addingTimeInterval(3600))
        XCTAssertEqual(cal.component(.hour, from: choices[1].date), 20)
        XCTAssertEqual(cal.component(.day, from: choices[2].date), 16)
        XCTAssertEqual(cal.component(.hour, from: choices[2].date), 9)
        // Late in the evening, this evening is gone.
        let late = cal.date(from: DateComponents(year: 2026, month: 11, day: 15, hour: 19))!
        XCTAssertEqual(LaterChoice.all(from: late, calendar: cal).count, 2)
    }

    func testSnoozedPaneParsedAndExcludedFromNeedsYou() {
        let futureMs = (Date().timeIntervalSince1970 + 2 * 3600 + 15 * 60) * 1000
        let snoozed: JSONValue = .object([
            "pane_id": "s1",
            "workspace_id": "w1",
            "tab_id": "t2",
            "agent": "codex",
            "agent_status": "blocked",
            "blocked_kind": "usage_limit",
            "usage_limit": .object([
                "message": "You've hit your usage limit",
                "reset_text": "3:06 PM",
                "reset_at": .number(futureMs - 30_000),
            ]),
            "scheduled_resume": .object([
                "send_at": .number(futureMs),
                "text": "Continue",
                "auto": .bool(true),
                "reason": "usage_limit",
            ]),
        ])
        let snap = HerdrSnapshot(Self.snapshot([Self.asking, snoozed])["snapshot"]!)
        let p = snap.pane("s1")
        XCTAssertNotNil(p)
        XCTAssertEqual(p?.blockedKind, "usage_limit")
        XCTAssertEqual(p?.usageLimit?.resetText, "3:06 PM")
        XCTAssertEqual(p?.scheduledResume?.auto, true)
        XCTAssertEqual(p?.scheduledResume?.reason, "usage_limit")
        XCTAssertEqual(p?.isSnoozed(), true)
        XCTAssertEqual(snap.needsYou.map(\.id), ["a"])

        let now = Date(timeIntervalSince1970: 1_797_339_600)
        XCTAssertEqual(HerdrSnoozeFormat.countdown(until: now.addingTimeInterval(2 * 3600 + 15 * 60), now: now), "2h 15m")
        XCTAssertEqual(HerdrSnoozeFormat.countdown(until: now.addingTimeInterval(45 * 60), now: now), "45m")
        XCTAssertEqual(HerdrSnoozeFormat.countdown(until: now.addingTimeInterval(30), now: now), "30s")
        XCTAssertEqual(HerdrSnoozeFormat.countdown(until: now.addingTimeInterval(27 * 3600), now: now), "1d 3h")
    }

    func testUnifiedRunningModelSwitchAndPiProxyEfforts() {
        let launch = AgentLaunch(
            models: [
                AgentLaunchModel(
                    id: "magpie/workbuddy-ai/deepseek-v4.1-flash",
                    label: "workbuddy-ai/deepseek-v4.1-flash",
                    group: "magpie",
                    efforts: ["off", "low", "high", "max"]
                ),
            ],
            efforts: AgentPickerState.piEfforts
        )
        XCTAssertEqual(
            AgentPickerState.matchInCatalog("workbuddy-ai/deepseek-v4.1-flash", in: launch),
            "magpie/workbuddy-ai/deepseek-v4.1-flash"
        )
        let settings = HerdrAgentSettings(model: "workbuddy-ai/deepseek-v4.1-flash", effort: "high")
        let state = AgentPickerState.unifiedRunning(settings, agent: "pi", launch: launch)
        XCTAssertEqual(state.model, "magpie/workbuddy-ai/deepseek-v4.1-flash")
        XCTAssertEqual(state.efforts, ["off", "low", "high", "max"])

        XCTAssertEqual(AgentPickerState.modelCommand(agent: "pi", id: "magpie/workbuddy-ai/deepseek-v4.1-flash", custom: false), "/model magpie/workbuddy-ai/deepseek-v4.1-flash")
        XCTAssertEqual(AgentPickerState.effortCommand(agent: "pi", level: "high", currentModel: nil), "/thinking high")
        XCTAssertEqual(AgentPickerState.modelCommand(agent: "omp", id: "magpie/workbuddy-ai/deepseek-v4.1-flash", custom: false), "/switch magpie/workbuddy-ai/deepseek-v4.1-flash")
        XCTAssertEqual(AgentPickerState.effortCommand(agent: "omp", level: "xhigh", currentModel: nil), "/effort xhigh")
        XCTAssertEqual(AgentPickerState.effortCommand(agent: "codex", level: "high", currentModel: "gpt-6.2-sol"), "/model gpt-6.2-sol --reasoning=high")
        XCTAssertTrue(AgentPickerState.supportsMidChatSwitch("pi"))
        XCTAssertTrue(AgentPickerState.supportsMidChatSwitch("omp"))
        XCTAssertTrue(AgentPickerState.supportsMidChatSwitch("codex"))
        XCTAssertTrue(AgentPickerState.supportsMidChatSwitch("grok"))
    }
}
