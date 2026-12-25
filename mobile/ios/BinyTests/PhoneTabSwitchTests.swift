import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// PM-393: on a phone, switching between the Biny and herdr tabs hands
/// herdr's list back as it was instead of building all of it again each
/// way, and the list still catches up with what changed while it was away.
@MainActor
final class PhoneTabSwitchTests: XCTestCase {
    private func settle(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    /// A phone on both sides, 100 chats and 120 herdr tabs.
    private func withPhone(personal: Bool = false, _ body: @MainActor (PhoneTabsNav, AgentsModel, UIWindow) throws -> Void) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let keys = ["home.personal", "threads.layout", PhoneUse.key, "agents.sortChats", "agents.groupByWorkspace"]
        let saved = keys.map { UserDefaults.standard.object(forKey: $0) }
        defer { for (k, v) in zip(keys, saved) { UserDefaults.standard.set(v, forKey: k) } }
        UserDefaults.standard.set(personal, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        UserDefaults.standard.set(PhoneUse.both.rawValue, forKey: PhoneUse.key)
        let app = AppModel()
        app.devSeedThreads((0..<100).map { i in
            let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60).ISO8601Format()
            return ChatThread(.object(["id": .string("t\(i)"), "title": .string("Chat \(i)"),
                                       "createdAt": .string(at), "updatedAt": .string(at)]))!
        }, workspaces: [], labels: [])
        let snap = DuoSideSwitchCostTests.bigSnapshot(tabs: 120)
        let backend = FakeHerdrBackend(reachable: true, snapshot: snap)
        app.useBackendForTesting(backend)
        let agents = AgentsModel(backend: backend)
        app.devUseAgents(agents, snapshot: snap)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        // Let go of, not only hidden: a list left alive counts its builds too.
        defer { window.isHidden = true; window.rootViewController = nil }
        settle(1.5)
        try body(XCTUnwrap(app.devPhoneTabs, "the phone's tabs"), agents, window)
    }

    /// Biny's home has its composer at the foot and no tab bar: herdr's page
    /// made meanwhile says the bar shows, and it came up over the home.
    func testHerdrsPageMadeAheadLeavesTheHomesFootAlone() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("the tabs' own pages are asked for since iOS 18") }
        try withPhone(personal: true) { tabs, _, window in
        let bar = try XCTUnwrap(HerdrAhead.tabBar(under: window.rootViewController))
        let page = try XCTUnwrap(bar.tabs[1].viewController)
        XCTAssertFalse(page.isViewLoaded, "made before the test could look")
        XCTAssertTrue(bar.isTabBarHidden, "the home has a tab bar by itself")
        XCTAssertTrue(HerdrAhead.make(in: bar))
        for i in 0..<10 { XCTAssertTrue(bar.isTabBarHidden, "the bar came up over the home, look \(i)"); settle(0.1) }
        for _ in 0..<2 {
            tabs.side = .herdr
            settle(0.8)
            XCTAssertFalse(bar.isTabBarHidden, "no way back from herdr's list")
            tabs.side = .biny
            settle(0.8)
            XCTAssertTrue(bar.isTabBarHidden, "the bar stayed over the home")
        }
        }
    }

    func testSwitchingTabsKeepsHerdrsListAndItCatchesUp() throws {
        try withPhone { tabs, agents, window in
        @MainActor func show(_ side: SidebarSide) { tabs.side = side; settle(0.05); window.layoutIfNeeded(); settle(0.7) }
        show(.herdr); show(.biny)

        let idle = BodyStats.agentsListIdle, live = BodyStats.agentsListLive, changed = BodyStats.agentsListChanged
        for _ in 0..<4 { show(.herdr); show(.biny) }
        XCTAssertEqual(BodyStats.agentsListIdle - idle, 0, "leaving herdr's tab built its list again")
        XCTAssertLessThanOrEqual(BodyStats.agentsListLive - live, BodyStats.agentsListChanged - changed + 1,
                                 "coming back to herdr's tab built its list with nothing changed")

        // On screen, a write to a setting that isn't the list's own.
        show(.herdr)
        let still = BodyStats.agentsListLive, moved = BodyStats.agentsListChanged
        for i in 0..<4 { UserDefaults.standard.set(i, forKey: "test.phoneTabs.unrelated"); settle(0.2) }
        UserDefaults.standard.removeObject(forKey: "test.phoneTabs.unrelated")
        settle(0.2)
        XCTAssertLessThanOrEqual(BodyStats.agentsListLive - still, BodyStats.agentsListChanged - moved + 1,
                                 "an unrelated setting built the list on screen again")
        // …and one that is, and herdr itself, still show at once.
        UserDefaults.standard.set(true, forKey: "agents.groupByWorkspace")
        settle(0.3)
        XCTAssertGreaterThan(BodyStats.agentsListLive, still, "a setting changed on screen didn't show")
        let grouped = BodyStats.agentsListLive
        agents.devShow(DuoSideSwitchCostTests.bigSnapshot(tabs: 122))
        settle(0.3)
        XCTAssertGreaterThan(BodyStats.agentsListLive, grouped, "herdr's change didn't show on screen")
        show(.biny)

        // Changed while on Biny's tab: shown as it was, then caught up.
        agents.devShow(DuoSideSwitchCostTests.bigSnapshot(tabs: 121))
        settle(0.3)
        let before = BodyStats.agentsListLive
        show(.herdr)
        settle(0.5)
        XCTAssertGreaterThan(BodyStats.agentsListLive, before, "herdr's list didn't catch up after the switch")

        // So is one of the list's own settings, which no model watches.
        show(.biny)
        UserDefaults.standard.set(AgentSort.allCases.first { $0 != .herdr }!.rawValue, forKey: "agents.sortChats")
        settle(0.3)
        let sorted = BodyStats.agentsListLive
        show(.herdr)
        settle(0.5)
        XCTAssertGreaterThan(BodyStats.agentsListLive, sorted, "a setting changed on Biny's tab left herdr's list as it was")
        }
    }

    /// PM-473: herdr's page is laid out before its tab is first opened: the
    /// first switch finds the list and its rows, and builds neither.
    func testHerdrsPageIsReadyForItsFirstVisit() throws {
        try withPhone { tabs, agents, window in
        let bar = try XCTUnwrap(HerdrAhead.tabBar(under: window.rootViewController))
        guard #available(iOS 18.0, *) else { throw XCTSkip("the tabs' own pages are asked for since iOS 18") }
        let page = try XCTUnwrap(bar.tabs[1].viewController)
        let rows = { @MainActor in Self.all(UICollectionView.self, in: page.view).map(\.visibleCells.count).max() ?? 0 }
        let before = BodyStats.agentsListLive + BodyStats.agentsListIdle
        let foot = bar.tabBar.frame, hidden = bar.tabBar.isHidden, over = bar.view.subviews
        // The page may have come to it by itself meanwhile.
        if !page.isViewLoaded { XCTAssertTrue(HerdrAhead.make(in: bar)) }
        settle(0.5)
        XCTAssertFalse(HerdrAhead.make(in: bar), "made twice")
        XCTAssertGreaterThan(rows(), 3, "laid out with no rows")
        XCTAssertEqual(tabs.side, .biny)
        XCTAssertNil(page.view.window, "left in the window")
        XCTAssertEqual(bar.view.subviews, over)
        XCTAssertEqual(bar.tabBar.frame, foot)
        XCTAssertEqual(bar.tabBar.isHidden, hidden)

        let live = BodyStats.agentsListLive, idle = BodyStats.agentsListIdle
        XCTAssertLessThanOrEqual(live + idle - before, 1, "built more than once ahead")
        tabs.side = .herdr
        settle(0.05)
        window.layoutIfNeeded()
        XCTAssertNotNil(page.view.window)
        XCTAssertGreaterThan(rows(), 3, "the first visit came to an empty list")
        XCTAssertEqual(BodyStats.agentsListLive + BodyStats.agentsListIdle, live + idle, "the first visit built the list")
        // Herdr's own changes reach it as they do any other time.
        settle(0.8)
        let shown = BodyStats.agentsListLive
        agents.devShow(DuoSideSwitchCostTests.bigSnapshot(tabs: 122))
        settle(0.4)
        XCTAssertGreaterThan(BodyStats.agentsListLive, shown, "a list made ahead no longer follows herdr")
        }
    }

    private static func all<V: UIView>(_ kind: V.Type, in view: UIView) -> [V] {
        (view as? V).map { [$0] } ?? view.subviews.flatMap { all(kind, in: $0) }
    }

    /// PM-394: the tab on show is read by the tab bar's own view. Read in
    /// ThreadsView's body (making a binding to it there is enough), each
    /// switch ran that body and built Biny's chat rows again.
    func testSwitchingTabsDoesNotRunThePageUnderThem() throws {
        try withPhone { tabs, _, window in
        @MainActor func show(_ side: SidebarSide) { tabs.side = side; settle(0.05); window.layoutIfNeeded(); settle(0.7) }
        show(.herdr); show(.biny)
        let before = BodyStats.threadsPage
        for _ in 0..<4 { show(.herdr); show(.biny) }
        XCTAssertLessThanOrEqual(BodyStats.threadsPage - before, 1, "a tab switch ran ThreadsView's body")
        tabs.side = .herdr
        settle(0.5)
        let opened = BodyStats.threadsPage
        for i in 0..<4 { tabs.herdrPath = [AgentRoute.pane("p\(i * 3)")]; settle(0.8); tabs.herdrPath = []; settle(0.8) }
        XCTAssertLessThanOrEqual(BodyStats.threadsPage - opened, 1, "opening an agent's chat ran ThreadsView's body")
        }
    }

    /// Opening an agent's chat and going back changes nothing in the list
    /// under it: it isn't built again, as it slides back or once it has.
    func testOpeningAnAgentKeepsHerdrsList() throws {
        try withPhone { tabs, agents, window in
        @MainActor func go(_ path: [String]) { tabs.herdrPath = path; settle(0.05); window.layoutIfNeeded(); settle(0.8) }
        tabs.side = .herdr
        settle(1)
        go([AgentRoute.pane("p0")]); go([])

        let idle = BodyStats.agentsListIdle, live = BodyStats.agentsListLive, changed = BodyStats.agentsListChanged
        for i in 0..<4 { go([AgentRoute.pane("p\(i * 3)")]); go([]) }
        XCTAssertEqual(BodyStats.agentsListIdle - idle, 0)
        XCTAssertLessThanOrEqual(BodyStats.agentsListLive - live, BodyStats.agentsListChanged - changed + 1,
                                 "going back from an agent's chat built the list with nothing changed")

        // Changed under the chat: caught up once back.
        go([AgentRoute.pane("p0")])
        agents.devShow(DuoSideSwitchCostTests.bigSnapshot(tabs: 121))
        settle(0.3)
        let before = BodyStats.agentsListLive
        go([])
        settle(0.3)
        XCTAssertGreaterThan(BodyStats.agentsListLive, before, "herdr's list didn't catch up after the chat")
        }
    }
}
