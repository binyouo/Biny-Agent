import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A page opened on a phone moves in. LeadingPush, which brings the chat
/// list in from the left, had taken the place of SwiftUI's own navigation
/// delegate, and SwiftUI then asked for every push and pop of its own
/// without animation: a tapped chat was simply there, and so was the list
/// (postmortem 426).
@MainActor
final class StackPushMovesTests: XCTestCase {
    private var window: UIWindow?
    private var app: AppModel!

    override func tearDown() async throws {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        app = nil
        UserDefaults.standard.removeObject(forKey: "home.personal")
    }

    private func thread(_ id: String) -> ChatThread {
        let at = Date(timeIntervalSince1970: 1_800_000_000).ISO8601Format()
        return ChatThread(.object([
            "id": .string(id), "title": .string("Chat \(id)"),
            "createdAt": .string(at), "updatedAt": .string(at), "metadata": .object([:]),
        ]))!
    }

    private func stacks(_ vc: UIViewController?) -> [UINavigationController] {
        guard let vc else { return [] }
        return ((vc as? UINavigationController).map { [$0] } ?? []) + vc.children.flatMap { stacks($0) }
    }

    private func wait(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func start(personal: Bool) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        try XCTSkipIf(scene.traitCollection.horizontalSizeClass == .regular, "the phone's stack only")
        UserDefaults.standard.set(personal, forKey: "home.personal")
        app = AppModel()
        app.seedThreadsForTesting([thread("t1"), thread("t2")])
        let w = UIWindow(windowScene: scene)
        w.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        w.makeKeyAndVisible()
        window = w
        wait(1)
        // The run's first chat takes the main thread for longer than the
        // move lasts: made once before anything is looked at.
        app.open(threadId: "t2", push: true)
        wait(1.5)
        let nav = try XCTUnwrap(stacks(w.rootViewController).first)
        XCTAssertEqual(nav.viewControllers.count, 2)
        nav.popViewController(animated: false)
        wait(0.5)
        XCTAssertEqual(nav.viewControllers.count, 1)
    }

    /// On its way at the right of its place, seen at two points at least.
    private func right(_ xs: [CGFloat]) -> Bool { Set(xs.filter { $0 > 5 }).count > 1 }
    private func left(_ xs: [CGFloat]) -> Bool { Set(xs.filter { $0 < -5 }).count > 1 && !xs.contains { $0 > 5 } }

    /// Where `page`'s left edge is on the screen at this moment, 0 at rest.
    private func x(_ page: UIViewController) -> CGFloat {
        guard let w = window, let v = page.viewIfLoaded else { return .nan }
        return (v.layer.presentation() ?? v.layer).convert(CGPoint.zero, to: w.layer.presentation() ?? w.layer).x
    }

    /// Does `act`, and says where `page` was in the first moments of it.
    private func move(_ page: (UINavigationController) -> UIViewController?, _ act: (UINavigationController) -> Void) throws -> (animated: Bool, xs: [CGFloat]) {
        let nav = try XCTUnwrap(stacks(window?.rootViewController).first)
        let before = page(nav)
        act(nav)
        var animated = false, xs: [CGFloat] = []
        // Until it has moved: the first page of a run can take most of a
        // second to make, and a page that never moves is given that long.
        let end = Date().addingTimeInterval(1.5)
        while Date() < end {
            wait(0.01)
            guard nav.transitionCoordinator?.isAnimated == true else {
                if animated { break }
                continue
            }
            animated = true
            if let p = before ?? page(nav) { xs.append(x(p)) }
        }
        wait(0.3)
        return (animated, xs)
    }

    private func opened(_ id: String) throws -> (animated: Bool, xs: [CGFloat]) {
        let depth = try XCTUnwrap(stacks(window?.rootViewController).first).viewControllers.count
        let moved = try move({ $0.viewControllers.count > depth ? $0.topViewController : nil }) { _ in app.open(threadId: id, push: true) }
        XCTAssertEqual(stacks(window?.rootViewController).first?.viewControllers.count, depth + 1, "\(id) is open")
        return moved
    }

    func testAChatOverTheListComesInFromTheRight() throws {
        try start(personal: false)
        let chat = try opened("t1")
        XCTAssertTrue(chat.animated, "opening a chat moves")
        XCTAssertTrue(right(chat.xs), "from the right: \(chat.xs)")

        let back = try move({ $0.topViewController }) { $0.popViewController(animated: true) }
        XCTAssertTrue(back.animated)
        XCTAssertTrue(right(back.xs), "and out to the right: \(back.xs)")
    }

    /// UIKit has no swipe back while its delegate says it has transitions
    /// of its own to give: only the list may have it say so (postmortem 427).
    func testTheSystemsSwipeBackIsLeftOnOverEveryPageButTheList() throws {
        let animator = #selector(UINavigationControllerDelegate.navigationController(_:animationControllerFor:from:to:))
        func offers() throws -> Bool {
            let nav = try XCTUnwrap(stacks(window?.rootViewController).first)
            return try XCTUnwrap(nav.delegate).responds(to: animator)
        }
        try start(personal: false)
        _ = try opened("t1")
        XCTAssertFalse(try offers(), "a chat over a list that is home")
        window?.isHidden = true

        try start(personal: true)
        XCTAssertTrue(try offers(), "home: the list may come")
        _ = try opened(PersonalRoute.threads)
        XCTAssertTrue(try offers(), "the list: it may leave")
        _ = try opened("t1")
        XCTAssertFalse(try offers(), "a chat over the list")
        _ = try move({ $0.topViewController }) { $0.popViewController(animated: true) }
        XCTAssertTrue(try offers(), "the list again")
        _ = try opened(PersonalRoute.trash)
        XCTAssertFalse(try offers(), "a page with the system's bar")
    }

    func testTheListOverHomeComesInFromTheLeftAndAChatOverItFromTheRight() throws {
        try start(personal: true)
        let list = try opened(PersonalRoute.threads)
        XCTAssertTrue(list.animated, "opening the list moves")
        XCTAssertTrue(left(list.xs), "from the left: \(list.xs)")

        let chat = try opened("t1")
        XCTAssertTrue(chat.animated, "opening a chat over it moves")
        XCTAssertTrue(right(chat.xs), "from the right: \(chat.xs)")

        // The app's own way back (a notification for the page under it).
        let under = try move({ $0.topViewController }) { _ in app.open(threadId: PersonalRoute.threads) }
        XCTAssertTrue(under.animated, "and so does going back by the path")
        XCTAssertTrue(right(under.xs), "out to the right: \(under.xs)")

        let away = try move({ $0.topViewController }) { $0.popViewController(animated: true) }
        XCTAssertTrue(away.animated)
        XCTAssertTrue(left(away.xs), "the list leaves to the left: \(away.xs)")
        XCTAssertEqual(stacks(window?.rootViewController).first?.viewControllers.count, 1)
    }
}
