import QuartzCore
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// An open agent chat on a Mac whose other agents are at work: herdr's
/// state changes about once a second (a pane's turn title, its last
/// activity…), and none of that is this page's.
@MainActor
final class AgentPageSnapshotUpdateTests: XCTestCase {
    private static func snapshot(tabs: Int, tick: Int) -> JSONValue {
        guard case var .object(root) = DuoSideSwitchCostTests.bigSnapshot(tabs: tabs),
              case var .array(panes) = root["panes"] else { return .null }
        // The fixture stamps each pane's last activity with the time it was
        // built; a real Mac's stay put.
        for i in panes.indices {
            if case var .object(p) = panes[i] { p["last_active"] = .number(1_800_000_000_000 - Double(i) * 600_000); panes[i] = .object(p) }
        }
        // Another pane's turn moves on.
        let other = 100 + tick % 50
        if case var .object(p) = panes[other] {
            p["turn_title"] = .string("Step \(tick) of issue \(other)")
            p["last_active"] = .number(1_800_000_000_000 + Double(tick) * 1000)
            panes[other] = .object(p)
        }
        root["panes"] = .array(panes)
        return .object(root)
    }

    /// CPU time the main thread has used, in seconds.
    static func mainCPU() -> Double {
        var info = thread_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
        let port = mach_thread_self()
        defer { mach_port_deallocate(mach_task_self_, port) }
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { thread_info(port, thread_flavor_t(THREAD_BASIC_INFO), $0, &count) }
        }
        guard kr == KERN_SUCCESS else { return 0 }
        func s(_ t: time_value_t) -> Double { Double(t.seconds) + Double(t.microseconds) / 1_000_000 }
        return s(info.user_time) + s(info.system_time)
    }

    private func settle(_ s: Double = 0.15) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    func testOtherAgentsChangingDoesNotRedoTheOpenChat() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        let backend = FakeHerdrBackend(reachable: false, snapshot: Self.snapshot(tabs: 480, tick: 0))
        app.useBackendForTesting(backend)
        let agents = AgentsModel(backend: backend)
        app.devUseAgents(agents, snapshot: Self.snapshot(tabs: 480, tick: 0))
        agents.devShow(Self.snapshot(tabs: 480, tick: 0), live: true)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack { AgentPaneView(paneID: "p3") }.environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer { window.isHidden = true }
        settle(1.5)

        // Warm-up: the first update lands other state once.
        agents.devShow(Self.snapshot(tabs: 480, tick: 1), live: true)
        settle(); window.layoutIfNeeded(); settle()

        let pages = BodyStats.agentPane, chats = DevPerf.chatBodies
        var spent = 0.0
        for tick in 2..<12 {
            let raw = Self.snapshot(tabs: 480, tick: tick)
            agents.devShow(raw)
            // herdr's state is parsed off the main actor (AgentsModel.take);
            // what's timed is the main thread's work on it afterwards.
            let start = Self.mainCPU()
            settle(0.02); window.layoutIfNeeded()
            settle(0.1)
            spent += Self.mainCPU() - start
        }
        // The same while nothing changes: what the page costs at rest.
        var idle = 0.0
        for _ in 2..<12 {
            let start = Self.mainCPU()
            settle(0.02); window.layoutIfNeeded()
            settle(0.1)
            idle += Self.mainCPU() - start
        }
        print(String(format: "AGENTPAGE at rest x10: main thread CPU %.1f ms", idle * 1000))
        let pageRuns = BodyStats.agentPane - pages, chatRuns = DevPerf.chatBodies - chats
        print(String(format: "AGENTPAGE other panes x10: page bodies %d, chat bodies %d, main thread CPU %.1f ms", pageRuns, chatRuns, spent * 1000))
        XCTAssertEqual(pageRuns, 0, "another agent's state redid the open agent page")
        XCTAssertEqual(chatRuns, 0, "another agent's state redid the open agent chat")

        // This pane's own title still reaches the page.
        guard case var .object(root) = Self.snapshot(tabs: 480, tick: 12), case var .array(panes) = root["panes"],
              case var .object(p) = panes[3] else { return XCTFail() }
        p["turn_title"] = "A new turn here"
        panes[3] = .object(p); root["panes"] = .array(panes)
        let before = BodyStats.agentPane
        agents.devShow(.object(root), live: true)
        settle(0.3); window.layoutIfNeeded()
        XCTAssertGreaterThan(BodyStats.agentPane, before, "the page missed its own pane's change")

        // For review: the page in light and dark.
        for style in [UIUserInterfaceStyle.light, .dark] {
            window.overrideUserInterfaceStyle = style
            settle(0.5); window.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: "/tmp/agentpage-\(style == .dark ? "dark" : "light").png"))
        }
    }
    /// The agents list under an open agent chat: off screen, it has nothing
    /// to show for herdr's changes until the chat is closed.
    func testOtherAgentsChangingDoesNotRedoTheListUnderTheChat() throws {
        // A phone that uses herdr, said here: on a simulator never used
        // before there is no herdr tab, and the chat has nowhere to open.
        let keys = ["home.personal", "threads.layout", PhoneUse.key]
        let saved = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer { for (k, v) in zip(keys, saved) { UserDefaults.standard.set(v, forKey: k) } }
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        app.devSeedThreads((0..<50).map { i in
            let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60).ISO8601Format()
            return ChatThread(.object(["id": .string("t\(i)"), "title": .string("Chat \(i)"), "createdAt": .string(at), "updatedAt": .string(at)]))!
        }, workspaces: [], labels: [])
        let backend = FakeHerdrBackend(reachable: false, snapshot: Self.snapshot(tabs: 480, tick: 0))
        app.useBackendForTesting(backend)
        let agents = AgentsModel(backend: backend)
        app.devUseAgents(agents, snapshot: Self.snapshot(tabs: 480, tick: 0))
        agents.devShow(Self.snapshot(tabs: 480, tick: 0), live: true)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer { window.isHidden = true }
        settle(1.5)
        app.requestedThreadId = AgentRoute.pane("p3")
        settle(1.5); window.layoutIfNeeded()
        XCTAssertGreaterThan(BodyStats.agentPane, 0, "the agent chat didn't open")
        XCTAssertGreaterThan(BodyStats.agentsHome, 0, "the agents list isn't under it")

        agents.devShow(Self.snapshot(tabs: 480, tick: 1))
        settle(); window.layoutIfNeeded(); settle()
        var idle = 0.0
        for _ in 0..<10 {
            let start = Self.mainCPU()
            settle(0.02); window.layoutIfNeeded(); settle(0.1)
            idle += Self.mainCPU() - start
        }
        let homes = BodyStats.agentsHome
        var spent = 0.0
        for tick in 2..<12 {
            agents.devShow(Self.snapshot(tabs: 480, tick: tick))
            let start = Self.mainCPU()
            settle(0.02); window.layoutIfNeeded(); settle(0.1)
            spent += Self.mainCPU() - start
        }
        let runs = BodyStats.agentsHome - homes
        print(String(format: "AGENTLIST under chat, other panes x10: list bodies %d, main thread CPU %.1f ms (at rest %.1f ms)", runs, spent * 1000, idle * 1000))
        XCTAssertEqual(runs, 0, "herdr's changes redid the agents list under the open chat")

        // Back on the list, it is live again.
        app.requestedThreadId = AgentRoute.home
        settle(1.5); window.layoutIfNeeded()
        let back = BodyStats.agentsHome
        agents.devShow(Self.snapshot(tabs: 480, tick: 40))
        settle(); window.layoutIfNeeded(); settle()
        XCTAssertGreaterThan(BodyStats.agentsHome, back, "the list stayed frozen after going back")

        // For review: the list after going back, in light and dark.
        for style in [UIUserInterfaceStyle.light, .dark] {
            window.overrideUserInterfaceStyle = style
            settle(0.5); window.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: "/tmp/agentlist-\(style == .dark ? "dark" : "light").png"))
        }
    }
}
