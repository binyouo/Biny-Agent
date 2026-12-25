import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Biny's home → Chats → a chat. Left waiting on the reply with the phone
/// locked, the reader tapped the reply's notification: it named the chat
/// already open, and the stack became that one chat over home, so Back
/// skipped the Chats list (TestFlight 1.69).
@MainActor
final class BackKeepsChatListTests: XCTestCase {
    func testStackForAPageAlreadyOpen() {
        let threads = PersonalRoute.threads
        XCTAssertEqual(ThreadsView.stack([threads, "t1"], landingOn: "t1"), [threads, "t1"])
        XCTAssertEqual(ThreadsView.stack([threads, "t1", "t2"], landingOn: "t1"), [threads, "t1"])
        XCTAssertNil(ThreadsView.stack([threads, "t1"], landingOn: "t2"))
        XCTAssertNil(ThreadsView.stack([], landingOn: "t1"))
    }

    private func thread(_ id: String) -> ChatThread {
        let at = Date(timeIntervalSince1970: 1_800_000_000).ISO8601Format()
        return ChatThread(.object([
            "id": .string(id), "title": .string("Chat \(id)"),
            "createdAt": .string(at), "updatedAt": .string(at), "metadata": .object([:]),
        ]))!
    }

    private func navigationController(in vc: UIViewController?) -> UINavigationController? {
        guard let vc else { return nil }
        if let nav = vc as? UINavigationController { return nav }
        for child in vc.children { if let nav = navigationController(in: child) { return nav } }
        return navigationController(in: vc.presentedViewController)
    }

    private func settle(_ window: UIWindow, _ seconds: Double = 0.6) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        window.layoutIfNeeded()
    }

    func testNotificationForTheOpenChatKeepsTheListUnderIt() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        try XCTSkipIf(scene.traitCollection.horizontalSizeClass == .regular, "the phone's stack only")
        UserDefaults.standard.set(true, forKey: "home.personal")
        defer { UserDefaults.standard.removeObject(forKey: "home.personal") }
        let app = AppModel()
        app.seedThreadsForTesting([thread("t1"), thread("t2")])
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        settle(window)

        // Home (Biny) → Chats → t1.
        app.open(threadId: PersonalRoute.threads, push: true)
        settle(window)
        app.open(threadId: "t1", push: true)
        settle(window)
        let nav = try XCTUnwrap(navigationController(in: window.rootViewController))
        XCTAssertEqual(nav.viewControllers.count, 3, "home, Chats, t1")

        // Back in the app from the reply's notification: the same chat.
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        app.open(threadId: "t1")
        settle(window)
        XCTAssertEqual(nav.viewControllers.count, 3, "Chats is still under the chat")

        // Back goes one level: to Chats, not home.
        nav.popViewController(animated: false)
        settle(window)
        XCTAssertEqual(nav.viewControllers.count, 2, "Back from the chat lands on Chats")

        // A notification for another chat still makes it the one page.
        app.open(threadId: "t2")
        settle(window)
        XCTAssertEqual(nav.viewControllers.count, 2, "home, t2")
    }
}
