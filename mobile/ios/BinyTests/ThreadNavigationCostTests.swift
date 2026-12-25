import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// What opening a page costs with a long chat list under it: every push
/// and pop wrote ThreadsView's `path`, and the whole list (filter, groups,
/// sections over every chat) was worked out again before the page moved.
@MainActor
final class ThreadNavigationCostTests: XCTestCase {
    fileprivate func thread(_ i: Int, workspaces: Int) -> ChatThread {
        let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60)
        var o: [String: JSONValue] = [
            "id": .string("t\(i)"),
            "title": .string("Chat number \(i) about the TestFlight build"),
            "createdAt": .string(at.ISO8601Format()),
            "updatedAt": .string(at.ISO8601Format()),
        ]
        if workspaces > 0 { o["workspaceId"] = .string("w\(i % workspaces)") }
        if i % 3 == 1 { o["metadata"] = .object(["personalRun": .object(["parentThreadId": .string("main")])]) }
        return ChatThread(.object(o))!
    }

    private func pushCost(count: Int, layout: String) throws -> (first: Double, median: Double, recomputed: Int) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set(layout, forKey: "threads.layout")
        defer {
            UserDefaults.standard.removeObject(forKey: "home.personal")
            UserDefaults.standard.removeObject(forKey: "threads.layout")
        }
        let app = AppModel()
        let ws = (0..<30).compactMap { Workspace(.object(["id": .string("w\($0)"), "name": .string("project-\($0)"), "path": .string("/p/\($0)")])) }
        app.devSeedThreads((0..<count).map { thread($0, workspaces: 30) }, workspaces: ws, labels: [])
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        defer { window.isHidden = true }

        var times: [Double] = []
        let before = MemoStats.computed
        for i in 0..<9 {
            let start = CACurrentMediaTime()
            app.requestedThreadId = "t\(i * 2)"
            // Until the pushed page has laid out: one turn of the run loop
            // runs the update, then layout.
            RunLoop.main.run(until: Date().addingTimeInterval(0.001))
            window.layoutIfNeeded()
            times.append(CACurrentMediaTime() - start)
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        }
        let first = times[0]
        let rest = times.dropFirst().sorted()
        return (first, rest[rest.count / 2], MemoStats.computed - before)
    }

    func testOpeningAChatDoesNotRedoTheList() throws {
        for layout in ["recents", "projects", "gtd"] {
            let small = try pushCost(count: 20, layout: layout)
            let big = try pushCost(count: 2000, layout: layout)
            print(String(format: "NAVCOST %@ small first %.1fms median %.1fms | 2000 first %.1fms median %.1fms | list worked out %d times over 9 pushes",
                         layout, small.first * 1000, small.median * 1000, big.first * 1000, big.median * 1000, big.recomputed))
            // Opening a chat changes nothing the list is made of: it is not
            // worked out again for each push (postmortem/374).
            XCTAssertLessThanOrEqual(big.recomputed, 2, "\(layout): the list was worked out again on pushes")
        }
    }
}

extension ThreadNavigationCostTests {
    /// For a profiler: pushes and pops for a while over 2000 chats.
    func testSampleRecentsPushes() throws {
        guard ProcessInfo.processInfo.environment["NAVCOST_SAMPLE"] == "1" else { throw XCTSkip("profiling only") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        let app = AppModel()
        app.devSeedThreads((0..<2000).map { thread($0, workspaces: 30) }, workspaces: [], labels: [])
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        print("NAVSAMPLE start")
        for i in 0..<150 {
            app.requestedThreadId = "t\(i % 40)"
            RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        }
        window.isHidden = true
    }
    /// Profiling only: opens twelve chats with forty rich turns each, again
    /// and again, for `sample` attached meanwhile (NAVSAMPLE lines).
    func testSampleChatOpens() throws {
        guard ProcessInfo.processInfo.environment["NAVCOST_SAMPLE"] == "1" else { throw XCTSkip("profiling only") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        let app = AppModel()
        app.devSeedThreads((0..<2000).map { thread($0, workspaces: 30) }, workspaces: [], labels: [])
        for c in 0..<12 {
            let model = app.threadModel(for: "t\(c)")
            for i in 0..<40 {
                let text = i % 2 == 0 ? "Question \(i): 为什么 CI 上 archive 会失败？" : """
                Answer \(i). The archive fails because `vendor/Frameworks` only has the old slice, so the linker picks the wrong one.

                1. **Rebuild**: run `xcodebuild -create-xcframework` for every slice.
                2. **Check deps**: `otool -L libbiny.dylib` shows what it loads.

                ```swift
                let url = URL(fileURLWithPath: "/tmp/build-\(i)")
                ```

                After that the build on CI should pass again; if it does not, send me the log.
                """
                let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                    "id": .string("c\(c)m\(i)"),
                    "message": .object(["role": .string(i % 2 == 0 ? "user" : "assistant"),
                                        "parts": .array([.object(["type": .string("text"), "text": .string(text), "state": .string("done")])])]),
                ])])
                model.handle(try XCTUnwrap(ThreadEvent(json)))
            }
        }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        // Once round first: the first open of each pays for loading.
        for i in 0..<12 {
            app.requestedThreadId = "t\(i)"
            RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        }
        print("NAVSAMPLE start")
        FileManager.default.createFile(atPath: "/tmp/navsample-start", contents: Data())
        for i in 0..<150 {
            app.requestedThreadId = "t\(i % 12)"
            RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        }
        print("NAVSAMPLE end")
        window.isHidden = true
    }
    /// Profiling only: Settings opened over a 2000-chat list and closed
    /// again, for `sample` attached meanwhile.
    func testSampleSettingsOpens() throws {
        guard ProcessInfo.processInfo.environment["NAVCOST_SAMPLE"] == "1" else { throw XCTSkip("profiling only") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        let app = AppModel()
        app.devSeedThreads((0..<2000).map { thread($0, workspaces: 30) }, workspaces: [], labels: [])
        let window = UIWindow(windowScene: scene)
        let root = ThreadsView()
            .sheet(isPresented: Binding(get: { app.settingsOpen }, set: { app.settingsOpen = $0 })) { SettingsView() }
            .environment(app)
        window.rootViewController = UIHostingController(rootView: root)
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        for _ in 0..<2 {
            app.settingsOpen = true; RunLoop.main.run(until: Date().addingTimeInterval(0.7))
            app.settingsOpen = false; RunLoop.main.run(until: Date().addingTimeInterval(0.7))
        }
        print("NAVSAMPLE start")
        FileManager.default.createFile(atPath: "/tmp/navsample-start", contents: Data())
        var open: [Double] = [], close: [Double] = []
        for _ in 0..<24 {
            var t = CACurrentMediaTime()
            app.settingsOpen = true
            RunLoop.main.run(until: Date().addingTimeInterval(0.001)); window.layoutIfNeeded()
            open.append(CACurrentMediaTime() - t)
            RunLoop.main.run(until: Date().addingTimeInterval(0.7))
            t = CACurrentMediaTime()
            app.settingsOpen = false
            RunLoop.main.run(until: Date().addingTimeInterval(0.001)); window.layoutIfNeeded()
            close.append(CACurrentMediaTime() - t)
            RunLoop.main.run(until: Date().addingTimeInterval(0.7))
        }
        open.sort(); close.sort()
        print(String(format: "NAVSAMPLE settings open median %.1fms close median %.1fms", open[12] * 1000, close[12] * 1000))
        print("NAVSAMPLE end")
        window.isHidden = true
    }
}
