// One pane: its chat when the agent keeps a transcript Biny can read, its
// screen otherwise. One button flips between the two.

import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct AgentPaneView: View {
    @AppEnvironment private var app
    /// The paired computer the pane is on; nil for the one on screen.
    @Environment(\.herdrComputer) private var computer
    @Environment(\.scenePhase) private var scenePhase
    /// Regular width (an iPad, an open iPhone Duo, whose bar stands down the
    /// side): room for the menu's actions as buttons of their own.
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// The navigation bar stands along the window's right edge (iPhone Duo).
    /// Seeded from the active window so frame 0 on a Duo rail does not build
    /// the horizontal 4-button toolbar and pin the title slot narrow before
    /// `RailProbe`'s async check reports.
    @State private var rail = RailProbe.windowHasRail
    /// Over Biny's home on a phone the bar is hidden and the header is the
    /// page's own, as on the list it was pushed from (HeaderInPage).
    @Environment(\.chatHeaderInPage) private var chatHeaderInPage
    private var headerInPage: Bool { chatHeaderInPage && !rail && !roomyBar }
    /// A bar that is hidden still builds and sizes its title, on every
    /// opening (PM-428). A Duo keeps it: its bar comes back as it is
    /// unfolded, and the capsule has to have kept what it measured there.
    private var titleInBar: Bool { !headerInPage || OrientationLock.isDuo }
    /// The in-page header's row, measured: the title gets what the
    /// buttons leave. It starts out as the page's width says it will be, or
    /// the whole page is made again once it is measured (PM-428).
    @State private var headerWidth: CGFloat = max(0, RailProbe.likelyPageWidth - 2 * Theme.Spacing.gutter)
    /// The page's width, for the title in a Duo's top strip (`railTitle`) and
    /// for what folds under More.
    @State private var pageWidth: CGFloat = RailProbe.likelyPageWidth
    let paneID: String
    // BINY_DEV_HERDR_MODE=screen opens on the terminal (a dev hook).
    @State private var mode: Mode? = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_MODE"] == "screen" ? .screen : nil
    /// Images in the chat open here, full screen, to zoom and pan.
    @State private var lightbox = Lightbox()
    /// The Mac's whole desktop, driven from the phone, as in Biny's own
    /// workspace sheet. Set while the sheet is up; it holds a socket only
    /// while shown. The sheet is keyed on it (`sheet(item:)`): a sheet that
    /// is only told to show, and unwraps the model inside, can come up
    /// before it sees the model and stay empty.
    @State private var desktop: ScreenLiveModel?
    /// The link the desktop sheet came up to show, opened in the computer's browser.
    @State private var desktopLink: URL?
    @State private var linkError: String?
    @State private var simulatorsShown = false
    @State private var appsShown = false
    /// Picked in the apps popover; opened once the popover is gone, as a
    /// sheet can't come up while it is still going.
    @State private var pendingApp: AgentApp?
    @State private var simulator: SimulatorDevice?
    /// The dock: the folder's files, the chat's changes, git, shells and outputs.
    @State private var dock: AgentDockModel?
    @State private var dockTab: AgentDockSheet.Tab = .files
    /// A passage picked in Files, on its way to the chat's composer.
    @State private var fileQuote: AgentFileQuote?
    /// Bumped to open the chat's find bar.
    @State private var findRequest = 0
    @State private var merging: PRTarget?
    /// The pane as last seen. While the link is down, or herdr on the Mac
    /// restarts, the page keeps showing it instead of going blank.
    @State private var lastPane: HerdrPane?
    /// Its name and workspace as last seen, with `lastPane`.
    @State private var lastHere: PaneHere?
    /// This page's pane, its name and its workspace, picked out of herdr's
    /// state. herdr's state changes about once a second while agents work
    /// (another pane's turn title, its last activity…); read whole in the
    /// body, each change redid this page and its chat (postmortem/381).
    /// The selector tells the page only when its own part changes.
    @State private var here = ObservedSelector<String, PaneHere?>()
    /// Hand off…: the chat goes on with another agent (docs/lead.md).
    @State private var handOffShown = false
    /// The threads this chat leads, and its Lead mode (the chat polls it).
    @State private var lead = LeadModel()
    /// Lead mode as last switched in the menu, until the server agrees.
    @State private var leadModeOverride: Bool?
    /// Why Lead mode couldn't switch: shown here, as the chat (and its
    /// alert) may not be on screen when the terminal is.
    @State private var leadError: String?
    /// The pane's size in cells, as its screen last read it, for the
    /// screen's menu in the page's header.
    @State private var screenPaneSize: AgentScreenMenu.PaneSize?
    /// More's Select Text on the screen, counted so each tap opens it.
    @State private var screenSelect = 0

    enum Mode { case chat, screen }

    private func held(_ agents: AgentsModel) -> HerdrPane? {
        agents.connected && agents.live && agents.herdrOnline ? nil : lastPane
    }

    struct PaneHere: Equatable {
        var pane: HerdrPane
        var name: String
        var workspace: String?
    }

    private var paneHere: PaneHere? {
        let app = app, computer = computer, paneID = paneID
        return here("\(computer ?? "")|\(paneID)") {
            guard let s = app.agents(on: computer)?.snapshot, let pane = s.pane(paneID) else { return nil }
            return PaneHere(pane: pane, name: s.name(of: pane), workspace: s.workspace(pane.workspaceID)?.title)
        }
    }

    /// What to call the pane, as `HerdrSnapshot.name(of:)` does.
    private func name(of pane: HerdrPane) -> String {
        if let h = paneHere, h.pane.id == pane.id { return h.name }
        if let h = lastHere, h.pane.id == pane.id { return h.name }
        return pane.displayName
    }

    /// The title of the pane's workspace.
    private func workspaceTitle(of pane: HerdrPane) -> String? {
        if let h = paneHere, h.pane.id == pane.id { return h.workspace }
        if let h = lastHere, h.pane.id == pane.id { return h.workspace }
        return nil
    }

    /// The agents of the computer the pane is on.
    private var agentsHere: AgentsModel? { app.agents(on: computer) }
    /// The pane as the merged list and notifications know it.
    private var listedID: String { HerdrScope.scoped(paneID, computer) }

    var body: some View {
        BodyStats.agentPane &+= 1
        return content
            .leadHandOff(context: LeadContext.herdr(pane: paneID, scope: computer), isPresented: $handOffShown)
            // The agent the tab was opened for didn't start (not installed
            // on that machine…): say so rather than leave a bare shell.
            .alert("Couldn't start the agent",
                   isPresented: Binding(get: { agentsHere?.startFailures[paneID] != nil },
                                        set: { if !$0 { agentsHere?.startFailures[paneID] = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(agentsHere?.startFailures[paneID] ?? "")
            }
            #if DEBUG
            .task {
                guard DevLeadFixture.switchesOn else { return }
                try? await Task.sleep(for: .seconds(1.5))
                leadMode.wrappedValue = true
            }
            #endif
            .onChange(of: paneHere, initial: true) { _, h in
                if let h { lastPane = h.pane; lastHere = h }
                // Open on screen, a finished agent has been read.
                agentsHere?.markRead(paneID)
            }
            // A chat a card started: its title menu opens the board. Boards
            // are the computer on screen's.
            .task(id: "\(app.connectionGeneration)|\(app.boards.revision)|\(paneID)") {
                guard computer == nil else { return }
                await app.boards.lookUp(pane: paneID, api: app.api)
            }
    }

    @ViewBuilder
    private var content: some View {
        if let agents = agentsHere, let pane = paneHere?.pane ?? held(agents) {
            // herdr forgets the session for a moment while a restart has the agent
            // quit; stay on the chat through it.
            let current = mode ?? (pane.opensInChat || agents.restarts[pane.id]?.running == true ? .chat : .screen)
            Group {
                switch current {
                case .chat:
                    AgentChatView(agents: agents, pane: pane, lead: lead, rail: rail, findRequest: findRequest, fileQuote: $fileQuote) { withAnimation(Motion.snappy) { mode = .screen } }
                        .id(pane.id).transition(.opacity)
                        // A tapped link opens in the phone's browser; the
                        // message's long-press menu can open it on the
                        // computer instead, where its sign-ins and its
                        // localhost are, in a sheet to drive it from here.
                        .environment(\.openOnComputer, app.hasScreen(on: computer) ? OpenOnComputer(id: pane.id) { openOnComputer($0) } : nil)
                case .screen: AgentScreenView(agents: agents, pane: pane, focusInput: mode == .screen, paneSize: $screenPaneSize, rail: rail, selectRequest: screenSelect).id(pane.id).transition(.opacity)
                }
            }
            .background(Theme.Surface.background.ignoresSafeArea())
            .modifier(RailTitleStrip(on: rail))
            .background(RailProbe(rail: $rail))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
                guard $0 > 0 else { return }
                RailProbe.lastPageWidth = $0
                if pageWidth != $0 { pageWidth = $0 }
            }
            .navigationTitle(name(of: pane))
            .navigationBarTitleDisplayMode(.inline)
            .modifier(PRMergeDialog(agents: agents, merging: $merging))
            .toolbar {
                // The capsule wears its own glass. Left in the bar's shared
                // glass, it was hidden through the glass's morph after each
                // push and faded back in: the title went blank for a moment.
                if titleInBar {
                    if #available(iOS 26.0, *) {
                        ToolbarItem(placement: .principal) { railTitle(agents, pane) }
                            .sharedBackgroundVisibility(.hidden)
                    } else {
                        ToolbarItem(placement: .principal) { railTitle(agents, pane) }
                    }
                }
                let toggles = pane.opensInChat || agents.restarts[pane.id]?.running == true
                if rail {
                    railBar(agents, pane, current, toggles: toggles)
                } else if !headerInPage {
                    // With the header in the page (paneHeader) the bar is
                    // hidden, but items left in it were still built: a second
                    // Apps button whose popover shares `appsShown`, so a tap
                    // on the page's Apps showed the grid for a moment and the
                    // hidden one's popover took it away (Discord: ftrybe).
                    if roomyBar {
                        if toggles {
                            ToolbarItem(placement: .topBarTrailing) { viewSwitch(current) }
                        }
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            tools(agents, pane, current, roomy: true)
                        }
                    } else {
                        // A phone's bar (and an iPhone Duo's inner display,
                        // whose clock and icons share its row) folds items
                        // into an overflow as soon as the title wants their
                        // room, and Find and the view switch went first.
                        // One item holding them all stays whole: Find stands
                        // in the bar, where under More nobody found it.
                        let folded = foldsTools(toggles: toggles, width: pageWidth)
                        ToolbarItem(placement: .topBarTrailing) {
                            HStack(spacing: 0) {
                                if current == .chat, !folded { findButton }
                                if toggles, !folded { viewSwitch(current) }
                                tools(agents, pane, current, roomy: false, folded: folded, toggles: toggles)
                            }
                        }
                    }
                }
            }
            .headerInPage(headerInPage) { paneHeader(agents, pane, current) }
            .environment(lightbox)
            .simulatorLauncher(pickerShown: $simulatorsShown, device: $simulator)
            #if DEBUG
            .task {
                // BINY_DEV_HERDR_APPS=1: the apps popover open, for shots.
                guard ProcessInfo.processInfo.environment["BINY_DEV_HERDR_APPS"] == "1" else { return }
                try? await Task.sleep(for: .seconds(3))
                appsShown = true
            }
            #endif
            // Seen here, so its notification has done its job, and new
            // ones stay quiet while it is shown (PushCenter).
            .onAppear {
                app.visibleAgentPane = listedID
                AgentNotifications.remove(panes: [paneID])
            }
            .onChange(of: paneID) { old, new in
                // The iPad's detail column can keep this view for another pane.
                if app.visibleAgentPane == HerdrScope.scoped(old, computer) { app.visibleAgentPane = HerdrScope.scoped(new, computer) }
                AgentNotifications.remove(panes: [new])
            }
            .onChange(of: scenePhase) { _, phase in
                // Back from the background on this pane: what arrived
                // meanwhile is about what's on screen.
                if phase == .active { AgentNotifications.remove(panes: [paneID]) }
            }
            .onDisappear {
                if app.visibleAgentPane == listedID { app.visibleAgentPane = nil }
            }
            .fullScreenCover(item: $lightbox.item) { item in
                // Annotate an image and the marked-up copy, with the notes,
                // goes into the message field to send with what's typed.
                ImageLightboxView(item: item, dismiss: { lightbox.item = nil }, drafts: true) { result in
                    lightbox.draft = .init(result: result)
                    lightbox.item = nil
                }
            }
            #if DEBUG
            .onAppear {
                // The desktop sheet for a simulator run: BINY_DEV_SCREEN=desktop.
                if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "desktop", desktop == nil {
                    desktop = ScreenLiveModel(app: app, computer: computer)
                }
                // The dock on a tab, for a simulator run: BINY_DEV_DOCK=git.
                if let tab = ProcessInfo.processInfo.environment["BINY_DEV_DOCK"].flatMap(AgentDockSheet.Tab.init), dock == nil {
                    browseFiles(tab)
                }
                // An annotated image handed to the field: BINY_DEV_DRAFT=1.
                if ProcessInfo.processInfo.environment["BINY_DEV_DRAFT"] == "1", lightbox.draft == nil {
                    let image = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 200)).image { c in
                        UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 320, height: 200))
                    }
                    lightbox.draft = .init(result: ImageAnnotation.Result(
                        data: image.pngData() ?? Data(), mediaType: "image/png",
                        marks: [.init(index: 1, colorHex: "#FF3B30", label: "Make this button bigger"), .init(index: 2, colorHex: "#007AFF", label: "")],
                        note: "Keep the colors"))
                }
            }
            #endif
            .sheet(item: $dock) { dock in
                AgentDockSheet(model: dock, title: pane.cwd.map { ($0 as NSString).lastPathComponent } ?? String(localized: "Files"), tab: dockTab)
                    .environment(\.herdrComputer, computer)
                    // Only a pane with a chat has a composer to take it.
                    .environment(\.herdrFileQuote, pane.opensInChat ? { q in
                        self.dock = nil
                        withAnimation(Motion.snappy) { mode = .chat }
                        fileQuote = q
                    } : nil)
            }
            .alert("Couldn't open the link on the computer", isPresented: Binding(get: { linkError != nil }, set: { if !$0 { linkError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(linkError ?? "")
            }
            .alert(String(localized: "lead.failed", defaultValue: "Couldn't change the lead"),
                   isPresented: Binding(get: { leadError != nil }, set: { if !$0 { leadError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(leadError ?? "")
            }
            .computerCover(item: $desktop) { desktop in
                ComputerSheet(live: desktop, link: desktopLink) { self.desktop = nil }
            }
        } else if agentsHere?.connected == false || agentsHere == nil {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ContentUnavailableView("Pane closed", systemImage: "rectangle.slash", description: Text("This pane is no longer open on your computer."))
        }
    }
}

extension AgentPaneView {
    /// The bar's items as the page's own header (`headerInPage`): back and
    /// the title capsule, then Find (the screen's menu on the screen), the
    /// view switch and More as round glass.
    private func paneHeader(_ agents: AgentsModel, _ pane: HerdrPane, _ current: Mode) -> some View {
        let toggles = pane.opensInChat || agents.restarts[pane.id]?.running == true
        let folded = foldsTools(toggles: toggles, width: headerWidth)
        let trailing = CGFloat((folded && current == .chat ? 0 : 1) + (toggles && !folded ? 1 : 0) + (folded ? 0 : 1) + 1)
        // Back, the gap after it, the gap before the group and the group.
        let room = headerWidth > 0 ? max(120, headerWidth - 44 - 8 - 8 - trailing * 44 - 4) : nil
        return HStack(spacing: 8) {
            PageHeaderBack()
            principal(agents, pane, room: room)
            Spacer(minLength: 0)
            PageHeaderGroup {
                if current == .screen {
                    // The bar holding the screen's own menu is hidden here.
                    AgentScreenMenu(paneSize: screenPaneSize).pageHeaderGlyph()
                } else if !folded {
                    Button { findInChat() } label: { Image(systemName: "magnifyingglass").pageHeaderGlyph() }
                        .buttonStyle(.pressable)
                        .accessibilityLabel("Find in Chat")
                        .accessibilityIdentifier("agentFindOpen")
                }
                if toggles, !folded { viewSwitch(current).pageHeaderGlyph() }
                tools(agents, pane, current, roomy: false, folded: folded, toggles: toggles, inHeader: true)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { if headerWidth != $0 { headerWidth = $0 } }
    }

    /// iPhone Duo stands the bar up along the window's right edge: the tools
    /// gathered at its head under the back button, and the view switch apart
    /// below them. At the foot they sat far from the back button and read as
    /// a second bar.
    ///
    /// The rail is only as tall as the island, the clock, the tab bar and the
    /// keyboard leave it. Short of room, the system folds buttons into its
    /// own "…" from the end up, and the view switch went first: with the
    /// keyboard up or Live Activities in the island there was no way to the
    /// terminal, not even in that menu, which leaves out a button without a
    /// title (postmortem 446). So the switch goes last, Find first, and More
    /// is that same menu rather than a second "…" inside it.
    @ToolbarContentBuilder
    private func railBar(_ agents: AgentsModel, _ pane: HerdrPane, _ current: Mode, toggles: Bool) -> some ToolbarContent {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            if current == .chat {
                ToolbarItem(placement: .topBarTrailing) { findButton }
                    .visibilityPriority(.low)
            }
            ToolbarItem(placement: .topBarTrailing) { appsButton(pane) }
            ToolbarOverflowMenu {
                MenuRows(items: moreItems(agents, pane, current, folded: false, toggles: false))
            }
            if toggles {
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
                ToolbarItem(placement: .topBarTrailing) { viewSwitch(current) }
                    .visibilityPriority(.high)
            }
        } else {
            plainRailBar(agents, pane, current, toggles: toggles)
        }
        #else
        plainRailBar(agents, pane, current, toggles: toggles)
        #endif
    }

    @ToolbarContentBuilder
    private func plainRailBar(_ agents: AgentsModel, _ pane: HerdrPane, _ current: Mode, toggles: Bool) -> some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            tools(agents, pane, current, roomy: true)
        }
        if toggles {
            if #available(iOS 26.0, *) {
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
            }
            ToolbarItem(placement: .topBarTrailing) { viewSwitch(current) }
        }
    }

    private func viewSwitch(_ current: Mode) -> some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { mode = current == .chat ? .screen : .chat }
        } label: {
            // Titled, for the system's overflow menu: it leaves out a button
            // that has only a glyph.
            Label {
                Text(current == .chat ? "Show Screen" : "Show Chat")
            } icon: {
                Image(systemName: current == .chat ? "terminal" : "bubble.left.and.text.bubble.right")
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .accessibilityLabel(current == .chat ? "Show screen" : "Show chat")
        .tint(Theme.Text.primary)
    }

    /// The pane's actions. With room they stand in the bar themselves; in a
    /// phone's bar they wait in More. Every one wears the text color, as More
    /// does: a few in the accent read as a second, unrelated set.
    @ViewBuilder
    private func tools(_ agents: AgentsModel, _ pane: HerdrPane, _ current: Mode, roomy: Bool, folded: Bool = false, toggles: Bool = false, inHeader: Bool = false) -> some View {
        if roomy, current == .chat { findButton }
        if !folded {
            if inHeader { appsButton(pane).pageHeaderGlyph() } else { appsButton(pane) }
        }
        // The folder lives here rather than under the title, where it ran
        // under the buttons.
        BarMenu(label: String(localized: "More"), symbol: "ellipsis", inHeader: inHeader, system: roomy, tint: Theme.Text.primary, alone: folded) {
            moreItems(agents, pane, current, folded: folded, toggles: toggles)
        }
        .tint(Theme.Text.primary)
    }

    private func moreItems(_ agents: AgentsModel, _ pane: HerdrPane, _ current: Mode, folded: Bool, toggles: Bool) -> [AttachMenuItem] {
        var items: [AttachMenuItem] = []
        /// A group under `title`, or under a line alone.
        func group(_ title: String?, _ rows: [AttachMenuItem]) {
            guard var first = rows.first else { return }
            first.startsGroup = true
            first.groupTitle = title
            items.append(first)
            items += rows.dropFirst()
        }
        if folded {
            // A phone's header: Find, the view switch and the apps
            // wait here, so the title keeps its room (Discord: 许浩然).
            if toggles {
                items.append(AttachMenuItem(title: current == .chat ? String(localized: "Show Screen") : String(localized: "Show Chat"),
                                            image: current == .chat ? "terminal" : "bubble.left.and.text.bubble.right") {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { mode = current == .chat ? .screen : .chat }
                })
            }
            if current == .chat {
                items.append(AttachMenuItem(title: String(localized: "Find in Chat"), image: "magnifyingglass") { findInChat() })
            }
            group(computerTitle, shownApps(pane).map { picked in
                AttachMenuItem(title: picked.label, image: picked.icon) { open(picked) }
            })
        }
        // The whole title, which the bar may have cut short.
        var titled: [AttachMenuItem] = []
        if current == .screen {
            titled.append(AttachMenuItem(title: String(localized: "Select Text"), image: "character.cursor.ibeam") { screenSelect += 1 })
        }
        if let cwd = pane.cwd {
            titled.append(AttachMenuItem(title: String(localized: "Copy Path"), image: "doc.on.doc") {
                UIPasteboard.general.string = cwd
                Haptics.selection()
            })
        }
        group(name(of: pane), titled)
        if let pr = agents.prs[pane.id] {
            let target = PRTarget(pr: pr, pane: pane)
            items += PRMenuItems.rows(target, agents: agents, merge: { merging = target }, open: { _ = ThreadLink.open($0) })
        }
        let lead = leadMode
        group(nil, [
            AttachMenuItem(title: String(localized: "lead.handoff.menu", defaultValue: "Hand Off…"), image: "arrowshape.turn.up.right",
                           disabled: !agents.connected) { handOffShown = true },
            AttachMenuItem(title: String(localized: "lead.mode", defaultValue: "Lead mode"), image: "point.3.connected.trianglepath.dotted",
                           disabled: !agents.connected, checked: lead.wrappedValue) { lead.wrappedValue.toggle() },
        ])
        return items
    }

    /// Lead mode (docs/lead.md, herdr chats): the agent is told, and its
    /// tools that do the work are refused while it is on.
    private var leadMode: Binding<Bool> {
        Binding(get: { leadModeOverride ?? lead.leadModeOn }, set: { on in
            Haptics.selection()
            guard let context = LeadContext.herdr(pane: paneID, scope: computer), let backend = app.backend(on: computer) else { return }
            leadModeOverride = on
            Task {
                if await !lead.setLeadMode(on, ref: context.ref, backend: backend) {
                    // Taken here, before the chat's own alert sees it.
                    leadError = lead.error
                    lead.error = nil
                }
                leadModeOverride = nil
            }
        })
    }

    /// Amp's apps button: one grid for everything that opens beside the
    /// chat, in a small popover named for the computer they're on.
    private func appsButton(_ pane: HerdrPane) -> some View {
        Button("Apps", systemImage: "square.grid.2x2") {
            Haptics.selection()
            appsShown = true
        }
        .tint(Theme.Text.primary)
        .accessibilityIdentifier("agentApps")
        .popover(isPresented: $appsShown, arrowEdge: rail ? .trailing : .top) {
            AgentAppsMenu(computer: computerTitle, apps: shownApps(pane)) { picked in
                pendingApp = picked
                appsShown = false
            } close: {
                appsShown = false
            }
            .presentationCompactAdaptation(.popover)
        }
        .onChange(of: appsShown) { _, shown in
            guard !shown, let picked = pendingApp else { return }
            pendingApp = nil
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(320))
                open(picked)
            }
        }
    }

    private var computerTitle: String {
        let id = computer ?? app.pairing?.id
        return app.pairings.first { $0.id == id }?.title ?? String(localized: "Computer")
    }

    /// The dock's tabs read the pane's folder; Settings → Features to Show
    /// leaves some out.
    private func shownApps(_ pane: HerdrPane) -> [AgentApp] {
        AgentApp.allCases.filter { a in
            (!a.needsFolder || pane.cwd != nil) && (a != .desktop || app.hasScreen(on: computer)) && (a.feature.map(app.settings.shows) ?? true)
        }
    }

    private func open(_ picked: AgentApp) {
        switch picked {
        case .files: browseFiles(.files)
        case .changes: browseFiles(.changes)
        case .git: browseFiles(.git)
        case .terminal: browseFiles(.terminal)
        case .outputs: browseFiles(.outputs)
        case .desktop: controlComputer()
        case .simulators: showSimulators()
        }
    }

    /// Find and Apps fold into More when, standing in the header, they
    /// would leave the title under 220 points: a phone held upright, where
    /// four buttons cut a workspace's name to its first letter.
    private func foldsTools(toggles: Bool, width: CGFloat) -> Bool {
        guard width > 0 else { return sizeClass != .regular }
        let buttons = CGFloat(3 + (toggles ? 1 : 0))
        return width - 44 - 8 - 8 - buttons * 44 - 4 < 220
    }

    /// Room in the bar for every tool: not a phone, nor a Duo's inner
    /// display, whose clock and icons share the bar's row.
    private var roomyBar: Bool { sizeClass == .regular && !OrientationLock.isDuo }

    private var findButton: some View {
        Button("Find in Chat", systemImage: "magnifyingglass") { findInChat() }
            .tint(Theme.Text.primary)
            .accessibilityIdentifier("agentFindOpen")
    }

    private func findInChat() {
        Haptics.selection()
        findRequest += 1
    }

    /// Opens the dock, on the pane's own computer with its own id.
    private func browseFiles(_ tab: AgentDockSheet.Tab = .files) {
        Haptics.selection()
        guard let backend = app.backend(on: computer) else { return }
        dockTab = tab
        dock = AgentDockModel(paneID: paneID, cwd: agentsHere?.snapshot.pane(paneID)?.cwd ?? lastPane?.cwd,
                              backend: backend, chat: agentsHere?.chatModel(for: paneID))
    }

    private func controlComputer() {
        Haptics.selection()
        desktopLink = nil
        desktop = ScreenLiveModel(app: app, computer: computer)
    }

    private func openOnComputer(_ url: URL) {
        Haptics.selection()
        let live = ScreenLiveModel(app: app, computer: computer)
        desktopLink = url
        desktop = live
        Task { @MainActor in
            switch await live.openOnComputer(url) {
            case .opened: break
            case .unsupported:
                // The computer's Biny is older: open it here, as before.
                if desktop === live { desktop = nil }
                await UIApplication.shared.open(url)
            case .failed(let message):
                if desktop === live { desktop = nil }
                linkError = message
            }
        }
    }

    private func showSimulators() {
        Haptics.selection()
        simulatorsShown = true
    }

    /// The bar's title. Along a Duo's rail the strip on top holds nothing
    /// else, yet its slot can start narrow (~69–108pt) — cutting the name to
    /// a couple of letters and dropping token words over an empty strip until
    /// a later title change re-measures the bar. In rail mode the capsule
    /// always takes its natural width up to the page's (even before
    /// `pageWidth` is measured), keeping one `CapsuleMenuButton` identity
    /// across rail transitions so measured slot height is never lost.
    private func railTitle(_ agents: AgentsModel, _ pane: HerdrPane) -> some View {
        let room: CGFloat? = rail
            ? (pageWidth > 0 ? max(160, pageWidth - 48) : RailProbe.fallbackRailTitleRoom)
            : nil
        return HorizontalFixed(on: rail) {
            principal(agents, pane, room: room)
        }
    }

    /// Centred between the back button and the two on the right, and no
    /// wider than the room between them.
    @ViewBuilder
    private func principal(_ agents: AgentsModel, _ pane: HerdrPane, room: CGFloat? = nil) -> some View {
        let card = app.boards.panes[pane.id]
        if pane.canRestart || pane.canSetPermission || card != nil {
            // Restarting is here too, for an agent that is idle
            // but stuck (an MCP server gone, a stale config). A card's
            // chat leads back to its board.
            //
            // The capsule is the label of a UIKit button whose tap opens
            // a system menu, as it was when it was a SwiftUI Menu's label:
            // pressed, it dims whole; let go, the menu lifts out of it.
            // Not a SwiftUI Menu: its label lives in a UIKit button the
            // bar holds at 36pt, which cut the 44pt glass flat around
            // every open and close. This button is as tall as the capsule.
            CapsuleMenuButton(label: title(agents, pane, menu: true, room: room).environment(app),
                              name: name(of: pane)) { titleMenu(agents, pane, card: card) }
                .accessibilityIdentifier("agentTitleMenu")
        } else {
            title(agents, pane, menu: false, room: room)
        }
    }

    /// The board a card's chat came from (its column under it), then
    /// Restart and Restart & Continue: quit the agent and open the same
    /// session again, the second sending “Continue” (in the app language) once it's back.
    private func titleMenu(_ agents: AgentsModel, _ pane: HerdrPane, card: PaneBoard?) -> UIMenu {
        var sections: [UIMenuElement] = []
        if let card {
            let open = UIAction(title: card.board.name, subtitle: card.card.column.title,
                                image: UIImage(systemName: "rectangle.split.3x1")) { [app] _ in
                Haptics.selection()
                UserDefaults.standard.set(card.board.id, forKey: MacScope.active("boards.open"))
                app.requestedPush = true
                app.requestedThreadId = AgentRoute.boards
            }
            sections.append(UIMenu(options: .displayInline, children: [open]))
        }
        if pane.canRestart {
            let busy = agents.restarts[pane.id]?.running == true
            let restart = UIAction(title: String(localized: "Restart \(pane.agentName)"),
                                   subtitle: String(localized: "Quit and open the same session"),
                                   image: UIImage(systemName: "arrow.clockwise"),
                                   attributes: busy ? .disabled : []) { _ in
                Haptics.impact(.medium)
                agents.restartAgent(pane)
            }
            let again = UIAction(title: String(localized: "Restart & Continue"),
                                 subtitle: String(localized: "Then send “Continue”"),
                                 image: UIImage(systemName: "arrow.clockwise.circle"),
                                 attributes: busy ? .disabled : []) { _ in
                Haptics.impact(.medium)
                agents.restartAgent(pane, thenPrompt: String(localized: "Continue"))
            }
            sections.append(UIMenu(options: .displayInline, children: [restart, again]))
        }
        if pane.canSetPermission {
            let busy = agents.restarts[pane.id]?.running == true
            let cur = pane.effectivePermissionMode ?? "ask"
            var children: [UIMenuElement] = []
            if cur == "auto" {
                children.append(UIAction(title: String(localized: "Auto mode"),
                                         subtitle: String(localized: "Claude decides when to ask"),
                                         image: UIImage(systemName: "shield.lefthalf.filled"),
                                         attributes: .disabled,
                                         state: .on) { _ in })
            }
            let ask = UIAction(title: String(localized: "Ask every time"),
                               subtitle: String(localized: "Confirm each tool call"),
                               image: UIImage(systemName: "checkmark.shield"),
                               attributes: busy ? .disabled : [],
                               state: cur == "ask" ? .on : .off) { _ in
                Haptics.impact(.medium)
                agents.setPermissionMode(pane, mode: "ask")
            }
            let bypass = UIAction(title: String(localized: "Full access"),
                                  subtitle: String(localized: "Skip all permission prompts"),
                                  image: UIImage(systemName: "shield.slash"),
                                  attributes: busy ? .disabled : [],
                                  state: cur == "bypass" ? .on : .off) { _ in
                Haptics.impact(.medium)
                agents.setPermissionMode(pane, mode: "bypass")
            }
            children.append(contentsOf: [ask, bypass])
            let menu = UIMenu(title: String(localized: "Permission mode"),
                              image: UIImage(systemName: PermissionMark.symbol(for: cur)),
                              children: children)
            sections.append(UIMenu(options: .displayInline, children: [menu]))
        }
        return UIMenu(children: sections)
    }

    private func title(_ agents: AgentsModel, _ pane: HerdrPane, menu: Bool, room: CGFloat? = nil) -> some View {
        // Amp's header: the name in a glass capsule, and under it how the
        // agent is doing, where it works and which agent it is, as marks.
        // A phone's bar holds buttons either side, so the capsule keeps to
        // the gap between them. With the bar along the side (iPhone Duo)
        // the top strip holds the title alone, and an iPad's bar has room
        // to spare: there a long name shows whole rather than cut short.
        TitleCapsule(title: name(of: pane), chevron: menu,
                     maxWidth: room ?? (rail ? 560 : sizeClass == .regular ? (OrientationLock.isDuo ? 280 : 360) : 200)) {
            if !agents.connected {
                TitleToken(text: String(localized: "Reconnecting…")) { ProgressView().controlSize(.mini) }
            } else {
                if pane.agent != nil {
                    TitleToken(text: pane.agentStatus.label) { AgentStatusDot(status: pane.agentStatus) }
                        .contentTransition(.interpolate)
                        .animation(Motion.snappy, value: pane.agentStatus)
                        .layoutPriority(1)
                }
                if let ws = workspaceTitle(of: pane) {
                    TitleToken(ws, systemImage: "folder.fill")
                }
                AgentGlyph(agent: pane.agent)
                if let mode = pane.effectivePermissionMode { PermissionMark(mode: mode) }
            }
        }
    }
}

/// Proposes unconstrained width when `on` (like `.fixedSize(horizontal: true,
/// vertical: false)`), without branching into a second structural identity that
/// tears down `CapsuleMenuButton` and resets `TitleCapsule`'s measured room.
struct HorizontalFixed: Layout {
    let on: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        return child.sizeThatFits(ProposedViewSize(width: on ? nil : proposal.width, height: proposal.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let child = subviews.first else { return }
        let p = ProposedViewSize(width: on ? nil : bounds.width, height: bounds.height)
        child.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: p)
    }
}

/// With the bar along the side (iPhone Duo), what stays on top is a strip
/// 82pt tall holding only the title, and no inset or title shrinks it. So
/// the strip's backdrop goes and a soft edge stands in for it. The chat
/// starts below the strip, not up under it: a lifted chat ran its first
/// rows behind the title wherever the backdrop still drew.
private struct RailTitleStrip: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        // One tree either way: the chat keeps its state as the bar moves.
        if #available(iOS 26.0, *) {
            content
                .toolbarBackgroundVisibility(on ? .hidden : .automatic, for: .navigationBar)
                .scrollEdgeEffectStyle(on ? .soft : nil, for: .top)
        } else {
            content
        }
    }
}


/// "Restart" and "Restart & Continue": quit the agent and open the same
/// session again, the second sending “Continue” (in the app language) once it's back.
private struct RestartMenuItems: View {
    let agents: AgentsModel
    let pane: HerdrPane

    var body: some View {
        let busy = agents.restarts[pane.id]?.running == true
        Group {
            GlassMenuButton(title: Text("Restart \(pane.agentName)"), subtitle: Text("Quit and open the same session"),
                            systemImage: "arrow.clockwise") {
                Haptics.impact(.medium)
                agents.restartAgent(pane)
            }
            GlassMenuButton(title: Text("Restart & Continue"), subtitle: Text("Then send “Continue”"),
                            systemImage: "arrow.clockwise.circle") {
                Haptics.impact(.medium)
                agents.restartAgent(pane, thenPrompt: String(localized: "Continue"))
            }
        }
        .disabled(busy)
    }
}

/// A SwiftUI label in a UIKit button whose tap opens a UIMenu. The button is
/// as tall as the label (44pt), so nothing holds the glass shorter around
/// the menu's open and close; pressed, the whole label dims; the menu lifts
/// out of a capsule-shaped preview. The menu is made as it opens
/// (LazyMenuButton).
struct CapsuleMenuButton<Label: View>: UIViewRepresentable {
    let label: Label
    let name: String
    let menu: () -> UIMenu

    func makeUIView(context: Context) -> Button { Button(label: label) }

    func updateUIView(_ b: Button, context: Context) {
        b.host.rootView = label
        b.accessibilityLabel = name
        b.makeMenu = menu
        b.syncNaturalSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView b: Button, context: Context) -> CGSize? {
        b.measuredSize(maxWidth: proposal.width)
    }

    final class SizingHost: UIHostingController<Label> {
        var onLayout: (() -> Void)?

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            onLayout?()
        }
    }

    final class Button: UIButton {
        let host: SizingHost
        var makeMenu: () -> UIMenu = { UIMenu() }
        private var lastNatural: CGSize = .zero
        private var preferredSizeWatch: NSKeyValueObservation?
        private var invalidationQueued = false

        init(label: Label) {
            host = SizingHost(rootView: label)
            super.init(frame: .zero)
            host.view.backgroundColor = .clear
            host.safeAreaRegions = []
            host.sizingOptions = [.intrinsicContentSize, .preferredContentSize]
            host.view.isUserInteractionEnabled = false
            host.view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(host.view)
            NSLayoutConstraint.activate([
                host.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                host.view.trailingAnchor.constraint(equalTo: trailingAnchor),
                host.view.topAnchor.constraint(equalTo: topAnchor),
                host.view.bottomAnchor.constraint(equalTo: bottomAnchor),
            ])
            showsMenuAsPrimaryAction = true
            menu = UIMenu()
            isAccessibilityElement = true
            accessibilityTraits = .button
            host.onLayout = { [weak self] in self?.checkNaturalSize() }
            preferredSizeWatch = host.observe(\.preferredContentSize, options: [.new]) { [weak self] _, _ in
                MainActor.assumeIsolated { self?.checkNaturalSize() }
            }
            registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (button: Button, _: UITraitCollection) in
                button.checkNaturalSize()
            }
        }

        required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { checkNaturalSize() }
        }

        func measuredSize(maxWidth: CGFloat?) -> CGSize {
            let cap = maxWidth ?? .greatestFiniteMagnitude
            let size = host.sizeThatFits(in: CGSize(width: cap, height: .greatestFiniteMagnitude))
            if maxWidth == nil { lastNatural = size }
            return size
        }

        func syncNaturalSize() {
            lastNatural = measuredSize(maxWidth: nil)
            invalidateIntrinsicContentSize()
        }

        /// Internal SwiftUI state inside `host` (e.g. `TitleCapsule`'s `@State room`
        /// changing once `BarSlotRoom` measures `.free`) invalidates `host.view`
        /// without invoking `updateUIView`. Propagate size changes up to SwiftUI
        /// and UIKit so the capsule never stays frozen at its initial compact size.
        private func checkNaturalSize() {
            let now = host.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
            guard abs(now.width - lastNatural.width) > 0.5 || abs(now.height - lastNatural.height) > 0.5 else { return }
            lastNatural = now
            guard !invalidationQueued else { return }
            invalidationQueued = true
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.invalidationQueued = false
                    self.invalidateIntrinsicContentSize()
                    self.superview?.invalidateIntrinsicContentSize()
                    self.setNeedsLayout()
                    self.superview?.setNeedsLayout()
                }
            }
        }

        /// Always report the label's unconstrained natural size: `host.view.intrinsicContentSize`
        /// collapses to `host.view.bounds.width` after any narrow layout pass, which
        /// poisoned `UIKitBarItemHost` and left the title stuck narrow after widening.
        override var intrinsicContentSize: CGSize { measuredSize(maxWidth: nil) }

        override func sizeThatFits(_ size: CGSize) -> CGSize {
            measuredSize(maxWidth: size.width > 0 && size.width.isFinite ? size.width : nil)
        }

        override var isHighlighted: Bool {
            didSet {
                guard isHighlighted != oldValue else { return }
                // As much as the system dimmed a Menu's label in the bar,
                // measured on recordings of both: the whole capsule's mean
                // luma moved ~10 in dark and ~11 in light, where the dark
                // title fading over pale glass shows less.
                let down = isHighlighted
                let dim: CGFloat = traitCollection.userInterfaceStyle == .dark ? 0.72 : 0.6
                UIView.animate(withDuration: down ? 0.1 : 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction, .curveEaseOut]) {
                    self.host.view.alpha = down ? dim : 1
                }
            }
        }

        private func capsulePreview() -> UITargetedPreview {
            let p = UIPreviewParameters()
            p.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: bounds.height / 2)
            p.backgroundColor = .clear
            return UITargetedPreview(view: self, parameters: p)
        }

        /// Whole before it opens, as LazyMenuButton's.
        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
            menu = makeMenu()
            return super.contextMenuInteraction(interaction, configurationForMenuAtLocation: location)
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
            capsulePreview()
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
            capsulePreview()
        }
    }
}

/// An agent's state as a dot. One waiting on you breathes out a soft ring,
/// so it reads from across the screen without shouting.
struct AgentStatusDot: View {
    let status: AgentStatus
    /// Visual effects off (or Reduce Motion): the colour alone.
    @PlainEffects private var reduceMotion

    var body: some View {
        Circle()
            .fill(status.color)
            .frame(width: 7, height: 7)
            .background {
                if status == .blocked && !reduceMotion {
                    // Core Animation, not a PhaseAnimator (see PulseRing).
                    PulseRing(color: status.color)
                }
            }
            .animation(Motion.snappy, value: status)
    }
}

extension AgentStatus {
    var color: Color {
        switch self {
        case .blocked: Theme.Status.waiting
        case .working: Theme.Text.secondary
        // Green, as on desktop: the light theme's grey-teal accent sat too
        // close to the grey of an agent at work to tell the two apart.
        case .done: Theme.Status.done
        case .idle, .unknown: .clear
        }
    }
}

/// Why a pane that has been talking has no chat: which pane, the folder and
/// session folders the Mac looked in, and what stopped it, with what helps.
private struct SessionMissText: View {
    let pane: HerdrPane
    let miss: AgentChatModel.SessionMiss?

    var body: some View {
        VStack(spacing: 10) {
            if let miss, let thread = miss.thread, !miss.rivals.isEmpty {
                Text("Another \(pane.agentName) tab in this folder, \(miss.rivals.joined(separator: ", ")), could have started the same session (\(String(thread.prefix(8)))), so Biny won't guess which pane it belongs to.")
                Text("Send a message in this pane, or close the other tab, and Biny will pick up the session that answers.")
            } else if miss != nil {
                Text("No \(pane.agentName) session in this folder has started since this pane opened.")
            } else {
                Text("Biny can't tell which \(pane.agentName) session this pane is in yet.")
            }
            VStack(spacing: 2) {
                Text("Pane \(pane.id)")
                if let miss {
                    Text(miss.cwd).truncationMode(.middle)
                    if !miss.searched.isEmpty {
                        Text("Looked in \(miss.searched.joined(separator: ", "))")
                    }
                }
            }
            .font(.caption.monospaced())
            .foregroundStyle(.secondary)
            .lineLimit(2)
            .textSelection(.enabled)
        }
    }
}

// MARK: - Chat

private struct AgentChatView: View {
    @AppEnvironment private var app
    @Environment(\.herdrComputer) private var computer
    @Environment(\.scenePhase) private var scenePhase
    @Environment(Lightbox.self) private var lightbox: Lightbox?
    @Environment(\.openURL) private var openURL
    @Environment(\.openOnComputer) private var openOnComputer
    @StillWater private var stillWater
    let agents: AgentsModel
    let pane: HerdrPane
    @State private var model: AgentChatModel
    @State private var atBottom = true
    @State private var composerFocus = 0
    /// The question just answered from the banner, which goes at once: the
    /// agent moves on. It comes back if the agent still asks, with the next
    /// question in line or this one when the answer didn't land.
    @State private var answered: PendingPrompt?
    /// Why the last answer didn't reach the Mac, for the banner coming back.
    @State private var notSent: String?
    /// The agent's screen, read as it stopped to ask, and whether that read
    /// is done (or gave up): the card comes in once, its question and
    /// command whole. Shown at once it came in as "Waiting for you", then
    /// grew to the whole command when the read landed, mid-entrance, and
    /// the band and the conversation behind it moved again with it.
    @State private var askScreen: String?
    @State private var askRead = false
    /// The screen ends in a question the agent doesn't report itself
    /// blocked on: pi's /model and its extensions' lists, Claude Code's own
    /// dialogs ("Teach auto mode about your environment?"). They leave the
    /// pane idle or working, so the card never came up.
    @State private var screenAsks = false
    /// agy, blocked, shows its input box: herdr's own screen rules call idle
    /// agy blocked when its answer ends in a numbered list, and nothing waits
    /// (X: @Orz_C). desktop-native's hdcPaneSt.boxShows.
    @State private var boxShows = false
    /// herdr refused a message as the agent waits on the person: the card
    /// shows while it stays blocked, whatever the screen and the chat say
    /// (X: @_Orion0o). desktop-native's hdcPaneSt.refused.
    @State private var refused = false
    /// Where the header ends, on screen: a prompt card grows up to it.
    @State private var headerBottom: CGFloat?
    /// Bumped by the composer on each send.
    @State private var sentCount = 0
    /// Messages sent while the agent was idle and not yet in the
    /// transcript: each starts the next turn (`AgentChatGroup.turn`).
    @State private var turnOpeners: Set<String> = []
    /// The wave the last send set off, from the composer's top (SendRipple).
    @State private var ripple = SendRipple()
    /// The wake a finger leaves as it slides over the conversation.
    @State private var touchRipples = TouchRipples()
    @State private var railHeld = false
    @State private var railGrip = TurnRailGrip()
    @State private var railJumpTask: Task<Void, Never>?
    @State private var composerFrame: CGRect = .zero
    /// The reply chips over the composer, and the band they're in: the ↓
    /// sits on the chips' line when they leave room for it, rather than
    /// above the whole band (Ship and nothing else on that line).
    @State private var chipLane: CGRect?
    @State private var bandFrame: CGRect = .zero
    @State private var endTaps = 0
    /// Whether new items keep the end in view. Only the reader changes it:
    /// a drag stops following, and coming to rest at the end, sending, or
    /// the arrow resumes it. Growth alone never does, since rows that just
    /// arrived briefly push the end out of view.
    @State private var following = true
    /// The rail of the reader's own messages at the right edge: where each
    /// sits, and the one being read.
    @State private var railReading = TurnRailReading()
    /// The rows (AgentChatList), and what the header, the composer and the
    /// keyboard take from them.
    @State private var list = AgentListHandle()
    /// Rows past the loaded history that have since gone into the lazy
    /// stack: see `transcript`.
    @State private var settledLive = 0
    /// Memoizes the 8 O(N) transcript passes (`turn`, `ends`, `held`, `marks`,
    /// `grouping`, `CommandRuns`, `HerdrQuote.cites`) so unrelated `body` updates
    /// (typing in composer, find bar, status line tick) don't re-scan `model.items`.
    @State private var derivedCache = TranscriptDerivedCache()
    @State private var actions = TranscriptActions()

    /// What the rows call back with: a quote, a rewind, a cite's jump, a
    /// subagent opened, a widget's prompt. Handed down once for the chat's
    /// life, each calling the latest closure the page set. Closures made as
    /// the page was drawn were new values every time, so each item the
    /// agent wrote drew every reply, message and tool card on screen again,
    /// and a long chat lagged as it streamed (X: @Alex540545947). The
    /// composer's are here too, for the same reason (PM-433).
    @MainActor
    private final class TranscriptActions {
        var quote: (AgentQuote) -> Void = { _ in }
        /// To a message, or to one the picker asks for.
        var rewind: (String?) -> Void = { _ in }
        var edit: (String) -> Void = { _ in }
        var retry: (String) -> Void = { _ in }
        var branch: (String, HerdrRewind.BranchMode) -> Void = { _, _ in }
        var isListed: (String) -> Bool = { _ in false }
        var jump: (Cite) -> Void = { _ in }
        var openSubagent: (HerdrToolCall) -> Void = { _ in }
        var sendPrompt: (String) -> Void = { _ in }
        var resendEdited: (String, String) -> Void = { _, _ in }
        var chipsMoved: (CGRect?) -> Void = { _ in }
        var openGoal: () -> Void = {}
        var blocked: () -> Void = {}
        var sent: (String) -> Void = { _ in }

        private(set) lazy var onQuote: (AgentQuote) -> Void = { [weak self] in self?.quote($0) }
        private(set) lazy var onRewind: (String) -> Void = { [weak self] in self?.rewind($0) }
        private(set) lazy var onEdit: (String) -> Void = { [weak self] in self?.edit($0) }
        private(set) lazy var onRetry: (String) -> Void = { [weak self] in self?.retry($0) }
        private(set) lazy var onBranch: (String, HerdrRewind.BranchMode) -> Void = { [weak self] in self?.branch($0, $1) }
        private(set) lazy var jumper = CiteJumper(isListed: { [weak self] in self?.isListed($0) ?? false }, jump: { [weak self] in self?.jump($0) })
        private(set) lazy var onOpenSubagent: (HerdrToolCall) -> Void = { [weak self] in self?.openSubagent($0) }
        private(set) lazy var onSendPrompt: (String) -> Void = { [weak self] in self?.sendPrompt($0) }
        private(set) lazy var composer = AgentComposerCalls(
            rewind: { [weak self] in self?.rewind(nil) },
            resend: { [weak self] in self?.resendEdited($0, $1) },
            chipLane: { [weak self] in self?.chipsMoved($0) },
            goalLoop: { [weak self] in self?.openGoal() },
            blocked: { [weak self] in self?.blocked() },
            sent: { [weak self] in self?.sent($0) }
        )
    }

    @MainActor
    private final class TranscriptDerivedCache {
        struct Result {
            let olderGroups: [AgentChatGroup]
            let liveGroups: [AgentChatGroup]
            let ends: [String: AgentTurnEnd]
            let turnUsers: [String: String]
            let held: Set<String>
            let liveThoughtID: String?
            let marks: [TurnRailMark]
            let firstLoadedUserId: String?
            let runs: CommandRuns
            let cites: [String: [Cite]]
            let settledStepSig: String
        }

        private var lastItems: [HerdrChatItem] = []
        private var lastSending: [HerdrChatItem] = []
        private var lastTurns: [TurnRailMark]?
        private var lastRecaps: [HerdrRecap] = []
        private var lastSplit: Int = -1
        private var lastWorking: Bool = false
        private var lastOpeners: Set<String> = []
        private var lastPaneID: String = ""
        private var cached: Result?

        func cachedCites(items: [HerdrChatItem], paneID: String) -> [String: [Cite]]? {
            guard let cached, lastSending.isEmpty, paneID == lastPaneID, items == lastItems else { return nil }
            return cached.cites
        }

        func compute(
            items: [HerdrChatItem],
            sending: [HerdrChatItem],
            turns: [TurnRailMark]?,
            recaps: [HerdrRecap] = [],
            split: Int,
            working: Bool,
            openers: Set<String>,
            paneID: String
        ) -> Result {
            if let cached,
               split == lastSplit,
               working == lastWorking,
               paneID == lastPaneID,
               openers == lastOpeners,
               turns == lastTurns,
               recaps == lastRecaps,
               items == lastItems,
               sending == lastSending {
                return cached
            }
            #if DEBUG
            let t0 = CACurrentMediaTime()
            defer { DevPerf.derived += 1; DevPerf.derivedTime += CACurrentMediaTime() - t0 }
            #endif
            let turn = AgentChatGroup.turn(items, sending: sending, opening: openers)
            let ends = AgentTurnEnd.ends(turn, working: working)
            var turnUsers = AgentTurnEnd.turnUsers(turn)
            if let old = cached?.turnUsers, old == turnUsers { turnUsers = old }
            let held = AgentChatGroup.held(turn, working: working)
            let liveThoughtID: String? = working && turn.last?.kind == .thinking ? turn.last?.id : nil
            let marks = AgentRail.marks(items, sending: sending, all: turns)
            let firstLoadedUserId = items.first(where: { $0.kind == .user })?.id ?? sending.first?.id
            // Recaps join only what is drawn (AgentRecap.swift): the turn,
            // its footers and the rail above read the items alone.
            let placed = AgentRecaps.placed(recaps, among: items)
            // A subagent looked in on again is drawn once, at its newest notice.
            let superseded = BackgroundEvent.superseded(items)
            var olderGroups = AgentChatGroup.grouping(AgentRecaps.merged(items[..<split], placed: placed), hiding: superseded)
            // A run at the end of the older part ends at the agent's words
            // that open the live part.
            if let i = olderGroups.indices.last, olderGroups[i].items.first?.isStepOrThinking == true,
               let next = items[split...].first(where: { $0.kind != .recap }), next.kind == .assistant {
                olderGroups[i].nextTime = next.time
            }
            let liveGroups = AgentChatGroup.grouping(
                AgentRecaps.merged(items[split...], placed: placed),
                precedingTime: split > 0 ? items[split - 1].time : nil,
                hiding: superseded
            )
            // Unchanged, the ones handed down before: rows read them from
            // the environment, and a new value drew them all again.
            var runs = CommandRuns(items)
            if let old = cached?.runs, old == runs { runs = old }
            let allForCites = sending.isEmpty ? items : (items + sending)
            var cites = HerdrQuote.cites(in: allForCites, paneID: paneID)
            if let old = cached?.cites, old == cites { cites = old }
            let settledStepSig: String = {
                let trailingID = working ? (liveGroups.last ?? olderGroups.last)?.id : nil
                var count = 0
                var toolCount = 0
                var lastId = ""
                for g in olderGroups where g.isSteps && g.id != trailingID {
                    let tools = g.items.compactMap(\.tool)
                    if !tools.isEmpty && tools.allSatisfy(\.done) {
                        count += 1
                        toolCount += tools.count
                        lastId = g.id
                    }
                }
                for g in liveGroups where g.isSteps && g.id != trailingID {
                    let tools = g.items.compactMap(\.tool)
                    if !tools.isEmpty && tools.allSatisfy(\.done) {
                        count += 1
                        toolCount += tools.count
                        lastId = g.id
                    }
                }
                return "\(paneID)|\(count)|\(toolCount)|\(lastId)"
            }()
            let res = Result(
                olderGroups: olderGroups,
                liveGroups: liveGroups,
                ends: ends,
                turnUsers: turnUsers,
                held: held,
                liveThoughtID: liveThoughtID,
                marks: marks,
                firstLoadedUserId: firstLoadedUserId,
                runs: runs,
                cites: cites,
                settledStepSig: settledStepSig
            )
            lastItems = items
            lastSending = sending
            lastTurns = turns
            lastRecaps = recaps
            lastSplit = split
            lastWorking = working
            lastOpeners = openers
            lastPaneID = paneID
            cached = res
            return res
        }
    }
    /// What Claude Code offers to send next, read off its prompt line.
    @State private var suggestion: String?
    /// The replies the finished turn suggests, by the turn they answer (readReplies).
    @State private var turnReplies: TurnReplies?
    /// The last turn asked about: one that has no replies to offer isn't
    /// kept as state, but isn't asked about again either.
    @State private var askedReplies = AskedTurn()
    /// An error agy printed only in its terminal, after the last message sent.
    @State private var failure: ScreenFailure?
    /// The prompt a Stop gave back, on its way to the message field.
    @State private var restoredPrompt: RestoredPrompt?
    /// The goal and loop sheet (AgentGoal.swift), and a command it sends.
    @State private var goalSheet: GoalSheetRequest?
    @State private var goalCommand: ComposerCommand?
    /// The scheduled send's sheet, opened from its strip to change it.
    @State private var scheduleShown = false
    /// Why Send Now or cancelling the scheduled send didn't go.
    @State private var scheduleFailure: String?
    /// The list of subagents at work, unfolded from their pill.
    @State private var subagentsShown = ProcessInfo.processInfo.environment["BINY_DEV_SUBAGENTS_OPEN"] == "1"
    /// The subagent whose transcript is open.
    @State private var openSubagent: HerdrToolCall?
    /// The calls the subagents at work wait on (`watchSubagentCalls`).
    @State private var subagentCalls: [HerdrToolCall] = []
    /// The line the agent shows above its input box while it works.
    @State private var statusLine: AgentStatusLine?
    /// When the agent's own counter says this step started.
    @State private var elapsedFrom: Date?
    /// The global todo list's fold and dismiss state.
    @State private var planShown = ProcessInfo.processInfo.environment["BINY_DEV_PLAN_OPEN"] == "1"
    @State private var planAllDone = false
    @State private var planDismissedSig = ""
    /// Stop was pressed and the agent hasn't stopped yet.
    @State private var stopping = false
    /// The latest tap on Stop, and what it is doing.
    @State private var stopTap: Date?
    @State private var stopRun: Task<Void, Never>?
    @State private var stopFailure: String?
    /// The bubble wrap is out, since this turn's start.
    @State private var bubbles: Date?
    /// The working bar has been at it long enough to offer them…
    @State private var hint = GamesHintDue()
    @AppStorage(GamesHint.offKey) private var gamesHintOff = false
    @AppStorage(GamesHint.snoozedUntilKey) private var gamesHintSnoozedUntil: Double = 0
    /// …and they've been taken up this turn.
    @State private var bubblesOpened = false
    /// The passages the message being written quotes, in the order added.
    @State private var quotes: [AgentQuote] = []
    /// Rewind (AgentRewind.swift): the sheet, and a rewind done on its way
    /// to the composer.
    @State private var rewinding: RewindRequest?
    @State private var rewound: RewoundPrompt?
    /// Edit and Retry (AgentResend.swift): a message back in the composer
    /// to change, a resend under way (one at a time), one that didn't go.
    @State private var editing: HerdrEdit?
    @State private var resending = false
    @State private var branching = false
    @State private var resendFailure: ResendFailure?
    /// A cite card tapped: the jump to its source, and the source's
    /// passage marked (or, not found there, the row lit) for a moment.
    @State private var citeJump: AgentCiteJump?
    @State private var markedRow: String?
    @State private var citeMark: CiteMark?
    @State private var flashedRow: String?
    @State private var impactToken = 0
    /// New non-user transcript items that arrived while the reader is scrolled up.
    @State private var unseenBelow = 0
    /// The find bar (AgentFind.swift): open, what it looks for, the
    /// matches in the loaded chat and the current one.
    @State private var finding = false
    @State private var findQuery = ""
    @State private var findHits: [AgentFindHit] = []
    @State private var findIndex = 0
    /// Whether a new query starts at the latest match: nil until the next
    /// query asks where the reader is. Find's own scrolls (a query's first
    /// letters, a step) also move the chat to its end or away from it; the
    /// reader didn't, so they don't count.
    @State private var findFromEnd: Bool?
    @State private var findFocus = 0
    /// Bumped to scroll the current match into view.
    @State private var findReveal = 0
    /// Times the current match changed, the last at findPopAt: its mark
    /// pops once each time (AgentFindRenderer).
    @State private var findPop = 0
    @State private var findPopAt = Date.distantPast
    @State private var findLoading = false
    @State private var findCache = AgentFind.ShownCache()
    /// The swarm this pane is in (AgentSwarm*.swift), and its sheet.
    @State private var swarm = SwarmModel()
    /// The threads this chat leads, and the lead leading it (the page's).
    let lead: LeadModel
    @State private var leadShown = false
    /// The legion operation this pane commands or fights in, and its battle sheet.
    @State private var legion = LegionModel()
    @State private var legionShown = false
    @State private var swarmShown = !(ProcessInfo.processInfo.environment["BINY_DEV_SWARM_TAB"] ?? "").isEmpty
    /// A member's pane picked in the sheet, opened once the sheet is gone.
    @State private var swarmPane: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// A software keyboard stands under the band (KeyboardDocked).
    @State private var keyboardDocked = false
    /// A phone's keyboard is up: what floats over the composer folds away
    /// so the transcript keeps some room. Not an iPad's, which has the
    /// height to spare, and whose hardware keyboard's bar counts as docked.
    private var keyboardCrowds: Bool { keyboardDocked && sizeClass != .regular }

    /// How far the band reaches below where it rests (the composer's own
    /// 8pt under it): beside a sidebar (regular width), down to the
    /// sidebar's search field's line (BottomLine), so the composer's lower
    /// edge and the field's are level — on an iPad, 12pt lower than the
    /// band's 8pt over the safe area; beside a Duo's rail, 18pt lower, level
    /// with the foot of its tabs. Not on the keyboard, nor on a phone held
    /// upright, with nothing beside it to meet.
    private var bandSink: CGFloat { BottomLine.sink(sizeClass, rail: rail, keyboard: keyboardDocked) }
    /// The page stands beside a Duo's rail (the page's RailProbe).
    let rail: Bool

    /// Bumped by the page's Find in Chat.
    let findRequest: Int
    /// A passage picked in the pane's Files (AgentFileQuote): a quote goes
    /// over the composer, a reference beside its files.
    @Binding var fileQuote: AgentFileQuote?
    /// Flips the page to the pane's screen.
    let showScreen: () -> Void

    init(agents: AgentsModel, pane: HerdrPane, lead: LeadModel, rail: Bool = false, findRequest: Int = 0, fileQuote: Binding<AgentFileQuote?> = .constant(nil), showScreen: @escaping () -> Void) {
        self.agents = agents
        self.pane = pane
        self.lead = lead
        self.rail = rail
        self.findRequest = findRequest
        self._fileQuote = fileQuote
        self.showScreen = showScreen
        _model = State(initialValue: agents.chatModel(for: pane.id))
        #if DEBUG
        // A quote waiting in the composer, for a simulator run: BINY_DEV_HERDR_QUOTE=1.
        if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_QUOTE"] == "1" {
            let passage = "Only a target past 15 needs a slice"
            var qs = [AgentQuote(cite: Cite(messageId: "c7", threadId: pane.id, text: passage,
                                            prefix: "…so nothing was missing there. ", suffix: " the framework didn't have."), text: passage)]
            // BINY_DEV_HERDR_QUOTES=2: a second card under the first.
            if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_QUOTES"] == "2" {
                let second = "the linker skips it"
                qs.append(AgentQuote(cite: Cite(messageId: "c7", threadId: pane.id, text: second, prefix: "…an iOS 15 slice, so ", suffix: "."), text: second))
            }
            _quotes = State(initialValue: qs)
        }
        #endif
    }

    /// The swarm's and the lead's strips over the composer, each when
    /// there is one.
    @ViewBuilder private var strips: some View {
        if let snap = swarm.snap {
            AgentSwarmStrip(snap: snap) { swarmShown = true }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.floatUp)
        }
        // The squad stands for the threads the pane leads: it says more.
        if legion.shows, let v = legion.view {
            LegionBar(view: v) { legionShown = true }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.floatUp)
        } else if lead.showsStrip, let links = lead.links {
            LeadStrip(links: links) { leadShown = true }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.floatUp)
        }
        todoStrip
    }

    @ViewBuilder private var todoStrip: some View {
        if let plan, planDismissedSig != plan.signature {
            AgentTodoBar(plan: plan, working: showsWorking, expanded: $planShown) {
                Haptics.selection()
                withAnimation(Motion.settle) {
                    planDismissedSig = plan.signature
                    planShown = false
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .transition(.floatUp)
        }
    }

    private func resetTodoState() {
        planAllDone = false
        planDismissedSig = ""
        if ProcessInfo.processInfo.environment["BINY_DEV_PLAN_OPEN"] != "1" {
            planShown = false
        }
    }

    private func syncTodoState(sig: String?) {
        guard let plan, let sig else {
            resetTodoState()
            return
        }
        if !planDismissedSig.isEmpty && planDismissedSig != sig {
            planDismissedSig = ""
        }
        if !planAllDone && plan.allDone {
            planShown = false
        }
        planAllDone = plan.allDone
    }

    private func changeScheduledSend(_ change: @escaping @MainActor () async throws -> Void) {
        Task {
            do { try await change() } catch { scheduleFailure = error.localizedDescription }
        }
    }

    /// Asked of the pane's own computer, then, for another one's pane, of
    /// the Mac on screen, whose legion may command it.
    private var legionContext: LegionContext? {
        LegionContext.herdr(pane: pane.id, scope: computer, computerId: computer.flatMap { id in app.pairings.first { $0.id == id }?.pushKey })
    }

    #if DEBUG
    /// BINY_DEV_HERDR_PICKER_TICK=1: the page redraws four times a second,
    /// as it does while an agent works (AgentPickerMenuScrollUITests).
    @State private var devRedraw = 0
    #endif

    var body: some View {
        #if DEBUG
        let _ = DevPerf.chat()
        let _ = devRedraw
        #endif
        let content = Group {
            switch model.phase {
            case .loading where model.items.isEmpty && model.sending.isEmpty:
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            // A new chat's first message shows the moment it's sent, before
            // the agent has written a transcript.
            case .unavailable(let code) where model.items.isEmpty && model.sending.isEmpty:
                ContentUnavailableView {
                    Label("No conversation yet", systemImage: "bubble.left.and.text.bubble.right")
                } description: {
                    switch code {
                    case "transcript_not_found": Text("The agent hasn't written anything in this session yet.")
                    // An agent on another machine hc can't read files on.
                    case "remote_unavailable": Text("Biny can't read \(pane.agentName)'s chat on the computer it runs on. Use the screen view instead.")
                    // It has been talking, so "send it a message" would be wrong: Biny hasn't found its session yet.
                    // Say which pane, where the Mac looked and why it didn't match.
                    case "no_agent_session" where pane.opensInChat && ([.working, .done, .blocked].contains(pane.agentStatus) || model.miss?.thread != nil):
                        SessionMissText(pane: pane, miss: model.miss)
                    case "no_agent_session" where pane.opensInChat: Text("Send \(pane.agentName) a message to start.")
                    // A Biny on the Mac older than this agent's support.
                    case "unsupported_agent" where pane.agent == "pi" || pane.agent == "codex":
                        Text("Update Biny on your computer to read \(pane.agent == "pi" ? "pi" : "Codex")'s chats here. Use the screen view until then.")
                    default: Text("This pane's agent doesn't share a transcript. Use the screen view instead.")
                    }
                }
                .dismissesKeyboard()
            case .failed(let message) where model.items.isEmpty && model.sending.isEmpty:
                ContentUnavailableView("Couldn't load the chat", systemImage: "wifi.exclamationmark", description: Text(message))
                    .dismissesKeyboard()
            // Read, and nothing in it: a page with no rows says so. With
            // turns known or the agent at work, its rows are on their way.
            case .ready where model.items.isEmpty && model.sending.isEmpty && failure == nil:
                if turnWorking || model.turns?.isEmpty == false {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).dismissesKeyboard()
                } else {
                    ContentUnavailableView {
                        Label("No conversation yet", systemImage: "bubble.left.and.text.bubble.right")
                    } description: {
                        Text("Send \(pane.agentName) a message to start.")
                    }
                    .dismissesKeyboard()
                }
            default:
                transcript
            }
        }
        // The header's bottom edge, on screen: a prompt card grows up to it.
        // The transcript may start below the header or reach under it, and
        // either way its top inset still names the header's height.
        .onGeometryChange(for: CGFloat.self) { max($0.frame(in: .global).minY, $0.safeAreaInsets.top).rounded() } action: {
            headerBottom = $0
        }
        // Under the title while the chat has a goal or a loop.
        .safeAreaInset(edge: .top, spacing: 0) {
            if agents.ongoingSupported, let ongoing = agents.ongoing[pane.id] {
                GoalChip(ongoing: ongoing) { goalSheet = GoalSheetRequest() }
                    .padding(.top, 6)
                    .padding(.bottom, 4)
                    .frame(maxWidth: .infinity)
                    .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: .top)))
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.24), value: agents.ongoing[pane.id] == nil)
        .task(id: "\(app.connectionGeneration)|\(pane.id)|ongoing") {
            guard GoalCommand.supports(pane.agent) else { return }
            await agents.loadOngoing(pane: pane.id)
            #if DEBUG
            switch ProcessInfo.processInfo.environment["BINY_DEV_HERDR_GOAL"] {
            case "sheet":
                try? await Task.sleep(for: .seconds(1.5))
                goalSheet = GoalSheetRequest()
            case "editor", "loop":
                try? await Task.sleep(for: .seconds(1.5))
                let loop = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_GOAL"] == "loop"
                goalSheet = GoalSheetRequest(draft: GoalDraft(kind: loop ? .loop : .goal, text: loop ? "/babysit-prs" : "All tests in BinyTests pass on the iOS 27.2 simulator"))
            default: break
            }
            #endif
        }
        // Recaps (AgentRecap.swift): the ones made so far as the chat opens,
        // then a new one if the agent is idle. Again on coming back to the
        // app with the chat on screen; the model keeps it to once a minute.
        .task(id: "\(app.connectionGeneration)|\(pane.id)|recap|\(scenePhase == .active)|\(model.phase == .ready)") {
            guard scenePhase == .active, model.phase == .ready, model.recapSupported else { return }
            let backend = agents.backend
            await model.loadRecaps(backend)
            guard !Task.isCancelled, !turnWorking, !HerdrChatItem.busy(model.items) else { return }
            await model.makeRecap(backend)
        }
        .sheet(item: $goalSheet) { request in
            GoalSheet(agents: agents, pane: pane, draft: request.draft) { command in
                goalCommand = ComposerCommand(text: command)
                agents.ongoingChanged(pane: pane.id)
            }
        }
        .sheet(isPresented: $scheduleShown) {
            AgentScheduledSendSheet(agents: agents, pane: pane, current: pane.scheduledSend)
        }
        #if DEBUG
        // BINY_DEV_HERDR_SCHEDSEND=<pane>:sheet: the strip's sheet opens.
        .task(id: pane.id) {
            guard ProcessInfo.processInfo.environment["BINY_DEV_HERDR_SCHEDSEND"] == "\(pane.id):sheet" else { return }
            try? await Task.sleep(for: .seconds(1.5))
            scheduleShown = true
        }
        #endif
        .alert(Text(scheduleFailure ?? ""), isPresented: Binding(get: { scheduleFailure != nil }, set: { if !$0 { scheduleFailure = nil } })) {}
        .alert("Couldn't stop the agent", isPresented: Binding(get: { stopFailure != nil }, set: { if !$0 { stopFailure = nil } })) {} message: {
            Text(stopFailure ?? "")
        }
        .leadLinks(lead, context: LeadContext.herdr(pane: pane.id, scope: computer), allowsLeadMode: true, sheetShown: $leadShown)
        .legion(legion, context: legionContext, sheetShown: $legionShown)
        let banded = content
        .bottomBand {
            // Glass that floats over the transcript, as in Biny's own chats.
            VStack(spacing: 0) {
                if finding {
                    AgentFindBar(query: $findQuery, index: findHits.isEmpty ? nil : findIndex, count: findHits.count,
                                 hasOlder: model.hasOlder, loadingOlder: findLoading, focusRequest: findFocus,
                                 step: findStep, close: closeFind)
                        .transition(.opacity)
                }
                VStack(spacing: 8) {
                    if !model.queued.isEmpty {
                        AgentQueuedStack(queued: model.queued, sendNow: pane.agent == "claude" ? { [agents, pane] in
                            do { try await agents.sendKeys(pane, HerdrQueue.sendNowKeys) } catch { Haptics.notify(.error) }
                        } : nil).transition(.floatUp)
                    }
                    // With the keyboard up the composer has the room: the
                    // strips wait under it (X: @Orz_C).
                    if !finding && !keyboardCrowds { strips }
                    if let restart, restart.phase != .done {
                        RestartBar(restart: restart, showScreen: showScreen, dismiss: { agents.dismissRestart(pane.id) }) {
                            agents.dismissRestart(pane.id)
                            agents.restartAgent(pane, thenPrompt: restart.thenPrompt)
                        }
                        .transition(.floatUp)
                    } else if pane.usageLimit != nil || pane.isSnoozed() {
                        AgentSnoozeRecoveryBar(pane: pane, agents: agents, chat: model)
                            .transition(.floatUp)
                    } else if asking && answered == nil && askRead {
                        AgentPromptBanner(agents: agents, pane: pane, pending: pendingCalls, firstScreen: askScreen, notSent: notSent) { prompt in
                            notSent = nil
                            withAnimation(Motion.snappy) { answered = prompt }
                        } onNotSent: { reason in
                            notSent = reason
                            withAnimation(Motion.snappy) { answered = nil }
                        } onChat: {
                            composerFocus += 1
                        }
                        .environment(\.promptRoom, headerBottom.flatMap { composerFrame.height > 0 ? PromptRoom(ceiling: $0, floor: composerFrame.minY - 8) : nil })
                        // In, only the card moves (its own animation, GPU
                        // work): the band takes its height at once. Animated,
                        // the band grew over the whole entrance, a card
                        // most of the screen tall was wiped in from the
                        // bottom by its clip, and the conversation's scroll
                        // view, the band's safe area, was resized and laid
                        // out again on every frame.
                        .transition(promptEntrance)
                    } else if showsWorking || !subagents.isEmpty || pane.agentStatus == .blocked && !asking && !(boxShows && !HerdrChatItem.busy(model.items + model.sending)) {
                        if subagentsShown && !subagents.isEmpty {
                            SubagentList(subagents: subagents) { openSubagent = $0 }
                                .padding(.horizontal, Theme.Spacing.gutter)
                                .transition(.asymmetric(
                                    insertion: .scale(scale: 0.2, anchor: .bottomLeading).combined(with: .opacity),
                                    removal: .scale(scale: 0.2, anchor: .bottomLeading).combined(with: .opacity)
                                ))
                        }
                        // The hint stands over the bar, its tail at Biny. It's
                        // in the band, not floated over the transcript: the
                        // band's glass bar takes touches only inside itself.
                        // Only this is made again as the hint comes due.
                        Watching {
                            let hintDue = hint.due || GamesHintDue.already(turnStart)
                            VStack(alignment: .bubbleTip, spacing: 6) {
                                if showsWorking && hintDue && !bubblesOpened && !stopping && !keyboardCrowds
                                    && GamesHint.shows(off: gamesHintOff, snoozedUntil: gamesHintSnoozedUntil) {
                                    BubbleWrapTip {
                                        bubblesOpened = true
                                        Haptics.selection()
                                        bubbles = turnStart ?? .now
                                    } close: {
                                        Haptics.selection()
                                        gamesHintSnoozedUntil = Date.now.addingTimeInterval(GamesHint.snooze).timeIntervalSince1970
                                    }
                                    .alignmentGuide(.bubbleTip) { $0[.leading] + BubbleWrapTip.tailX }
                                    .padding(.horizontal, Theme.Spacing.gutter)
                                    .transition(.scale(scale: 0.92, anchor: .bottomLeading).combined(with: .opacity))
                                }
                                // Background subagents outlive the turn that started them,
                                // so their pill stands alone once the bar goes.
                                HStack(spacing: 8) {
                                    if !subagents.isEmpty {
                                        SubagentPill(count: subagents.count, expanded: $subagentsShown)
                                            .transition(.scale(scale: 0.4, anchor: .leading).combined(with: .opacity))
                                    }
                                    if showsWorking {
                                        WorkingBar(agents: agents, pane: pane, activity: statusLine?.text ?? activity, turnStart: turnStart, stopping: stopping, stop: stop,
                                                   hint: hint) { start in
                                            bubblesOpened = true
                                            bubbles = start
                                        }
                                        .alignmentGuide(.bubbleTip) { $0[.leading] + WorkingBar.binyX }
                                        .transition(.floatUp)
                                    } else {
                                        Spacer(minLength: 0)
                                    }
                                }
                                .frame(height: 44)
                                .padding(.horizontal, Theme.Spacing.gutter)
                            }
                            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.24), value: hintDue && !bubblesOpened && !keyboardCrowds && GamesHint.shows(off: gamesHintOff, snoozedUntil: gamesHintSnoozedUntil))
                        }
                        .transition(.floatUp)
                    }
                    // What the computer will type in, and when (AgentScheduledSend.swift).
                    if let send = pane.scheduledSend {
                        ScheduledSendStrip(send: send, edit: { scheduleShown = true }, sendNow: {
                            changeScheduledSend { try await agents.setScheduledSend(pane, text: send.text, at: Date()) }
                        }, cancel: {
                            changeScheduledSend { try await agents.cancelScheduledSend(pane) }
                        })
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .transition(.floatUp)
                    }
                    AgentComposer(agents: agents, pane: pane, chat: model, offline: !agents.connected, placeholder: lead.leadModeOn ? Lead.placeholder : pane.agent.map { String(localized: "Message \($0.capitalized)") } ?? String(localized: "Message"),
                                  replies: replies, ships: ships,
                                  focusRequest: composerFocus, restoredPrompt: restoredPrompt, quotes: $quotes, fileReference: $fileQuote,
                                  rewindable: rewindable, rewound: rewound,
                                  editing: $editing, resendFailure: resendFailure,
                                  command: goalCommand,
                                  offersGoalLoop: app.settings.shows(.goals) && GoalCommand.supports(pane.agent) && agents.ongoingSupported,
                                  offersScheduledSend: app.settings.shows(.scheduledSend),
                                  calls: actions.composer,
                                  bound: .init(quotes: quotes, file: fileQuote?.token, editing: editing?.id))
                    .equatable()
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { composerFrame = $0 }
                }
                .animation(Motion.settle, value: pane.agentStatus)
                .animation(Motion.settle, value: model.queued.isEmpty)
                .animation(Motion.settle, value: restart?.phase)
                .animation(Motion.settle, value: subagents.isEmpty)
                .animation(Motion.settle, value: showsWorking)
                .animation(Motion.settle, value: plan?.signature ?? "")
                .animation(Motion.settle, value: planDismissedSig)
                .animation(Swarm.enter, value: swarm.snap == nil)
                .animation(Lead.enter, value: lead.showsStrip)
                .animation(Lead.enter, value: legion.shows)
                .animation(Lead.enter, value: pane.scheduledSend)
                .onChange(of: subagents.isEmpty) { _, empty in if empty { subagentsShown = false } }
                .onChange(of: showsWorking) { _, now in if !now { bubblesOpened = false } }
                .pageSheet(item: $openSubagent) { AgentSubagentSheet(paneID: pane.id, tool: $0) }
                .pageSheet(isPresented: Binding { bubbles != nil } set: { if !$0 { bubbles = nil } }) {
                    BubbleWrapSheet(agentName: pane.agentName, status: pane.agentStatus, working: showsWorking,
                                    needsYou: asking && answered == nil,
                                    activity: statusLine?.text ?? activity, start: bubbles ?? .now)
                }
                // Finding, the bar stands in the composer's place. The composer
                // stays (folded away), so its draft, its photos on their way up
                // and the banner's state are all there when the bar closes.
                .frame(height: finding ? 0 : nil, alignment: .top)
                // Clipped only while folded: a pressed glass pill swells past
                // the band's top edge, and a plain clip cut its top off.
                .clipShape(Rectangle().inset(by: finding ? 0 : -60))
                .opacity(finding ? 0 : 1)
                .allowsHitTesting(!finding)
                .accessibilityHidden(finding)
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { bandFrame = $0 }
            // On the chips' line, centred on them, at the trailing edge.
            .overlay(alignment: .topTrailing) {
                ZStack {
                    if showsEndArrow, let lane = arrowLane {
                        endArrow
                            .padding(.trailing, 16)
                            .offset(y: lane.midY - bandFrame.minY - Self.endArrowSize / 2)
                    }
                }
                .animation(Motion.snappy, value: showsEndArrow)
            }
            .readableColumn()
            .background { if #unavailable(iOS 26) { Rectangle().fill(.bar).ignoresSafeArea() } }
        }
        .overlay { ChristmasSnow(greeted: model.greeting.said) }
        // A send's words fly from the composer to their bubble, over both.
        .overlay {
            SendFlightLayer(flight: model.flight, bubble: SendFlightBubble(inset: CGSize(width: 14, height: 10), radius: Theme.Radius.bubble, fill: Theme.Bubble.user)) { words in
                LinkedText(text: words)
                    .font(.message)
                    .foregroundStyle(Theme.Bubble.userText)
                    .tint(Theme.Bubble.userText)
            }
            .ignoresSafeArea()
        }
        // Sunk, the pane's safe area ends higher in the home indicator's
        // strip, and the band's bar rests on it, its frame reaching as low
        // as its glass. On iOS 26.1+ a bar takes touches only inside the
        // safe area it rests on: pushed past it (a negative padding, or
        // ignoring the safe area inside the band) the composer's lowest
        // points were dead. The band's fade, the safe area the transcript
        // scrolls to and the cards above the composer follow it down.
        .safeAreaPadding(.bottom, bandSink > 0 ? max(0, BottomLine.homeInset - bandSink) : 0)
        .ignoresSafeArea(.container, edges: bandSink > 0 ? .bottom : [])
        .animation(Motion.snappy, value: bandSink)
        .modifier(KeyboardDocked(docked: $keyboardDocked))
        let wired = banded
        // ⌘F from a hardware keyboard, as on the desktop.
        .background {
            ZStack {
                Button { openFind() } label: { EmptyView() }
                    .keyboardShortcut("f", modifiers: .command)
            }
            .frame(width: 0, height: 0)
            .opacity(0)
            .accessibilityElement(children: .ignore)
            .accessibilityHidden(true)
        }
        .onChange(of: findRequest) { openFind() }
        // Quote from Files: over the composer, as a passage quoted from a
        // message; a reference is the composer's to take.
        .onChange(of: fileQuote?.token, initial: true) {
            guard let q = fileQuote, q.kind == .quote else { return }
            withAnimation(Motion.snappy) { HerdrQuote.add(q.agentQuote(paneID: pane.id), to: &quotes) }
            composerFocus += 1
            fileQuote = nil
        }
        .onChange(of: findKey) { old, new in refind(queryChanged: old.query != new.query || old.open != new.open) }
        .task(id: app.connectionGeneration) {
            let backend = agents.backend
            await model.run(backend)
        }
        .task(id: "\(app.connectionGeneration)|\(pane.id)") {
            let backend = agents.backend
            await swarm.run(backend, pane: pane.id)
        }
        .sheet(isPresented: $swarmShown, onDismiss: {
            guard let id = swarmPane else { return }
            swarmPane = nil
            guard id != pane.id else { return }
            app.requestedPush = true
            app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(id, computer))
        }) {
            AgentSwarmSheet(model: swarm, tab: SwarmTab(rawValue: ProcessInfo.processInfo.environment["BINY_DEV_SWARM_TAB"] ?? "") ?? .overview) { id in
                swarmPane = id
                swarmShown = false
            }
            .presentationDetents([.large])
            .swarmFormSizing()
        }
        .sheet(item: $rewinding) { request in
            if let backend = Optional(agents.backend) {
                AgentRewindSheet(backend: backend, paneID: pane.id, messageID: request.messageID) { mode, done, messageID in
                    // Claude Code's way: the message is back, to send again or
                    // change; a quote it opened with back over the composer,
                    // as it was sent.
                    var text = mode == .code ? nil : done.text
                    if let said = text, let split = HerdrQuote.splitAll(said),
                       let at = model.items.firstIndex(where: { $0.id == messageID }) {
                        quotes = HerdrQuote.agentQuotes(split.quotes, in: model.items[..<at], paneID: pane.id)
                        text = split.rest
                    }
                    rewound = RewoundPrompt(text: text, notice: HerdrRewind.notice(mode, files: done.files))
                    // The chat goes on in a cut session; the stream says so,
                    // and the chat starts over from it.
                    if mode != .code { model.nudge() }
                }
            }
        }
        .task(id: pane.agentStatus) { await readSuggestion() }
        .task(id: "\(app.connectionGeneration)|\(pane.id)|replies|\(lastTurnKey ?? "")|\(turnWorking)") { await readReplies() }
        let withTodoSync = wired
            .onChange(of: model.generation) { _, _ in resetTodoState() }
            .onChange(of: plan?.signature) { _, sig in syncTodoState(sig: sig) }
        return withTodoSync
        .task(id: FailureKey(status: pane.agentStatus, last: model.items.last?.id, sending: model.sending.count)) { await readFailure() }
        .onChange(of: pane.agentStatus) { answered = nil; stopping = false }
        .task(id: asking) { await readAsk() }
        .task(id: "\(pane.id)|\(pane.agent ?? "")|\(pane.agentStatus)") { await watchScreenAsk() }
        .task(id: answered) { await watchAnswered() }
        .task(id: "\(pane.agentStatus == .blocked)|\(subagents.suffix(8).compactMap(\.tool?.id))") { await watchSubagentCalls() }
        .task(id: "\(app.connectionGeneration)|\(pane.id)|\(pane.sessionID ?? "")|\(pane.agentStatus)") { await readStatusLine() }
        .onChange(of: pane.agentStatus, initial: true) { model.setWorking(pane.agentStatus == .working) }
        .onChange(of: pane.agentStatus) { model.nudge() }
        .onChange(of: pane.sessionID) {
            model.syncSession(pane.sessionID)
            model.nudge()
        }
        .onChange(of: sentCount) { model.nudge() }
        .onChange(of: restart?.started, initial: true) {
            agents.anchorRestart(pane.id, after: model.items.last?.id)
        }
        // The new process writes to the same session; read it promptly.
        .onChange(of: restart?.phase) { model.nudge() }
        .onAppear { [model] in lightbox?.gallery = { model.items.flatMap { $0.imageURLs + $0.sentImageURLs(pane: model.paneID) } } }
        #if DEBUG
        .task {
            guard ProcessInfo.processInfo.environment["BINY_DEV_HERDR_PICKER_TICK"] == "1" else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                devRedraw &+= 1
            }
        }
        .task {
            await devEdit()
            // A restart for a simulator run: BINY_DEV_RESTART=1, or =continue.
            guard let dev = ProcessInfo.processInfo.environment["BINY_DEV_RESTART"], !Self.devRestarted else { return }
            Self.devRestarted = true
            try? await Task.sleep(for: .seconds(4))
            agents.restartAgent(pane, thenPrompt: dev == "continue" ? String(localized: "Continue") : nil)
        }
        #endif
    }

    #if DEBUG
    private static var devRestarted = false

    /// BINY_DEV_HERDR_EDIT=1: the chat's last message goes back into the
    /// composer to edit, as its menu's Edit does.
    private func devEdit() async {
        guard ProcessInfo.processInfo.environment["BINY_DEV_HERDR_EDIT"] == "1" else { return }
        for _ in 0..<40 {
            try? await Task.sleep(for: .milliseconds(250))
            if let last = model.items.last(where: { $0.kind == .user && !$0.queued && !$0.id.hasPrefix("sending-") }) {
                beginEdit(last.id)
                return
            }
        }
    }
    #endif

    private var restart: AgentRestart? { agents.restarts[pane.id] }

    /// Its messages can be rewound to (AgentRewind.swift), as on the desktop.
    private var rewindable: Bool { HerdrRewind.rewindable(pane) }
    /// Its session can be forked into a new tab (POST /api/herdr/branch).
    private var branchable: Bool { HerdrRewind.branchable(pane) }

    /// Branch: fork the session at `messageID` into a new tab and open it.
    private func branch(_ messageID: String, mode: HerdrRewind.BranchMode) {
        guard !branching else { return }
        branching = true
        Task {
            defer { branching = false }
            do {
                let done = try await HerdrRewind.branch(agents.backend, pane: pane.id, message: messageID, mode: mode)
                if let text = done.text, !text.isEmpty {
                    AgentComposerDrafts.saveText(done.paneID, text, mac: computer ?? MacScope.current)
                }
                Haptics.impact(.light)
                app.requestedPush = true
                app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(done.paneID, computer))
            } catch {
                Haptics.notify(.error)
                resendFailure = ResendFailure(message: error.localizedDescription, text: nil)
            }
        }
    }

    /// Edit: the message back in the composer, its quote over it, as a
    /// rewind brings it back; sent, it goes in its own place (resend).
    private func beginEdit(_ messageID: String) {
        guard let at = model.items.firstIndex(where: { $0.id == messageID }), let raw = model.items[at].text else { return }
        let said = AgentQueuedStack.display(raw)
        var text = said
        var quoted: [AgentQuote] = []
        if let split = HerdrQuote.splitAll(said) {
            quoted = HerdrQuote.agentQuotes(split.quotes, in: model.items[..<at], paneID: pane.id)
            text = split.rest
        }
        withAnimation(Motion.snappy) { editing = HerdrEdit(messageID: messageID, text: text, quotes: quoted) }
        composerFocus += 1
    }

    /// Retry (and an edit sent): the agent stopped if it works, the
    /// conversation rewound to before the message (the code stays), and the
    /// message, as it was or as `edited`, sent to the agent once it's back.
    private func resend(_ messageID: String, edited: String? = nil) {
        guard !resending else {
            // An edit isn't lost to a resend still under way.
            if let edited { resendFailure = ResendFailure(message: String(localized: "Another message is being sent again. Try again in a moment."), text: edited) }
            return
        }
        let original = model.items.first { $0.id == messageID }?.text ?? ""
        let working = pane.agentStatus == .working
        resending = true
        followToEnd()
        Task {
            defer { resending = false }
            let done: HerdrRewind.Done
            do {
                // As the stop button does: Esc, then the rewind asked again
                // while the Mac still sees the agent at work.
                if working { try? await agents.sendKeys(pane, ["esc"]) }
                done = try await HerdrResend.retrying(while: HerdrResend.busy) {
                    try await HerdrRewind.rewind(agents.backend, pane: pane.id, message: messageID, mode: .conversation)
                }
            } catch {
                Haptics.notify(.error)
                resendFailure = ResendFailure(message: error.localizedDescription, text: edited)
                return
            }
            // The chat goes on in a cut session; the stream says so.
            model.nudge()
            let text = edited ?? AgentQueuedStack.display(done.text.isEmpty ? original : done.text)
            guard !text.isEmpty else { return }
            // As the composer sends: shown at once, taken back only when it surely never went.
            let shown = model.send(text)
            let outcome: HerdrSendOutcome
            do {
                outcome = .of(try await HerdrResend.retrying(while: HerdrResend.notReady) { try await agents.prompt(pane, text) })
            } catch {
                outcome = .of(error)
            }
            if case .notSent(let reason) = outcome {
                model.unsend(shown)
                Haptics.notify(.error)
                // The chat no longer holds it: it comes back into the field.
                resendFailure = ResendFailure(message: reason, text: text)
            } else {
                model.sent(shown)
                sentCount += 1
            }
        }
    }

    /// Brings the banner back while the agent still asks after an answer:
    /// another question in line (a second subagent's, say), or the same one
    /// still there a few seconds on. A change of status ends the wait.
    private func watchAnswered() async {
        guard let seen = answered else { return }
        for _ in 0..<8 {
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            guard let text = try? await agents.screen(pane, ansi: true) else { continue }
            guard let now = PendingPrompt.parse(ANSIText.strip(text))?.aligned(with: pendingCalls) else { continue }
            if !(now.isSameQuestion(as: seen) && now.context == seen.context) { break }
        }
        guard !Task.isCancelled else { return }
        withAnimation(Motion.snappy) { answered = nil }
    }

    /// Stops the turn; a prompt Claude Code gives back goes into the
    /// message field, once, to edit and send again.
    private func stop() {
        Haptics.impact(.light)
        withAnimation(Motion.snappy) { stopping = true }
        let tap = Date()
        stopTap = tap
        // Counted from the tap, not from the last answer of a slow link: an
        // agent that ignored it can be stopped again.
        Task {
            try? await Task.sleep(for: .seconds(8))
            if stopTap == tap, stopping { withAnimation(Motion.snappy) { stopping = false } }
        }
        let sent = model.items.filter { $0.kind == .user }.suffix(6).compactMap(\.text) + model.queued.map(\.text)
        stopRun?.cancel()
        stopRun = Task {
            do {
                if let text = try await agents.stop(pane, sent: sent) { restoredPrompt = RestoredPrompt(text: text) }
            } catch {
                guard stopTap == tap, !Task.isCancelled else { return }
                Haptics.notify(.error)
                withAnimation(Motion.snappy) { stopping = false }
                stopFailure = error.localizedDescription
            }
        }
    }

    /// Claude Code thinks up its suggestion a moment after a turn ends, so
    /// the prompt line is read a few times then, and not while it works.
    private func readSuggestion() async {
        guard pane.agent == "claude" else { return }
        guard pane.agentStatus != .working, pane.agentStatus != .blocked else {
            suggestion = nil
            return
        }
        for delay in [0.3, 1.5, 3.5, 8] {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            if let screen = try? await agents.screen(pane, ansi: true) {
                let next = ClaudeSuggestion.parse(ansi: screen)
                if next != suggestion { withAnimation(Motion.snappy) { suggestion = next } }
                if next != nil { return }
            }
        }
    }

    private struct TurnReplies: Equatable {
        var key: String
        var replies: [String]
    }

    private struct FailureKey: Hashable {
        var status: AgentStatus
        var last: String?
        var sending: Int
    }

    /// agy keeps a refused turn out of its transcript, so a chat that ends
    /// at the message sent, with agy no longer working, looks at the screen
    /// for the warning it printed instead of a reply.
    private func readFailure() async {
        guard pane.agent == "agy", model.sending.isEmpty, model.items.last?.kind == .user,
              pane.agentStatus != .working, pane.agentStatus != .blocked else {
            if failure != nil { withAnimation(Motion.snappy) { failure = nil } }
            return
        }
        for delay in [0.3, 1.5, 4] {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            guard let screen = try? await agents.screen(pane, ansi: false) else { continue }
            let next = ScreenFailure.parse(screen)
            if next != failure { withAnimation(Motion.snappy) { failure = next } }
            if next != nil { return }
        }
    }

    /// What the terminal says the agent is doing, read while it works. Read
    /// for a moment after it stops too: herdr calls a pane done while
    /// PreCompact hooks run, a second or so before compaction streams.
    private func readStatusLine() async {
        let working = pane.agentStatus == .working
        if !working {
            statusLine = nil
            elapsedFrom = nil
        }
        guard working || (pane.agent == "claude" && pane.agentStatus != .blocked) else { return }
        var watch = IdleStatusWatch(start: Date())
        while !Task.isCancelled {
            var next: AgentStatusLine?
            if let screen = try? await agents.screen(pane, ansi: false) { next = AgentStatusLine.parse(screen) }
            guard !Task.isCancelled else { return }
            if !working, next?.live != true { next = nil }
            // Not working: a few looks, then only while a spinner keeps running.
            if !working, !watch.goesOn(next, now: Date()) {
                if statusLine != nil { statusLine = nil }
                if elapsedFrom != nil { elapsedFrom = nil }
                return
            }
            if next != statusLine { statusLine = next }
            if let elapsed = next?.elapsed {
                let from = Date().addingTimeInterval(-elapsed)
                // Whole seconds on a 2s poll: move only when it really jumps.
                if elapsedFrom.map({ abs($0.timeIntervalSince(from)) >= 3 }) ?? true { elapsedFrom = from }
            }
            try? await Task.sleep(for: .seconds(working ? 2 : next != nil ? 1 : 0.6))
        }
    }

    /// The session's latest todo list (from server `todos`, falling back to loaded items on older servers).
    private var plan: AgentPlan? {
        if model.hasServerTodos { return AgentPlan.fromTodos(model.todos) }
        return AgentPlan.fromTodos(model.todos) ?? AgentPlan.latest(in: model.items)
    }

    /// Subagents still at work in this turn, oldest first.
    private var subagents: [HerdrChatItem] {
        #if DEBUG
        // Subagents at work for a simulator run: BINY_DEV_SUBAGENTS=3.
        if let n = ProcessInfo.processInfo.environment["BINY_DEV_SUBAGENTS"].flatMap(Int.init) { return HerdrChatItem.devSubagents(n) }
        #endif
        return model.items.filter(\.isRunningSubagent)
    }

    /// The latest turn's tool calls with no result yet: a question waiting
    /// for its answer, a command for its permission.
    private var pendingCalls: [HerdrToolCall] {
        model.items.suffix(40).compactMap { item in item.tool.flatMap { $0.done ? nil : $0 } } + subagentCalls
    }

    /// Reads, while the pane waits on a person, the calls the subagents at
    /// work are waiting on: a command a subagent asks to run is in its own
    /// transcript, not the pane's, and the screen draws it cut short, with
    /// a panel beside it running into its rows.
    private func watchSubagentCalls() async {
        let ids = subagents.suffix(8).compactMap(\.tool?.id)
        let backend = agents.backend
        guard pane.agentStatus == .blocked, !ids.isEmpty else {
            subagentCalls = []
            return
        }
        while !Task.isCancelled {
            var got: [HerdrToolCall] = []
            for id in ids {
                var c = URLComponents()
                c.path = "/api/herdr/subagent"
                c.queryItems = [
                    URLQueryItem(name: "pane", value: pane.id),
                    URLQueryItem(name: "tool", value: id),
                    URLQueryItem(name: "limit", value: "60"),
                ]
                guard let r = try? await backend.get(c.string ?? c.path), let page = HerdrChatPage(r.json?["page"]) else { continue }
                got += page.items.suffix(40).compactMap { item in item.tool.flatMap { $0.done ? nil : $0 } }
            }
            guard !Task.isCancelled else { return }
            if got != subagentCalls { subagentCalls = got }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    /// A question the agent asked (Claude Code's AskUserQuestion, pi's
    /// ask_user_question) still unanswered in the transcript: it waits on
    /// the person even when herdr calls it done. pi's went unseen on the
    /// phone while the desktop showed it (GitHub: biny-releases#566).
    private var asksPerson: Bool { pendingCalls.contains { Part.questionToolNames.contains($0.name) } }
    /// The prompt card's entrance: the card alone, eased out.
    private var promptEntrance: AnyTransition {
        let curve = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.3)
        let insertion: AnyTransition = reduceMotion ? .opacity : .floatUpIn
        return .asymmetric(insertion: insertion.animation(curve), removal: .floatUpOut)
    }
    /// The agent waits on a question (the prompt card's). The chat, from the
    /// agent's session file, has the last word: at work on its next step
    /// with no call waiting, it asks nothing, whatever the screen or a Biny
    /// reading it says (HerdrChatItem.busy, X: @Orz_C). A message sent from
    /// here and not in the transcript yet is the newest word too.
    private var asking: Bool {
        if pane.blockedKind == "usage_limit" || pane.blockedKind == "disconnected" {
            return false
        }
        // Blocked with a dialog on its screen: the question is up, whatever
        // the chat says (biny-releases#963).
        return pane.agentStatus == .blocked && (refused || screenAsks)
            || (pane.agentStatus == .blocked && !boxShows || asksPerson || screenAsks) && !HerdrChatItem.busy(model.items + model.sending)
    }

    /// Reads the screen for a question the agent doesn't report itself
    /// blocked on, as the desktop's hdcScreenAskEffect.
    private func watchScreenAsk() async {
        if pane.agentStatus != .blocked { refused = false }
        if pane.agent == "agy", pane.agentStatus == .blocked {
            // Blocked while its input box is up: a Biny on the computer
            // from before the agy fix judged it (PendingPrompt.inputBoxShows).
            screenAsks = false
            while !Task.isCancelled {
                if let screen = try? await agents.screen(pane, ansi: false) {
                    guard !Task.isCancelled else { return }
                    let next = PendingPrompt.inputBoxShows(screen)
                    if next != boxShows { boxShows = next }
                    // A dialog of agy's own its transcript never mentions (the
                    // quota limit's "Add AI credits / Switch model / Not now"):
                    // the question is up, though the chat ends in the person's
                    // message and reads as at work.
                    let asks = !next && PendingPrompt.screenAsks(screen)
                    if asks != screenAsks { screenAsks = asks }
                }
                try? await Task.sleep(for: .milliseconds(1500))
            }
            return
        }
        boxShows = false
        // Blocked, the screen is watched too: the chat may not hold the call
        // it waits on (biny-releases#963), and its last word, the person's
        // message, read as at work.
        guard pane.agent?.isEmpty == false else {
            screenAsks = false
            return
        }
        while !Task.isCancelled {
            if let screen = try? await agents.screen(pane, ansi: false) {
                guard !Task.isCancelled else { return }
                let next = PendingPrompt.screenAsks(screen)
                if next != screenAsks { screenAsks = next }
            }
            try? await Task.sleep(for: .milliseconds(1500))
        }
    }

    /// The screen as the agent stops to ask, for the card to come in whole:
    /// up to a second; past that it comes in without it ("Waiting for
    /// you") and reads on its own.
    private func readAsk() async {
        guard asking else {
            askRead = false
            askScreen = nil
            return
        }
        let agents = agents, pane = pane
        let text = try? await HedgedDial.run(stagger: .seconds(1), deadline: .seconds(1)) { _ in
            try await agents.screen(pane, ansi: true)
        }
        guard !Task.isCancelled else { return }
        askScreen = text
        // No animation here: the card's entrance carries its own.
        askRead = true
    }

    /// The bar shows while herdr says working, or while the screen shows a
    /// running spinner it hasn't caught up with.
    /// The agent's last message, when the turn ended on it (nothing the
    /// person sent since): what the reply chips offer to answer.
    /// The reply chips over the composer, once the turn is over.
    private var replies: [String] {
        guard pane.agentStatus != .working, pane.agentStatus != .blocked else { return [] }
        return AgentReplies.chips(suggestion: suggestion, replies: chipsWritten)
    }

    private var chipsWritten: [String] {
        turnReplies.flatMap { $0.key == lastTurnKey ? $0.replies : nil } ?? []
    }

    private final class AskedTurn { var key: String? }

    /// The turn the reply chips answer: its last message and how long it is.
    private var lastTurnKey: String? {
        AgentReplies.lastTurn(model.items).map { "\($0.id)|\($0.reply.count)" }
    }

    /// What the finished turn suggests sending next (AgentReplies.swift):
    /// the Mac's tool model writes it; without one, or from an older Mac,
    /// the offers in the agent's last message. Asked once per turn.
    private func readReplies() async {
        guard !turnWorking, let turn = AgentReplies.lastTurn(model.items) else { return }
        let key = "\(turn.id)|\(turn.reply.count)"
        if turnReplies?.key == key || askedReplies.key == key { return }
        // A moment for the turn to settle: the reply may still be growing.
        try? await Task.sleep(for: .seconds(0.6))
        guard !Task.isCancelled else { return }
        let body: JSONValue = ["pane_id": .string(pane.id), "reply": .string(turn.reply), "ask": .string(turn.ask), "agent": .string(pane.agent ?? "")]
        let r = try? await agents.backend.post("/api/herdr/replies", json: body)
        guard !Task.isCancelled else { return }
        let written = r.flatMap { $0.isOK ? AgentReplies.answer($0.json) : nil } ?? AgentReplies.offers(in: turn.reply)
        askedReplies.key = key
        // None, and none shown: the page isn't drawn again to say so.
        if written.isEmpty, turnReplies?.key != key, chipsWritten.isEmpty { return }
        withAnimation(Motion.snappy) { turnReplies = TurnReplies(key: key, replies: written) }
    }

    /// Ship over the composer: the agent's turn ended on its own message.
    private var ships: Bool {
        pane.agent != nil && pane.agentStatus != .working && pane.agentStatus != .blocked && lastReply != nil
    }

    private var lastReply: String? {
        guard let i = model.items.lastIndex(where: { $0.kind == .assistant }) else { return nil }
        if let u = model.items.lastIndex(where: { $0.kind == .user }), u > i { return nil }
        return model.items[i].text
    }

    private var showsWorking: Bool { pane.agentStatus == .working || statusLine?.live == true }
    /// The last turn is still going.
    private var turnWorking: Bool { showsWorking || pane.agentStatus == .blocked }

    /// The agent's own counter when its spinner shows one: a message that is
    /// still being compacted isn't in the transcript yet, and the last one
    /// there started an earlier turn.
    private var turnStart: Date? {
        if statusLine?.elapsed != nil, let elapsedFrom { return elapsedFrom }
        return model.items.last { $0.kind == .user && !$0.queued }?.time
    }

    /// What the agent is doing right now: its last tool call while that
    /// call runs. The pane's terminal title is the session's name, which
    /// says nothing about the work.
    private var activity: String? {
        guard let tool = model.items.last(where: { $0.kind == .tool })?.tool, !tool.done else { return nil }
        return [tool.name, tool.summary].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// `split` separates loaded history from the live tail for grouping: the
    /// boundary stays put while the reader is up in history, and advances in
    /// steps while following at the end, so `derivedCache` never re-groups
    /// thousands of old rows on each append (X: @Orz_C).
    private static let eagerKeep = 60
    private static let eagerMax = 240

    /// At the end with a long live run: all but the last rows join the
    /// settled part. Never inside a run of steps: each part folds its own,
    /// so a cut there showed one run as two.
    private func settleLongRun() {
        let items = model.items, older = model.olderCount
        let live = items.count - older
        if settledLive > live { settledLive = 0 }
        guard following, live - settledLive > Self.eagerMax else { return }
        var cut = items.startIndex + older + live - Self.eagerKeep
        let floor = items.startIndex + older + settledLive
        while cut > floor, items[cut].isStepOrThinking, items[cut - 1].isStepOrThinking { cut -= 1 }
        settledLive = max(settledLive, cut - items.startIndex - older)
    }

    private var transcript: some View {
        #if DEBUG
        let t0 = CACurrentMediaTime()
        defer { DevPerf.transcriptTime += CACurrentMediaTime() - t0 }
        #endif
        let split = min(model.olderCount + settledLive, model.items.count)
        let working = turnWorking
        let derived = derivedCache.compute(
            items: model.items,
            sending: model.sending,
            turns: model.turns,
            recaps: model.recaps,
            split: split,
            working: working,
            openers: turnOpeners,
            paneID: model.paneID
        )
        let marks = derived.marks
        let firstLoadedUserId = derived.firstLoadedUserId
        let marksKey = TurnRailMarksKey(marks)
        let settledStepSig = derived.settledStepSig
        renewActions()
        railReading.open(marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId)
        let restarted = restart.flatMap { $0.anchored && $0.finished != nil ? $0 : nil }
        let query = finding ? findQuery.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        let rows = AgentListContent(
            paneID: model.paneID,
            older: derived.olderGroups,
            live: derived.liveGroups,
            ends: derived.ends,
            held: derived.held,
            liveThoughtID: derived.liveThoughtID,
            working: working,
            sending: model.sending,
            hasOlder: model.hasOlder,
            loadingOlder: model.loadingOlder,
            failure: failure,
            restartAfter: restarted?.afterItemID,
            restartedAt: restarted?.finished,
            stockingRow: model.greeting.reply,
            markedRow: markedRow,
            citeMark: citeMark,
            flashedRow: flashedRow,
            impactToken: impactToken,
            find: query.isEmpty ? nil : AgentFindMark(query: query, current: nil),
            findRow: query.isEmpty ? nil : currentFind?.item,
            findCurrent: query.isEmpty ? nil : currentFind.map { AgentFindMark(query: query, current: $0, pop: findPop, popAt: findPopAt) }
        )
        let rowEnv = AgentRowEnvironment(
            app: app,
            lightbox: lightbox,
            flight: model.flight,
            arrivals: model.arrivals,
            paneID: model.paneID,
            computer: computer,
            openURL: openURL,
            openOnComputer: openOnComputer,
            runs: derived.runs,
            cites: derived.cites,
            turnUsers: derived.turnUsers,
            quote: actions.onQuote,
            rewind: rewindable ? actions.onRewind : nil,
            edit: rewindable ? actions.onEdit : nil,
            retry: rewindable ? actions.onRetry : nil,
            branch: branchable ? actions.onBranch : nil,
            branching: branching,
            jumper: actions.jumper,
            openSubagent: actions.onOpenSubagent,
            sendPrompt: actions.onSendPrompt
        )
        let page = ZStack(alignment: .bottom) {
            AgentChatList(
                handle: list,
                content: rows,
                env: rowEnv,
                sendSeq: model.sendSeq,
                ripple: ripple,
                touchRipples: touchRipples,
                stillWater: stillWater,
                railGrip: railGrip,
                railHeld: railHeld,
                showsIndicator: marks.count <= 1 || finding,
                onLoadEarlier: { loadOlder() },
                onFollowChanged: { if following != $0 { following = $0 } },
                onAtBottomChanged: { if atBottom != $0 { atBottom = $0 } },
                onDragBegan: {
                    cancelRailJump()
                    if findFromEnd != nil { findFromEnd = nil }
                },
                onViewportChanged: { railReading.resize($0, marks: marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId) },
                onRailReport: { railReading.report($0, top: $1, marks: marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId) }
            )
            .ignoresSafeArea(.all)
            // What the header, the composer's band, the keyboard and a side
            // bar take from the list, which runs under them all. Not itself
            // ignoring the safe area: that would read as none.
            Color.clear
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { list.safeArea = $0 }
        }
        // A sent message's wave runs up through the rows from the composer.
        .sendRippleHost(ripple)
        .touchRippleHost(touchRipples)
        .devRippleTimer { ripple = SendRipple(id: ripple.id &+ 1, origin: CGPoint(x: composerFrame.midX, y: composerFrame.minY)) }
        .onChange(of: model.sending.map(\.id)) { old, new in
            turnOpeners.formIntersection(new)
            if !turnWorking { turnOpeners.formUnion(Set(new).subtracting(old)) }
        }
        .task(id: settledStepSig) {
            try? await Task.sleep(for: .milliseconds(60))
            guard !Task.isCancelled else { return }
            await model.resolveStepSummaries(agents.backend, groups: derived.olderGroups + derived.liveGroups, working: working)
        }
        #if DEBUG
        .onAppear {
            ScrollStress.startIfAsked()
            DevPerf.items = { [model] in model.items.count }
            StreamStress.startIfAsked()
        }
        .task {
            // A row at the top, the rest running under the composer:
            // BINY_DEV_SCROLL_TO=<item id>.
            guard let id = ProcessInfo.processInfo.environment["BINY_DEV_SCROLL_TO"] else { return }
            try? await Task.sleep(for: .seconds(5))
            stopFollowing()
            list.scroll(to: id, fraction: 0, animated: false)
        }
        .task {
            // "Load earlier" for a simulator run: BINY_DEV_LOAD_OLDER=1
            // puts the first row on top, then loads; =N loads N pages,
            // one after another.
            guard let n = ProcessInfo.processInfo.environment["BINY_DEV_LOAD_OLDER"].flatMap(Int.init), n > 0 else { return }
            try? await Task.sleep(for: .seconds(5))
            stopFollowing()
            if let first = model.items.first?.id { list.scroll(to: first, fraction: 0, animated: false) }
            for _ in 0..<n {
                try? await Task.sleep(for: .seconds(3))
                loadOlder()
            }
        }
        #endif
        let live = page
            .onChange(of: model.appendCount) { oldCount, newCount in
                #if DEBUG
                DevPerf.appends += 1
                #endif
                if !following, newCount > oldCount, model.items.last?.kind != .user {
                    unseenBelow += newCount - oldCount
                }
                settleLongRun()
            }
            .onChange(of: following) { _, now in
                if now { unseenBelow = 0 }
            }
            .onChange(of: pane.id) { _, _ in
                unseenBelow = 0
                cancelRailJump()
                railReading.reset()
            }
            .onDisappear { cancelRailJump() }
            .onChange(of: following, initial: true) { _, now in model.readerAtEnd = now }
            // The history started over.
            .onChange(of: model.olderCount) { old, now in
                if now < old { settledLive = 0 }
            }
            .onChange(of: citeJump) { _, jump in
                guard let jump else { return }
                self.jump(jump)
            }
            .onChange(of: findReveal) { revealFind() }
            .onChange(of: currentFindKey) { _, key in
                // Another match, not more letters typed on the same one.
                guard key != nil else { return }
                findPop += 1
                findPopAt = Date()
            }
        return live
            .onChange(of: atBottom) { railReading.sync(marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId) }
            .onChange(of: marksKey, initial: true) { railReading.sync(marks, atEnd: atBottom, firstLoadedId: firstLoadedUserId) }
            .turnRail(marks, reading: railReading, hidden: finding, grip: railGrip, hold: { railHeld = $0 }) { railJump($0) }
            // A message sent is a message the reader wants to see land,
            // wherever they were reading.
            .onChange(of: sentCount) { followToEnd() }
            .onChange(of: endTaps) { followToEnd() }
            .overlay(alignment: .bottomTrailing) {
                // Beside the ↓ while a phone's keyboard is up, the button that
                // puts the keyboard away, as Biny's own chats have: an empty
                // chat has nothing to tap or drag to let it go.
                HStack(spacing: 8) {
                    if showsHideKeyboard {
                        HideKeyboardButton(size: Self.endArrowSize, identifier: "agentHideKeyboard")
                    }
                    if showsEndArrow && arrowLane == nil {
                        endArrow
                    }
                }
                .padding(16)
                .animation(Motion.snappy, value: showsEndArrow)
                .animation(Motion.snappy, value: showsHideKeyboard)
            }
    }

    /// To the end, and staying there as the agent writes.
    private func followToEnd() {
        cancelRailJump()
        if findFromEnd != nil { findFromEnd = nil }
        following = true
        list.scrollToEnd()
    }

    /// The page stays where it is put, whatever comes in under it.
    private func stopFollowing() {
        following = false
        list.stopFollowing()
    }

    private func cancelRailJump() {
        railJumpTask?.cancel()
        railJumpTask = nil
    }

    private var showsEndArrow: Bool { !atBottom && !model.items.isEmpty }

    private var showsHideKeyboard: Bool { !finding && HideKeyboardButton.shows }

    /// The chips' line, when the ↓ fits at its end beside them.
    private var arrowLane: CGRect? {
        guard let lane = chipLane, !finding, lane.height > 0, bandFrame.width > 0 else { return nil }
        return lane.maxX + 8 <= bandFrame.maxX - 16 - Self.endArrowSize ? lane : nil
    }

    private static let endArrowSize: CGFloat = 38

    private var endArrow: some View {
        let count = unseenBelow
        let working = pane.agentStatus == .working
        let pill = count > 0 || working
        return Button {
            Haptics.selection()
            unseenBelow = 0
            endTaps += 1
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "arrow.down")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                if count > 0 {
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(Theme.Text.primary)
                } else if working {
                    BreathingDot(color: Theme.Text.primary.opacity(0.65), size: 5, breathing: true)
                }
            }
            .padding(.horizontal, pill ? 11 : 0)
            .frame(minWidth: Self.endArrowSize, minHeight: Self.endArrowSize)
            // Interactive glass would take the tap.
            .floatingChrome(Capsule(), interactive: false)
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .transition(.scale(scale: 0.92).combined(with: .opacity))
        .accessibilityLabel(count > 0 ? String(localized: "Jump to \(count) new") : (working ? String(localized: "Follow live reply") : String(localized: "Scroll to bottom")))
        .accessibilityIdentifier("agent-end-arrow")
    }


    /// Lands the message picked on the rail at the top of the reading area.
    /// One from before the pages read is loaded first in large pages and
    /// committed once; a newer pick or manual drag cancels the seek in flight.
    private func railJump(_ id: String) {
        railJumpTask?.cancel()
        stopFollowing()
        let task = Task { @MainActor in
            let loadedPages = !model.has(id)
            if loadedPages {
                let loaded = await model.loadUntil(id, backend: agents.backend)
                guard !Task.isCancelled, loaded else { return }
                // The list takes the new rows with the page's next update.
                for _ in 0..<30 where !list.has(id) {
                    try? await Task.sleep(for: .milliseconds(16))
                }
            }
            guard !Task.isCancelled else { return }
            // Reduce Motion, or pages just loaded: there at once.
            let animate = !reduceMotion && !loadedPages
            guard list.scroll(to: id, fraction: 0, animated: animate) else { return }
            if animate {
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
            }
            flashedRow = id
            impactToken += 1
        }
        railJumpTask = task
        Task { @MainActor in
            await task.value
            if railJumpTask == task { railJumpTask = nil }
        }
    }

    /// The rows' and the composer's callbacks, as of this pass
    /// (TranscriptActions).
    private func renewActions() {
        actions.quote = { q in
            withAnimation(Motion.snappy) { HerdrQuote.add(q, to: &quotes) }
            composerFocus += 1
        }
        actions.rewind = { id in rewinding = RewindRequest(messageID: id) }
        actions.resendEdited = { id, message in resend(id, edited: message) }
        actions.chipsMoved = { chipLane = $0 }
        actions.openGoal = { goalSheet = GoalSheetRequest(draft: GoalDraft()) }
        actions.blocked = { refused = true }
        actions.sent = { message in
            if pane.commandOpensScreen(message) { showScreen() }
            suggestion = nil
            sentCount += 1
            ripple = SendRipple(id: ripple.id &+ 1, origin: CGPoint(x: composerFrame.midX, y: composerFrame.minY))
        }
        actions.edit = { id in beginEdit(id) }
        actions.retry = { id in resend(id) }
        actions.branch = { id, mode in branch(id, mode: mode) }
        actions.isListed = { [model] id in model.items.contains { $0.id == id } }
        actions.jump = { cite in citeJump = AgentCiteJump(cite: cite) }
        actions.openSubagent = { openSubagent = $0 }
        actions.sendPrompt = { [agents, pane, model] text in
            // As the composer sends: shown at once, taken back only when it surely never went.
            let shown = model.send(text)
            followToEnd()
            Task {
                let outcome: HerdrSendOutcome
                do {
                    outcome = .of(try await agents.prompt(pane, text))
                } catch {
                    outcome = .of(error)
                }
                if case .notSent = outcome { model.unsend(shown) } else { model.sent(shown) }
            }
        }
    }

    /// A cite card's jump, as in Biny's own chats: up to the source, then
    /// its passage marked; a passage not found there lights the row.
    private func jump(_ jump: AgentCiteJump) {
        let id = jump.cite.messageId
        stopFollowing()
        markedRow = nil
        citeMark = nil
        flashedRow = nil
        Task { @MainActor in
            // Reduce Motion: there at once, no glide past the rows between.
            list.scroll(to: id, fraction: 0.5, animated: !reduceMotion)
            try? await Task.sleep(for: .milliseconds(350))
            guard citeJump == jump else { return }
            if CiteMark.marks(jump.cite, inMarkdown: model.items.first { $0.id == id }?.text ?? "") {
                markedRow = id
                await CiteMark.play(jump.cite, current: { citeJump == jump }) { mark in
                    citeMark = mark
                    if mark == nil { markedRow = nil }
                }
            } else {
                flashedRow = id
                impactToken += 1
                try? await Task.sleep(for: .milliseconds(1060))
                if flashedRow == id { flashedRow = nil }
            }
        }
    }

    // MARK: Find

    private struct FindKey: Equatable {
        var open: Bool
        var query: String
        var count: Int
        var older: Int
        var last: String?
        var lastLength: Int
    }

    /// What, changed, may change the matches: the query, or the chat (a
    /// reply streaming, a page loaded above).
    private var findKey: FindKey {
        FindKey(open: finding, query: findQuery.trimmingCharacters(in: .whitespacesAndNewlines), count: model.items.count,
                older: model.olderCount, last: model.items.last?.id, lastLength: model.items.last?.text?.utf16.count ?? 0)
    }

    private var currentFind: AgentFindHit? { findHits.indices.contains(findIndex) ? findHits[findIndex] : nil }

    /// Which match is current: its item, paragraph and place there, which
    /// more letters typed on it keep.
    private var currentFindKey: String? {
        guard finding, !findQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let c = currentFind else { return nil }
        return "\(c.item)\u{0}\(c.line)\u{0}\(c.occ)"
    }

    private func openFind() {
        guard !finding else {
            // Asked again: back to the field.
            findFocus += 1
            return
        }
        findFromEnd = nil
        withAnimation(Motion.snappy) { finding = true }
    }

    private func closeFind() {
        withAnimation(Motion.snappy) { finding = false }
        findHits = []
        findLoading = false
    }

    /// Counts the matches again. The same query (the agent wrote more, a
    /// page came in above) stays on the same match; a new one starts at the
    /// latest match when the chat is read at its end, at the first when
    /// scrolled up, as on the desktop.
    private func refind(queryChanged: Bool) {
        guard finding else { return }
        let prev = currentFind
        let items = Array(model.items)
        let cites = derivedCache.cachedCites(items: items, paneID: model.paneID)
            ?? HerdrQuote.cites(in: items, paneID: model.paneID)
        findHits = AgentFind.hits(findQuery, in: model.items, cites: cites, cache: findCache)
        if !queryChanged, let prev {
            if let i = findHits.firstIndex(where: { $0.item == prev.item && $0.line == prev.line && $0.occ == prev.occ })
                ?? findHits.lastIndex(where: { $0.item == prev.item }) {
                findIndex = i
                return
            }
        }
        guard !findHits.isEmpty else {
            findIndex = 0
            return
        }
        guard queryChanged || prev == nil else {
            findIndex = min(findIndex, findHits.count - 1)
            return
        }
        let fromEnd = findFromEnd ?? atBottom
        findFromEnd = fromEnd
        findIndex = fromEnd ? findHits.count - 1 : 0
        findReveal += 1
    }

    /// Up (-1) or down (1) a match, round the ends; up past the first
    /// match reads earlier messages while there are any, a page at a time,
    /// until one holds a match.
    private func findStep(_ d: Int) {
        guard !findLoading else { return }
        findFromEnd = false
        if d < 0, findIndex == 0 || findHits.isEmpty, model.hasOlder {
            findOlder()
            return
        }
        guard !findHits.isEmpty else { return }
        findIndex = ((findIndex + d) % findHits.count + findHits.count) % findHits.count
        findFromEnd = findIndex == findHits.count - 1
        findReveal += 1
    }

    private func findOlder() {
        let backend = agents.backend
        let first = findHits.first
        findLoading = true
        stopFollowing()
        Task { @MainActor in
            for _ in 0..<20 {
                let before = model.olderCount
                await model.loadOlder(backend)
                // Gone from the page, or the page didn't come.
                guard finding, model.olderCount != before else { break }
                refind(queryChanged: false)
                // The matches above the one that was first, if the page had any.
                let above = first.flatMap { f in findHits.firstIndex { $0.item == f.item && $0.line == f.line && $0.occ == f.occ } } ?? findHits.count
                if above > 0 {
                    findIndex = above - 1
                    findReveal += 1
                    break
                }
                guard model.hasOlder else {
                    // Nothing further back: round to the latest, as stepping
                    // up from the first match does.
                    if !findHits.isEmpty {
                        findIndex = findHits.count - 1
                        findReveal += 1
                    }
                    break
                }
            }
            findLoading = false
        }
    }

    /// Scrolls the current match into view: the row's point as far down
    /// as the match is put as far down the screen, so a long reply shows
    /// the match rather than its middle.
    private func revealFind() {
        guard let hit = currentFind else { return }
        stopFollowing()
        list.scroll(to: hit.item, fraction: min(0.8, max(0.2, hit.depth)), animated: !reduceMotion)
    }

    /// Loads the page before the first row. The list keeps the rows on
    /// screen where they are as it lands above them.
    private func loadOlder() {
        let backend = agents.backend
        guard model.hasOlder, !model.loadingOlder else { return }
        Task { await model.loadOlder(backend) }
    }
}

/// Shown while the agent works: what it's doing, and a way to stop it.
private struct WorkingBar: View {
    let agents: AgentsModel
    let pane: HerdrPane
    let activity: String?
    /// When the user's message that started this turn was written.
    let turnStart: Date?
    var stopping = false
    let stop: () -> Void
    /// Set a while into the turn: the hint over Biny offers the games.
    let hint: GamesHintDue
    /// Opens the games, given when the turn started.
    var bubbles: (Date) -> Void = { _ in }
    @State private var appeared = Date()

    /// Biny's middle, from the bar's leading edge: the hint's tail points there.
    static let binyX: CGFloat = 14 + 12

    /// The turn's start, unless the transcript's is missing or implausible
    /// (a clock off between Mac and phone, or a turn started by something
    /// other than a message), and then when this bar showed up.
    private var start: Date {
        guard let turnStart, turnStart < appeared + 60, appeared.timeIntervalSince(turnStart) < 6 * 3600 else { return appeared }
        return turnStart
    }

    var body: some View {
        HStack(spacing: 10) {
            BinyBusy()
                .contentShape(Rectangle().inset(by: -8))
                .onTapGesture { Haptics.selection(); bubbles(start) }
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(Text("Bubble Wrap"))
                .accessibilityIdentifier("workingBarBiny")
            Text(stopping ? String(localized: "Stopping…") : activity ?? String(localized: "Working…"))
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .shimmer(active: true)
            Spacer(minLength: 0)
            Text(timerInterval: start...Date.distantFuture, countsDown: false)
                .font(.footnote.monospacedDigit())
                .foregroundStyle(Theme.Text.tertiary)
                .fixedSize()
            Button(action: stop) {
                Label("Stop", systemImage: "stop.fill")
                    .font(.footnote.weight(.semibold))
                    .fixedSize()
                    .foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Theme.Text.primary.opacity(0.08), in: Capsule())
                    .opacity(stopping ? 0 : 1)
                    .overlay { if stopping { ProgressView().controlSize(.small) } }
            }
            .buttonStyle(.pressable)
            .disabled(stopping)
            // Esc (or ⌘.) on a hardware keyboard.
            .keyboardShortcut(.cancelAction)
            // A stuck agent: the hand is already on Stop.
            .contextMenu {
                Button("Stop", systemImage: "stop.fill", action: stop)
                if pane.canRestart { RestartMenuItems(agents: agents, pane: pane) }
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .frame(height: 44)
        .floatingChrome(Capsule(), interactive: false)
        .onDisappear { hint.due = false }
        .task(id: start) {
            #if DEBUG
            if let dev = ProcessInfo.processInfo.environment["BINY_DEV_BUBBLES"] {
                hint.due = true
                if dev.contains("open") {
                    try? await Task.sleep(for: .seconds(1.5))
                    bubbles(start)
                }
                return
            }
            #endif
            let wait = start.addingTimeInterval(GamesHintDue.after).timeIntervalSinceNow
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            if !Task.isCancelled { hint.due = true }
        }
    }

}

/// Whether the games hint is due, off the conversation's own state: the
/// whole chat was made again for it.
@MainActor @Observable
final class GamesHintDue {
    var due = false

    /// How long the agent works before the hint shows.
    nonisolated static let after: TimeInterval = 20

    /// A turn already that far along as its conversation opens: the hint is
    /// there from the first frame. Come a moment later, it made the band
    /// taller and the whole conversation was laid out twice (PM-428).
    nonisolated static func already(_ turnStart: Date?, now: Date = .now) -> Bool {
        guard let turnStart else { return false }
        let worked = now.timeIntervalSince(turnStart)
        return worked >= after && worked < 6 * 3600
    }
}

/// What `content` reads makes this again, not the view it stands in.
struct Watching<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View { content() }
}

extension HorizontalAlignment {
    /// Lines the games hint's tail up with Biny on the working bar.
    private enum BubbleTip: AlignmentID {
        static func defaultValue(in d: ViewDimensions) -> CGFloat { d[.leading] }
    }

    static let bubbleTip = HorizontalAlignment(BubbleTip.self)
}

/// Quiet monochrome recovery/snooze bar shown above the composer when a Herdr
/// pane hit a provider usage limit or is snoozed waiting to resume.
private struct AgentSnoozeRecoveryBar: View {
    let pane: HerdrPane
    let agents: AgentsModel
    let chat: AgentChatModel?
    @State private var busy = false
    @State private var pickingModel = false
    @State private var launch: AgentLaunch?

    private var canSwitchModel: Bool {
        AgentPickerState.supportsMidChatSwitch(pane.agent)
    }

    private var switchPickerState: AgentPickerState {
        let s = chat?.settings ?? HerdrAgentSettings()
        switch pane.agent {
        case "claude": return .running(s, launch: launch)
        case "agy": return .agyRunning(s, launch: launch)
        default: return .unifiedRunning(s, agent: pane.agent ?? "", launch: launch)
        }
    }

    private func switchModelAndContinue(_ id: String?, custom: Bool) {
        guard let agent = pane.agent,
              let cmd = AgentPickerState.modelCommand(agent: agent, id: id, custom: custom) else { return }
        guard !busy else { return }
        busy = true
        Haptics.selection()
        Task {
            defer { busy = false }
            do {
                let screen = await agents.screenBeforeSwitch(pane, cmd)
                _ = try await agents.prompt(pane, cmd)
                // Refused: on the same model it would only hit the limit again.
                if await agents.codexRefusal(pane, since: screen) != nil { return }
                if let id, !custom {
                    chat?.assume(model: AgentPickerState.assumed(id, aliases: chat?.settings.aliases ?? [:]))
                }
                try? await Task.sleep(for: .milliseconds(600))
                try await agents.resumeNow(pane, text: String(localized: "Continue"), sendPrompt: true)
            } catch {
                // Keep card visible if switch failed.
            }
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { ctx in
            let now = ctx.date
            let sr = pane.scheduledResume.flatMap { $0.sendAt > now ? $0 : nil }
            let ul = pane.usageLimit
            let isManual = sr?.isManualWakeOnly == true
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: sr != nil ? "clock" : "exclamationmark.triangle")
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.secondary)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 2) {
                        if let ul {
                            Text(ul.title(now: now))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                            Text(ul.message)
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(2)
                        }
                        if let sr {
                            Text(HerdrSnoozeFormat.subtitleWithTarget(until: sr.sendAt, autoResume: !isManual, now: now))
                                .font(.caption)
                                .monospacedDigit()
                                .foregroundStyle(Theme.Text.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if let sr {
                            Button {
                                guard !busy else { return }
                                busy = true
                                Haptics.selection()
                                Task {
                                    defer { busy = false }
                                    try? await agents.resumeNow(pane, text: sr.text.isEmpty ? nil : sr.text, sendPrompt: !isManual)
                                }
                            } label: {
                                Label(isManual ? String(localized: "Wake Now") : String(localized: "Resume Now"), systemImage: "arrow.clockwise")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(busy)

                            Button {
                                guard !busy else { return }
                                busy = true
                                Haptics.selection()
                                Task {
                                    defer { busy = false }
                                    try? await agents.cancelScheduledResume(pane)
                                }
                            } label: {
                                Label(String(localized: "Cancel Snooze"), systemImage: "xmark")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(busy)
                        } else if let ul {
                            let fallbackSecs: TimeInterval = switch ul.windowKind {
                            case "monthly": 6 * 3600
                            case "weekly": 2 * 3600
                            case "daily": 30 * 60
                            default: 15 * 60
                            }
                            let target = ul.resetAt.flatMap { $0 > now ? $0.addingTimeInterval(30) : nil } ?? now.addingTimeInterval(fallbackSecs)
                            Button {
                                guard !busy else { return }
                                busy = true
                                Haptics.selection()
                                Task {
                                    defer { busy = false }
                                    try? await agents.scheduleResume(pane, sendAt: target, text: String(localized: "Continue"), reason: "usage_limit")
                                }
                            } label: {
                                Label(String(localized: "Resume at \(HerdrSnoozeFormat.target(target, now: now))"), systemImage: "clock")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(busy)

                            Button {
                                guard !busy else { return }
                                busy = true
                                Haptics.selection()
                                Task {
                                    defer { busy = false }
                                    try? await agents.resumeNow(pane, text: String(localized: "Continue"), sendPrompt: true)
                                }
                            } label: {
                                Label(String(localized: "Resume Now"), systemImage: "arrow.clockwise")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(busy)
                        }
                        if ul != nil && canSwitchModel {
                            Button {
                                guard !busy else { return }
                                Haptics.selection()
                                pickingModel = true
                                if launch == nil, let kind = AgentPickerState.switchKind(pane.agent) {
                                    Task {
                                        if let got = await agents.launchOptions(kind, cwd: pane.cwd) { launch = got }
                                    }
                                }
                            } label: {
                                Label(String(localized: "Switch Model"), systemImage: "sparkles")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(busy)
                        }
                    }
                }
            }
            .padding(12)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.Text.secondary.opacity(0.18), lineWidth: 0.5))
            .padding(.horizontal, Theme.Spacing.gutter)
            .sheet(isPresented: $pickingModel) {
                AgentModelSheet(state: switchPickerState, onModel: switchModelAndContinue)
            }
            .task(id: (pane.agent ?? "") + "\u{0}" + (pane.cwd ?? "")) {
                if let kind = AgentPickerState.switchKind(pane.agent), let got = await agents.launchOptions(kind, cwd: pane.cwd) {
                    launch = got
                }
            }
        }
    }
}

/// A restart under way, in three steps, or why it didn't work.
private struct RestartBar: View {
    let restart: AgentRestart
    let showScreen: () -> Void
    let dismiss: () -> Void
    let retry: () -> Void

    private var step: Int {
        switch restart.phase {
        case .quitting: 0
        case .reopening: 1
        default: 2
        }
    }

    private var title: String {
        switch restart.phase {
        case .quitting: String(localized: "Quitting \(restart.agentName)…")
        case .reopening: String(localized: "Reopening the session…")
        default: String(localized: "\(restart.agentName) is back")
        }
    }

    var body: some View {
        if case .failed(let message) = restart.phase {
            failed(message)
        } else {
            progress
        }
    }

    private var progress: some View {
        HStack(spacing: 10) {
            ZStack {
                if step == 2 {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.body)
                        .foregroundStyle(AgentStatus.done.color)
                        .transition(.scale.combined(with: .opacity))
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(width: 24, height: 24)
            Text(title)
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .contentTransition(.interpolate)
            Spacer(minLength: 0)
            HStack(spacing: 4) {
                ForEach(0..<3, id: \.self) { i in
                    Circle()
                        .fill(Theme.Text.primary.opacity(i <= step ? 0.75 : 0.15))
                        .frame(width: 6, height: 6)
                }
            }
            .accessibilityHidden(true)
            if step < 2 {
                Text(timerInterval: restart.started...Date.distantFuture, countsDown: false)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                    .fixedSize()
            }
        }
        .frame(minHeight: 28)
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .floatingChrome(Capsule(), interactive: false)
        .padding(.horizontal, Theme.Spacing.gutter)
        .animation(Motion.snappy, value: step)
        .accessibilityElement(children: .combine)
    }

    private func failed(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.Text.destructive)
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Dismiss")
            }
            HStack(spacing: 8) {
                chip(String(localized: "Retry"), systemImage: "arrow.clockwise") {
                    Haptics.impact(.medium)
                    retry()
                }
                chip(String(localized: "Show Screen"), systemImage: "terminal") {
                    Haptics.selection()
                    showScreen()
                }
            }
        }
        .padding(14)
        .floatingChrome(RoundedRectangle(cornerRadius: 24, style: .continuous), interactive: false)
        .padding(.horizontal, Theme.Spacing.gutter)
    }

    private func chip(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(Theme.Text.primary.opacity(0.08), in: Capsule())
        }
        .buttonStyle(.pressable)
    }
}

/// Biny at her laptop, typing away: 32 frames of a 4-second loop, laid
/// out 8 by 4 on one sheet. Still on the first frame with visual effects
/// off or under Reduce Motion.
struct BinyBusy: View {
    var side: CGFloat = 24
    @PlainEffects private var plain

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 8, paused: plain)) { context in
            let frame = plain ? 0 : Int(context.date.timeIntervalSinceReferenceDate * 8) % 32
            Image("BinyBusy")
                .resizable()
                .interpolation(.high)
                .frame(width: side * 8, height: side * 4)
                .offset(x: -CGFloat(frame % 8) * side, y: -CGFloat(frame / 8) * side)
                .frame(width: side, height: side, alignment: .topLeading)
                .clipped()
        }
        .accessibilityHidden(true)
    }
}

/// What a pending question is about: the tool, what it does, the command
/// and any warning, read off the panel above the question.
/// The steps of a few questions, as the row over them in the terminal: the
/// one up stands out, an answered one carries a tick. A tap goes there.
private struct PromptTabs: View {
    let tabs: [PendingPrompt.Tab]
    let current: Int
    let go: (Int) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 4) {
                ForEach(Array(tabs.enumerated()), id: \.offset) { i, tab in
                    Button { go(i) } label: {
                        HStack(spacing: 3) {
                            if tab.done {
                                Image(systemName: "checkmark").font(.caption2.weight(.bold))
                            }
                            Text(tab.label).lineLimit(1)
                        }
                        .font(.caption.weight(i == current ? .semibold : .regular))
                        .foregroundStyle(i == current ? Theme.Text.primary : Theme.Text.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Theme.Text.primary.opacity(i == current ? 0.1 : 0), in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.pressable)
                    .disabled(i == current)
                    .accessibilityIdentifier("promptTab.\(i)")
                    .accessibilityAddTraits(i == current ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .animation(Motion.snappy, value: current)
    }
}

private struct PromptContextView: View {
    let context: PendingPrompt.Context
    /// The whole command, on the screen, when it doesn't fit.
    var showAll: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if context.raw == nil || !context.title.isEmpty {
                Text(context.title.isEmpty ? String(localized: "Command") : context.title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
            }
            ForEach(Array(context.detail.enumerated()), id: \.offset) { _, line in
                Text(line).font(.footnote).foregroundStyle(Theme.Text.primary)
            }
            if let command = context.command {
                PromptCommandView(command: command, clipped: context.clipped && !context.fromCall, showScreen: showAll)
            }
            if let raw = context.raw {
                ScrollView(.vertical) {
                    Text(raw)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(Theme.Text.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: PromptCommandView.lineHeight(.caption1) * 12 + 16)
                .background(Theme.Text.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            ForEach(Array(context.notes.enumerated()), id: \.offset) { _, note in
                Label(note, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Where a prompt card may reach, on screen: from the composer's top
/// (`floor`, the card's bottom edge as laid out, whatever its entrance
/// does to it on screen) up to the header's end (`ceiling`).
struct PromptRoom: Equatable {
    var ceiling: CGFloat
    var floor: CGFloat
}

extension EnvironmentValues {
    /// Where a prompt card may reach. Nil where nothing measures it.
    @Entry var promptRoom: PromptRoom? = nil
}

/// The prompt card's parts that scroll past the room: 1, what it is
/// about, gives way first; 2, the choices, after it.
private struct PromptCardScrolls: LayoutValueKey {
    static let defaultValue = 0
}

/// The prompt card's rows, top to bottom, each its own height (a
/// leading-aligned VStack that never squeezes Text), except the ones that
/// scroll: as tall as their content, down to what `room` leaves them —
/// what it is about first (never under 120pt), then the choices (never
/// under 132pt). A question with more choices than fit grew past the top
/// of the screen, its first choices out of reach (Discord: Sam). One
/// pass, nothing measured after the fact.
private struct PromptCardLayout: Layout {
    var spacing: CGFloat
    var room: CGFloat?

    private func heights(_ width: CGFloat?, _ subviews: Subviews) -> [CGFloat] {
        let ideal = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
        guard let room else { return ideal }
        let about = subviews.firstIndex { $0[PromptCardScrolls.self] == 1 }
        let choices = subviews.firstIndex { $0[PromptCardScrolls.self] == 2 }
        guard about != nil || choices != nil else { return ideal }
        let fixed = ideal.enumerated().reduce(0) { $0 + (subviews[$1.offset][PromptCardScrolls.self] == 0 ? $1.element : 0) }
            + spacing * CGFloat(max(0, subviews.count - 1))
        let left = (room - fixed).rounded(.down)
        var out = ideal
        if let i = about {
            out[i] = min(ideal[i], max(min(ideal[i], 120), left - (choices.map { ideal[$0] } ?? 0)))
        }
        if let i = choices {
            out[i] = min(ideal[i], max(min(ideal[i], 132), left - (about.map { out[$0] } ?? 0)))
        }
        return out
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let h = heights(proposal.width, subviews)
        let width = proposal.width ?? subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return CGSize(width: width, height: h.reduce(0, +) + spacing * CGFloat(max(0, subviews.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let h = heights(bounds.width, subviews)
        var y = bounds.minY
        for (view, height) in zip(subviews, h) {
            view.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: height))
            y += height + spacing
        }
    }
}

/// The command a permission asks to run, monospaced and wrapped, never cut
/// short without saying so: past `collapsed` lines it folds, with a toggle
/// that says how many there are. A command whose start is above the screen
/// opens with ⋯.
struct PromptCommandView: View {
    let command: String
    /// Its start is off the top of the screen, and the transcript hadn't it.
    var clipped = false
    /// A tap on it shows the agent's screen, where there is one.
    var showScreen: (() -> Void)? = nil
    @State private var expanded = false
    /// The command's height laid out whole, and as shown.
    @State private var fullHeight: CGFloat = 0
    @State private var shownHeight: CGFloat = 0

    /// Folded, it shows this many lines; unfolded, all of them: the card
    /// grows up to the header, and past it its body scrolls
    /// (`AgentPromptBanner`), never this box on its own.
    static let collapsed = 12

    static func lineHeight(_ style: UIFont.TextStyle) -> CGFloat {
        UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: style).pointSize, weight: .regular).lineHeight
    }

    private var lines: Int { command.components(separatedBy: "\n").count }
    /// Lines as laid out at this width (a long line wraps onto several).
    private var wrapped: Int {
        guard fullHeight > 0 else { return lines }
        return max(lines, Int((fullHeight / Self.lineHeight(.footnote)).rounded()))
    }
    /// Before the command is measured, by its lines: "Show all" otherwise
    /// came in a frame after the card, and the card jumped.
    private var folds: Bool { expanded || (fullHeight > 0 ? fullHeight > shownHeight + 1 : lines > Self.collapsed) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            box
            if folds {
                Button {
                    withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22)) { expanded.toggle() }
                } label: {
                    Text(expanded ? String(localized: "Show less") : String(localized: "Show all \(lines > Self.collapsed ? lines : wrapped) lines"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.accent)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 4)
            }
        }
    }

    private var box: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Group {
            if expanded {
                text.fixedSize(horizontal: false, vertical: true)
            } else {
                text.lineLimit(Self.collapsed)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Theme.Text.primary.opacity(0.06), in: shape)
        .contentShape(shape)
        .onTapGesture { showScreen?() }
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = command }
        }
        .accessibilityHint(showScreen == nil ? Text(verbatim: "") : Text("Shows the screen"))
    }

    private var text: some View {
        VStack(alignment: .leading, spacing: 0) {
            if clipped {
                Text("⋯").foregroundStyle(Theme.Text.secondary).accessibilityHidden(true)
            }
            Text(command)
                .foregroundStyle(Theme.Text.primary)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if !expanded { shownHeight = $0 } }
                .background {
                    // The whole command, unseen, to tell whether it folds.
                    Text(command)
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                }
        }
        .font(.system(.footnote, design: .monospaced))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension View {
    /// A page with nothing to scroll still lets the keyboard go: a tap on it,
    /// or a swipe down, as a transcript's `scrollDismissesKeyboard` does.
    func dismissesKeyboard() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { hideKeyboard() }
            .gesture(DragGesture(minimumDistance: 12).onEnded { if $0.translation.height > 20 { hideKeyboard() } })
    }
}

extension AnyTransition {
    /// Floating chrome arriving from, and leaving toward, the bottom edge.
    static var floatUp: AnyTransition { .asymmetric(insertion: floatUpIn, removal: floatUpOut) }
    static var floatUpIn: AnyTransition { .offset(y: 24).combined(with: .opacity).combined(with: .scale(scale: 0.96, anchor: .bottom)) }
    static var floatUpOut: AnyTransition { .offset(y: 12).combined(with: .opacity) }
}

/// The agent's pending question and its choices, as buttons.
private struct AgentPromptBanner: View {
    let agents: AgentsModel
    let pane: HerdrPane
    /// The agent's tool calls still waiting, from its transcript: what the
    /// question says, word for word (`PendingPrompt.aligned`).
    var pending: [HerdrToolCall] = []
    /// The question as read off the screen.
    @State private var parsed: PendingPrompt?
    @State private var screen = ""
    /// `screen` as text, for finding which of a few questions it shows.
    @State private var plain = ""
    /// Reads in a row that failed or timed out.
    @State private var misses = 0
    @State private var showScreen = false
    /// The choice just sent, ticked until the agent moves on.
    @State private var chosen: String?
    /// The question an answer is going to, and since when: a second tap on
    /// it waits for that one. Only on it: a card that comes back holds the
    /// one before, and the next question in line, though it reads the same
    /// (background agents asking in turn), took no tap at all (12-13).
    @State private var answering: (prompt: PendingPrompt, at: Date)?
    /// Optimistic checkbox overrides while a toggle keystroke is in flight.
    @State private var pendingChecks: [String: Bool] = [:]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Why the last answer didn't reach the Mac.
    @State private var failure: String?
    @State private var submitting = false
    /// The "Type something" row being written in, and what is written.
    @State private var editing: String?
    @State private var draft = ""
    /// The row `draft` was written for.
    @State private var draftFor: String?
    @FocusState private var draftFocused: Bool
    /// Why the answer before didn't reach the Mac.
    var notSent: String?
    /// A choice was made: the banner goes at once.
    var onAnswer: (PendingPrompt) -> Void = { _ in }
    /// The choice didn't go: the banner comes back, saying why if known.
    var onNotSent: (String?) -> Void = { _ in }
    /// "Chat about this" was chosen: the composer takes over.
    var onChat: () -> Void = {}

    init(agents: AgentsModel, pane: HerdrPane, pending: [HerdrToolCall] = [], firstScreen: String? = nil, notSent: String? = nil,
         onAnswer: @escaping (PendingPrompt) -> Void = { _ in }, onNotSent: @escaping (String?) -> Void = { _ in },
         onChat: @escaping () -> Void = {}) {
        self.agents = agents
        self.pane = pane
        self.pending = pending
        self.notSent = notSent
        self.onAnswer = onAnswer
        self.onNotSent = onNotSent
        self.onChat = onChat
        // The screen read before the card came in: it opens on the question.
        if let firstScreen {
            let plain = ANSIText.strip(firstScreen)
            _screen = State(initialValue: firstScreen)
            _plain = State(initialValue: plain)
            _parsed = State(initialValue: PendingPrompt.parse(plain))
        }
    }

    /// The question as shown and answered: the screen's, in the transcript's
    /// words; or, while the screen isn't read or makes no sense, the
    /// transcript's question alone.
    private var prompt: PendingPrompt? { parsed?.aligned(with: pending) ?? PendingPrompt.fromCall(pending, screen: plain) }
    @Environment(\.promptRoom) private var room

    /// The card grows (a command shown whole) until it reaches the header,
    /// a strip short of it; past that, what it is about scrolls, the
    /// question and its choices staying put. Laid out in one pass
    /// (`PromptCardLayout`), from where the header ends and the composer
    /// starts: measured, what it is about came in 0pt tall for a frame
    /// and the card jumped, and the card's own top, read on every frame
    /// of its entrance, redrew the whole card each frame.
    private var contentRoom: CGFloat? {
        room.map { max(0, $0.floor - $0.ceiling - 12 - 28) }
    }

    var body: some View {
        PromptCardLayout(spacing: 10, room: contentRoom) {
            HStack(spacing: 8) {
                AgentStatusDot(status: .blocked)
                VStack(alignment: .leading, spacing: 2) {
                    if let prompt, prompt.tabs.count > 1, let tab = prompt.tab {
                        PromptTabs(tabs: prompt.tabs, current: tab) { go(to: $0, from: tab, in: prompt) }
                    } else if let header = prompt?.header, !header.isEmpty {
                        Text(header)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                    }
                    Text(prompt?.question ?? String(localized: "Waiting for you"))
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(3)
                        .contentTransition(.interpolate)
                    // The screen hasn't come through for a while: say so,
                    // rather than look stuck.
                    if prompt == nil, misses >= 2 {
                        Text("Reconnecting…")
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                            .transition(.opacity)
                    }
                }
                Spacer(minLength: 0)
                if let prompt, prompt.cancel {
                    Button { dismiss(prompt) } label: {
                        Image(systemName: "xmark")
                            .font(.footnote.weight(.semibold))
                            .frame(width: 30, height: 30)
                            .background(Theme.Text.primary.opacity(0.08), in: Circle())
                    }
                    .buttonStyle(.pressable)
                    .foregroundStyle(Theme.Text.secondary)
                    // Esc on a hardware keyboard, unless a choice is being typed.
                    .keyboardShortcut(editing == nil ? KeyboardShortcut.cancelAction : nil)
                    .accessibilityLabel("Cancel")
                    .transition(.scale(scale: 0.9).combined(with: .opacity))
                }
                Button { showScreen = true } label: {
                    Image(systemName: "rectangle.and.text.magnifyingglass")
                        .font(.footnote.weight(.semibold))
                        .frame(width: 30, height: 30)
                        .background(Theme.Text.primary.opacity(0.08), in: Circle())
                }
                .buttonStyle(.pressable)
                .foregroundStyle(Theme.Text.secondary)
                .accessibilityLabel("Show screen")
            }
            if let failure {
                Label("Not sent: \(failure)", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(Theme.Status.failed)
                    .lineLimit(2)
                    .transition(.opacity)
            }
            // Writing in the "Type something" row, the card is the question
            // and that row alone: with every choice and the context still
            // there, the keyboard covered the rows below it and the Submit
            // button, and nothing on the card let it go.
            if editing == nil, pendingEdit != nil || prompt?.context != nil {
                ScrollView(.vertical) {
                    Group {
                        if let edit = pendingEdit {
                            EditPreview(tool: edit)
                        } else if let context = prompt?.context {
                            PromptContextView(context: context) { showScreen = true }
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .layoutValue(key: PromptCardScrolls.self, value: 1)
                .transition(.opacity)
            }
            if let prompt, let approval = Self.approval(prompt) {
                approvalRow(approval, in: prompt)
            } else if let prompt {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(Array(prompt.options.enumerated()).filter { editing == nil || $0.element.number == editing }, id: \.element.id) { index, option in
                            Button {
                                Haptics.selection()
                                choose(index, in: prompt)
                            } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 10) {
                                    if !prompt.bare {
                                        Text(option.number).monospacedDigit().foregroundStyle(Theme.Text.secondary)
                                    }
                                    if let serverChecked = option.checked {
                                        let checked = pendingChecks[option.number] ?? serverChecked
                                        Image(systemName: checked ? "checkmark.square.fill" : "square")
                                            .foregroundStyle(checked ? Theme.Text.primary : Theme.Text.tertiary)
                                            .contentTransition(.symbolEffect(.replace))
                                    }
                                    if editing == option.number {
                                        TextField(option.label.hasPrefix("Type something") ? String(localized: "Type something") : option.label, text: $draft)
                                            .focused($draftFocused)
                                            .submitLabel(prompt.submit == nil ? .send : .done)
                                            .onSubmit { type(draft, at: index, in: prompt) }
                                            .foregroundStyle(Theme.Text.primary)
                                            .accessibilityIdentifier("prompt-draft")
                                    } else {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(option.label).foregroundStyle(Theme.Text.primary)
                                            if let detail = option.detail {
                                                Text(detail)
                                                    .font(.caption)
                                                    .foregroundStyle(Theme.Text.secondary)
                                                    .lineLimit(4)
                                            }
                                        }
                                        .multilineTextAlignment(.leading)
                                    }
                                    Spacer(minLength: 0)
                                    if editing == option.number {
                                        // The keyboard goes, and the choices come back,
                                        // what was written kept for the row's next tap.
                                        Button { stopEditing() } label: {
                                            Image(systemName: "keyboard.chevron.compact.down")
                                                .font(.footnote.weight(.semibold))
                                                .foregroundStyle(Theme.Text.secondary)
                                                .frame(width: 30, height: 30)
                                                .background(Theme.Text.primary.opacity(0.08), in: Circle())
                                                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                                        }
                                        .buttonStyle(.pressable)
                                        .accessibilityLabel("Hide Keyboard")
                                        .transition(.scale(scale: 0.9).combined(with: .opacity))
                                    }
                                    if chosen == option.number {
                                        Image(systemName: "checkmark")
                                            .font(.footnote.weight(.bold))
                                            .foregroundStyle(Theme.accent)
                                            .transition(.scale(scale: 0.3).combined(with: .opacity))
                                    }
                                }
                                .font(.subheadline)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 10)
                                .background(option.selected || chosen == option.number ? Theme.accent.opacity(0.16) : Theme.Text.primary.opacity(0.06),
                                            in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            }
                            .buttonStyle(.pressable)
                            .optionShortcut(option.number)
                            .transition(.offset(y: 8).combined(with: .opacity).animation(Motion.snappy.delay(Double(min(index, 12)) * 0.025)))
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .layoutValue(key: PromptCardScrolls.self, value: 2)
                if editing == nil, let label = prompt.submit.flatMap({ prompt.cursor != nil ? $0.label : nil }) ?? (prompt.submitsByEnter ? String(localized: "Submit") : nil) {
                    submitButton(label, in: prompt, ready: prompt.options.contains { o in
                        guard let sc = o.checked else { return false }
                        return pendingChecks[o.number] ?? sc
                    })
                }
            }
        }
        // Its own height, always (PromptCardLayout): a sheet coming and
        // going squeezes the bottom inset for a pass, and Text then settled
        // on fewer lines.
        .padding(14)
        // A swipe down on the card lets the keyboard go too.
        .simultaneousGesture(DragGesture(minimumDistance: 12).onEnded { if editing != nil, $0.translation.height > 20 { stopEditing() } })
        // The keyboard gone any other way (a tap on the conversation, the
        // keyboard's own dismiss key): the choices come back.
        .onChange(of: draftFocused) { _, focused in if !focused, editing != nil { stopEditing() } }
        // Words kept for a row belong to its question.
        .onChange(of: prompt?.question) { draftFor = nil }
        .floatingChrome(RoundedRectangle(cornerRadius: 24, style: .continuous), interactive: false)
        .padding(.horizontal, Theme.Spacing.gutter)
        .sensoryFeedback(trigger: prompt?.question) { _, new in new == nil ? nil : .warning }
        // Coming in with its question already read, it never changes from nil.
        .onAppear { if prompt != nil { Haptics.notify(.warning) } }
        .sheet(isPresented: $showScreen) {
            NavigationStack {
                ScrollView(.vertical) {
                    TerminalText(raw: screen).padding()
                }
                .defaultScrollAnchor(.bottom)
                .navigationTitle("Screen")
                .navigationBarTitleDisplayMode(.inline)
            }
            .presentationDetents([.medium, .large])
        }
        .task(id: pane.agentStatus) {
            chosen = nil
            if let notSent, failure == nil { failure = notSent }
            // The prompt may still be drawing when the status flips; read twice.
            for _ in 0..<2 {
                await reread()
                try? await Task.sleep(for: .milliseconds(700))
            }
        }
        // One of a few questions answered (here, or in the terminal on the
        // Mac) moves the agent on to the next with its status unchanged, so
        // nothing above reads the screen again: read it now and then while
        // the question shows.
        // Sooner while no question has been read off the screen.
        .task(id: pane.id) {
            while !Task.isCancelled {
                try? await Task.sleep(for: parsed == nil ? .milliseconds(800) : .seconds(2))
                guard !Task.isCancelled else { return }
                await reread()
            }
        }
    }

    /// A permission question (Yes / Yes, and don't ask again … / No) as
    /// one row of three, the way the desktop asks.
    private struct Approval {
        var allow: Int
        var always: Int
        var deny: Int
        /// What "Always allow" covers, in the agent's words.
        var scope: String
    }

    private static func approval(_ prompt: PendingPrompt) -> Approval? {
        guard prompt.context != nil, prompt.submit == nil, prompt.options.count == 3 else { return nil }
        let labels = prompt.options.map(\.label)
        guard labels[0] == "Yes", labels[2].hasPrefix("No") else { return nil }
        if labels[1].hasPrefix("Yes, and ") {
            return Approval(allow: 0, always: 1, deny: 2, scope: String(labels[1].dropFirst("Yes, and ".count)))
        }
        // An edit's: "Yes, allow all edits during this session (shift+tab)".
        guard labels[1].hasPrefix("Yes, allow ") else { return nil }
        let scope = labels[1].dropFirst("Yes, ".count).replacing(/\s*\(shift\+tab\)$/, with: "")
        return Approval(allow: 0, always: 1, deny: 2, scope: String(scope))
    }

    /// The file change the agent asks to make, from its transcript.
    private var pendingEdit: HerdrToolCall? {
        pending.last { ["Edit", "MultiEdit", "Write"].contains($0.name) }
    }

    private func approvalRow(_ a: Approval, in prompt: PendingPrompt) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                approvalButton("Deny", index: a.deny, in: prompt, filled: false)
                approvalButton("Always Allow", index: a.always, in: prompt, filled: false)
                approvalButton("Allow", index: a.allow, in: prompt, filled: true)
            }
            Text("Always Allow: \(a.scope)")
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(2)
                .padding(.horizontal, 4)
        }
        .transition(.offset(y: 8).combined(with: .opacity))
    }

    private func approvalButton(_ title: LocalizedStringKey, index: Int, in prompt: PendingPrompt, filled: Bool) -> some View {
        Button {
            Haptics.selection()
            choose(index, in: prompt)
        } label: {
            HStack(spacing: 5) {
                if chosen == prompt.options[index].number {
                    Image(systemName: "checkmark").font(.footnote.weight(.bold))
                }
                Text(title).lineLimit(1).minimumScaleFactor(0.85)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(filled ? Theme.Surface.background : Theme.Text.primary)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .background(filled ? AnyShapeStyle(Theme.Text.primary) : AnyShapeStyle(Theme.Text.primary.opacity(0.08)), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .optionShortcut(prompt.options[index].number)
    }

    private static func move(_ steps: Int) -> [String] {
        Array(repeating: steps < 0 ? "up" : "down", count: abs(steps))
    }

    /// Options go by Enter on their row rather than their number, which
    /// the "Type something" row takes as text while the cursor is on it.
    /// Keys move the cursor relative to where it was read, so each answer
    /// reads the screen again first and goes only to the question it was
    /// meant for.
    private func choose(_ index: Int, in seen: PendingPrompt) {
        let option = seen.options[index]
        if seen.isFreeText(index) {
            withAnimation(Motion.snappy) {
                // What was written before the keyboard went comes back.
                if draftFor != option.number { draft = option.label.hasPrefix("Type something") ? "" : option.label }
                draftFor = option.number
                editing = option.number
            }
            draftFocused = true
        } else if let serverChecked = option.checked {
            // A box toggles optimistically and rolls back if the Mac can't be reached.
            let prevOverride = pendingChecks[option.number]
            let current = prevOverride ?? serverChecked
            pendingChecks[option.number] = !current
            Haptics.impact(.light)
            Task {
                var reason: String?
                guard let now = await confirm(seen, failed: { reason = $0 }) else {
                    pendingChecks[option.number] = prevOverride
                    if let reason { failure = reason }
                    return
                }
                do {
                    let i = Self.index(index, of: seen, in: now)
                    try await tick(now.options[i].number, row: now.row(ofOption: i), in: now)
                    try? await Task.sleep(for: .milliseconds(300))
                    await reread()
                    pendingChecks.removeValue(forKey: option.number)
                } catch {
                    pendingChecks[option.number] = prevOverride
                    Haptics.notify(.error)
                    failure = error.localizedDescription
                }
            }
        } else {
            if let answering, answering.prompt.isSameAsk(as: seen), Date.now.timeIntervalSince(answering.at) < 8 { return }
            answering = (seen, .now)
            // Crisp 45ms hitstop so the thumb/eye registers the chosen option
            // before the banner leaves; a failed press brings it back.
            withAnimation(Motion.bouncy) { chosen = option.number }
            Haptics.impact(.light)
            let rm = reduceMotion
            Task {
                // However it ends, the card takes a tap again: still up, it
                // holds a question that wasn't answered.
                defer {
                    if let answering, answering.prompt.isSameAsk(as: seen) {
                        self.answering = nil
                        if chosen == option.number { withAnimation(Motion.snappy) { chosen = nil } }
                    }
                }
                await Hitstop.commit(reduceMotion: rm)
                onAnswer(seen)
                var reason: String?
                guard let now = await confirm(seen, failed: { reason = $0 }) else { return onNotSent(reason) }
                do {
                    let i = Self.index(index, of: seen, in: now)
                    try await press(now.options[i].number, row: now.row(ofOption: i), in: now)
                    // Denied, Claude waits to be told what to do instead:
                    // the composer takes over, as for "Chat about this".
                    if option.label.hasPrefix("Chat about this") || option.label.hasPrefix("No, and tell") { return onChat() }
                    // One of a few questions: the agent moves on to the next
                    // with its status unchanged.
                    for ms in [300, 700, 1500] {
                        try? await Task.sleep(for: .milliseconds(ms))
                        await reread()
                    }
                    // Liveness: if the exact same question stayed on screen after
                    // all re-reads (dropped keystroke), restore the banner so user can retry.
                    if let still = try? await read() {
                        let stillParsed = PendingPrompt.parse(ANSIText.strip(still))
                        if let stillParsed, stillParsed.aligned(with: pending).isSameAsk(as: seen) {
                            onNotSent(nil)
                        }
                    }
                } catch {
                    Haptics.notify(.error)
                    onNotSent(error.localizedDescription)
                }
            }
        }
    }

    /// Another of a few questions: Left or Right, a step at a time, as the
    /// terminal goes from one to the next.
    private func go(to i: Int, from current: Int, in seen: PendingPrompt) {
        guard i != current else { return }
        Haptics.selection()
        Task {
            guard await confirm(seen) != nil else { return }
            try? await agents.sendKeys(pane, Array(repeating: i < current ? "left" : "right", count: abs(i - current)))
            for ms in [200, 500] {
                try? await Task.sleep(for: .milliseconds(ms))
                await reread()
            }
        }
    }

    /// Esc, as the dialog's key hints offer: it goes at once, and comes back
    /// saying why if the key doesn't reach the Mac.
    private func dismiss(_ seen: PendingPrompt) {
        Haptics.selection()
        onAnswer(seen)
        Task {
            var reason: String?
            guard await confirm(seen, failed: { reason = $0 }) != nil else { return onNotSent(reason) }
            do {
                try await agents.sendKeys(pane, ["esc"])
            } catch {
                Haptics.notify(.error)
                onNotSent(error.localizedDescription)
            }
        }
    }

    /// `option` of a question built from the transcript, among the screen's
    /// choices once it reads (the same words, Claude Code's rows trimmed).
    private static func index(_ i: Int, of seen: PendingPrompt, in now: PendingPrompt) -> Int {
        guard seen.fromCall, !now.fromCall else { return i }
        let label = seen.options[i].label
        return now.options.firstIndex { $0.label == label }
            ?? now.options.firstIndex { $0.label.hasPrefix(label.trimmingCharacters(in: .punctuationCharacters)) }
            ?? i
    }

    /// Enter on `row`, or the option's number when the cursor can't be seen;
    /// the option's own keys when it has them (agy's approval panel), a
    /// pause between their groups.
    private func press(_ number: String, row: Int, in prompt: PendingPrompt) async throws {
        if let keys = prompt.keys(of: number), !keys.isEmpty {
            for (i, group) in keys.enumerated() {
                if i > 0 { try await Task.sleep(for: .milliseconds(700)) }
                try await agents.sendKeys(pane, group)
            }
            return
        }
        if let steps = prompt.steps(to: row) {
            try await agents.sendKeys(pane, Self.move(steps) + ["enter"])
        } else {
            try await agents.sendText(pane, number)
        }
    }

    /// Ticks the box on `row`: Enter, or Space where the keys under the
    /// choices say so (agy, whose Enter answers the question).
    private func tick(_ number: String, row: Int, in prompt: PendingPrompt) async throws {
        if prompt.spaceToggles, let steps = prompt.steps(to: row) {
            try await agents.sendKeys(pane, Self.move(steps) + [prompt.toggleKey])
        } else {
            try await press(number, row: row, in: prompt)
        }
    }

    /// The question on screen now, when it is still `seen`: the same
    /// question with the same options and boxes, wherever the cursor went.
    /// Anything else (answered on the Mac, a new question drawn) shows in
    /// the banner instead, and nothing is sent.
    /// A question built from the transcript (`fromCall`) goes to the screen's
    /// when it reads as the same question; when the screen makes no sense
    /// but shows the question's words, by its numbers.
    /// `failed` hears why the screen couldn't be read: a choice hides the
    /// banner as it goes, so the one that comes back says it.
    private func confirm(_ seen: PendingPrompt, failed: (String) -> Void = { _ in }) async -> PendingPrompt? {
        let text: String
        do {
            text = try await read()
            misses = 0
            if failure != nil { withAnimation(Motion.snappy) { failure = nil } }
        } catch {
            let reason = error is HedgedDial.Timeout ? String(localized: "Timed out") : error.localizedDescription
            failed(reason)
            withAnimation(Motion.snappy) {
                chosen = nil
                failure = reason
            }
            Haptics.notify(.error)
            return nil
        }
        screen = text
        plain = ANSIText.strip(text)
        let read = PendingPrompt.parse(plain)
        // Its first choice must be on screen too, as a numbered row: the
        // answer's line in the transcript repeats the question after it's
        // answered, and a number then would go into the message field.
        if read == nil, seen.fromCall, let built = PendingPrompt.fromCall(pending, screen: plain), built.isSameQuestion(as: seen),
           let first = built.options.first {
            let shown = Self.unspaced(plain)
            if shown.contains(String(Self.unspaced(built.question ?? "").prefix(24))),
               shown.contains(String(Self.unspaced("1. " + first.label).prefix(16))) {
                return built
            }
        }
        let now = read?.aligned(with: pending)
        guard let now, seen.fromCall ? now.question == seen.question : now.isSameAsk(as: seen) else {
            withAnimation(Motion.snappy) {
                parsed = read
                chosen = nil
            }
            Haptics.notify(.warning)
            return nil
        }
        if read != parsed { withAnimation(Motion.snappy) { parsed = read } }
        return now
    }

    /// Leaves the "Type something" row unsent: the keyboard goes and every
    /// choice shows again.
    private func stopEditing() {
        draftFocused = false
        withAnimation(Motion.snappy) { editing = nil }
    }

    /// The user's own words on the "Type something" row: Claude Code ticks
    /// the row as text lands on it, and a single choice goes with Enter.
    private func type(_ text: String, at index: Int, in seen: PendingPrompt) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        withAnimation(Motion.snappy) { editing = nil }
        draftFor = nil
        guard !words.isEmpty else { return }
        Task {
            guard let now = await confirm(seen) else { return }
            let i = Self.index(index, of: seen, in: now)
            let old = now.options[i].label
            let erase = old.hasPrefix("Type something") ? 0 : old.count
            if let steps = now.steps(to: now.row(ofOption: i)) {
                try? await agents.sendKeys(pane, Self.move(steps) + Array(repeating: "backspace", count: erase))
            } else if now.fromCall {
                // No cursor seen: the row's number takes the cursor to it.
                try? await agents.sendText(pane, now.options[i].number)
            } else {
                return
            }
            try? await agents.sendText(pane, words)
            if now.submit == nil {
                withAnimation(Motion.bouncy) { chosen = now.options[i].number }
                try? await agents.sendKeys(pane, ["enter"])
            }
            try? await Task.sleep(for: .milliseconds(300))
            await reread()
        }
    }

    /// Ticked boxes go in from the question's closing row: walk the cursor
    /// there and press it.
    private func submitButton(_ label: String, in seen: PendingPrompt, ready: Bool) -> some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { submitting = true }
            Task {
                if let now = await confirm(seen) {
                    // agy's: Enter answers from any row; else Enter on the Submit row.
                    let keys = now.submitsByEnter ? ["enter"] : now.submit.flatMap { now.steps(to: $0.row) }.map { Self.move($0) + ["enter"] }
                    if let keys {
                        try? await agents.sendKeys(pane, keys)
                        try? await Task.sleep(for: .milliseconds(400))
                        await reread()
                    }
                }
                withAnimation(Motion.snappy) { submitting = false }
            }
        } label: {
            HStack(spacing: 8) {
                if submitting { ProgressView().controlSize(.small).tint(Theme.Surface.background) }
                Text(label)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Surface.background)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 11)
            .background(Theme.Text.primary.opacity(ready ? 1 : 0.25), in: Capsule())
        }
        .buttonStyle(.pressable)
        .disabled(!ready || submitting)
        .padding(.top, 2)
        .transition(.offset(y: 8).combined(with: .opacity))
    }

    /// The screen, or a throw a few seconds on: a read stuck behind a
    /// dropping link (the relay waits up to 45 s for an answer) held up
    /// every read after it, and the question never showed. A second read
    /// starts if the first hasn't come back in a second and a half.
    private func read() async throws -> String {
        let agents = agents, pane = pane
        return try await HedgedDial.run(attempts: 2, stagger: .milliseconds(1500), deadline: .seconds(4)) { _ in
            try await agents.screen(pane, ansi: true)
        }
    }

    /// Without spaces and frame bars: a question wrapped in Claude Code's
    /// box carries a bar on every line.
    private static func unspaced(_ s: String) -> String {
        String(s.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) && !"│┃║".unicodeScalars.contains($0) })
    }

    private func reread() async {
        guard let text = try? await read() else {
            guard !Task.isCancelled else { return }
            withAnimation(Motion.snappy) { misses += 1 }
            return
        }
        if misses != 0 { withAnimation(Motion.snappy) { misses = 0 } }
        screen = text
        plain = ANSIText.strip(text)
        let next = PendingPrompt.parse(plain)
        guard next != parsed else { return }
        withAnimation(Motion.snappy) {
            // Another question (the next of a few): nothing on it is chosen yet.
            if let old = parsed, let next, !next.isSameAsk(as: old) {
                chosen = nil
                pendingChecks.removeAll()
            }
            parsed = next
        }
    }
}

// MARK: - Composer

/// What's typed and attached in an agent's composer but not sent, per pane,
/// so leaving the chat and coming back finds it there. The text is also
/// kept across launches; attachments (already on the computer, or still
/// going up) last while the app runs.
@MainActor
enum AgentComposerDrafts {
    /// Per paired computer (MacScope): herdr's pane ids are each computer's own.
    private static let base = "agent.composer.drafts"
    private static var kept: [String: (text: String, attachments: [AgentComposer.Attachment])] = [:]
    private static var textCache: [String: [String: String]] = [:]
    private static var dirtyKeys: Set<String> = []
    private static var flushTask: Task<Void, Never>?

    private static func cachedDict(forKey key: String) -> [String: String] {
        if let hit = textCache[key] { return hit }
        let loaded = (UserDefaults.standard.dictionary(forKey: key) as? [String: String]) ?? [:]
        textCache[key] = loaded
        return loaded
    }

    /// Fast O(1) check for information scent in AgentsHomeView tab rows.
    static func hasDraft(forScopedPane scopedID: String) -> Bool {
        let (scope, local) = HerdrScope.split(scopedID)
        let mac = scope ?? MacScope.current
        DraftPens.read(pen(local, mac))
        return holdsDraft(local, mac: mac)
    }

    private static func pen(_ pane: String, _ mac: String?) -> String { "agent." + MacScope.key(pane, mac) }

    /// Runs `change`, and tells the pane's row if its pen comes or goes.
    private static func watchingPen(_ pane: String, _ mac: String?, _ change: () -> Void) {
        let had = holdsDraft(pane, mac: mac)
        change()
        if holdsDraft(pane, mac: mac) != had { DraftPens.change(pen(pane, mac)) }
    }

    private static func holdsDraft(_ local: String, mac: String?) -> Bool {
        if let draft = kept[MacScope.key(local, mac)] {
            return !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draft.attachments.isEmpty
        }
        guard let text = cachedDict(forKey: MacScope.key(base, mac))[local] else {
            return false
        }
        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    fileprivate static func load(_ pane: String, mac: String?) -> (text: String, attachments: [AgentComposer.Attachment]) {
        if let draft = kept[MacScope.key(pane, mac)] { return draft }
        let text = cachedDict(forKey: MacScope.key(base, mac))[pane] ?? ""
        return (text, [])
    }

    fileprivate static func save(_ pane: String, text: String, attachments: [AgentComposer.Attachment], mac: String?) {
        watchingPen(pane, mac) {
            kept[MacScope.key(pane, mac)] = text.isEmpty && attachments.isEmpty ? nil : (text, attachments)
            keepText(pane, text, mac: mac)
        }
    }

    static func saveText(_ pane: String, _ text: String, mac: String?) {
        watchingPen(pane, mac) { keepText(pane, text, mac: mac) }
    }

    private static func keepText(_ pane: String, _ text: String, mac: String?) {
        let key = MacScope.key(base, mac)
        var all = cachedDict(forKey: key)
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard all.removeValue(forKey: pane) != nil else { return }
        } else {
            guard all[pane] != text else { return }
            all[pane] = text
        }
        textCache[key] = all
        dirtyKeys.insert(key)
        flushTask?.cancel()
        flushTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            flush()
        }
    }

    /// Synchronously persists all pending agent composer drafts to `UserDefaults.standard`.
    static func flush() {
        flushTask?.cancel()
        flushTask = nil
        guard !dirtyKeys.isEmpty else { return }
        let keys = dirtyKeys
        dirtyKeys.removeAll(keepingCapacity: true)
        let d = UserDefaults.standard
        for key in keys {
            if let dict = textCache[key] {
                d.set(dict, forKey: key)
            }
        }
    }

    /// An upload that ends after the composer has gone lands in the kept draft.
    fileprivate static func patch(_ pane: String, mac: String?, _ change: (inout [AgentComposer.Attachment]) -> Void) {
        let k = MacScope.key(pane, mac)
        guard var draft = kept[k] else { return }
        change(&draft.attachments)
        watchingPen(pane, mac) { kept[k] = draft.text.isEmpty && draft.attachments.isEmpty ? nil : draft }
    }
}

/// A prompt the agent gave back when stopped. Each is its own, so the same
/// words stopped twice still land.
struct RestoredPrompt: Equatable {
    let id = UUID()
    let text: String
}

/// A command for the composer to send as if picked from its "/" list: the
/// goal sheet's and editor's, so a send that fails says so where every
/// other send does.
struct ComposerCommand: Equatable {
    let id = UUID()
    let text: String
}

/// What the composer calls back with. The same set for as long as the chat
/// is open (TranscriptActions), so it never makes the composer again.
@MainActor
struct AgentComposerCalls {
    var rewind: () -> Void = {}
    /// The edited message's id, and its words.
    var resend: (String, String) -> Void = { _, _ in }
    var chipLane: (CGRect?) -> Void = { _ in }
    var goalLoop: () -> Void = {}
    var blocked: () -> Void = {}
    var sent: (String) -> Void = { _ in }
}

/// Text and photos for the agent.
///
/// Equatable: a pass of the chat that changes nothing here leaves it alone.
/// Made with new closures, it was made again with every one of them: each
/// message that came in, each line of the agent's status, the whole time it
/// worked: about a seventh of the work of a new step (PM-433). What it reads
/// of the models, and its own state, it watches itself.
private struct AgentComposer: View, Equatable {
    let agents: AgentsModel
    let pane: HerdrPane
    /// The paired computer the pane is on, for its kept draft.
    @Environment(\.herdrComputer) private var computer
    private var mac: String? { computer ?? MacScope.current }
    /// Where a message shows the moment it's sent.
    var chat: AgentChatModel? = nil
    /// The Mac doesn't answer: a draft can be written, not sent.
    var offline = false
    var placeholder = String(localized: "Message")
    /// Replies to send with a tap (AgentReplies): Claude Code's suggestion,
    /// then what the agent offered to do.
    var replies: [String] = []
    /// The turn is over and the agent can be asked to ship it.
    var ships = false
    var focusRequest = 0
    var restoredPrompt: RestoredPrompt? = nil
    /// The passages the message quotes; they go on top as blockquotes.
    var quotes: Binding<[AgentQuote]> = .constant([])
    /// A passage of a file in the pane's folder to add as a reference
    /// (AgentFileQuote): a `path:line` tile beside the composer's files.
    var fileReference: Binding<AgentFileQuote?> = .constant(nil)
    /// The chat can be rewound: /rewind opens Biny's own picker (calls.rewind)
    /// instead of going to the agent.
    var rewindable = false
    /// A rewind done: its message comes back into the field.
    var rewound: RewoundPrompt? = nil
    /// A sent message back in the field to change (AgentResend.swift):
    /// sent, it goes in its own place through calls.resend.
    var editing: Binding<HerdrEdit?> = .constant(nil)
    /// A resend that didn't go: why, and maybe its words back in the field.
    var resendFailure: ResendFailure? = nil
    /// Sent at once, as a slash command picked from the list.
    var command: ComposerCommand? = nil
    /// The agent has goals and loops to edit.
    var offersGoalLoop = false
    /// More has "Schedule a Send…" (Settings → Features to Show).
    var offersScheduledSend = true
    /// chipLane: where the chips over the field are on screen, nil while
    /// there are none. blocked: the message was refused, the agent waits on
    /// a question.
    let calls: AgentComposerCalls
    /// What the bindings hold as of this pass: two of the same state can't
    /// tell whether it changed between them.
    let bound: Bound

    struct Bound: Equatable {
        var quotes: [AgentQuote]
        var file: UUID?
        var editing: UUID?
    }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        guard a.agents === b.agents, a.chat === b.chat, a.pane == b.pane, a.bound == b.bound else { return false }
        guard a.offline == b.offline, a.placeholder == b.placeholder, a.replies == b.replies, a.ships == b.ships else { return false }
        guard a.focusRequest == b.focusRequest, a.restoredPrompt == b.restoredPrompt, a.command == b.command else { return false }
        return a.rewindable == b.rewindable && a.rewound == b.rewound && a.resendFailure == b.resendFailure && a.offersGoalLoop == b.offersGoalLoop && a.offersScheduledSend == b.offersScheduledSend
    }

    /// Carries an image annotated in the viewer to this field.
    @Environment(Lightbox.self) private var lightbox: Lightbox?

    @State private var text = ""
    @State private var draftFocus = 0
    /// Bumped to open the model list (a bare `/model` was sent).
    @State private var modelRequest = 0
    /// Where the field's words are, for the send's flight (SendFlight).
    @State private var wordsOrigin = SendFlightOrigin()
    @State private var picks: [PhotosPickerItem] = []
    @State private var choosingPhotos = false
    @State private var choosingFiles = false
    @State private var takingPhoto = false
    @State private var attachments: [Attachment] = []
    @State private var sending = false
    /// The words just sent, in case the keyboard types them back.
    @State private var justSent: SentEcho?
    @State private var error: String?
    /// The error that says the agent waits on the person: gone once it
    /// doesn't, or it stayed in red until the next send, long after the
    /// question was answered (Discord: xiaoyumuxi).
    @State private var blockedError: String?
    /// A quiet word after a send whose link dropped under it: delivered, or
    /// possibly delivered. Never in red, and the field stays empty.
    @State private var notice: String?
    @State private var dictation = Dictation()
    @State private var promptOptimizer = PromptOptimizer()
    /// The mic is being held: letting go puts the words in the field.
    @State private var micHeld = false
    @State private var restored = false
    /// Claude Code's (or, in an agy chat, agy's) models and levels as the
    /// computer lists them, for the model button, when that isn't what
    /// `launch` has already; nil on one too old to.
    @State private var claudeLaunch: AgentLaunch?
    /// What the agent can run, from the last time it was asked until it
    /// answers again: arriving after the page, it had the whole composer
    /// made twice on every opening (PM-428).
    private var launch: AgentLaunch? {
        claudeLaunch ?? AgentPickerState.switchKind(pane.agent).flatMap { agents.heldLaunch($0, cwd: pane.cwd) }
    }
    /// The agent's slash commands, read once "/" is typed.
    @State private var commands: [AgentCommand]?
    /// What the agent takes after "@" or "$" (Claude Code's subagents,
    /// codex's skills), read once it is typed.
    @State private var mentions: [AgentCommand]?
    /// The reader closed the list (Esc, a tap outside): it stays closed
    /// until the "/" is deleted and typed again.
    @State private var slashClosed = false
    /// What the field held before an edit took it, back once it's done.
    @State private var stashed: Stash?
    /// The words in the field go out later (AgentScheduledSend.swift).
    @State private var scheduling = false

    struct Stash {
        var text: String
        var attachments: [Attachment]
        var quotes: [AgentQuote]
    }

    struct Attachment: Identifiable {
        let id = UUID()
        /// A photo's thumbnail; a file shows its name instead.
        var thumbnail: UIImage?
        var name: String?
        var path: String?
        var isVideo = false
    }

    /// What follows a leading "/" while the command name is being typed.
    private var slashQuery: String? {
        guard !slashClosed else { return nil }
        return AgentCommand.slashQuery(text)
    }

    /// The "@name" (Claude Code's subagents) or "$name" (codex's skills)
    /// being typed at the end of the draft, as the desktop lists them
    /// (X: @Michael25651150).
    private var mentionQuery: (query: String, sigil: Character)? {
        guard !slashClosed, slashQuery == nil, let sigil = AgentCommand.mentionSigil(pane.agent),
              let m = AgentCommand.mentionQuery(text, sigil: sigil) else { return nil }
        return (m.query, sigil)
    }

    /// A list over the field is open: "/" commands or mentions.
    private var listShown: Bool { slashQuery != nil || mentionQuery != nil }

    /// An empty composer offers the microphone where Send would be.
    private var showsMic: Bool {
        // A held mic stays under the finger, or the touch is lost.
        if micHeld { return true }
        return dictation.state == .idle && !sending && attachments.isEmpty
            && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var canSend: Bool {
        !offline && !sending && attachments.allSatisfy { $0.path != nil }
            && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
    }

    private func startDictation() {
        Haptics.impact(.light)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Task { await dictation.start() }
    }

    private func holdMic() {
        Haptics.impact(.medium)
        micHeld = true
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #if DEBUG
        if DevFlags.dictationSample { dictation.startSample("明天早上九点提醒我给妈妈打电话", recordingVoice: false); return }
        #endif
        Task { await dictation.start() }
    }

    private func releaseMic(_ outcome: HoldToTalk.Outcome) {
        guard micHeld else {
            if outcome == .tap { startDictation() }
            return
        }
        micHeld = false
        switch outcome {
        case .tap, .send, .edit, .polish:
            Task {
                let words = await dictation.finish()
                guard !words.isEmpty else { return }
                Haptics.impact(.light)
                let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                text = typed.isEmpty ? words : typed + " " + words
            }
        case .cancel, .tooShort:
            dictation.cancel()
        }
    }

    /// Mid-chat model and thinking picker for every agent with direct
    /// in-session switch commands (Claude Code, Codex, agy, pi, omp, grok).
    private var modelPicker: AgentPickerState? {
        guard let chat, let agent = pane.agent else { return nil }
        switch agent {
        case "claude": return .running(chat.settings, launch: launch)
        case "agy": return .agyRunning(chat.settings, launch: launch)
        case "codex", "pi", "omp", "grok": return .unifiedRunning(chat.settings, agent: agent, launch: launch)
        default: return nil
        }
    }

    var body: some View {
        #if DEBUG
        let _ = DevPerf.composer()
        #endif
        VStack(spacing: 8) {
            if let edit = editing.wrappedValue {
                EditingStrip(text: edit.text) { cancelEdit() }
                    .transition(.floatUp)
            }
            ForEach(quotes.wrappedValue) { q in
                ReplyStrip(title: Text("Replying to \(pane.agent?.capitalized ?? String(localized: "the agent"))"), cite: q.cite) {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { quotes.wrappedValue.removeAll { $0.id == q.id } }
                }
                .transition(.floatUp)
            }
            if ships || !replies.isEmpty, text.isEmpty, attachments.isEmpty, quotes.wrappedValue.isEmpty, editing.wrappedValue == nil {
                chipRow.transition(.floatUp)
            }
            if let slash = slashQuery {
                SlashCommandList(commands: AgentCommand.matching(slash, in: AgentCommand.withRewind(commands ?? AgentCommand.builtIn(pane.agent), rewindable))) { command in
                    Haptics.selection()
                    if rewindable, command.name == AgentCommand.rewind.name {
                        // Biny's own: it asks which message, nothing is sent.
                        text = ""
                        calls.rewind()
                        return
                    }
                    text = "/\(command.name) "
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.floatUp)
                .task {
                    guard commands == nil else { return }
                    commands = AgentCommand.builtIn(pane.agent) + (await agents.commands(for: pane))
                }
            }
            if let m = mentionQuery {
                SlashCommandList(commands: AgentCommand.matchingMentions(m.query, in: mentions ?? [], sigil: m.sigil), sigil: String(m.sigil)) { command in
                    Haptics.selection()
                    guard let now = AgentCommand.mentionQuery(text, sigil: m.sigil) else { return }
                    text = String(text[..<now.start]) + AgentCommand.mentionText(command.name, sigil: m.sigil) + " "
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .transition(.floatUp)
                .task {
                    guard mentions == nil else { return }
                    mentions = await agents.mentions(for: pane)
                }
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(Theme.Text.destructive)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Theme.Spacing.gutter)
            } else if let notice {
                Text(notice).font(.caption).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Theme.Spacing.gutter)
                    .task(id: notice) {
                        try? await Task.sleep(for: .seconds(4))
                        if self.notice == notice { self.notice = nil }
                    }
            }
            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(attachments) { a in
                            preview(a)
                                .transition(.scale(scale: 0.7).combined(with: .opacity))
                                .overlay { if a.path == nil { ProgressView() } }
                                .overlay(alignment: .topTrailing) {
                                    Button { attachments.removeAll { $0.id == a.id } } label: {
                                        Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6))
                                    }
                                    .offset(x: 6, y: -6)
                                    .accessibilityLabel(a.isVideo ? "Remove video" : a.thumbnail == nil ? "Remove file" : "Remove photo")
                                }
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, 6)
                }
            }
            AgentComposerCard(chat: chat, onTap: { draftFocus += 1 }) {
                if dictation.state != .idle {
                    // Speaking: the words gather here, then go into the
                    // field to read over and send.
                    DictationPill(dictation: dictation, onSend: { words in
                        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        text = typed.isEmpty ? words : typed + " " + words
                    }, sendSymbol: "checkmark", sendLabel: "Use these words", plain: true)
                    .frame(minHeight: 36)
                    .transition(.opacity)
                } else {
                    AgentComposerField(text: $text, placeholder: placeholder, focusRequest: focusRequest + draftFocus,
                                       onReturn: { if canSend { submit() } },
                                       onEscape: {
                                           guard listShown else { return false }
                                           slashClosed = true
                                           return true
                                       },
                                       onEndEditing: { if listShown { slashClosed = true } },
                                       pieces: { draft in
                                           ComposerMarks.agentPieces(draft, commands: commands ?? AgentCommand.builtIn(pane.agent),
                                                                     sigil: AgentCommand.mentionSigil(pane.agent), mentions: mentions ?? [])
                                       }) { images in
                        for image in images.prefix(6) { Task { await attach(image) } }
                    }
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { wordsOrigin.rect = $0 }
                        .padding(.leading, 12)
                        .padding(.trailing, 12 + agentOptimizeTrailingWidth)
                        .padding(.vertical, 7)
                        .frame(minHeight: 36)
                        .overlay(alignment: .bottomTrailing) { agentOptimizeAccessories }
                        // The padding around the text takes a tap too, as the
                        // chat's composer does: only the text view did.
                        .background {
                            Color.clear
                                .contentShape(Rectangle())
                                .onTapGesture { draftFocus += 1 }
                        }
                        // A quick swipe up or down brings back what was sent (ComposerHistory).
                        .background(HistorySwipe(enabled: attachments.isEmpty, onSwipe: recallHistory))
                }
                AgentAttachButton {
                    [AttachMenuItem(title: String(localized: "Photos & Videos"), image: "photo.on.rectangle") { choosingPhotos = true },
                     AttachMenuItem(title: String(localized: "Take Photo"), image: "camera") { takingPhoto = true },
                     AttachMenuItem(title: String(localized: "Files"), image: "folder") { choosingFiles = true }]
                }
                if !moreItems.isEmpty { AgentMoreButton { moreItems } }
                if let picker = modelPicker {
                    if !picker.efforts.isEmpty { AgentEffortButton(state: picker) { switchEffort($0) } }
                    AgentModelButton(state: picker, onModel: switchModel, request: modelRequest)
                } else if chat?.settings.model != nil || quickCommands.contains("model") {
                    AgentOwnModelButton(model: chat?.settings.model,
                                        onSwitch: quickCommands.contains("model") ? { pick("/model") } : nil)
                }
                if let settings = chat?.settings {
                    AgentContextButton(settings: settings, onCompact: canCompact ? { pick("/compact") } : nil)
                }
                ZStack {
                    if showsMic {
                        Button(action: startDictation) {
                            Image(systemName: "mic.fill")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Theme.Personal.onPrimary)
                                .frame(width: ComposerTools.sendSize, height: ComposerTools.sendSize)
                                .background(Theme.Personal.primary, in: Circle())
                                .contentShape(Circle())
                        }
                        .buttonStyle(.pressable)
                        // Tap: talk until done is pressed. Hold: talk while
                        // held, and letting go puts the words in the field.
                        .overlay {
                            HoldToTalkZone(onTap: startDictation,
                                           onHoldBegan: holdMic,
                                           onMove: { _ in },
                                           onRelease: releaseMic,
                                           onInterrupted: { releaseMic(.cancel) })
                        }
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                        .accessibilityLabel("Dictate")
                        .accessibilityIdentifier("agentComposerMic")
                    } else if dictation.state == .idle {
                        AgentSendButton(canSend: canSend, sending: sending, action: submit)
                            .animation(Motion.snappy, value: canSend)
                    }
                }
                .frame(width: ComposerTools.sendSize, height: ComposerTools.sendSize)
            }
            .task(id: (pane.agent ?? "") + "\u{0}" + (pane.cwd ?? "")) {
                // Asked first: the answer is what `launch` gives once it's in.
                let shown = launch
                if let kind = AgentPickerState.switchKind(pane.agent), let got = await agents.launchOptions(kind, cwd: pane.cwd), got != shown { claudeLaunch = got }
            }
            .animation(Motion.snappy, value: dictation.state == .idle)
            .animation(Motion.snappy, value: showsMic)
        }
        .padding(.bottom, 8)
        .animation(Motion.snappy, value: replies)
        .animation(Motion.snappy, value: ships)
        .animation(Motion.snappy, value: text.isEmpty)
        .animation(Motion.snappy, value: slashQuery == nil)
        .animation(Motion.snappy, value: mentionQuery == nil)
        .animation(Motion.snappy, value: attachments.map(\.id))
        .animation(Motion.snappy, value: error)
        .animation(Motion.snappy, value: notice)
        .photosPicker(isPresented: $choosingPhotos, selection: $picks, maxSelectionCount: 6, matching: .any(of: [.images, .videos]))
        .sheet(isPresented: $scheduling) {
            AgentScheduledSendSheet(agents: agents, pane: pane, current: pane.scheduledSend,
                                    draft: text.trimmingCharacters(in: .whitespacesAndNewlines)) {
                text = ""
            }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls.prefix(6) { Task { await attach(file: url) } }
        }
        // A photo taken here goes up as JPEG, as from the Biny chat's composer (Discord: closedai777).
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { ui in
                guard let ui else { return }
                Task {
                    guard let picture = await AgentPicture.taken(ui) else { return }
                    await upload(picture.thumbnail, picture.data, picture.mimeType)
                }
            }
            .ignoresSafeArea()
        }
        .onChange(of: lightbox?.draft?.id, initial: true) {
            guard let lightbox, let result = lightbox.draft?.result else { return }
            lightbox.draft = nil
            let words = ImageEditInstruction.draft(marks: result.marks, note: result.note)
            text = [text.trimmingCharacters(in: .whitespacesAndNewlines), words].filter { !$0.isEmpty }.joined(separator: "\n\n")
            draftFocus += 1
            Task {
                let picture = await AgentPicture.ready(result.data, mimeType: result.mediaType)
                await upload(picture.thumbnail, picture.data, picture.mimeType)
            }
        }
        .onAppear {
            // Speech ready before the microphone is touched.
            Dictation.prewarm()
            guard !restored else { return }
            restored = true
            let draft = AgentComposerDrafts.load(pane.id, mac: mac)
            if text.isEmpty { text = draft.text }
            if attachments.isEmpty { attachments = draft.attachments }
            #if DEBUG
            // BINY_DEV_AUTOSEND: a message sent without a tap, once a run
            // (the page can be built more than once).
            if !DevFlags.autoSendText.isEmpty, !Self.autoSent {
                Self.autoSent = true
                Task {
                    try? await Task.sleep(for: .seconds(3))
                    text = DevFlags.autoSendText
                    submit()
                }
            }
            #endif
        }
        .onChange(of: fileReference.wrappedValue?.token, initial: true) {
            guard let r = fileReference.wrappedValue, r.kind == .reference else { return }
            fileReference.wrappedValue = nil
            if !attachments.contains(where: { $0.path == r.place }) {
                withAnimation(Motion.snappy) { attachments.append(Attachment(name: r.tileName, path: r.place)) }
            }
            notice = String(localized: "Added to the message as a reference")
            draftFocus += 1
        }
        .onChange(of: fileReference.wrappedValue?.token, initial: true) {
            guard let r = fileReference.wrappedValue, r.kind == .mention else { return }
            fileReference.wrappedValue = nil
            // The composer may be new (the sheet switched to the chat):
            // the draft comes back first, so the path goes after it.
            if !restored {
                restored = true
                let draft = AgentComposerDrafts.load(pane.id, mac: mac)
                if text.isEmpty { text = draft.text }
                if attachments.isEmpty { attachments = draft.attachments }
            }
            text = AgentFileQuote.mentioning(r.path, after: text)
            draftFocus += 1
        }
        .onChange(of: editing.wrappedValue?.id) { _, id in
            guard id != nil, let edit = editing.wrappedValue else { return }
            // The draft steps aside for the message; an edit taken over by
            // another keeps the draft from before the first.
            if stashed == nil { stashed = Stash(text: text, attachments: attachments, quotes: quotes.wrappedValue) }
            error = nil
            notice = nil
            justSent = nil
            text = edit.text
            attachments = []
            withAnimation(Motion.snappy) { quotes.wrappedValue = edit.quotes }
            draftFocus += 1
        }
        .onChange(of: resendFailure) { _, failure in
            guard let failure else { return }
            notice = nil
            error = failure.message
            guard let words = failure.text, !words.isEmpty else { return }
            // In front of anything typed meanwhile: it was written first.
            let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            text = typed.isEmpty ? words : words + "\n" + typed
            draftFocus += 1
        }
        .onChange(of: rewound) { _, done in
            guard let done else { return }
            error = nil
            notice = done.notice
            guard let words = done.text, !words.isEmpty else { return }
            text = words
            draftFocus += 1
        }
        .onChange(of: pane.agentStatus) { _, status in
            guard status != .blocked, let said = blockedError else { return }
            if error == said { error = nil }
            blockedError = nil
        }
        .onChange(of: command) { _, command in
            if let command { pick(command.text) }
        }
        .onChange(of: restoredPrompt) { _, prompt in
            guard let prompt else { return }
            // In front of anything typed meanwhile: it was written first.
            let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            text = typed.isEmpty ? prompt.text : prompt.text + "\n" + typed
            draftFocus += 1
        }
        .onChange(of: text) { old, now in
            // A keyboard that still held the words (Doubao's voice input,
            // pinyin) commits them back after the send: drop them again.
            if let sent = justSent {
                switch sent.judge(now) {
                case .ignore: break
                case .drop:
                    justSent = nil
                    text = ""
                    return
                case .disarm: justSent = nil
                }
            }
            promptOptimizer.syncDraft(now)
            // An edit's words aren't the draft; the draft waits in the stash.
            if editing.wrappedValue == nil { AgentComposerDrafts.saveText(pane.id, now, mac: mac) }
            if slashClosed, AgentCommand.slashQuery(now) == nil,
               AgentCommand.mentionSigil(pane.agent).flatMap({ AgentCommand.mentionQuery(now, sigil: $0) }) == nil { slashClosed = false }
        }
        .onDisappear {
            dictation.cancel()
            promptOptimizer.cancel(clearUndo: false)
            if let stashed, editing.wrappedValue != nil {
                AgentComposerDrafts.save(pane.id, text: stashed.text, attachments: stashed.attachments, mac: mac)
            } else {
                AgentComposerDrafts.save(pane.id, text: text, attachments: attachments, mac: mac)
            }
            AgentComposerDrafts.flush()
        }
        .onChange(of: picks) { _, items in
            guard !items.isEmpty else { return }
            picks = []
            for item in items { Task { await attach(item) } }
        }
    }

    /// Amp's row over the composer once a turn is over: Ship (and, under
    /// its chevron, the rest of what finishing a change takes), then the
    /// replies, each sent with a tap. Long-pressed, a reply goes into the
    /// field to edit instead.
    private var chipRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if ships { shipButton }
                ForEach(replies, id: \.self) { replyChip($0) }
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { calls.chipLane($0) }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 4)
        }
        .scrollClipDisabled()
        .disabled(sending)
        .onDisappear { calls.chipLane(nil) }
    }

    /// Switch model mid-chat using the agent's own slash command (`/model` or omp's `/switch`).
    private func switchModel(_ id: String?, custom: Bool) {
        let agent = pane.agent ?? "claude"
        guard let cmd = AgentPickerState.modelCommand(agent: agent, id: id, custom: custom) else { return }
        pick(cmd) {
            if !custom, let id, id != "default" {
                $0.assume(model: AgentPickerState.assumed(id, aliases: $0.settings.aliases))
            }
        }
    }

    /// Switch thinking effort mid-chat (`pi`: `/thinking`, `codex`: `/model --reasoning=`, others: `/effort`).
    private func switchEffort(_ level: String?) {
        let agent = pane.agent ?? "claude"
        let cur = chat?.settings.current ?? launch?.current?.model
        guard let cmd = AgentPickerState.effortCommand(agent: agent, level: level, currentModel: cur) else { return }
        pick(cmd) { $0.assume(effort: level ?? "auto") }
    }

    private var shipButton: some View {
        HStack(spacing: 0) {
            Button {
                Haptics.impact(.light)
                send(ShipAction.ship.prompt)
            } label: {
                Label("Ship", systemImage: ShipAction.ship.icon)
                    .font(.subheadline.weight(.semibold))
                    .padding(.leading, 14)
                    .padding(.trailing, 10)
                    .frame(height: 38)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityHint(ShipAction.ship.prompt)
            Capsule().fill(Theme.Text.primary.opacity(0.15)).frame(width: 1, height: 18)
            Menu {
                ForEach(ShipAction.more, id: \.self) { a in
                    Button(a.label, systemImage: a.icon) {
                        Haptics.impact(.light)
                        send(a.prompt)
                    }
                }
            } label: {
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 34, height: 38)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More Ways to Ship")
        }
        .foregroundStyle(Theme.Text.primary)
        .floatingChrome(Capsule(), interactive: false)
        .accessibilityIdentifier("agentShip")
    }

    /// One reply: a tap sends it as is; a long press asks whether to send
    /// it or put it in the message field to edit.
    private func replyChip(_ reply: String) -> some View {
        Button {
            Haptics.impact(.light)
            send(reply)
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.body)
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(Theme.Palette.primaryForeground, Theme.accent)
                Text(reply)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 240, alignment: .leading)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .font(.subheadline)
            .foregroundStyle(Theme.Text.primary)
            .padding(.leading, 9)
            .padding(.trailing, 14)
            .frame(height: 38)
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .contextMenu {
            Button("Send", systemImage: "arrow.up") { send(reply) }
            Button("Edit", systemImage: "pencil") { take(reply) }
        }
        .accessibilityLabel("Send suggestion: \(reply)")
        .accessibilityAction(named: "Edit") { take(reply) }
        .floatingChrome(Capsule(), interactive: false)
        .accessibilityIdentifier("agentReply")
    }

    private func take(_ suggestion: String) {
        text = suggestion
        draftFocus += 1
    }

    private func attach(_ item: PhotosPickerItem) async {
        if VideoExport.isVideo(item) { return await attach(video: item) }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let picture = await AgentPicture.photo(data, png: item.supportedContentTypes.contains(.png)) else { return }
        await upload(picture.thumbnail, picture.data, picture.mimeType)
    }

    private func attach(_ image: UIImage) async {
        guard let picture = await AgentPicture.pasted(image) else { return }
        await upload(picture.thumbnail, picture.data, picture.mimeType)
    }

    /// A file from Files goes up under its own name, which the agent sees.
    private func attach(file url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = await pickedFile(url) else {
            error = String(localized: "Couldn't read \(url.lastPathComponent).")
            return
        }
        guard data.count <= 30_000_000 else {
            error = String(localized: "\(url.lastPathComponent) is over 30 MB.")
            return
        }
        let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        await upload(nil, data, mime, name: url.lastPathComponent)
    }

    /// A video goes up as a 720p MP4 under its own name; the chip shows
    /// right away and fills in its still once the conversion is done.
    private func attach(video item: PhotosPickerItem) async {
        var attachment = Attachment(isVideo: true)
        attachments.append(attachment)
        Haptics.selection()
        do {
            let video = try await VideoExport.mp4(from: item)
            defer { video.discard() }
            guard video.bytes <= 200_000_000 else {
                throw VideoExportError(errorDescription: String(localized: "\(video.name) is over 200 MB."))
            }
            guard let i = attachments.firstIndex(where: { $0.id == attachment.id }) else { return }
            attachments[i].thumbnail = video.thumbnail
            attachments[i].name = video.name
            attachment = attachments[i]
            let path = try await agents.upload(file: video.url, mimeType: "video/mp4", name: video.name)
            uploaded(attachment.id, path)
        } catch {
            dropped(attachment.id)
            self.error = error.localizedDescription
        }
    }

    @ViewBuilder private func preview(_ a: Attachment) -> some View {
        if let thumbnail = a.thumbnail {
            Image(uiImage: thumbnail)
                .resizable()
                .scaledToFill()
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay { if a.isVideo && a.path != nil { VideoBadge() } }
        } else if a.isVideo {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Theme.Text.primary.opacity(0.06))
                .frame(width: 64, height: 64)
        } else {
            VStack(spacing: 4) {
                Image(systemName: "doc").font(.title3).foregroundStyle(Theme.Text.secondary)
                Text(a.name ?? String(localized: "File"))
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .truncationMode(.middle)
            }
            .padding(6)
            .frame(width: 88, height: 64)
            .background(Theme.Text.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    private func upload(_ thumbnail: UIImage?, _ body: Data, _ mime: String, name: String? = nil) async {
        let attachment = Attachment(thumbnail: thumbnail, name: name)
        attachments.append(attachment)
        Haptics.selection()
        do {
            let path = try await agents.upload(body, mimeType: mime, name: name)
            uploaded(attachment.id, path)
        } catch {
            dropped(attachment.id)
            self.error = error.localizedDescription
        }
    }

    /// Lands in the field, or in the kept draft if the chat was left meanwhile.
    private func uploaded(_ id: UUID, _ path: String) {
        if let i = attachments.firstIndex(where: { $0.id == id }) { attachments[i].path = path }
        AgentComposerDrafts.patch(pane.id, mac: mac) { list in
            if let i = list.firstIndex(where: { $0.id == id }) { list[i].path = path }
        }
    }

    private func dropped(_ id: UUID) {
        attachments.removeAll { $0.id == id }
        AgentComposerDrafts.patch(pane.id, mac: mac) { $0.removeAll { $0.id == id } }
    }

    #if DEBUG
    @MainActor private static var autoSent = false
    #endif

    /// Words the bubble shows whole, as typed: no board context folded
    /// under it, no image path drawn as a picture.
    static func flies(_ message: String) -> Bool {
        guard SendFlight.flies(message) else { return false }
        let (said, context) = BoardContext.split(message)
        return context == nil && said == message && HerdrMedia.imagePaths(in: message).isEmpty
    }

    private var showOptimize: Bool {
        !offline && dictation.state == .idle && !sending
            && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || promptOptimizer.isOptimizing)
    }

    private var showOptimizeUndo: Bool {
        dictation.state == .idle && !sending && promptOptimizer.canUndo
    }

    private var agentOptimizeTrailingWidth: CGFloat {
        (showOptimize ? 30 : 0) + (showOptimizeUndo ? 30 : 0)
    }

    @ViewBuilder
    private var agentOptimizeAccessories: some View {
        if showOptimize || showOptimizeUndo {
            HStack(spacing: 0) {
                if showOptimizeUndo {
                    Button {
                        Haptics.selection()
                        if let restored = promptOptimizer.popUndo() {
                            TextComposition.endComposition()
                            text = restored.text
                            TextComposition.dropUndo()
                        }
                    } label: {
                        Image(systemName: "arrow.uturn.backward")
                            .font(.system(size: 15, weight: .regular))
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(width: 30, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Undo optimization"))
                    .accessibilityIdentifier("agentComposerOptimizeUndo")
                }
                if showOptimize {
                    let running = promptOptimizer.isOptimizing
                    Button {
                        Haptics.impact(.light)
                        error = nil
                        let api = BinyAPI(backend: agents.backend)
                        promptOptimizer.toggleOptimize(
                            draft: text,
                            run: { prompt in
                                try await api.optimizePrompt(prompt, mode: "herdr")
                            },
                            currentText: { text },
                            apply: { optimized, _ in
                                TextComposition.endComposition()
                                text = optimized
                                TextComposition.dropUndo()
                            },
                            onError: { msg in
                                error = msg
                            }
                        )
                    } label: {
                        Group {
                            if running {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(Theme.Text.secondary)
                            } else {
                                Image(systemName: "sparkles")
                                    .font(.system(size: 15, weight: .regular))
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                        .frame(width: 30, height: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(running ? String(localized: "Optimizing prompt… Tap to cancel") : String(localized: "Optimize prompt"))
                    .accessibilityIdentifier("agentComposerOptimizePrompt")
                }
            }
            .padding(.trailing, 6)
        }
    }

    private func submit() {
        promptOptimizer.cancel(clearUndo: true)
        if let edit = editing.wrappedValue {
            sendEdit(edit)
            return
        }
        if rewindable, attachments.isEmpty, AgentCommand.isRewind(text) {
            // Biny's own /rewind (AgentRewind.swift), not the agent's terminal one.
            text = ""
            calls.rewind()
            return
        }
        if attachments.isEmpty, quotes.wrappedValue.isEmpty, modelPicker?.showsModel == true,
           AgentPickerState.opensPicker(text, agent: pane.agent) {
            // Biny's own list, not the picker on the agent's terminal.
            text = ""
            Haptics.selection()
            modelRequest += 1
            return
        }
        // A path with a space in it is quoted, so it stays one path.
        let paths = attachments.compactMap(\.path).map { $0.contains(" ") ? "\"\($0)\"" : $0 }
        var message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !paths.isEmpty { message = (paths + [message]).filter { !$0.isEmpty }.joined(separator: " ") }
        let qs = quotes.wrappedValue
        guard !qs.isEmpty, !message.isEmpty else {
            send(message)
            return
        }
        withAnimation(Motion.snappy) { quotes.wrappedValue = [] }
        send(HerdrQuote.compose(qs.map(\.text), message: message), quoted: qs)
    }

    /// The message as changed, sent in the original's place (the pane
    /// rewinds to before it, then sends); the draft from before comes back.
    private func sendEdit(_ edit: HerdrEdit) {
        let paths = attachments.compactMap(\.path).map { $0.contains(" ") ? "\"\($0)\"" : $0 }
        var message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !paths.isEmpty { message = (paths + [message]).filter { !$0.isEmpty }.joined(separator: " ") }
        guard !message.isEmpty, !offline else { return }
        if !quotes.wrappedValue.isEmpty { message = HerdrQuote.compose(quotes.wrappedValue.map(\.text), message: message) }
        TextComposition.endComposition()
        let typed = text
        ComposerHistory.herdr.add(typed, box: pane.id)
        Haptics.notify(.success)
        error = nil
        notice = nil
        let emptied = stashed?.text.isEmpty ?? true
        finishEdit()
        // A keyboard that still held the words types them back only into
        // an empty field (no draft came back).
        if emptied {
            justSent = SentEcho(text: typed.trimmingCharacters(in: .whitespacesAndNewlines), at: Date())
            TextComposition.clearLeftover(typed) { [text = $text] in text.wrappedValue.isEmpty }
        }
        calls.resend(edit.messageID, message)
    }

    /// Out of the edit: the field as it was before it.
    private func cancelEdit() {
        Haptics.selection()
        error = nil
        finishEdit()
    }

    private func finishEdit() {
        let before = stashed
        stashed = nil
        withAnimation(Motion.snappy) {
            editing.wrappedValue = nil
            quotes.wrappedValue = before?.quotes ?? []
        }
        text = before?.text ?? ""
        attachments = before?.attachments ?? []
        AgentComposerDrafts.save(pane.id, text: text, attachments: attachments, mac: mac)
        AgentComposerDrafts.flush()
    }

    /// The agent's own /model and /compact, when it has them: what the
    /// model button and More offer for an agent other than Claude Code (Discord: -。-).
    private var quickCommands: [String] {
        let names = Set(AgentCommand.builtIn(pane.agent).map(\.name))
        return ["model", "compact"].filter(names.contains)
    }

    private var canCompact: Bool { modelPicker != nil || quickCommands.contains("compact") }

    /// What More holds: what the chat can do beyond a message.
    private var moreItems: [AttachMenuItem] {
        var rows: [AttachMenuItem] = []
        if offersGoalLoop {
            rows.append(AttachMenuItem(title: String(localized: "Goal or loop…"), image: GoalGlyph.goal, action: calls.goalLoop))
        }
        if offersScheduledSend, agents.scheduledSendSupported {
            // The field's words, sent by the computer at a set time.
            let blank = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            rows.append(AttachMenuItem(title: String(localized: "Schedule a Send…"), image: "clock",
                                       disabled: offline || editing.wrappedValue != nil || blank) { scheduling = true })
        }
        if canCompact {
            rows.append(AttachMenuItem(title: String(localized: "Compact context"), image: "rectangle.compress.vertical") { pick("/compact") })
        }
        return rows + permissionItems
    }

    private var permissionItems: [AttachMenuItem] {
        guard pane.canSetPermission else { return [] }
        let cur = pane.effectivePermissionMode ?? "ask"
        let busy = agents.restarts[pane.id]?.running == true
        func set(_ mode: String) {
            Haptics.impact(.medium)
            agents.setPermissionMode(pane, mode: mode)
        }
        var rows: [AttachMenuItem] = []
        if cur == "auto" { rows.append(AttachMenuItem(title: String(localized: "Auto mode"), disabled: true, checked: true)) }
        rows.append(AttachMenuItem(title: String(localized: "Ask every time"), disabled: busy, checked: cur == "ask") { set("ask") })
        rows.append(AttachMenuItem(title: String(localized: "Full access"), disabled: busy, checked: cur == "bypass") { set("bypass") })
        rows[0].startsGroup = true
        rows[0].groupTitle = String(localized: "Permission mode")
        return rows
    }

    /// Sends a command without touching what is being typed. `assume` shows
    /// at once what it will make of the chat's settings; a command that
    /// never got there, or that Codex refused, takes that back.
    private func pick(_ command: String, assume: (AgentChatModel) -> Void = { _ in }) {
        Haptics.selection()
        error = nil
        notice = nil
        let shown = pane.commandShowsOnScreen(command) ? nil : chat?.send(command)
        calls.sent(command)
        let before = chat?.settings
        if let chat { assume(chat) }
        let assumed = chat?.settings
        func takeBack() {
            if let before, let assumed { chat?.takeBack(assumed, to: before) }
        }
        Task {
            let screen = await agents.screenBeforeSwitch(pane, command)
            let outcome: HerdrSendOutcome
            do {
                outcome = .of(try await agents.prompt(pane, command))
            } catch {
                outcome = .of(error)
            }
            switch outcome {
            case .sent, .sentAfterDrop, .maybeSent:
                if let shown { chat?.sent(shown) }
                notice = outcome.notice
                if let refused = await agents.codexRefusal(pane, since: screen) {
                    takeBack()
                    Haptics.notify(.error)
                    self.error = refused
                }
            case .notSent(let reason):
                if let shown { chat?.unsend(shown) }
                takeBack()
                Haptics.notify(.error)
                self.error = reason
            }
        }
    }

    /// A swipe on the field: the message sent before (up) or after (down).
    private func recallHistory(older: Bool) {
        guard let recalled = ComposerHistory.herdr.step(box: pane.id, older: older, text: text), recalled != text else { return }
        justSent = nil
        text = recalled
        Haptics.selection()
    }

    /// Sent at once: the field clears and the message shows in the chat
    /// before the Mac answers. Only a send that surely never reached the
    /// Mac takes it back, into the field again with the reason; one the
    /// Mac may have (the link dropped after it went out) stays sent, so it
    /// is never sent, and run, twice.
    private func send(_ message: String, quoted: [AgentQuote] = []) {
        guard !message.isEmpty, !sending else { return }
        sending = true
        error = nil
        notice = nil
        let typed = text
        let attached = attachments
        // The session never shows the command, so neither does the chat.
        let shows = !pane.commandShowsOnScreen(message)
        // The words leave the field and fly to their bubble (SendFlight),
        // when the bubble draws them as the field did.
        if shows, quoted.isEmpty, attached.isEmpty, Self.flies(message) {
            chat?.flight.start(text: message, from: wordsOrigin.rect)
        }
        // Words an input method still marks (Doubao's voice input, pinyin)
        // are settled first: cleared while marked, the keyboard committed
        // them back once the message had gone (Discord: lxcontract).
        TextComposition.endComposition()
        justSent = SentEcho(text: typed.trimmingCharacters(in: .whitespacesAndNewlines), at: Date())
        text = ""
        TextComposition.clearLeftover(typed) { [text = $text] in text.wrappedValue.isEmpty }
        attachments = []
        AgentComposerDrafts.save(pane.id, text: "", attachments: [], mac: mac)
        AgentComposerDrafts.flush()
        let shown = shows ? chat?.send(message) : nil
        if let shown { chat?.flight.claim(shown, text: message) }
        Haptics.notify(.success)
        calls.sent(message)
        Task {
            defer { sending = false }
            let screen = await agents.screenBeforeSwitch(pane, message)
            let outcome: HerdrSendOutcome
            do {
                outcome = .of(try await agents.prompt(pane, message))
            } catch let e as AgentError where e.agentBlocked {
                // herdr's "t13 is blocked (permission)": who waits, and where
                // to answer; the question comes up over the field.
                calls.blocked()
                let reason = String(localized: "\(pane.agentName) is waiting for you to confirm an action. Answer it above first.")
                blockedError = reason
                outcome = .notSent(reason)
            } catch {
                outcome = .of(error)
            }
            switch outcome {
            case .sent, .sentAfterDrop, .maybeSent:
                if let shown { chat?.sent(shown) }
                ComposerHistory.herdr.add(typed, box: pane.id)
                notice = outcome.notice
                // Codex answers a typed `/model <id>` on its terminal only.
                if let screen {
                    Task {
                        guard let refused = await agents.codexRefusal(pane, since: screen) else { return }
                        Haptics.notify(.error)
                        self.error = refused
                    }
                }
            case .notSent(let reason):
                if let shown { chat?.unsend(shown) }
                // Whatever was typed since stays; the message comes back
                // only into an empty field.
                justSent = nil
                if text.isEmpty && attachments.isEmpty {
                    text = typed.isEmpty ? message : typed
                    attachments = attached
                    if quotes.wrappedValue.isEmpty { quotes.wrappedValue = quoted }
                }
                Haptics.notify(.error)
                self.error = reason
            }
        }
    }
}

/// Whether the window's navigation bar stands along its right edge, as on
/// iPhone Duo: the window then gives up its right side, and not its left,
/// to the bar. Read from the window, not from the pane: beside
/// the list the pane's own safe area need not show the bar.
/// Whether the system stands the navigation bar up along the window's
/// right edge (iPhone Duo's outer display, held sideways) and this view
/// reaches over to it.
struct RailProbe: UIViewRepresentable {
    @Binding var rail: Bool

    /// Whether the active window currently stands the navigation bar down its
    /// right edge. Safe for seeding detail/full-width pages (`AgentPaneView`)
    /// on frame 0 before `Probe` attaches; `Probe` still owns live updates.
    @MainActor
    static var windowHasRail: Bool {
        guard let insets = windowInsets else { return false }
        #if DEBUG
        if ProcessInfo.processInfo.environment["BINY_DEV_RAIL"] != nil {
            return insets.right > 40
        }
        #endif
        return insets.right > 40 && insets.left < 1
    }

    /// Conservative title width cap on a right-rail page before
    /// `onGeometryChange` delivers the pane's exact width.
    @MainActor
    static var fallbackRailTitleRoom: CGFloat {
        guard let window = activeWindow, let insets = windowInsets else { return 280 }
        let usable = window.bounds.width - insets.right
        guard usable > 0 else { return 280 }
        return min(320, max(160, usable - 48))
    }

    /// The width the last agent page had, on a phone before there was one the
    /// window's: a page that starts out with the width it will have isn't made
    /// again once it is measured (PM-409). Only the window's bounds are asked
    /// for, never its insets (see `windowInsets`). An iPad's page is a column.
    @MainActor
    static var likelyPageWidth: CGFloat { likelyWidth(last: lastPageWidth) }
    @MainActor static var lastPageWidth: CGFloat?
    @MainActor
    static func likelyWidth(last: CGFloat?) -> CGFloat {
        guard let window = activeWindow?.bounds.width, window > 0 else { return 0 }
        // Never more than the window's: the last page may have been sideways.
        if let last { return min(last, window) }
        return UIDevice.current.userInterfaceIdiom == .phone && !OrientationLock.isDuo ? window : 0
    }

    /// The window's safe area as a probe last read it. These are read
    /// while SwiftUI builds a page (a `@State` seed, a body), and asking the
    /// window then makes it ask the page's hosting controller whether the
    /// status bar is hidden: SwiftUI re-enters the graph it's updating, and
    /// a page that came up inside a layout (the iPad's chat column) spun in
    /// an AttributeGraph cycle and never drew. The window is read directly
    /// only before any probe has (a phone's first page); an iPad never
    /// stands its bar down the right edge and doesn't read it at all.
    @MainActor
    private static var windowInsets: UIEdgeInsets? {
        if let seen { return seen }
        if UIDevice.current.userInterfaceIdiom == .pad { return nil }
        return activeWindow?.safeAreaInsets
    }
    @MainActor fileprivate static var seen: UIEdgeInsets?

    @MainActor
    static var activeWindow: UIWindow? {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first
    }

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        view.report = { value in if rail != value { rail = value } }
        return view
    }

    func updateUIView(_ view: Probe, context: Context) {
        view.report = { value in if rail != value { rail = value } }
    }

    final class Probe: UIView {
        var report: (Bool) -> Void = { _ in }

        /// The window's size, and the scene coming back on screen: a page
        /// that kept its size through a Duo's fold is not laid out by it,
        /// so nothing else would have it looked at.
        private var windowSize: NSKeyValueObservation?
        private var activation: NSObjectProtocol?
        private var recheck: Task<Void, Never>?

        private func follow(_ window: UIWindow?) {
            windowSize = window?.layer.observe(\.bounds) { [weak self] _, _ in
                MainActor.assumeIsolated { self?.checkOnceSettled() }
            }
            if let activation { NotificationCenter.default.removeObserver(activation) }
            activation = window.flatMap(\.windowScene).map { scene in
                NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: scene, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.checkOnceSettled() }
                }
            }
            if window == nil { recheck?.cancel() }
        }

        /// Once the window's own layout is through, and again after the
        /// fold's animation. One at a time, however often the size changes.
        private func checkOnceSettled() {
            recheck?.cancel()
            recheck = Task { [weak self] in
                for wait in [0.1, 0.6] {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled, let self else { return }
                    self.check()
                }
            }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow(); follow(window); check()
            #if DEBUG
            if window != nil { WindowFit.devStale(from: self) }
            #endif
        }
        override func layoutSubviews() { super.layoutSubviews(); check() }
        override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); check() }

        /// A back swipe slides this page in from the left: until it lands,
        /// its right edge stops short of the rail. Landing moves the page
        /// without laying this view out again, so the answer read mid-slide
        /// stuck (the list kept a sidebar's wide margins until a scroll).
        /// Read again once the transition settles.
        private var awaitingTransition = false

        private func check() {
            guard let window else { return }
            WindowFit.heal(from: self, in: window)
            if !awaitingTransition, let coordinator = owningController?.transitionCoordinator {
                awaitingTransition = true
                coordinator.animate(alongsideTransition: nil) { [weak self] _ in
                    self?.awaitingTransition = false
                    self?.check()
                }
            }
            let insets = window.safeAreaInsets
            if window.isKeyWindow || RailProbe.seen == nil { RailProbe.seen = insets }
            // Only a view whose right edge runs up to the rail stands beside
            // it. An open Duo keeps the rail on the window's far right, so
            // the list column on the left is a plain sidebar: it keeps the
            // sidebar's margins, or its rows touch the screen's left edge.
            let right = convert(bounds, to: window).maxX
            var value = insets.right > 40 && insets.left < 1
                && right >= window.bounds.width - insets.right - 1
            #if DEBUG
            // BINY_DEV_RAIL: a phone simulator turned sideways (the island
            // leaves a safe area on both sides) laid out as the Duo's rail.
            if ProcessInfo.processInfo.environment["BINY_DEV_RAIL"] != nil {
                value = insets.right > 40 && right >= window.bounds.width - insets.right - 1
            }
            #endif
            // Mid-slide (a page pushed over this one, or popped off it) the
            // edge stops short of the rail for a moment: that is not the
            // rail going away. Reporting it swapped the rail's buttons for
            // the floating ones and back, a glass blob over the page.
            if awaitingTransition, !value { return }
            DispatchQueue.main.async { [report] in report(value) }
        }

        private var owningController: UIViewController? {
            var responder: UIResponder? = self
            while let next = responder?.next {
                if let controller = next as? UIViewController { return controller }
                responder = next
            }
            return nil
        }
    }
}

/// A slash command the agent takes: a built-in one, or the user's own
/// (GET /api/herdr/commands).
struct AgentCommand: Identifiable, Equatable {
    var name: String
    var description: String
    var hint: String?
    var id: String { name }

    init(_ name: String, _ description: String, hint: String? = nil) {
        self.name = name
        self.description = description
        self.hint = hint
    }

    init?(_ json: JSONValue) {
        guard let name = json["name"]?.string else { return nil }
        self.init(name, json["description"]?.string ?? "", hint: json["hint"]?.string)
    }

    /// The agent's own commands people reach for most.
    static func builtIn(_ agent: String?) -> [AgentCommand] {
        switch agent {
        case "claude": [
            AgentCommand("compact", String(localized: "Summarize the conversation to free up context")),
            AgentCommand("clear", String(localized: "Start a new conversation")),
            AgentCommand("model", String(localized: "Choose the model")),
            AgentCommand("review", String(localized: "Review a pull request")),
            AgentCommand("context", String(localized: "Show how much context is used")),
            AgentCommand("resume", String(localized: "Resume an earlier conversation")),
        ]
        case "codex": [
            AgentCommand("compact", String(localized: "Summarize the conversation to free up context")),
            AgentCommand("new", String(localized: "Start a new conversation")),
            AgentCommand("model", String(localized: "Choose the model")),
            AgentCommand("review", String(localized: "Review the current changes")),
        ]
        // pi's own (Discord: -。-); those that open a full-screen view in its TUI are left out.
        case "pi": [
            AgentCommand("model", String(localized: "Select model"), hint: "<provider/model>"),
            AgentCommand("thinking", String(localized: "Set thinking level"), hint: "<level>"),
            AgentCommand("new", String(localized: "Start a new session")),
            AgentCommand("resume", String(localized: "Resume a different session")),
            AgentCommand("compact", String(localized: "Manually compact the session context")),
            AgentCommand("fork", String(localized: "Create a new fork from a previous user message")),
            AgentCommand("clone", String(localized: "Duplicate the current session at the current position")),
            AgentCommand("session", String(localized: "Show session info and stats")),
            AgentCommand("name", String(localized: "Set session display name"), hint: "<name>"),
            AgentCommand("export", String(localized: "Export the session"), hint: "[path]"),
            AgentCommand("reload", String(localized: "Reload extensions, skills, prompts and themes")),
            AgentCommand("quit", String(localized: "Quit pi")),
        ]
        // omp's own, all of them: one that opens a full-screen view in its TUI shows on the screen.
        case "omp": [
            AgentCommand("model", String(localized: "Switch model for this session")),
            AgentCommand("switch", String(localized: "Switch model for this session only"), hint: "[model]"),
            AgentCommand("new", String(localized: "Start a new session")),
            AgentCommand("clear", String(localized: "Clear the conversation context in place, keeping the session")),
            AgentCommand("compact", String(localized: "Manually compact the session context")),
            AgentCommand("handoff", String(localized: "Summarize the session into a handoff document and compact in place"), hint: "[focus instructions]"),
            AgentCommand("resume", String(localized: "Resume a different session"), hint: "[session id]"),
            AgentCommand("retry", String(localized: "Retry the last failed agent turn")),
            AgentCommand("plan", String(localized: "Toggle plan mode (agent plans before executing)"), hint: "[prompt]"),
            AgentCommand("goal", String(localized: "Toggle goal mode (persistent autonomous objective for this session)")),
            AgentCommand("btw", String(localized: "Ask a side question"), hint: "[question]"),
            AgentCommand("queue", String(localized: "Queue a message for after the agent yields"), hint: "<message>"),
            AgentCommand("fast", String(localized: "Toggle fast service")),
            AgentCommand("context", String(localized: "Show estimated context usage breakdown")),
            AgentCommand("usage", String(localized: "Show provider usage and limits")),
            AgentCommand("todo", String(localized: "View or modify the agent's todo list")),
            AgentCommand("rename", String(localized: "Rename the current session (omit title to generate)"), hint: "[title]"),
            AgentCommand("export", String(localized: "Export session to HTML file"), hint: "[path]"),
            AgentCommand("restart", String(localized: "Restart omp with the same launch flags, resuming this session")),
            AgentCommand("effort", String(localized: "Set reasoning effort (thinking level) for this session"), hint: "[level]"),
            AgentCommand("loop", String(localized: "Toggle loop mode: the next prompt re-submits after every yield"), hint: "[count]"),
            AgentCommand("guided-goal", String(localized: "Have the agent interview you in chat, then set up goal mode")),
            AgentCommand("plan-review", String(localized: "Re-open the plan review for the latest plan (plan mode only)")),
            AgentCommand("vibe", String(localized: "Toggle vibe mode (persistent fast/good worker sessions; read-only toolset)")),
            AgentCommand("ultrafast", String(localized: "Toggle Ultrafast service on supported OpenAI-family models")),
            AgentCommand("slow", String(localized: "Toggle slow mode (flex tier, lower priority)")),
            AgentCommand("skillful", String(localized: "Toggle listing available skills in the system prompt (session only)")),
            AgentCommand("extended-context", String(localized: "Toggle extended context windows")),
            AgentCommand("computer", String(localized: "Toggle computer use for this session")),
            AgentCommand("advisor", String(localized: "Toggle the advisor (a second model that reviews each turn and injects notes)")),
            AgentCommand("force", String(localized: "Force next turn to use a specific tool"), hint: "<tool>"),
            AgentCommand("schedule", String(localized: "Send a prompt later: after a duration, at a time, or when the rate limit resets")),
            AgentCommand("pause", String(localized: "Freeze all agents (main, subagents, advisor) until resumed")),
            AgentCommand("tan", String(localized: "Run a full background agent on tangential work")),
            AgentCommand("cleanse", String(localized: "Detect and fix project diagnostics with parallel subagents")),
            AgentCommand("omfg", String(localized: "Forge a rule from a complaint to stop a recurring behavior")),
            AgentCommand("ratchet", String(localized: "Build (or reuse) an eval for an LLM flow, then hillclimb it unattended")),
            AgentCommand("commit", String(localized: "Commit only the changes this agent and its subagents made")),
            AgentCommand("prewalk", String(localized: "Arm, restart, or cancel a one-shot model handoff")),
            AgentCommand("modelpreset", String(localized: "Save and switch model presets (role models + thinking level)")),
            AgentCommand("sampling", String(localized: "Show or set sampling overrides for this session (provider support varies)")),
            AgentCommand("fresh", String(localized: "Reset provider stream state without changing the local transcript")),
            AgentCommand("shake", String(localized: "Drop heavy content from context (tool results, large blocks)")),
            AgentCommand("delete", String(localized: "Delete the current session and start a new one")),
            AgentCommand("branch", String(localized: "Rewind to a previous message in a new session, keeping this one unchanged")),
            AgentCommand("fork", String(localized: "Fork this session, or open it in a multiplexer pane or window")),
            AgentCommand("tree", String(localized: "Navigate session tree (switch branches)")),
            AgentCommand("pin", String(localized: "Pin or unpin a session at the top of the resume list")),
            AgentCommand("unpin", String(localized: "Unpin a session from the top of the resume list")),
            AgentCommand("move", String(localized: "Move the current session to a different directory"), hint: "<path>"),
            AgentCommand("wt", String(localized: "Move this session into a new worktree, changes included")),
            AgentCommand("add-dir", String(localized: "Add a workspace directory to this session (multi-root)"), hint: "<path>"),
            AgentCommand("remove-dir", String(localized: "Remove a workspace directory from this session"), hint: "<path>"),
            AgentCommand("dirs", String(localized: "List this session's workspace directories")),
            AgentCommand("session", String(localized: "Session management commands")),
            AgentCommand("jobs", String(localized: "Show async background jobs status")),
            AgentCommand("tools", String(localized: "Show tools currently visible to the agent")),
            AgentCommand("memory", String(localized: "Inspect and operate memory maintenance")),
            AgentCommand("secrets", String(localized: "Manage saved and session secrets (list, add, rm)")),
            AgentCommand("mcp", String(localized: "Manage MCP servers (add, list, remove, test)")),
            AgentCommand("ssh", String(localized: "Manage SSH hosts (add, list, remove)")),
            AgentCommand("skills", String(localized: "Search, install, and update registry skills; review learned skills")),
            AgentCommand("plugins", String(localized: "View and manage installed plugins")),
            AgentCommand("marketplace", String(localized: "Manage marketplace plugin sources and installed plugins")),
            AgentCommand("reload-plugins", String(localized: "Reload plugin skills, commands, agents, and MCP")),
            AgentCommand("extensions", String(localized: "Open Extension Control Center dashboard")),
            AgentCommand("agents", String(localized: "Open the agents hub (per-agent model, prewalk, and advisor)")),
            AgentCommand("hub", String(localized: "Open the live Agent Hub (subagents, including finished ones)")),
            AgentCommand("git", String(localized: "Open the git UI (split diff viewer, staging, commit composer)")),
            AgentCommand("local", String(localized: "Open a session local:// file in $EDITOR (picker when no name given)"), hint: "[name]"),
            AgentCommand("copy", String(localized: "Pick text or code from the conversation to copy")),
            AgentCommand("open", String(localized: "Open the last link from the conversation in your browser")),
            AgentCommand("dump", String(localized: "Copy session transcript to clipboard (and write LLM request JSON to tmp)")),
            AgentCommand("share", String(localized: "Share session via an encrypted link (share server or secret gist)")),
            AgentCommand("collab", String(localized: "Share this session live via a relay")),
            AgentCommand("join", String(localized: "Join a shared collab session")),
            AgentCommand("leave", String(localized: "Leave the collab session")),
            AgentCommand("trace", String(localized: "Open this session's trace in the stats dashboard")),
            AgentCommand("stats", String(localized: "Launch the local stats dashboard")),
            AgentCommand("security", String(localized: "Plan, run, inspect, import, and compare security scans")),
            AgentCommand("live", String(localized: "Start Codex-backed realtime voice mode")),
            AgentCommand("record", String(localized: "Start or stop recording this screen to a replayable file (omp play)")),
            AgentCommand("browser", String(localized: "Toggle browser eval-prelude headless vs visible mode")),
            AgentCommand("forget-approvals", String(localized: "Forget every file and folder approval Ask and remember has recorded")),
            AgentCommand("debug", String(localized: "Open debug tools selector")),
            AgentCommand("settings", String(localized: "Open settings menu")),
            AgentCommand("setup", String(localized: "Open provider setup")),
            AgentCommand("login", String(localized: "Login with OAuth provider")),
            AgentCommand("logout", String(localized: "Logout from OAuth provider")),
            AgentCommand("hotkeys", String(localized: "Show all keyboard shortcuts")),
            AgentCommand("changelog", String(localized: "Show changelog entries")),
            AgentCommand("quit", String(localized: "Quit omp")),
        ]
        default: []
        }
    }

    /// What follows a leading "/" while the command name is being typed.
    static func slashQuery(_ text: String) -> String? {
        guard text.hasPrefix("/"), !text.contains(where: \.isWhitespace) else { return nil }
        return String(text.dropFirst())
    }

    /// What the agent's composer lists mentions after (GET
    /// /api/herdr/commands?kind=mentions): "$" for codex's skills, "@" for
    /// Claude Code's subagents (X: @Michael25651150); nil for one with none.
    static func mentionSigil(_ agent: String?) -> Character? {
        switch agent {
        case "codex": "$"
        case "claude": "@"
        default: nil
        }
    }

    /// The "@name" (or "$name") being typed at the end of the text, at its
    /// start or after a space (a mail address's "@" is none): the name so
    /// far, and where the sigil is.
    static func mentionQuery(_ text: String, sigil: Character) -> (query: String, start: String.Index)? {
        guard let at = text.lastIndex(of: sigil) else { return nil }
        if at > text.startIndex, !text[text.index(before: at)].isWhitespace { return nil }
        let name = text[text.index(after: at)...]
        guard name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "_:.-".contains($0)) }) else { return nil }
        return (String(name), at)
    }

    /// The mentions whose names match, "agent-" typed in front of a
    /// subagent's or not. Ranks full-name prefixes first, then `:`-segment
    /// prefixes (e.g. `tools:tester` for `test`), then substring matches.
    static func matchingMentions(_ query: String, in all: [AgentCommand], sigil: Character) -> [AgentCommand] {
        var raw = query
        if sigil == "@", raw.lowercased().hasPrefix("agent-") { raw = String(raw.dropFirst(6)) }
        let q = raw.lowercased()
        guard !q.isEmpty else { return all }
        let fullPrefix = all.filter { $0.name.lowercased().hasPrefix(q) }
        let segPrefix = all.filter { cmd in
            let n = cmd.name.lowercased()
            return !n.hasPrefix(q) && n.split(separator: ":").contains { $0.hasPrefix(q) }
        }
        let contains = all.filter { cmd in
            let n = cmd.name.lowercased()
            return !n.hasPrefix(q) && !n.split(separator: ":").contains { $0.hasPrefix(q) } && n.contains(q)
        }
        return fullPrefix + segPrefix + contains
    }

    /// What a picked mention puts in the message: "@agent-<name>", the
    /// form Claude Code takes typed or pasted, or codex's "$<name>".
    static func mentionText(_ name: String, sigil: Character) -> String {
        sigil == "@" ? "@agent-\(name)" : "\(sigil)\(name)"
    }

    /// Names starting with what was typed first, then names containing it.
    static func matching(_ query: String, in all: [AgentCommand]) -> [AgentCommand] {
        let q = query.lowercased()
        guard !q.isEmpty else { return all }
        let starts = all.filter { $0.name.lowercased().hasPrefix(q) }
        let contains = all.filter { !$0.name.lowercased().hasPrefix(q) && $0.name.lowercased().contains(q) }
        return starts + contains
    }
}

/// The agent's slash commands above the field, narrowing as the name is typed.
struct SlashCommandList: View {
    let commands: [AgentCommand]
    /// What the names are typed after: "/", or "@" and "$" for mentions.
    var sigil = "/"
    let pick: (AgentCommand) -> Void

    var body: some View {
        if !commands.isEmpty {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(commands) { command in
                        Button { pick(command) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text(verbatim: sigil + command.name)
                                    .font(.subheadline.weight(.semibold).monospaced())
                                    .foregroundStyle(Theme.Text.primary)
                                    .fixedSize()
                                Text(command.description)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Text.secondary)
                                    .lineLimit(1)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 4)
            }
            .scrollBounceBehavior(.basedOnSize)
            // Scrolling the list keeps the keyboard up: putting it away
            // closes the list.
            .scrollDismissesKeyboard(.never)
            .frame(maxHeight: 240)
            .fixedSize(horizontal: false, vertical: true)
            .floatingChrome(RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: false)
        }
    }
}

/// A file change waiting for approval: the file, then what changes in it.
private struct EditPreview: View {
    let tool: HerdrToolCall

    var body: some View {
        let path = tool.string("file_path") ?? ""
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: tool.name == "Write" ? "doc.badge.plus" : "pencil.line")
                Text((path as NSString).lastPathComponent).fontWeight(.semibold)
                Text((path as NSString).deletingLastPathComponent.replacing(/^.*?\/(?=[^\/]+\/[^\/]+$)/, with: "…/"))
                    .foregroundStyle(Theme.Text.tertiary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            .font(.caption)
            .foregroundStyle(Theme.Text.secondary)
            ScrollView(.vertical) {
                switch tool.name {
                case "Write":
                    EditDiff(old: "", new: tool.string("content") ?? "")
                case "MultiEdit":
                    VStack(spacing: 6) {
                        ForEach(Array((tool.input["edits"]?.array ?? []).enumerated()), id: \.offset) { _, e in
                            EditDiff(old: e["old_string"]?.string ?? "", new: e["new_string"]?.string ?? "")
                        }
                    }
                default:
                    EditDiff(old: tool.string("old_string") ?? "", new: tool.string("new_string") ?? "")
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxHeight: 170)
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private extension View {
    /// ⌘ and the option's number picks it from a hardware keyboard, as
    /// the number alone does in the terminal; ⌘ keeps the digit free for
    /// the message field.
    @ViewBuilder
    func optionShortcut(_ number: String) -> some View {
        if number.count == 1, let c = number.first, c.isNumber {
            keyboardShortcut(KeyEquivalent(c), modifiers: .command)
        } else {
            self
        }
    }
}

/// What Ship sends, and what its chevron offers besides: the steps that
/// take a finished change out of the working tree, asked of the agent in
/// the person's own language.
enum ShipAction: CaseIterable {
    case ship, commit, push, pullRequest, review, test

    static var more: [ShipAction] { [.commit, .push, .pullRequest, .review, .test] }

    var label: String {
        switch self {
        case .ship: String(localized: "Ship")
        case .commit: String(localized: "Commit")
        case .push: String(localized: "Push")
        case .pullRequest: String(localized: "Open a Pull Request")
        case .review: String(localized: "Review the Changes")
        case .test: String(localized: "Run the Tests")
        }
    }

    var icon: String {
        switch self {
        case .ship: "paperplane"
        case .commit: "checkmark.circle"
        case .push: "arrow.up.to.line"
        case .pullRequest: "arrow.triangle.pull"
        case .review: "eye"
        case .test: "checklist"
        }
    }

    var prompt: String {
        switch self {
        case .ship: String(localized: "Commit these changes and push them.")
        case .commit: String(localized: "Commit these changes.")
        case .push: String(localized: "Push the commits.")
        case .pullRequest: String(localized: "Open a pull request for these changes.")
        case .review: String(localized: "Review these changes for bugs before we ship them.")
        case .test: String(localized: "Run the tests.")
        }
    }
}

/// What the apps popover opens: the dock's tabs, the computer's screen and
/// its simulators, in Amp's order.
enum AgentApp: CaseIterable {
    case files, changes, git, terminal, desktop, simulators, outputs

    var label: String {
        switch self {
        case .files: String(localized: "Files")
        case .changes: String(localized: "Changes")
        case .git: String(localized: "Git")
        case .terminal: String(localized: "Terminal")
        case .desktop: String(localized: "Desktop")
        case .simulators: String(localized: "Simulators")
        case .outputs: String(localized: "Outputs")
        }
    }

    var icon: String {
        switch self {
        case .files: "folder"
        case .changes: "plus.forwardslash.minus"
        case .git: "arrow.triangle.branch"
        case .terminal: "terminal"
        case .desktop: "display"
        case .simulators: "iphone"
        case .outputs: "tray.full"
        }
    }

    /// Its check in Settings → Features to Show; nil: always there.
    var feature: Feature? {
        switch self {
        case .files, .desktop: nil
        case .changes, .git: .git
        case .terminal: .terminal
        case .outputs: .outputs
        case .simulators: .simulator
        }
    }

    /// The dock's tabs read the pane's folder.
    var needsFolder: Bool { self != .desktop && self != .simulators }
}

/// The apps popover: the computer's name and a close button on top, then
/// one row per app, its name on the left and its mark on the right.
struct AgentAppsMenu: View {
    let computer: String
    let apps: [AgentApp]
    let open: (AgentApp) -> Void
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Text(computer)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.secondary)
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Close")
            }
            .padding(.leading, 20)
            .padding(.trailing, 10)
            .padding(.top, 10)
            .padding(.bottom, 4)
            ForEach(apps, id: \.self) { app in
                Button {
                    Haptics.selection()
                    open(app)
                } label: {
                    HStack(spacing: 24) {
                        Text(app.label)
                        Spacer(minLength: 0)
                        Image(systemName: app.icon)
                            .frame(width: 26)
                    }
                    .font(.body)
                    .foregroundStyle(Theme.Text.primary)
                    .padding(.horizontal, 20)
                    .frame(height: 46)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.pressableRow)
                .accessibilityIdentifier("agentApp-\(app)")
            }
        }
        .padding(.bottom, 8)
        .frame(width: 248)
    }
}

/// The agent chat's message rail.
enum AgentRail {
    /// The messages the reader sent, in order: the whole session's as the
    /// Mac lists them (`all`), with what is loaded but not listed yet (just
    /// sent, the list a moment behind) where it sits among them.
    static func marks(_ items: some Collection<HerdrChatItem>, sending: [HerdrChatItem], all: [TurnRailMark]? = nil) -> [TurnRailMark] {
        let listed = Set(items.lazy.map(\.id))
        let own = (Array(items) + sending.filter { !listed.contains($0.id) })
            .filter { $0.kind == .user }
            .map { TurnRailMark(id: $0.id, text: AgentQueuedStack.display($0.text ?? "")) }
        guard let all, !all.isEmpty else { return own }
        var out = all
        var at: [String: Int] = [:]
        for (i, m) in all.enumerated() where at[m.id] == nil { at[m.id] = i }
        // None of the loaded messages in the list: it is another session's,
        // or ids this Mac gives differently. What is loaded is right.
        guard own.isEmpty || own.contains(where: { at[$0.id] != nil }) else { return own }
        var after: Int?
        var pending: [TurnRailMark] = []
        for m in own {
            if let i = at[m.id] {
                if !pending.isEmpty {
                    let put = after.map { $0 + 1 } ?? i
                    out.insert(contentsOf: pending, at: put)
                    for (k, v) in at where v >= put { at[k] = v + pending.count }
                    pending = []
                }
                after = at[m.id]
            } else {
                pending.append(m)
            }
        }
        if !pending.isEmpty {
            out.insert(contentsOf: pending, at: after.map { $0 + 1 } ?? out.count)
        }
        return out
    }
}
