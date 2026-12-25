import Observation
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// What an agent's page came to a moment after it opened, there from its
/// first frame (PM-428): the games hint over the working bar, and the models
/// the agent can run.
@MainActor
final class AgentPageOpenPassTests: XCTestCase {
    private func wait(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    func testAHintAlreadyDueIsThereFromTheStart() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func due(_ ago: TimeInterval) -> Bool { GamesHintDue.already(now.addingTimeInterval(-ago), now: now) }
        XCTAssertFalse(GamesHintDue.already(nil, now: now), "no start: the bar counts from when it shows up")
        XCTAssertFalse(due(GamesHintDue.after - 1))
        XCTAssertTrue(due(GamesHintDue.after))
        XCTAssertTrue(due(3600))
        // The clocks disagree, or it wasn't a message that started it.
        XCTAssertFalse(due(-30))
        XCTAssertFalse(due(7 * 3600))
    }

    @MainActor @Observable
    final class Stage {
        @ObservationIgnored let hint = GamesHintDue()
        @ObservationIgnored var chats = 0
        @ObservationIgnored var hints: [Bool] = []
    }

    private struct Chat: View {
        let stage: Stage
        var body: some View {
            stage.chats += 1
            return VStack {
                Watching {
                    let _ = stage.hints.append(stage.hint.due)
                    Text(verbatim: stage.hint.due ? "hint" : "none")
                }
            }
        }
    }

    func testTheHintLeavesTheChatAlone() throws {
        let stage = Stage()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Chat(stage: stage))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        wait(0.2)
        let chats = stage.chats
        XCTAssertGreaterThan(chats, 0)
        XCTAssertEqual(stage.hints.last, false)
        stage.hint.due = true
        wait(0.2)
        XCTAssertEqual(stage.hints.last, true, "the hint never came")
        XCTAssertEqual(stage.chats, chats, "the chat was made again for the hint")
    }

    private func find(_ id: String, in view: UIView) -> UIView? {
        if view.accessibilityIdentifier == id, view.window != nil { return view }
        for v in view.subviews { if let found = find(id, in: v) { return found } }
        return nil
    }

    /// The models come with the first answer, and are there at once on the
    /// next opening.
    func testTheModelsAreThereFromTheSecondOpening() throws {
        try XCTSkipIf(OrientationLock.isDuo || UIDevice.current.userInterfaceIdiom == .pad, "a phone's stack")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let used = UserDefaults.standard.string(forKey: PhoneUse.key)
        defer { UserDefaults.standard.set(used, forKey: PhoneUse.key) }
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        let app = AppModel()
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 24)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        app.useBackendForTesting(backend)
        let agents = AgentsModel(backend: backend)
        app.devUseAgents(agents, snapshot: snap)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded(); wait(1)
        app.devPhoneTabs?.side = .herdr
        wait(0.8)
        let cwd = "/Users/me/x-hands" // p4's: claude, idle
        XCTAssertNil(agents.heldLaunch(.claude, cwd: cwd))
        app.devPhoneTabs?.herdrPath = [AgentRoute.pane("p4")]
        wait(1.5)
        XCTAssertNotNil(agents.heldLaunch(.claude, cwd: cwd))
        XCTAssertNil(agents.heldLaunch(.claude, cwd: "/Users/me/elsewhere"), "another folder's settings may differ")
        XCTAssertNotNil(find("agentPicker", in: window), "the answer never reached the composer")
        app.devPhoneTabs?.herdrPath = []
        wait(1.2)
        XCTAssertNil(find("agentPicker", in: window))
        app.devPhoneTabs?.herdrPath = [AgentRoute.pane("p4")]
        window.layoutIfNeeded()
        XCTAssertNotNil(find("agentPicker", in: window), "not in the page's first layout")
    }

    /// An agent at work writes a step every second or so, and its status
    /// line changes as often. The chat takes each one; the composer has
    /// nothing in it that changed (PM-433).
    func testAStepComingInLeavesTheComposerAlone() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let app = AppModel()
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 24)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        backend.keepsChats = true
        app.useBackendForTesting(backend)
        let agents = AgentsModel(backend: backend)
        app.devUseAgents(agents, snapshot: snap)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack { AgentPaneView(paneID: "p3") }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        let model = agents.chatModel(for: "p3")
        for _ in 0..<150 where model.items.isEmpty { wait(0.1) }
        // What the page asks for as it opens is in (the replies offered, the
        // hint): nothing made again for two seconds. A busy Mac takes longer.
        var last = -1, still = 0
        for _ in 0..<80 where still < 8 {
            wait(0.25)
            still = DevPerf.composerBodies == last ? still + 1 : 0
            last = DevPerf.composerBodies
        }
        let had = model.items.count, chats = DevPerf.chatBodies, composers = DevPerf.composerBodies
        XCTAssertGreaterThan(had, 0)
        XCTAssertGreaterThan(composers, 0)
        for i in 0..<5 {
            backend.say(["id": .string("new\(i)"), "kind": "tool",
                         "tool": ["id": .string("nt\(i)"), "name": "Bash", "done": true, "input": ["command": .string("ls \(i)")], "result": "ok"]],
                        in: "p3", end: Double(5000 + i * 10))
            wait(0.4)
        }
        XCTAssertEqual(model.items.count, had + 5, "the steps never came")
        XCTAssertGreaterThanOrEqual(DevPerf.chatBodies - chats, 5)
        XCTAssertEqual(DevPerf.composerBodies - composers, 0, "the composer was made again for a step")

        // What it does draw still reaches it.
        guard case var .object(root) = snap, case var .array(panes) = root["panes"], case var .object(p) = panes[3] else { return XCTFail() }
        p["agent_status"] = "idle"
        panes[3] = .object(p); root["panes"] = .array(panes)
        let before = DevPerf.composerBodies
        agents.devShow(.object(root), live: true)
        wait(0.4)
        XCTAssertGreaterThan(DevPerf.composerBodies, before, "the composer missed its agent stopping")
    }

    /// Opened at the end of a chat, the rail lights the last message from the
    /// start; the rows' first places, a moment later, are no news.
    func testTheRailKnowsItsMessageBeforeTheRowsAreMeasured() {
        let marks = (0..<6).map { TurnRailMark(id: "m\($0)", text: "Message \($0)") }
        let reading = TurnRailReading()
        reading.open([], atEnd: true, firstLoadedId: nil)
        XCTAssertNil(reading.current)
        reading.open(marks, atEnd: true, firstLoadedId: "m3")
        XCTAssertEqual(reading.current, 5)
        final class News: @unchecked Sendable { var count = 0 }
        let news = News()
        withObservationTracking { _ = reading.current } onChange: { news.count += 1 }
        reading.sync(marks, atEnd: true, firstLoadedId: "m3")
        reading.resize(600, marks: marks, atEnd: true, firstLoadedId: "m3")
        reading.report("m4", top: -300, marks: marks, atEnd: true, firstLoadedId: "m3")
        reading.report("m5", top: 200, marks: marks, atEnd: true, firstLoadedId: "m3")
        XCTAssertEqual(news.count, 0)
        // Only as it opens: a later pass leaves what the reader scrolled to.
        reading.report("m4", top: 100, marks: marks, atEnd: false, firstLoadedId: "m3")
        reading.report("m5", top: 700, marks: marks, atEnd: false, firstLoadedId: "m3")
        XCTAssertEqual(reading.current, 4)
        reading.open(marks, atEnd: true, firstLoadedId: "m3")
        XCTAssertEqual(reading.current, 4)
    }
}
