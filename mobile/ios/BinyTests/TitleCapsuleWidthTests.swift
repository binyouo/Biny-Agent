import SwiftUI
import UIKit
import XCTest
@testable import Biny

@Observable
@MainActor
private final class CapsuleBarBox {
    var title = "x11screen capture on linux"
    var status: AgentStatus = .working
    var fixed = false
    var trailing = true
    var useMenuButton = true
    var maxWidth: CGFloat = 334
}

private struct CapsuleBarPage: View {
    var box: CapsuleBarBox

    var body: some View {
        Color.black
            .navigationTitle(box.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if #available(iOS 26.0, *) {
                    ToolbarItem(placement: .principal) { principal }
                        .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .principal) { principal }
                }
                if box.trailing {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button("Find", systemImage: "magnifyingglass") {}
                        Button("Apps", systemImage: "square.grid.2x2") {}
                        Button("More", systemImage: "ellipsis") {}
                    }
                    if #available(iOS 26.0, *) {
                        ToolbarSpacer(.fixed, placement: .topBarTrailing)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Term", systemImage: "terminal") {}
                    }
                }
            }
    }

    @ViewBuilder
    private var principal: some View {
        let cap = TitleCapsule(title: box.title, chevron: box.useMenuButton, maxWidth: box.maxWidth) {
            TitleToken(text: box.status.label) { AgentStatusDot(status: box.status) }
                .layoutPriority(1)
            TitleToken("biny", systemImage: "folder.fill")
            AgentGlyph(agent: "pi")
        }
        HorizontalFixed(on: box.fixed) {
            if box.useMenuButton {
                CapsuleMenuButton(
                    label: cap,
                    name: box.title,
                    menu: { UIMenu(children: [UIAction(title: "Restart") { _ in }]) }
                )
                .accessibilityIdentifier("agentTitleMenu")
            } else {
                cap
            }
        }
    }
}

/// Regression tests for the title capsule getting stuck narrow (~69–89pt) in
/// iOS 26/27's navigation bar or inside `CapsuleMenuButton`'s nested hosting
/// controller, then suddenly snapping wide on a later unrelated update.
@MainActor
final class TitleCapsuleWidthTests: XCTestCase {
    private func findMenuButton(in root: UIView) -> UIButton? {
        if let button = root as? UIButton, button.showsMenuAsPrimaryAction { return button }
        for sub in root.subviews {
            if let found = findMenuButton(in: sub) { return found }
        }
        return nil
    }

    private func sampleCapsule(title: String, maxWidth: CGFloat = 334) -> some View {
        TitleCapsule(title: title, chevron: true, maxWidth: maxWidth) {
            TitleToken(text: AgentStatus.working.label) { AgentStatusDot(status: .working) }
                .layoutPriority(1)
            TitleToken("biny", systemImage: "folder.fill")
            AgentGlyph(agent: "pi")
        }
    }

    /// Laying `CapsuleMenuButton.Button` out at a narrow width (69pt) must not
    /// poison `intrinsicContentSize` down to 69pt, and `sizeThatFits(_:)` must
    /// measure the hosted label rather than falling back to UIButton's 30x34.
    func testCapsuleMenuButtonIntrinsicSizeSurvivesNarrowLayout() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .free)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 200)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        let button = CapsuleMenuButton.Button(label: sampleCapsule(title: "x11screen capture on linux"))
        let natural = button.intrinsicContentSize
        XCTAssertGreaterThan(natural.width, 160)

        let holder = UIView(frame: CGRect(x: 0, y: 0, width: 69, height: 44))
        button.frame = holder.bounds
        holder.addSubview(button)
        window.addSubview(holder)
        holder.layoutIfNeeded()

        XCTAssertEqual(button.intrinsicContentSize.width, natural.width, accuracy: 1)
        XCTAssertEqual(button.sizeThatFits(.zero).width, natural.width, accuracy: 1)
        XCTAssertLessThanOrEqual(button.sizeThatFits(CGSize(width: 90, height: 44)).width, 90.5)
    }

    /// When `TitleCapsule`'s internal `@State room` changes from unmeasured/clipped
    /// to `.free` inside `CapsuleMenuButton`'s nested `UIHostingController`, the
    /// button must resize to the full width and 44pt height without waiting for
    /// an external `updateUIView`.
    func testCapsuleMenuButtonGrowsWhenInternalSlotRoomBecomesFree() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .clipped(26))

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 466, height: 678)
        let box = CapsuleBarBox()
        box.title = "x1"
        box.fixed = true
        box.trailing = false
        let nav = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = nav
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        nav.pushViewController(UIHostingController(rootView: CapsuleBarPage(box: box)), animated: false)
        spin(0.5)

        let button = try XCTUnwrap(findMenuButton(in: window))
        XCTAssertGreaterThan(button.bounds.width, 110, "capsule stayed stuck at narrow meta-less width: \(button.bounds.size)")
        XCTAssertEqual(button.bounds.height, TitleCapsule<EmptyView>.height, accuracy: 1)
    }

    /// Flipping `HorizontalFixed.on` must keep the same `CapsuleMenuButton.Button`
    /// instance rather than tearing it down and recreating it.
    func testHorizontalFixedPreservesMenuButtonIdentity() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .free)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 678)
        let box = CapsuleBarBox()
        box.fixed = false
        let nav = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = nav
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        nav.pushViewController(UIHostingController(rootView: CapsuleBarPage(box: box)), animated: false)
        spin(0.25)
        let before = try XCTUnwrap(findMenuButton(in: window))

        box.fixed = true
        spin(0.25)
        let after = try XCTUnwrap(findMenuButton(in: window))
        XCTAssertTrue(before === after, "HorizontalFixed rebuilt CapsuleMenuButton when toggling on")
        XCTAssertGreaterThan(after.bounds.width, 180)
    }

    /// After a navigation bar lays out narrow, widening the bar (or removing
    /// trailing items) must widen `navigationItem.titleView` and restore full
    /// edge-to-edge tap hit-testing without requiring a title text change.
    func testStuckNarrowTitleViewHealsWhenBarWidensAndShrinksAgain() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .free)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let onRail = window.safeAreaInsets.right > 40 && window.safeAreaInsets.left < 1
        let narrowWidth: CGFloat = onRail ? 205 : 390
        let wideWidth: CGFloat = onRail ? 466 : 600

        for useMenuButton in [true, false] {
            let box = CapsuleBarBox()
            box.fixed = false
            box.trailing = true
            box.useMenuButton = useMenuButton
            window.frame = CGRect(x: 0, y: 0, width: narrowWidth, height: 678)
            let nav = UINavigationController(rootViewController: UIViewController())
            window.rootViewController = nav
            window.layoutIfNeeded()

            nav.pushViewController(UIHostingController(rootView: CapsuleBarPage(box: box)), animated: false)
            spin(0.3)
            let tv = try XCTUnwrap(nav.navigationBar.topItem?.titleView, "missing titleView (menu=\(useMenuButton))")
            XCTAssertLessThan(tv.bounds.width, 120, "expected narrow initial slot at \(narrowWidth)pt")

            // Widen without changing `box.title`.
            window.frame = CGRect(x: 0, y: 0, width: wideWidth, height: 678)
            window.layoutIfNeeded()
            spin(0.35)
            XCTAssertGreaterThan(tv.bounds.width, 180, "titleView stayed stuck narrow at \(tv.bounds.width)pt (menu=\(useMenuButton))")

            if useMenuButton, let button = findMenuButton(in: window) {
                XCTAssertGreaterThan(button.bounds.width, 180)
                let rect = button.convert(button.bounds, to: window)
                XCTAssertTrue(window.hitTest(CGPoint(x: rect.minX + 8, y: rect.midY), with: nil) === button,
                              "leading edge of healed capsule missed hit-testing")
                XCTAssertTrue(window.hitTest(CGPoint(x: rect.maxX - 8, y: rect.midY), with: nil) === button,
                              "trailing edge of healed capsule missed hit-testing")
            }

            // Shrinking back and widening a second time must still heal.
            window.frame = CGRect(x: 0, y: 0, width: narrowWidth, height: 678)
            window.layoutIfNeeded()
            spin(0.25)
            XCTAssertLessThan(tv.bounds.width, 120, "titleView failed to shrink back (menu=\(useMenuButton))")

            window.frame = CGRect(x: 0, y: 0, width: wideWidth, height: 678)
            window.layoutIfNeeded()
            spin(0.35)
            XCTAssertGreaterThan(tv.bounds.width, 180, "titleView failed to re-heal on second widen (menu=\(useMenuButton))")
        }
    }

    /// Flipping `fixed` on after an initial narrow slot and widening the bar
    /// must also widen `navigationItem.titleView` itself so taps near the
    /// capsule's leading and trailing edges still land on the menu button.
    func testFixedSizeCapsuleHealsStuckTitleViewHitArea() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .free)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let onRail = window.safeAreaInsets.right > 40 && window.safeAreaInsets.left < 1
        let narrowWidth: CGFloat = onRail ? 205 : 390
        let wideWidth: CGFloat = onRail ? 466 : 600

        let box = CapsuleBarBox()
        box.fixed = false
        box.trailing = true
        window.frame = CGRect(x: 0, y: 0, width: narrowWidth, height: 678)
        let nav = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = nav
        nav.pushViewController(UIHostingController(rootView: CapsuleBarPage(box: box)), animated: false)
        spin(0.3)

        let tv = try XCTUnwrap(nav.navigationBar.topItem?.titleView)
        let button = try XCTUnwrap(findMenuButton(in: window))
        XCTAssertLessThan(tv.bounds.width, 120)

        box.fixed = true
        window.frame = CGRect(x: 0, y: 0, width: wideWidth, height: 678)
        window.layoutIfNeeded()
        spin(0.35)

        XCTAssertGreaterThan(button.bounds.width, 180)
        XCTAssertGreaterThan(tv.bounds.width, 180, "titleView stayed narrow behind fixed-size capsule: \(tv.bounds.width)pt")
        let rect = button.convert(button.bounds, to: window)
        XCTAssertTrue(window.hitTest(CGPoint(x: rect.minX + 8, y: rect.midY), with: nil) === button)
        XCTAssertTrue(window.hitTest(CGPoint(x: rect.maxX - 8, y: rect.midY), with: nil) === button)
    }

    /// Removing trailing items on a horizontal bar (same bar width) must also
    /// widen a titleView that was stuck narrow from the flanked layout.
    func testRemovingTrailingItemsHealsStuckTitleViewWithoutBarResize() throws {
        let saved = SlotRoom.last
        defer { SlotRoom.last = saved }
        SlotRoom.last = SlotRoom(kind: .free)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        try XCTSkipIf(window.safeAreaInsets.right > 40 && window.safeAreaInsets.left < 1, "horizontal bar check")

        let box = CapsuleBarBox()
        box.fixed = false
        box.trailing = true
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 678)
        let nav = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = nav
        nav.pushViewController(UIHostingController(rootView: CapsuleBarPage(box: box)), animated: false)
        spin(0.3)

        let tv = try XCTUnwrap(nav.navigationBar.topItem?.titleView)
        XCTAssertLessThan(tv.bounds.width, 120)

        box.trailing = false
        spin(0.35)
        XCTAssertGreaterThan(tv.bounds.width, 180, "titleView stayed narrow after trailing buttons cleared: \(tv.bounds.width)pt")
    }

    private func spin(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }
}
