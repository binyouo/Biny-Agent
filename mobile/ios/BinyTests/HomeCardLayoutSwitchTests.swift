import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Recents, Projects and GTD are lists of different styles, so switching
/// swaps the whole list. The card on top (Biny, Bots, Rooms) is in all of
/// them and has to look as if it never left: at the same height, and with
/// her face still up rather than loading again.
@MainActor
final class HomeCardLayoutSwitchTests: XCTestCase {
    private func settle(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func all<V: UIView>(_ type: V.Type, in view: UIView) -> [V] {
        (view as? V).map { [$0] } ?? [] + view.subviews.flatMap { all(type, in: $0) }
    }

    private func withHome(_ body: @MainActor (UIWindow) throws -> Void) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let keys = ["home.personal", "threads.layout", PhoneUse.key, BotsSidebar.key]
        let saved = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer { for (k, v) in zip(keys, saved) { UserDefaults.standard.set(v, forKey: k) } }
        // Beside a page the card starts with Biny; on a phone, whose home
        // is hers, with the Bots header.
        let wide = OrientationLock.isDuo || UIDevice.current.userInterfaceIdiom == .pad
        UserDefaults.standard.set(wide, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        UserDefaults.standard.removeObject(forKey: PhoneUse.key)
        UserDefaults.standard.removeObject(forKey: BotsSidebar.key)
        let app = AppModel()
        app.devSeedThreads((0..<30).compactMap { i in
            let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60).ISO8601Format()
            var t: [String: JSONValue] = ["id": .string("t\(i)"), "title": .string("Chat \(i)"),
                                          "createdAt": .string(at), "updatedAt": .string(at)]
            if i % 3 != 0 { t["workspaceId"] = .string("w\(i % 3)") }
            return ChatThread(.object(t))
        }, workspaces: [["id": "w1", "name": "biny", "path": "/Users/me/biny", "threadCount": 10],
                        // Two projects: with more than one there is a filter
                        // to place, which must not push the card down.
                        ["id": "w2", "name": "website", "path": "/Users/me/website", "threadCount": 10]].compactMap(Workspace.init), labels: [])
        let bots: [JSONValue] = [
            ["id": "biny", "slug": "biny", "name": "Biny", "isDefault": true, "enabled": true],
            ["id": "designer", "slug": "designer", "name": "Designer", "color": "#8b5cf6", "enabled": true, "dmThreadId": "t2"],
        ]
        let room: JSONValue = ["threadId": "t3", "title": "Design room", "mode": "group",
                               "members": [["botId": "designer", "slug": "designer", "name": "Designer", "color": "#8b5cf6"]]]
        app.bots.devSeed(bots.compactMap(BotProfile.init), rooms: [room].compactMap(BotRoom.init))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        settle(2)
        try body(window)
    }

    /// The top of the card: its first row carries the list's pull probe.
    private func cardTop(_ window: UIWindow) -> CGRect? {
        all(ScrollViewFinder.Probe.self, in: window)
            .filter { $0.window != nil && $0.bounds.height > 20 }
            .map { $0.convert($0.bounds, to: window) }
            .min { $0.minY < $1.minY }
    }

    /// The list row the card's top is in: it cuts off what reaches past it.
    private func topRow(_ window: UIWindow) -> CGRect? {
        all(ScrollViewFinder.Probe.self, in: window)
            .filter { $0.window != nil && $0.bounds.height > 20 }
            .min { $0.convert($0.bounds, to: window).minY < $1.convert($1.bounds, to: window).minY }
            .flatMap { probe in sequence(first: probe as UIView, next: \.superview).first { $0 is UICollectionViewCell } }
            .map { $0.convert($0.bounds, to: window) }
    }

    /// A picked row's highlight reaches past its content on both sides. In
    /// Projects the row ended where the content did, and the highlight came
    /// out cut off square.
    func testThePickedHighlightHasRoomInEveryLayout() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("sections can't be widened before iOS 26") }
        try withHome { window in
            for layout in ["recents", "projects", "gtd"] {
                UserDefaults.standard.set(layout, forKey: "threads.layout")
                settle(1)
                let content = try XCTUnwrap(cardTop(window)), row = try XCTUnwrap(topRow(window))
                print("HOMECARD row \(layout) \(row) content \(content)")
                XCTAssertLessThanOrEqual(row.minX, content.minX - TopHubStyle.highlightOutset + 0.5, "cut off at the left on \(layout)")
                XCTAssertGreaterThanOrEqual(row.maxX, content.maxX + TopHubStyle.highlightOutset - 0.5, "cut off at the right on \(layout)")
            }
        }
    }

    private static let round = ["projects", "gtd", "recents", "gtd", "projects", "recents"]

    func testTheTopCardStaysWhereItIsAcrossLayouts() throws {
        try withHome { window in
            let start = try XCTUnwrap(cardTop(window), "no card on top of the list")
            print("HOMECARD recents \(start) window \(window.bounds)")
            for layout in Self.round {
                UserDefaults.standard.set(layout, forKey: "threads.layout")
                settle(1)
                let now = try XCTUnwrap(cardTop(window), "no card on top of \(layout)")
                print("HOMECARD \(layout) \(now)")
                XCTAssertEqual(now.minY, start.minY, accuracy: 0.5, "the card moved up or down on \(layout)")
                XCTAssertEqual(now.minX, start.minX, accuracy: 0.5, "the card moved sideways on \(layout)")
                XCTAssertEqual(now.width, start.width, accuracy: 0.5, "the card changed width on \(layout)")
            }
        }
    }

    func testHerFaceIsTheSamePageAcrossLayouts() throws {
        try XCTSkipUnless(OrientationLock.isDuo || UIDevice.current.userInterfaceIdiom == .pad, "Biny's row is beside a page only")
        try withHome { window in
            @MainActor func face() -> MascotWebView? { all(MascotWebView.self, in: window).first { $0.bounds.width < 50 } }
            let start = try XCTUnwrap(face(), "her face isn't on the card")
            for layout in Self.round {
                UserDefaults.standard.set(layout, forKey: "threads.layout")
                settle(1)
                let now = try XCTUnwrap(face(), "her disc is empty on \(layout)")
                XCTAssertTrue(now === start, "her page was loaded again on \(layout)")
                XCTAssertEqual(now.frame, now.superview?.bounds, "her page doesn't fill its place on \(layout)")
            }
        }
    }
}
