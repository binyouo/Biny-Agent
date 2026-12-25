import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// PM-423: an agent's page asked for as the app starts (its notification, a
/// shortcut, another computer picked) opens, though the computer has yet to
/// say whether it has herdr.
@MainActor
final class AgentPageAtLaunchTests: XCTestCase {
    private func settle(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func tabBar(_ c: UIViewController?) -> UITabBarController? {
        guard let c else { return nil }
        return c as? UITabBarController ?? c.children.lazy.compactMap { self.tabBar($0) }.first
    }

    /// When the page is asked for: before the first frame, right after it,
    /// or a few turns later.
    private enum When: CaseIterable { case before, atOnce, soon }

    /// Starts on a phone with `kept` as what this computer last showed,
    /// `page` asked for `when`, and herdr answering a second in.
    private func start(kept: PhoneUse?, home: Bool, page: String?, when: When = .before,
                       then: (PhoneTabsNav, UITabBarController, String) throws -> Void) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let keys = ["home.personal", PhoneUse.key, LaunchPage.key, MacScope.active(PhoneUse.shownKey)]
        let saved = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer { for (k, v) in zip(keys, saved) { UserDefaults.standard.set(v, forKey: k) } }
        UserDefaults.standard.set(home, forKey: "home.personal")
        UserDefaults.standard.set((kept == .herdr ? PhoneUse.herdr : .both).rawValue, forKey: PhoneUse.key)
        UserDefaults.standard.set(LaunchPage.home.rawValue, forKey: LaunchPage.key)
        UserDefaults.standard.set(kept?.rawValue, forKey: MacScope.active(PhoneUse.shownKey))
        let app = AppModel()
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 12)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        app.useBackendForTesting(backend)
        if when == .before { app.requestedThreadId = page }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        if when == .soon { for _ in 0..<3 { RunLoop.main.run(mode: .default, before: Date()) } }
        if when != .before { app.requestedThreadId = page }
        settle(1)
        let tabs = try XCTUnwrap(app.devPhoneTabs, "the phone's tabs")
        let what = "kept \(kept?.rawValue ?? "nothing"), home \(home), asked \(when)"
        let bar = try XCTUnwrap(tabBar(window.rootViewController), "no tab bar, \(what)")
        try then(tabs, bar, what + ", before herdr answered")
        app.devUseAgents(AgentsModel(backend: backend), snapshot: snap)
        settle(1.5)
        try then(tabs, bar, what + ", after")
        app.agents?.stop()
    }

    func testAnAgentsNotificationOpensItsPage() throws {
        let pane = AgentRoute.pane("p3")
        for home in [true, false] {
            for kept in [nil, PhoneUse.biny, .both, .herdr] {
                for when in When.allCases {
                    try start(kept: kept, home: home, page: pane, when: when) { tabs, bar, what in
                        XCTAssertEqual(tabs.side, .herdr, what)
                        XCTAssertEqual(tabs.herdrPath, [pane], what)
                        // Biny's tab is not there with herdr only.
                        XCTAssertEqual(bar.selectedIndex, kept == .herdr ? 0 : 1, "the tab on show, \(what)")
                    }
                }
            }
        }
    }

    /// Nothing asked: Biny's home, whatever is learned later.
    func testAPlainLaunchStaysOnBiny() throws {
        for kept in [nil, PhoneUse.biny, .both] {
            try start(kept: kept, home: true, page: nil) { tabs, bar, what in
                XCTAssertEqual(tabs.side, .biny, what)
                XCTAssertEqual(bar.selectedIndex, 0, what)
            }
        }
    }
}
