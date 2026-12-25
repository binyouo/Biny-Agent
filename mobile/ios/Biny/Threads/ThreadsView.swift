// Root screen: the thread list. Search, swipe actions, a new-chat button
// and a quiet connection line under the title.

import SwiftUI
import UIKit

enum ThreadsLayout: String, CaseIterable {
    case recents, projects
    /// The desktop GTD sidebar's arrangement: Favorites, the statuses, the labels.
    case gtd
    var label: String {
        switch self {
        case .recents: String(localized: "Recents")
        case .projects: String(localized: "Projects")
        case .gtd: "GTD"
        }
    }
}

/// A chat's page as the navigation stack makes it, for the reason `PanePage`
/// has: the same chat is the same page, however often the stack makes it.
private struct ThreadPage: View {
    let model: ThreadModel

    var body: some View { ChatView(model: model) }
}

struct ThreadsView: View {
    @AppEnvironment private var app
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// The open pages: on a phone the whole stack; on an iPad (two
    /// columns) the first is the page beside the list and the rest are
    /// stacked over it in the detail column.
    @State private var path: [String] = []
    @State private var query = ""
    /// Chats deleted a moment ago: off the list while Undo is still on
    /// offer; the Mac deletes them when the toast goes.
    @State private var removed: Set<String> = []
    /// The list's sections, kept across renders that change nothing in
    /// them (a push, a pop, a toast): postmortem/374.
    @State private var listMemo = ObservedMemo<ListKey, ListSections>()
    /// Select mode: the chats picked, nil when it is off (ThreadPickBar).
    @State private var picking: Set<String>?
    @AppStorage(MacScope.active("threads.later")) private var laterRaw = ""
    @State private var snoozing: ChatThread?
    @State private var toast: UndoNote?
    /// ⌘K's panel is up.
    @State private var palette = false
    /// Bumped by ⌘F: the search field takes the keyboard.
    @State private var searchFocus = 0
    /// On a phone the search field waits above the list until the list is
    /// pulled down past its top (Discord: Alex).
    @State private var searchShown = false
    /// The field going with the rows as they scroll up from it.
    @State private var searchCollapse = BandCollapse(room: ThreadsView.searchRoom)
    /// Settings is shown by RootView, above this view's per-computer
    /// identity: another computer picked in it leaves Settings open.
    private var showSettings: Bool {
        get { app.settingsOpen }
        nonmutating set { app.settingsOpen = newValue }
    }
    /// The computer's desktop, a tap away rather than inside an agent pane.
    @State private var desktop: ScreenLiveModel?
    /// The phone's tab on show (SideTabs) and herdr's own stack, held out
    /// of this view's state: this body builds Biny's whole chat list, and
    /// each tab switch or agent page pushed ran it again (PM-393). Read in
    /// SideTabs and PhoneHerdrStack only.
    @State private var phoneTabs = PhoneTabsNav(side: ThreadsView.keptShown == .herdr ? .herdr : .biny)
    /// The phone's tab on show: Biny's stack or herdr's.
    private var phoneSide: SidebarSide {
        get { phoneTabs.side }
        nonmutating set { phoneTabs.side = newValue }
    }
    /// A phone's herdr tab: its own stack over herdr's list, as each tab of
    /// the system's tab bar has.
    private var herdrPath: [String] {
        get { phoneTabs.herdrPath }
        nonmutating set { phoneTabs.herdrPath = newValue }
    }
    /// The computer, opened from the tab bar's Remote Desktop.
    @State private var tabDesktop: ScreenLiveModel?
    /// True once the off-screen herdr list has mounted (either pre-warmed after
    /// first idle frame or immediately on first switch/drag).
    @State private var herdrWarmed = ThreadsView.keptShown == .herdr
    /// A Duo's herdr page goes live (and back to its frozen rows) once the
    /// slide has landed, not on the tap: going live rebuilds the whole list
    /// and its bar's menus, and on the tap that stalled the slide's first
    /// frames, half a second with a few hundred chats (PM-376). Nil until
    /// the list first shows: then it starts as the side does.
    @State private var duoHerdrLive: Bool?
    /// The bar stands along the right edge (iPhone Duo's outer display).
    @State private var rail = false
    /// How far the rail's safe area reaches into the list from the right.
    @State private var railInset: CGFloat = 0
    @State private var reordering = false
    @State private var creatingProject = false
    /// The project whose more folders are being edited.
    @State private var foldersOf: Workspace?
    /// Pairing another computer, from the device switcher.
    @State private var addingMac = false
    @State private var rename = RenameDraft()
    /// Biny's past conversations, for her row's menu.
    @State private var personalPast: [PersonalPastThread] = []
    /// Bots and Rooms over the chats: which of the two are open
    /// (BotsSidebar), and their Manage and New Room sheets.
    @AppStorage(BotsSidebar.key) private var botsSectionsRaw = ""
    @State private var managingBots = false
    @State private var newRoom: NewRoomRequest?
    @State private var botsError: String?

    /// A tapped notification lands on its conversation, whatever was open:
    /// the stack becomes that one page, a sheet over it goes away.
    private func openRequestedThread() {
        guard let id = app.requestedThreadId else { return }
        app.requestedThreadId = nil
        let push = app.requestedPush
        app.requestedPush = false
        showSettings = false
        // Already open (the reply's notification, tapped after waiting on
        // the chat with the phone locked): stay where it is, the way back
        // with it. Made the one page over home, Back skipped the list.
        // On a phone, the tab on show first, then the other one.
        if sidebarLike, phoneSide == .herdr || herdrOnly, let kept = Self.stack(herdrPath, landingOn: id) {
            if herdrPath != kept { herdrPath = kept }
            return
        }
        if let kept = Self.stack(path, landingOn: id), !(sidebarLike && herdrOnly) {
            if sidebarLike { phoneSide = .biny }
            if path != kept { path = kept }
            return
        }
        if sidebarLike, let kept = Self.stack(herdrPath, landingOn: id) {
            phoneSide = .herdr
            if herdrPath != kept { herdrPath = kept }
            return
        }
        // Opened from a page (a card in Biny's conversation): over that
        // page, so Back returns to it.
        if push {
            if sidebarLike, phoneSide == .herdr {
                if herdrPath.last != id { herdrPath.append(id) }
            } else if path.last != id {
                path.append(id)
            }
            return
        }
        // Use herdr only: herdr's tab is the phone's one stack.
        if sidebarLike, herdrOnly {
            phoneSide = .herdr
            let target = id == AgentRoute.home ? [] : [id]
            if herdrPath != target { herdrPath = target }
            return
        }
        // The personal conversation is home itself, not a page over it.
        if personalHomeShown, id == PersonalThread.stored(for: app.pairing?.id) {
            phoneSide = .biny
            if !path.isEmpty { path = [] }
            return
        }
        // Beside the list it is the pinned Biny row's page.
        if personalEntryShown, id == PersonalThread.stored(for: app.pairing?.id) {
            if path != [PersonalRoute.home] { path = [PersonalRoute.home] }
            return
        }
        // herdr's list itself (All Computers, from the device menu): as
        // the switch over the list opens it.
        if id == AgentRoute.home {
            if sidebarLike {
                phoneSide = .herdr
                if !herdrPath.isEmpty { herdrPath = [] }
            } else {
                path = Self.agentsPath(path, overList: personalHomeShown)
            }
            return
        }
        // An agent's notification opens it over the agents list.
        // The agents' indexes, opened from the agents page's menu, too.
        let overAgents = id.hasPrefix(AgentRoute.panePrefix) || id.hasPrefix(AgentRoute.creatingPrefix) || id == AgentRoute.spaces || id == AgentRoute.allAgents || id == AgentRoute.boards || id == AgentRoute.legion || id == AgentRoute.archived || id.hasPrefix(AgentRoute.archivedPrefix)
        // A phone: over herdr's list, in its own tab.
        if sidebarLike {
            if overAgents {
                phoneSide = .herdr
                if herdrPath != [id] { herdrPath = [id] }
                return
            }
            phoneSide = .biny
        }
        let target = overAgents ? [AgentRoute.home, id] : overList(id)
        if path != target { path = target }
    }
    /// The stack for a chat opened while the chat list is showing. On a
    /// phone whose home is Biny's conversation the list is a page over it:
    /// the chat goes over the list, so Back returns to Recents, Projects or
    /// GTD, not to home (Discord: deentu). Elsewhere the chat takes the stack.
    private func overList(_ id: String) -> [String] {
        personalHomeShown && !Self.folds && path.first == PersonalRoute.threads ? [PersonalRoute.threads, id] : [id]
    }
    /// The stack for a requested page that is already on it: up to and
    /// including that page, the pages under it kept. nil when it isn't open.
    static func stack(_ path: [String], landingOn id: String) -> [String]? {
        guard let i = path.firstIndex(of: id) else { return nil }
        return Array(path.prefix(through: i))
    }

    /// A shortcut (Siri, the Action Button) lands on its page, whatever
    /// was open, the way a tapped notification does. Voice and Send go to
    /// Biny's conversation, whose composer then listens or sends.
    private func openPendingIntent() {
        guard let p = app.pendingIntent else { return }
        app.pendingIntent = nil
        guard !p.expired else { return }
        showSettings = false
        switch p.action {
        case .newChat:
            if sidebarLike { phoneSide = .biny }
            path = [app.newDraftThread()]
            app.composerIntent = p
        case .personalChat, .voiceChat, .send:
            if sidebarLike { phoneSide = .biny }
            openPersonal()
            app.composerIntent = p
        case .agents:
            if sidebarLike {
                phoneSide = .herdr
                herdrPath = []
            } else {
                path = Self.agentsPath(path, overList: personalHomeShown)
            }
        }
    }

    /// A reply's compose link (ComposeLink): its chat opens over the page
    /// the link was tapped on, so Back returns there, with the words in its
    /// composer after any draft of its own (takeShare), to read and send.
    private func openComposeLink() {
        guard let c = app.composeLink else { return }
        app.composeLink = nil
        showSettings = false
        let here = chatOnScreen
        let id: String
        switch c.target {
        case .new: id = app.newDraftThread()
        case .thread(let t): id = t
        case .here: id = here ?? app.newDraftThread()
        }
        if !c.text.isEmpty {
            let words = ShareInbox.Payload(id: "compose-\(c.id.uuidString)", text: c.text, files: [], at: Date())
            app.shareDraft = ShareDraft(threadId: id, payload: words)
        }
        // The chat on screen takes the words where it is.
        if id == here { return }
        app.requestedPush = true
        app.requestedThreadId = id
    }

    /// The chat whose page is on top, Biny's conversation as home too.
    private var chatOnScreen: String? {
        if let last = path.last, app.openThreadModel(last) != nil { return last }
        let personal = PersonalThread.stored(for: app.pairing?.id)
        if path.isEmpty && personalHomeShown || path.last == PersonalRoute.home { return personal }
        return nil
    }

    /// A share picked for a chat: that chat opens, and its composer takes
    /// the text and files (ComposerView.takeShare).
    private func placeShare(_ p: ShareInbox.Payload, in id: String?) {
        Haptics.impact(.light)
        let target = id ?? app.newDraftThread()
        app.shareDraft = ShareDraft(threadId: target, payload: p)
        app.pendingShare = nil
        showSettings = false
        if id == nil {
            path = [target]
        } else {
            app.requestedThreadId = target
        }
    }

    private func openPersonal() {
        if personalHomeShown {
            if !path.isEmpty { path = [] }
        } else if path != [PersonalRoute.home] {
            path = [PersonalRoute.home]
        }
    }

    @AppStorage("threads.layout") private var layout: ThreadsLayout = .recents
    /// Each project's chat filters (ProjectChatFilter), per paired computer:
    /// workspace ids are each computer's own.
    @AppStorage(MacScope.active(ProjectChatFilter.key)) private var projectFiltersRaw = ""
    @AppStorage(ChatListSort.projectsKey) private var projectsSortRaw: String?
    @AppStorage(ChatListSort.gtdKey) private var gtdSortRaw: String?
    private var projectsSort: ChatListSort { ChatListSort.projects(raw: projectsSortRaw, mac: app.projectThreadSort) }
    /// The projects the Projects layout keeps to, comma-joined ids (the
    /// desktop sidebar's footer filter, Discord: EC); empty shows them all.
    @AppStorage(MacScope.active("threads.projectScope")) private var projectScopeRaw = ""
    private var projectScope: Set<String> { Set(projectScopeRaw.split(separator: ",").map(String.init)) }
    /// The Mac sidebar's workspace the Projects layout keeps to (its id,
    /// "" for all), per paired computer: the strip under the layout switch
    /// (Discord: EC, the desktop's workspaces were missing on the phone).
    @AppStorage(MacScope.active("threads.space")) private var spaceRaw = ""
    private var currentSpace: SidebarSpace? { spaceRaw.isEmpty ? nil : app.settings.spaces.first { $0.id == spaceRaw } }
    /// The projects the list keeps to: a picked workspace's that are still
    /// on this computer (none left keeps it to nothing, as the desktop
    /// does, rather than reading as All), else the projects menu's.
    private var listScope: Set<String> {
        guard let sp = currentSpace else { return projectScope }
        let known = Set(app.workspaces.map(\.id) + [ThreadGrouping.uncategorized])
        let ids = Set(sp.projects).intersection(known)
        return ids.isEmpty ? [Self.noProjects] : ids
    }
    private static let noProjects = "\u{0}none"
    /// Where Projects was scrolled to: its cards are a list of their own,
    /// built anew on each switch, and came back at the top (Discord: Been).
    @State private var projectsScroll = ListScrollMemory()
    /// The layout switch's width, for whether the projects menu fits in
    /// its Projects segment.
    @State private var layoutBarWidth: CGFloat = 0
    @State private var layoutBarHeight: CGFloat = 0
    @Namespace private var spaceMark
    /// The switch's own selection while its glass thumb is on the move.
    /// Swapping the list rebuilds it (plain to grouped and back), and the
    /// thumb's slide runs on the main thread: swapped at the tap, a long
    /// list froze the slide, and all that showed was the lens dropping
    /// into place at the far end (Discord: Been). The list follows once
    /// the thumb has landed.
    @State private var layoutPick: ThreadsLayout?
    @State private var layoutCommit: Task<Void, Never>?
    /// About the system thumb's slide and settle, measured on iOS 27.2.
    private static let layoutThumbTravel: Duration = .milliseconds(240)
    /// Collapsed project ids, kept per phone (it is a reading preference,
    /// not something to sync with the Mac's sidebar).
    /// Folded projects, per paired computer (MacScope): workspace ids are each computer's own.
    private let collapsedKey = MacScope.active("threads.collapsedProjects")
    @State private var collapsed: Set<String> = Set(UserDefaults.standard.stringArray(forKey: MacScope.active("threads.collapsedProjects")) ?? [])
    /// Groups showing every chat rather than the recent five ("Show all").
    /// Only for this look at the card: collapsing the project, or leaving
    /// the list, folds it back to the recent five.
    @State private var revealed: Set<String> = []
    /// Leads whose fold was flipped by hand this run; the rest follow the
    /// computer's ui.foldLeadThreads (Discord: jym).
    @State private var leadFlips: [String: Bool] = [:]
    @State private var revealCoveredAt: Date?
    /// Pull-to-refresh, by hand: the system control would sit above the
    /// title, but the list is what is reloading, so the spinner belongs at
    /// the top of the list, and only the list moves under the fixed
    /// chrome (title, search, layout switch). The first row reports where
    /// it sits against the bottom of that chrome; past the threshold the
    /// pull is armed, and letting go (the offset falling back) starts the
    /// refresh.
    @State private var listTop: CGFloat = 0
    @State private var pullArmed = false
    @State private var refreshing = false
    @State private var refreshRound = 0
    private let pullThreshold: CGFloat = 84
    /// How far past the list's top a pull shows a phone's search field:
    /// well short of a refresh, which a longer pull still starts.
    private static let searchRevealPull: CGFloat = 36
    /// The room a phone's search field takes over the list: the field and
    /// the gap under it.
    static let searchRoom: CGFloat = 42
    /// A phone's search field is over the list, and the list keeps room
    /// for it at its top.
    private var searchInList: Bool { sidebarLike && (searchShown || searching) }
    @FocusState private var phoneSearchFocused: Bool

    /// A phone's search field, over the list once pulled down to.
    private var phoneSearchField: some View {
        SidebarSearchField(query: $query, focused: $phoneSearchFocused, identifier: "threadsSearch") {
            query = ""
            phoneSearchFocused = false
            withAnimation(Motion.snappy) { searchShown = false }
        }
        .onChange(of: phoneSearchFocused) { _, focused in
            if !focused, query.isEmpty { withAnimation(Motion.snappy) { searchShown = false } }
        }
        .onChange(of: path.last) { _, _ in if phoneSearchFocused { phoneSearchFocused = false } }
    }
    private let refreshRoom: CGFloat = 36

    /// Tap: a new chat. Hold: a new chat in a project.
    private var composeMenu: some View {
        Menu {
            ForEach(projects) { ws in
                Button { newChat(in: ws.id) } label: { Label { Text(ws.displayName) } icon: { MenuGlyph.folder } }
            }
            Button { newChat(in: nil, noProject: true) } label: { Label("No project", systemImage: "tray") }
            Divider()
            Button { newLead() } label: {
                Label(String(localized: "lead.new", defaultValue: "New Lead"), systemImage: "point.3.connected.trianglepath.dotted")
            }
            .accessibilityIdentifier("threadsNewLead")
            Button { creatingProject = true } label: { Label("New Project…", systemImage: "folder.badge.plus") }
        } label: {
            Image(systemName: "square.and.pencil")
        } primaryAction: {
            newChat(in: nil)
        }
        .accessibilityIdentifier("threadsNewChat")
        .disabled(!app.status.isOnline)
    }

    /// The list over Biny's home on a phone draws its header as part of
    /// the page, its bar hidden like the home's. In the bar, iOS 26 moved
    /// the leading group (back, gear, the computer's name) in a layer of
    /// its own: on a swipe the rows went with the finger and the group
    /// followed half a beat behind (Discord: Been, "只有这组元素慢半拍").
    private var headerInPage: Bool { personalHomeShown && !split }

    /// Back, Settings and the computer's name; then the screen, herdr and
    /// (before iOS 26) the new-chat menu. The home's round glass buttons.
    private var listHeader: some View {
        HStack(spacing: 8) {
            headerButton("Back", symbol: "chevron.left") { if !path.isEmpty { path.removeLast() } }
            // The computer whose chats these are, by name; a tap switches
            // to another (Discord: Alex). Settings, the screen and herdr
            // went to the foot and to the switch under this.
            RouteTitleMenu(title: deviceTitle) {
                MacSwitcherItems { addingMac = true }
            }
            .padding(.leading, 4)
            Spacer(minLength: 8)
            // Settings, the layout and a new chat, as herdr's tab has its
            // More and New Tab: the foot is the tab bar's.
            PageHeaderGroup {
                settingsButton.pageHeaderGlyph()
                layoutMenu.pageHeaderGlyph()
                composeMenu.pageHeaderGlyph()
            }
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 2)
        .padding(.bottom, 8)
    }

    private var settingsButton: some View {
        Button {
            Haptics.selection()
            showSettings = true
        } label: {
            Label { Text("Settings") } icon: { Image(systemName: "gearshape").desktopUpdateDot() }
        }
        .accessibilityIdentifier("threadsSettings")
    }

    /// Recents, Projects or GTD, the order of the two that sort, and which
    /// projects show. A filled folder says some projects are left out.
    private var layoutMenu: some View {
        let scoping = layout == .projects && projects.count > 1 && !app.threads.isEmpty
        return Menu {
            Picker("Layout", selection: layoutSelection) {
                ForEach(ThreadsLayout.allCases, id: \.self) { l in
                    Label(l.label, systemImage: l.symbol).tag(l)
                }
            }
            if layout != .recents {
                Divider()
                ChatSortPicker(layout: layout)
                if scoping {
                    // Not in a submenu: that closes at every tick, and
                    // several are ticked in one go (Discord: jym).
                    Divider()
                    projectScopeItems
                }
            }
        } label: {
            // Both glyphs stay in it: with one swapped for the other the bar
            // makes its button anew, and that closes the menu at the first
            // tick. Not a Label: the bar takes one image out of it and the
            // folder never fills.
            let filtered = scoping && !projectScope.isEmpty
            ZStack {
                Image(systemName: layout.symbol).opacity(filtered ? 0 : 1)
                Image(systemName: "folder.fill").opacity(filtered ? 1 : 0)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("Layout"))
        }
        .accessibilityValue(layout.label)
        .accessibilityIdentifier("threadsLayoutMenu")
    }

    private func headerButton(_ label: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        headerButton(label, action: action) { Image(systemName: symbol) }
    }

    private func headerButton<Glyph: View>(_ label: LocalizedStringKey, action: @escaping () -> Void, @ViewBuilder glyph: () -> Glyph) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            glyph()
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.Personal.ink)
                .frame(width: 44, height: 44)
                .personalGlass(Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
    }

    /// The system's search field along the bottom, with the new-chat
    /// button beside it, as Mail does (a phone's list only).
    private var bottomBar: Bool {
        if #available(iOS 26.0, *) { return !usesSplit }
        return false
    }

    /// A phone's list is laid out as the desktop's sidebar (Discord: Alex,
    /// SideSwitch.swift): the computer's name on top and the side switch
    /// under it, Settings and the layout at the foot on the left, the new
    /// chat on the right, and the search field only once pulled down to.
    private var sidebarLike: Bool { !usesSplit }

    /// The computer whose chats these are.
    private var deviceTitle: String { app.switcherTitle ?? app.pairing?.title ?? "Biny" }

    /// Goes to a side: on a phone, its tab (SideTabs); on a Duo, an iPad,
    /// the agents' list in the list's place, or the chats back.
    private func pickSide(_ side: SidebarSide) {
        switch side {
        case .screen:
            openTabDesktop()
        case .herdr:
            if sidebarLike {
                phoneSide = .herdr
                return
            }
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) { path = Self.agentsPath(path, overList: personalHomeShown) }
        case .biny:
            if herdrOnly { return }
            if sidebarLike {
                phoneSide = .biny
                return
            }
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) {
                if path.last == AgentRoute.home, path.count >= 2, path[path.count - 2] == PersonalRoute.threads {
                    path.removeLast()
                } else {
                    path = personalHomeShown ? [PersonalRoute.threads] : []
                }
            }
        }
    }

    /// The tab bar's Remote Desktop: the computer, over whichever tab.
    private func openTabDesktop() {
        guard app.status.isOnline, app.hasScreen() else { return }
        Haptics.selection()
        tabDesktop = ScreenLiveModel(app: app)
    }

    /// Projects a new chat can be started in: root, durable workspaces.
    private var projects: [Workspace] {
        ThreadGrouping.ordered(app.projectWorkspaces, order: app.projectOrder, id: \.id, name: \.displayName)
    }

    private var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    private var filtered: [ChatThread] {
        let q = query.trimmingCharacters(in: .whitespaces)
        // Beside the list the personal conversation has its own row on top.
        let personal = personalEntryShown ? PersonalThread.stored(for: app.pairing?.id) : nil
        let all = personal.map { id in app.threads.filter { $0.id != id } } ?? app.threads
        let later = later
        // A chat put off is under Later, but a search still finds it.
        let unseen = app.unseenReplies
        // So is a chat under New Replies, until it's read or runs again; but
        // only in Recents. Grouped by project or GTD, a chat leaving its
        // group while a reply waited read as the chat lost, and coming back
        // once read as a glitch (Discord: Been): there it stays in its
        // group too, and New Replies is a way to it.
        let keepsReplies = layout != .recents
        // An archived chat is off Chats and Projects, as on the desktop: GTD
        // lists it under Archived, the Archived row at the foot opens the
        // rest, and a search still finds it (Discord: Shrimp).
        let keepsArchived = layout == .gtd
        let needsIds = keepsReplies ? Set<String>() : Set(needsYou.map(\.id))
        // Rooms and bots' 1:1 chats are in the cards on top (Discord: yetone,
        // "为什么有两个 all").
        let inCards = q.isEmpty && botsListed ? BotsSidebar.cardThreadIds(bots: app.bots.bots, rooms: app.bots.rooms) : []
        let base = all.filter { t in
            !removed.contains(t.id) && !inCards.contains(t.id) && (!q.isEmpty || (later[t.id] == nil && (keepsReplies || ((unseen[t.id] == nil || app.shouldSuppressLeadChildUnread(t) || app.isThreadWorking(t)) && !needsIds.contains(t.id)))
                && (keepsArchived || !t.isArchived)))
        }
        // `sessionsEntry`), unless the reader kept one; a search finds them.
        guard !q.isEmpty else { return base.filter { !Self.tucked($0, favorited: app.isFavorited($0)) } }
        return base.filter { t in
            t.displayTitle.localizedCaseInsensitiveContains(q)
                || (app.workspace(for: t)?.displayName.localizedCaseInsensitiveContains(q) ?? false)
        }
    }

    /// What `rows` lays out, worked out over every chat.
    struct ListSections {
        var shown: [ChatThread] = []
        var needs: [ChatThread] = []
        var replies: [ChatThread] = []
        var scope: Set<String> = []
        var grouped: [ThreadGrouping.Group] = []
        var gtd: [ThreadGrouping.GTDSection] = []
        var pinned: [ChatThread] = []
        /// Each project card's chats, nested (no filter on it).
        var nestedGroups: [String: [ThreadGrouping.NestedThread]] = [:]
        /// Recents' chats, nested.
        var nestedShown: [ThreadGrouping.NestedThread] = []
        var backgroundCount = 0
        var archivedCount = 0
        /// The Later section's chats, soonest first.
        var laterShown: [ChatThread] = []
    }

    /// The view's own state `ListSections` reads; the model's is tracked.
    struct ListKey: Equatable {
        var query: String
        var removed: Set<String>
        var later: [String: Date]
        var layout: ThreadsLayout
        var personalEntryShown: Bool
        var personalId: String?
        var projectScopeRaw: String
        var spaceRaw: String
        var projectsSortRaw: String?
        var gtdSortRaw: String?
    }

    private var listSections: ListSections {
        let key = ListKey(query: query, removed: removed, later: later, layout: layout,
                          personalEntryShown: personalEntryShown,
                          personalId: personalEntryShown ? PersonalThread.stored(for: app.pairing?.id) : nil,
                          projectScopeRaw: projectScopeRaw, spaceRaw: spaceRaw,
                          projectsSortRaw: projectsSortRaw, gtdSortRaw: gtdSortRaw)
        return listMemo(key) { workOutSections() }
    }

    private func workOutSections() -> ListSections {
        var s = ListSections()
        let later = later
        if !later.isEmpty {
            s.laterShown = app.threads.filter { later[$0.id] != nil && !removed.contains($0.id) }.sorted { later[$0.id]! < later[$1.id]! }
        }
        s.shown = filtered
        s.needs = needsYou
        s.replies = newReplies
        s.scope = searching ? [] : listScope
        if layout == .projects {
            let scope = s.scope
            s.grouped = ThreadGrouping.groups(threads: s.shown, workspaces: app.workspaces, order: app.projectOrder, threadOrder: app.settings.projectThreadOrder, threadSort: app.projectThreadSort, sort: projectsSort, isFavorited: app.isFavorited)
                .filter { scope.isEmpty || scope.contains($0.id) }
            s.pinned = pinned
            if s.grouped.contains(where: \.isProject) || !scope.isEmpty {
                for g in s.grouped { s.nestedGroups[g.id] = ThreadGrouping.nested(g.threads) }
            } else {
                s.nestedShown = ThreadGrouping.nested(s.shown)
            }
        } else if layout == .gtd {
            s.gtd = ThreadGrouping.gtdSections(threads: s.shown, labels: app.threadLabels, sort: ChatListSort.gtd(raw: gtdSortRaw), isFavorited: app.isFavorited, activeLeadIds: app.activeLeadIds, subagentWorkingIds: app.subagentWorkingIds)
        } else {
            s.nestedShown = ThreadGrouping.nested(s.shown)
        }
        s.backgroundCount = searching ? 0 : backgroundSessions.count
        s.archivedCount = archivedCount
        return s
    }

    /// Whether a Lead's chats are folded under it in the list.
    private func leadFolded(_ id: String) -> Bool { leadFlips[id] ?? app.foldLeadThreads }

    /// `items` with each folded Lead's chats left out; a search lists every
    /// match, with no fold to flip.
    private func foldLeads(_ items: [ThreadGrouping.NestedThread]) -> [ThreadGrouping.NestedThread] {
        if searching { return items.map { var n = $0; n.kids = 0; return n } }
        return ThreadGrouping.foldLeads(items, isFolded: leadFolded, openId: path.first)
    }

    fileprivate static func kidsById(_ items: [ThreadGrouping.NestedThread]) -> [String: Int] {
        var out: [String: Int] = [:]
        for n in items where n.kids > 0 { out[n.thread.id] = n.kids }
        return out
    }

    /// Off the main list: a background run nobody favorited or pinned.
    fileprivate static func tucked(_ t: ChatThread, favorited: Bool) -> Bool {
        t.isBackgroundRun && !favorited && t.sidebarPinSlot == nil
    }

    /// What the Archived row counts: off the list outside GTD.
    private var archivedCount: Int {
        layout == .gtd ? 0 : app.threads.lazy.filter(\.isArchived).count
    }

    /// What the "Background sessions" row opens.
    private var backgroundSessions: [ChatThread] {
        app.threads.filter { Self.tucked($0, favorited: app.isFavorited($0)) }
    }

    private func isFolded(_ g: ThreadGrouping.Group) -> Bool { collapsed.contains(g.id) && !searching }

    private var groups: [ThreadGrouping.Group] { ThreadGrouping.groups(threads: filtered, workspaces: app.workspaces, order: app.projectOrder, threadOrder: app.settings.projectThreadOrder, threadSort: app.projectThreadSort, sort: projectsSort, isFavorited: app.isFavorited) }
    private var pinned: [ChatThread] { searching ? [] : ThreadGrouping.pinned(app.threads) }
    /// With no projects at all, section headers would only add noise.
    /// Decided from every chat, not the search results: a search that
    /// narrowed to none would switch the list's style, and the new list
    /// rebuilt the search field under the typing, which dropped the
    /// keyboard and a pinyin composition with it (Discord: deentu).
    private var showsGroups: Bool {
        if layout == .gtd { return true }
        guard layout == .projects else { return false }
        let known = Set(app.workspaces.map(\.id))
        return app.threads.contains { $0.workspaceId.map(known.contains) ?? false }
    }

    private func setCollapsed(_ id: String, _ on: Bool) {
        Haptics.selection()
        withAnimation(Motion.snappy) {
            if on { collapsed.insert(id) } else { collapsed.remove(id) }
            // Reopened, the card starts again from the recent five.
            if on { revealed.remove(id) }
        }
        UserDefaults.standard.set(Array(collapsed).sorted(), forKey: collapsedKey)
    }

    private func setAllCollapsed(_ ids: [String], _ on: Bool) {
        Haptics.selection()
        withAnimation(Motion.snappy) {
            if on { collapsed.formUnion(ids); revealed.subtract(ids) } else { collapsed.subtract(ids) }
        }
        UserDefaults.standard.set(Array(collapsed).sorted(), forKey: collapsedKey)
    }

    /// `noProject`: start it in the "No project" group. A plain nil lets
    /// the Mac file it under its default project, if one is set.
    private func newChat(in workspaceId: String?, noProject: Bool = false) {
        // Open the page now; the server row is created behind it so a
        // slow relay never holds the tap.
        Haptics.impact(.light)
        // Whatever was open beside the list on an iPad gives way; on a
        // phone the list only shows with nothing open.
        path = overList(app.newDraftThread(workspaceId: workspaceId, noProject: noProject))
    }

    /// A new lead: a chat in Lead mode, which splits the goal it is given
    /// into threads. Lead mode goes on as its row is made.
    private func newLead() {
        Haptics.impact(.light)
        let id = app.newDraftThread()
        app.openThreadModel(id)?.startsLead = true
        path = overList(id)
    }

    /// A new chat in a group's card: its project, or no project at all.
    private func newChat(in g: ThreadGrouping.Group) {
        if g.isProject { newChat(in: g.id) } else { newChat(in: nil, noProject: true) }
    }

    /// The list went off screen (a chat pushed over it on a phone, the
    /// agents list in its place): back within a minute the cards stay as
    /// they were; later, every card folds back to the recent five.
    private func forgetRevealed() {
        if revealCoveredAt == nil { revealCoveredAt = Date() }
    }

    private func listUncovered() {
        if !ThreadGrouping.keepsRevealed(coveredAt: revealCoveredAt), !revealed.isEmpty { revealed = [] }
        revealCoveredAt = nil
    }

    private func toggleRevealed(_ id: String) {
        Haptics.selection()
        withAnimation(Motion.snappy) {
            if revealed.contains(id) { revealed.remove(id) } else { revealed.insert(id) }
        }
    }

    private func pulled(to y: CGFloat) {
        guard listTop > 0 else { return }
        // From where the rows rest: under the band, or under the search
        // field over the list's top.
        let d = y - listTop - (searchInList ? Self.searchRoom : 0)
        // A phone's search field: pulled down to past the list's top it
        // shows; scrolled away from unused, it goes again (Discord: Alex),
        // up with the rows, as a system search bar goes (BandCollapse).
        // It was in the band and went with an animation: the band's foot
        // slid up under a held finger and every row lurched ahead of it
        // (X: @Alex540545947, "向上滑动搜索框会消失卡顿").
        if sidebarLike {
            if !searchShown, d > Self.searchRevealPull, searchCollapse.pulledByFinger {
                Haptics.selection()
                searchCollapse.reset()
                searchCollapse.makeRoom(true)
                withAnimation(Motion.snappy) { searchShown = true }
                return
            }
            if searchShown, !phoneSearchFocused, query.isEmpty {
                if searchCollapse.follow(d) {
                    // All the way under the band: it goes, and the list's
                    // room for it with it, the rows staying where they are.
                    searchCollapse.makeRoom(false)
                    withoutAnimation {
                        searchShown = false
                        searchCollapse.reset()
                    }
                }
            } else {
                searchCollapse.reset()
            }
        }
        guard !refreshing else { return }
        if !pullArmed, d > pullThreshold {
            pullArmed = true
            Haptics.impact(.light)
        } else if pullArmed, d < pullThreshold - 24 {
            pullArmed = false
            startRefresh()
        }
    }

    /// The band's fill, and the search field's behind it.
    private var bandFill: Color {
        split ? .clear : personalHomeShown ? Theme.Personal.page : Theme.Surface.background
    }

    private func withoutAnimation(_ change: () -> Void) {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t, change)
    }

    private func startRefresh() {
        refreshRound += 1
        let round = refreshRound
        withAnimation(Motion.snappy) { refreshing = true }
        Task {
            let started = Date()
            await app.refreshThreads()
            // Long enough to read as "it refreshed", even on a fast relay.
            let remaining = 0.7 - Date().timeIntervalSince(started)
            if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
            endRefresh(round)
        }
        // A fetch stuck on a stalled link must not leave the spinner up:
        // the list still updates when the fetch lands.
        Task {
            try? await Task.sleep(for: .seconds(15))
            endRefresh(round)
        }
    }

    private func endRefresh(_ round: Int) {
        guard round == refreshRound, refreshing else { return }
        withAnimation(Motion.snappy) { refreshing = false }
    }

    /// Two columns: a regular-width window (an iPad, an open iPhone Duo),
    /// the list beside the open page.
    private var split: Bool { sizeClass == .regular }
    /// An iPhone Duo: its home is UIKit's own fold-aware containers
    /// (DuoHome), whatever it is held as.
    private static var folds: Bool { OrientationLock.isDuo }
    /// The list picks rows by their tags, the page shown beside it or
    /// pushed over it by the container.
    private var usesSplit: Bool { split || Self.folds }
    @State private var duo = DuoState()
    /// The window's width, for the list column: an open iPhone Duo held
    /// upright is regular width at under 700 points, where a full-width
    /// list would leave the page half the screen.
    @State private var width: CGFloat = 1024
    /// A sidebar with no room for all five buttons (an open iPhone Duo's,
    /// an iPad mini's): past that the bar folds
    /// them all, the Agents button with them, into one "…" menu. Read off
    /// the column as laid out: the split view can set it narrower than
    /// asked (an open Duo held sideways got 260 for 340). Kept as the
    /// side of 330 it is on, not the width: a width here changed on every
    /// frame of a resize and rebuilt the whole page each time.
    private var narrowBar: Bool { split && (shownListNarrow ?? (listWidth < 330)) }
    @State private var shownListNarrow: Bool?
    private var defaultListWidth: CGFloat { width < 820 ? max(260, (width * 0.4).rounded(.down)) : 340 }
    /// As wide as the list may be dragged: 40% of the window. Give the
    /// page less than the other 60% and the split view stops setting it
    /// beside the list, lays it full-window beneath the list instead, and
    /// doesn't come back when the list narrows again.
    private var maxListWidth: CGFloat { max(260, min(520, (width * 0.4).rounded(.down))) }
    /// The width the reader dragged the list to (0: never dragged), kept
    /// across launches; and, before iPadOS 26, the width while a drag is
    /// under way (from 26 on the drag goes to the split view directly).
    @AppStorage("threadListWidth") private var draggedListWidth: Double = 0
    @State private var dragListWidth: CGFloat?
    /// The split view under the list, given its width by hand (see
    /// SplitColumnWidth).
    @State private var listColumn = SplitColumnWidth()
    private var listWidth: CGFloat {
        let chosen: CGFloat = dragListWidth ?? (draggedListWidth > 0 ? CGFloat(draggedListWidth) : defaultListWidth)
        return min(max(chosen, 260), maxListWidth)
    }
    /// Whether the list is showing. Held here: left to itself, the split
    /// view hid the sidebar on every pick and then slid it straight back.
    @State private var columns: NavigationSplitViewVisibility = .all

    /// The list's highlighted row on an iPad: the page beside it. Picking
    /// a row opens that page alone, like the phone's list does.
    private var selection: Binding<String?> {
        Binding(get: { path.first }, set: { id in
            // On a Duo the list lets go of its row as it moves between
            // containers (folding, unfolding): that is not closing the page.
            if Self.folds, id == nil { return }
            steady { path = id.map { [$0] } ?? [] }
        })
    }

    /// The split view's visibility as shown or hidden only. On a pick the
    /// system writes `.doubleColumn` over `.all`, which mean the same with
    /// two columns, and iPadOS 27 animates that change as the sidebar
    /// shrinking and growing back. Only a real show or hide gets through.
    private var columnsShown: Binding<NavigationSplitViewVisibility> {
        Binding(get: { columns }, set: { v in
            let shown = v != .detailOnly
            if shown != (columns != .detailOnly) { columns = shown ? .all : .detailOnly }
        })
    }

    /// Swaps the page beside the list in place, the way Mail does: no
    /// animation for the columns to pick up and play out.
    private func steady(_ change: () -> Void) {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t, change)
    }

    /// The pages stacked over the first one in the detail column.
    private var detailPath: Binding<[String]> {
        Binding(get: { Array(path.dropFirst()) }, set: { path = Array(path.prefix(1)) + $0 })
    }

    @ViewBuilder
    private func page(_ id: String) -> some View {
        if id == PersonalRoute.threads {
            // A slide, not a zoom out of the search button: the zoom's
            // swipe-down dismiss starts on a scroll at the list's edge, and
            // when it is cancelled the home page's hidden bar sticks, so the
            // list is left with no title and no back button (Discord: deentu).
            // In from the left, where the button is (LeadingPush).
            threadList
        } else if id == PersonalRoute.home {
            // On a phone's stack (home set to the list, and a shortcut
            // opened Biny's conversation) the page has no bar to go back
            // with: its search circle leads to the list.
            let stacked = !usesSplit
            PersonalHomeView(onSearch: stacked ? { path = [] } : nil, onMemory: { path.append(PersonalRoute.memory) },
                             columnButton: stacked ? nil : personalColumnButton)
        } else if id == PersonalRoute.memory {
            MemoryView()
        } else if id == PersonalRoute.sessions {
            BackgroundSessionsView()
        } else if id == PersonalRoute.trash {
            RecentlyDeletedView()
        } else if id == PersonalRoute.archived {
            ArchivedThreadsView()
        } else if AgentRoute.isAgentPage(id) {
            // herdr's pages draw their headers too: pushed over the list's,
            // a bar of their own came in apart from the page.
            AgentRoute.page(for: id)
                .environment(\.agentsListCovered, path.last != id)
                .environment(\.chatHeaderInPage, headerInPage)
                .environment(\.sidebarSidePick, sidebarLike && id == AgentRoute.home ? { pickSide($0) } : nil)
                .environment(\.sidebarSettings, sidebarLike ? SidebarAction { showSettings = true } : nil)
                .environment(\.sidebarAddMac, sidebarLike ? SidebarAction { addingMac = true } : nil)
        } else {
            ThreadPage(model: app.threadModel(for: id))
                .environment(\.chatHeaderInPage, headerInPage)
        }
    }

    /// On an iPad the agents take the list's place: herdr's spaces and
    /// tabs beside the agent that's open, `[home, page, …]` in `path`.
    private var inAgents: Bool { path.first == AgentRoute.home }

    /// The stack the herdr button opens. On a phone whose home is Biny's
    /// conversation the chat list is a page over it: herdr goes over the
    /// list, so Back returns there, not to home (Discord: tangcuyu).
    /// Elsewhere the list is the root and herdr takes the stack.
    static func agentsPath(_ path: [String], overList: Bool) -> [String] {
        overList && path.first == PersonalRoute.threads ? [PersonalRoute.threads, AgentRoute.home] : [AgentRoute.home]
    }

    /// A row tapped in the agents list opens its page beside it, alone.
    private var agentsListPath: Binding<[String]> {
        Binding(get: { [] }, set: { ids in if let id = ids.last { path = [AgentRoute.home, id] } })
    }

    private var agentSelection: Binding<String?> {
        Binding(get: { path.count > 1 ? path[1] : nil }, set: { id in if Self.folds, id == nil { return }; steady { path = [AgentRoute.home] + (id.map { [$0] } ?? []) } })
    }

    private var agentsDetailPath: Binding<[String]> {
        Binding(get: { Array(path.dropFirst(2)) }, set: { path = Array(path.prefix(2)) + $0 })
    }

    var body: some View {
        let _ = BodyStats.threadsPage &+= 1
        Group {
            if Self.folds {
                // The tabs down the outer display's rail; opened out, the
                // list's own Agents and Chats buttons, as an iPad's. The
                // home is built in the tab on show only: one DuoHome, its
                // side read off `path`.
                // One DuoHome, under the side picked; the other tab holds an
                // empty stack (an empty page would drop its tab).
                SideTabs(side: duoSide, biny: !herdrOnly || !duoHerdrTab, herdr: herdrShown, desktop: app.hasScreen(), screen: openTabDesktop) {
                    ZStack { if !duoHerdrTab { duoHome } }
                } herdrPage: {
                    ZStack { if duoHerdrTab { duoHome } }
                }
                .computerCover(item: $tabDesktop) { desktop in
                    ComputerSheet(live: desktop) { tabDesktop = nil }
                }
            } else if split {
                NavigationSplitView(columnVisibility: columnsShown) {
                    Group {
                        if inAgents { agentsList } else { threadList }
                    }
                    .overlay(alignment: .trailing) {
                        // The system's divider doesn't drag by touch: this does.
                        ColumnResizeHandle(width: listWidth, range: 260...maxListWidth) { w in
                            // Under the finger, every frame: straight onto
                            // the split view, not through this view's state.
                            // A state change here rebuilt the whole page
                            // (the list, and the chat beside it laid out
                            // again) per touch, and with herdr's list the
                            // edge moved a few times a second.
                            if #available(iOS 26, *) {
                                if !listColumn.live {
                                    listColumn.live = true
                                    listColumn.hold.inset = listColumn.hold.leading
                                }
                                listColumn.apply(w / max(width, 1))
                            } else {
                                dragListWidth = w
                            }
                        } commit: { w in
                            if listColumn.live {
                                listColumn.live = false
                                listColumn.hold.inset = nil
                                shownListNarrow = w < 330
                            }
                            if w == 0 { listColumn.animateNext = true }
                            draggedListWidth = w
                            dragListWidth = nil
                        }
                    }
                    .background { SplitViewFinder(column: listColumn) }
                    .navigationSplitViewColumnWidth(listWidth)
                    .onChange(of: listWidth / max(width, 1), initial: true) { _, f in listColumn.apply(f) }
                    .onGeometryChange(for: Bool.self) { $0.size.width < 330 } action: { narrow in
                        // Folding the bar rebuilds the page: not under a
                        // moving finger, where it held the edge still for
                        // a beat. It folds when the finger lifts.
                        if !listColumn.live { shownListNarrow = narrow }
                    }
                } detail: {
                    HeldDetail(hold: listColumn.hold) { detailColumn }
                }
                // The list stays beside the page, in portrait too, instead
                // of a panel over it.
                .navigationSplitViewStyle(.balanced)
            } else {
                // A phone: Biny's stack and herdr's, each its own tab. The
                // bar shows over the lists only: Biny's conversation and
                // every page pushed over a list have their own foot.
                let foot = path == (personalHomeShown ? [PersonalRoute.threads] : []) && (herdrShown || app.hasScreen())
                PhoneSideTabs(nav: phoneTabs, biny: !herdrOnly, herdr: herdrShown, herdrUnknown: shownLive == nil, desktop: app.hasScreen(), screen: openTabDesktop) {
                    NavigationStack(path: $path) {
                        rootPage
                            .navigationDestination(for: String.self) { id in page(id) }
                            // The chat list over her conversation comes in from
                            // the left, where its button is (Discord: 顺子).
                            .background(LeadingPush(firstIsLeading: { [personalHomeShown, path = $path] in
                                personalHomeShown && path.wrappedValue.first == PersonalRoute.threads
                            }).frame(width: 0, height: 0))
                    }
                    // The tabs only over the list: her conversation and an
                    // open chat have their composer at the foot. Set on the
                    // stack, as a root page's own setting doesn't take. No
                    // bar for Biny alone: a server with no herdr either.
                    .toolbar(foot ? .visible : .hidden, for: .tabBar)
                    .onChange(of: foot, initial: true) { [phoneTabs] _, now in
                        if phoneTabs.binyFoot != now { phoneTabs.binyFoot = now }
                    }
                } herdrPage: {
                    herdrStack
                }
                .computerCover(item: $tabDesktop) { desktop in
                    ComputerSheet(live: desktop) { tabDesktop = nil }
                }
            }
        }
        .tint(Theme.accent)
        .overlay { paletteLayer }
        .onChange(of: app.keyRequest) { _, r in if let r { keyCommand(r.command) } }
        #if DEBUG
        .onChange(of: app.devSideRequest) { _, s in
            guard let s else { return }
            app.devSideRequest = nil
            pickSide(s)
        }
        .onAppear { app.devPhoneTabs = phoneTabs }
        #endif
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        // A notification or a menu opens its page while the list is showing.
        // On a Duo the list can be off screen (an opened-out Duo held
        // upright hides it), and its own watch for these isn't running.
        .onChange(of: app.requestedThreadId) { _, _ in if (usesSplit && inAgents) || Self.folds || sidebarLike { openRequestedThread() } }
        // A shortcut's page; on a cold launch the intent ran before this.
        .task { openPendingIntent() }
        .onChange(of: app.pendingIntent) { _, _ in openPendingIntent() }
        .onChange(of: app.composeLink) { _, _ in openComposeLink() }
        // On a phone set to herdr only Biny's side, which watches for these
        // too, isn't there: its agents' notifications opened herdr's list and
        // no further (PM-423).
        .task { if Self.folds || sidebarLike { openRequestedThread() } }
        // Set to open on herdr, a cold launch goes straight to the agent
        // that was open last, over herdr's list (back leads there); set to
        // Chats, on the chat list over Biny's conversation.
        .task {
            guard !Self.launched else { return }
            Self.launched = true
            // Safe mode restores nothing: the page open last may be what
            // kept the app from opening.
            // herdr is no launch page while the phone uses Biny only.
            let page: LaunchPage = shown == .biny && launchPage == .herdr ? .home : launchPage
            guard !LaunchGuard.shared.safeMode, page != .home, app.requestedThreadId == nil, app.pendingIntent == nil, app.composerIntent == nil, path.isEmpty else { return }
            if page == .chats {
                if personalHomeShown { path = [PersonalRoute.threads] }
                return
            }
            if sidebarLike {
                phoneSide = .herdr
                if personalHomeShown { path = [PersonalRoute.threads] }
                herdrPath = lastAgentPage.isEmpty ? [] : [lastAgentPage]
            } else {
                path = [AgentRoute.home] + (lastAgentPage.isEmpty ? [] : [lastAgentPage])
            }
        }
        // Use herdr only, set on the computer (or once its settings arrive):
        // herdr's list is home; Biny's conversation and list are not shown.
        // Biny only: back to her side. Only once the computer has said so:
        // an agent's page asked for at launch (its notification) waits for
        // the answer on herdr's side (PM-423).
        .task(id: [shown, shownLive]) {
            if shownLive == .biny, sidebarLike, phoneSide == .herdr { phoneSide = .biny }
            guard herdrOnly else { return }
            if sidebarLike {
                phoneSide = .herdr
            } else if path.isEmpty {
                path = [AgentRoute.home]
            }
        }
        // Another computer picked while the chat list was open: its list,
        // not its home (this view is new for each computer).
        .task {
            if app.landOnChatList {
                app.landOnChatList = false
                if personalHomeShown, path.isEmpty { path = [PersonalRoute.threads] }
            }
            app.chatListOpen = path.first == PersonalRoute.threads
        }
        .onChange(of: shownLive, initial: true) { _, now in
            if let now, now != shownKept { shownKept = now }
        }
        .onChange(of: path) { _, now in
            app.chatListOpen = now.first == PersonalRoute.threads
            // Written only when it changes: each write tells every
            // @AppStorage in the app, and herdr's list (with a dozen of them)
            // was built again on every switch (PM-376).
            var page: String?
            if let home = now.firstIndex(of: AgentRoute.home) {
                page = now[home...].last { $0.hasPrefix(AgentRoute.panePrefix) || $0.hasPrefix(AgentRoute.tabPrefix) } ?? ""
            }
            if let page, page != lastAgentPage { lastAgentPage = page }
        }
        #if DEBUG && targetEnvironment(simulator)
        // BINY_DEV_AGENTS: start on the herdr list (screenshot runs), or on
        // a pane over it when set to its `herdr:<pane>` id.
        .task {
            guard let v = ProcessInfo.processInfo.environment["BINY_DEV_AGENTS"] else { return }
            if sidebarLike {
                phoneSide = .herdr
                herdrPath = v.hasPrefix(AgentRoute.panePrefix) ? [v] : []
                return
            }
            path = [AgentRoute.home] + (v.hasPrefix(AgentRoute.panePrefix) ? [v] : [])
        }
        #endif
    }

    /// Home is the personal conversation (search opens the chat list); off,
    /// the list is home, as before. A phone's stack only: an iPad or a Duo
    /// keeps the list beside the page.
    @AppStorage("home.personal") private var personalHome = true
    @Namespace private var searchZoom
    @AppStorage(LaunchPage.key) private var launchPage: LaunchPage = .home
    /// The herdr pane or tab open last, for a launch that opens on herdr.
    /// Per paired computer: herdr's pane and tab ids are each computer's own.
    @AppStorage(MacScope.active("launch.lastAgentPage")) private var lastAgentPage = ""
    /// The launch page is opened once a run, not each time the list returns.
    private static var launched = false
    /// Safe mode (see LaunchGuard) opens on the list: Biny's conversation
    /// is the heaviest first page, and the one that hung iOS 27.0 at launch.
    private var personalHomeShown: Bool { personalHome && !usesSplit && !LaunchGuard.shared.safeMode && !herdrOnly }
    /// herdr is set up on the computer and not turned off in its Use setting.
    private var herdrShown: Bool { shown != .biny }
    /// The computer is set to Use herdr only (desktop hds_off.go; Discord:
    /// royce): the phone opens on herdr and has no Biny side. Only while
    /// herdr is there to show, so the app never opens on nothing.
    private var herdrOnly: Bool { shown == .herdr }
    @AppStorage(PhoneUse.key) private var phoneUse: PhoneUse = .computer
    /// Biny, herdr or both, as last seen on this computer until this
    /// launch's settings and herdr's answer are in: the app opens on the
    /// page it will stay on, not Biny's with every tab and then a jump
    /// (Discord: royce). Never seen: Biny's, as before herdr answers.
    private var shown: PhoneUse { shownLive ?? shownKept ?? .biny }
    private var shownLive: PhoneUse? {
        if phoneUse == .computer, !app.settingsKnown { return nil }
        return phoneUse.shown(app.settings, herdrAvailable: app.agents?.available)
    }
    @AppStorage(MacScope.active(PhoneUse.shownKey)) private var shownKept: PhoneUse?
    /// `shownKept`, read before the first frame for the side it opens on.
    private static var keptShown: PhoneUse? {
        if UserDefaults.standard.string(forKey: PhoneUse.key) == PhoneUse.biny.rawValue { return .biny }
        return UserDefaults.standard.string(forKey: MacScope.active(PhoneUse.shownKey)).flatMap(PhoneUse.init(rawValue:))
    }
    /// Two columns (an iPad, a Duo): the list stays home and the personal
    /// conversation is its first row, so it is never out of reach.
    private var personalEntryShown: Bool { personalHome && usesSplit }

    /// A Duo's home, in whichever tab is on show.
    private var duoHome: some View {
        DuoHome(list: duoList, detail: detailColumn,
                open: inAgents ? path.count > 1 : !path.isEmpty,
                deep: path.count > (inAgents ? 2 : 1),
                onPop: closePage, onState: { duo = $0 })
            .ignoresSafeArea()
            // The tab bar's own showing is DuoHomeController's: SwiftUI's
            // `.toolbar(_, for: .tabBar)` here never reached it (the bar
            // stayed up over an opened-out Duo's page).
    }

    /// A Duo's tab: the side its list column shows.
    private var duoSide: Binding<SidebarSide> {
        Binding(get: { duoHerdrTab ? .herdr : .biny }, set: { side in
            switch side {
            case .herdr: if !inAgents { path = [AgentRoute.home] }
            case .biny: if inAgents, !herdrOnly { path = [] }
            case .screen: openTabDesktop()
            }
        })
    }

    /// The tab bar on a Duo's rail: held shut, and opened out on its side
    /// (the rail down the right edge). It is the way between the sides
    /// there, and the bars leave their herdr, Chats and Control Computer
    /// buttons out, which said each thing twice beside it (photo,
    /// 2026-12-23 03:32). Opened out upright the system lays it across the
    /// bottom, over the page's composer, so there it is hidden
    /// (DuoHomeController) and those buttons are back.
    private var duoTabs: Bool { Self.folds && duo.layout != .tall }
    /// The herdr tab holds the Duo's home. Without the tabs (opened out
    /// upright) one home stays in the Biny tab and its list slides between
    /// the sides (DuoSidePager): moved to the herdr tab, a fresh split came
    /// up with its overlaid list put away, so the list's herdr button left
    /// the list it was tapped in for an empty page.
    private var duoHerdrTab: Bool { inAgents && duoTabs }

    /// A phone's herdr tab: herdr's list, laid out as the chats' (the
    /// computer's name on top), with its pages pushed over it.
    private var herdrStack: some View {
        PhoneHerdrStack(nav: phoneTabs, headerInPage: headerInPage, lastPageKey: MacScope.active("launch.lastAgentPage"),
                        onBack: personalHomeShown && !herdrOnly ? { [phoneTabs, path = $path] in phoneTabs.side = .biny; path.wrappedValue = [] } : nil,
                        settings: { showSettings = true }, addMac: { addingMac = true }) { id in page(id) }
    }

    @ViewBuilder
    private var rootPage: some View {
        if personalHomeShown {
            PersonalHomeView(onSearch: { path.append(PersonalRoute.threads) }, searchZoom: searchZoom,
                             onMemory: { path.append(PersonalRoute.memory) })
                // The list's own watch isn't running under home: a tapped
                // notification (cold launch too) still lands on its chat.
                .task { openRequestedThread() }
                .onChange(of: app.requestedThreadId) { _, _ in openRequestedThread() }
        } else {
            threadList
        }
    }

    /// The page column: the open page, and the pages stacked over it.
    @ViewBuilder
    private var detailColumn: some View {
        if inAgents {
            NavigationStack(path: agentsDetailPath) {
                Group {
                    if path.count > 1 {
                        page(path[1]).id(path[1])
                    } else {
                        ContentUnavailableView {
                            Label {
                                Text("No agent open")
                            } icon: {
                                Image("HerdrMark").resizable().scaledToFit().frame(width: 48, height: 48)
                            }
                        } description: {
                            Text("Pick a chat on the left.")
                        }
                        .background(Theme.Surface.background.ignoresSafeArea())
                    }
                }
                .toolbar { duoLeading }
                .navigationDestination(for: String.self) { page($0) }
            }
        } else {
            NavigationStack(path: detailPath) {
                Group {
                    if let first = path.first {
                        page(first).id(first)
                    } else {
                        ContentUnavailableView("No chat open", systemImage: "bubble.left.and.text.bubble.right",
                                               description: Text("Pick a chat, or start a new one."))
                            .background(Theme.Surface.background.ignoresSafeArea())
                    }
                }
                .toolbar { duoLeading }
                .toolbar { emptyPageTools }
                .navigationDestination(for: String.self) { page($0) }
            }
            .computerCover(item: held($desktop, onPage: true)) { desktop in
                ComputerSheet(live: desktop) { self.desktop = nil }
            }
            .addMacSheet(held($addingMac, onPage: true))
        }
    }

    /// A Duo's list column: the chats and the agents both kept alive, slid
    /// between as the phone's sidebar is (SidePager). Swapping one for the
    /// other built the whole agents page on the tap that opened it, and the
    /// whole chat list (its avatars, its badges) on the tap back: a frozen
    /// beat each way, then a cut.
    @ViewBuilder private var duoList: some View {
        if duoTabs {
            // Under the rail's tabs each tab holds its own list alone: the
            // other one kept alive beside it stood its bar's buttons in
            // the rail too, herdr's More and New Tab over the chats.
            if inAgents {
                agentsColumn(active: true)
            } else {
                NavigationStack { threadList }
                    .background { ThreadCacheWarmer() }
                    .onGeometryChange(for: Bool.self) { $0.size.width < 330 } action: { shownListNarrow = $0 }
            }
        } else {
            pagedDuoList
        }
    }

    private var pagedDuoList: some View {
        DuoSidePager(side: inAgents ? .herdr : .biny, herdrShown: herdrWarmed || inAgents) {
            NavigationStack { threadList }
        } herdr: {
            // Re-run only when what the column shows changes: the side's
            // switch re-runs this view a handful of times, and each handed
            // the list a new selection binding, so all of herdr's rows were
            // built again per pass (PM-376).
            let active = duoHerdrLive ?? inAgents
            Stable(key: [AnyHashable(active), AnyHashable(path.count > 1 ? path[1] : nil)]) {
                agentsColumn(active: active)
            }
            .equatable()
        }
        .task(id: inAgents) {
            // Once opened it stays built: torn down on the way back, the
            // next switch built all of it again, every row (PM-376).
            if inAgents, !herdrWarmed { herdrWarmed = true }
            guard let live = duoHerdrLive else { duoHerdrLive = inAgents; return }
            guard live != inAgents else { return }
            // Motion.snappy's spring (response 0.28) is within a pixel.
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            duoHerdrLive = inAgents
        }
        // Built once the chats have settled, so the first tap finds it laid out.
        .task(id: herdrShown) {
            guard herdrShown, !herdrWarmed else { return }
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            herdrWarmed = true
        }
        .onGeometryChange(for: Bool.self) { $0.size.width < 330 } action: { shownListNarrow = $0 }
        .background { ThreadCacheWarmer() }
    }

    /// The personal page has no navigation bar: the column's button that
    /// `duoLeading` (or the split view's own toggle) would have put there.
    private var personalColumnButton: PersonalColumnButton? {
        if Self.folds {
            if duo.collapsed { return PersonalColumnButton(symbol: "chevron.backward", label: "Back") { duoBack() } }
            if duo.layout == .book { return nil }
            return PersonalColumnButton(symbol: "sidebar.left", label: duo.sidebarShown ? "Hide Sidebar" : "Show Sidebar") {
                DuoHomeController.current?.toggleSidebar()
            }
        }
        let hidden = columns == .detailOnly
        return PersonalColumnButton(symbol: "sidebar.left", label: hidden ? "Show Sidebar" : "Hide Sidebar") {
            withAnimation(Motion.snappy) { columns = hidden ? .all : .detailOnly }
        }
    }

    private func closePage() { path = inAgents ? [AgentRoute.home] : [] }

    private func duoBack() {
        guard let controller = DuoHomeController.current else { return closePage() }
        controller.closePage { closePage() }
    }

    /// A narrow list keeps Settings, the devices and the computer in its
    /// gear menu; with no chat open the page beside it stood empty, so they
    /// move out here, a tap each, and the list keeps just its sidebar button.
    /// Only in the chats. With the list hidden they stay on the page, the
    /// only way to them then, and the page holds the list's sheets
    /// (pageHoldsSheets). Not while the list slides in over the page (an
    /// open Duo held upright): the page lies under the dimming then, and a
    /// tap on its buttons only closed the list, which had given its gear
    /// menu up; the list keeps them in its gear menu until it slides away
    /// again (Discord: Axel Burks).
    private var toolsBeside: Bool {
        narrowBar && path.isEmpty && !inAgents && (Self.folds ? !duo.collapsed && (!duo.sidebarShown || duo.layout.sideBySide) : true)
    }

    /// The list is out of sight, and a sheet hung off it wouldn't show: the
    /// page shows the computer and the pairing sheet instead.
    private var pageHoldsSheets: Bool {
        Self.folds ? !duo.collapsed && !duo.sidebarShown : split && columns == .detailOnly
    }

    /// One presenter's view of a sheet's binding: the list's while it is in
    /// sight, the page's while it isn't, so the sheet shows once.
    private func held<T>(_ b: Binding<T?>, onPage: Bool) -> Binding<T?> {
        Binding(get: { pageHoldsSheets == onPage ? b.wrappedValue : nil }, set: { b.wrappedValue = $0 })
    }

    private func held(_ b: Binding<Bool>, onPage: Bool) -> Binding<Bool> {
        Binding(get: { pageHoldsSheets == onPage && b.wrappedValue }, set: { b.wrappedValue = $0 })
    }

    @ToolbarContentBuilder
    private var emptyPageTools: some ToolbarContent {
        if toolsBeside {
            // The computer by name: a second monitor glyph beside the
            // display button read as one icon twice.
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    MacSwitcherItems { addingMac = true }
                } label: {
                    HStack(spacing: 4) {
                        Text(app.switcherTitle ?? String(localized: "Devices")).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                    }
                    .padding(.horizontal, 6)
                }
            }
            if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
            ToolbarItemGroup(placement: .topBarTrailing) {
                // Down the rail the computer is the tab bar's Remote Desktop.
                if !duoTabs, app.hasScreen() {
                    Button {
                        Haptics.selection()
                        desktop = ScreenLiveModel(app: app)
                    } label: {
                        Image(systemName: "display")
                    }
                    .accessibilityLabel("Control Computer")
                    .disabled(!app.status.isOnline)
                }
                Button { showSettings = true } label: { Image(systemName: "gearshape").desktopUpdateDot() }
                    .accessibilityLabel("Settings")
            }
        }
    }

    /// On a Duo the page's way back to the list, or the sidebar button.
    @ToolbarContentBuilder
    private var duoLeading: some ToolbarContent {
        if Self.folds, duo.collapsed {
            ToolbarItem(placement: .topBarLeading) {
                Button { duoBack() } label: { Image(systemName: "chevron.backward") }
                    .accessibilityLabel("Back")
            }
        } else if Self.folds, duo.layout != .book {
            ToolbarItem(placement: .topBarLeading) {
                Button { DuoHomeController.current?.toggleSidebar() } label: { Image(systemName: "sidebar.left") }
                    .accessibilityLabel(duo.sidebarShown ? "Hide Sidebar" : "Show Sidebar")
            }
        }
    }

    /// The agents' own list in the sidebar, with the way back to the chats.
    private var agentsList: some View { agentsColumn(active: true) }

    private func agentsColumn(active: Bool) -> some View {
        NavigationStack(path: agentsListPath) {
            AgentsHomeView(isActive: active)
                .environment(\.agentSidebarSelection, agentSelection)
                // No Biny | herdr | Remote Desktop tabs up here: the title
                // already names the side, and the bar (down a Duo's rail)
                // holds the way back to the chats. Tabs under the title said
                // it twice (Discord: yetone, "这两块又感觉很冗余").
                // On a Duo the list sits in a plain navigation column with no
                // sidebar glass behind it: paint the same sidebar tone as the
                // chats list, or the column's black shows through.
                .background { if Self.folds { Theme.Surface.grouped.ignoresSafeArea() } }
                .navigationDestination(for: String.self) { _ in EmptyView() }
                .toolbar {
                    if !duoTabs {
                        ToolbarItem(placement: .topBarLeading) {
                            Button { path = [] } label: { Label("Chats", systemImage: "chevron.backward") }
                                .labelStyle(.titleAndIcon)
                        }
                    }
                }
        }
    }

    /// The device switcher as a button, where the bar has no title for it.
    private var deviceMenu: some View {
        Menu {
            MacSwitcherItems { addingMac = true }
        } label: {
            Image(systemName: "desktopcomputer")
        }
        .accessibilityLabel(app.switcherTitle ?? String(localized: "Devices"))
    }

    private var desktopButton: some View {
        Button {
            Haptics.selection()
            desktop = ScreenLiveModel(app: app)
        } label: {
            Image(systemName: "display").modifier(RouteBadge())
        }
        .accessibilityLabel("Control Computer")
        .disabled(!app.status.isOnline)
    }

    private var binyListBody: some View {
        ScrollViewReader { proxy in
            Group {
                if usesSplit {
                    List(selection: selection) { rows }
                } else {
                    List { rows }
                }
            }
            // Let go with the search field part way under: it settles.
            .onScrollMovement { if !$0, sidebarLike { searchCollapse.settle() } }
            // Back from a chat by its New Replies dots: the list opens at
            // them, wherever it was left (Discord: Been, "不是回到对话列表的
            // Replies 位置").
            .onChange(of: app.revealRepliesTick) {
                guard !needsYou.isEmpty || !newReplies.isEmpty else { return }
                withAnimation(Motion.snappy) { proxy.scrollTo(Self.repliesAnchor, anchor: .top) }
            }
        }
        .threadsListStyle(grouped: showsGroups, sidebar: split, trailingSafe: rail ? railInset : 0)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.trailing } action: { railInset = $0 }
        .onChange(of: searchInList, initial: true) { _, on in searchCollapse.makeRoom(on) }
        // A plain list pads every row up to 44pt and centres it, which
        // gave each title line a different gap above and below; the
        // rows here size themselves.
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        // A phone's search field, at the band's foot over the rows
        // (BandCollapse).
        .overlay(alignment: .top) {
            if searchInList {
                SearchFieldSlot(collapse: searchCollapse, fill: bandFill) {
                    phoneSearchField
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .padding(.bottom, 6)
                }
                .transition(.opacity.animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)))
            }
        }
    }

    /// The list in steps: as one chain Xcode 26 gives up type-checking it.
    private var threadList: some View {
        listSheets(listBand(listLifecycle(listOverlays(listToolbar(listHeading(listEvents(listOpening(listBackdrop(binyListBody)))))))))
    }

    /// In an iPad's sidebar the system's glass panel is the background.
    @ViewBuilder
    private var listBackground: some View {
        if !split {
            let page: Color = personalHomeShown ? Theme.Personal.page : Theme.Surface.background
            page.ignoresSafeArea()
        } else if Self.folds {
            // A Duo's list paints its own sidebar tone, as lody's does: no
            // system material behind it to go black in the book posture.
            Theme.Surface.grouped.ignoresSafeArea()
        }
    }

    private func showLayout(_ new: ThreadsLayout) {
        projectsScroll.armed = false
        projectsScroll.active = false
        if new == .projects { projectsScroll.arm() }
    }

    private func listBackdrop(_ page: some View) -> some View {
        page
        .background { listBackground }
        .animation(Motion.snappy, value: layout)
        .onChange(of: layout) { _, new in showLayout(new) }
    }

    private func listOpening(_ page: some View) -> some View {
        page
        .task {
            #if DEBUG
            // Headless screenshot runs: open a thread straight away.
            if path.isEmpty, let id = ProcessInfo.processInfo.environment["BINY_DEV_OPEN_THREAD"], !id.isEmpty { app.requestedThreadId = id }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCROLL_STRESS_LIST"] == "1" { ScrollStress.startIfAsked() }
            // BINY_DEV_PERSONAL_FILL: Biny's conversation on show, beside the list too.
            if ProcessInfo.processInfo.environment["BINY_DEV_PERSONAL_FILL"] != nil { openPersonal() }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "settings" || ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "addmac" { showSettings = true }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "projectorder" { reordering = true }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "newproject" { creatingProject = true }
            // BINY_DEV_PROJECT_FOLDERS=<project id>: its More Folders sheet opens.
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_PROJECT_FOLDERS"], !id.isEmpty {
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    foldersOf = app.workspaces.first { $0.id == id }
                }
            }
            // Stand-in for tapping a notification (the headless simulator
            // shows no banners): the same call the delegate makes.
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_NOTIFY_THREAD"], !id.isEmpty {
                Task { try? await Task.sleep(for: .seconds(2)); app.open(threadId: id) }
            }
            #endif
            // A notification tapped before this list existed (cold launch).
            openRequestedThread()
        }
    }

    private func listEvents(_ page: some View) -> some View {
        page
        .onChange(of: app.requestedThreadId) { _, _ in openRequestedThread() }
        .onDisappear { forgetRevealed() }
        .onAppear { if path.isEmpty || usesSplit { listUncovered() } }
        // On a phone an open page covers the list, whether or not the root
        // of the stack hears about it.
        .onChange(of: path.isEmpty) { _, empty in
            if !empty, !usesSplit { forgetRevealed() } else if empty { listUncovered() }
        }
    }

    private var searchFade: Color? {
        guard split else { return bandFill }
        return Self.folds ? Theme.Surface.grouped : nil
    }

    private var listTitle: String {
        if sidebarLike { return deviceTitle }
        if let name = app.switcherTitle { return name }
        return personalHomeShown ? String(localized: "Chats") : "Biny"
    }

    private func listHeading(_ page: some View) -> some View {
        page
        .modifier(ListSearch(query: $query, openPage: path.last, on: !bottomBar && !sidebarLike, focusRequest: searchFocus, fadeColor: searchFade))
        // A sidebar's bar has no room for the title beside its buttons,
        // and the road glyph alone between the groups looked stranded:
        // there the road is a badge on the computer's button instead.
        // The title names the computer whose conversations these are, and
        // switches to another one (or pairs one more).
        // Beside the Duo's rail the buttons go down the side and leave the
        // top strip to the title, or the top of the screen stands blank.
        // Over Biny's home the list has a back button: the title stands
        // beside it and the gear so a swipe back from a chat brings them
        // in as one (see RouteTitle.leading).
        .routeTitle(listTitle, menuShown: true, inHeading: split,
                    leading: personalHomeShown && !split) {
            MacSwitcherItems { addingMac = true }
        }
    }

    private func listToolbar(_ page: some View) -> some View {
        page
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { placedTools }
        .toolbar { composeTools }
    }

    /// Settings and the computer, wherever this width keeps them.
    @ToolbarContentBuilder
    private var placedTools: some ToolbarContent {
        // Separate conditions: Xcode 26 does not get through one if/else chain here.
        if toolPlace == .narrow { narrowTools }
        if toolPlace == .rail { railTools }
        if toolPlace == .split { splitTools }
        if toolPlace == .phone { phoneTools }
    }

    private enum ToolPlace { case narrow, rail, split, phone }

    private var toolPlace: ToolPlace? {
        // With no chat open the gear menu's tools are on the empty page
        // (emptyPageTools), and the split view's own sidebar button stays.
        if narrowBar, !toolsBeside { return .narrow }
        if rail, !narrowBar { return .rail }
        if split, !narrowBar { return .split }
        return split || sidebarLike ? nil : .phone
    }

    @ToolbarContentBuilder
    private var narrowTools: some ToolbarContent {
        // Settings, the computer and hiding the list share one
        // menu, the sidebar button steps out (below), so the Agents
        // and new-chat buttons keep their place in the bar: at 260
        // points there is room for three things, not four.
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                Button { showSettings = true } label: { Label("Settings", systemImage: "gearshape") }
                Menu {
                    MacSwitcherItems { addingMac = true }
                } label: {
                    Label(app.switcherTitle ?? String(localized: "Devices"), systemImage: "desktopcomputer")
                }
                if app.hasScreen() {
                    Button {
                        Haptics.selection()
                        desktop = ScreenLiveModel(app: app)
                    } label: {
                        Label("Control Computer", systemImage: "display")
                    }
                    .disabled(!app.status.isOnline)
                }
                Button {
                    if Self.folds { DuoHomeController.current?.toggleSidebar() } else { withAnimation(Motion.snappy) { columns = .detailOnly } }
                } label: {
                    Label("Hide Sidebar", systemImage: "sidebar.left")
                }
            } label: {
                Image(systemName: "gearshape").desktopUpdateDot()
            }
            .accessibilityLabel("Settings")
        }
    }

    @ToolbarContentBuilder
    private var railTools: some ToolbarContent {
        // With the bar stood up along the right edge, a leading
        // button stays alone up top while the rest go down the
        // side: all of them go to the side. The computer goes
        // without its road badge here (the title shows the road):
        // an overlaid label keeps a button out of the rail, up top.
        // No device button: the title up top is the switcher, and
        // a "desktopcomputer" over a "display" read as one icon twice.
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { showSettings = true } label: { Image(systemName: "gearshape").desktopUpdateDot() }
            // Down the rail the computer is the tab bar's Remote Desktop.
            if !duoTabs, app.hasScreen() {
                Button {
                    Haptics.selection()
                    desktop = ScreenLiveModel(app: app)
                } label: {
                    Image(systemName: "display")
                }
                .accessibilityLabel("Control Computer")
                .disabled(!app.status.isOnline)
            }
        }
    }

    @ToolbarContentBuilder
    private var splitTools: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { showSettings = true } label: { Image(systemName: "gearshape").desktopUpdateDot() }
        }
        if app.hasScreen() { ToolbarItem(placement: .topBarLeading) { desktopButton } }
        // The sidebar's bar has no title to open it from.
        ToolbarItem(placement: .topBarLeading) { deviceMenu }
    }

    @ToolbarContentBuilder
    private var phoneTools: some ToolbarContent {
        // A phone: one circle a side of the title, so it sits in
        // the middle. Settings and the computer in one capsule on
        // the left, beside the back button, pushed the title off
        // centre, and the road glyph showed on the screen icon
        // and again beside the title.
        ToolbarItem(placement: .topBarLeading) {
            Button { showSettings = true } label: { Image(systemName: "gearshape").desktopUpdateDot() }
                .accessibilityLabel("Settings")
        }
        if app.hasScreen() {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Haptics.selection()
                    desktop = ScreenLiveModel(app: app)
                } label: {
                    Image(systemName: "display")
                }
                .accessibilityLabel("Control Computer")
                .disabled(!app.status.isOnline)
            }
        }
        if herdrShown, #available(iOS 26.0, *) {
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
        }
    }

    @ToolbarContentBuilder
    private var composeTools: some ToolbarContent {
        if sidebarLike, !headerInPage {
            // A phone whose home is the list: its bar has what the
            // header over Biny's home has (listHeader).
            ToolbarItem(placement: .topBarLeading) { settingsButton.labelStyle(.iconOnly) }
            ToolbarItem(placement: .topBarTrailing) { layoutMenu.labelStyle(.iconOnly) }
            ToolbarItem(placement: .topBarTrailing) { composeMenu }
        }
        if herdrShown, !sidebarLike, !duoTabs {
            ToolbarItem(placement: .topBarTrailing) {
                Button { path = Self.agentsPath(path, overList: personalHomeShown) } label: {
                    // The herdr ram (herdr.dev logo), cut to a circle.
                    Image("HerdrMark")
                        .overlay(alignment: .topTrailing) {
                            HerdrBlockedDot()
                        }
                }
                .accessibilityLabel("Agents")
            }
        }
        if !bottomBar, !sidebarLike {
            ToolbarItem(placement: .topBarTrailing) { composeMenu }
        }
    }

    private func listOverlays(_ page: some View) -> some View {
        page
        // Over Biny's home the header is the page's own (listHeader): the
        // bar's items, moved by iOS in a layer of their own, came in half a
        // beat behind the page on every swipe.
        .toolbar(headerInPage ? .hidden : .automatic, for: .navigationBar)
        // …and a hidden bar takes the edge swipe back with it: keep it.
        .background { if headerInPage { EdgeSwipeBack().frame(width: 0, height: 0) } }
        .modifier(BottomBarSearch(on: bottomBar && !sidebarLike, query: $query, compose: composeMenu))
        .confirmationDialog("Later", isPresented: Binding { snoozing != nil } set: { if !$0 { snoozing = nil } }, presenting: snoozing) { t in
            ForEach(LaterChoice.all(from: .now), id: \.date) { choice in
                Button(choice.title) { setLater(t, choice.date) }
            }
        }
        .overlay(alignment: .bottom) {
            if let picked = picking, toast == nil {
                ThreadPickBar(count: picked.count, allFavorited: pickedAllFavorited, favorite: favoritePicked, delete: deletePicked) {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { picking = nil }
                }
                .padding(.bottom, 8)
            }
            if let toast {
                UndoToast(text: toast.text) {
                    Haptics.selection()
                    withAnimation(Motion.snappy) {
                        toast.undo()
                        self.toast = nil
                    }
                }
                .id(toast.id)
                .padding(.bottom, 8)
            }
        }
    }

    private func listLifecycle(_ page: some View) -> some View {
        page
        .onAppear(perform: devPick)
        .task(id: toast?.id) {
            guard toast != nil else { return }
            try? await Task.sleep(for: .seconds(ProcessInfo.processInfo.environment["BINY_DEV_TOAST_HOLD"] != nil ? 60 : 4))
            guard !Task.isCancelled else { return }
            toast?.commit?()
            withAnimation(Motion.snappy) { toast = nil }
        }
        // Leaving the list ends the chance to undo.
        .onDisappear {
            toast?.commit?()
            toast = nil
        }
        // The toggle steps out only while the list is on show, its place
        // taken by the gear menu's Hide Sidebar. Hidden, the list's menu
        // is gone with it, and the toggle is the only way back.
        .toolbar(removing: narrowBar && columns != .detailOnly && !toolsBeside ? .sidebarToggle : nil)
        .background(RailProbe(rail: $rail))
    }

    private func listBand(_ page: some View) -> some View {
        page
        .topBand {
            // Chrome above the list: the layout switch, and while
            // refreshing, the spinner in the room it opens up. Pulling
            // moves the list underneath, not this.
            VStack(spacing: 0) {
                if headerInPage { listHeader }
                if sidebarLike {
                    // Biny | herdr | Remote Desktop are the tab bar's (SideTabs).
                    // The projects filter is in the layout menu: a row of its
                    // own here pushed Bots and Rooms down on Projects only.
                    if layout == .projects && !app.settings.spaces.isEmpty && !searching && !app.threads.isEmpty {
                        spaceStrip
                            .transition(.opacity)
                    }
                } else {
                    // Beside a page the bar's herdr and Control Computer
                    // buttons go to the other sides; tabs here repeated
                    // the title over them (Discord: yetone, "冗余").
                    if !app.threads.isEmpty {
                        let scoping = layout == .projects && projects.count > 1
                        let inSegment = scoping && scopeFitsInSegment
                        HStack(spacing: 8) {
                            LayoutTabBar(selection: layoutSelection)
                                // The projects menu sits at the trailing end of
                                // the Projects tab while picked: the glyph opens
                                // it; dragging on the title still slides cleanly
                                // to Recents or GTD.
                                .overlay(alignment: .leading) {
                                    if inSegment && (layoutPick ?? layout) == .projects {
                                        let seg = layoutBarWidth / 3
                                        let hit = min(scopeGlyphRoom, Self.segmentGlyphHit)
                                        projectScopeMenu(segment: hit)
                                            .offset(x: 2 * seg - hit)
                                            .transition(.asymmetric(insertion: .opacity.animation(.easeOut(duration: 0.15)), removal: .identity))
                                    }
                                }
                            if scoping && !inSegment {
                                projectScopeMenu(segment: nil)
                            }
                        }
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { layoutBarWidth = $0.width; layoutBarHeight = $0.height }
                        .padding(.leading, Theme.Spacing.gutter)
                        // Its right end lines up with the search field and
                        // the cards under it, a gutter short of a Duo's rail.
                        .padding(.trailing, Theme.Spacing.gutter)
                        .padding(.top, 2)
                        .padding(.bottom, 4)
                        if (layoutPick ?? layout) == .projects && !app.settings.spaces.isEmpty && !searching {
                            spaceStrip
                                .transition(.opacity)
                        }
                    }
                }
                if refreshing {
                    ProgressView().controlSize(.small).tint(Theme.Text.secondary)
                        .frame(maxWidth: .infinity)
                        .frame(height: refreshRoom)
                        .transition(.opacity)
                }
            }
            .frame(maxWidth: .infinity)
            // Rows scroll under this band. Kept inside the safe area:
            // a background that spills upward would cover the title.
            // Beside the Duo's rail it fills the bar strip above and the
            // column by the rail too: there the system's scroll edge
            // effect, left showing around the band, came out a lighter
            // grey than the list, with rows blurring through it.
            // Under Biny's home the bar is hidden and the band holds the
            // header: it fills the status bar strip too, or the edge
            // effect showed there, scrolled, as a lighter block above it
            // (Discord: Been, "上滑之后…明显的区块分隔").
            .background(bandFill, ignoresSafeAreaEdges: split ? [] : rail ? [.top, .trailing] : headerInPage ? [.top] : [])
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { listTop = $0 }
        }
    }

    private func listSheets(_ page: some View) -> some View {
        page
        .sheet(item: Binding(get: { app.pendingShare }, set: { if $0 == nil { app.pendingShare = nil } })) { p in
            ShareTargetSheet(payload: p) { id in placeShare(p, in: id) }
        }
        .computerCover(item: held($desktop, onPage: false)) { desktop in
            ComputerSheet(live: desktop) { self.desktop = nil }
        }
        .sheet(isPresented: $reordering) { ProjectOrderView() }
        .sheet(isPresented: $managingBots) { BotsDirectorySheet() }
        .alert(botsError ?? "", isPresented: Binding(get: { botsError != nil }, set: { if !$0 { botsError = nil } })) {
            Button("OK", role: .cancel) {}
        }
        .sheet(item: $newRoom) { r in
            // The new room opens, as the desktop's New room does.
            CreateRoomSheet(preselect: r.botId) { tid in app.requestedThreadId = tid }
        }
        .addMacSheet(held($addingMac, onPage: false))
        .sheet(isPresented: $creatingProject) {
            // The new project opens as a new chat in it, and shows in the list.
            NewProjectSheet { ws in newChat(in: ws.id) }
        }
        .sheet(item: $foldersOf) { ws in
            // A project on another host: its folders are typed, as the
            // phone can only walk this computer's.
            MoreFoldersSheet(title: ws.displayName, initial: ws.folders, browsable: ws.remoteHostId == nil) { paths in
                try await app.setProjectFolders(ws.id, paths)
            }
        }
        .renameThreadSheet($rename)
    }

    /// Biny's row, when shown, is the list's top row, and the only one that
    /// reports the pull. A second probe further down (the first chat, under
    /// Biny and her Routines) reads as a pull the moment the list lays out,
    /// and the two together refresh over and over: a spinner that never
    /// stops.
    private var personalOnTop: Bool { personalEntryShown && !searching }
    /// A row above the chats (Biny's, or the Bots header) reports the pull.
    private var topProbed: Bool { personalOnTop || botsShown }

    @ViewBuilder
    private var rows: some View {
        // Each of these walks every chat: worked out once per render, never
        // per row. `filtered.first` read inside the ForEach below re-filtered
        // the whole list for every row, and with hundreds of background
        // sessions every tap on the list stalled (1.69 202611042231).
        // And once per change of what they read, not per render: a push or
        // pop writes `path` and runs this body again (postmortem/374).
        let sections = listSections
        let shown = sections.shown
        let needs = sections.needs
        let replies = sections.replies
        let firstId = (needs.isEmpty && replies.isEmpty) ? shown.first?.id : nil
        let scope = sections.scope
        let grouped = sections.grouped
        let gtd = sections.gtd
        let pinned = sections.pinned
        let archivedCount = sections.archivedCount
        let projectFilters = layout == .projects ? ProjectChatFilter.decode(projectFiltersRaw) : [:]
        let waitingIds = projectFilters.isEmpty ? [] : Set(app.pendingApprovals.compactMap(\.threadId) + app.pendingQuestions.compactMap(\.threadId))
        let backgroundCount = sections.backgroundCount
        if personalOnTop || botsShown {
            topHub(inCards: showsGroups)
        }
        let topInCards = layout == .gtd || grouped.contains(where: \.isProject)
        if !needs.isEmpty {
            needsYouSection(needs, inCards: topInCards, hasEarlier: replies.isEmpty && !shown.isEmpty)
        }
        if !replies.isEmpty {
            newRepliesSection(replies, inCards: topInCards, probe: !topProbed && needs.isEmpty, anchor: needs.isEmpty)
        }
        if !app.threadsLoaded && app.threads.isEmpty {
            ForEach(0..<6, id: \.self) { _ in
                ThreadRowSkeleton()
            }
            .listRowBackground(Color.clear)
        } else if shown.isEmpty && needs.isEmpty && replies.isEmpty {
            // Vacuously true guard: distinguish truly empty workspace ("No chats
            // yet") from an active scope/project filter hiding existing chats.
            let filteredEmpty = query.isEmpty && !app.threads.isEmpty
            ContentUnavailableView(
                !query.isEmpty ? "No results" : filteredEmpty ? "No chats here" : "No chats yet",
                systemImage: !query.isEmpty ? "magnifyingglass" : filteredEmpty ? "line.3.horizontal.decrease.circle" : "bubble.left.and.text.bubble.right",
                description: Text(!query.isEmpty ? "Try another search." : filteredEmpty ? "Clear or switch the filter to see other chats." : "Start one below.")
            )
            .pullProbe(!topProbed, scroll: searchCollapse) { pulled(to: $0) }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        } else if layout == .gtd {
            gtdCards(gtd, firstProbe: !topProbed && needs.isEmpty && replies.isEmpty)
        } else if grouped.contains(where: \.isProject) || (layout == .projects && !scope.isEmpty) {
            // Each group is its own card: a title row, and while open, its
            // chats inside the same card. Collapsed, the page reads as a
            // short list of places, not as a few headlines floating over
            // an empty screen.
            if !pinned.isEmpty {
                Section {
                    GroupHeader(title: String(localized: "Pinned"), symbol: "star.fill", tint: Theme.Personal.amber, count: nil, collapsed: nil)
                        .pullProbe(!topProbed && needs.isEmpty && replies.isEmpty, scroll: searchCollapse) { pulled(to: $0) }
                        .background { ScrollViewFinder { projectsScroll.found($0) } }
                        .listRowInsets(Self.rowInsets)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Theme.Surface.card)
                    ForEach(pinned) { t in row(t, showProject: true, inCard: true) }
                }
            }
            ForEach(Array(grouped.enumerated()), id: \.element.id) { i, g in
                let isCollapsed = isFolded(g)
                // The open chat stays, so reading it does not pull it away.
                let filter = g.isProject ? projectFilters[g.id] ?? [] : []
                let threads = filter.isEmpty ? g.threads : g.threads.filter {
                    $0.id == path.first || filter.matches($0, waiting: waitingIds.contains($0.id), unread: app.unseenReplies[$0.id] != nil && !app.shouldSuppressLeadChildUnread($0))
                }
                Section {
                    Button { setCollapsed(g.id, !isCollapsed) } label: {
                        GroupHeader(title: g.title,
                                    symbol: !filter.isEmpty ? "line.3.horizontal.decrease.circle.fill" : g.isProject ? "folder.fill" : "tray.fill",
                                    tint: g.isProject ? Theme.accent : Theme.Text.secondary,
                                    count: threads.count, collapsed: isCollapsed)
                    }
                    .buttonStyle(.pressableRow)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")
                    .contextMenu {
                        // Just "New Chat": the lifted header above the menu
                        // already names the project, and a long name in the
                        // item would wrap it onto two lines.
                        if app.status.isOnline {
                            Button { newChat(in: g) } label: { Label("New Chat", systemImage: "square.and.pencil") }
                        }
                        // A tap folds one card already; the menu folds them
                        // all, as the desktop's (Discord: Been).
                        let allFolded = grouped.allSatisfy { collapsed.contains($0.id) }
                        Button { setAllCollapsed(grouped.map(\.id), !allFolded) } label: {
                            Label(allFolded ? "Expand All Projects" : "Collapse All Projects", systemImage: allFolded ? "chevron.down" : "chevron.up")
                        }
                        if g.isProject {
                            projectFilterMenu(g.id, filter)
                        }
                        ChatSortPicker(layout: .projects)
                        if g.isProject && app.status.isOnline, let ws = app.workspaces.first(where: { $0.id == g.id }) {
                            Button { foldersOf = ws } label: { Label("More Folders…", systemImage: "folder.badge.gearshape") }
                        }
                        if g.isProject && projects.count > 1 {
                            Button { reordering = true } label: { Label("Reorder Projects…", systemImage: "arrow.up.arrow.down") }
                        }
                        if g.isProject && app.status.isOnline {
                            Button { creatingProject = true } label: { Label("New Project…", systemImage: "folder.badge.plus") }
                        }
                    }
                    .pullProbe(!topProbed && needs.isEmpty && replies.isEmpty && pinned.isEmpty && i == 0, scroll: searchCollapse) { pulled(to: $0) }
                    .background { ScrollViewFinder { projectsScroll.found($0) } }
                    .listRowInsets(Self.rowInsets)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Theme.Surface.card)
                    if !isCollapsed {
                        // The recent five, then "Show all", as on the desktop.
                        // A search lists every match.
                        let nested = ThreadGrouping.gatherThreadGroups(foldLeads(filter.isEmpty ? sections.nestedGroups[g.id] ?? ThreadGrouping.nested(threads) : ThreadGrouping.nested(threads)))
                        let folded = ThreadGrouping.folded(nested.map(\.thread), revealed: searching || revealed.contains(g.id), openId: path.first)
                        let kidsById = Self.kidsById(nested)
                        ForEach(groupedRows(nested, shown: folded.shown)) { r in groupedRow(r, showProject: false, inCard: true, kidsById: kidsById) }
                        if let hidden = folded.hidden, !searching {
                            moreRow(g.id, hidden: hidden, revealed: revealed.contains(g.id))
                        }
                        if threads.isEmpty && !filter.isEmpty {
                            filterEmptyRow(g.id)
                        }
                    }
                }
            }
            // The last card: a folder on the computer as a new project.
            if !searching && app.status.isOnline {
                Section {
                    Button { creatingProject = true } label: {
                        GroupHeader(title: String(localized: "New Project…"), symbol: "folder.badge.plus",
                                    tint: Theme.Text.secondary, count: nil, collapsed: nil)
                    }
                    .buttonStyle(.pressableRow)
                    .listRowInsets(Self.rowInsets)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Theme.Surface.card)
                }
            }
        } else {
            if topProbed && needs.isEmpty && replies.isEmpty && !shown.isEmpty && !searching {
                Text("Chats")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .listRowInsets(EdgeInsets(top: 4, leading: pageChatInsets.leading, bottom: 2, trailing: pageChatInsets.trailing))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            let nested = ThreadGrouping.gatherThreadGroups(foldLeads(sections.nestedShown))
            let rows = groupedRows(nested, shown: nil)
            let firstRowId = rows.first?.id
            // The pull probe sits on the first chat, as before groups.
            let probeId = firstId == nil ? nil : rows.lazy.compactMap(\.threadId).first
            ForEach(rows) { r in groupedRow(r, showProject: true, inCard: false, kidsById: [:], probeId: probeId, topSeparator: r.id != firstRowId) }
        }
        if app.threadsLoaded, backgroundCount > 0 {
            sessionsEntry(count: backgroundCount)
        }
        if !searching {
            laterSection
        }
        if app.threadsLoaded, !searching, archivedCount > 0 {
            footerEntry(PersonalRoute.archived, title: "Archived", systemImage: "archivebox", count: archivedCount, hint: nil)
        }
        if app.threadsLoaded, !searching {
            trashEntry
        }
    }

    // MARK: GTD

    /// The GTD layout: a card per section, as the Projects layout's
    /// group cards. Folded state shares the projects' per-phone set,
    /// keyed "gtd:<section>".
    @ViewBuilder
    private func gtdCards(_ sections: [ThreadGrouping.GTDSection], firstProbe: Bool) -> some View {
        ForEach(Array(sections.enumerated()), id: \.element.id) { i, sec in
            let key = "gtd:" + sec.id
            let isCollapsed = collapsed.contains(key) && !searching
            Section {
                Button { setCollapsed(key, !isCollapsed) } label: {
                    GroupHeader(title: sec.title, symbol: sec.symbol, tint: Self.gtdTint(sec.kind),
                                count: sec.threads.count, collapsed: isCollapsed)
                }
                .buttonStyle(.pressableRow)
                .accessibilityAddTraits(.isHeader)
                .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")
                .contextMenu {
                    let keys = sections.map { "gtd:" + $0.id }
                    let allFolded = keys.allSatisfy { collapsed.contains($0) }
                    Button { setAllCollapsed(keys, !allFolded) } label: {
                        Label(allFolded ? "Expand All" : "Collapse All", systemImage: allFolded ? "chevron.down" : "chevron.up")
                    }
                    ChatSortPicker(layout: .gtd)
                }
                .pullProbe(firstProbe && i == 0, scroll: searchCollapse) { pulled(to: $0) }
                .listRowInsets(Self.rowInsets)
                .listRowSeparator(.hidden)
                .listRowBackground(Theme.Surface.card)
                if !isCollapsed {
                    // The first twenty, then "Show all", as the desktop's
                    // sections do. A search lists every match.
                    let nested = ThreadGrouping.gatherThreadGroups(foldLeads(ThreadGrouping.nested(sec.threads)))
                    let folded = ThreadGrouping.folded(nested.map(\.thread), revealed: searching || revealed.contains(key), openId: path.first, limit: ThreadGrouping.gtdLimit)
                    let kidsById = Self.kidsById(nested)
                    ForEach(groupedRows(nested, shown: folded.shown)) { r in groupedRow(r, showProject: true, inCard: true, kidsById: kidsById) }
                    if let hidden = folded.hidden, !searching {
                        moreRow(key, hidden: hidden, revealed: revealed.contains(key))
                    }
                }
            }
        }
    }

    fileprivate static func gtdTint(_ kind: ThreadGrouping.GTDSection.Kind) -> Color {
        switch kind {
        case .favorites: return Theme.Personal.amber
        case .status: return Theme.Text.secondary
        case .label(let hex): return labelColor(hex) ?? Theme.Text.secondary
        }
    }

    /// A label's "#rrggbb" color.
    static func labelColor(_ hex: String) -> Color? {
        var h = hex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        return Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }

    // MARK: Later

    /// A new toast; the one it replaces can no longer be undone.
    fileprivate func show(_ note: UndoNote) {
        toast?.commit?()
        toast = note
    }

    /// In select mode a row is a check, not a way in.
    @ViewBuilder
    private func pickOrLink<L: View>(_ id: String, @ViewBuilder label: () -> L) -> some View {
        if let picked = picking {
            let on = picked.contains(id)
            Button {
                Haptics.selection()
                if on { picking?.remove(id) } else { picking?.insert(id) }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(on ? Theme.accent : Theme.Text.tertiary)
                        .contentTransition(.symbolEffect(.replace))
                    label()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            .accessibilityAddTraits(on ? .isSelected : [])
        } else {
            rowLink(id, label: label)
        }
    }

    /// BINY_DEV_THREADS_PICK="c1,c3": the list opens in select mode with
    /// those picked.
    private func devPick() {
        #if DEBUG
        if let ids = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_PICK"] {
            picking = Set(ids.split(separator: ",").map(String.init))
        }
        #endif
    }

    private var pickedThreads: [ChatThread] {
        guard let picked = picking else { return [] }
        return app.threads.filter { picked.contains($0.id) }
    }

    private var pickedAllFavorited: Bool {
        let ts = pickedThreads
        return !ts.isEmpty && ts.allSatisfy { app.isFavorited($0) }
    }

    /// Favorites every picked chat, or unfavorites them when all already are.
    private func favoritePicked() {
        let ts = pickedThreads
        guard !ts.isEmpty else { return }
        let target = !pickedAllFavorited
        Haptics.selection()
        withAnimation(Motion.snappy) { picking = nil }
        Task {
            for t in ts where app.isFavorited(t) != target { await app.toggleFavorite(t) }
        }
    }

    /// The picked chats off the list at once, as one Undo.
    private func deletePicked() {
        guard let ids = picking, !ids.isEmpty else { return }
        Haptics.impact(.medium)
        withAnimation(Motion.snappy) {
            removed.formUnion(ids)
            picking = nil
        }
        show(UndoNote(text: ids.count == 1 ? String(localized: "Chat deleted") : String(localized: "\(ids.count) chats deleted")) {
            removed.subtract(ids)
        } commit: {
            Task {
                for id in ids { await app.deleteThread(id) }
                removed.subtract(ids)
            }
        })
    }

    /// Off the list at once, deleted on the Mac when Undo is no longer on
    /// offer.
    fileprivate func delete(_ t: ChatThread) {
        Haptics.impact(.medium)
        withAnimation(Motion.snappy) { _ = removed.insert(t.id) }
        show(UndoNote(text: String(localized: "Chat deleted")) {
            removed.remove(t.id)
        } commit: {
            Task {
                await app.deleteThread(t.id)
                removed.remove(t.id)
            }
        })
    }

    /// Chats put off until later, and until when; the ones whose time has
    /// come are back on the list.
    private var later: [String: Date] {
        Self.decodedLater(laterRaw).filter { $0.value > .now }
    }

    /// `laterRaw` decoded once per change: every row asks.
    @MainActor private static var laterCache: (raw: String, value: [String: Date]) = ("", [:])
    @MainActor private static func decodedLater(_ raw: String) -> [String: Date] {
        if laterCache.raw != raw { laterCache = (raw, ThreadLater.decode(raw)) }
        return laterCache.value
    }

    fileprivate func setLater(_ t: ChatThread, _ date: Date?) {
        let before = later[t.id]
        withAnimation(Motion.snappy) { storeLater(t.id, date) }
        if let date {
            show(UndoNote(text: String(localized: "Moved to Later · \(LaterChoice.when(date))")) {
                storeLater(t.id, before)
            })
        }
    }

    /// Kept on this phone only, one "id<TAB>epoch" a line; chats gone from
    /// the Mac drop out.
    private func storeLater(_ id: String, _ date: Date?) {
        var all = later
        all[id] = date
        let known = Set(app.threads.map(\.id))
        laterRaw = ThreadLater.encode(all.filter { known.contains($0.key) })
    }

    // MARK: New Replies

    /// New Replies' header, which the dots beside a chat's back button
    /// scroll the list to (AppModel.revealRepliesTick).
    static let repliesAnchor = "biny.newReplies"

    /// Chats waiting on tool approval or a user question (always surfaces
    /// Lead child sessions even when completed children are hidden from Unread).
    private var needsYou: [ChatThread] {
        guard !searching else { return [] }
        return app.needsYouThreads.filter { !removed.contains($0.id) }
    }

    /// Replies that ended while their chat was closed, newest on top.
    private var newReplies: [ChatThread] {
        guard !searching else { return [] }
        return app.shownUnseenReplies.filter { !removed.contains($0.id) }
    }

    @ViewBuilder
    private func needsYouSection(_ shown: [ChatThread], inCards: Bool, hasEarlier: Bool) -> some View {
        if inCards {
            Section {
                GroupHeader(title: String(localized: "Needs You"), symbol: "hand.raised.fill", tint: Theme.Status.waiting, count: shown.count, collapsed: nil)
                    .id(Self.repliesAnchor)
                    .pullProbe(!topProbed, scroll: searchCollapse) { pulled(to: $0) }
                    .listRowInsets(Self.rowInsets)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Theme.Surface.card)
                ForEach(shown) { t in row(t, showProject: true, inCard: true, waiting: app.waitingKind(for: t.id)) }
            }
        } else {
            Text("Needs You")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Status.waiting)
                .padding(.top, 4)
                .id(Self.repliesAnchor)
                .pullProbe(!topProbed, scroll: searchCollapse) { pulled(to: $0) }
                .listRowInsets(pageChatInsets)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            let firstNeedsId = shown.first?.id
            ForEach(shown) { t in row(t, showProject: true, waiting: app.waitingKind(for: t.id), topSeparator: t.id != firstNeedsId) }
            if hasEarlier {
                Text("Earlier")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .padding(.top, 12)
                    .listRowInsets(pageChatInsets)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
        }
    }

    @ViewBuilder
    private func newRepliesSection(_ shown: [ChatThread], inCards: Bool, probe: Bool = true, anchor: Bool = true) -> some View {
        if inCards {
            Section {
                GroupHeader(title: String(localized: "New Replies"), symbol: "bubble.left.and.text.bubble.right.fill", tint: Theme.accent, count: shown.count, collapsed: nil)
                    .id(anchor ? Self.repliesAnchor : "biny.newReplies.list")
                    .pullProbe(probe, scroll: searchCollapse) { pulled(to: $0) }
                    .listRowInsets(Self.rowInsets)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Theme.Surface.card)
                ForEach(shown) { t in row(t, showProject: true, inCard: true, unread: true) }
            }
        } else {
            Text("New Replies")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
                .padding(.top, 4)
                .id(anchor ? Self.repliesAnchor : "biny.newReplies.list")
                .pullProbe(probe, scroll: searchCollapse) { pulled(to: $0) }
                .listRowInsets(pageChatInsets)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            let firstReplyId = shown.first?.id
            ForEach(shown) { t in row(t, showProject: true, unread: true, topSeparator: t.id != firstReplyId) }
            Text("Earlier")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
                .padding(.top, 12)
                .listRowInsets(pageChatInsets)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
    }
    // MARK: Keyboard

    private func keyCommand(_ command: KeyRequest.Command) {
        app.keyRequest = nil
        switch command {
        case .newChat:
            closePalette()
            newChat(in: nil)
        case .palette:
            if palette { closePalette() } else {
                withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22)) { palette = true }
            }
        case .search:
            closePalette()
            if inAgents { path = [] }
            searchFocus &+= 1
            if sidebarLike {
                searchCollapse.reset()
                withAnimation(Motion.snappy) { searchShown = true }
                phoneSearchFocused = true
            }
        case .open(let i):
            closePalette()
            let chats = app.recentChats
            if chats.indices.contains(i) { app.requestedThreadId = chats[i].id }
        }
    }

    private func closePalette() {
        guard palette else { return }
        withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.15)) { palette = false }
    }

    @ViewBuilder
    private var paletteLayer: some View {
        if palette {
            ZStack(alignment: .top) {
                Color.black.opacity(0.14)
                    .ignoresSafeArea()
                    .onTapGesture { closePalette() }
                    .transition(.opacity)
                ChatPalette(chats: app.recentChats, project: { app.workspace(for: $0)?.displayName },
                            onOpen: { id in closePalette(); app.requestedThreadId = id },
                            onNewChat: { closePalette(); newChat(in: nil) },
                            onClose: closePalette)
                    .padding(.horizontal, 16)
                    .padding(.top, 72)
                    .transition(.scale(scale: 0.96, anchor: .top).combined(with: .opacity))
            }
        }
    }

    // MARK: Bots & Rooms

    /// The groups on top; hidden (Settings/Features.swift), the bots' chats
    /// still stay out of the list under them, as on the desktop.
    private var botsShown: Bool { botsListed && app.settings.shows(.bots) }

    private var botsListed: Bool {
        !searching && BotsSidebar.shows(supported: app.bots.supported, loaded: app.bots.loaded, bots: app.bots.bots)
    }

    private func botsOpen(_ g: BotsSidebar.Group) -> Bool {
        BotsSidebar.isOpen(g, raw: botsSectionsRaw, bots: app.bots.bots, rooms: app.bots.rooms, proposals: app.bots.pendingProposals.count)
    }

    private func setBotsOpen(_ g: BotsSidebar.Group, _ open: Bool) {
        Haptics.selection()
        withAnimation(Motion.snappy) { botsSectionsRaw = BotsSidebar.setting(g, open: open, in: botsSectionsRaw) }
    }

    /// Biny (when beside a page), Bots and Rooms on top of the list, on the
    /// page itself in every layout (TopHubStyle). Among Projects' and GTD's
    /// cards it is one `Section` with no card of its own.
    @ViewBuilder
    private func topHub(inCards: Bool) -> some View {
        let hasBiny = personalOnTop
        let hasBots = botsShown
        let bots = hasBots ? BotsSidebar.shownBots(app.bots.bots, hidingBiny: hasBiny) : []
        let rooms = hasBots ? app.bots.rooms : []
        let pending = app.bots.pendingProposals.count
        let botsTitle = pending > 0 ? String(format: String(localized: "Bots (%lld new)"), pending) : String(localized: "Bots")
        let botsUnfolded = hasBots && botsOpen(.bots) && !bots.isEmpty
        let roomsUnfolded = hasBots && !rooms.isEmpty && botsOpen(.rooms)
        let shownBotsList = botsUnfolded ? bots : []
        let shownRoomsList = roomsUnfolded ? rooms : []
        let canCreateRoom = app.status.isOnline
        let openNewRoom: () -> Void = { newRoom = NewRoomRequest(botId: nil) }

        let pieces = Group {
            if hasBiny {
                personalHubRow(inCards: inCards, last: !hasBots)
            }
            if hasBots {
                let botsHeaderIsLast = shownBotsList.isEmpty && rooms.isEmpty
                hubPiece(inCards: inCards, first: !hasBiny, last: botsHeaderIsLast) {
                    BotsSidebarHeader(
                        title: botsTitle,
                        count: bots.count,
                        badgeDot: pending > 0,
                        open: bots.isEmpty ? nil : botsUnfolded,
                        toggle: { setBotsOpen(.bots, !botsUnfolded) },
                        // Put + on Rooms when rooms exist; keep it on Bots when
                        // no rooms exist yet so creating the first room stays one tap away.
                        newRoom: rooms.isEmpty && canCreateRoom ? openNewRoom : nil,
                        manage: { managingBots = true }
                    )
                    .pullProbe(!hasBiny, scroll: searchCollapse) { pulled(to: $0) }
                }
                ForEach(shownBotsList) { bot in
                    hubPiece(inCards: inCards, last: rooms.isEmpty && bot.id == shownBotsList.last?.id) { botRow(bot) }
                }
                if !rooms.isEmpty {
                    hubPiece(inCards: inCards, last: shownRoomsList.isEmpty) {
                        BotsSidebarHeader(
                            title: String(localized: "Rooms"),
                            count: rooms.count,
                            open: roomsUnfolded,
                            toggle: { setBotsOpen(.rooms, !roomsUnfolded) },
                            newRoom: canCreateRoom ? openNewRoom : nil
                        )
                    }
                    ForEach(shownRoomsList) { room in
                        hubPiece(inCards: inCards, last: room.id == shownRoomsList.last?.id) { roomRow(room) }
                    }
                }
            }
        }
        if inCards {
            Section { pieces }.topHubSection(trailingSafe: rail ? railInset : 0)
        } else {
            pieces
        }
    }

    private func hubPiece<C: View>(inCards: Bool, first: Bool = false, last: Bool = false,
                                   @ViewBuilder content: () -> C) -> some View {
        let side = pageChatInsets.leading
        // Among the cards the list's top margin and the gap between
        // sections give the top and bottom, and the section itself reaches
        // past the cards for the picked row's highlight (topHubSection).
        let reach = TopHubStyle.sectionsWiden ? TopHubStyle.highlightOutset : 0
        return content()
            .environment(\.topHubHighlightOutset, inCards ? reach : TopHubStyle.highlightOutset)
            .listRowInsets(inCards ? EdgeInsets(top: 0, leading: reach, bottom: 0, trailing: reach)
                           : EdgeInsets(top: first ? Self.firstCardGap : 0, leading: side, bottom: last ? 10 : 0, trailing: side))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }

    /// A row in a card opens its chat the way a chat row does: picked
    /// beside the list, pushed over it on a phone.
    private func openFromCard(_ id: String) {
        if usesSplit || Self.folds {
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) { selection.wrappedValue = id }
        } else if path.last != id {
            path.append(id)
        }
    }

    /// A bot: its face and name, Biny marked main; a tap opens its 1:1
    /// chat (hers is her conversation), made on the Mac the first time.
    private func botRow(_ bot: BotProfile) -> some View {
        let dm = bot.dmThreadId
        let speaking = dm.map { app.bots.speakingBot(for: $0) != nil || app.generatingIds.contains($0) } ?? false
        let target: String? = bot.isDefault && personalEntryShown ? PersonalRoute.home : bot.isDefault && personalHomeShown ? nil : dm
        let picked = usesSplit && target != nil && path.first == target
        return BotsSidebarCardRow(picked: picked, action: {
            if let target { openFromCard(target) } else { openBotChat(bot) }
        }) {
            BotAvatarCircle(avatar: bot.avatar, fallback: bot.slug, colorHex: bot.color, size: 26, mood: app.botMood(bot))
            Text(bot.name)
                .font(.callout.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            if bot.isDefault { BotsSidebarTag(text: "main") }
            Spacer(minLength: 8)
            if speaking {
                BotActivityDot()
            }
        }
        .accessibilityLabel(Text(bot.name))
        .accessibilityValue(bot.isDefault ? Text("main") : Text(verbatim: ""))
        .contextMenu {
            if app.status.isOnline {
                BotChatsMenu(bot: bot, binyPast: bot.isDefault ? personalPast : []) { botsError = $0 }
                Button { newRoom = NewRoomRequest(botId: bot.id) } label: {
                    Label(String(format: String(localized: "New Room with @%@"), bot.slug), systemImage: "number")
                }
            }
            Button { managingBots = true } label: { Label("Manage Bots", systemImage: "person.2") }
        }
        // Biny's past conversations, for her menu: her own card asks for
        // them where it shows (personalEntry).
        .task(id: bot.isDefault && app.status.isOnline ? dm : nil) {
            guard bot.isDefault, app.status.isOnline, let api = app.api else { return }
            if let list = try? await api.personalPast() { personalPast = list }
        }
    }

    /// A room: its soft `#` badge, name, live pulse if speaking, and member faces.
    private func roomRow(_ room: BotRoom) -> some View {
        let picked = usesSplit && path.first == room.threadId
        let working = app.generatingIds.contains(room.threadId)
        return BotsSidebarCardRow(picked: picked, action: { openFromCard(room.threadId) }) {
            RoomHashBadge()
            Text(room.title)
                .font(.callout.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Spacer(minLength: 8)
            if working { BotActivityDot() }
            BotsSidebarFaces(members: room.members)
        }
        .accessibilityLabel(Text(room.title))
        .accessibilityValue(room.members.count == 1 ? Text("1 bot") : Text(String(format: String(localized: "%lld bots"), room.members.count)))
    }

    /// Biny's row on a phone whose home is her conversation goes home; a
    /// bot with no 1:1 chat yet gets one from the Mac, then opens it.
    private func openBotChat(_ bot: BotProfile) {
        if bot.isDefault, personalHomeShown { return openPersonal() }
        if let dm = bot.dmThreadId { app.requestedThreadId = dm; return }
        guard let api = app.api else { return }
        Task {
            do {
                let tid = try await api.openBotDM(bot.id)
                await app.bots.refresh(api)
                app.requestedThreadId = tid
            } catch {
                botsError = error.localizedDescription
            }
        }
    }

    @ViewBuilder
    private var laterSection: some View {
        let later = later
        // Worked out with the list (listSections): this ran over every chat
        // on each render, a push included (postmortem/374).
        let shown = listSections.laterShown
        if !shown.isEmpty {
            Text("Later")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
                .padding(.top, 16)
                .listRowInsets(Self.chatInsets)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            let firstLaterId = shown.first?.id
            ForEach(shown) { t in
                row(t, showProject: true, laterUntil: later[t.id], topSeparator: t.id != firstLaterId)
            }
        }
    }
}

extension ThreadsView {
    /// A group card's title row.
    fileprivate static let rowInsets = EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter)
    /// Chat rows: a touch tighter than the system cell, so a title line
    /// sits close over its first chat instead of floating between groups.
    fileprivate static let chatInsets = EdgeInsets(top: 9, leading: Theme.Spacing.gutter, bottom: 9, trailing: Theme.Spacing.gutter)
    /// The sidebar list keeps only `sidebarMargin` of its own on each
    /// side (threadsListStyle), so with these the text, and Biny's card,
    /// start on the gutter the layout switch and the search field use.
    fileprivate static let sidebarChatInsets = EdgeInsets(top: 9, leading: Theme.Spacing.gutter - sidebarMargin, bottom: 9,
                                                           trailing: Theme.Spacing.gutter - sidebarMargin)
    static let sidebarMargin: CGFloat = 8
    /// From the layout switch to the card on top of the list, the same in
    /// every layout: the card stays put when the list under it is swapped.
    static let firstCardGap: CGFloat = 10
    /// A chat row's insets on the page or in the sidebar.
    fileprivate var pageChatInsets: EdgeInsets { split && !showsGroups ? Self.sidebarChatInsets : Self.chatInsets }

    /// Chats inside a group card start under the group's title, past its
    /// glyph, so the card reads as one place with its chats in it.
    fileprivate static let cardChatInsets = EdgeInsets(top: 9, leading: Theme.Spacing.gutter + GroupHeader.iconColumn + GroupHeader.iconSpacing,
                                                        bottom: 9, trailing: Theme.Spacing.gutter)

    /// On an iPad a plain row that the list selects by its tag. A
    /// NavigationLink there is a navigation too, and iPadOS answers every
    /// tap on one with the split view's column transition: the whole
    /// sidebar shrinks and grows back.
    @ViewBuilder
    private func rowLink<Label: View>(_ id: String, @ViewBuilder label: () -> Label) -> some View {
        if Self.folds {
            // A Duo's list moves between the split view's sidebar and the
            // half-open arrangement, and the system draws a picked row
            // differently in each. Like herdr's list, the row is a button
            // and the highlight is drawn here, the same in both.
            Button {
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) { selection.wrappedValue = id }
            } label: {
                label().frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
        } else if usesSplit {
            label()
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .tag(id)
        } else {
            NavigationLink(value: id, label: label)
        }
    }

    /// Biny's row, first on the list.
    @ViewBuilder
    fileprivate func personalHubRow(inCards: Bool, last: Bool) -> some View {
        let id = PersonalThread.stored(for: app.pairing?.id)
        let picked = path.first == PersonalRoute.home
        hubPiece(inCards: inCards, first: true, last: last) {
            rowLink(PersonalRoute.home) {
                PersonalEntryRow(model: id.map { app.threadModel(for: $0) },
                                 thread: id.flatMap { id in app.threads.first { $0.id == id } },
                                 picked: picked,
                                 workingOverride: id.map { app.subagentWorkingIds.contains($0) || app.workingLeadIds.contains($0) } ?? false)
                    .pullProbe(true, scroll: searchCollapse) { pulled(to: $0) }
            }
            .accessibilityLabel("Biny, your conversation")
            // Held, her chat's menu, as her card's on the desktop (X: @iamforu_).
            .contextMenu { PersonalChatMenu(threadId: id, past: personalPast) }
            .task(id: app.status.isOnline ? id : nil) {
                guard app.status.isOnline, let api = app.api else { return }
                if let list = try? await api.personalPast() { personalPast = list }
            }
        }
    }

    /// The list's last row: the background sessions, one tap away. Quiet
    /// on purpose: secondary text, a count, a chevron.
    @ViewBuilder
    fileprivate func sessionsEntry(count: Int) -> some View {
        footerEntry(PersonalRoute.sessions, title: "Background sessions", systemImage: "clock.arrow.circlepath", count: count,
                    hint: "Chats Biny started for background tasks")
    }

    /// Under everything: deleted chats, kept on the Mac for 30 days.
    fileprivate var trashEntry: some View {
        footerEntry(PersonalRoute.trash, title: "Recently Deleted", systemImage: "trash", count: nil, hint: nil)
    }

    /// A quiet row at the foot of the list that opens a page of its own.
    @ViewBuilder
    private func footerEntry(_ id: String, title: LocalizedStringKey, systemImage: String, count: Int?, hint: LocalizedStringKey?) -> some View {
        let inCard = showsGroups
        let row = rowLink(id) {
            HStack(spacing: 10) {
                Image(systemName: systemImage)
                    .font(.subheadline.weight(.medium))
                    .frame(width: GroupHeader.iconColumn)
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
                Spacer(minLength: 8)
                if let count {
                    Text(count, format: .number)
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(Theme.Text.tertiary)
                }
                // On a phone the row is a NavigationLink, which draws its
                // own chevron; a second one here would sit beside it.
                if usesSplit {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                }
            }
            .foregroundStyle(Theme.Text.secondary)
            .padding(.vertical, inCard ? 12 : 13)
        }
        .overlay(alignment: .top) {
            if !inCard && !duoSidebar(false) && !split {
                Rectangle()
                    .fill(Theme.Palette.line2.opacity(0.65))
                    .frame(height: 0.5)
            }
        }
        .accessibilityLabel(Text(title))
        .accessibilityValue(count.map { Text("\($0) chats") } ?? Text(verbatim: ""))
        .accessibilityHint(hint.map { Text($0) } ?? Text(verbatim: ""))
        .listRowInsets(inCard ? Self.rowInsets : EdgeInsets(top: 0, leading: pageChatInsets.leading, bottom: 0, trailing: pageChatInsets.trailing))
        .listRowSeparator(.hidden)
        .listRowBackground(rowBackground(id: id, inCard: inCard, highlightCardWhenPicked: true))
        if inCard { Section { row } } else { row }
    }

    /// `inCard`: the row sits in a group card (Projects layout) rather than
    /// on the page.
    @ViewBuilder
    /// A chat's row, behind a cell that is built again only when what it
    /// shows changes. The list's ForEach runs its closure for every chat
    /// each time this view renders, a push or a pop included, and each
    /// built the whole row (its menu, swipe actions, link) for every one of
    /// ~2000 chats before the page could move (postmortem/374). What the
    /// row reads from the model it tracks itself; what it reads from this
    /// view's state is in the key.
    ///
    /// The list reads a row's insets, separator, swipe actions and
    /// background from outside the cell: put inside `.equatable()` the
    /// list never sees them, and every chat row came out on the system's
    /// own cell colour, black in dark mode, with no swipe actions
    /// (postmortem/375).
    fileprivate func row(_ t: ChatThread, showProject: Bool, probe: Bool = false, inCard: Bool = false, laterUntil: Date? = nil, unread: Bool = false, depth: Int = 0, kids: Int = 0, waiting: ThreadWaitingKind? = nil, topSeparator: Bool = true) -> some View {
        let showSeparator = inCard || (topSeparator && !probe && !duoSidebar(inCard) && !split)
        let key = ThreadListCellKey(
            thread: t, showProject: showProject, probe: probe, topProbed: probe && topProbed, inCard: inCard, showSeparator: showSeparator, laterUntil: laterUntil,
            unread: unread, depth: depth, kids: kids, kidsFolded: kids > 0 && leadFolded(t.id), waiting: waiting, picked: path.first == t.id,
            picking: picking.map { $0.contains(t.id) }, layout: layout, later: later[t.id] != nil,
            split: split, showsGroups: showsGroups)
        let baseInsets = inCard ? Self.cardChatInsets : pageChatInsets
        let insets = EdgeInsets(
            top: 0,
            leading: baseInsets.leading + CGFloat(min(depth, 3)) * 16,
            bottom: 0,
            trailing: baseInsets.trailing
        )
        return ThreadListCell(key: key) {
            rowContent(t, showProject: showProject, probe: probe, inCard: inCard, showSeparator: showSeparator, laterUntil: laterUntil, unread: unread, waiting: waiting, kids: kids)
        }
        .equatable()
        .listRowInsets(insets)
        // Draw our own inset hairline so UIKit's separator never bleeds past
        // the trailing gutter (especially into an iPhone Duo's right rail).
        .listRowSeparator(.hidden)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(role: .destructive) { delete(t) } label: { Label("Delete", systemImage: "trash") }
            if !key.later {
                Button {
                    Haptics.selection()
                    snoozing = t
                } label: { Label("Later", systemImage: "clock") }
                .tint(Theme.Swipe.neutral)
            } else {
                Button {
                    setLater(t, nil)
                } label: { Label("Back to List", systemImage: "arrow.uturn.backward") }
                .tint(Theme.Swipe.neutral)
            }
        }
        .swipeActions(edge: .leading) {
            if unread {
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { app.markReplySeen(t.id) }
                } label: { Label("Mark as Read", systemImage: "checkmark.message") }
                .tint(Theme.Swipe.neutral)
            }
            Button {
                Haptics.selection()
                Task { await app.toggleFavorite(t) }
            } label: { Label(app.isFavorited(t) ? "Unfavorite" : "Favorite", systemImage: app.isFavorited(t) ? "star.slash" : "star") }
            .tint(Theme.Swipe.pin)
        }
        // In an iPad's sidebar the system draws the picked row's highlight.
        // `picked` from the key: reading `path` here made every row depend on it.
        .listRowBackground(rowBackground(id: t.id, inCard: inCard, highlightCardWhenPicked: false, picked: key.picked))
    }

    @ViewBuilder
    private func rowContent(_ t: ChatThread, showProject: Bool, probe: Bool, inCard: Bool, showSeparator: Bool, laterUntil: Date?, unread: Bool, waiting: ThreadWaitingKind?, kids: Int = 0) -> some View {
        let rowWaiting = waiting ?? app.waitingKind(for: t.id)
        pickOrLink(t.id) {
            HStack(spacing: 8) {
                ThreadRow(thread: t, project: showProject ? app.workspace(for: t)?.displayName : nil, favoritePending: app.pendingFavorites[t.id], laterUntil: laterUntil, unread: unread, drafts: true, working: app.isThreadWorking(t), waiting: rowWaiting)
                if kids > 0 && picking == nil {
                    LeadFoldToggle(kids: kids, folded: leadFolded(t.id)) {
                        withAnimation(Motion.snappy) { leadFlips[t.id] = !leadFolded(t.id) }
                    }
                }
            }
            .padding(.vertical, 10)
            .pullProbe(probe && !topProbed, scroll: searchCollapse) { pulled(to: $0) }
        }
        .overlay(alignment: .top) {
            if showSeparator {
                Rectangle()
                    .fill(Theme.Palette.line2.opacity(0.65))
                    .frame(height: 0.5)
            }
        }
        .contextMenu {
            Button { rename.begin(t.id, title: t.title) } label: { Label("Rename", systemImage: "pencil") }
                .disabled(!app.status.isOnline)
            if unread {
                Button { withAnimation(Motion.snappy) { app.markReplySeen(t.id) } } label: { Label("Mark as Read", systemImage: "checkmark.message") }
            }
            Button { copyReference(t) } label: { Label("Copy Reference", systemImage: "at") }
            if layout == .gtd {
                Menu {
                    ForEach(ThreadGrouping.gtdStatuses, id: \.id) { st in
                        Button {
                            Haptics.selection()
                            Task { await app.setThreadStatus(t.id, to: st.id) }
                        } label: {
                            if t.gtdStatus == st.id {
                                Label(st.title, systemImage: "checkmark")
                            } else {
                                Label(st.title, systemImage: st.symbol)
                            }
                        }
                        .disabled(st.id == "archived" && (t.isGenerating || app.hasActiveSubagent(t.id)))
                    }
                } label: {
                    Label("Set Status", systemImage: "checklist")
                }
                .disabled(!app.status.isOnline)
            } else if t.isArchived {
                Button { Task { await app.unarchiveThread(t.id) } } label: { Label("Unarchive", systemImage: "tray") }
                    .disabled(!app.status.isOnline)
            } else if !t.isGenerating && !app.hasActiveSubagent(t.id) {
                Button { Task { await app.archiveThread(t.id) } } label: { Label("Archive", systemImage: "archivebox") }
                    .disabled(!app.status.isOnline)
            }
            Button { Task { await app.toggleFavorite(t) } } label: {
                Label(app.isFavorited(t) ? "Unfavorite" : "Favorite", systemImage: app.isFavorited(t) ? "star.slash" : "star")
            }
            if picking == nil {
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { picking = [t.id] }
                } label: { Label("Select", systemImage: "checkmark.circle") }
            }
            Button(role: .destructive) { delete(t) } label: { Label("Delete", systemImage: "trash") }
        }
    }

    /// Under a group's chats: unfold the rest, or fold back to the recent five.
    /// Which projects the Projects layout shows: a tick per project, as
    /// the desktop sidebar's footer filter (Discord: EC).
    @ViewBuilder
    private var projectScopeItems: some View {
        let scope = projectScope
        Button { projectScopeRaw = ""; spaceRaw = "" } label: {
            if scope.isEmpty && currentSpace == nil { Label("All Projects", systemImage: "checkmark") } else { Text("All Projects") }
        }
        Divider()
        ForEach(projects) { ws in
            Toggle(isOn: Binding(get: { scope.contains(ws.id) }, set: { _ in toggleProjectScope(ws.id) })) {
                Text(ws.displayName)
            }
            // Several projects ticked in one go: the menu stays (Discord: jym).
            .menuActionDismissBehavior(.disabled)
        }
        Toggle(isOn: Binding(get: { scope.contains(ThreadGrouping.uncategorized) }, set: { _ in toggleProjectScope(ThreadGrouping.uncategorized) })) {
            Text("No project")
        }
        .menuActionDismissBehavior(.disabled)
    }

    /// The filter and the order, beside or inside the layout tabs.
    private func projectScopeMenu(segment: CGFloat?) -> some View {
        let scope = projectScope
        return Menu {
            projectScopeItems
            Divider()
            ChatSortPicker(layout: .projects)
        } label: {
            if let segment {
                Image(systemName: scope.isEmpty ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(scope.isEmpty ? Theme.Text.secondary : Theme.accent)
                    .padding(.trailing, Self.segmentGlyphInset)
                    .padding(.bottom, 6)
                    .frame(width: segment, height: max(30, layoutBarHeight), alignment: .trailing)
                    .contentShape(Rectangle())
            } else {
                Image(systemName: scope.isEmpty ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                    .font(.title3)
                    .foregroundStyle(scope.isEmpty ? Theme.Text.secondary : Theme.accent)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
        }
        .accessibilityLabel(Text("Show Projects"))
        .accessibilityIdentifier("threadsProjectScope")
    }

    /// The switch answers at once; the list follows when the thumb lands.
    private var layoutSelection: Binding<ThreadsLayout> {
        Binding(get: { layoutPick ?? layout }, set: { new in
            guard new != (layoutPick ?? layout) else { return }
            Haptics.selection()
            layoutPick = new
            layoutCommit?.cancel()
            layoutCommit = Task { @MainActor in
                try? await Task.sleep(for: Self.layoutThumbTravel)
                guard !Task.isCancelled else { return }
                layout = new
                layoutPick = nil
            }
        })
    }

    /// The glyph's gap to the Projects segment's end.
    private static let segmentGlyphInset: CGFloat = 9
    /// How much of the Projects segment's end opens the menu: the glyph
    /// and its inset, padded out to a fingertip.
    private static let segmentGlyphHit: CGFloat = 44

    /// Whether the Projects segment has room for the glyph beside its
    /// title, at this text size; else the menu stays beside the switch.
    private var scopeFitsInSegment: Bool {
        guard layoutBarWidth > 0 else { return false }
        let glyph = UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 16)
        return scopeGlyphRoom >= Self.segmentGlyphInset + glyph + 4
    }

    /// The room between the Projects title's end and its segment's end.
    private var scopeGlyphRoom: CGFloat {
        let font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: 14, weight: .semibold))
        let title = (ThreadsLayout.projects.label as NSString).size(withAttributes: [.font: font]).width
        return (layoutBarWidth / 3 - title) / 2
    }

    /// The Mac's workspaces, All first, in a strip that scrolls sideways:
    /// a tap keeps the list to that workspace's projects.
    private var spaceStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 18) {
                    spaceTab(id: "", title: String(localized: "All"))
                    ForEach(app.settings.spaces) { sp in
                        spaceTab(id: sp.id, title: sp.name.isEmpty ? String(localized: "Workspace") : sp.name)
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
            }
            .scrollClipDisabled()
            .onAppear { if currentSpace != nil { proxy.scrollTo(spaceRaw, anchor: .center) } }
            .onChange(of: spaceRaw) { _, id in withAnimation(Motion.snappy) { proxy.scrollTo(id, anchor: .center) } }
        }
        .frame(height: 30)
        .padding(.bottom, 6)
        .accessibilityIdentifier("threadsSpaces")
    }

    private func spaceTab(id: String, title: String) -> some View {
        let on = (currentSpace?.id ?? "") == id
        return Button {
            guard !on else { return }
            Haptics.selection()
            withAnimation(Motion.snappy) {
                spaceRaw = id
                // A workspace replaces any one-off pick from the menu, as on the desktop.
                projectScopeRaw = ""
            }
        } label: {
            Text(title)
                .font(.subheadline.weight(on ? .semibold : .regular))
                .foregroundStyle(on ? Theme.Text.primary : Theme.Text.secondary)
                .lineLimit(1)
                .padding(.vertical, 5)
                .overlay(alignment: .bottom) {
                    if on {
                        Capsule().fill(Theme.Text.primary).frame(height: 2)
                            .matchedGeometryEffect(id: "spaceMark", in: spaceMark)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(id)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func toggleProjectScope(_ id: String) {
        Haptics.selection()
        // A one-off pick steps out of the workspace, as on the desktop.
        spaceRaw = ""
        var s = projectScope
        if s.contains(id) { s.remove(id) } else { s.insert(id) }
        // Only ids still on this computer; picking every one is All.
        let known = Set(projects.map(\.id) + [ThreadGrouping.uncategorized])
        s.formIntersection(known)
        if s == known { s = [] }
        withAnimation(Motion.snappy) { projectScopeRaw = s.sorted().joined(separator: ",") }
    }

    /// A project's chat filters, in its menu (ProjectChatFilter).
    @ViewBuilder
    fileprivate func projectFilterMenu(_ id: String, _ filter: ProjectChatFilter) -> some View {
        Menu {
            projectFilterToggle(id, filter, .unrenamed, "Not Renamed", "pencil.slash")
            projectFilterToggle(id, filter, .waiting, "Waiting for Me", "clock")
            projectFilterToggle(id, filter, .unread, "Unread Replies", "envelope.badge")
            if !filter.isEmpty {
                Button { setProjectFilter(id, []) } label: { Label("Show All Chats", systemImage: "line.3.horizontal.decrease.circle") }
            }
        } label: {
            Label("Filter Chats", systemImage: "line.3.horizontal.decrease.circle")
        }
    }

    fileprivate func projectFilterToggle(_ id: String, _ filter: ProjectChatFilter, _ bit: ProjectChatFilter, _ title: LocalizedStringKey, _ symbol: String) -> some View {
        Toggle(isOn: Binding(get: { filter.contains(bit) }, set: { _ in toggleProjectFilter(id, bit) })) {
            Label(title, systemImage: symbol)
        }
    }

    fileprivate func toggleProjectFilter(_ id: String, _ bit: ProjectChatFilter) {
        var f = ProjectChatFilter.decode(projectFiltersRaw)[id] ?? []
        f.formSymmetricDifference(bit)
        setProjectFilter(id, f)
    }

    fileprivate func setProjectFilter(_ id: String, _ f: ProjectChatFilter) {
        var all = ProjectChatFilter.decode(projectFiltersRaw)
        all[id] = f.isEmpty ? nil : f
        let known = Set(app.workspaces.map(\.id))
        withAnimation(Motion.snappy) { projectFiltersRaw = ProjectChatFilter.encode(all.filter { known.contains($0.key) }) }
    }

    /// A filtered project with no chat left: says so, and how back.
    fileprivate func filterEmptyRow(_ id: String) -> some View {
        Button { setProjectFilter(id, []) } label: {
            HStack(spacing: 6) {
                Text("No matching chats")
                    .foregroundStyle(Theme.Text.secondary)
                Spacer(minLength: 8)
                Text("Show All Chats")
                    .foregroundStyle(Theme.accent)
            }
            .font(.footnote)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) {
                Rectangle().fill(Theme.Palette.line2.opacity(0.65)).frame(height: 0.5)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .listRowInsets(EdgeInsets(top: 0, leading: Self.cardChatInsets.leading, bottom: 0, trailing: Self.cardChatInsets.trailing))
        .listRowSeparator(.hidden)
        .listRowBackground(Theme.Surface.card)
    }

    /// nested's rows with the computer's thread groups (ThreadGroupRows.swift),
    /// cut to shown when the list folds to its recent few.
    fileprivate func groupedRows(_ nested: [ThreadGrouping.NestedThread], shown: [ChatThread]?) -> [ThreadGrouping.GroupedRow] {
        let items: [ThreadGrouping.NestedThread]
        if let shown {
            let ids = Set(shown.map(\.id))
            items = nested.filter { ids.contains($0.id) }
        } else {
            items = nested
        }
        return ThreadGrouping.threadGroupRows(items, counts: ThreadGrouping.threadGroupCounts(nested),
                                              isCollapsed: { collapsed.contains(ThreadGrouping.threadGroupKey($0)) && !searching },
                                              openId: path.first)
    }

    @ViewBuilder
    fileprivate func groupedRow(_ r: ThreadGrouping.GroupedRow, showProject: Bool, inCard: Bool, kidsById: [String: Int], probeId: String? = nil, topSeparator: Bool = true) -> some View {
        switch r {
        case let .header(g, count, isCollapsed):
            threadGroupRow(g, count: count, collapsed: isCollapsed, inCard: inCard)
        case let .thread(n, indent):
            row(n.thread, showProject: showProject, probe: n.id == probeId, inCard: inCard, depth: n.depth + indent,
                kids: inCard ? kidsById[n.id] ?? 0 : n.kids, topSeparator: topSeparator)
        }
    }

    /// A thread group's heading in a list: its name and count, tapped to
    /// fold its chats (the desktop sidebar's group row).
    fileprivate func threadGroupRow(_ g: ThreadGroup, count: Int, collapsed isCollapsed: Bool, inCard: Bool) -> some View {
        let key = ThreadGrouping.threadGroupKey(g.id)
        return Button { setCollapsed(key, !isCollapsed) } label: {
            HStack(spacing: 8) {
                Image(systemName: isCollapsed ? "folder" : "folder.fill")
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 18)
                Text(g.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text(count, format: .number)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .rotationEffect(.degrees(isCollapsed ? 0 : 90))
                    .frame(width: 14)
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")
        .listRowInsets(inCard ? Self.cardChatInsets : pageChatInsets)
        .listRowSeparator(.hidden)
        .listRowBackground(rowBackground(id: key, inCard: inCard, highlightCardWhenPicked: false, picked: false))
    }

    fileprivate func moreRow(_ id: String, hidden: Int, revealed: Bool) -> some View {
        Button { toggleRevealed(id) } label: {
            HStack(spacing: 6) {
                Image(systemName: revealed ? "chevron.up" : "chevron.down")
                    .font(.caption2.weight(.semibold))
                Text(revealed ? "Show recent only" : "Show all · \(hidden) more")
                    .font(.footnote)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.Text.secondary)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) {
                Rectangle().fill(Theme.Palette.line2.opacity(0.65)).frame(height: 0.5)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .listRowInsets(EdgeInsets(top: 0, leading: Self.cardChatInsets.leading, bottom: 0, trailing: Self.cardChatInsets.trailing))
        .listRowSeparator(.hidden)
        .listRowBackground(Theme.Surface.card)
    }

    /// A Duo opened out (flat or half open): the list beside the page.
    private func duoSidebar(_ inCard: Bool) -> Bool { Self.folds && split && !inCard }


    private func rowBackground(id: String, inCard: Bool, highlightCardWhenPicked: Bool, picked: Bool? = nil) -> ThreadListRowBackground? {
        if !inCard && !duoSidebar(inCard) && split {
            return nil
        }
        let picked = picked ?? (path.first == id)
        return ThreadListRowBackground(
            inCard: inCard,
            cardPicked: highlightCardWhenPicked && picked,
            duoSidebar: duoSidebar(inCard),
            duoPicked: picked
        )
    }

}

/// On a Lead's row: how many chats it holds, and a chevron that folds them
/// under it or lets them out (the desktop sidebar's fold, lead_nest.go).
/// Down while folded, up while open.
private struct LeadFoldToggle: View {
    let kids: Int
    let folded: Bool
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            HStack(spacing: 4) {
                Text(kids, format: .number)
                    .font(.footnote.monospacedDigit())
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .rotationEffect(.degrees(folded ? 0 : 180))
            }
            .foregroundStyle(Theme.Text.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(Color(uiColor: .tertiarySystemFill)))
            .contentShape(Capsule())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(folded ? Text("Show its threads") : Text("Hide its threads"))
        .accessibilityIdentifier("threads.leadFold")
    }
}

/// What a chat's row shows that is not read from the model (`ThreadsView.row`).
private struct ThreadListCellKey: Equatable, Sendable {
    let thread: ChatThread
    let showProject: Bool
    let probe: Bool
    let topProbed: Bool
    let inCard: Bool
    let showSeparator: Bool
    let laterUntil: Date?
    let unread: Bool
    let depth: Int
    /// How many chats nest under it (a Lead), and whether they are folded.
    let kids: Int
    let kidsFolded: Bool
    let waiting: ThreadWaitingKind?
    /// The open page is this chat.
    let picked: Bool
    /// Select mode: whether this one is ticked; nil out of it.
    let picking: Bool?
    let layout: ThreadsLayout
    let later: Bool
    let split: Bool
    let showsGroups: Bool
}

/// A row rebuilt only when its key changes, or what it read from the
/// model does (its body tracks that itself).
private struct ThreadListCell<Content: View>: View, Equatable {
    let key: ThreadListCellKey
    @ViewBuilder let content: () -> Content

    nonisolated static func == (a: Self, b: Self) -> Bool { a.key == b.key }

    var body: some View { content() }
}

private struct ThreadListRowBackground: View {
    let inCard: Bool
    let cardPicked: Bool
    let duoSidebar: Bool
    let duoPicked: Bool

    var body: some View {
        if inCard {
            cardPicked ? Theme.Palette.pillHover : Theme.Surface.card
        } else if duoSidebar {
            if duoPicked {
                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.Surface.composer)
            } else {
                Color.clear
            }
        } else {
            Color.clear
        }
    }
}

private extension View {
    /// Reports where this row sits on screen, for pull detection. Only
    /// the first row probes; the rest resolve to a constant. Global
    /// coordinates, because the chrome above the list is measured in the
    /// same space and a named space does not reach into a safe-area inset.
    func pullProbe(_ enabled: Bool, scroll: BandCollapse, _ report: @escaping (CGFloat) -> Void) -> some View {
        onGeometryChange(for: CGFloat.self) { enabled ? $0.frame(in: .global).minY : 0 } action: { if enabled { report($0) } }
            // The list's scroll view, for the search field's room at its
            // top (BandCollapse).
            .background { if enabled { ScrollViewFinder { if scroll.scrollView !== $0 { scroll.scrollView = $0 } } } }
    }

    /// Recents is one plain list on the page; Projects is a stack of
    /// cards. Switching the layout swaps the list.
    @ViewBuilder
    func threadsListStyle(grouped: Bool, sidebar: Bool, trailingSafe: CGFloat = 0) -> some View {
        if sidebar && !grouped {
            // The sidebar style's own margins put the rows a gutter inside
            // the search field and the layout switch; a thin one is left
            // for the picked row's highlight.
            listStyle(.sidebar).contentMargins(.horizontal, ThreadsView.sidebarMargin, for: .scrollContent)
        } else if grouped {
            listStyle(.insetGrouped).listSectionSpacing(GroupHeader.cardGap)
                // The grouped style's own top inset would leave a header's
                // worth of empty band under the layout switch. The same gap
                // as Recents gives its first card: at 6 to its 10, the card
                // on top moved up and down with every switch of the layout.
                .contentMargins(.top, ThreadsView.firstCardGap, for: .scrollContent)
                // …and its own side margins (20 on most phones) put the
                // cards inside Recents' (the gutter): switching the layout
                // moved every card sideways (Discord: yetone, "太可怕了").
                // These margins count from the list's edge, not its safe
                // area: beside a Duo's rail the cards ran on under the rail
                // and came out cut off flat at its edge, their rows' lines
                // running into it (Discord: yetone, "被裁了"). There the
                // right margin takes the rail in.
                .contentMargins(.leading, Theme.Spacing.gutter, for: .scrollContent)
                .contentMargins(.trailing, Theme.Spacing.gutter + trailingSafe, for: .scrollContent)
        } else {
            listStyle(.plain).listSectionSpacing(0)
        }
    }
}

/// A group card's title row: a glyph, the name, how many chats it holds,
/// and a disclosure.
struct GroupHeader: View {
    let title: String
    let symbol: String
    var tint: Color = Theme.accent
    let count: Int?
    /// nil = not collapsible.
    let collapsed: Bool?

    static let iconColumn: CGFloat = 22
    static let iconSpacing: CGFloat = 10
    /// Between one card and the next.
    static let cardGap: CGFloat = 12

    var body: some View {
        HStack(spacing: GroupHeader.iconSpacing) {
            Image(systemName: symbol)
                .font(.body)
                .foregroundStyle(tint)
                .frame(width: GroupHeader.iconColumn)
            Text(title)
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Spacer(minLength: 8)
            HStack(spacing: 6) {
                if let count {
                    Text(count, format: .number)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.Text.tertiary)
                }
                if let collapsed {
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                        .rotationEffect(.degrees(collapsed ? 0 : 90))
                        .frame(width: 14)
                }
            }
        }
        .padding(.vertical, 12)
        .contentShape(Rectangle())
        .textCase(nil)
    }
}

struct ThreadRow: View {
    let thread: ChatThread
    var project: String? = nil
    /// A favorite change the Mac hasn't confirmed: the state asked for.
    var favoritePending: Bool? = nil
    /// Put off until then: dimmed, the time on the right.
    var laterUntil: Date? = nil
    /// Under New Replies: the title set bold, a dot on the right.
    var unread = false
    /// Show a pen while this chat holds an unsent message (information scent).
    var drafts = false
    /// Working state override (includes active subagents or working Lead children).
    var working: Bool? = nil
    /// Pending tool approval or user question waiting on the user.
    var waiting: ThreadWaitingKind? = nil

    private var isWorking: Bool { working ?? thread.isGenerating }
    /// Read here, not handed in: a draft then builds its own row again, not
    /// the list.
    private var hasDraft: Bool { drafts && ComposerDrafts.hasDraft(thread.id, mac: MacScope.current) }
    private var hasSecondaryLine: Bool { project != nil || waiting != nil || hasDraft }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .center, spacing: 8) {
                HStack(spacing: 5) {
                    // Outlined while the change is on its way, filled once the Mac has it.
                    if favoritePending != nil {
                        Image(systemName: "star").font(.caption2).foregroundStyle(Theme.Personal.amber)
                    } else if thread.isFavorited {
                        Image(systemName: "star.fill").font(.caption2).foregroundStyle(Theme.Personal.amber)
                    }
                    Text(thread.displayTitle)
                        .font(.callout.weight((unread || waiting != nil) ? .semibold : .medium))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                HStack(spacing: 5) {
                    if let laterUntil {
                        Image(systemName: "clock")
                            .font(.caption2.weight(.semibold))
                        Text(LaterChoice.when(laterUntil))
                            .font(.caption)
                    } else if waiting == nil && isWorking {
                        BotActivityDot()
                        Text("Working…")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.Personal.teal)
                    } else if waiting == nil {
                        Text(thread.updatedAt, format: .relative(presentation: .named))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    if waiting != nil {
                        Circle()
                            .fill(Theme.Status.waiting)
                            .frame(width: 8, height: 8)
                            .accessibilityLabel(waiting == .approval ? "Needs approval" : "Waiting for answer")
                    } else if unread {
                        Circle()
                            .fill(Theme.Personal.blue)
                            .frame(width: 8, height: 8)
                            .accessibilityLabel("Unread")
                    }
                }
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
                .layoutPriority(1)
            }
            if hasSecondaryLine {
                HStack(spacing: 5) {
                    if let waiting {
                        Image(systemName: waiting == .approval ? "hand.raised.fill" : "questionmark.circle.fill")
                            .font(.caption2)
                            .foregroundStyle(Theme.Status.waiting)
                        Text(waiting == .approval ? "Needs approval" : "Waiting for answer")
                            .foregroundStyle(Theme.Status.waiting)
                        if project != nil || hasDraft {
                            Text("·").foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                    if let project {
                        Text(project).lineLimit(1).layoutPriority(1)
                        if hasDraft {
                            Text("·").foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                    if hasDraft {
                        HStack(spacing: 3) {
                            Image(systemName: "pencil").font(.caption2)
                            Text("Draft")
                        }
                        .foregroundStyle(Theme.Text.secondary)
                    }
                }
                .font(.caption)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
            }
        }
        .opacity(laterUntil == nil ? 1 : 0.55)
        .padding(.vertical, 1)
    }
}

struct ThreadRowSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            RoundedRectangle(cornerRadius: 4).fill(Theme.Surface.code).frame(width: 200, height: 14)
            RoundedRectangle(cornerRadius: 4).fill(Theme.Surface.code).frame(width: 90, height: 11)
        }
        .padding(.vertical, 6)
        .redacted(reason: .placeholder)
    }
}

struct GeneratingDot: View {
    var body: some View {
        BreathingDot(color: Theme.accent, size: 7, breathing: true)
    }
}

extension ThreadsView {
    /// `@[title](biny://thread/<id>)`: pasted into a composer (here or on the
    /// Mac) it becomes an @ reference to this chat.
    func copyReference(_ t: ChatThread) {
        let label = ComposerReferences.sanitizeLabel(t.title.isEmpty ? "Untitled" : t.title)
        UIPasteboard.general.string = "@[\(label)](biny://thread/\(t.id))"
        Haptics.selection()
    }
}

/// A grip on the list column's trailing edge: drag it to make the list
/// wider or narrower, double-tap it for the standard width again. Each
/// width under the finger goes to `live`; the last lands in `commit` when
/// the finger lifts (0 for the standard one).
private struct ColumnResizeHandle: View {
    let width: CGFloat
    let range: ClosedRange<CGFloat>
    let live: (CGFloat) -> Void
    let commit: (Double) -> Void
    @State private var start: CGFloat?
    @State private var last: CGFloat?
    /// Down until the drag ends or the system takes the touch away; a
    /// taken touch never reaches `onEnded`.
    @GestureState private var held = false

    var body: some View {
        let dragging = start != nil
        Color.clear
            .frame(width: 14)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .overlay(alignment: .trailing) {
                Capsule()
                    .fill(Theme.Text.secondary.opacity(dragging ? 0.7 : 0.25))
                    .frame(width: dragging ? 4 : 3, height: dragging ? 44 : 32)
                    .padding(.trailing, 3)
                    .animation(Motion.snappy, value: dragging)
            }
            .gesture(
                DragGesture(minimumDistance: 2, coordinateSpace: .global)
                    .updating($held) { _, held, _ in held = true }
                    .onChanged { g in
                        if start == nil {
                            start = width
                            Haptics.selection()
                        }
                        let w = min(max((start ?? width) + g.translation.width, range.lowerBound), range.upperBound).rounded()
                        guard w != last else { return }
                        last = w
                        live(w)
                    }
                    .onEnded { _ in finish() }
            )
            .onChange(of: held) { _, down in if !down { finish() } }
            .onTapGesture(count: 2) {
                Haptics.selection()
                commit(0)
            }
            .accessibilityLabel("Resize list")
            .accessibilityHint("Drag sideways to resize; double-tap for the standard width.")
    }

    private func finish() {
        guard start != nil else { return }
        commit(Double(last ?? width))
        start = nil
        last = nil
    }
}

/// Gives the list column its width on the split view itself, as a share
/// of the window. On iPadOS 26 and later `navigationSplitViewColumnWidth`
/// never reaches the column (it stays at the system's 320), and widths
/// set on the split view are put back to automatic by SwiftUI on its next
/// update, so a drag moved nothing under the finger. The fraction is left
/// alone; set in the gesture's own update and laid out at once, the column
/// moves in the same frame as the finger.
@MainActor
final class SplitColumnWidth {
    weak var split: UISplitViewController? {
        didSet { apply(fraction) }
    }
    private(set) var fraction: CGFloat = 0
    /// The next change moves, rather than jumps (double-tap back to the
    /// standard width).
    var animateNext = false
    /// A finger is moving the edge: the width goes on here frame by frame
    /// and reaches the view's state only when it lifts.
    var live = false
    /// The page beside the list keeps its leading inset while `live` (see
    /// `HeldDetail`).
    let hold = ColumnHold()

    func apply(_ fraction: CGFloat) {
        self.fraction = fraction
        guard let split, fraction > 0, abs(split.preferredPrimaryColumnWidthFraction - fraction) > 0.0001 else { return }
        let set = {
            split.preferredPrimaryColumnWidthFraction = fraction
            split.view.layoutIfNeeded()
        }
        if animateNext {
            animateNext = false
            UIViewPropertyAnimator(duration: 0.25, controlPoint1: CGPoint(x: 0.77, y: 0), controlPoint2: CGPoint(x: 0.175, y: 1), animations: set)
                .startAnimation()
        } else {
            UIView.performWithoutAnimation(set)
        }
    }
}

@Observable
final class ColumnHold {
    /// The page's leading inset, kept while a finger moves the list's edge.
    var inset: CGFloat?
    /// The page's leading inset as it is now: where a hold starts from.
    @ObservationIgnored var leading: CGFloat = 0
}

/// The page beside the list. The split lays it out across the whole
/// window and tells it where the list ends only through its leading
/// safe-area inset, so moving the list's edge changed that inset on every
/// frame. Everything in the page that reads its place (the title, the
/// composer, the rows) wrote it back each time and the chat page was built
/// again about once a frame: on a device the edge fell behind the finger.
/// While a finger is on the edge the page keeps the inset it had (the
/// list slides over it, or uncovers its background), and it's laid out at
/// the new one once, when the finger lifts. Only this view reads `hold`.
private struct HeldDetail<Content: View>: View {
    let hold: ColumnHold
    @ViewBuilder let content: Content

    var body: some View {
        let inset = hold.inset
        content
            .safeAreaPadding(.leading, inset ?? 0)
            .ignoresSafeArea(.container, edges: inset == nil ? [] : .leading)
            .background(Theme.Surface.background.ignoresSafeArea())
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.leading } action: { hold.leading = $0 }
    }
}

/// Hands the split view the list sits in to `column`, once in a window.
private struct SplitViewFinder: UIViewRepresentable {
    let column: SplitColumnWidth

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.isUserInteractionEnabled = false
        v.column = column
        return v
    }

    func updateUIView(_ uiView: Probe, context: Context) { uiView.column = column }

    final class Probe: UIView {
        var column: SplitColumnWidth?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            var r: UIResponder? = self
            while let n = r?.next {
                if let split = n as? UISplitViewController {
                    // Not inside the layout pass that put this view here.
                    DispatchQueue.main.async { [weak self] in self?.column?.split = split }
                    return
                }
                r = n
            }
        }
    }
}

/// The search field floats along the bottom of the list, in reach of the
/// thumb and out of the way of the list's buttons up top. The system's
/// search won't go there in a sidebar (an iPad, an open Duo): it pins it
/// under the bar, so the list keeps a field of its own.
struct ListSearch: ViewModifier {
    @Binding var query: String
    /// The page on top of the stack: a new one means a chat was picked.
    var openPage: String?
    var on = true
    /// Bumped from outside (⌘F) to put the keyboard in the field.
    var focusRequest = 0
    /// Page color faded behind the floating search capsule so scrolling rows
    /// melt cleanly instead of colliding sharply through its glass.
    var fadeColor: Color? = nil
    @FocusState private var focused: Bool
    /// The window's bottom safe-area inset: the home indicator's band.
    @State private var bottomSafe: CGFloat = 0
    @State private var keyboard = false

    /// Under the field: BottomLine's, which the composer beside it keeps too.
    private var gap: CGFloat { BottomLine.gap(homeInset: bottomSafe, keyboard: keyboard) }

    func body(content: Content) -> some View {
        if on { applied(content) } else { content }
    }

    private func applied(_ content: Content) -> some View {
        content
            // A floating or split iPad keyboard (and many third-party ones)
            // has no hide key, so the field needs ways to let go of its own:
            // scrolling the list, the search key, Esc, and the button below.
            .scrollDismissesKeyboard(.immediately)
            // Picking a chat from the results lets go of the field too. Not
            // by a tap gesture on the list: a recognized tap there cancels
            // the touch the list's own row selection waits for, and tapping a
            // chat opened nothing.
            .onChange(of: openPage) { _, _ in if focused { focused = false } }
            .onChange(of: focusRequest) { _, _ in focused = true }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack(spacing: 10) {
                    field
                    if focused {
                        Button {
                            focused = false
                        } label: {
                            Image(systemName: "keyboard.chevron.compact.down")
                                .font(.system(size: 17, weight: .medium))
                                .foregroundStyle(.primary)
                                .frame(width: 44, height: 44)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .floatingChrome(Circle())
                        .accessibilityLabel("Hide Keyboard")
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                }
                .animation(Motion.snappy, value: focused)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, max(0, gap))
                .animation(Motion.snappy, value: gap)
                .background(alignment: .top) {
                    if let fadeColor {
                        ListSearchBottomFade(color: fadeColor)
                    }
                }
            }
            // Sunk into the home indicator's band the way the composer
            // beside it sinks (ChatView, AgentPaneView): the band given up
            // and the part kept given back as safe area, not a negative
            // padding. So a keyboard lifting the page lifts both from one
            // edge and they stay level, and the field's lowest points stay
            // in the safe area, where iOS 26.1+ still hands them taps.
            .safeAreaPadding(.bottom, gap < 0 ? max(0, bottomSafe + gap) : 0)
            .ignoresSafeArea(.container, edges: gap < 0 ? .bottom : [])
            // The list's own geometry says nothing of the band (it scrolls
            // under it): the window tells.
            .background { WindowBottomInset(inset: $bottomSafe) }
            .modifier(KeyboardDocked(docked: $keyboard))
    }

    private var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Search", text: $query)
                .focused($focused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .onSubmit { focused = false }
                .onKeyPress(.escape) {
                    focused = false
                    return .handled
                }
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear Search")
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 44)
        .contentShape(Capsule())
        .onTapGesture { focused = true }
        .floatingChrome(Capsule(), interactive: false)
    }
}

/// The system's search field in the bottom toolbar, the new-chat button
/// beside it.
private struct BottomBarSearch<Compose: View>: ViewModifier {
    let on: Bool
    @Binding var query: String
    let compose: Compose

    func body(content: Content) -> some View {
        if on, #available(iOS 26.0, *) {
            content
                .searchable(text: $query, prompt: Text("Search"))
                .toolbar {
                    DefaultToolbarItem(kind: .search, placement: .bottomBar)
                    ToolbarSpacer(.fixed, placement: .bottomBar)
                    ToolbarItem(placement: .bottomBar) { compose }
                }
        } else {
            content
        }
    }
}

/// Isolated leaf view for the herdr blocked badge so `ThreadsView.body` does
/// not observe herdr snapshot ticks every 1-2s.
private struct HerdrBlockedDot: View {
    @AppEnvironment private var app

    var body: some View {
        if app.anyAgentBlocked {
            Circle().fill(Theme.Status.waiting).frame(width: 7, height: 7).offset(x: 3, y: -2)
        }
    }
}

/// Where a bar at the foot of the window ends: the sidebar's search field
/// (ListSearch) and the composer beside it, a chat's or a herdr chat's,
/// end on this one line, so on an iPad the two columns' bars sit level.
/// Over the home indicator's band a bar would float a full inset plus its
/// margin above the edge, higher than the system's own bottom bars: it
/// sinks part way into the band. On the keyboard it keeps its margin.
/// A folded iPhone Duo stands the system's tab bar in the rail beside the
/// composer, its foot on this same line (24pt off the edge, over a 34pt
/// band): a composer there ends on it too.
@MainActor
enum BottomLine {
    static let margin: CGFloat = 8

    /// Whether a composer has a neighbour to end level with: a sidebar's
    /// search field (regular width), or the tabs down a Duo's rail (`rail`,
    /// a RailProbe's answer). A phone held upright has neither.
    static func applies(_ sizeClass: UserInterfaceSizeClass?, rail: Bool) -> Bool {
        sizeClass == .regular || rail
    }

    /// How far a page sinks into the band for a composer that keeps its own
    /// `margin` under it to end on the line; 0 where it stays put.
    static func sink(_ sizeClass: UserInterfaceSizeClass?, rail: Bool, keyboard: Bool) -> CGFloat {
        guard applies(sizeClass, rail: rail), !keyboard else { return 0 }
        return max(0, margin - gap(homeInset: homeInset, keyboard: false))
    }

    /// From the bar's lower edge down to the safe area's, in a window whose
    /// bottom inset (the home indicator, never the keyboard) is `homeInset`;
    /// negative where the bar sinks into the band. An iPad's 20pt band:
    /// -4, the bar 16pt off the screen's edge.
    static func gap(homeInset: CGFloat, keyboard: Bool) -> CGFloat {
        keyboard ? margin : margin - min(18, max(0, homeInset - margin))
    }

    /// The key window's bottom safe area: the home indicator, never the keyboard.
    static var homeInset: CGFloat {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.lazy.compactMap(\.keyWindow).first ?? scenes.first?.windows.first
        return window?.safeAreaInsets.bottom ?? 0
    }
}

/// Whether a docked keyboard (a software one, or a hardware keyboard's
/// bar) holds up the foot of the window. Every bar on BottomLine asks
/// this, the sidebar's search and the composer beside it alike, and all
/// of them get one answer: the window's own keyboard layout guide, which
/// moves with the keyboard safe area SwiftUI lifts the bars on. A
/// floating or split keyboard leaves the guide on the safe area: not
/// docked.
///
/// Not from a safe area measured in the page, which the bar's own gap
/// feeds back into (iOS 27.0 laid a chat out for ever as the keyboard
/// went down: ChatView's `composerBottomGap`). Nor from the keyboard's
/// notices, their frame against the screen's edge: a third-party
/// keyboard on an iPad failed that test while SwiftUI still lifted the
/// page, so the sidebar's search sank 4pt into the keyboard and a herdr
/// composer beside it stood 16pt above it; and a view that came in
/// with the keyboard already up never heard a notice at all.
struct KeyboardDocked: ViewModifier {
    @Binding var docked: Bool

    func body(content: Content) -> some View {
        content.background { KeyboardDockProbe(docked: $docked).frame(width: 0, height: 0) }
    }
}

private struct KeyboardDockProbe: UIViewRepresentable {
    @Binding var docked: Bool

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.isUserInteractionEnabled = false
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {
        probe.report = { value in if docked != value { docked = value } }
        probe.send()
    }

    final class Probe: UIView {
        var report: ((Bool) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            NotificationCenter.default.removeObserver(self)
            guard let window else { return }
            guard let guide = KeyboardGuideTracker.install(in: window) else { return }
            NotificationCenter.default.addObserver(self, selector: #selector(changed), name: KeyboardGuideTracker.changed, object: guide)
            send()
        }

        @objc private func changed() { send() }

        func send() {
            guard let docked = window.flatMap(KeyboardGuideTracker.find)?.docked else { return }
            DispatchQueue.main.async { [weak self] in self?.report?(docked) }
        }
    }
}

/// A point-wide strip from the keyboard layout guide's top to the foot of
/// the window's root view: taller than the root's bottom safe area, a
/// docked keyboard stands there. One per window, shared by every probe in
/// it. The root view's guide, not the window's: a UIWindow's own guide
/// stays at its foot, 0pt tall, whatever the keyboard does.
final class KeyboardGuideTracker: UIView {
    static let changed = Notification.Name("BinyKeyboardGuideChanged")
    private(set) var docked = false

    static func find(in window: UIWindow) -> KeyboardGuideTracker? {
        window.rootViewController?.view.subviews.lazy.compactMap { $0 as? KeyboardGuideTracker }.first
    }

    static func install(in window: UIWindow) -> KeyboardGuideTracker? {
        if let tracker = find(in: window) { return tracker }
        guard let root = window.rootViewController?.view else { return nil }
        let tracker = KeyboardGuideTracker()
        tracker.isUserInteractionEnabled = false
        tracker.accessibilityElementsHidden = true
        tracker.translatesAutoresizingMaskIntoConstraints = false
        root.insertSubview(tracker, at: 0)
        NSLayoutConstraint.activate([
            tracker.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            tracker.widthAnchor.constraint(equalToConstant: 1),
            tracker.topAnchor.constraint(equalTo: root.keyboardLayoutGuide.topAnchor),
            tracker.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])
        root.layoutIfNeeded()
        return tracker
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        update()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        update()
    }

    private func update() {
        guard let root = superview else { return }
        var now = bounds.height > root.safeAreaInsets.bottom + 1
        #if DEBUG
        // UI tests: every bar told "no keyboard" while one is up, the
        // misreading that once split the two columns' bars.
        if ProcessInfo.processInfo.environment["BINY_DEV_KB_UNDOCKED"] == "1" { now = false }
        #endif
        guard now != docked else { return }
        docked = now
        NotificationCenter.default.post(name: Self.changed, object: self)
    }
}

/// The window's bottom safe-area inset (the home indicator's band).
private struct WindowBottomInset: UIViewRepresentable {
    @Binding var inset: CGFloat

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.isUserInteractionEnabled = false
        updateUIView(probe, context: context)
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {
        probe.report = { value in if inset != value { inset = value } }
    }

    final class Probe: UIView {
        var report: ((CGFloat) -> Void)?
        override func didMoveToWindow() { super.didMoveToWindow(); send() }
        override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); send() }
        override func layoutSubviews() { super.layoutSubviews(); send() }
        private func send() {
            guard let value = window?.safeAreaInsets.bottom else { return }
            DispatchQueue.main.async { [weak self] in self?.report?(value) }
        }
    }
}

/// Where the app opens: Biny's home, or herdr for those who come to drive
/// their agents.
enum LaunchPage: String {
    /// Chats opens on the chat list over Biny's conversation, for those
    /// who don't use her page (Discord: flydreamu2).
    case home, chats, herdr
    static let key = "launch.page"
}

/// Use on this phone: Biny, herdr or both, or the same as the computer's
/// Settings → General → Use (the default). The phone's own choice, kept
/// here and never sent to the computer (Discord: royce).
enum PhoneUse: String, CaseIterable {
    case computer, both, biny, herdr
    static let key = "phone.use"

    var label: LocalizedStringKey {
        switch self {
        case .computer: "Same as computer"
        case .both: "Biny and herdr"
        case .biny: "Biny only"
        case .herdr: "herdr only"
        }
    }

    func biny(_ s: AppSettings) -> Bool {
        switch self {
        case .computer: s.binyEnabled
        case .both, .biny: true
        case .herdr: false
        }
    }

    func herdr(_ s: AppSettings) -> Bool {
        switch self {
        case .computer: s.herdrEnabled
        case .both, .herdr: true
        case .biny: false
        }
    }

    /// What the phone shows: both, Biny only or herdr only (never
    /// .computer). herdr only while herdr is there, so the app never
    /// opens on nothing; nil while herdr has yet to answer.
    func shown(_ s: AppSettings, herdrAvailable: Bool?) -> PhoneUse? {
        guard herdr(s) else { return .biny }
        guard let herdrAvailable else { return nil }
        guard herdrAvailable else { return .biny }
        return biny(s) ? .both : .herdr
    }

    /// Where `shown` was last read, per computer.
    static let shownKey = "launch.shown"
}

/// Biny's row on top of the list: the same live figure as over her
/// conversation, acting out the same conversation, then her name and when
/// you last talked, set as a chat's title and time.
struct PersonalEntryRow: View {
    let model: ThreadModel?
    /// Her conversation's row, for when it last moved.
    var thread: ChatThread?
    /// Open beside the list.
    var picked = false
    /// Working override when a background subagent or Lead child is running.
    var workingOverride = false

    private var working: Bool { workingOverride || (model?.isGenerating ?? thread?.isGenerating ?? false) }

    var body: some View {
        HStack(spacing: 12) {
            MascotBadge(model: model, size: 40, keepsPage: true)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            Text("Biny")
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Spacer(minLength: 8)
            if working {
                HStack(spacing: 5) {
                    BotActivityDot()
                    Text("Working…")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.Personal.teal)
                }
                .lineLimit(1)
            } else if let thread, thread.updatedAt.timeIntervalSinceNow < -1 {
                Text(thread.updatedAt, format: .relative(presentation: .named))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background { TopHubStyle.highlight(picked ? 1 : 0) }
        .contentShape(Rectangle())
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}

/// Chats put off until later, as kept in the phone's defaults.
enum ThreadLater {
    static func decode(_ raw: String) -> [String: Date] {
        var out: [String: Date] = [:]
        for line in raw.split(separator: "\n") {
            let f = line.split(separator: "\t")
            if f.count == 2, let s = Double(f[1]) { out[String(f[0])] = Date(timeIntervalSince1970: s) }
        }
        return out
    }

    static func encode(_ later: [String: Date]) -> String {
        later.sorted { $0.key < $1.key }.map { "\($0.key)\t\(Int($0.value.timeIntervalSince1970))" }.joined(separator: "\n")
    }
}


/// The edge swipe back on a page that hides its navigation bar: UIKit's own
/// edge recognizer never even gets the touch while the bar is hidden.
///
/// A view in the page finds its navigation controller up the responder
/// chain once it's in a window and gives it, once and for good, a pan of
/// its own from the left edge (`Delegate`), armed only while the bar is
/// hidden; with the bar showing UIKit's own swipe does the work. The earlier
/// per-page delegate on UIKit's recognizer left the chat over the list
/// without a swipe back at all (Discord: Been).
struct EdgeSwipeBack: UIViewRepresentable {
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) { view.install() }

    final class Probe: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            install()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            install()
        }

        func install() {
            guard window != nil else { return }
            var next: UIResponder? = self
            while let r = next, !(r is UINavigationController) { next = r.next }
            guard let nav = next as? UINavigationController else { return }
            Delegate.install(on: nav)
        }
    }

    /// With the bar hidden UIKit's own edge recognizer never gets the touch
    /// at all, whatever its delegate says; so the swipe is a pan of ours on
    /// the navigation view, from the left edge, that drives UIKit's own
    /// interactive pop (the same transition, the same follow-the-finger).
    @MainActor final class Delegate: NSObject, UIGestureRecognizerDelegate {
        private static var key: UInt8 = 0
        weak var nav: UINavigationController?
        private var pan: UIPanGestureRecognizer?
        /// How far in from the left edge a swipe back may start.
        private let edgeWidth: CGFloat = 28

        static func install(on nav: UINavigationController) {
            guard let edge = nav.interactivePopGestureRecognizer, let view = edge.view else { return }
            if objc_getAssociatedObject(nav, &key) is Delegate { return }
            let mine = Delegate()
            mine.nav = nav
            objc_setAssociatedObject(nav, &key, mine, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
            guard let targets = edge.value(forKey: "targets") as? [NSObject],
                  let target = targets.first?.value(forKey: "target") as AnyObject? else { return }
            let pan = UIPanGestureRecognizer(target: target, action: NSSelectorFromString("handleNavigationTransition:"))
            pan.maximumNumberOfTouches = 1
            pan.delegate = mine
            view.addGestureRecognizer(pan)
            mine.pan = pan
        }

        private var armed: Bool {
            guard let nav else { return false }
            return nav.isNavigationBarHidden && nav.viewControllers.count > 1 && nav.transitionCoordinator == nil && !LeadingPush.leadingOnTop(nav)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard armed, let view = g.view else { return false }
            return touch.location(in: view).x <= edgeWidth
        }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard armed, let pan = g as? UIPanGestureRecognizer else { return false }
            let v = pan.velocity(in: pan.view)
            return v.x > 0 && abs(v.x) > abs(v.y)
        }

        // A swipe from the edge wins over the page's own scrolling.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView
        }

        // The chat's own drag (the one that lets go of the stream's bottom)
        // starts sooner than a pan does, and would keep this one from ever
        // being asked to begin: from the edge they both run.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            !(other is UIPanGestureRecognizer && other.view is UIScrollView)
        }
    }
}

/// Keeps where a list was scrolled to across its rebuilds: the offset
/// the user scrolled to (a drag or its fling, not a rebuild's reset), put
/// back on the next scroll view once `armed` (Discord: Been).
@MainActor
final class ListScrollMemory {
    var armed = false
    private weak var scrollView: UIScrollView?
    private var watch: NSKeyValueObservation?
    private(set) var saved: CGFloat?
    /// The top visible row and how far above the viewport's top it sits. The
    /// rebuilt list sizes rows it hasn't drawn yet with estimates, so a raw
    /// offset lands on different rows; the anchor doesn't.
    private var anchor: (IndexPath, CGFloat)?

    /// Projects is on screen; another layout's scrolling in a reused list
    /// mustn't overwrite its place.
    var active = true

    /// Projects is picked again. A list rebuilt for it finds its scroll
    /// view after this and restores then; one reused from GTD (the same
    /// list style) was found while GTD still showed, before this armed it,
    /// so it is restored here once the switch has drawn Projects. Through
    /// Recents and then GTD, the GTD list's top was all Projects came back
    /// to (Discord: Been).
    func arm() {
        armed = true
        active = true
        guard let s = scrollView, s.window != nil else { return }
        DispatchQueue.main.async { [weak self, weak s] in
            guard let self, let s, self.armed, s.window != nil, s === self.scrollView else { return }
            self.found(s)
        }
    }

    func found(_ s: UIScrollView) {
        if s !== scrollView {
            scrollView = s
            watch = s.observe(\.contentOffset, options: [.new]) { [weak self] s, _ in
                MainActor.assumeIsolated {
                    guard let self, self.active, s === self.scrollView, s.window != nil, s.isDragging || s.isDecelerating else { return }
                    self.saved = s.contentOffset.y
                    self.anchor = Self.topRow(s)
                }
            }
        }
        // GTD shares Projects' list style, so coming back from it reuses the
        // same scroll view; restore then too.
        guard armed, let y = saved else { return }
        armed = false
        let anchor = anchor
        // After the new list's first layout, or its offset is reset.
        DispatchQueue.main.async { [weak s] in
            guard let s else { return }
            s.layoutIfNeeded()
            Self.restore(s, y: y, anchor: anchor)
            // Rows drawn by the first pass replace their estimates; settle again.
            s.layoutIfNeeded()
            Self.restore(s, y: y, anchor: anchor)
        }
    }

    private static func topRow(_ s: UIScrollView) -> (IndexPath, CGFloat)? {
        guard let cv = s as? UICollectionView else { return nil }
        let top = s.contentOffset.y + s.adjustedContentInset.top
        let rows = cv.indexPathsForVisibleItems.compactMap { ip in cv.layoutAttributesForItem(at: ip).map { (ip, $0.frame) } }
        guard let (ip, f) = rows.filter({ $0.1.maxY > top }).min(by: { $0.1.minY < $1.1.minY }) else { return nil }
        return (ip, f.minY - s.contentOffset.y)
    }

    private static func restore(_ s: UIScrollView, y: CGFloat, anchor: (IndexPath, CGFloat)?) {
        var target = y
        if let (ip, delta) = anchor, let cv = s as? UICollectionView,
           ip.section < cv.numberOfSections, ip.item < cv.numberOfItems(inSection: ip.section) {
            cv.scrollToItem(at: ip, at: .top, animated: false)
            cv.layoutIfNeeded()
            if let a = cv.layoutAttributesForItem(at: ip) { target = a.frame.minY - delta }
        }
        let top = -s.adjustedContentInset.top
        let bottom = max(top, s.contentSize.height + s.adjustedContentInset.bottom - s.bounds.height)
        s.setContentOffset(CGPoint(x: s.contentOffset.x, y: min(max(target, top), bottom)), animated: false)
    }
}

/// The side switch's drag, as `SidePager` reads it.
@Observable
@MainActor
final class SideDrag {
    var progress: CGFloat?
}

/// A Duo's list column: the chats and the agents in a SidePager, slid by
/// the Agents and Chats buttons. The change reaches here through DuoHome's
/// UIKit hosting, which sets the new root without the animation: only the
/// first switch slid, the rest cut. The pager takes the side up itself,
/// animated, the frame after it changes.
/// A view run again only when its key changes, not each time its parent's
/// body runs (closures and bindings made fresh each pass are never equal).
private struct Stable<Content: View>: View, Equatable {
    let key: [AnyHashable]
    @ViewBuilder let content: () -> Content

    nonisolated static func == (a: Self, b: Self) -> Bool { a.key == b.key }
    var body: some View { content() }
}

private struct DuoSidePager<Biny: View, Herdr: View>: View {
    let side: SidebarSide
    let herdrShown: Bool
    @ViewBuilder let biny: Biny
    @ViewBuilder let herdr: Herdr
    @State private var drag = SideDrag()
    @State private var shown: SidebarSide?

    var body: some View {
        let at = shown ?? side
        SidePager(drag: drag, side: at, herdrShown: herdrShown || at == .herdr) { biny } herdr: { herdr }
            .onChange(of: side) { _, now in
                withAnimation(Motion.snappy) { shown = now }
            }
    }
}

/// A clip at the left and right edges only, free above and below, and
/// `trailing` points past the right edge: the safe area a Duo's rail takes,
/// where the page's bar stands its buttons.
private struct SideClip: Shape {
    var trailing: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        Path(CGRect(x: rect.minX, y: rect.minY - 10_000, width: rect.width + trailing, height: rect.height + 20_000))
    }
}

/// The Biny list and the agents page side by side, slid by the side switch:
/// the only view that reads the drag's every frame, so a drag moves the two
/// pages and re-runs neither.
private struct SidePager<Biny: View, Herdr: View>: View {
    let drag: SideDrag
    let side: SidebarSide
    let herdrShown: Bool
    @ViewBuilder let biny: Biny
    @ViewBuilder let herdr: Herdr

    var body: some View {
        GeometryReader { geo in
            // Beside a Duo's rail each page's bar stands its buttons down
            // the rail, right of the page: the clip takes the rail in, and
            // a page off to the side goes a rail further, so neither its
            // rows nor its buttons show. Clipped at the page's edge, the
            // rail stood empty, every button cut away (Discord: yetone,
            // "右边这个侧边栏所有的功能按钮都看不到了").
            let rail = geo.safeAreaInsets.trailing
            let w = max(geo.size.width, 1)
            let step = w + rail
            let dragging = drag.progress != nil
            let p = drag.progress ?? (side == .herdr ? 1 : 0)
            ZStack {
                biny
                    .offset(x: -p * step)
                    .opacity(Double(1 - p * 0.12))
                    .allowsHitTesting(side == .biny && !dragging)
                    .accessibilityHidden(side != .biny)
                if herdrShown {
                    herdr
                        .offset(x: (1 - p) * step)
                        .opacity(p <= 0.001 ? 0 : 0.88 + 0.12 * p)
                        .allowsHitTesting(side == .herdr && !dragging)
                        .accessibilityHidden(side != .herdr)
                }
            }
            // Side to side only: the page off to one side stays hidden,
            // while what a list sinks into the home indicator's band (herdr's
            // search field on a Duo, ListSearch) is drawn whole. A plain
            // clip ended at the safe area and cut the field's lower third
            // off (Discord: yetone, "这里被裁切了").
            .clipShape(SideClip(trailing: rail))
            .animation(dragging ? nil : Motion.snappy, value: side)
        }
    }
}

/// Decodes the newest chats' cached copies ahead, in the background, so
/// opening one shows it at once without reading a file in the tap's frame
/// (postmortem/378). Its own view: it reads every chat, and the list page's
/// body must not (PM-374).
private struct ThreadCacheWarmer: View {
    @AppEnvironment private var app

    var body: some View {
        let threads = app.threads
        var seen = Set<String>()
        let ids = (Array(threads.lazy.filter { $0.sidebarPinSlot != nil }.prefix(4)) + threads.prefix(8))
            .map(\.id).filter { seen.insert($0).inserted }
        Color.clear.task(id: ids) {
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled else { return }
            app.threadCache?.prewarm(ids)
        }
    }
}
