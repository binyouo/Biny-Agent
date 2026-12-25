import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A conversation of thousands of messages opened at launch must lay out
/// quickly and immediately materialize visible cells at the bottom without
/// hitting SwiftUI LazyVStack estimation stalls (1.68 202611041053).
@MainActor
final class ChatHistoryWindowTests: XCTestCase {
    func testLongConversationLaysOutQuickly() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        let model = ThreadModel(threadId: "history-window-probe", app: app)
        let body = String(repeating: "Some words of a reply that wraps over several lines. ", count: 8)
        for i in 0..<4000 {
            let role = i % 2 == 0 ? "user" : "assistant"
            let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                "id": .string("m\(i)"),
                "message": .object(["role": .string(role), "parts": .array([.object(["type": .string("text"), "text": .string("\(i) " + body)])])]),
            ])])
            model.handle(try XCTUnwrap(ThreadEvent(json)))
        }
        XCTAssertEqual(model.messages.count, 4000)
        let window = UIWindow(windowScene: scene)
        let start = Date()
        window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        let elapsed = Date().timeIntervalSince(start)
        defer { window.isHidden = true }
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        print("HISTORYWINDOW first layout \(elapsed)s")
        XCTAssertLessThan(elapsed, 3)

        let collectionView = Self.findCollectionView(in: window)
        XCTAssertNotNil(collectionView, "ChatView must be backed by ChatListCollectionView")
        XCTAssertEqual(collectionView?.numberOfItems(inSection: 0), 4000)
        XCTAssertGreaterThan(collectionView?.visibleCells.count ?? 0, 0, "4000-message chat must materialize visible cells at the bottom")
    }

    /// Rapidly switching between populated conversations must stay fast, never
    /// throw index-path exceptions, and materialize visible cells at the bottom.
    func testRapidThreadSwitchingStaysFastAndSafe() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        let body = String(repeating: "Conversation message content with `inline` code and prose. ", count: 4)
        var models: [ThreadModel] = []
        for t in 0..<5 {
            let m = ThreadModel(threadId: "switch-probe-\(t)", app: app)
            for i in 0..<80 {
                let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                    "id": .string("t\(t)-m\(i)"),
                    "message": .object(["role": .string(i % 2 == 0 ? "user" : "assistant"),
                                        "parts": .array([.object(["type": .string("text"), "text": .string("\(t)-\(i) " + body)])])]),
                ])])
                m.handle(try XCTUnwrap(ThreadEvent(json)))
            }
            models.append(m)
        }

        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: NavigationStack { ChatView(model: models[0]) }.environment(app))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        let start = Date()
        for round in 0..<10 {
            let m = models[round % models.count]
            host.rootView = NavigationStack { ChatView(model: m) }.environment(app)
            window.layoutIfNeeded()
        }
        let elapsed = Date().timeIntervalSince(start)
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertLessThan(elapsed, 3.0, "10 rapid thread switches took \(elapsed)s")
        let cv = Self.findCollectionView(in: window)
        XCTAssertNotNil(cv)
        XCTAssertEqual(cv?.numberOfItems(inSection: 0), 80)
        XCTAssertGreaterThan(cv?.visibleCells.count ?? 0, 0)
    }

    private static func findCollectionView(in root: UIView) -> ChatListCollectionView? {
        if let cv = root as? ChatListCollectionView { return cv }
        for sub in root.subviews {
            if let found = findCollectionView(in: sub) { return found }
        }
        return nil
    }
}
