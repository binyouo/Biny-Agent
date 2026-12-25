import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A session chip pushes its session over the personal chat. Back used to
/// land at the end of the conversation, not where the reader was: the
/// chat page released its model when it was covered, the parent built a
/// fresh, empty one for the same thread, and the page refilled from the
/// bottom anchor. The model now lives as long as the page does.
@MainActor
final class ChatReturnPlaceTests: XCTestCase {
    /// ThreadModel holds its AppModel unowned, and its first load runs
    /// after the test returns: the app has to outlive it, as it does in
    /// the real app.
    private static var apps: [AppModel] = []
    private func makeApp() -> AppModel {
        let app = AppModel()
        Self.apps.append(app)
        return app
    }

    func testLeaseHoldsUntilTheLastPageLetsGo() {
        let app = makeApp()
        let model = app.threadModel(for: "lease-probe")
        let a = ThreadModelLease(), b = ThreadModelLease()
        a.bind(model, app: app)
        a.bind(model, app: app) // every appearance binds again: still one hold
        b.bind(model, app: app)
        a.release()
        XCTAssertTrue(app.isHolding(model))
        XCTAssertTrue(app.threadModel(for: "lease-probe") === model)
        b.release()
        XCTAssertFalse(app.isHolding(model))
        XCTAssertFalse(app.threadModel(for: "lease-probe") === model)
    }

    func testBindingAnotherModelGivesTheOldOneBack() {
        let app = makeApp()
        let old = app.threadModel(for: "lease-old")
        let new = app.threadModel(for: "lease-new")
        let lease = ThreadModelLease()
        lease.bind(old, app: app)
        lease.bind(new, app: app)
        XCTAssertFalse(app.isHolding(old))
        XCTAssertTrue(app.isHolding(new))
    }

    func testBackFromAPushedPageKeepsTheReadersPlace() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = makeApp()
        let threadId = "return-place-probe"
        let model = app.threadModel(for: threadId)
        let body = String(repeating: "A reply long enough to wrap over a few lines. ", count: 4)
        for i in 0..<120 {
            let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                "id": .string("m\(i)"),
                "message": .object(["role": .string(i % 2 == 0 ? "user" : "assistant"),
                                    "parts": .array([.object(["type": .string("text"), "text": .string("\(i) " + body)])])]),
            ])])
            model.handle(try XCTUnwrap(ThreadEvent(json)))
        }
        let nav = ProbePath()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ProbeHost(nav: nav, threadId: threadId).environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin(1.0)

        let scroll = try XCTUnwrap(Self.chatScrollView(in: window))
        let maxY = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
        XCTAssertGreaterThan(maxY, 2000, "the conversation must be long enough to read in the middle")
        // The reader scrolled up into the middle of the conversation.
        let reading = CGPoint(x: 0, y: (maxY / 2).rounded())
        scroll.setContentOffset(reading, animated: false)
        spin(0.6)
        let before = scroll.contentOffset.y

        nav.ids.append("session")
        spin(1.0)
        nav.ids.removeAll()
        spin(1.5)

        XCTAssertTrue(app.threadModel(for: threadId) === model, "the covered page must keep its model")
        let after = try XCTUnwrap(Self.chatScrollView(in: window)).contentOffset.y
        XCTAssertEqual(after, before, accuracy: 4, "Back must land where the reader was, not at the end (\(maxY))")
    }

    /// Discord: jujuxia — scrolling up 2–3 screens in a long conversation and
    /// stopping to read must keep the reading position instead of jumping back
    /// to the bottom ~0.4–2.6s later (blank-page rescue / follow re-engage).
    func testScrolledUpReadingStaysPutAfterSettling() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = makeApp()
        let threadId = "jujuxia-scroll-stay-probe"
        let model = app.threadModel(for: threadId)
        let body = String(repeating: "A reply long enough to wrap over several lines for reading history. ", count: 5)
        for i in 0..<120 {
            let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                "id": .string("m\(i)"),
                "message": .object(["role": .string(i % 2 == 0 ? "user" : "assistant"),
                                    "parts": .array([.object(["type": .string("text"), "text": .string("\(i) " + body)])])]),
            ])])
            model.handle(try XCTUnwrap(ThreadEvent(json)))
        }
        let nav = ProbePath()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ProbeHost(nav: nav, threadId: threadId).environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        spin(0.4)

        let scroll = try XCTUnwrap(Self.chatScrollView(in: window))
        let maxY = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
        XCTAssertGreaterThan(maxY, 2000)
        // Scroll up ~2.5 screens immediately after opening, then stop and wait past
        // both the 350ms scroll-at-rest check and the 2.6s onAppear fetch check.
        let targetY = max(0, maxY - scroll.bounds.height * 2.5).rounded()
        scroll.setContentOffset(CGPoint(x: 0, y: targetY), animated: false)
        spin(0.3)
        let settled = scroll.contentOffset.y
        XCTAssertLessThan(settled, maxY - scroll.bounds.height, "must actually be scrolled up")

        spin(3.2)
        let after = try XCTUnwrap(Self.chatScrollView(in: window)).contentOffset.y
        XCTAssertEqual(after, settled, accuracy: 20, "reading position must not snap back to bottom (\(maxY))")
    }

    func testResizeAnchorHelpers() {
        var anchor = ResizeAnchor()
        anchor.headRows(["m12", "m10", "m11"], now: Date())
        let order = ["m10": 10, "m11": 11, "m12": 12]
        XCTAssertEqual(anchor.lastTopRow { order[$0] }, "m10")
    }

    private func spin(_ seconds: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }

    /// The conversation: the tallest scroll view on screen.
    private static func chatScrollView(in view: UIView) -> UIScrollView? {
        var best: UIScrollView?
        func walk(_ v: UIView) {
            if let s = v as? UIScrollView, !s.isHidden, s.window != nil,
               s.contentSize.height > (best?.contentSize.height ?? 0) { best = s }
            v.subviews.forEach(walk)
        }
        walk(view)
        return best
    }
}

@MainActor @Observable private final class ProbePath { var ids: [String] = [] }

/// The personal home's shape: the root page asks the registry for its
/// model in `body`, so a release while covered rebuilds it.
private struct ProbeHost: View {
    @AppEnvironment private var app
    @Bindable var nav: ProbePath
    let threadId: String

    var body: some View {
        NavigationStack(path: $nav.ids) {
            ChatView(model: app.threadModel(for: threadId))
                .id(threadId)
                .navigationDestination(for: String.self) { Text($0) }
        }
    }
}
