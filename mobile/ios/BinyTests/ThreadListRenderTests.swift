import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The chat list read `filtered.first` inside its ForEach, and `filtered`
/// walked every chat (parsing each one's metadata for background runs):
/// quadratic per render. With hundreds of background sessions every tap
/// on the list stalled for seconds (1.69 202611042231). A render now
/// walks the list once.
@MainActor
final class ThreadListRenderTests: XCTestCase {
    private func thread(_ i: Int, background: Bool) -> ChatThread {
        var meta: [String: JSONValue] = [:]
        if background { meta["personalRun"] = .object(["parentThreadId": .string("main")]) }
        let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60)
        return ChatThread(.object([
            "id": .string("t\(i)"),
            "title": .string("Chat number \(i)"),
            "createdAt": .string(at.ISO8601Format()),
            "updatedAt": .string(at.ISO8601Format()),
            "metadata": .object(meta),
        ]))!
    }

    func testBackgroundFlagIsReadOnce() {
        XCTAssertTrue(thread(1, background: true).isBackgroundRun)
        XCTAssertFalse(thread(2, background: false).isBackgroundRun)
    }

    func testLongListRerendersQuickly() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        defer { UserDefaults.standard.removeObject(forKey: "home.personal") }
        let app = AppModel()
        app.seedThreadsForTesting((0..<2000).map { thread($0, background: $0 % 2 == 1) })
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        defer { window.isHidden = true }

        // What a tap does to the list: the state it reads changes and the
        // whole list renders again.
        var worst = 0.0
        for i in 0..<5 {
            app.seedThreadsForTesting((0..<2000).map { thread($0 + i + 1, background: $0 % 2 == 1) })
            let start = Date()
            window.rootViewController?.view.setNeedsLayout()
            RunLoop.main.run(until: Date().addingTimeInterval(0.01))
            window.layoutIfNeeded()
            worst = max(worst, Date().timeIntervalSince(start))
        }
        print("THREADLIST worst rerender \(worst)s")
        XCTAssertLessThan(worst, 0.5)
    }
}
