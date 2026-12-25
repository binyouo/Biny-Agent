import SwiftUI
import UIKit

/// Biny | herdr | Remote Desktop as the system's own tab bar: a phone's
/// floating glass bar at the foot, a Duo's glass rail down the right edge
/// (as X has it, its buttons above the tabs). The press's liquid lens, the
/// tint following the finger and the labels a Duo's rail shows while held
/// are the system tab bar's; a drawn switch never had them.
/// Remote Desktop is an action, not a page: picking it opens the computer
/// and the tab picked before stays picked.
struct SideTabs<Biny: View, Herdr: View>: View {
    @Binding var side: SidebarSide
    var biny = true
    var herdr = true
    /// The computer has a screen to show (AppModel.hasScreen).
    var desktop = true
    let screen: () -> Void
    /// The pages as built by the caller, kept as values: the bar's pick
    /// changing runs this body only, not the caller's (Biny's whole chat
    /// list) nor the pages again (PM-393).
    let binyPage: Biny
    let herdrPage: Herdr
    /// The tab bar's own pick. Remote Desktop taken here and handed back
    /// the next turn: a binding that only refused it left the bar on it,
    /// over an empty page.
    @State private var shown: SidebarSide?

    init(side: Binding<SidebarSide>, biny: Bool = true, herdr: Bool = true, desktop: Bool = true, screen: @escaping () -> Void,
         @ViewBuilder binyPage: () -> Biny, @ViewBuilder herdrPage: () -> Herdr) {
        _side = side
        self.biny = biny
        self.herdr = herdr
        self.desktop = desktop
        self.screen = screen
        self.binyPage = binyPage()
        self.herdrPage = herdrPage()
    }

    var body: some View {
        // Read here, in this body: the side may live in an observable
        // object, and a read only inside the selection's getter (run by the
        // tab bar) is not this body's, so a switch would not redraw it.
        let current = shown ?? side
        TabView(selection: Binding(get: { current }, set: { pick in
            if pick == .screen {
                shown = .screen
                screen()
                Task { @MainActor in shown = nil }
            } else if pick != side {
                side = pick
            }
        })) {
            if biny {
                binyPage
                    .tabItem { Label { Text(verbatim: "Biny") } icon: { Image(systemName: "bubble.left.and.bubble.right") } }
                    .tag(SidebarSide.biny)
            }
            if herdr {
                herdrPage
                    .tabItem { Label { Text(verbatim: "herdr") } icon: { Image("HerdrMark") } }
                    .tag(SidebarSide.herdr)
            }
            if desktop {
                Color.clear
                    .tabItem { Label("Remote Desktop", systemImage: "display") }
                    .tag(SidebarSide.screen)
            }
        }
    }
}

/// A phone's tabs. Takes the object, not a binding to its side: making a
/// binding (`$tabs.side`, `Binding(get:set:)`) reads the value there and
/// then, so one made in ThreadsView's body ran that body, and with it every
/// chat row, on each switch (PM-394).
struct PhoneSideTabs<Biny: View, Herdr: View>: View {
    @AppEnvironment private var app
    @Bindable var nav: PhoneTabsNav
    let biny: Bool
    let herdr: Bool
    /// The computer has yet to say whether it has herdr. A page asked for
    /// there meanwhile has its tab: without it the app stayed on Biny's
    /// home, and the page an agent's notification opens was lost (PM-423).
    let herdrUnknown: Bool
    let desktop: Bool
    let screen: () -> Void
    let binyPage: Biny
    let herdrPage: Herdr

    init(nav: PhoneTabsNav, biny: Bool, herdr: Bool, herdrUnknown: Bool, desktop: Bool, screen: @escaping () -> Void,
         @ViewBuilder binyPage: () -> Biny, @ViewBuilder herdrPage: () -> Herdr) {
        self.nav = nav
        self.biny = biny
        self.herdr = herdr
        self.herdrUnknown = herdrUnknown
        self.desktop = desktop
        self.screen = screen
        self.binyPage = binyPage()
        self.herdrPage = herdrPage()
    }

    var body: some View {
        SideTabs(side: $nav.side, biny: biny, herdr: herdr || herdrUnknown && nav.side == .herdr, desktop: desktop, screen: screen) { binyPage } herdrPage: { herdrPage }
            .task(id: herdr) {
                guard biny, herdr else { return }
                await HerdrAhead.ready { [app, nav] in
                    nav.side == .biny && nav.herdrPath.isEmpty && app.agentFleet()?.snapshot.tabs.isEmpty == false
                }
            }
    }
}

/// herdr's page laid out while Biny's is on show, as a Duo's column already
/// is (ThreadsView.pagedDuoList). The system's tab bar makes a tab's page at
/// its first tap: herdr's bar, list and rows were all built inside that tap
/// (postmortem/473).
@MainActor
enum HerdrAhead {
    /// Waits for herdr's chats, and for a moment nothing on screen moves.
    /// `wanted` says no for good once the page has been opened by hand.
    static func ready(_ wanted: @escaping @MainActor () -> Bool) async {
        // The launch's own work, and what FirstUse makes, come first.
        for _ in 0..<30 {
            guard (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            guard wanted(), let window = FirstUse.window else { continue }
            var settled = false
            let ran = await FirstUse.atRest(window) {
                guard wanted(), let tabs = tabBar(under: window.rootViewController), !moving(tabs) else { return }
                make(in: tabs)
                settled = true
            }
            if ran, settled { return }
        }
    }

    /// The page the second tab will show, put under the tab bar's view out of
    /// sight for as long as it takes to lay out (SwiftUI draws nothing
    /// outside a window), then taken out for the tab bar to put in place.
    /// Already made: nothing to do.
    @discardableResult
    static func make(in tabs: UITabBarController) -> Bool {
        guard #available(iOS 18.0, *), tabs.selectedIndex == 0, tabs.tabs.count > 1,
              let page = tabs.tabs[1].viewController, page.parent === tabs, !page.isViewLoaded else { return false }
        let box = UIView(frame: tabs.view.bounds)
        box.isHidden = true
        tabs.view.insertSubview(box, at: 0)
        page.view.frame = box.bounds
        box.addSubview(page.view)
        box.layoutIfNeeded()
        page.view.removeFromSuperview()
        box.removeFromSuperview()
        return true
    }

    static func tabBar(under vc: UIViewController?) -> UITabBarController? {
        guard let vc else { return nil }
        if let tabs = vc as? UITabBarController { return tabs }
        for child in vc.children { if let tabs = tabBar(under: child) { return tabs } }
        return nil
    }

    /// A page is on its way in or out somewhere below.
    private static func moving(_ vc: UIViewController) -> Bool {
        vc.transitionCoordinator != nil || vc.children.contains(where: moving)
    }
}

/// A phone's tab on show and herdr's stack, outside ThreadsView's state:
/// written there (a notification, a menu), read by PhoneSideTabs and
/// PhoneHerdrStack only, so switching tabs or pushing an agent's page runs
/// neither ThreadsView's body nor Biny's chat list (PM-393).
@MainActor @Observable
final class PhoneTabsNav {
    var side: SidebarSide
    var herdrPath: [String] = []
    /// Biny's page on show has the tabs at its foot: its list, not her home
    /// or a chat. ThreadsView writes it, HerdrFoot reads it.
    var binyFoot = true
    init(side: SidebarSide) { self.side = side }
}

/// Whether herdr's stack asks for the tab bar. What a tab's page asks for
/// reaches the bar with another tab on show too, so off screen it asks for
/// what Biny's page has: made ahead, it brought the tabs up over her home
/// (postmortem/473). A modifier, so that only this follows `binyFoot`.
private struct HerdrFoot: ViewModifier {
    let nav: PhoneTabsNav
    let covered: Bool

    func body(content: Content) -> some View {
        content.toolbar(!covered && (nav.side != .biny || nav.binyFoot) ? .visible : .hidden, for: .tabBar)
    }
}

/// A phone's herdr tab: its own stack over herdr's list.
struct PhoneHerdrStack<Other: View>: View {
    let nav: PhoneTabsNav
    let headerInPage: Bool
    /// Where the agent page open last is kept, for a launch onto it.
    let lastPageKey: String
    let onBack: (() -> Void)?
    let settings: SidebarAction
    let addMac: SidebarAction
    /// A page that isn't an agent's (Settings and the like), as Biny's stack builds it.
    let other: (String) -> Other

    init(nav: PhoneTabsNav, headerInPage: Bool, lastPageKey: String, onBack: (() -> Void)?,
         settings: @escaping () -> Void, addMac: @escaping () -> Void, @ViewBuilder other: @escaping (String) -> Other) {
        self.nav = nav
        self.headerInPage = headerInPage
        self.lastPageKey = lastPageKey
        self.onBack = onBack
        self.settings = SidebarAction(settings)
        self.addMac = SidebarAction(addMac)
        self.other = other
    }

    var body: some View {
        @Bindable var nav = nav
        let covered = !nav.herdrPath.isEmpty
        NavigationStack(path: $nav.herdrPath) {
            AgentsHomeView(isActive: nav.side == .herdr, inTabs: true, onBack: onBack)
                .environment(\.sidebarSettings, settings)
                .environment(\.sidebarAddMac, addMac)
                .environment(\.chatHeaderInPage, headerInPage)
                .environment(\.agentsListCovered, covered)
                .navigationDestination(for: String.self) { id in page(id) }
        }
        .modifier(HerdrFoot(nav: nav, covered: covered))
        .onChange(of: nav.herdrPath) { _, now in
            let page = now.last { $0.hasPrefix(AgentRoute.panePrefix) || $0.hasPrefix(AgentRoute.tabPrefix) } ?? ""
            LastAgentPage.note(page, key: lastPageKey)
        }
    }

    @ViewBuilder
    private func page(_ id: String) -> some View {
        if AgentRoute.isAgentPage(id) {
            AgentRoute.page(for: id)
                .environment(\.agentsListCovered, nav.herdrPath.last != id)
                .environment(\.chatHeaderInPage, headerInPage)
        } else {
            other(id)
        }
    }
}

/// The agent page open last on a phone, for a launch straight onto it.
/// Written when the app goes to the background, not on each push: every
/// UserDefaults write tells each @AppStorage in the app, and opening an
/// agent's page built Biny's chat list and herdr's list again (PM-393).
@MainActor
enum LastAgentPage {
    private static var pending: (key: String, value: String)?
    private static var observer: NSObjectProtocol?

    static func note(_ value: String, key: String) {
        if let p = pending, p.key != key { flush() }
        pending = (key, value)
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { flush() }
        }
    }

    static func flush() {
        guard let p = pending else { return }
        pending = nil
        let d = UserDefaults.standard
        if (d.string(forKey: p.key) ?? "") != p.value { d.set(p.value, forKey: p.key) }
    }
}
