import QuartzCore
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Profiling only: a phone's page switches (tab Biny <-> herdr, an agent's
/// chat opened over herdr's list and closed), timed and sampled.
@MainActor
final class PhoneSwitchSampleTests: XCTestCase {
    private final class Frames: NSObject {
        var last: CFTimeInterval = 0
        var gaps: [Double] = []
        @objc func tick(_ link: CADisplayLink) {
            if last > 0 { gaps.append(link.timestamp - last) }
            last = link.timestamp
        }
    }

    private func host() throws -> (AppModel, UIWindow) {
        guard ProcessInfo.processInfo.environment["NAVCOST_SAMPLE"] == "1" else { throw XCTSkip("profiling only") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        let app = AppModel()
        app.devSeedThreads((0..<600).map { i in
            let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60).ISO8601Format()
            return ChatThread(.object(["id": .string("t\(i)"), "title": .string("Chat number \(i) about the build"),
                                       "createdAt": .string(at), "updatedAt": .string(at)]))!
        }, workspaces: [], labels: [])
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 480)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        app.useBackendForTesting(backend)
        app.devUseAgents(AgentsModel(backend: backend), snapshot: snap)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        return (app, window)
    }

    /// Commit (until laid out) and the longest frame gap after it.
    private func step(_ window: UIWindow, _ act: () -> Void) -> (Double, Double) {
        let frames = Frames()
        let start = CACurrentMediaTime()
        act()
        RunLoop.main.run(until: Date().addingTimeInterval(0.001))
        window.layoutIfNeeded()
        let commit = CACurrentMediaTime() - start
        let link = CADisplayLink(target: frames, selector: #selector(Frames.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))
        link.invalidate()
        return (commit, frames.gaps.max() ?? 0)
    }

    private func report(_ name: String, _ v: [(Double, Double)]) {
        let c = v.map(\.0).sorted(), f = v.map(\.1).sorted()
        print(String(format: "PHONESAMPLE %@ commit first %.1fms median %.1fms max %.1fms | longest frame median %.1fms max %.1fms",
                     name, v[0].0 * 1000, c[c.count / 2] * 1000, c.last! * 1000, f[f.count / 2] * 1000, f.last! * 1000))
    }

    func testSampleTabSwitches() throws {
        let (app, window) = try host()
        defer { window.isHidden = true }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertNotNil(app.devPhoneTabs, "the phone's tabs")
        for _ in 0..<2 {
            _ = step(window) { app.devPhoneTabs?.side = .herdr }
            _ = step(window) { app.devPhoneTabs?.side = .biny }
        }
        FileManager.default.createFile(atPath: "/tmp/navsample-start", contents: Data())
        var toH: [(Double, Double)] = [], toA: [(Double, Double)] = []
        for _ in 0..<16 {
            toH.append(step(window) { app.devPhoneTabs?.side = .herdr })
            toA.append(step(window) { app.devPhoneTabs?.side = .biny })
        }
        report("tab->herdr", toH); report("tab->biny", toA)
        print("PHONESAMPLE list live \(BodyStats.agentsListLive) idle \(BodyStats.agentsListIdle) changed \(BodyStats.agentsListChanged)")
    }

    func testSampleAgentChatOpens() throws {
        let (app, window) = try host()
        defer { window.isHidden = true }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertNotNil(app.devPhoneTabs, "the phone's tabs")
        app.devSideRequest = .herdr
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        for i in 0..<6 {
            _ = step(window) { app.devPhoneTabs?.herdrPath = [AgentRoute.pane("p\(i * 3)")] }
            _ = step(window) { app.devPhoneTabs?.herdrPath = [] }
        }
        FileManager.default.createFile(atPath: "/tmp/navsample-start", contents: Data())
        var open: [(Double, Double)] = [], back: [(Double, Double)] = []
        for i in 0..<16 {
            open.append(step(window) { app.devPhoneTabs?.herdrPath = [AgentRoute.pane("p\((i % 6) * 3)")] })
            back.append(step(window) { app.devPhoneTabs?.herdrPath = [] })
        }
        report("agent open", open); report("agent back", back)
        print("PHONESAMPLE list live \(BodyStats.agentsListLive) idle \(BodyStats.agentsListIdle) changed \(BodyStats.agentsListChanged)")
    }
}
