import SwiftUI
import UIKit
import XCTest
@testable import Biny

@MainActor
final class IPadScrollTests: XCTestCase {
    private static var apps: [AppModel] = []
    private func makeApp() -> AppModel {
        let app = AppModel()
        Self.apps.append(app)
        return app
    }

    private func spin(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    func testScrollDragPhaseHandlesDiscreteMouseWheel() {
        guard #available(iOS 18, *) else { return }
        XCTAssertEqual(ScrollDragPhase.transition(old: .idle, new: .interacting), true)
        XCTAssertEqual(ScrollDragPhase.transition(old: .tracking, new: .interacting), true)
        // iPad mouse scroll wheel can enter .decelerating without .interacting.
        XCTAssertEqual(ScrollDragPhase.transition(old: .idle, new: .decelerating), true)
        XCTAssertEqual(ScrollDragPhase.transition(old: .tracking, new: .decelerating), true)
        // Transitioning out of .interacting or programmatic .animating must not re-fire start.
        XCTAssertNil(ScrollDragPhase.transition(old: .interacting, new: .decelerating))
        XCTAssertNil(ScrollDragPhase.transition(old: .animating, new: .decelerating))
        XCTAssertNil(ScrollDragPhase.transition(old: .idle, new: .animating))
        // Coming to rest after user scroll or wheel deceleration reports false.
        XCTAssertEqual(ScrollDragPhase.transition(old: .interacting, new: .idle), false)
        XCTAssertEqual(ScrollDragPhase.transition(old: .decelerating, new: .idle), false)
        XCTAssertNil(ScrollDragPhase.transition(old: .animating, new: .idle))
    }

    func testTerminalWheelAccumulatorStepsAndDirection() {
        var acc = TerminalWheelAccumulator()
        XCTAssertNil(acc.consume(deltaY: 10, step: 24))
        let up = acc.consume(deltaY: 16, step: 24)
        XCTAssertEqual(up?.up, true)
        XCTAssertEqual(up?.turns, 1)
        XCTAssertEqual(acc.carry, 2, accuracy: 0.001)

        let down = acc.consume(deltaY: -52, step: 24)
        XCTAssertEqual(down?.up, false)
        XCTAssertEqual(down?.turns, 2)
        XCTAssertEqual(acc.carry, -2, accuracy: 0.001)

        acc.reset()
        XCTAssertEqual(acc.carry, 0)
    }

    func testAgentScreenIndirectWheelAttachesToScrollView() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }

        @MainActor final class StateBox: ObservableObject {
            @Published var active = true
        }
        struct Host: View {
            @ObservedObject var box: StateBox
            var body: some View {
                ScrollView {
                    Color.clear.frame(width: 400, height: 1200)
                        .background {
                            AgentScreenIndirectWheel(active: box.active, step: 24) { _, _ in }
                                .frame(width: 0, height: 0)
                                .allowsHitTesting(false)
                        }
                }
            }
        }

        let box = StateBox()
        window.rootViewController = UIHostingController(rootView: Host(box: box))
        window.makeKeyAndVisible()
        spin(0.3)

        let scroll = try XCTUnwrap(Self.scrollViews(in: window).first)
        let indirect = try XCTUnwrap(scroll.gestureRecognizers?.compactMap { $0 as? UIPanGestureRecognizer }.first {
            $0 !== scroll.panGestureRecognizer && $0.allowedScrollTypesMask == .all && $0.allowedTouchTypes.isEmpty
        }, "expected indirect wheel UIPanGestureRecognizer attached to ScrollView")
        XCTAssertTrue(indirect.isEnabled)

        box.active = false
        spin(0.2)
        XCTAssertFalse(indirect.isEnabled)

        window.rootViewController = UIViewController()
        spin(0.2)
        XCTAssertNil(indirect.view, "indirect wheel recognizer should detach on teardown")
    }

    func testTerminalHostViewHasIndirectWheelRecognizer() {
        let host = TerminalHostView(cols: 80, rows: 24)
        let term = host.terminal
        let g = term.indirectWheelPan
        XCTAssertTrue(g.view === term)
        XCTAssertEqual(g.allowedScrollTypesMask, .all)
        XCTAssertTrue(g.allowedTouchTypes.isEmpty)
        XCTAssertFalse(term.swipeIsWheel)
        XCTAssertFalse(term.gestureRecognizerShouldBegin(g))

        // Entering alternate screen (full-screen TUI) arms indirect trackpad/mouse wheel.
        term.mirrorFeed("\u{1b}[?1049h")
        XCTAssertTrue(term.swipeIsWheel)
        XCTAssertTrue(term.gestureRecognizerShouldBegin(g))
    }

    func testBoardsLandscapeColumnsStayVerticallyScrollable() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }

        let app = makeApp()
        window.rootViewController = UIHostingController(rootView:
            DevBoardSurface()
                .frame(width: 1376, height: 1032)
                .environment(app)
        )
        window.makeKeyAndVisible()
        spin(1.2)

        let scrolls = Self.scrollViews(in: window)
        // Column scroll views are tall narrow vertical scroll views inside the horizontal board.
        let columnScrolls = scrolls.filter { $0.bounds.height > 400 && $0.bounds.width < 320 && !($0 is UICollectionView) }
        XCTAssertEqual(columnScrolls.count, 4, "expected 4 iPad board columns")
        for col in columnScrolls {
            XCTAssertTrue(col.isScrollEnabled, "board column vertical scrolling must stay enabled")
            XCTAssertTrue(col.panGestureRecognizer.isEnabled)
            XCTAssertEqual(col.panGestureRecognizer.allowedScrollTypesMask, .all)
        }
    }

    func testSplitViewChatAndSidebarScrollViewsEnabled() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }

        let app = makeApp()
        let tid = "ipad-split-scroll-probe"
        let model = app.threadModel(for: tid)
        let body = String(repeating: "Long paragraph for iPad split view scrolling regression test. ", count: 6)
        for i in 0..<80 {
            let json: JSONValue = .object(["type": .string("message_added"), "data": .object([
                "id": .string("m\(i)"),
                "message": .object(["role": .string(i % 2 == 0 ? "user" : "assistant"),
                                    "parts": .array([.object(["type": .string("text"), "text": .string("\(i) " + body)])])]),
            ])])
            model.handle(try XCTUnwrap(ThreadEvent(json)))
        }
        window.rootViewController = UIHostingController(rootView:
            NavigationSplitView {
                List(0..<40, id: \.self) { Text("Thread \($0)") }
            } detail: {
                ChatView(model: model)
            }
            .navigationSplitViewStyle(.balanced)
            .environment(app)
        )
        window.makeKeyAndVisible()
        spin(1.0)

        let scrolls = Self.scrollViews(in: window)
        let chat = try XCTUnwrap(
            scrolls.first(where: { $0 is ChatListCollectionView })
                ?? scrolls.filter { !($0 is UICollectionView) && !($0 is UITextView) }.max(by: { $0.contentSize.height < $1.contentSize.height })
        )
        XCTAssertTrue(chat.isScrollEnabled)
        XCTAssertTrue(chat.panGestureRecognizer.isEnabled)
        XCTAssertEqual(chat.panGestureRecognizer.allowedScrollTypesMask, .all)
        let maxY = chat.contentSize.height - chat.bounds.height + chat.adjustedContentInset.bottom
        XCTAssertGreaterThan(maxY, 1500)

        let targetY = max(0, maxY - chat.bounds.height * 2).rounded()
        chat.setContentOffset(CGPoint(x: 0, y: targetY), animated: false)
        spin(0.4)
        XCTAssertLessThan(chat.contentOffset.y, maxY - chat.bounds.height, "iPad ChatView must scroll up and stay up")
    }

    private static func scrollViews(in root: UIView) -> [UIScrollView] {
        var out: [UIScrollView] = []
        func walk(_ v: UIView) {
            if let s = v as? UIScrollView, !s.isHidden, s.alpha > 0.01 { out.append(s) }
            for sub in v.subviews { walk(sub) }
        }
        walk(root)
        return out
    }
}
