import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// PM-398: a bar's menu on a phone makes its rows as it opens. SwiftUI's own
/// made them all, closed, on every push and back.
@MainActor
final class BarMenuTests: XCTestCase {
    private func settle(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    @Observable final class Nav { var path: [Int] = []; var tick = 0 }
    final class Count { var made = 0 }

    private struct Page: View {
        @Bindable var nav: Nav
        let count: Count
        var body: some View {
            NavigationStack(path: $nav.path) {
                List { Text("Row \(nav.tick)") }
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            BarMenu(label: "More", symbol: "ellipsis", identifier: "barMenuTest") {
                                count.made += 1
                                return [AttachMenuItem(title: "Tick \(nav.tick)")]
                            }
                        }
                    }
                    .navigationDestination(for: Int.self) { Text("Page \($0)") }
            }
        }
    }

    private func button(in view: UIView) -> LazyMenuButton.Host? {
        if let b = view as? LazyMenuButton.Host { return b }
        for v in view.subviews { if let b = button(in: v) { return b } }
        return nil
    }

    func testRowsWaitForTheMenuToOpen() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let nav = Nav(), count = Count()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Page(nav: nav, count: count))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        settle(0.5)
        let b = try XCTUnwrap(button(in: window), "the bar's button")
        XCTAssertEqual(b.accessibilityLabel, "More")
        XCTAssertEqual(b.accessibilityIdentifier, "barMenuTest")
        XCTAssertTrue(b.showsMenuAsPrimaryAction)
        for _ in 0..<2 { nav.path = [1]; settle(0.8); nav.path = []; settle(0.8) }
        nav.tick = 7
        settle(0.3)
        XCTAssertEqual(count.made, 0, "a closed menu made its rows")
        // Opened, they are the current ones.
        let opening = try XCTUnwrap(b.interactions.compactMap { $0 as? UIContextMenuInteraction }.first, "the button's menu")
        XCTAssertNotNil(b.contextMenuInteraction(opening, configurationForMenuAtLocation: .zero))
        XCTAssertEqual(b.menu?.children.map(\.title), ["Tick 7"])
        XCTAssertEqual(count.made, 1)
    }

    func testRowsKeepTheirGroupsTicksAndColours() throws {
        let tint = UIColor.systemTeal
        let rows = AttachMenuButton.MenuAnchor.elements([
            AttachMenuItem(title: "Claude Code", image: "sparkle", groupTitle: "New Tab"),
            AttachMenuItem(title: "Style", image: "square", startsGroup: true, children: [
                AttachMenuItem(title: "Chips", checked: true), AttachMenuItem(title: "Cards"),
            ]),
            AttachMenuItem(title: "Close", image: "xmark", destructive: true, startsGroup: true),
        ], tint: tint)
        let groups = rows.compactMap { $0 as? UIMenu }
        XCTAssertEqual(groups.map(\.title), ["New Tab", "", ""])
        XCTAssertTrue(groups.allSatisfy { $0.options.contains(.displayInline) })
        let claude = try XCTUnwrap(groups[0].children.first as? UIAction)
        XCTAssertEqual(claude.image?.renderingMode, .alwaysOriginal, "the symbol keeps the app's colour")
        let style = try XCTUnwrap(groups[1].children.first as? UIMenu)
        XCTAssertTrue(style.options.contains(.singleSelection))
        XCTAssertEqual(style.children.compactMap { ($0 as? UIAction)?.state }, [.on, .off])
        let close = try XCTUnwrap(groups[2].children.first as? UIAction)
        XCTAssertTrue(close.attributes.contains(.destructive))
        XCTAssertNotEqual(close.image?.renderingMode, .alwaysOriginal, "red comes from the menu")
    }

    /// A Duo's rail and an iPad draw the same rows in SwiftUI's menu.
    func testSwiftUIsMenuHasTheSameGroups() {
        let items = [AttachMenuItem(title: "a", startsGroup: true), AttachMenuItem(title: "b"),
                     AttachMenuItem(title: "c", startsGroup: true)]
        XCTAssertEqual(MenuRows.groups(items).map { $0.map(\.title) }, [["a", "b"], ["c"]])
    }
}
