import SwiftUI

/// Biny | Remote Desktop as the system's own tab bar: a phone's floating
/// glass bar at the foot, a Duo's glass rail down the right edge (as X has
/// it, its buttons above the tabs). The press's liquid lens, the tint
/// following the finger and the labels a Duo's rail shows while held are
/// the system tab bar's; a drawn switch never had them.
/// Remote Desktop is an action, not a page: picking it opens the computer
/// and Biny's tab stays picked.
struct SideTabs<Page: View>: View {
    private enum Tab: Hashable { case biny, screen }

    /// The computer has a screen to show (AppModel.hasScreen).
    let desktop: Bool
    let screen: () -> Void
    /// The page as built by the caller, kept as a value: the bar's pick
    /// changing runs this body only, not the caller's (Biny's whole chat
    /// list) again (PM-393).
    let page: Page
    /// The tab bar's own pick. Remote Desktop taken here and handed back
    /// the next turn: a binding that only refused it left the bar on it,
    /// over an empty page.
    @State private var shown = Tab.biny

    init(desktop: Bool, screen: @escaping () -> Void, @ViewBuilder page: () -> Page) {
        self.desktop = desktop
        self.screen = screen
        self.page = page()
    }

    var body: some View {
        TabView(selection: Binding(get: { shown }, set: { pick in
            guard pick == .screen else { return }
            shown = .screen
            screen()
            Task { @MainActor in shown = .biny }
        })) {
            page
                .tabItem { Label { Text(verbatim: "Biny") } icon: { Image(systemName: "bubble.left.and.bubble.right") } }
                .tag(Tab.biny)
            if desktop {
                Color.clear
                    .tabItem { Label("Remote Desktop", systemImage: "display") }
                    .tag(Tab.screen)
            }
        }
    }
}
