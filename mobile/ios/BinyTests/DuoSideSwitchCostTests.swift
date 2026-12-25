import QuartzCore
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// What a Duo's switch between the chats and herdr's agents costs, with a
/// long chat list on one side and a Mac of ~480 tabs on the other: the tap
/// froze for a beat before anything moved, then the slide showed a handful
/// of frames (a screen recording: 5 frames in 550 ms each way).
@MainActor
final class DuoSideSwitchCostTests: XCTestCase {
    /// A Mac like the reporter's: a dozen workspaces, ~480 tabs.
    static func bigSnapshot(tabs count: Int) -> JSONValue {
        let names = ["magpie", "biny", "nextai-translator", "x-rewind", "x-hands", "naive-ai", "glean", "airpods", "cumora", "website", "relay", "notes"]
        var spaces: [JSONValue] = []
        var tabs: [JSONValue] = []
        var panes: [JSONValue] = []
        for (i, name) in names.enumerated() {
            spaces.append(["workspace_id": .string("w\(i)"), "label": .string(name), "tab_count": .number(Double(count / names.count))])
        }
        let statuses = ["idle", "idle", "done", "working", "idle", "blocked", "idle", "idle"]
        for i in 0..<count {
            let ws = "w\(i % names.count)", status = statuses[i % statuses.count]
            tabs.append(["tab_id": .string("t\(i)"), "workspace_id": .string(ws), "number": .number(Double(i + 1)),
                         "label": .string("Task \(i) in \(names[i % names.count])"), "agent_status": .string(status)])
            let agent = i % 3 == 0 ? "codex" : "claude"
            panes.append(["pane_id": .string("p\(i)"), "tab_id": .string("t\(i)"), "workspace_id": .string(ws), "agent": .string(agent),
                          "agent_status": .string(status), "cwd": .string("/Users/me/\(names[i % names.count])"),
                          "turn_title": .string("Look into issue \(i)"),
                          "last_active": .number((Date.now.timeIntervalSince1970 - Double(i) * 600) * 1000),
                          "agent_session": ["agent": .string(agent), "kind": "id", "value": .string("s-p\(i)")]])
        }
        return ["version": "0.9.0", "workspaces": .array(spaces), "tabs": .array(tabs), "panes": .array(panes)]
    }

    private struct Switch {
        var commit: Double = 0
        var frames: [Double] = []
        var longest: Double { frames.max() ?? 0 }
    }

    /// Frame gaps on the main thread while the slide runs.
    private final class Frames: NSObject {
        var last: CFTimeInterval = 0
        var gaps: [Double] = []
        @objc func tick(_ link: CADisplayLink) {
            if last > 0 { gaps.append(link.timestamp - last) }
            last = link.timestamp
        }
    }

    private func host(threads: Int, tabs: Int) throws -> (AppModel, UIWindow) {
        try XCTSkipUnless(OrientationLock.isDuo, "a Duo's layout only (iPhone Duo simulator, or TEST_RUNNER_BINY_DEV_DUO=1)")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        app.devSeedThreads((0..<threads).map { i in
            let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60).ISO8601Format()
            return ChatThread(.object(["id": .string("t\(i)"), "title": .string("Chat number \(i) about the build"),
                                       "createdAt": .string(at), "updatedAt": .string(at)]))!
        }, workspaces: [], labels: [])
        let backend = FakeHerdrBackend(reachable: true, snapshot: Self.bigSnapshot(tabs: tabs))
        app.useBackendForTesting(backend)
        app.devUseAgents(AgentsModel(backend: backend), snapshot: Self.bigSnapshot(tabs: tabs))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        return (app, window)
    }

    private func flip(_ app: AppModel, _ window: UIWindow, toHerdr: Bool) -> Switch {
        var s = Switch()
        let frames = Frames()
        let start = CACurrentMediaTime()
        app.devSideRequest = toHerdr ? .herdr : .biny
        RunLoop.main.run(until: Date().addingTimeInterval(0.001))
        window.layoutIfNeeded()
        s.commit = CACurrentMediaTime() - start
        let link = CADisplayLink(target: frames, selector: #selector(Frames.tick(_:)))
        link.add(to: .main, forMode: .common)
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))
        link.invalidate()
        s.frames = frames.gaps
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        return s
    }

    func testSwitchingSidesIsQuick() throws {
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        defer {
            UserDefaults.standard.removeObject(forKey: "home.personal")
            UserDefaults.standard.removeObject(forKey: PhoneUse.key)
        }
        let (app, window) = try host(threads: 600, tabs: 480)
        defer { window.isHidden = true }
        var toHerdr: [Switch] = [], toBiny: [Switch] = []
        for _ in 0..<5 {
            toHerdr.append(flip(app, window, toHerdr: true))
            toBiny.append(flip(app, window, toHerdr: false))
        }
        func median(_ v: [Double]) -> Double { let s = v.sorted(); return s[s.count / 2] }
        for (name, runs) in [("herdr", toHerdr), ("biny", toBiny)] {
            let commits = runs.map(\.commit), longest = runs.map(\.longest)
            print(String(format: "DUOSWITCH to %@ commit first %.1fms median %.1fms | longest frame median %.1fms max %.1fms | frames %@",
                         name, commits[0] * 1000, median(Array(commits.dropFirst())) * 1000,
                         median(longest) * 1000, (longest.max() ?? 0) * 1000,
                         runs.map { "\($0.frames.count)" }.joined(separator: ",")))
        }
        // Before (PM-376): ~590 ms to herdr, ~170 ms back, the tap frozen
        // before the slide moved; now ~10 ms each way in a debug build.
        XCTAssertLessThan(median(Array(toHerdr.dropFirst().map(\.commit))), 0.15, "the tap to herdr stalls before the slide")
        XCTAssertLessThan(median(Array(toBiny.dropFirst().map(\.commit))), 0.15, "the tap back to the chats stalls before the slide")
    }

    /// For a profiler: flips sides for a while.
    func testSampleSideSwitches() throws {
        guard ProcessInfo.processInfo.environment["DUOSWITCH_SAMPLE"] == "1" else { throw XCTSkip("profiling only") }
        UserDefaults.standard.set(false, forKey: "home.personal")
        defer { UserDefaults.standard.removeObject(forKey: "home.personal") }
        let (app, window) = try host(threads: 600, tabs: 480)
        defer { window.isHidden = true }
        print("DUOSAMPLE start")
        for i in 0..<60 {
            app.devSideRequest = i % 2 == 0 ? .herdr : .biny
            RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        }
        print("DUOSAMPLE end")
    }
}
