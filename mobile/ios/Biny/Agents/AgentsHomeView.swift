// The coding agents running in herdr on the Mac: who needs you, then the
// agents at work, then everything settled (or every tab by workspace). Reached from the threads list; its pages ride on the
// same navigation path, so a notification can open one directly.

import SwiftUI

/// The ids of agent pages in the threads list's path. A pane's id matches
/// the `herdr:<pane>` thread id its notifications carry.
enum AgentRoute {
    static let home = "herdr"
    static let panePrefix = "herdr:"
    static let tabPrefix = "herdr-tab:"
    static let spaces = "herdr-spaces"
    static let allAgents = "herdr-agents"
    static let workspacePrefix = "herdr-ws:"
    /// The kanban boards whose cards run in herdr chats (docs/board.md).
    static let boards = "herdr-boards"
    /// The legion's operations and squads (Discord: jym).
    static let legion = "herdr-legion"
    /// The chats closed to free the Mac, kept to open again.
    static let archived = "herdr-archived"
    /// One workspace's archived chats.
    static let archivedPrefix = "herdr-archived:"
    /// A new chat whose worktree is being made (WorktreeCreatingView).
    static let creatingPrefix = "herdr-new:"

    static func pane(_ id: String) -> String { panePrefix + id }
    static func tab(_ id: String) -> String { tabPrefix + id }
    static func workspace(_ id: String) -> String { workspacePrefix + id }
    static func archived(in workspace: String?) -> String { workspace.map { archivedPrefix + $0 } ?? archived }
    static func creating(_ id: String) -> String { creatingPrefix + id }

    static func isAgentPage(_ id: String) -> Bool {
        id == home || id == spaces || id == allAgents || id == boards || id == legion || id == archived || [panePrefix, tabPrefix, workspacePrefix, archivedPrefix, creatingPrefix].contains { id.hasPrefix($0) }
    }

    /// The computer a page's agent is on: nil for the one on screen, else
    /// the pairing scoping the id (AgentFleet.swift).
    static func computer(of route: String) -> String? {
        for prefix in [panePrefix, tabPrefix, workspacePrefix, archivedPrefix] where route.hasPrefix(prefix) {
            return HerdrScope.split(String(route.dropFirst(prefix.count))).scope
        }
        return nil
    }

    /// The id a page's route names, as its own computer knows it.
    private static func local(_ route: String, _ prefix: String) -> String {
        HerdrScope.local(String(route.dropFirst(prefix.count)))
    }

    @MainActor
    static func page(for id: String) -> some View {
        pageBody(for: id).environment(\.herdrComputer, computer(of: id))
    }

    @MainActor @ViewBuilder
    private static func pageBody(for id: String) -> some View {
        if id == home {
            AgentsHomeView()
        } else if id == spaces {
            SpacesView()
        } else if id == allAgents {
            AllAgentsView()
        } else if id == boards {
            BoardsView()
        } else if id == legion {
            LegionHomeView()
        } else if id == archived {
            ArchivedChatsView()
        } else if id.hasPrefix(archivedPrefix) {
            // Another computer's archive as a whole: "@<pairing>/".
            let ws = local(id, archivedPrefix)
            ArchivedChatsView(workspaceID: ws.isEmpty ? nil : ws).id(id)
        } else if id.hasPrefix(workspacePrefix) {
            // The list's own page: it keeps the id as the merged list knows it.
            AgentsHomeView(workspaceID: String(id.dropFirst(workspacePrefix.count))).id(id)
        } else if id.hasPrefix(creatingPrefix) {
            WorktreeCreatingView(id: String(id.dropFirst(creatingPrefix.count))).id(id)
        } else if id.hasPrefix(panePrefix) {
            PanePage(paneID: local(id, panePrefix)).id(id)
        } else {
            AgentTabView(tabID: local(id, tabPrefix)).id(id)
        }
    }
}

/// A pane's page as the navigation stack makes it: a name and nothing else.
/// The stack makes its pages anew with each change of its path, and a page
/// whose `@State` starts from fresh objects never equals the one before, so
/// going back ran the whole chat once more as it left (PM-409).
private struct PanePage: View {
    let paneID: String

    var body: some View { AgentPaneView(paneID: paneID) }
}

extension EnvironmentValues {
    /// On an iPad the list is the sidebar, and this the page open beside it.
    @Entry var agentSidebarSelection: Binding<String?>?
    /// The paired computer an agent page belongs to; nil for the one on
    /// screen. Its ids are that computer's own.
    @Entry var herdrComputer: String?
}

/// Navigation bar title, back-button suppression, and top side-switch chrome
/// applied only when `AgentsHomeView` is pushed as its own page rather than
/// embedded inside `ThreadsView`'s kept-alive phone dual-pane host.
private struct AgentsStandaloneChrome<TitleMenu: View, PageHeader: View, SwitchBar: View>: ViewModifier {
    let standalone: Bool
    let title: String
    let menuShown: Bool
    let inHeading: Bool
    let headingGone: Bool
    let mark: String?
    let subtitle: String?
    let backHidden: Bool
    let headerInPage: Bool
    let showTopSideSwitch: Bool
    @ViewBuilder let titleMenu: () -> TitleMenu
    @ViewBuilder let pageHeader: () -> PageHeader
    @ViewBuilder let sideSwitch: () -> SwitchBar

    func body(content: Content) -> some View {
        if standalone {
            content
                .routeTitle(title, menuShown: menuShown, inHeading: inHeading, headingGone: headingGone, mark: mark, subtitle: subtitle) {
                    titleMenu()
                }
                .navigationBarBackButtonHidden(backHidden)
                .navigationBarTitleDisplayMode(.inline)
                .headerInPage(headerInPage) { pageHeader() }
                .safeAreaInset(edge: .top, spacing: 0) {
                    if showTopSideSwitch {
                        sideSwitch()
                            .padding(.horizontal, Theme.Spacing.gutter)
                            .padding(.top, 2)
                            .padding(.bottom, 6)
                    }
                }
        } else {
            content
        }
    }
}

/// Content SwiftUI builds only when it shows it. `contextMenu` and
/// `swipeActions` call their builders when the row is made, so each of
/// ~480 agent rows built its whole menu and swipe buttons (lead pane,
/// permission menu, PR items…) every time the list was rebuilt (PM-376).
struct Deferred<Content: View>: View {
    let content: () -> Content
    init(@ViewBuilder _ content: @escaping () -> Content) { self.content = content }
    var body: some View { content() }
}

@MainActor private enum AgentMenuIcons { static var cache: [String: UIImage] = [:] }

extension AgentKind {
    /// `menuImage`, loaded once: a menu given the asset's name looks it up
    /// in the catalog each time its bar button is rebuilt, ~60 ms of
    /// each switch between Biny and herdr on a Duo (PM-376).
    @MainActor var menuIcon: Image { menuUIImage.map { Image(uiImage: $0) } ?? Image(menuImage) }

    @MainActor var menuUIImage: UIImage? {
        if let i = AgentMenuIcons.cache[menuImage] { return i }
        guard let i = UIImage(named: menuImage) else { return nil }
        AgentMenuIcons.cache[menuImage] = i
        return i
    }
}

/// Non-observable snapshot holder so an off-screen kept-alive `AgentsHomeView`
/// stops tracking `@Observable` herdr updates while hidden (0% background CPU)
/// and still renders its last laid-out list instantaneously on switch.
@MainActor
extension EnvironmentValues {
    /// A page is pushed over this list in its stack (PM-382).
    @Entry var agentsListCovered = false
}

@MainActor
private final class AgentsFrozenState {
    var snapshot: HerdrSnapshot = .empty
    var urgent: [HerdrPane] = []
    var seeded = false
    /// Held while a page covers the list, and for a beat after it leaves
    /// (PM-382). Never before the list has shown anything.
    private var wasCovered = false
    private(set) var liveAt = Date.distantPast
    /// The list as last built, handed back while held.
    var kept: AnyView?
    /// Nothing the kept list read live has changed since it was built
    /// (PM-393): a tab switch hands it back as it is, and the catch-up
    /// after one has nothing to do.
    var fresh = false
    /// What the kept list was drawn from (AgentsHomeView.drawnFrom).
    var drawn: [AnyHashable?] = []
    /// The last render handed back `kept`, reading nothing live: only
    /// `noteChange` redraws it then.
    var untracked = false
    private var wasActive: Bool?
    private var active = false
    private var covered = false
    var redraw: (() -> Void)?

    /// Whether the page went on or off screen since the last render.
    func flipped(active: Bool, covered: Bool) -> Bool {
        defer { wasActive = active; self.active = active; self.covered = covered }
        return wasActive.map { $0 != active } ?? false
    }

    /// Which build the kept list is: an older one's watch is still armed
    /// for what only it read.
    var build = 0

    /// Something the list read live, in its build `n`, changed.
    func noteChange(_ n: Int) {
        guard n == build else { return }
        BodyStats.agentsListChanged += 1
        fresh = false
        if active, !covered, untracked, Date.now >= liveAt { redraw?() }
    }

    func live(covered: Bool, cameBack: Bool = false) -> Bool {
        if covered {
            wasCovered = seeded
            return !seeded
        }
        if wasCovered {
            wasCovered = false
            liveAt = .now + 0.45
        }
        // Back on its tab: the list as it was, at once; any catching up
        // once the switch has drawn (PM-393).
        if cameBack, seeded, kept != nil { liveAt = max(liveAt, .now + 0.45) }
        return Date.now >= liveAt
    }
    /// `swarmNest`, worked out once a render: nine parts of the list asked
    /// for it, each walking every tab (PM-393).
    var nest: [String: String] = [:]
    /// What every row asks of the whole snapshot, worked out once a render
    /// (PM-376): a row reading the snoozed panes or Needs You itself scanned
    /// and sorted every pane, per row and again in its swipe and menu, so a
    /// Mac with ~480 tabs cost the list ~0.8 s each time it was rebuilt, as
    /// on each switch between Biny's chats and herdr's agents.
    var snoozed: [String: HerdrPane] = [:]
    /// The first pane of each tab waiting on you, by tab id, most urgent first.
    var waiting: [String: HerdrPane] = [:]

    func index(_ snapshot: HerdrSnapshot, at now: Date, needsYou: [HerdrPane]?) {
        var out: [String: HerdrPane] = [:]
        for p in snapshot.panes where p.isSnoozed(at: now) {
            if let existing = out[p.tabID],
               let eAt = existing.scheduledResume?.sendAt,
               let pAt = p.scheduledResume?.sendAt,
               eAt <= pAt {
                continue
            }
            out[p.tabID] = p
        }
        snoozed = out
        // Kept as it was while the page is off-screen, as the snapshot is.
        guard let needsYou else { return }
        var first: [String: HerdrPane] = [:]
        for p in needsYou where first[p.tabID] == nil { first[p.tabID] = p }
        waiting = first
    }
}

struct AgentsHomeView: View {
    /// Pins the page to one workspace: the page a space opens.
    var workspaceID: String? = nil
    /// Embedded beside Biny's chats in the phone's kept-alive dual-pane host
    /// (shares the host's header and `SideSwitch` so switching never tears down).
    var embeddedInPhoneHost: Bool = false
    /// False while kept alive off-screen on the Biny side: pauses live snapshot
    /// observation and background timers until switched back.
    var isActive: Bool = true
    /// Whether this embedded view owns the bottom toolbar (prevents duplicate
    /// bottom bar items during interactive drag between Biny and herdr).
    var showToolbar: Bool = true
    /// A phone's herdr tab (SideTabs): laid out as the chats' list, its
    /// tools up in the header, as the tab bar holds the foot.
    var inTabs: Bool = false
    /// The header's Back in herdr's tab: to Biny's home, the tab bar's
    /// other side. Nil: no Back (herdr's tab is the phone's only one).
    var onBack: (() -> Void)? = nil
    @AppEnvironment private var app
    @State private var frozen = AgentsFrozenState()
    @State private var seedTick = 0
    /// A page (an agent's chat) is pushed over the list. Covered, it is
    /// held as it was, like the side away from view: herdr's state changes
    /// about once a second while agents work, and redoing ~480 rows under
    /// the open chat took ~0.2 s of the main thread each time (PM-382).
    @Environment(\.agentsListCovered) private var covered
    @Environment(\.agentSidebarSelection) private var sidebarSelection
    /// Padding inside the header's rows: the sidebar clears its insets and
    /// pads its own; a phone already sits at the list's margin.
    private var headerGutter: CGFloat { sidebarSelection != nil ? Theme.Spacing.gutter : 0 }
    /// Where the header's boxes (the space bar's chips) start: at the header's own edge, which in the sidebar is the
    /// selected row's fill, as text starts at the row's text.
    private let boxGutter: CGFloat = 0
    /// How far in from the cell an iPad sidebar's selected row is filled.
    /// The cell already stands well in from the sidebar's edges, so the
    /// fill takes the cell's full width.
    private static let fillInset: CGFloat = 0
    /// How far an iPad sidebar row's content sits in from the system's row
    /// inset: whatever keeps the title and status dot 20pt inside the
    /// selected row's fill (the system's own inset gives 20pt from the
    /// cell). The header moves by the same amount, so the heading and the
    /// bar stay in line with the chats.
    private var rowInset: CGFloat { sidebarSelection != nil ? Self.fillInset : 0 }
    @State private var renaming: HerdrTab?
    @State private var closing: HerdrTab?
    @State private var renamingSpace: HerdrWorkspace?
    @State private var closingSpace: HerdrWorkspace?
    /// The workspace whose more folders are being edited.
    @State private var foldersOf: HerdrWorkspace?
    @State private var worktreeOf: HerdrWorkspace?
    @State private var merging: PRTarget?
    /// The workspace a new Claude tab is starting in.
    @State private var starting: String?
    @State private var startError: String?
    @State private var archiveError: String?
    @State private var worktreeError: String?
    /// Hand off… from a row's menu, as from the chat's More (docs/lead.md).
    /// Kept after the sheet goes: its dismissal opens the new conversation
    /// on this chat's computer.
    @State private var handOff: LeadContext?
    @State private var handOffShown = false
    /// The one workspace shown, or empty for all of them; per paired
    /// computer, whose herdr names its workspaces w1, w2… like any other.
    @AppStorage(MacScope.active("agents.workspace")) private var selected = ""
    @AppStorage("agents.sortChats") private var chatSort = AgentSort.herdr
    @AppStorage("agents.sortSpaces") private var spaceSort = AgentSort.herdr
    /// Every tab under its workspace instead of Working and Settled.
    @AppStorage("agents.groupByWorkspace") private var byWorkspace = false
    @AppStorage("agents.workspaceStyle") private var workspaceStyle = WorkspaceStyle.chips
    /// The one paired computer whose agents are listed, or empty for all.
    @AppStorage("agents.computer") private var computerFilter = ""
    /// Every listed computer's agents as one; a space's page lists its
    /// computer's whatever the filter.
    private var fleet: AgentFleet? { app.agentFleet(only: workspaceID == nil ? computerFilter : nil) }
    @AppStorage("agents.needsYouFolded") private var needsYouFolded = false
    @AppStorage("agents.workingFolded") private var workingFolded = false
    @AppStorage("agents.settledFolded") private var settledFolded = false
    @AppStorage("agents.yesterdayFolded") private var yesterdayFolded = false
    @AppStorage("agents.weekFolded") private var weekFolded = false
    /// The oldest chats fold away until wanted.
    @AppStorage("agents.earlierFolded") private var earlierFolded = true
    /// Needs You shows its first few; the rest wait behind "N more".
    @State private var needsYouAll = false
    /// Needs You has scrolled out of sight: the pill at the top stands in.
    @State private var trayGone = false
    /// A row to bring into view (the scrubber's pick, the pill's tap).
    @State private var scrollTarget: String?
    /// Bumped by ⌘K or / to put the keyboard in the search field.
    @State private var searchFocus = 0
    /// What the chats' own words matched: pane → the words around it.
    @State private var contentHits: [String: String] = [:]
    /// True while async remote content search is debouncing or awaiting the Mac,
    /// preventing vacuous "No Results" flashes mid-search.
    @State private var contentSearching = false
    /// The chats pinned to the top, per computer, in the order they were
    /// pinned (tab ids, one per line): kept here only for a Mac whose Biny
    /// doesn't keep them (AgentsModel.pinned); a newer one takes them once.
    @AppStorage(MacScope.active("agents.pinned")) private var pinnedRaw = ""
    @AppStorage(MacScope.active("agents.pinnedWorkspaces")) private var pinnedWorkspacesRaw = ""
    @AppStorage("agents.pinnedFolded") private var pinnedFolded = false
    /// The pairings whose note about moving into Herdr Core was closed, one per line.
    @AppStorage("agents.migrateClosed") private var migrateClosed = ""
    /// The phone's own pins are on their way to the Mac.
    @State private var pinsMoving = false
    @State private var wsPinsMoving = false
    /// Chats put off until later, per computer: tab id and when it comes
    /// back (seconds since 1970), one per line.
    @AppStorage(MacScope.active("agents.later")) private var laterRaw = ""
    @AppStorage("agents.laterFolded") private var laterFolded = false
    @AppStorage("agents.snoozedFolded") private var snoozedFolded = false
    /// The chat whose Later times are being picked.
    @State private var snoozing: HerdrTab?
    /// What a swipe just did, with a way back, for a few seconds.
    @State private var toast: UndoNote?
    /// Now, a minute at most behind: a chat put off comes back on time.
    @State private var clock = Date()
    @State private var folds = SectionFolds()
    /// The tab open beside an iPad's sidebar stays in the section it was
    /// opened from until another is opened: it never moves under you.
    @State private var pin: (tab: String, working: Bool)?
    /// The leads whose finished agents are unfolded (agentRows).
    @State private var kidsOpen: Set<String> = []
    /// Parent tabs whose child sessions were manually collapsed, per computer:
    /// one tab id per line.
    @AppStorage(MacScope.active("agents.foldedParents")) private var foldedParentsRaw = ""
    /// Measured leading inset of a List row's content from its cell edge,
    /// so the parent-child tree hairline in `listRowBackground` lines up
    /// under the lead's agent mark on every device (iPhone, iPad sidebar, Duo).
    @State private var listCellX: CGFloat = 0
    @State private var listContentX: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var creatingWorkspace = false
    @State private var simulatorsShown = false
    /// More → Games: the games, any time, not only while an agent works.
    @State private var gamesShown = false
    /// How many squads this computer has; nil before it says.
    @State private var legionSquads: Int?
    @AppStorage(AgentGame.storageKey) private var game: AgentGame = .bubbles
    /// The computer's desktop, driven from the phone.
    @State private var desktop: ScreenLiveModel?
    /// Over a phone's chat list: the switch back to the chats (SideSwitch.swift).
    @Environment(\.sidebarSidePick) private var sidePick
    @Environment(\.sidebarSettings) private var sideSettings
    @Environment(\.sidebarAddMac) private var sideAddMac
    /// Laid out as the chats' list on a phone (Discord: Alex): the
    /// computer's name on top, the switch, the search field once the list
    /// is pulled down, Settings and More at the foot on the left, a new tab
    /// on the right.
    private var asSide: Bool { embeddedInPhoneHost || inTabs || (sidePick != nil && workspaceID == nil && sidebarSelection == nil) }
    @State private var sideSearchShown = false
    @State private var searchCollapse = BandCollapse(room: ThreadsView.searchRoom)
    @FocusState private var sideSearchFocused: Bool
    @State private var simulator: SimulatorDevice?
    @State private var editMode = EditMode.inactive
    /// The sidebar's heading has scrolled up out of sight.
    @State private var headingGone = false
    /// iPhone Duo's outer display stands the bar up along the right edge.
    /// The buttons go down the side and leave the top strip empty, so the
    /// title goes back up there instead of heading the list.
    @State private var rail = false
    private var heading: Bool { sidebarSelection != nil && !rail }
    /// Over Biny's home on a phone the bar is hidden and the header is the
    /// page's own, as on the chats list it was pushed from (HeaderInPage).
    @Environment(\.chatHeaderInPage) private var chatHeaderInPage
    private var headerInPage: Bool { chatHeaderInPage && sidebarSelection == nil && !rail }
    /// The in-page header's row, measured: the title gets what the
    /// buttons leave.
    @State private var headerWidth: CGFloat = 0
    /// What the search field holds: while it holds words, the list is the
    /// chats they find (AgentSearch.swift), in one section.
    @State private var query = ""

    var body: some View {
        let _ = BodyStats.agentsHome &+= 1
        let _ = seedTick
        // Held under a page, the list is the one last built: building it
        // read herdr's live state all through, so every change of it built
        // the whole list again under the open chat (PM-382). Handing back
        // what was built reads nothing live.
        let flip = frozen.flipped(active: isActive, covered: covered)
        // Read on every pass, kept list or not: SwiftUI then still runs
        // this body when one of them changes while the list is held, and a
        // pass asked for by anything else leaves the kept list good.
        let drawn = drawnFrom
        let page: AnyView = {
            // Off to the other tab: the list isn't on screen, so it is
            // kept as it was, and caught up once back. Built again as it
            // went (and once more as the tab bar settled), each switch
            // stalled the tap for the whole list (PM-393).
            if !isActive, let kept = frozen.kept {
                if frozen.drawn != drawn { frozen.fresh = false }
                frozen.untracked = true
                return kept
            }
            let hold = isActive && !frozen.live(covered: covered, cameBack: flip)
            if hold, let kept = frozen.kept {
                // Something of the list's own changed while held (a fold
                // tapped, the computer picked): the catch-up builds it.
                if frozen.drawn != drawn { frozen.fresh = false }
                frozen.untracked = true
                return kept
            }
            // Laid out ahead of the first visit (HerdrAhead): built as that
            // visit would build it, so it finds its rows. With nothing to
            // show yet it stays a blank, and the visit builds it.
            let ahead = inTabs && !isActive && fleet?.snapshot.tabs.isEmpty == false
            let live = isActive && !hold || ahead
            // On screen and asked again with nothing changed (SwiftUI's
            // second pass after a switch, any UserDefaults write): the list
            // stands, and its watch, still armed, redraws it.
            if live, frozen.fresh, frozen.drawn == drawn, let kept = frozen.kept {
                frozen.untracked = true
                return kept
            }
            let page: AnyView
            frozen.build += 1
            if live { BodyStats.agentsListLive += 1 } else { BodyStats.agentsListIdle += 1 }
            if live {
                // What the list reads live, watched for the kept list's
                // sake; the body's own watch still sees the same reads.
                // Told at once, in the change's own transaction: a turn
                // later the list would move without the animation the
                // change was made with (a section folding).
                page = withObservationTracking { AnyView(fullPage(active: true)) } onChange: { [frozen, n = frozen.build] in
                    if Thread.isMainThread {
                        MainActor.assumeIsolated { frozen.noteChange(n) }
                    } else {
                        Task { @MainActor in frozen.noteChange(n) }
                    }
                }
            } else {
                page = AnyView(fullPage(active: false))
            }
            frozen.fresh = live
            frozen.untracked = false
            frozen.drawn = drawn
            frozen.kept = page
            return page
        }()
        let _ = frozen.redraw = { [tick = $seedTick] in tick.wrappedValue &+= 1 }
        page
            // Back from the chat or on its tab again, the list catches up
            // once the page has gone: catching up as it starts sliding back
            // took the swipe's frames. Nothing changed, nothing to do.
            .task(id: [covered, isActive]) {
                let wait = frozen.liveAt.timeIntervalSinceNow
                guard isActive, !covered, wait > 0, (try? await Task.sleep(for: .seconds(wait))) != nil else { return }
                if !frozen.fresh { seedTick &+= 1 }
            }
            // Seed the frozen snapshot once when pre-warmed off-screen so the very
            // first Biny -> herdr switch already has real rows laid out at 0ms.
            .task {
                guard !isActive, !frozen.seeded, let a = fleet, !a.snapshot.tabs.isEmpty else { return }
                let s = a.snapshot
                let mine = a.needsYou.filter { pane in current(s).map { $0.id == pane.workspaceID } ?? true }
                let l = later
                frozen.snapshot = s
                frozen.urgent = mine.filter { l[$0.tabID] == nil }
                frozen.seeded = true
                // Built before this, it had nothing in it.
                frozen.kept = nil
                seedTick &+= 1
            }
            // Outside the kept list: its tasks keep what they were built
            // with, and this one has to stop as the page goes off screen.
            .task(id: isActive && !covered) {
                guard isActive && !covered else { return }
                // Cancelled (the page went off to the side), the sleep ends at
                // once: setting the clock then built the whole list again on
                // every switch away (PM-376).
                while (try? await Task.sleep(for: .seconds(30))) != nil {
                    clock = .now
                }
            }
    }

    /// What the list is drawn from besides the models it reads (observation
    /// watches those): its settings, its own state and what it is handed.
    /// The kept list is good for as long as these are what it was built
    /// with. A pass alone says nothing: a switch or a pushed page runs the
    /// body two or three times with none of them changed, and counting each
    /// as a change built the list again every time (PM-393). New state the
    /// list draws from goes here too.
    private var drawnFrom: [AnyHashable?] {
        let settings: [AnyHashable?] = [
            selected, chatSort, spaceSort, byWorkspace, workspaceStyle, computerFilter, game,
            needsYouFolded, workingFolded, settledFolded, yesterdayFolded, weekFolded, earlierFolded,
            pinnedFolded, laterFolded, snoozedFolded,
            pinnedRaw, pinnedWorkspacesRaw, laterRaw, foldedParentsRaw, migrateClosed,
        ]
        let shown: [AnyHashable?] = [
            needsYouAll, trayGone, scrollTarget, searchFocus, contentHits, contentSearching, query, clock,
            pin?.tab, pin?.working, kidsOpen, starting, startError, archiveError, worktreeError, toast?.id,
            sideSearchShown, sideSearchFocused, editMode.isEditing, headingGone, rail,
            headerWidth, listCellX, listContentX, legionSquads,
        ]
        let sheets: [AnyHashable?] = [
            renaming?.id, closing?.id, renamingSpace?.id, closingSpace?.id, foldersOf?.id, worktreeOf?.id,
            merging?.id, snoozing?.id, handOff, handOffShown, creatingWorkspace, simulatorsShown, gamesShown,
            simulator, desktop.map(ObjectIdentifier.init),
        ]
        let handed: [AnyHashable?] = [
            ObjectIdentifier(app), workspaceID, embeddedInPhoneHost, showToolbar, inTabs, onBack != nil,
            sidePick != nil, sideSettings != nil, sideAddMac != nil, chatHeaderInPage, reduceMotion,
            sidebarSelection?.wrappedValue, MacScope.active("agents.workspace"),
        ]
        return settings + shown + sheets + handed
    }

    @ViewBuilder
    private func fullPage(active: Bool) -> some View {
        let agents = active ? fleet : nil
        let snapshot: HerdrSnapshot = {
            guard active else { return frozen.snapshot }
            let s = agents?.snapshot ?? .empty
            frozen.snapshot = s
            frozen.seeded = true
            return s
        }()
        // A pinned chat stays in Pinned, whatever its agent is doing, and
        // is under Needs You as well while it waits on you. One put off
        // until later waits in Later.
        let later = later
        // Questions first, then agents that quit, then finished agents.
        let urgent: [HerdrPane] = {
            guard active else { return frozen.urgent }
            let mine = (agents?.needsYou ?? []).filter { pane in current(snapshot).map { $0.id == pane.workspaceID } ?? true }
            let u = mine.filter { later[$0.tabID] == nil }
            frozen.urgent = u
            return u
        }()
        let _ = frozen.index(snapshot, at: clock, needsYou: active ? agents?.needsYou ?? [] : nil)
        let _ = frozen.nest = workOutSwarmNest(snapshot)
        let hits = AgentSearch.terms(query).isEmpty ? nil : searchHits(snapshot, urgent: urgent)
        // In steps: as one chain Xcode 26 gives up type-checking it.
        let list = pageBackdrop(scrollingList(agents: agents, snapshot: snapshot, urgent: urgent, later: later, hits: hits), snapshot: snapshot, urgent: urgent)
        let live = pageWatch(list, agents: agents, snapshot: snapshot, active: active)
        let framed = pageBar(pageChrome(live, agents: agents, snapshot: snapshot), agents: agents, snapshot: snapshot)
        let opened = pageSheets(pageDev(pageProbes(framed, active: active)), agents: agents, snapshot: snapshot)
        pageDialogs(pageSearch(opened, agents: agents, snapshot: snapshot, hits: hits), agents: agents, snapshot: snapshot)
    }

    private func pageBackdrop(_ page: some View, snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> some View {
        page
        // A long press opens a row's menu, so dragging waits for Reorder.
        .environment(\.editMode, $editMode)
        .scrollContentBackground(.hidden)
        // In an iPad's sidebar the system's glass panel is the background.
        .background { if sidebarSelection == nil { Theme.Surface.background.ignoresSafeArea() } }
        .animation(Motion.snappy, value: starting)
        .animation(Motion.snappy, value: selected)
        .animation(Motion.snappy, value: chatSort)
        .animation(Motion.snappy, value: spaceSort)
        .animation(Motion.snappy, value: byWorkspace)
        .onChange(of: sidebarSelection?.wrappedValue, initial: true) { _, route in
            // Only when it differs: a tuple set to what it was, nil on
            // every phone, still counts as a change and built the list twice.
            let now = route.flatMap { pinned(route: $0, snapshot: snapshot, urgent: urgent) }
            if now?.tab != pin?.tab || now?.working != pin?.working { pin = now }
        }
    }

    private func pageWatch(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot, active: Bool) -> some View {
        page
        // A pin whose tab the snapshot lacks is only left out of Pinned
        // (pinnedTabs), never dropped: Herdr Core shows no tab until its
        // terminals are back, and a phone that just reconnected can see a
        // snapshot without them, so pruning by snapshot unpinned every chat
        // on the Mac, for every client (as desktop and Android, b90910dbb).
        // Archiving a chat unpins it (archiveButton).
        // The pins the phone kept itself go up to a Mac that keeps them,
        // once, unless it has some already.
        .onChange(of: agents?.here?.model.pinned, initial: true) { _, pins in
            guard active, let here = agents?.here?.model, let pins, !pinnedRaw.isEmpty, !pinsMoving else { return }
            guard pins.isEmpty else { pinnedRaw = ""; return }
            // Tried once while the list is up; kept here until the Mac has them.
            pinsMoving = true
            let old = pinnedRaw.split(separator: "\n").map(String.init)
            Task { if (try? await here.setPins(old)) != nil { pinnedRaw = "" } }
        }
        .onChange(of: agents?.here?.model.pinnedWorkspaces, initial: true) { _, pins in
            guard active, let here = agents?.here?.model, let pins, !pinnedWorkspacesRaw.isEmpty, !wsPinsMoving else { return }
            guard pins.isEmpty else { pinnedWorkspacesRaw = ""; return }
            wsPinsMoving = true
            let old = pinnedWorkspacesRaw.split(separator: "\n").map(String.init)
            Task { if (try? await here.setWorkspacePins(old)) != nil { pinnedWorkspacesRaw = "" } }
        }
        .onChange(of: snapshot, initial: true) { _, snap in
            guard active, let agents, !laterRaw.isEmpty else { return }
            // A chat goes only by its own computer's word: one not
            // answering, or not listed, keeps its chats put off.
            let kept = laterUntil.filter { $0.value > .now && (snap.tab($0.key) != nil || !agents.isLive($0.key)) }
            if kept != laterUntil { laterUntil = kept }
        }
        .sensoryFeedback(trigger: active ? (agents?.needsYou ?? []).map(\.id) : []) { old, new in
            guard active else { return nil }
            return Set(new).isSubset(of: Set(old)) ? nil : .warning
        }
    }

    private func pageChrome(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot) -> some View {
        page
        .modifier(AgentsStandaloneChrome(
            standalone: !embeddedInPhoneHost,
            title: asSide ? deviceTitle : title(snapshot),
            menuShown: asSide || menuShown(snapshot),
            inHeading: heading,
            headingGone: headingGone,
            mark: asSide ? nil : "HerdrMark",
            subtitle: linkNote(agents, snapshot),
            backHidden: asSide && !headerInPage,
            headerInPage: headerInPage,
            showTopSideSwitch: !headerInPage && sidePick != nil,
            titleMenu: { titleMenu(snapshot) },
            pageHeader: {
                VStack(spacing: 8) {
                    pageHeader(snapshot, agents)
                    sideSwitch(agents)
                }
            },
            sideSwitch: { sideSwitch(agents) }
        ))
    }

    private func pageBar(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot) -> some View {
        page
        .toolbar {
            if !embeddedInPhoneHost || showToolbar {
                if editMode.isEditing {
                    ToolbarItem(placement: embeddedInPhoneHost && headerInPage ? .bottomBar : .confirmationAction) {
                        Button("Done") { withAnimation(Motion.snappy) { editMode = .inactive } }
                    }
                } else if asSide, !inTabs {
                    // Where the chats' list has its Settings and new chat.
                    ToolbarItem(placement: .bottomBar) {
                        HStack(spacing: 4) {
                            if let sideSettings { SidebarSettingsButton(settings: sideSettings.run) }
                            Menu { MenuRows(items: moreItems(snapshot, agents)) } label: {
                                Image(systemName: "ellipsis")
                                    .frame(width: 36, height: 36)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel("More")
                            .accessibilityIdentifier("herdrMore")
                        }
                        .font(.system(size: 17, weight: .medium))
                    }
                    if #available(iOS 26.0, *) {
                        ToolbarSpacer(.flexible, placement: .bottomBar)
                    } else {
                        ToolbarItem(placement: .bottomBar) { Spacer() }
                    }
                    ToolbarItem(placement: .bottomBar) {
                        newTabButton(snapshot, glyph: "square.and.pencil", system: true)
                            .task { await fleet?.loadAgents() }
                    }
                } else {
                    if inTabs, let sideSettings {
                        ToolbarItem(placement: .topBarLeading) {
                            Button { sideSettings() } label: { Image(systemName: "gearshape").desktopUpdateDot() }
                                .accessibilityLabel("Settings")
                                .accessibilityIdentifier("threadsSettings")
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        // The indexes and the rarer action live here, out of the
                        // way of the conversations.
                        moreButton(snapshot, agents)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        newTabButton(snapshot)
                            .task { await fleet?.loadAgents() }
                    }
                }
            }
        }
    }

    private func pageProbes(_ page: some View, active: Bool) -> some View {
        page
        .simulatorLauncher(pickerShown: $simulatorsShown, device: $simulator)
        .pageSheet(isPresented: $gamesShown) { BubbleWrapSheet() }
        .computerCover(item: $desktop) { desktop in
            ComputerSheet(live: desktop, link: nil) { self.desktop = nil }
        }
        .background {
            RailProbe(rail: $rail)
            // Whether the computer shown has boards, for the Boards row and
            // the menu's.
            if workspaceID == nil, active {
                BoardsProbe(computer: boardsComputer, linkUp: fleet?.primary?.model.connected == true)
            }
        }
        // Whether this computer has squads, for the Legion row.
        .task(id: "\(active)|\(app.connectionGeneration)|\(app.legionTick)|\(workspaceID ?? "")|\(boardsComputer ?? "")") {
            guard active, workspaceID == nil, boardsComputer == nil, let b = app.backend(on: nil) else {
                if !active { return }
                legionSquads = nil
                return
            }
            if let squads = try? await LegionAPI(backend: b).squads() { legionSquads = squads.count }
        }
    }

    private func pageDev(_ page: some View) -> some View {
        page
        #if DEBUG
        // A search already typed, for a simulator run: BINY_DEV_HERDR_SEARCH=<query>.
        .onAppear { if let q = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_SEARCH"], query.isEmpty { query = q } }
        // BINY_DEV_HERDR_NEWWS=1|browse|folders: the New Workspace sheet opens (walking the Mac's folders, or with More Folders open).
        .task {
            guard ProcessInfo.processInfo.environment["BINY_DEV_HERDR_NEWWS"] != nil else { return }
            try? await Task.sleep(for: .seconds(1))
            creatingWorkspace = true
        }
        // BINY_DEV_HERDR_FOLDERS=<workspace>: that workspace's Folders sheet opens.
        .task {
            guard let id = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_FOLDERS"] else { return }
            try? await Task.sleep(for: .seconds(1.5))
            foldersOf = fleet?.snapshot.workspace(id)
        }
        // BINY_DEV_HERDR_WORKTREE=<workspace>: that workspace's Worktree sheet opens.
        .task {
            guard let id = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_WORKTREE"] else { return }
            try? await Task.sleep(for: .seconds(1.5))
            worktreeOf = fleet?.snapshot.workspace(id)
        }
        .task {
            guard !DevFlags.simulator.isEmpty else { return }
            try? await Task.sleep(for: .seconds(2))
            if DevFlags.simulator == "list" {
                simulatorsShown = true
            } else {
                simulator = SimulatorDevice(["udid": .string(DevFlags.simulator), "name": "iPhone 17 Pro", "state": "Booted", "family": "iPhone"])
            }
        }
        #endif
    }

    private func pageSheets(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot) -> some View {
        page
        .sheet(isPresented: $creatingWorkspace) {
            // On the computer on screen, or the one the list is filtered
            // to; with several listed, the sheet picks among them.
            if let agents, let first = workspaceTarget(agents, snapshot) {
                let up = agents.members.filter { $0.model.connected && $0.model.herdrOnline }
                NewWorkspaceSheet(computers: up.contains { $0.id == first.id } ? up : [first] + up, computerID: first.id, folders: folders) { target, ws, pane in
                    selected = ws.map { HerdrScope.scoped($0, target.scope) } ?? selected
                    if let pane { app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(pane, target.scope)) }
                }
            }
        }
        .sheet(item: $foldersOf) { ws in
            let member = fleet?.member(for: ws.id)
            MoreFoldersSheet(title: ws.title, initial: ws.extraDirs,
                             api: member.flatMap { $0.scope == nil ? nil : BinyAPI(backend: $0.model.backend) }) { dirs in
                guard let fleet else { throw AgentError(message: String(localized: "That computer isn't connected.")) }
                return try await fleet.setWorkspaceDirs(ws, dirs)
            }
        }
        .sheet(item: $worktreeOf) { ws in
            WorktreeSheet(title: ws.title, initial: ws.worktree) { on, base in
                guard let fleet else { throw AgentError(message: String(localized: "That computer isn't connected.")) }
                return try await fleet.setWorktree(ws, on: on, base: base)
            }
        }
    }

    private func pageSearch(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot, hits: [SearchHit]?) -> some View {
        page
        .modifier(AgentListSearch(query: $query, sidebar: sidebarSelection != nil, openPage: sidebarSelection?.wrappedValue, focusRequest: searchFocus, on: !asSide))
        .onChange(of: searchFocus) { _, _ in
            guard asSide else { return }
            withAnimation(Motion.snappy) { sideSearchShown = true }
            sideSearchFocused = true
        }
        // ⌘K or / from a hardware keyboard, as on the desktop.
        .background { searchShortcuts }
        // The chats' own words, asked of the computer once typing pauses.
        .task(id: query) {
            let q = query.trimmingCharacters(in: .whitespaces)
            guard q.count >= 2, let agents else {
                contentHits = [:]
                contentSearching = false
                return
            }
            contentSearching = true
            defer { if !Task.isCancelled { contentSearching = false } }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            let found = await agents.searchChats(q)
            if !Task.isCancelled { contentHits = found }
        }
        .overlay {
            if let hits, hits.isEmpty, !snapshot.workspaces.isEmpty {
                if contentSearching {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Searching…")
                            .font(.subheadline)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                } else {
                    ContentUnavailableView.search(text: query.trimmingCharacters(in: .whitespaces))
                }
            } else if agents?.connected != true, snapshot.workspaces.isEmpty {
                AgentsConnectingOverlay { agents?.kick() }
            } else if snapshot.workspaces.isEmpty, agents?.herdrOnline == true {
                ContentUnavailableView {
                    Label("No workspaces", systemImage: "square.stack.3d.up.slash")
                } description: {
                    Text("Open a folder on your computer to start an agent in it.")
                } actions: {
                    Button("New Workspace") { creatingWorkspace = true }.buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                }
            }
        }
    }

    private func pageDialogs(_ page: some View, agents: AgentFleet?, snapshot: HerdrSnapshot) -> some View {
        page
        .modifier(TabDialogs(agents: agents, renaming: $renaming, closing: $closing, renamingSpace: $renamingSpace, closingSpace: $closingSpace, startError: $startError))
        .modifier(PRMergeDialog(agents: agents?.primary?.model, merging: $merging))
        .leadHandOff(context: handOff, isPresented: $handOffShown)
        .alert("Couldn't archive the chat", isPresented: Binding(get: { archiveError != nil }, set: { if !$0 { archiveError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(archiveError ?? "")
        }
        .alert("Couldn't change the worktree setting", isPresented: Binding(get: { worktreeError != nil }, set: { if !$0 { worktreeError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(worktreeError ?? "")
        }
        .confirmationDialog("Later", isPresented: Binding { snoozing != nil } set: { if !$0 { snoozing = nil } }, presenting: snoozing) { tab in
            ForEach(LaterChoice.all(from: .now), id: \.date) { choice in
                Button(choice.title) { setLater(tab, choice.date) }
            }
        }
        .overlay(alignment: .bottom) {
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
        .task(id: toast?.id) {
            guard toast != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            withAnimation(Motion.snappy) { toast = nil }
        }
    }

    /// The list on screen is last time's while the computer isn't
    /// answering, and the title says so.
    private func linkNote(_ agents: AgentFleet?, _ snapshot: HerdrSnapshot) -> String? {
        guard let agents, !snapshot.workspaces.isEmpty else { return nil }
        if agents.herdrOnline == false { return String(localized: "herdr isn't running") }
        return agents.connected ? nil : String(localized: "Reconnecting…")
    }

    @ViewBuilder
    private func rows(online: Bool, offlineReason: String?, snapshot: HerdrSnapshot, urgent: [HerdrPane], hits: [SearchHit]?) -> some View {
        if !online, let one = fleet?.single?.model, let setup = one.herdrSetup, setup.phase != .unsupported {
            CoreSetupRow(setup: setup, agents: one)
                .listRowBackground(Color.clear)
        } else if !online {
            VStack(alignment: .leading, spacing: 4) {
                Label("herdr isn't running on this computer", systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(Theme.Status.waiting)
                if let reason = offlineReason {
                    Text(reason)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
            .listRowBackground(Color.clear)
        }
        // The workspace bar sits in a header, never a row: a cell masks its content to its rounded box, which clipped
        // the glass's soft edge into a grey slab. The strips don't clip
        // either, so the glass ends at its own shapes. The conversation
        // list starts right below. The section stays even when it has
        // nothing to show: a section coming or going in the same update
        // that closes or reorders a chat broke the list's batch update and
        // crashed the app. The boards and the legion are on the cards' last
        // line, or in a row of this section's own: a section of their own
        // stood a whole section gap below the bar (X: @JonahFu).
        let cardRows = cardsAsRows(snapshot)
        let links = links
        Section {
            // Cards as rows of their own: the list slides them in and out
            // as the grid opens and closes (WorkspaceCardsPlacement).
            if cardRows {
                workspaces(snapshot, links: hits == nil ? links : [])
            }
            if hits == nil, !cardsShown(snapshot), !links.isEmpty {
                ListLinkStripRow(links: links, inset: boxGutter, placement: cardsPlacement)
            }
        } header: {
            if (workspaceID == nil && snapshot.workspaces.count > 1 && !cardRows) || heading {
                VStack(alignment: .leading, spacing: 14) {
                    // An iPad's sidebar is too narrow for the title beside
                    // the bar's buttons: it heads the list instead.
                    if heading {
                        RouteHeading(title: title(snapshot), menuShown: menuShown(snapshot), mark: "HerdrMark") {
                            spaceMenu(snapshot)
                        }
                        .padding(.horizontal, Theme.Spacing.gutter)
                    }
                    if workspaceID == nil, snapshot.workspaces.count > 1, !cardRows {
                        workspaces(snapshot, links: hits == nil ? links : [])
                    }
                }
                .textCase(nil)
                .foregroundStyle(Theme.Text.primary)
                // The sidebar's headers sit 16pt further in than listRowInsets
                // clears; pulling back (less the rows' own inset) lines the
                // title and the bar up with the chats. A phone
                // keeps the list's own header margin, the one "Chats" and the
                // rows below start at.
                .listRowInsets(sidebarSelection != nil && !rail ? EdgeInsets() : nil)
                .padding(.leading, heading ? rowInset - 16 : 0)
                .padding(.bottom, 4)
            }
        }
        .id(Self.topRowID)
        if let hits {
            // A search finds chats wherever they are: pinned, waiting on
            // you, put off until later. One section, no folds.
            Section {
                ForEach(hits) { hit in tabRow(hit.tab, snapshot: snapshot, route: hit.route, snippet: hit.snippet) }
            }
            .listSectionSeparator(.hidden)
        } else {
            migrateSection
            pinnedSection(snapshot)
            // By workspace too, as on the desktop: what waits on you comes
            // first, whichever workspace or pin it is under.
            needsYouSection(snapshot, urgent: urgent)
            if byWorkspace {
                snoozedSection(snapshot)
                workspaceSections(snapshot)
            } else {
                attentionSections(snapshot, urgent: urgent)
            }
            laterSection(snapshot)
            boardsEndSection
            archivedSection
        }
    }

    // MARK: Search

    struct SearchHit: Identifiable {
        let tab: HerdrTab
        /// A chat waiting on you opens the pane that asked, as under Needs You.
        let route: String?
        /// The words of the chat the query matched, when they did.
        var snippet: String?
        var id: String { tab.id }
    }

    /// The chats the query finds in the spaces shown, in the list's own
    /// order: Pinned, Needs You, then Working and Settled (or each space's
    /// chats), then Later.
    private func searchHits(_ snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> [SearchHit] {
        let later = later
        let spaces = shown(snapshot)
        let ids = Set(spaces.map(\.id))
        let needs = AgentAttention.needsYou(snapshot, urgent: urgent, under: swarmNest(snapshot))
        var routes: [String: String] = [:]
        for row in needs { routes[row.tab.id] = AgentRoute.pane(row.pane.id) }
        var order = pinnedTabs(snapshot).filter { later[$0.id] == nil } + needs.map(\.tab)
        if byWorkspace {
            order += spaces.flatMap { snapshot.tabs(in: $0, sortedBy: chatSort) }
        } else {
            let split = AgentAttention.split(snapshot, workspaces: spaces, sort: chatSort, urgent: urgent, pin: pin, pinned: Set(pinnedIDs).union(later.keys), under: swarmNest(snapshot), activeLeadPanes: app.workingHerdrLeadPaneIds)
            order += split.working + split.settled
        }
        order += later.sorted { $0.value < $1.value }.compactMap { snapshot.tab($0.key) }
        // Anything the sections above leave out is still found, last.
        order += spaces.flatMap { snapshot.tabs(in: $0, sortedBy: chatSort) }
        let agents = fleet
        let nest = swarmNest(snapshot)
        let shownOrder = order.filter { ids.contains($0.workspaceID) }
        // What the chats said, by tab: the pane that said it opens.
        var said: [String: (pane: String, snippet: String)] = [:]
        for (pane, snippet) in contentHits {
            if let p = snapshot.pane(pane), said[p.tabID] == nil { said[p.tabID] = (pane, snippet) }
        }
        var out = AgentSearch.filter(shownOrder, query: query, in: snapshot) { agents?.pr(for: $0, in: snapshot)?.target.pr }
            .map { SearchHit(tab: $0, route: routes[$0.id], snippet: said[$0.id]?.snippet) }
        // Then the chats found only by their words, in the list's order.
        var seen = Set(out.map(\.tab.id))
        for tab in shownOrder where said[tab.id] != nil && seen.insert(tab.id).inserted {
            out.append(SearchHit(tab: tab, route: routes[tab.id] ?? said[tab.id].map { AgentRoute.pane($0.pane) }, snippet: said[tab.id]?.snippet))
        }
        // A swarm's worker found is its coordinator's chat, where the
        // worker is listed; the hit opens the worker's own pane.
        var once = Set<String>()
        return out.compactMap { hit in
            guard let lead = nest[hit.tab.id].flatMap({ snapshot.tab($0) }) else {
                return once.insert(hit.tab.id).inserted ? hit : nil
            }
            guard once.insert(lead.id).inserted else { return nil }
            let pane = snapshot.leadPane(in: hit.tab).flatMap { $0.agent != nil ? $0 : nil }
            return SearchHit(tab: lead, route: hit.route ?? pane.map { AgentRoute.pane($0.id) }, snippet: hit.snippet)
        }
    }

    // MARK: Later

    /// The list itself, with what floats over it: the queue pill once
    /// Needs You scrolled away, and the time × project scrubber.
    @ViewBuilder
    private func scrollingList(agents: AgentFleet?, snapshot: HerdrSnapshot, urgent: [HerdrPane], later: [String: Date], hits: [SearchHit]?) -> some View {
        ScrollViewReader { proxy in Group {
            if sidebarSelection != nil {
                List { rows(online: agents?.herdrOnline ?? true, offlineReason: agents?.herdrOfflineReason, snapshot: snapshot, urgent: urgent, hits: hits) }
                    .listStyle(.sidebar)
                    // The sidebar's own margins are for a narrow column with
                    // a window edge beside it; a whole phone screen with the
                    // rail clearing the right edge needs only the page's.
                    .contentMargins(.leading, rail ? 0 : nil, for: .scrollContent)
                    // One space's chats have no header under the bar, and
                    // the sidebar's gap between sections stood empty there.
                    .listSectionSpacing(rail ? .compact : .default)
                    .onScrolledPast(40) { headingGone = $0 }
            } else {
                // Rows straight on the page, no card behind them.
                // Grouped, not plain: a plain list pins its headers, and
                // the workspace bar would stick to the top.
                List { rows(online: agents?.herdrOnline ?? true, offlineReason: agents?.herdrOfflineReason, snapshot: snapshot, urgent: urgent, hits: hits) }
                    .listStyle(.grouped)
                    .modifier(PullPast(on: asSide) { sidePulled($0) })
                    // The search field, at the band's foot over the rows
                    // (BandCollapse), as over the chats' list.
                    .onScrollMovement { if !$0, asSide { searchCollapse.settle() } }
                    .onChange(of: sideSearchInList, initial: true) { _, on in searchCollapse.makeRoom(on) }
                    .background { if asSide { ListScrollViewFinder(collapse: searchCollapse) } }
                    .overlay(alignment: .top) {
                        if sideSearchInList {
                            SearchFieldSlot(collapse: searchCollapse, fill: Theme.Surface.background) {
                                sideSearch
                                    .padding(.horizontal, Theme.Spacing.gutter)
                                    .padding(.bottom, 6)
                            }
                            .transition(.opacity.animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)))
                        }
                    }
            }
        }
        // The list only: applied outside `.computerCover` / `.simulatorLauncher` /
        // `.sheet`, SwiftUI propagates `\.refresh` into every presented cover and
        // attaches a `UIRefreshControl` (forcing `alwaysBounceVertical = true`)
        // to horizontal scroll bars like `ScreenQuickRow`.
        .refreshable { agents?.kick() }
        .coordinateSpace(.named("herdrList"))
        .onScrolledPast(trayEnd(urgent: urgent)) { gone in
            if gone != trayGone { withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)) { trayGone = gone } }
        }
        #if DEBUG
        // BINY_DEV_HERDR_SCROLL=<tab>: the list scrolled to that chat (the pill shows).
        .task {
            guard let tab = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_SCROLL"] else { return }
            try? await Task.sleep(for: .seconds(1.5))
            earlierFolded = false
            scrollTarget = Self.rowID(tab)
        }
        #endif
        .onChange(of: scrollTarget) { _, id in
            guard let id else { return }
            // After the update that unfolded or filtered the list has laid
            // the row out.
            Task {
                try? await Task.sleep(for: .milliseconds(80))
                withAnimation(.timingCurve(0.77, 0, 0.175, 1, duration: 0.3)) { proxy.scrollTo(id, anchor: .top) }
                scrollTarget = nil
            }
        }
        }
        .overlay(alignment: .top) {
            if trayGone, hits == nil, !editMode.isEditing, let agents {
                QueuePill(blocked: urgent.filter { later[$0.tabID] == nil }.count, done: doneUnread(agents, snapshot).count) {
                    Haptics.selection()
                    scrollTarget = pillTarget(agents, snapshot: snapshot, urgent: urgent)
                }
                .padding(.top, 6)
                .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: .top)))
            }
        }
        .overlay {
            if hits == nil, !byWorkspace, !editMode.isEditing, let grid = scrubGrid(snapshot, urgent: urgent) {
                AgentScrubber(grid: grid) { tab, row, column in land(on: tab, row: row, column: column, snapshot: snapshot) }
                    .coordinateSpace(.named("agentScrub"))
            }
        }
    }

    private var searchShortcuts: some View {
        ZStack {
            Button { searchFocus += 1 } label: { EmptyView() }.keyboardShortcut("k", modifiers: .command)
            Button { searchFocus += 1 } label: { EmptyView() }.keyboardShortcut("/", modifiers: [])
        }
        .frame(width: 0, height: 0)
        .opacity(0)
        .accessibilityHidden(true)
    }

    /// The chats put off until later, and until when; the ones whose time
    /// has come are back in the list.
    private var later: [String: Date] { laterUntil.filter { $0.value > clock } }

    private var laterUntil: [String: Date] {
        get {
            var out: [String: Date] = [:]
            for line in laterRaw.split(separator: "\n") {
                let parts = line.split(separator: "\t")
                if parts.count == 2, let t = Double(parts[1]) { out[String(parts[0])] = Date(timeIntervalSince1970: t) }
            }
            return out
        }
        nonmutating set {
            laterRaw = newValue.sorted { $0.key < $1.key }.map { "\($0.key)\t\(Int($0.value.timeIntervalSince1970))" }.joined(separator: "\n")
        }
    }

    /// Puts a chat off until `date`, or back in the list for nil.
    private func setLater(_ tab: HerdrTab, _ date: Date?) {
        Haptics.selection()
        let before = laterUntil[tab.id]
        clock = .now
        withAnimation(Motion.snappy) {
            laterUntil[tab.id] = date
            if let date {
                toast = UndoNote(text: String(localized: "Moved to Later · \(LaterChoice.when(date))")) {
                    laterUntil[tab.id] = before
                }
            }
        }
    }

    /// Takes what a chat waits for out of Needs You, until it waits again.
    private func handle(_ pane: HerdrPane) {
        guard let agents = fleet else { return }
        Haptics.selection()
        withAnimation(Motion.snappy) {
            guard let key = agents.markHandled(pane) else { return }
            toast = UndoNote(text: String(localized: "Marked as handled")) { agents.unmarkHandled(key) }
        }
    }

    /// Panes with an active server-side scheduled_resume (auto-snoozed on rate
    /// limit or manually snoozed), keyed by tab id: worked out once a render
    /// (AgentsFrozenState.index), for the snapshot the render shows.
    private func snoozedPanes(in snapshot: HerdrSnapshot) -> [String: HerdrPane] { frozen.snoozed }

    @ViewBuilder
    private func snoozedSection(_ snapshot: HerdrSnapshot) -> some View {
        let snz = snoozedPanes(in: snapshot)
        let spaces = Set(shown(snapshot).map(\.id))
        let nest = swarmNest(snapshot)
        let ordered = snz.values
            .filter { p in snapshot.tab(p.tabID).map { spaces.contains($0.workspaceID) } == true }
            .sorted { ($0.scheduledResume?.sendAt ?? .distantFuture) < ($1.scheduledResume?.sendAt ?? .distantFuture) }
        let tabs = editMode.isEditing ? [] : ordered.compactMap { snapshot.tab($0.tabID) }
        Section {
            if !snoozedFolded {
                ForEach(tabs) { tab in
                    let kids = visibleKids(tab, snapshot: snapshot, nest: nest)
                    tabRow(tab, snapshot: snapshot, kids: kids, dimmed: true, foldKey: "snoozed")
                        .foldingRow(folds, "snoozed")
                    agentRows(tab, kids: kids, dimmed: true, foldKey: "snoozed")
                }
            }
        } header: {
            if !tabs.isEmpty {
                foldHeader("Snoozed", key: "snoozed", count: tabs.count, folded: $snoozedFolded)
            }
        }
        .listSectionSeparator(.hidden)
    }

    /// The chats put off, out of the way at the bottom, dimmed, each with
    /// when it comes back. The section stays when empty, as the others do.
    @ViewBuilder
    private func laterSection(_ snapshot: HerdrSnapshot) -> some View {
        let later = later
        let spaces = Set(shown(snapshot).map(\.id))
        let nest = swarmNest(snapshot)
        let tabs = editMode.isEditing ? [] : later.sorted { $0.value < $1.value }.compactMap { snapshot.tab($0.key) }.filter { spaces.contains($0.workspaceID) }
        Section {
            if !laterFolded {
                ForEach(tabs) { tab in
                    let kids = visibleKids(tab, snapshot: snapshot, nest: nest)
                    tabRow(tab, snapshot: snapshot, kids: kids, dimmed: true, foldKey: "later")
                        .foldingRow(folds, "later")
                    agentRows(tab, kids: kids, dimmed: true, foldKey: "later")
                }
            }
        } header: {
            if !tabs.isEmpty {
                foldHeader("Later", key: "later", count: tabs.count, folded: $laterFolded)
            }
        }
        .listSectionSeparator(.hidden)
    }

    /// The note about moving each computer's old herdr chats into Herdr
    /// Core, as at the top of the desktop's agents list. The section stays
    /// when it has nothing to show (see rows()).
    private var migrateSection: some View {
        let agents = fleet
        let closed = Set(migrateClosed.split(separator: "\n").map(String.init))
        let notes = editMode.isEditing ? [] : (agents?.members ?? []).filter { $0.model.migration?.shown(closed: closed.contains($0.id)) == true }
        return Section {
            ForEach(notes, id: \.id) { m in
                if let migration = m.model.migration {
                    MigrateNote(migration: migration, computer: agents?.many == true ? m.title : nil, snapshot: m.model.snapshot) {
                        Haptics.selection()
                        Task { await m.model.migrate() }
                    } close: {
                        migrateClosed = closed.union([m.id]).sorted().joined(separator: "\n")
                    } open: { pane in
                        app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(pane, m.scope))
                    }
                    .padding(.horizontal, rowInset)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
            }
        }
        .listSectionSeparator(.hidden)
    }

    /// The chats the Mac archived, one row at the very bottom that opens
    /// them: with one workspace showing, only that workspace's. The section
    /// stays when there are none, as the others do.
    @ViewBuilder
    private var archivedSection: some View {
        let agents = fleet
        // The snapshot this pass shows: held under a page, the live one
        // isn't read (PM-382).
        let space = current(frozen.snapshot)
        let count = editMode.isEditing ? 0 : agents?.archivedCount(in: space) ?? 0
        let route = space.map { AgentRoute.archived(in: $0.id) } ?? agents?.archiveRoute ?? AgentRoute.archived
        Section {
            if count > 0 {
                pick(route) {
                    ListLinkRow(title: String(localized: "Archived"), systemImage: "archivebox", count: count)
                        .padding(.horizontal, rowInset)
                }
                .listRowBackground(rowBackground(route))
            }
        }
        .listSectionSeparator(.hidden)
    }

    /// Where the More menu's Archived goes: the workspace showing, when it
    /// has archived chats, or all of them.
    private func archivedEntry(_ snapshot: HerdrSnapshot) -> (route: String, count: Int)? {
        guard !editMode.isEditing, let agents = fleet, let total = agents.archivedCount(in: nil), total > 0 else { return nil }
        if let ws = current(snapshot), let n = agents.archivedCount(in: ws), n > 0 {
            return (AgentRoute.archived(in: ws.id), n)
        }
        return (agents.archiveRoute, total)
    }

    /// Hand off… for the tab's agent, as desktop's sidebar menu has it;
    /// not for a plain terminal, nor while its computer is out of reach.
    @ViewBuilder
    private func handOffButton(_ tab: HerdrTab, snapshot: HerdrSnapshot) -> some View {
        if let agents = fleet, !agents.isOffline(tab.id),
           let lead = snapshot.leadPane(in: tab), lead.agent != nil,
           let context = LeadContext.herdr(pane: lead.id, scope: HerdrScope.split(lead.id).scope) {
            Button(String(localized: "lead.handoff.menu", defaultValue: "Hand Off…"), systemImage: "arrowshape.turn.up.right") {
                handOff = context
                handOffShown = true
            }
        }
    }

    /// Closes the tab on the Mac and keeps its agent's session to open
    /// again; for agents whose sessions open again, on a Mac that archives.
    @ViewBuilder
    private func archiveButton(_ tab: HerdrTab, snapshot: HerdrSnapshot) -> some View {
        let panes = snapshot.panes(in: tab)
        if let agents = fleet, agents.canArchive(tab.id),
           let lead = snapshot.leadPane(in: tab), lead.agent != nil, HerdrArchivedChat.canArchive(lead.agent) {
            Button("Archive", systemImage: "archivebox") {
                Haptics.selection()
                Task {
                    do {
                        try await agents.archiveChat(lead)
                        // Its tab is gone for good: its pin goes with it, unless
                        // other panes keep the tab open.
                        if panes.count <= 1, pinnedIDs.contains(tab.id) { setPinned(tab, false) }
                    } catch {
                        Haptics.notify(.error)
                        archiveError = error.localizedDescription
                    }
                }
            }
        }
    }

    /// What the row says beside the chat, finer than herdr's status.
    private func note(_ tab: HerdrTab, snapshot: HerdrSnapshot) -> RowNote? {
        if let pane = snoozedPanes(in: snapshot)[tab.id], let sr = pane.scheduledResume {
            return .snoozed(sr.sendAt, !sr.isManualWakeOnly)
        }
        if let until = later[tab.id] { return .later(until) }
        let panes = snapshot.panes(in: tab)
        if let blocked = panes.first(where: { $0.agent != nil && $0.agentStatus == .blocked }) {
            switch blocked.blockedKind {
            case "ask": return .answer
            case "approve": return .approval
            case "usage_limit": return .usageLimit
            case "disconnected": return .exited
            default: return nil
            }
        }
        let handled = fleet?.handled ?? []
        if panes.contains(where: { $0.exited && !handled.contains($0.attentionKey ?? "") }), !panes.contains(where: { $0.agent != nil }) {
            return .exited
        }
        return nil
    }

    /// The agents waiting on you, questions first, as rows like the rest:
    /// a row opens the pane that asked. The section stays when empty, as
    /// the header's does.
    @ViewBuilder
    private func needsYouSection(_ snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> some View {
        let rows = AgentAttention.needsYou(snapshot, urgent: urgent, under: swarmNest(snapshot))
        let shown = needsYouAll ? rows : Array(rows.prefix(Self.trayRows))
        Section {
            if !needsYouFolded {
                ForEach(shown, id: \.tab.agentsNeedsRowID) { row in
                    tabRow(row.tab, snapshot: snapshot, route: AgentRoute.pane(row.pane.id))
                        .foldingRow(folds, "needsYou")
                        .id(Self.needsRowID(row.tab.id))
                }
                if rows.count > Self.trayRows {
                    Button {
                        Haptics.selection()
                        withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25)) { needsYouAll.toggle() }
                    } label: {
                        Text(needsYouAll ? String(localized: "Show Fewer") : String(localized: "\(rows.count - Self.trayRows) more"))
                            .font(.subheadline)
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, rowInset)
                    .listRowBackground(Color.clear)
                    .foldingRow(folds, "needsYou")
                }
            }
        } header: {
            if !rows.isEmpty {
                foldHeader("Needs You", key: "needsYou", count: rows.count, folded: $needsYouFolded)
            }
        }
        .listSectionSeparator(.hidden)
    }

    /// The Mac's pins, or the phone's own for an older Biny. Setting it
    /// changes the phone's own.
    private var pinnedIDs: [String] {
        get { fleet?.pinned ?? pinnedRaw.split(separator: "\n").map(String.init) }
        nonmutating set { pinnedRaw = newValue.joined(separator: "\n") }
    }

    private func setPinned(_ tab: HerdrTab, _ on: Bool) {
        Haptics.selection()
        if let agents = fleet, agents.keepsPins(tab.id) {
            Task {
                do { try await agents.setPinned(tab.id, on) } catch { Haptics.notify(.error) }
            }
            return
        }
        withAnimation(Motion.snappy) {
            pinnedIDs = pinnedIDs.filter { $0 != tab.id } + (on ? [tab.id] : [])
        }
    }

    /// The Mac's pinned workspaces, or the phone's own for an older Biny.
    private var pinnedWorkspaceIDs: [String] {
        get { fleet?.pinnedWorkspaces ?? pinnedWorkspacesRaw.split(separator: "\n").map(String.init) }
        nonmutating set { pinnedWorkspacesRaw = newValue.joined(separator: "\n") }
    }

    private func isWorkspacePinned(_ ws: HerdrWorkspace) -> Bool {
        let ids = Set(pinnedWorkspaceIDs)
        return ws.ids.contains(where: ids.contains)
    }

    private func setWorkspacePinned(_ ws: HerdrWorkspace, _ on: Bool) {
        Haptics.selection()
        if let agents = fleet, agents.keepsWorkspacePins(ws.id) {
            Task {
                do { try await agents.setWorkspacePinned(ws, on) } catch { Haptics.notify(.error) }
            }
            return
        }
        let ids = Set(ws.ids)
        withAnimation(Motion.snappy) {
            pinnedWorkspaceIDs = pinnedWorkspaceIDs.filter { !ids.contains($0) } + (on ? [ws.id] : [])
        }
    }

    private func pinItem(_ ws: HerdrWorkspace) -> AttachMenuItem {
        let on = isWorkspacePinned(ws)
        return AttachMenuItem(title: on ? String(localized: "Unpin") : String(localized: "Pin"), image: on ? "pin.slash" : "pin") { setWorkspacePinned(ws, !on) }
    }

    /// Each swarm worker's or child terminal's tab to its coordinator's/parent's,
    /// for those listed under their lead's row: only when neither was put off
    /// until later and the lead's workspace is visible in the current filter.
    /// Which chat each nested chat sits under, as worked out for this render.
    private func swarmNest(_ snapshot: HerdrSnapshot) -> [String: String] { frozen.nest }

    private func workOutSwarmNest(_ snapshot: HerdrSnapshot) -> [String: String] {
        guard let under = fleet?.swarmUnder(in: snapshot), !under.isEmpty else { return [:] }
        let later = later
        let spaces = Set(shown(snapshot).map(\.id))
        return under.filter { child, parent in
            later[child] == nil && later[parent] == nil &&
            snapshot.tab(parent).map { spaces.contains($0.workspaceID) } == true
        }
    }

    /// The pinned chats of the spaces shown, in the order they were pinned.
    private func pinnedTabs(_ snapshot: HerdrSnapshot) -> [HerdrTab] {
        let spaces = Set(shown(snapshot).map(\.id))
        let nest = swarmNest(snapshot)
        return pinnedIDs.compactMap { snapshot.tab($0) }.filter { spaces.contains($0.workspaceID) && nest[$0.id] == nil }
    }

    /// The chats pinned to the top. Reordering shows every chat in its
    /// workspace instead, so none is listed twice. The section stays when
    /// empty, as the header's does.
    @ViewBuilder
    private func pinnedSection(_ snapshot: HerdrSnapshot) -> some View {
        let later = later
        let snz = snoozedPanes(in: snapshot)
        let nest = swarmNest(snapshot)
        let tabs = editMode.isEditing ? [] : pinnedTabs(snapshot).filter { later[$0.id] == nil && snz[$0.id] == nil }
        Section {
            if !pinnedFolded {
                ForEach(tabs, id: \.agentsPinRowID) { tab in
                    let kids = visibleKids(tab, snapshot: snapshot, nest: nest)
                    tabRow(tab, snapshot: snapshot, kids: kids, foldKey: "pinned")
                        .foldingRow(folds, "pinned")
                        .id(Self.pinRowID(tab.id))
                    agentRows(tab, kids: kids, foldKey: "pinned")
                }
            }
        } header: {
            if !tabs.isEmpty {
                foldHeader("Pinned", key: "pinned", count: tabs.count, folded: $pinnedFolded)
            }
        }
        .listSectionSeparator(.hidden)
    }

    @ViewBuilder
    private func workspaceSections(_ snapshot: HerdrSnapshot) -> some View {
        let pins = editMode.isEditing ? [] : Set(pinnedIDs).union(later.keys)
        // Reordering moves tabs: a swarm's workers are rows of their own then.
        let nest = editMode.isEditing ? [:] : swarmNest(snapshot)
        let agents = fleet
        // By computer, then by workspace: each computer's name heads its
        // first workspace.
        let spaces = agents?.byComputer(shown(snapshot)) ?? shown(snapshot)
        let heads = agents?.computerHeads(spaces) ?? [:]
        let snz = snoozedPanes(in: snapshot)
        ForEach(spaces) { ws in
            Section {
                let tabs = snapshot.tabs(in: ws, sortedBy: chatSort).filter { !pins.contains($0.id) && nest[$0.id] == nil && (editMode.isEditing || snz[$0.id] == nil) }
                ForEach(tabs, id: \.agentsRowID) { tab in
                    let kids = editMode.isEditing ? KidVisibility.empty : visibleKids(tab, snapshot: snapshot, nest: nest)
                    tabRow(tab, snapshot: snapshot, kids: kids).id(Self.rowID(tab.id))
                    // Reordering moves tabs: their further agents wait.
                    if !editMode.isEditing { agentRows(tab, kids: kids) }
                }
                    // Drag to reorder, in herdr's own order only.
                    .onMove(perform: chatSort == .herdr ? { from, to in move(tabs, from: from, to: to) } : nil)
                if starting == ws.id {
                    StartingRow()
                        .padding(.horizontal, rowInset)
                        .listRowBackground(Color.clear)
                        .transition(.opacity.combined(with: .offset(y: -6)))
                }
            } header: {
                // A lone workspace is already the title; its chats still get
                // a label on a phone to part them from the list above.
                if current(snapshot) == nil || sidebarSelection == nil {
                    VStack(alignment: .leading, spacing: 10) {
                        if let computer = heads[ws.id] {
                            ComputerHeader(title: computer, offline: agents?.isOffline(ws.id) == true)
                        }
                        HStack(spacing: 5) {
                            if current(snapshot) == nil, isWorkspacePinned(ws) {
                                Image(systemName: "pin.fill")
                                    .font(.caption2)
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                            Text(current(snapshot) == nil ? (agents?.many == true ? ws.title : (agents?.workspaceTitle(ws, in: snapshot) ?? ws.title)) : String(localized: "Chats"))
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        .contextMenu { if current(snapshot) == nil { workspaceMenu(ws) } }
                    }
                    .textCase(nil)
                }
            }
            // The grouped style rules a section off edge to edge.
            .listSectionSeparator(.hidden)
        }
    }

    /// The section the tab a route opens is in now; none for one waiting on you.
    private func pinned(route: String, snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> (tab: String, working: Bool)? {
        let id: String? = if route.hasPrefix(AgentRoute.panePrefix) {
            snapshot.pane(String(route.dropFirst(AgentRoute.panePrefix.count)))?.tabID
        } else if route.hasPrefix(AgentRoute.tabPrefix) {
            String(route.dropFirst(AgentRoute.tabPrefix.count))
        } else { nil }
        let nest = swarmNest(snapshot)
        guard let id = id.map({ AgentAttention.home($0, nest) }), let tab = snapshot.tab(id),
              !urgent.contains(where: { AgentAttention.home($0.tabID, nest) == id }) else { return nil }
        return (id, AgentAttention.isWorking(tab, snapshot, under: nest, activeLeadPanes: app.workingHerdrLeadPaneIds))
    }

    /// Working, dimmed: nothing to do there yet; then Settled. Both stay
    /// in the list when empty, as the header section does, so a tab moving
    /// between them never adds or drops a section in the same update.
    @ViewBuilder
    private func attentionSections(_ snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> some View {
        let nest = swarmNest(snapshot)
        let snz = snoozedPanes(in: snapshot)
        let split = AgentAttention.split(snapshot, workspaces: shown(snapshot), sort: chatSort, urgent: urgent, pin: pin, pinned: Set(pinnedIDs).union(later.keys).union(snz.keys), under: nest, activeLeadPanes: app.workingHerdrLeadPaneIds)
        let open = sidebarSelection?.wrappedValue
        Section {
            if !workingFolded {
                ForEach(split.working, id: \.agentsRowID) { tab in
                    let kids = visibleKids(tab, snapshot: snapshot, nest: nest)
                    tabRow(tab, snapshot: snapshot, kids: kids, dimmed: route(for: tab, in: snapshot) != open, foldKey: "working")
                        .foldingRow(folds, "working")
                        .id(Self.rowID(tab.id))
                    agentRows(tab, kids: kids, dimmed: true, foldKey: "working")
                }
            }
            if starting != nil {
                StartingRow()
                    .padding(.horizontal, rowInset)
                    .listRowBackground(Color.clear)
                    .transition(.opacity.combined(with: .offset(y: -6)))
            }
        } header: {
            if !split.working.isEmpty || starting != nil {
                foldHeader("Working", key: "working", count: split.working.count, folded: $workingFolded)
            }
        }
        .listSectionSeparator(.hidden)
        snoozedSection(snapshot)
        // By when each chat last moved, newest first, when the computer
        // says; else one Settled section, as before. Four sections either
        // way, each there even when empty: a section coming or going in
        // the same update as a row moving crashed the list.
        let timed = timeSections(split.settled, snapshot: snapshot)
        ForEach(AgentTimeSection.allCases) { section in
            let tabs = timed[section] ?? []
            let key = Self.foldKey(section)
            let folded = foldBinding(section)
            Section {
                if !folded.wrappedValue {
                    ForEach(tabs, id: \.agentsRowID) { tab in
                        let kids = visibleKids(tab, snapshot: snapshot, nest: nest)
                        tabRow(tab, snapshot: snapshot, time: snapshot.knowsTimes, kids: kids, foldKey: key)
                            .foldingRow(folds, key)
                            .id(Self.rowID(tab.id))
                        agentRows(tab, kids: kids, foldKey: key)
                    }
                }
            } header: {
                if !tabs.isEmpty {
                    FoldHeader(title: LocalizedStringKey(snapshot.knowsTimes ? section.title : String(localized: "Settled")), count: tabs.count, folded: folds.looksFolded(key, folded.wrappedValue)) {
                        folds.toggle(key, folded: folded)
                    }
                }
            }
            .listSectionSeparator(.hidden)
        }
    }

    /// The settled chats by section: by time, newest first, when the
    /// computer says when chats moved; else all in the first, in order.
    private func timeSections(_ tabs: [HerdrTab], snapshot: HerdrSnapshot) -> [AgentTimeSection: [HerdrTab]] {
        guard snapshot.knowsTimes else { return [.today: tabs] }
        let dated = tabs.map { (tab: $0, at: snapshot.lastActive(of: $0)) }
        let ordered = chatSort == .name ? dated : dated.sorted { ($0.at ?? .distantPast) > ($1.at ?? .distantPast) }
        return Dictionary(grouping: ordered, by: { AgentTimeSection.of($0.at, now: clock) }).mapValues { $0.map(\.tab) }
    }

    private static func foldKey(_ section: AgentTimeSection) -> String {
        switch section {
        case .today: "settled"
        case .yesterday: "yesterday"
        case .week: "week"
        case .earlier: "earlier"
        }
    }

    private func foldBinding(_ section: AgentTimeSection) -> Binding<Bool> {
        switch section {
        case .today: $settledFolded
        case .yesterday: $yesterdayFolded
        case .week: $weekFolded
        case .earlier: $earlierFolded
        }
    }

    // MARK: Queue, pill and scrubber

    /// How many rows Needs You shows before "N more".
    static let trayRows = 3
    static let topRowID = "agents-top"
    static func rowID(_ tab: String) -> String { "agents-row-\(tab)" }
    /// A chat is listed twice when it waits on you or is pinned: each place
    /// has its own id.
    static func needsRowID(_ tab: String) -> String { "agents-needs-\(tab)" }
    static func pinRowID(_ tab: String) -> String { "agents-pin-\(tab)" }

    /// Where the pill takes you: the first chat waiting on you, else the
    /// newest finished one not yet read, its section unfolded. Not the top
    /// of the list: a page of one space has nothing there to scroll to, and
    /// finished chats sit further down (2026-11-27, iPad: a tap did nothing).
    private func pillTarget(_ agents: AgentFleet, snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> String {
        let later = later
        let needs = AgentAttention.needsYou(snapshot, urgent: urgent, under: swarmNest(snapshot))
        // What waits on you, less what was put off: the pill counts only that.
        if let row = needs.first(where: { later[$0.tab.id] == nil }) {
            needsYouFolded = false
            return Self.needsRowID(row.tab.id)
        }
        let nest = swarmNest(snapshot)
        guard let pane = doneUnread(agents, snapshot).first, let tab = snapshot.tab(AgentAttention.home(pane.tabID, nest)) else { return Self.topRowID }
        if pinnedTabs(snapshot).contains(where: { $0.id == tab.id }) {
            pinnedFolded = false
            return Self.pinRowID(tab.id)
        }
        if !byWorkspace {
            if AgentAttention.isWorking(tab, snapshot, under: nest, activeLeadPanes: app.workingHerdrLeadPaneIds) {
                workingFolded = false
            } else if let section = timeSections([tab], snapshot: snapshot).keys.first {
                foldBinding(section).wrappedValue = false
            }
        }
        return Self.rowID(tab.id)
    }

    /// About where Needs You ends: once scrolled past, the pill stands in.
    private func trayEnd(urgent: [HerdrPane]) -> CGFloat {
        let snapshot = frozen.snapshot
        let rows = min(AgentAttention.needsYou(snapshot, urgent: urgent, under: swarmNest(snapshot)).count, needsYouAll ? 99 : Self.trayRows + 1)
        return 120 + CGFloat(max(rows, 1)) * 62
    }

    /// Finished chats not yet read in the spaces shown, the queue's second half.
    private func doneUnread(_ agents: AgentFleet, _ snapshot: HerdrSnapshot) -> [HerdrPane] {
        let spaces = Set(shown(snapshot).map(\.id))
        let later = later
        return agents.doneUnread.filter { spaces.contains($0.workspaceID) && later[$0.tabID] == nil }
    }

    /// The scrubber's grid over the settled chats, when there are enough
    /// to need it and the computer says when they moved.
    private func scrubGrid(_ snapshot: HerdrSnapshot, urgent: [HerdrPane]) -> AgentScrubGrid? {
        guard snapshot.knowsTimes else { return nil }
        let split = AgentAttention.split(snapshot, workspaces: snapshot.workspaces, sort: chatSort, urgent: urgent, pin: pin, pinned: Set(pinnedIDs).union(later.keys), under: swarmNest(snapshot), activeLeadPanes: app.workingHerdrLeadPaneIds)
        // One space's page: its own chats, with no project columns.
        let tabs = workspaceID.map { id in split.settled.filter { $0.workspaceID == (snapshot.workspace(id)?.id ?? id) } } ?? split.settled
        guard tabs.count >= 12 else { return nil }
        let items = tabs.map { AgentScrubGrid.Item(tabID: $0.id, workspaceID: $0.workspaceID, date: snapshot.lastActive(of: $0)) }
        let grid = AgentScrubGrid(items: items, workspaces: workspaceID == nil ? snapshot.workspaces : [], maxColumns: sidebarSelection != nil ? 4 : 6, now: clock)
        return grid.rows.count > 1 || grid.columns.count > 1 ? grid : nil
    }

    /// Where the scrubber let go: that project shown (or every one), the
    /// section holding the chat unfolded, and the chat brought to the top.
    private func land(on tab: String, row: AgentScrubGrid.Row, column: AgentScrubGrid.Column, snapshot: HerdrSnapshot) {
        Haptics.impact(.light)
        if workspaceID == nil, selected != (column.workspaceID ?? "") {
            withAnimation(Motion.snappy) { selected = column.workspaceID ?? "" }
        }
        let section = AgentTimeSection.of(snapshot.tab(tab).flatMap { snapshot.lastActive(of: $0) }, now: clock)
        foldBinding(section).wrappedValue = false
        scrollTarget = Self.rowID(tab)
    }

    private func foldHeader(_ title: LocalizedStringKey, key: String, count: Int, folded: Binding<Bool>) -> some View {
        FoldHeader(title: title, count: count, folded: folds.looksFolded(key, folded.wrappedValue)) {
            folds.toggle(key, folded: folded)
        }
    }

    private func move(_ tabs: [HerdrTab], from: IndexSet, to offset: Int) {
        guard let agents = fleet, let i = from.first else { return }
        Haptics.impact(.light)
        Task { try? await agents.move(tabs[i], to: offset) }
    }

    /// Opens a page: on an iPad the one beside the sidebar, set straight
    /// in place. A NavigationLink in the sidebar is a navigation, and
    /// iPadOS plays the split view's column transition on every tap of one.
    @ViewBuilder
    private func pick<Label: View>(_ route: String, @ViewBuilder label: () -> Label) -> some View {
        if let sidebarSelection {
            Button {
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) { sidebarSelection.wrappedValue = route }
            } label: {
                label().frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
        } else {
            NavigationLink(value: route, label: label)
        }
    }

    private struct KidVisibility {
        let total: Int
        let shown: [HerdrPane]
        let folded: Int
        let hidden: Int
        let parentFolded: Bool
        var hasVisibleRows: Bool { !shown.isEmpty || folded > 0 }
        var canFoldParent: Bool { total > 0 }
        static let empty = KidVisibility(total: 0, shown: [], folded: 0, hidden: 0, parentFolded: false)
    }

    private var foldedParents: Set<String> { AgentAttention.decodeFoldedParents(foldedParentsRaw) }

    private func toggleParentFold(_ tabID: String) {
        Haptics.selection()
        var next = foldedParents
        if next.contains(tabID) { next.remove(tabID) } else { next.insert(tabID) }
        withAnimation(reduceMotion ? nil : Motion.snappy) {
            foldedParentsRaw = AgentAttention.encodeFoldedParents(next)
        }
    }

    private func tabRow(_ tab: HerdrTab, snapshot: HerdrSnapshot, route: String? = nil, snippet: String? = nil, time: Bool = false, kids: KidVisibility? = nil, dimmed: Bool = false, foldKey: String? = nil) -> some View {
        let route = route ?? self.route(for: tab, in: snapshot)
        let agents = fleet
        let waiting = later[tab.id] == nil ? frozen.waiting[tab.id] : nil
        let found = agents?.pr(for: tab, in: snapshot)
        let pr = found.map { PRTarget(pr: $0.target.pr, pane: $0.target.pane, agents: $0.agents) }
        let at = time ? snapshot.lastActive(of: tab).map { AgentTimeSection.rowTime($0, now: clock) } : nil
        let hasKids = kids?.hasVisibleRows == true
        let canFoldParent = kids?.canFoldParent == true
        let leadWorking = !app.workingHerdrLeadPaneIds.isEmpty && snapshot.panes(in: tab).contains {
            $0.agent != nil && !$0.sleeping && $0.agentStatus != .blocked && app.workingHerdrLeadPaneIds.contains($0.id)
        }
        let rowContent = TabRow(snapshot: snapshot, tab: tab, muted: agents?.tabMuted(tab) == true, read: agents?.isReadDone(tab, in: snapshot) == true, note: note(tab, snapshot: snapshot), pr: pr?.pr, landed: agents?.landed(for: tab, in: snapshot), ongoing: agents?.rowOngoing(for: tab, in: snapshot), time: at, snippet: snippet, query: snippet == nil ? nil : query,
                                computer: agents?.computer(of: tab.id), offline: agents?.many == true && agents?.isOffline(tab.id) == true, workingOverride: leadWorking)
        return Group {
            if canFoldParent, let kids {
                HStack(spacing: 8) {
                    if let sidebarSelection {
                        Button {
                            var t = Transaction()
                            t.disablesAnimations = true
                            withTransaction(t) { sidebarSelection.wrappedValue = route }
                        } label: {
                            rowContent.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.pressableRow)
                    } else {
                        Button {
                            app.requestedPush = true
                            app.requestedThreadId = route
                        } label: {
                            rowContent.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    ParentFoldButton(count: kids.hidden, folded: kids.parentFolded, tabID: tab.id) {
                        toggleParentFold(tab.id)
                    }
                    .buttonStyle(.borderless)
                }
                .padding(.horizontal, rowInset)
            } else {
                pick(route) {
                    rowContent
                        .padding(.horizontal, rowInset)
                }
            }
        }
            .opacity(dimmed ? 0.55 : 1)
            .alignmentGuide(.listRowSeparatorLeading) { d in hasKids ? d[.leading] + AgentPaneRow.indent : d[.leading] }
            .listRowBackground(treeRowBackground(route: route, role: hasKids ? .parent : nil, foldKey: foldKey))
            // No destructive role: on a swipe that deletes the row at once,
            // before the alert is answered, and the list crashed when the
            // close then landed on a row it had already dropped.
            .swipeActions(edge: .trailing) { Deferred {
                Button("Close", systemImage: "xmark") { closing = tab }
                    .tint(Theme.Swipe.destructive)
                pinButton(tab).tint(Theme.Swipe.pin)
                archiveButton(tab, snapshot: snapshot).tint(Theme.Swipe.quiet)
            } }
            // What you do with a chat that wants you: deal with it, or not yet.
            .swipeActions(edge: .leading) { Deferred {
                if let snoozedPane = snoozedPanes(in: snapshot)[tab.id], let sr = snoozedPane.scheduledResume, let agents {
                    Button(sr.isManualWakeOnly ? "Wake Now" : "Resume Now", systemImage: "arrow.clockwise") {
                        Haptics.selection()
                        Task { try? await agents.resumeNow(snoozedPane, sendPrompt: !sr.isManualWakeOnly) }
                    }
                    .tint(Theme.Swipe.done)
                    Button("Cancel Snooze", systemImage: "xmark") {
                        Haptics.selection()
                        Task { try? await agents.cancelScheduledResume(snoozedPane) }
                    }
                    .tint(Theme.Swipe.neutral)
                } else if later[tab.id] != nil {
                    Button("Back to List", systemImage: "arrow.uturn.backward") { setLater(tab, nil) }
                        .tint(Theme.Swipe.neutral)
                } else {
                    if let waiting {
                        Button("Handled", systemImage: "checkmark") { handle(waiting) }
                            .tint(Theme.Swipe.done)
                    }
                    Button("Later", systemImage: "clock") { snoozing = tab }
                        .tint(Theme.Swipe.neutral)
                }
            } }
            .contextMenu { Deferred {
                if let snoozedPane = snoozedPanes(in: snapshot)[tab.id], let sr = snoozedPane.scheduledResume, let agents {
                    Button(sr.isManualWakeOnly ? "Wake Now" : "Resume Now", systemImage: "arrow.clockwise") {
                        Haptics.selection()
                        Task { try? await agents.resumeNow(snoozedPane, sendPrompt: !sr.isManualWakeOnly) }
                    }
                    Button("Cancel Snooze", systemImage: "xmark") {
                        Haptics.selection()
                        Task { try? await agents.cancelScheduledResume(snoozedPane) }
                    }
                }
                if let landed = agents?.landed(for: tab, in: snapshot) { Text(LandedMark.summary(landed)) }
                if canFoldParent, let kids {
                    Button(kids.parentFolded ? String(localized: "Show sub-sessions") : String(localized: "Hide sub-sessions"),
                           systemImage: kids.parentFolded ? "chevron.down" : "chevron.up") {
                        toggleParentFold(tab.id)
                    }
                }
                pinButton(tab)
                Button("Rename", systemImage: "pencil") { renaming = tab }
                muteButton(tab)
                if let lead = snapshot.leadPane(in: tab), lead.canSetPermission {
                    permissionMenu(for: lead)
                }
                if let pr, let model = found?.agents { PRMenuItems(target: pr, agents: model, merging: $merging) }
                handOffButton(tab, snapshot: snapshot)
                archiveButton(tab, snapshot: snapshot)
                Button("Close Tab", systemImage: "xmark", role: .destructive) { closing = tab }
            } }
    }

    @ViewBuilder
    private func permissionMenu(for pane: HerdrPane) -> some View {
        let cur = pane.effectivePermissionMode ?? "ask"
        let busy = fleet?.isRestarting(pane.id) == true
        Menu("Permission mode", systemImage: PermissionMark.symbol(for: cur)) {
            if cur == "auto" {
                Toggle("Auto mode", isOn: .constant(true))
                    .disabled(true)
            }
            Toggle("Ask every time", isOn: Binding(get: { cur == "ask" }, set: { _ in
                Haptics.impact(.light)
                fleet?.setPermissionMode(pane, mode: "ask")
            }))
            .disabled(busy)
            Toggle("Full access", isOn: Binding(get: { cur == "bypass" }, set: { _ in
                Haptics.impact(.light)
                fleet?.setPermissionMode(pane, mode: "bypass")
            }))
            .disabled(busy)
        }
    }

    /// A row for each agent in the tab after its lead (an agent that
    /// opened another in a split): herdr's own sidebar lists every agent,
    /// and so does this one. Each opens its own pane. They sit indented
    /// under their tab's row, which they go with into every section: flush
    /// with it they read as chats of their own beside it, each listed twice
    /// with the tab's own page (X: Miaouqb5l).
    ///
    /// The finished agents another started fold into one row after them
    /// (AgentAttention.kidsShown), which opens them in place; manual parent
    /// collapse hides all non-blocked/non-open children under the parent row.
    private func visibleKids(_ tab: HerdrTab, snapshot: HerdrSnapshot, nest: [String: String]) -> KidVisibility {
        let open = sidebarSelection?.wrappedValue
        let all = AgentAttention.furtherAgents(tab, snapshot, under: nest)
        let unfolded = kidsOpen.contains(tab.id)
        let parentFolded = !all.isEmpty && foldedParents.contains(tab.id)
        let r = AgentAttention.kidsShown(all, under: nest, open: open, unfolded: unfolded, parentFolded: parentFolded)
        return KidVisibility(total: all.count, shown: r.shown, folded: r.folded, hidden: r.hidden, parentFolded: parentFolded)
    }

    @ViewBuilder
    private func agentRows(_ tab: HerdrTab, kids: KidVisibility, dimmed: Bool = false, foldKey: String? = nil) -> some View {
        let open = sidebarSelection?.wrappedValue
        let unfolded = kidsOpen.contains(tab.id)
        ForEach(Array(kids.shown.enumerated()), id: \.element.id) { idx, pane in
            let route = AgentRoute.pane(pane.id)
            let role = KidTreeRole.child(index: idx, count: kids.shown.count, hasFoldRow: kids.folded > 0)
            let isLast = role == .last
            let row = pick(route) {
                AgentPaneRow(pane: pane, status: fleet?.shownStatus(pane) ?? pane.agentStatus)
                    .padding(.horizontal, rowInset)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("herdrList")).minX } action: { x in
                        if abs(listContentX - x) > 0.5 { listContentX = x }
                    }
            }
            Group {
                if pane.canSetPermission {
                    row.contextMenu { permissionMenu(for: pane) }
                } else {
                    row
                }
            }
            .opacity(dimmed && route != open ? 0.55 : 1)
            .alignmentGuide(.listRowSeparatorLeading) { d in isLast ? d[.leading] : d[.leading] + AgentPaneRow.indent }
            .listRowBackground(treeRowBackground(route: route, role: role, foldKey: foldKey, measureCell: true))
            .foldingRowIf(folds, foldKey)
        }
        if kids.folded > 0 {
            KidFoldRow(count: kids.folded, open: unfolded) {
                withAnimation(reduceMotion ? nil : Motion.enter) {
                    if unfolded { kidsOpen.remove(tab.id) } else { kidsOpen.insert(tab.id) }
                }
            }
            .padding(.horizontal, rowInset)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("herdrList")).minX } action: { x in
                if abs(listContentX - x) > 0.5 { listContentX = x }
            }
            .opacity(dimmed ? 0.55 : 1)
            .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }
            .listRowBackground(treeRowBackground(route: nil, role: .last, foldKey: foldKey, measureCell: true))
            .foldingRowIf(folds, foldKey, hideTopSeparator: true)
            .id("kid-fold:" + tab.id)
        }
    }

    /// Distance from the List cell's leading edge to a top-level row's content.
    private var treeLeadX: CGFloat {
        let measured = listContentX - listCellX
        if measured > 1, measured < 60 { return measured + rowInset }
        return (sidebarSelection != nil ? 20 : 16) + rowInset
    }

    @ViewBuilder
    private func treeRowBackground(route: String?, role: KidTreeRole?, foldKey: String? = nil, measureCell: Bool = false) -> some View {
        let hidden = foldKey.map { folds.hidden($0) } ?? false
        if let role {
            ZStack {
                if let route {
                    rowBackground(route)
                } else {
                    Color.clear
                }
                KidTreeLine(role: role, leadX: treeLeadX)
                    .opacity(hidden ? 0 : 1)
            }
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("herdrList")).minX } action: { x in
                if measureCell, abs(listCellX - x) > 0.5 { listCellX = x }
            }
        } else if let route {
            rowBackground(route)
        } else {
            Color.clear
        }
    }

    private func pinButton(_ tab: HerdrTab) -> some View {
        let on = pinnedIDs.contains(tab.id)
        return Button(on ? "Unpin" : "Pin", systemImage: on ? "pin.slash" : "pin") { setPinned(tab, !on) }
    }

    /// On a phone, none: the row sits on the page. On an iPad, the page
    /// open beside the sidebar.
    @ViewBuilder
    private func rowBackground(_ route: String) -> some View {
        if let sidebarSelection {
            if sidebarSelection.wrappedValue == route {
                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.Surface.composer).padding(.horizontal, Self.fillInset)
            }
        } else {
            Color.clear
        }
    }

    /// Whose boards the page offers: the computer listed, or among
    /// several the one on screen (nil).
    private var boardsComputer: String? { fleet?.primary?.scope }

    /// The kanban boards are offered while the computer shown has them: as
    /// it last said, so a fetch that failed hides nothing.
    private var boardsShown: Bool {
        workspaceID == nil && app.settings.shows(.boards) && app.boards.available == true && app.boards.computer == boardsComputer
    }

    /// The kanban boards; a Mac whose Biny has none shows no entry.
    private var boardsItem: AttachMenuItem? {
        guard boardsShown else { return nil }
        let n = app.boards.knownCount ?? 0
        return AttachMenuItem(title: n == 0 ? String(localized: "Boards") : String(localized: "Boards · \(n)"), image: "rectangle.split.3x1") {
            app.requestedThreadId = AgentRoute.boards
        }
    }

    /// The boards as a row at the very bottom, like Archived's, while the
    /// computer has none yet; with some, they are among the links above.
    @ViewBuilder
    private var boardsEndRow: some View {
        if boardsShown, !editMode.isEditing, (app.boards.knownCount ?? 0) == 0 {
            pick(AgentRoute.boards) {
                ListLinkRow(title: String(localized: "Boards"), systemImage: "rectangle.split.3x1", count: nil)
                    .padding(.horizontal, rowInset)
            }
            .listRowBackground(rowBackground(AgentRoute.boards))
            .listRowSeparator(.hidden)
            .accessibilityIdentifier("agentsBoards")
        }
    }

    /// Under the spaces: the boards and the legion, while the computer has
    /// some of each.
    private var links: [ListLink] {
        guard !editMode.isEditing else { return [] }
        var out: [ListLink] = []
        if boardsShown, let n = app.boards.knownCount, n > 0 {
            out.append(link(AgentRoute.boards, String(localized: "Boards"), "rectangle.split.3x1", n, "agentsBoards"))
        }
        if legionShown, let n = legionSquads {
            out.append(link(AgentRoute.legion, String(localized: "legion.home.title", defaultValue: "Legion"), "person.2", n, "agentsLegion"))
        }
        return out
    }

    private func link(_ route: String, _ title: String, _ systemImage: String, _ count: Int, _ id: String) -> ListLink {
        ListLink(id: route, title: title, systemImage: systemImage, count: count, on: sidebarSelection?.wrappedValue == route, accessibilityID: id) {
            // Beside an iPad's sidebar at once, as the rows' own (pick()).
            guard let sidebarSelection else {
                app.requestedThreadId = route
                return
            }
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) { sidebarSelection.wrappedValue = route }
        }
    }

    /// The legion is offered while this computer has squads.
    private var legionShown: Bool { workspaceID == nil && app.settings.shows(.legion) && (legionSquads ?? 0) > 0 }

    private var legionItem: AttachMenuItem? {
        guard legionShown else { return nil }
        return AttachMenuItem(title: String(localized: "legion.home.title", defaultValue: "Legion"), image: "person.2") {
            app.requestedThreadId = AgentRoute.legion
        }
    }

    /// The bottom one's section, which stays when it has nothing to show
    /// (see rows()).
    private var boardsEndSection: some View {
        Section { boardsEndRow }
            .listSectionSeparator(.hidden)
    }

    /// The same for one tab, on a Mac whose Biny mutes tabs.
    @ViewBuilder
    private func muteButton(_ tab: HerdrTab) -> some View {
        if let agents = fleet, let on = agents.tabMuted(tab) {
            Button(on ? "Unmute Tab" : "Mute Tab", systemImage: on ? "bell" : "bell.slash") {
                Haptics.selection()
                Task {
                    do { try await agents.setMuted(tab, !on) } catch { Haptics.notify(.error) }
                }
            }
        }
    }

    /// Stops or restarts notifications from a space's agents; nothing on a
    /// Mac whose Biny can't.
    private func muteItem(_ ws: HerdrWorkspace) -> AttachMenuItem? {
        guard let agents = fleet, let on = agents.spaceMuted(ws) else { return nil }
        return AttachMenuItem(title: on ? String(localized: "Unmute \(ws.title)") : String(localized: "Mute \(ws.title)"), image: on ? "bell" : "bell.slash") {
            Haptics.selection()
            Task {
                do { try await agents.setMuted(ws, !on) } catch { Haptics.notify(.error) }
            }
        }
    }

    /// A workspace's own items, as the desktop's right-click on its card:
    /// pin, rename, the folders it spans, its worktree, notifications, and
    /// close last, set apart.
    private func workspaceItems(_ ws: HerdrWorkspace) -> [AttachMenuItem] {
        let live = fleet?.isLive(ws.id) == true
        var rows = [pinItem(ws)]
        if live {
            rows.append(AttachMenuItem(title: String(localized: "Rename…"), image: "pencil") { renamingSpace = ws })
            rows.append(AttachMenuItem(title: String(localized: "Folders…"), image: "folder.badge.gearshape") { foldersOf = ws })
            if ws.gitRepo {
                rows.append(AttachMenuItem(title: String(localized: "Worktree…"), image: "arrow.triangle.branch") { worktreeOf = ws })
            }
        }
        if let mute = muteItem(ws) { rows.append(mute) }
        if live {
            rows.append(AttachMenuItem(title: String(localized: "Close Workspace…"), image: "xmark", destructive: true, startsGroup: true) { closingSpace = ws })
        }
        return rows
    }

    private func workspaceMenu(_ ws: HerdrWorkspace) -> some View { MenuRows(items: workspaceItems(ws)) }

    /// The title: the space shown, else the computers listed, as the chat
    /// list's title names its computer (X: @Orz_C).
    private func title(_ snapshot: HerdrSnapshot) -> String {
        if let ws = current(snapshot) { return fleet?.workspaceTitle(ws, in: snapshot) ?? ws.title }
        if workspaceID == nil, app.agentComputers.count > 1 {
            if !computerFilter.isEmpty, let one = fleet?.single { return one.title }
            return String(localized: "All Computers")
        }
        return String(localized: "Agents")
    }

    private func menuShown(_ snapshot: HerdrSnapshot) -> Bool {
        workspaceID == nil && (snapshot.workspaces.count > 1 || app.agentComputers.count > 1)
    }

    @ViewBuilder
    private func spaceMenu(_ snapshot: HerdrSnapshot) -> some View {
        // Several computers: which ones are listed, all by default.
        let computers = app.agentComputers
        if computers.count > 1 {
            Picker("Computer", selection: Binding(get: { computers.contains { $0.id == computerFilter } ? computerFilter : "" }, set: { id in
                withAnimation(Motion.snappy) {
                    computerFilter = id
                    selected = ""
                }
            })) {
                Label("All Computers", systemImage: "square.stack").tag("")
                ForEach(computers, id: \.id) { Label($0.title, systemImage: "desktopcomputer").tag($0.id) }
            }
            Divider()
        }
        Picker("Space", selection: Binding(get: { current(snapshot)?.id ?? "" }, set: { id in
            withAnimation(Motion.snappy) { selected = id }
        })) {
            Text("All").tag("")
            ForEach(snapshot.workspaces(sortedBy: spaceSort, pinned: pinnedWorkspaceIDs)) { ws in
                spaceRow(ws, machine: fleet?.machine(of: ws, in: snapshot) ?? ws.machine, waiting: snapshot.panes.filter { $0.workspaceID == ws.id && $0.agentStatus == .blocked }.count, pinned: isWorkspacePinned(ws))
                    .tag(ws.id)
            }
        }
    }

    /// A space in the title menu, with its machine and how many of its agents wait on you.
    private func spaceRow(_ ws: HerdrWorkspace, machine: String?, waiting: Int, pinned: Bool = false) -> some View {
        let wait = waiting > 0 ? (waiting == 1 ? String(localized: "Needs input") : String(localized: "\(waiting) need input")) : nil
        let sub = [machine, wait].compactMap { $0 }.joined(separator: " · ")
        return Group {
            if pinned {
                Label {
                    Text(ws.label)
                    if !sub.isEmpty { Text(sub) }
                } icon: {
                    Image(systemName: "pin.fill")
                }
            } else {
                VStack {
                    Text(ws.label)
                    if !sub.isEmpty { Text(sub) }
                }
            }
        }
    }

    /// The room the header leaves its title.
    private var headerTitleWidth: CGFloat? {
        guard headerWidth > 0 else { return nil }
        let back: CGFloat = inTabs && onBack == nil ? 0 : 48
        let buttons: CGFloat = asSide && !inTabs ? 0 : (inTabs ? 136 : 92)
        return max(100, headerWidth - back - 16 - buttons)
    }

    /// The bar's items as the page's own header (`headerInPage`): back, the
    /// title with its spaces, then More and New Tab, as round glass.
    private func pageHeader(_ snapshot: HerdrSnapshot, _ agents: AgentFleet?) -> some View {
        HStack(spacing: 8) {
            if !inTabs {
                PageHeaderBack()
            } else if let onBack {
                Button {
                    Haptics.selection()
                    onBack()
                } label: {
                    Image(systemName: "chevron.left").pageHeaderCircle()
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Back")
            }
            // Back, the gaps and More and New Tab's capsule on the right.
            RouteTitleMenu(title: asSide ? deviceTitle : title(snapshot), menuShown: asSide || menuShown(snapshot), mark: asSide ? nil : "HerdrMark",
                           subtitle: linkNote(agents, snapshot), maxWidth: headerTitleWidth) {
                titleMenu(snapshot)
            }
            .padding(.leading, inTabs && onBack == nil ? 0 : 4)
            Spacer(minLength: 8)
            if asSide, !inTabs, !editMode.isEditing {
                // More and New Tab are at the foot, as the chats' are.
                EmptyView()
            } else if editMode.isEditing {
                Button("Done") {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { editMode = .inactive }
                }
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.Personal.ink)
                .padding(.horizontal, 16)
                .frame(height: 44)
                .personalGlass(Capsule())
                .buttonStyle(.pressable)
            } else {
                PageHeaderGroup {
                    if inTabs, let sideSettings {
                        Button {
                            Haptics.selection()
                            sideSettings()
                        } label: {
                            Label { Text("Settings") } icon: { Image(systemName: "gearshape").desktopUpdateDot() }
                        }
                        .pageHeaderGlyph()
                        .accessibilityIdentifier("threadsSettings")
                    }
                    moreButton(snapshot, agents, inHeader: true)
                    newTabButton(snapshot, inHeader: true)
                        .task { await fleet?.loadAgents() }
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { headerWidth = $0 }
    }

    /// The computer whose agents these are, as the chats' list names it.
    private var deviceTitle: String { app.switcherTitle ?? app.pairing?.title ?? "Biny" }

    /// Laid out as the chats' list, the title is the computer's and
    /// switches computers, as there; the spaces follow.
    @ViewBuilder
    private func titleMenu(_ snapshot: HerdrSnapshot) -> some View {
        if asSide {
            MacSwitcherItems { sideAddMac?.run() }
            if menuShown(snapshot) {
                Divider()
                spaceMenu(snapshot)
            }
        } else {
            spaceMenu(snapshot)
        }
    }

    /// The search field over the list, once pulled down to.
    private var sideSearchInList: Bool {
        asSide && (sideSearchShown || !query.isEmpty || !Self.pullReported)
    }

    private var sideSearch: some View {
        SidebarSearchField(query: $query, focused: $sideSearchFocused, identifier: "herdrSearch") {
            query = ""
            sideSearchFocused = false
            withAnimation(Motion.snappy) { sideSearchShown = false }
        }
        .onChange(of: sideSearchFocused) { _, focused in
            if !focused, query.isEmpty { withAnimation(Motion.snappy) { sideSearchShown = false } }
        }
    }

    /// Before iOS 18 a pull is not heard (PullPast): the field stays.
    private static var pullReported: Bool {
        if #available(iOS 18.0, *) { return true }
        return false
    }

    /// The list pulled past its top shows the search field; scrolled away
    /// from it unused, it goes up under the band with the rows, then goes
    /// (as the chats' list, `pulled(to:)`; X: @Alex540545947). `d` is from
    /// where the rows rest, under the field when it shows.
    private func sidePulled(_ d: CGFloat) {
        guard asSide else { return }
        if !sideSearchShown, d > 36, searchCollapse.pulledByFinger {
            Haptics.selection()
            searchCollapse.reset()
            searchCollapse.makeRoom(true)
            withAnimation(Motion.snappy) { sideSearchShown = true }
        } else if sideSearchShown, !sideSearchFocused, query.isEmpty {
            if searchCollapse.follow(d) {
                searchCollapse.makeRoom(false)
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) {
                    sideSearchShown = false
                    searchCollapse.reset()
                }
            }
        } else {
            searchCollapse.reset()
        }
    }

    /// Biny | herdr | Remote Desktop, as over the chat list (Discord: Alex).
    @ViewBuilder
    private func sideSwitch(_ agents: AgentFleet?) -> some View {
        if let sidePick, workspaceID == nil {
            SideSwitch(side: .herdr, desktop: app.hasScreen(on: agents?.primary?.scope)) { side in
                if side == .screen {
                    guard app.status.isOnline else { return }
                    desktop = ScreenLiveModel(app: app, computer: agents?.primary?.scope)
                } else {
                    sidePick(side)
                }
            }
        }
    }

    private func moreButton(_ snapshot: HerdrSnapshot, _ agents: AgentFleet?, inHeader: Bool = false) -> some View {
        BarMenu(label: String(localized: "More"), symbol: "ellipsis", identifier: "herdrMore", inHeader: inHeader, system: rail) {
            moreItems(snapshot, agents)
        }
    }

    /// The indexes and the rarer actions, out of the way of the
    /// conversations: the bar's More, or the in-page header's.
    private func moreItems(_ snapshot: HerdrSnapshot, _ agents: AgentFleet?) -> [AttachMenuItem] {
        var rows: [AttachMenuItem] = []
        if workspaceID == nil, !snapshot.workspaces.isEmpty {
            rows.append(AttachMenuItem(title: String(localized: "All Spaces · \(snapshot.workspaces.count)"), image: "square.stack") { app.requestedThreadId = AgentRoute.spaces })
            rows.append(AttachMenuItem(title: String(localized: "All Agents · \(snapshot.panes.filter { $0.agent != nil }.count)"), image: "sparkle") { app.requestedThreadId = AgentRoute.allAgents })
        }
        // Boards don't wait on herdr's workspaces.
        if let boardsItem { rows.append(boardsItem) }
        if let legionItem { rows.append(legionItem) }
        // The list's own Archived row is at its very bottom,
        // past every chat: here it is a tap away.
        if let archived = archivedEntry(snapshot) {
            rows.append(AttachMenuItem(title: String(localized: "Archived · \(archived.count)"), image: "archivebox") { app.requestedThreadId = archived.route })
        }
        rows.append(AttachMenuItem(title: String(localized: "New Workspace"), image: "folder.badge.plus",
                                   disabled: agents?.connected != true || agents?.herdrOnline == false, startsGroup: true) { creatingWorkspace = true })
        if let ws = current(snapshot) { rows += workspaceItems(ws) }
        // The computer's whole screen, beside its simulators: a
        // desktop app the agent works on (WeChat DevTools, say)
        // is seen here (Discord: fengweilin).
        if app.hasScreen(on: agents?.primary?.scope) {
            rows.append(AttachMenuItem(title: String(localized: "Control Computer"), image: "display") {
                Haptics.selection()
                desktop = ScreenLiveModel(app: app, computer: agents?.primary?.scope)
            })
        }
        if app.settings.shows(.simulator) {
            rows.append(AttachMenuItem(title: String(localized: "Simulators"), image: "iphone") { simulatorsShown = true })
        }
        // Every game in one place: the working bar's hint offers them
        // only while an agent works.
        rows.append(AttachMenuItem(title: String(localized: "Games"), image: "gamecontroller", children: AgentGame.allCases.map { g in
            AttachMenuItem(title: String(localized: g.title), image: g.symbol) {
                game = g
                gamesShown = true
            }
        }))
        rows.append(AttachMenuItem(title: byWorkspace ? String(localized: "Group by Status") : String(localized: "Group by Workspace"),
                                   image: byWorkspace ? "circle.dotted" : "square.stack", startsGroup: true) { byWorkspace.toggle() })
        if workspaceID == nil, snapshot.workspaces.count > 1 {
            rows.append(AttachMenuItem(title: String(localized: "Workspace Style"), image: workspaceStyle.icon, children: WorkspaceStyle.allCases.map { style in
                AttachMenuItem(title: style.title, image: style.icon, checked: style == workspaceStyle) {
                    withAnimation(Motion.snappy) { workspaceStyle = style }
                }
            }))
        }
        // Chats move within their workspace.
        rows.append(AttachMenuItem(title: String(localized: "Reorder Chats"), image: "line.3.horizontal", disabled: snapshot.tabs.count < 2) {
            chatSort = .herdr
            byWorkspace = true
            withAnimation(Motion.snappy) { editMode = .active }
        })
        rows.append(sortItem(String(localized: "Sort Chats"), selection: $chatSort))
        if workspaceID == nil { rows.append(sortItem(String(localized: "Sort Spaces"), selection: $spaceSort)) }
        return rows
    }

    /// New tab: a menu of the agents to start, in the shown workspace or
    /// one picked from them. A spinner while the Mac opens it.
    @ViewBuilder
    private func newTabButton(_ snapshot: HerdrSnapshot, glyph: String = "plus", inHeader: Bool = false, system: Bool = false) -> some View {
        if starting != nil {
            ProgressView()
                .frame(width: inHeader ? 44 : nil, height: inHeader ? 44 : nil)
        } else {
            BarMenu(label: String(localized: "New Tab"), symbol: glyph, identifier: "herdrNewTab", inHeader: inHeader, system: system || rail) {
                newTabItems(snapshot)
            }
            .disabled(snapshot.workspaces.isEmpty)
        }
    }

    private func newTabItems(_ snapshot: HerdrSnapshot) -> [AttachMenuItem] {
        guard let ws = current(snapshot) ?? (snapshot.workspaces.count == 1 ? snapshot.workspaces.first : nil) else {
            var rows = (fleet?.startable ?? AgentKind.allCases).map { agent in
                AttachMenuItem(title: agent.title, icon: agent.menuUIImage,
                               children: spaceItems(snapshot, title: String(localized: "Start \(agent.title) in")) { start(agent, in: $0, snapshot: snapshot) })
            }
            if !rows.isEmpty { rows[0].groupTitle = String(localized: "New Tab") }
            rows.append(AttachMenuItem(title: String(localized: "Terminal"), image: "terminal", startsGroup: true,
                                       children: spaceItems(snapshot, title: String(localized: "Open Terminal in")) { start(nil, in: $0, snapshot: snapshot) }))
            return rows
        }
        var rows = (fleet?.startable(in: ws.id) ?? AgentKind.allCases).map { agent in
            AttachMenuItem(title: agent.title, icon: agent.menuUIImage) { start(agent, in: ws, snapshot: snapshot) }
        }
        if !rows.isEmpty {
            rows[0].groupTitle = String(localized: "New Tab in \(ws.label)") + ((fleet?.machine(of: ws, in: snapshot) ?? ws.machine).map { " · \($0)" } ?? "")
        }
        rows.append(AttachMenuItem(title: String(localized: "Terminal"), image: "terminal", startsGroup: true) { start(nil, in: ws, snapshot: snapshot) })
        // In a git repository: each new chat in a worktree of its
        // own, remembered for the workspace by its computer.
        if ws.gitRepo {
            rows.append(AttachMenuItem(title: String(localized: "Worktree"), image: "arrow.triangle.branch", startsGroup: true, checked: ws.worktree.on) {
                setWorktree(ws, on: !ws.worktree.on)
            })
        }
        return rows
    }

    /// The spaces a new tab can go in: one section under the title, or with
    /// several computers listed, a section per computer under its name
    /// (an offline one's left out: nothing can start there).
    private func spaceItems(_ snapshot: HerdrSnapshot, title: String, start: @escaping (HerdrWorkspace) -> Void) -> [AttachMenuItem] {
        func section(_ title: String, _ spaces: [HerdrWorkspace], many: Bool) -> [AttachMenuItem] {
            spaces.enumerated().map { i, ws in
                AttachMenuItem(title: many ? ws.title : (fleet?.workspaceTitle(ws, in: snapshot) ?? ws.title), icon: MenuGlyph.folderImage,
                               startsGroup: i == 0, groupTitle: i == 0 ? title : nil) { start(ws) }
            }
        }
        guard let agents = fleet, agents.many else { return section(title, snapshot.workspaces, many: false) }
        return agents.members.filter { $0.model.connected && $0.model.herdrOnline }.flatMap { m in
            section(m.title, snapshot.workspaces.filter { HerdrScope.split($0.id).scope == m.scope }, many: true)
        }
    }

    /// Turns the workspace's worktree on or off; the switch moves at once.
    private func setWorktree(_ ws: HerdrWorkspace, on: Bool) {
        guard let fleet else { return }
        Haptics.selection()
        Task {
            do { try await fleet.setWorktree(ws, on: on) } catch { worktreeError = error.localizedDescription }
        }
    }

    /// Starts the agent (nil: a plain terminal) in a new tab, in the
    /// workspace's configured folder (falling back to its first tab's pane
    /// cwd if absent), then opens it as soon as the Mac reports the pane. A
    /// chat agent's page opens at once, ready to type, with its model and
    /// level to pick; the tab is made (in a worktree of its own where the
    /// workspace says so) when the first message goes (WorktreeCreatingView).
    private func start(_ agent: AgentKind?, in ws: HerdrWorkspace, snapshot: HerdrSnapshot) {
        guard let agents = fleet, starting == nil else { return }
        let cwd = snapshot.workspaceFolder(for: ws)
        Haptics.impact(.light)
        if ws.worktreeOn || agent?.hasChat == true {
            let failed = $startError
            Self.openCreating(agent, in: ws, cwd: cwd, agents: agents, app: app) { failed.wrappedValue = $0 }
            return
        }
        starting = ws.id
        Task {
            defer { starting = nil }
            do {
                if let pane = try await agents.newAgentTab(in: ws, cwd: cwd, agent: agent) {
                    app.requestedThreadId = AgentRoute.pane(pane)
                }
            } catch {
                startError = error.localizedDescription
            }
        }
    }

    /// A new tab whose page opens before the tab is made: chat-capable
    /// agents open a ready chat page immediately (its model and level to
    /// pick) and defer making the tab, in a worktree of its own when the
    /// workspace's switch is on, until the first message is sent; bare
    /// terminals in a worktree start creating right away.
    static func openCreating(_ agent: AgentKind?, in ws: HerdrWorkspace, cwd: String?, agents: AgentFleet, app: AppModel, failedAway: @escaping (String) -> Void) {
        let current = agents.snapshot.workspace(ws.id) ?? ws
        let picker = agent.map { kind in
            AgentLaunchPicker(
                agent: kind,
                load: { await agents.launchOptions(kind, forWorkspace: ws.id, cwd: cwd, fast: true) },
                loadFull: { await agents.launchOptions(kind, forWorkspace: ws.id, cwd: cwd, fast: false) }
            )
        }
        app.requestedThreadId = WorktreeCreations.shared.begin(
            title: agents.workspaceTitle(current, in: agents.snapshot),
            agentName: agent?.shortName,
            base: current.worktree.base,
            lazy: agent?.hasChat == true,
            worktree: current.worktreeOn,
            agent: agent,
            picker: picker,
            make: { worktree, prompt, onStep in
                if let prompt {
                    let args = picker?.args ?? []
                    let perm = picker?.permissionMode ?? picker?.launch?.defaultPermissionMode
                    return try await agents.newAgentTabAndPrompt(in: ws, cwd: cwd, agent: agent, worktree: worktree, prompt: prompt, args: args, permissionMode: perm, onStep: onStep)
                }
                guard let pane = try await agents.newAgentTab(in: ws, cwd: cwd, agent: agent, worktree: worktree, onStep: onStep) else { return nil }
                return (pane, nil)
            },
            open: { pane, followUp in
                if let followUp, !followUp.isEmpty { agents.saveDraft(followUp, forScopedPane: pane) }
                app.requestedThreadId = AgentRoute.pane(pane)
            },
            failedAway: failedAway,
            uploadData: { data, mime, name in try await agents.upload(data, mimeType: mime, name: name, forWorkspace: ws.id) },
            uploadFile: { url, mime, name in try await agents.upload(file: url, mimeType: mime, name: name, forWorkspace: ws.id) },
            loadCommands: agent.map { kind in { await agents.commands(kind, forWorkspace: ws.id, cwd: cwd) } },
            loadMentions: agent.flatMap { kind in
                AgentCommand.mentionSigil(kind.rawValue) != nil
                    ? { await agents.mentions(kind, forWorkspace: ws.id, cwd: cwd) }
                    : nil
            })
    }

    #if DEBUG
    /// BINY_DEV_HERDR_NEWTAB: a new tab, as its + opens one.
    static func devStart(_ agent: AgentKind?, in ws: HerdrWorkspace, agents: AgentFleet, app: AppModel) {
        if ws.worktreeOn || agent?.hasChat == true {
            openCreating(agent, in: ws, cwd: nil, agents: agents, app: app) { print("new tab failed: \($0)") }
        } else {
            Task { if let pane = try? await agents.newAgentTab(in: ws, cwd: nil, agent: agent) { app.requestedThreadId = AgentRoute.pane(pane) } }
        }
    }
    #endif

    /// The computer a new workspace starts on: the space on screen's, else
    /// the computer on screen, else the first one answering.
    private func workspaceTarget(_ agents: AgentFleet, _ snapshot: HerdrSnapshot) -> AgentFleet.Member? {
        if let ws = current(snapshot), let m = agents.member(for: ws.id) { return m }
        let up = agents.members.filter { $0.model.connected && $0.model.herdrOnline }
        if let p = agents.primary, up.contains(where: { $0.id == p.id }) { return p }
        return up.first ?? agents.primary ?? agents.members.first
    }

    /// Workspace folders currently open (falling back to pane cwd when a
    /// workspace reports no configured folder), most used first: where a new
    /// workspace most likely belongs.
    private func folders(_ snapshot: HerdrSnapshot) -> [String] {
        var counts: [String: Int] = [:]
        for pane in snapshot.panes {
            let dir = snapshot.workspace(pane.workspaceID)?.folder ?? pane.cwd
            if let dir, !dir.isEmpty { counts[dir, default: 0] += 1 }
        }
        for ws in snapshot.workspaces {
            if let f = ws.folder, !f.isEmpty, counts[f] == nil { counts[f] = 1 }
        }
        return counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.map(\.key)
    }

    /// The chosen workspace while it still exists.
    private func current(_ snapshot: HerdrSnapshot) -> HerdrWorkspace? { snapshot.workspace(workspaceID ?? selected) }

    private func shown(_ snapshot: HerdrSnapshot) -> [HerdrWorkspace] { current(snapshot).map { [$0] } ?? snapshot.workspaces(sortedBy: spaceSort, pinned: pinnedWorkspaceIDs) }

    private func cardsShown(_ snapshot: HerdrSnapshot) -> Bool {
        workspaceStyle == .cards && workspaceID == nil && snapshot.workspaces.count > 1
    }

    /// The workspace cards stand as the list's rows, not in its header.
    private func cardsAsRows(_ snapshot: HerdrSnapshot) -> Bool {
        guard cardsShown(snapshot) else { return false }
        return WorkspaceCardsPlacement.preferred(sidebar: sidebarSelection != nil) != .header
    }

    /// The cards as rows clear their insets only in an iPad's sidebar,
    /// whose list keeps its own margins. Beside a Duo's rail the list's
    /// leading margin is gone (contentMargins), so cards with no insets
    /// ran to the screen's very edge while the rows under them kept the
    /// cell's; there they keep the cell's too.
    private var cardsPlacement: WorkspaceCardsPlacement {
        WorkspaceCardsPlacement.preferred(sidebar: sidebarSelection != nil && !rail)
    }

    /// The workspaces above the list, as the user chose to see them
    /// (More › Workspace Style); `links` on the cards' last line.
    @ViewBuilder
    private func workspaces(_ snapshot: HerdrSnapshot, links: [ListLink]) -> some View {
        let machine: (HerdrWorkspace) -> String? = { fleet?.machine(of: $0, in: snapshot) ?? $0.machine }
        let pinnedWs = pinnedWorkspaceIDs
        switch workspaceStyle {
        case .chips:
            WorkspaceBar(snapshot: snapshot, selected: $selected, muted: fleet?.muted ?? [], pinned: pinnedWs, inset: boxGutter, machine: machine) { workspaceMenu($0) }
        case .cards:
            WorkspaceCards(faces: WorkspaceFace.all(snapshot, muted: fleet?.muted ?? [], sort: spaceSort, pinned: pinnedWs, icons: fleet?.workspaceIcons ?? [:], machine: machine), selected: $selected, inset: boxGutter, placement: cardsAsRows(snapshot) ? cardsPlacement : .header, links: links) { workspaceMenu($0) }
        case .deck:
            WorkspaceDeck(faces: WorkspaceFace.all(snapshot, muted: fleet?.muted ?? [], sort: spaceSort, pinned: pinnedWs, machine: machine), selected: $selected, inset: boxGutter) { workspaceMenu($0) }
        }
    }

    private func sortItem(_ title: String, selection: Binding<AgentSort>) -> AttachMenuItem {
        AttachMenuItem(title: title, image: "arrow.up.arrow.down", children: AgentSort.allCases.map { sort in
            AttachMenuItem(title: sort.title, image: sort.icon, checked: sort == selection.wrappedValue) { selection.wrappedValue = sort }
        })
    }

    private func route(for tab: HerdrTab, in snapshot: HerdrSnapshot) -> String {
        let panes = snapshot.panes(in: tab)
        if panes.count == 1, let only = panes.first { return AgentRoute.pane(only.id) }
        if let lead = snapshot.leadPane(in: tab), panes.allSatisfy({ $0.id == lead.id || $0.agent != nil }) {
            return AgentRoute.pane(lead.id)
        }
        return AgentRoute.tab(tab.id)
    }
}

/// The attention layout's sorting: the tabs not under Needs You, split
/// into the agents at work and the rest, each in the workspaces' order. A
/// pinned tab (the one open) stays in the section it was opened from.
///
/// A swarm's workers run in tabs of their own; `under` maps each one's tab
/// to its coordinator's, whose row they are listed under, as the tab's own
/// further agents are. The row goes where the most urgent of them would.
enum AgentAttention {
    /// The tab whose row a tab's agents are listed under.
    static func home(_ tab: String, _ under: [String: String]) -> String { under[tab] ?? tab }

    static func split(_ snapshot: HerdrSnapshot, workspaces: [HerdrWorkspace], sort: AgentSort, urgent: [HerdrPane], pin: (tab: String, working: Bool)?, pinned: Set<String> = [], under: [String: String] = [:], activeLeadPanes: Set<String> = []) -> (working: [HerdrTab], settled: [HerdrTab]) {
        let carded = Set(urgent.map { home($0.tabID, under) }).union(pinned)
        var working: [HerdrTab] = [], settled: [HerdrTab] = []
        for ws in workspaces {
            for tab in snapshot.tabs(in: ws, sortedBy: sort) where !carded.contains(tab.id) && under[tab.id] == nil {
                let busy = pin.flatMap { $0.tab == tab.id ? $0.working : nil } ?? isWorking(tab, snapshot, under: under, activeLeadPanes: activeLeadPanes)
                if busy { working.append(tab) } else { settled.append(tab) }
            }
        }
        return (working, settled)
    }

    /// One row per tab waiting on you, in the order its panes asked; the
    /// row opens the pane that asked first.
    static func needsYou(_ snapshot: HerdrSnapshot, urgent: [HerdrPane], under: [String: String] = [:]) -> [(tab: HerdrTab, pane: HerdrPane)] {
        var seen = Set<String>()
        return urgent.compactMap { pane in
            let id = home(pane.tabID, under)
            guard seen.insert(id).inserted, let tab = snapshot.tab(id) else { return nil }
            return (tab, pane)
        }
    }

    /// The tab's agents other than its lead pane, each a row of its own, as on
    /// the desktop; then its nested child/worker tabs' agents, tab by tab.
    static func furtherAgents(_ tab: HerdrTab, _ snapshot: HerdrSnapshot, under: [String: String] = [:]) -> [HerdrPane] {
        let leadID = snapshot.leadPane(in: tab)?.id
        var out = snapshot.panes(in: tab).filter { $0.agent != nil && $0.id != leadID }
        guard under.values.contains(tab.id) else { return out }
        for worker in snapshot.tabs where under[worker.id] == tab.id {
            out += snapshot.panes(in: worker).filter { $0.agent != nil }
        }
        return out
    }

    /// Whether a row under a tab's is an agent another started (a swarm's
    /// worker, a lead's thread, a helper `hc run --bg` started) that has
    /// finished: not at work, not asking, and not the chat open. Finished
    /// ones fold into one row under their lead's (kidsShown), so a lead
    /// that started many does not fill the list with them (X: C2hhh1992761).
    /// Nothing is closed or archived: the lead can still send it more
    /// (postmortem/356), and it comes back by itself when it works again.
    /// An agent a person opened beside another never folds.
    static func kidDone(_ pane: HerdrPane, under: [String: String], open: String?) -> Bool {
        let worker = under[pane.tabID] != nil
        guard worker || pane.parentPaneID != nil else { return false }
        if let open, open == AgentRoute.pane(pane.id) || (worker && open == AgentRoute.tab(pane.tabID)) { return false }
        switch pane.agentStatus {
        case .working, .blocked: return false
        default: return true
        }
    }

    /// Fewer finished agents than this stay rows of their own: one fold row
    /// in place of one row saves nothing.
    static let kidFoldMin = 2

    /// The rows under a tab's shown, and how many finished ones fold into
    /// the row after them (0 when none do). unfolded: that row is open.
    static func kidsShown(_ kids: [HerdrPane], under: [String: String], open: String?, unfolded: Bool) -> (shown: [HerdrPane], folded: Int) {
        let done = kids.map { kidDone($0, under: under, open: open) }
        let folded = done.filter { $0 }.count
        guard folded >= kidFoldMin else { return (kids, 0) }
        if unfolded { return (kids, folded) }
        return (zip(kids, done).filter { !$0.1 }.map(\.0), folded)
    }

    /// Whether a child stays visible even while its parent row is manually
    /// collapsed: the currently open chat, or an agent waiting on user input.
    static func kidPinnedWhenParentFolded(_ pane: HerdrPane, under: [String: String], open: String?) -> Bool {
        let worker = under[pane.tabID] != nil
        if let open, open == AgentRoute.pane(pane.id) || (worker && open == AgentRoute.tab(pane.tabID)) { return true }
        return pane.agentStatus == .blocked
    }

    /// Extends `kidsShown` with manual parent collapse: when `parentFolded`
    /// is true, every child except the open chat or a blocked agent is hidden
    /// (including working children and the finished-kids fold row), and
    /// `hidden` reports how many children are tucked under the parent.
    static func kidsShown(_ kids: [HerdrPane], under: [String: String], open: String?, unfolded: Bool, parentFolded: Bool) -> (shown: [HerdrPane], folded: Int, hidden: Int) {
        if !parentFolded {
            let r = kidsShown(kids, under: under, open: open, unfolded: unfolded)
            return (r.shown, r.folded, 0)
        }
        let shown = kids.filter { kidPinnedWhenParentFolded($0, under: under, open: open) }
        return (shown, 0, kids.count - shown.count)
    }

    static func decodeFoldedParents(_ raw: String) -> Set<String> {
        Set(raw.split(separator: "\n").map(String.init).filter { !$0.isEmpty })
    }

    static func encodeFoldedParents(_ ids: Set<String>) -> String {
        ids.filter { !$0.isEmpty }.sorted().joined(separator: "\n")
    }

    /// An agent at work, read from the panes as the desktop does: a plain
    /// shell's busy prompt is not one, and the tab's own status is the
    /// Mac's roll-up, which an older herdr leaves out.
    static func isWorking(_ tab: HerdrTab, _ snapshot: HerdrSnapshot, under: [String: String] = [:], activeLeadPanes: Set<String> = []) -> Bool {
        // The tab's own panes, unless it is itself a worker, and its
        // workers' — by the index, as this runs for every row.
        var homes = under[tab.id] == nil ? [tab.id] : []
        if !under.isEmpty { homes += under.lazy.filter { $0.value == tab.id }.map(\.key) }
        return homes.contains { id in
            snapshot.panes(inTab: id).contains { pane in
                guard pane.agent != nil && !pane.sleeping else { return false }
                return pane.agentStatus == .working || (pane.agentStatus != .blocked && activeLeadPanes.contains(pane.id))
            }
        }
    }
}

/// Rename a tab: type a name, or take one of the session titles in a tap.
/// A workspace's rename is the same sheet, without the titles.
private struct RenameTabSheet: View {
    /// The name it has: what the field starts with.
    let current: String
    /// What the field shows while empty.
    let placeholder: String
    let heading: LocalizedStringKey
    let titles: [String]
    let rename: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var label: String
    @FocusState private var focused: Bool

    init(tab: HerdrTab, titles: [String], rename: @escaping (String) -> Void) {
        self.init(current: tab.label, placeholder: tab.displayName, heading: "Rename Tab", titles: titles, rename: rename)
    }

    init(workspace: HerdrWorkspace, rename: @escaping (String) -> Void) {
        self.init(current: workspace.label, placeholder: workspace.label, heading: "Rename Workspace", titles: [], rename: rename)
    }

    private init(current: String, placeholder: String, heading: LocalizedStringKey, titles: [String], rename: @escaping (String) -> Void) {
        self.current = current
        self.placeholder = placeholder
        self.heading = heading
        self.titles = titles
        self.rename = rename
        _label = State(initialValue: current)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $label, prompt: Text(placeholder))
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit(submit)
                }
                if !titles.isEmpty {
                    Section("Session Title") {
                        ForEach(titles.prefix(3), id: \.self) { title in
                            Button { save(title) } label: {
                                Label {
                                    Text(title).foregroundStyle(Theme.Text.primary).lineLimit(2)
                                } icon: {
                                    Image(systemName: "text.cursor").foregroundStyle(Theme.accent)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(heading)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Rename", action: submit)
                        .fontWeight(.semibold)
                        .disabled(trimmed.isEmpty || trimmed == current)
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium])
    }

    private var trimmed: String { label.trimmingCharacters(in: .whitespaces) }

    private func submit() {
        guard !trimmed.isEmpty, trimmed != current else { return }
        save(trimmed)
    }

    private func save(_ name: String) {
        Haptics.selection()
        rename(name)
        dismiss()
    }
}

/// The rename, close and start-failure dialogs of the agents list, for a
/// tab or, from a workspace's menu, the workspace.
private struct TabDialogs: ViewModifier {
    let agents: AgentFleet?
    @Binding var renaming: HerdrTab?
    @Binding var closing: HerdrTab?
    @Binding var renamingSpace: HerdrWorkspace?
    @Binding var closingSpace: HerdrWorkspace?
    @Binding var startError: String?

    func body(content: Content) -> some View {
        content
            .alert("Couldn't start the agent", isPresented: Binding(get: { startError != nil }, set: { if !$0 { startError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(startError ?? "")
            }
            // A sheet, not an alert: iOS 26 lays an alert's text field out
            // wider than the alert, and an alert has no room for the titles
            // the tab's agents gave their sessions.
            .sheet(item: $renaming) { tab in
                RenameTabSheet(tab: tab, titles: agents?.snapshot.sessionTitles(of: tab) ?? []) { label in
                    Task { try? await agents?.rename(tab, to: label) }
                }
            }
            // An alert, not a confirmation dialog: on iOS 26 that is a popover
            // anchored to the row or its swipe button, and goes away when the
            // swipe closes or a running agent redraws the row.
            .alert("Close “\(closing?.displayName ?? "")”?", isPresented: Binding(get: { closing != nil }, set: { if !$0 { closing = nil } })) {
                Button("Cancel", role: .cancel) {}
                Button("Close Tab", role: .destructive) {
                    if let tab = closing { Task { try? await agents?.close(tab) } }
                }
            } message: {
                Text("Everything running in this tab on your computer stops.")
            }
            .sheet(item: $renamingSpace) { ws in
                RenameTabSheet(workspace: ws) { label in
                    Task {
                        do { try await agents?.rename(ws, to: label) } catch { Haptics.notify(.error) }
                    }
                }
            }
            .alert("Close “\(closingSpace?.label ?? "")”?", isPresented: Binding(get: { closingSpace != nil }, set: { if !$0 { closingSpace = nil } })) {
                Button("Cancel", role: .cancel) {}
                Button("Close Workspace", role: .destructive) {
                    guard let ws = closingSpace else { return }
                    Haptics.notify(.warning)
                    Task {
                        do { try await agents?.close(ws) } catch { Haptics.notify(.error) }
                    }
                }
            } message: {
                Text("Every tab in this workspace closes, and their agents quit.")
            }
            // A tab closed on the Mac meanwhile has nothing left to ask about.
            // Read only while one is asked about: otherwise every change of
            // herdr's state ran this list's modifiers again (PM-382).
            .onChange(of: closing != nil || renaming != nil ? agents?.snapshot.tabs.map(\.id) : nil) { _, ids in
                guard let ids else { return }
                if let tab = closing, !ids.contains(tab.id) { closing = nil }
                if let tab = renaming, !ids.contains(tab.id) { renaming = nil }
            }
            // Nor a workspace.
            .onChange(of: closingSpace != nil || renamingSpace != nil ? agents?.snapshot.workspaces.map(\.id) : nil) { _, ids in
                guard let ids else { return }
                if let ws = closingSpace, !ids.contains(ws.id) { closingSpace = nil }
                if let ws = renamingSpace, !ids.contains(ws.id) { renamingSpace = nil }
            }
    }
}

private struct TabRow: View {
    let snapshot: HerdrSnapshot
    let tab: HerdrTab
    var muted = false
    /// Finished and opened since: no dot, whatever herdr still says.
    var read = false
    var note: RowNote?
    var pr: HerdrPR?
    /// Whether its work is in origin's default branch: an amber branch
    /// until it is, a quiet merge once it is.
    var landed: HerdrLanded?
    /// Its goal and loop: ◎ or an amber ⏸ beside the title, and the loop's
    /// next run where the time goes.
    var ongoing: HerdrOngoing?
    /// When the chat last moved, on the title's line.
    var time: String?
    /// The chat's own words a search matched, in place of the subtitle,
    /// the query's words picked out.
    var snippet: String?
    var query: String?
    /// The computer it's on, when the list holds several.
    var computer: String?
    /// That computer isn't answering: what the row shows is last time's.
    var offline = false
    /// Promote non-blocked row to Working when a Herdr Lead has working children.
    var workingOverride = false

    private var status: AgentStatus {
        let s = snapshot.status(of: tab)
        if workingOverride && s != .blocked { return .working }
        return read && s == .done ? .idle : s
    }
    private var title: String { snapshot.title(of: tab) }

    var body: some View {
        let panes = snapshot.panes(in: tab)
        let lead = snapshot.leadPane(in: tab)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(title)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    if muted {
                        Image(systemName: "bell.slash")
                            .font(.caption2)
                            .foregroundStyle(Theme.Text.secondary)
                            .accessibilityLabel("Muted")
                    }
                    if lead?.sleeping == true { SleepLeaf().transition(.scale(scale: 0.9).combined(with: .opacity)) }
                    if let mode = lead?.effectivePermissionMode { PermissionMark(mode: mode).transition(.scale(scale: 0.9).combined(with: .opacity)) }
                    if let goal = ongoing?.rowGoal { GoalRowGlyph(goal: goal).transition(.opacity) }
                    if panes.contains(where: { AgentComposerDrafts.hasDraft(forScopedPane: $0.id) }) {
                        Image(systemName: "pencil")
                            .font(.caption2)
                            .foregroundStyle(Theme.Text.tertiary)
                            .accessibilityLabel(String(localized: "Unsent draft"))
                    }
                    if let landed, landed.shown(withPR: pr != nil) { LandedMark(landed: landed).transition(.opacity) }
                    if let pr { PRBadge(pr: pr).transition(.opacity) }
                    if let loop = ongoing?.loop {
                        Spacer(minLength: 6)
                        LoopRowTime(loop: loop).layoutPriority(1)
                    } else if let time {
                        Spacer(minLength: 6)
                        Text(time)
                            .font(.footnote)
                            .monospacedDigit()
                            .foregroundStyle(Theme.Text.secondary)
                            .layoutPriority(1)
                    }
                }
                .animation(Motion.snappy, value: pr)
                .animation(Motion.snappy, value: landed?.state)
                .animation(Motion.snappy, value: ongoing)
                .animation(Motion.snappy, value: lead?.sleeping)
                .animation(Motion.snappy, value: lead?.permissionMode)
                HStack(spacing: 4) {
                    AgentGlyph(agent: lead?.agent)
                    if let computer {
                        // A quiet tag: whose agent it is, before what it does.
                        Text(offline ? String(localized: "\(computer) · offline") : computer)
                            .fontWeight(.medium)
                            .lineLimit(1)
                            .layoutPriority(1)
                        Text("·")
                    }
                    if let snippet {
                        Text(Self.marked(snippet, query: query ?? "")).lineLimit(2)
                    } else {
                        Text(subtitle(lead, count: panes.count)).lineLimit(1)
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if lead?.agent != nil || note != nil {
                StatusAccessory(status: status, note: note)
                    .id(note.map { "\($0)" } ?? status.rawValue)
                    .transition(.blurReplace)
            }
        }
        // Greyed: its state is the last the computer sent.
        .grayscale(offline ? 1 : 0)
        .opacity(offline ? 0.7 : 1)
        .animation(Motion.snappy, value: offline)
        .animation(Motion.snappy, value: status)
        .animation(Motion.snappy, value: note)
    }

    private func subtitle(_ pane: HerdrPane?, count: Int) -> String {
        var parts: [String] = []
        // What the chat is about, unless the title already says it; then
        // where it is.
        if let turn = pane?.turnTitle, !turn.isEmpty, turn != tab.label, turn != title {
            parts.append(turn)
        } else if let pane, let t = pane.title, !t.isEmpty, t != tab.label, t != title, !pane.titleIsAgentName, pane.topicTitle != title {
            parts.append(t)
        }
        if let cwd = pane?.shortCwd { parts.append(cwd) }
        if count > 1 { parts.append(String(localized: "\(count) panes")) }
        return parts.joined(separator: " · ")
    }

    /// The snippet with each word of the query in the text colour, bold.
    static func marked(_ text: String, query: String) -> AttributedString {
        var out = AttributedString(text)
        for term in AgentSearch.terms(query) {
            var from = out.startIndex
            while from < out.endIndex, let r = out[from...].range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) {
                out[r].foregroundColor = Theme.Text.primary
                out[r].inlinePresentationIntent = .stronglyEmphasized
                from = r.upperBound
            }
        }
        return out
    }
}

private extension View {
    /// Applies `foldingRow` when the row lives in a foldable section, while
    /// keeping a nested fold-summary row's top separator hidden so it never
    /// cuts across the parent-child tree trunk.
    @ViewBuilder
    func foldingRowIf(_ folds: SectionFolds, _ key: String?, hideTopSeparator: Bool = false) -> some View {
        let hidden = key.map { folds.hidden($0) } ?? false
        opacity(hidden ? 0 : 1)
            .listRowSeparator(hidden || hideTopSeparator ? .hidden : .automatic, edges: .top)
            .listRowSeparator(hidden ? .hidden : .automatic, edges: .bottom)
            .allowsHitTesting(!hidden)
    }
}

/// A row's role in a parent-child agent tree, matching desktop `hdsKidLink`
/// (`desktop-native/internal/app/hds_nest.go`): a short stem under the lead's
/// mark, a full-height trunk + branch (`├`) for non-final children, and a
/// rounded elbow (`└`) for the last child or the folded summary row.
enum KidTreeRole: Equatable {
    case parent
    case middle
    case last

    static func child(index: Int, count: Int, hasFoldRow: Bool) -> KidTreeRole {
        (index == count - 1 && !hasFoldRow) ? .last : .middle
    }
}

/// Hairline connector drawn inside `listRowBackground` (edge-to-edge vertically,
/// so adjacent rows meet with no gap across List row insets).
private struct KidTreeLine: View {
    let role: KidTreeRole
    let leadX: CGFloat
    @Environment(\.layoutDirection) private var layoutDirection

    /// Center of the 11pt `AgentGlyph` beneath the lead's title.
    private static let trunkOffset: CGFloat = 5.5
    private static let armGap: CGFloat = 5
    private static let cornerRadius: CGFloat = 6
    private static let parentStem: CGFloat = 8
    private static let strokeWidth: CGFloat = 1

    var body: some View {
        Canvas { ctx, size in
            guard size.width > 0, size.height > 0 else { return }
            let rawX = leadX + Self.trunkOffset
            let rawArmEnd = leadX + AgentPaneRow.indent - Self.armGap
            let rtl = layoutDirection == .rightToLeft
            let x = rtl ? size.width - rawX : rawX
            let armEnd = rtl ? size.width - rawArmEnd : rawArmEnd
            let dir: CGFloat = rtl ? -1 : 1
            let r = min(Self.cornerRadius, abs(armEnd - x))
            let midY = size.height / 2

            var path = Path()
            switch role {
            case .parent:
                let topY = max(0, size.height - Self.parentStem)
                path.move(to: CGPoint(x: x, y: topY))
                path.addLine(to: CGPoint(x: x, y: size.height))
            case .middle:
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: size.height))
                path.move(to: CGPoint(x: x, y: max(0, midY - r)))
                path.addQuadCurve(to: CGPoint(x: x + dir * r, y: midY), control: CGPoint(x: x, y: midY))
                path.addLine(to: CGPoint(x: armEnd, y: midY))
            case .last:
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: max(0, midY - r)))
                path.addQuadCurve(to: CGPoint(x: x + dir * r, y: midY), control: CGPoint(x: x, y: midY))
                path.addLine(to: CGPoint(x: armEnd, y: midY))
            }

            ctx.stroke(
                path,
                with: .color(Theme.Text.primary.opacity(0.16)),
                style: StrokeStyle(lineWidth: Self.strokeWidth, lineCap: .butt, lineJoin: .round)
            )
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Another agent in a tab, indented under the tab's row: its own title
/// and state.
private struct AgentPaneRow: View {
    let pane: HerdrPane
    let status: AgentStatus
    /// How far a tab's further agent sits in from its tab's row.
    static let indent: CGFloat = 22

    /// The pane's own name, else its topic, else its turn, else the agent's name.
    private var title: String {
        if let label = pane.label { return label }
        if let t = pane.topicTitle { return t }
        if let turn = pane.turnTitle, !turn.isEmpty { return turn }
        return pane.agent.flatMap { AgentKind(rawValue: $0)?.title } ?? pane.displayName
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(title)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    if pane.sleeping { SleepLeaf() }
                    if let mode = pane.effectivePermissionMode { PermissionMark(mode: mode) }
                }
                HStack(spacing: 4) {
                    AgentGlyph(agent: pane.agent)
                    if let cwd = pane.shortCwd { Text(cwd).lineLimit(1) }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            StatusAccessory(status: status)
                .id(status.rawValue)
                .transition(.blurReplace)
        }
        .padding(.leading, Self.indent)
        .animation(Motion.snappy, value: status)
    }
}

/// The row the finished agents another started fold into, under their
/// lead's: "3 finished", and a chevron that turns as it opens.
private struct KidFoldRow: View {
    let count: Int
    let open: Bool
    let toggle: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 8) {
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .rotationEffect(.degrees(open ? 0 : -90))
                    .animation(reduceMotion ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: open)
                Text("\(count) finished")
                    .monospacedDigit()
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .font(.footnote)
            .foregroundStyle(Theme.Text.secondary)
            .padding(.leading, AgentPaneRow.indent)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("agentsKidFold")
    }
}

/// Compact trailing fold button on a parent tab row that has nested child
/// sessions: quiet chevron while expanded, pill with hidden count while folded.
private struct ParentFoldButton: View {
    let count: Int
    let folded: Bool
    let tabID: String
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let showCount = folded && count > 0
        Button(action: action) {
            HStack(spacing: 3) {
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .rotationEffect(.degrees(folded ? -90 : 0))
                    .animation(reduceMotion ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: folded)
                if showCount {
                    Text("\(count)")
                        .font(.caption2.weight(.medium))
                        .monospacedDigit()
                }
            }
            .foregroundStyle(showCount ? Theme.Text.primary.opacity(0.75) : Theme.Text.secondary)
            .padding(.horizontal, showCount ? 7 : 6)
            .padding(.vertical, 5)
            .background {
                if showCount {
                    Capsule().fill(Theme.Text.primary.opacity(0.08))
                }
            }
            .frame(minWidth: 28, minHeight: 28)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(folded ? String(localized: "Show sub-sessions") : String(localized: "Hide sub-sessions"))
        .accessibilityValue(folded ? "Collapsed" : "Expanded")
        .accessibilityIdentifier("agentsParentFold:" + tabID)
    }
}


/// One tap to show a single workspace. A dot marks one with an agent
/// waiting on you.
private struct WorkspaceBar<Menu: View>: View {
    let snapshot: HerdrSnapshot
    @Binding var selected: String
    var muted: Set<String>
    var pinned: [String] = []
    var inset: CGFloat = Theme.Spacing.gutter
    var machine: (HerdrWorkspace) -> String? = { $0.machine }
    @ViewBuilder var menu: (HerdrWorkspace) -> Menu
    @AppStorage("agents.sortSpaces") private var spaceSort = AgentSort.herdr

    var body: some View {
        let pinnedSet = Set(pinned)
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip(String(localized: "All"), id: "", waiting: false)
                    ForEach(snapshot.workspaces(sortedBy: spaceSort, pinned: pinned)) { ws in
                        chip(ws.label, machine: machine(ws), id: ws.id, muted: ws.ids.contains(where: muted.contains), pinned: ws.ids.contains(where: pinnedSet.contains), waiting: snapshot.panes.contains { $0.workspaceID == ws.id && $0.agentStatus == .blocked })
                            .contextMenu { menu(ws) }
                    }
                }
                .padding(.horizontal, inset)
                .padding(.vertical, 2)
                .background { HorizontalScrollLock() }
            }
            .scrollBounceBehavior(.basedOnSize, axes: .vertical)
            .noScrollEdges()
            .scrollClipDisabled()
            .onAppear { proxy.scrollTo(selected, anchor: .center) }
            // A space chosen from the title comes into view on the bar.
            .onChange(of: selected) { _, id in withAnimation(Motion.snappy) { proxy.scrollTo(id, anchor: .center) } }
        }
    }

    private func chip(_ title: String, machine: String? = nil, id: String, muted isMuted: Bool = false, pinned isPinned: Bool = false, waiting: Bool) -> some View {
        let on = selected == id
        return Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { selected = id }
        } label: {
            HStack(spacing: 6) {
                if waiting { AgentStatusDot(status: .blocked) }
                if isPinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(on ? Theme.Surface.background.opacity(0.8) : Theme.Text.secondary) }
                Text(title).lineLimit(1)
                if let machine, !machine.isEmpty {
                    Text(machine)
                        .font(.caption)
                        .foregroundStyle(on ? Theme.Surface.background.opacity(0.7) : Theme.Text.secondary)
                        .lineLimit(1)
                }
                if isMuted { Image(systemName: "bell.slash").font(.caption2).foregroundStyle(on ? Theme.Surface.background : Theme.Text.secondary) }
            }
            .font(.subheadline.weight(on ? .semibold : .regular))
            .foregroundStyle(on ? Theme.Surface.background : Theme.Text.primary)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            // Glass, the selected one tinted with the text colour.
            .floatingChrome(Capsule(), tint: on ? Theme.Text.primary : nil, interactive: false)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .id(id)
    }
}

/// Asks whether the agents list's computer (nil: the one on screen) has
/// boards: until it answers, and again whenever it may have changed its
/// mind, back in the foreground or with its link back (X: @JonahFu).
private struct BoardsProbe: View {
    @AppEnvironment private var app
    @Environment(\.scenePhase) private var scenePhase
    let computer: String?
    let linkUp: Bool
    /// Bumped to ask again.
    @State private var ask = 0

    var body: some View {
        Color.clear
            .task(id: "\(app.connectionGeneration)|\(computer ?? "")|\(ask)") {
                let computer = computer
                app.boards.show(computer: computer, pairing: computer ?? app.pairing?.id)
                await app.boards.probe { app.api(on: computer) }
            }
            .onChange(of: scenePhase) { _, phase in if phase == .active { ask &+= 1 } }
            .onChange(of: linkUp) { _, up in if up { ask &+= 1 } }
    }
}

/// A row that opens another list: a quiet tile, a title and how many.
struct ListLinkRow: View {
    let title: String
    let systemImage: String
    /// How many; nil shows none.
    let count: Int?

    var body: some View {
        HStack(spacing: 12) {
            ListLinkTile(systemImage: systemImage)
            Text(title).foregroundStyle(Theme.Text.primary)
            Spacer(minLength: 0)
            if let count { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
        }
    }
}

/// The quiet tile at the head of a list row.
struct ListLinkTile: View {
    let systemImage: String

    var body: some View {
        RoundedRectangle(cornerRadius: 9, style: .continuous)
            .fill(Theme.Surface.composer)
            .frame(width: 36, height: 36)
            .overlay {
                Image(systemName: systemImage)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
            }
    }
}

/// The trailing edge of a row: a quiet word for an agent waiting on you, a
/// small galaxy while it works, a dot when it finished.
struct StatusAccessory: View {
    let status: AgentStatus
    /// What the agent needs, finer than its status, when known.
    var note: RowNote?

    var body: some View {
        Group {
            if let note {
                noted(note)
            } else {
                plain
            }
        }
        .animation(Motion.snappy, value: status)
    }

    @ViewBuilder
    private func noted(_ note: RowNote) -> some View {
        switch note {
        case .snoozed(let until, let autoResume):
            TimelineView(.periodic(from: .now, by: 15)) { ctx in
                HStack(spacing: 4) {
                    Image(systemName: "clock").font(.caption.weight(.semibold))
                    Text(HerdrSnoozeFormat.subtitle(until: until, autoResume: autoResume, now: ctx.date))
                        .font(.caption)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                .foregroundStyle(Theme.Text.secondary)
            }
        case .usageLimit:
            HStack(spacing: 5) {
                AgentStatusDot(status: .blocked)
                Text("Usage limit").font(.subheadline).foregroundStyle(Theme.Text.secondary)
            }
        case .later(let until):
            HStack(spacing: 4) {
                Image(systemName: "clock").font(.caption.weight(.semibold))
                Text(LaterChoice.when(until)).font(.subheadline)
            }
            .foregroundStyle(Theme.Text.secondary)
        case .exited:
            HStack(spacing: 5) {
                Circle().fill(Theme.Status.failed).frame(width: 7, height: 7)
                Text("Exited").font(.subheadline).foregroundStyle(Theme.Text.secondary)
            }
        case .approval, .answer:
            HStack(spacing: 5) {
                AgentStatusDot(status: .blocked)
                Text(note == .approval ? "Wants approval" : "Asked you").font(.subheadline).foregroundStyle(Theme.Text.secondary)
            }
        }
    }

    private var plain: some View {
        Group {
            switch status {
            case .blocked:
                HStack(spacing: 5) {
                    AgentStatusDot(status: status)
                    Text("Needs input").font(.subheadline).foregroundStyle(Theme.Text.secondary)
                }
            case .working:
                AgentWorkingIndicator()
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
            case .done:
                AgentStatusDot(status: status)
                    .transition(.scale(scale: 0.9, anchor: .center).combined(with: .opacity).animation(Motion.bouncy))
            case .idle, .unknown:
                EmptyView()
            }
        }
        .animation(Motion.snappy, value: status)
    }
}

/// An agent at work, as on the desktop (desktop-native hds_working.go): a
/// 3×3 matrix of fine dots with a soft band of light drifting through it on
/// the diagonal, top-left to bottom-right, over and over. It only fades (no
/// turning, no travel), so it stays quiet in a list where many agents work
/// at once, and every instance runs on the wall clock, so a column of
/// working rows breathes in step.
struct AgentWorkingIndicator: View {
    var size: CGFloat = 14
    /// A fixed moment instead of the clock, for rendering stills.
    var time: Double?
    /// Visual effects off (or Reduce Motion): one still frame, the band on
    /// the middle diagonal.
    @PlainEffects private var plain

    /// One pass of the light through the matrix.
    static let period = 1.6

    var body: some View {
        if let time {
            canvas(time)
        } else if plain {
            canvas(2.0 / 7 * Self.period)
        } else {
            FrameLoop(clip: Self.clip(size))
                .foregroundStyle(Theme.Text.secondary)
                .accessibilityElement()
                .accessibilityLabel("Working")
        }
    }

    /// One pass on the desktop's clock, 25 frames a second.
    static func clip(_ size: CGFloat) -> FrameLoop.Clip {
        let count = Int(period * 25)
        return .init(name: "working", side: size, count: count, period: period) { cg, i in
            for (rect, light) in dots(in: size, Double(i) / Double(count)) {
                cg.setFillColor(gray: 0, alpha: light)
                cg.fillEllipse(in: rect)
            }
        }
    }

    private func canvas(_ t: Double) -> some View {
        Canvas { ctx, box in Self.draw(&ctx, box, t) }
            .frame(width: size, height: size)
            .accessibilityLabel("Working")
    }

    /// Each dot's light (0–1) at phase `ph` (0–1): a Gaussian band whose
    /// centre goes round a loop of seven diagonals, five of them the
    /// matrix's and the rest a rest beyond its corner, so the light leaves
    /// at the bottom right as it comes back in at the top left with no jump.
    nonisolated static func levels(_ ph: Double) -> [Double] {
        let span = 7.0, sigma = 0.95
        let x = ph * span
        return (0..<9).map { i in
            let k = Double(i / 3 + i % 3) // its diagonal, 0–4
            let d = (k - x + span * 1.5).truncatingRemainder(dividingBy: span) - span / 2
            return exp(-d * d / (2 * sigma * sigma))
        }
    }

    /// The nine dots at phase `ph` in a box `side` wide, and how lit each is:
    /// dots of a sixth of the box on a pitch of three eighths.
    nonisolated private static func dots(in side: CGFloat, _ ph: Double) -> [(CGRect, Double)] {
        let dot = side / 6, pitch = side * 3 / 8
        let at = (side - 2 * pitch - dot) / 2
        return levels(ph).enumerated().map { i, v in
            let d = dot * (1 + 0.2 * v)
            let cx = at + CGFloat(i % 3) * pitch + dot / 2
            let cy = at + CGFloat(i / 3) * pitch + dot / 2
            return (CGRect(x: cx - d / 2, y: cy - d / 2, width: d, height: d), 0.2 + 0.8 * v)
        }
    }

    private static func draw(_ ctx: inout GraphicsContext, _ box: CGSize, _ t: Double) {
        // The ink is looked up once a frame: a dynamic colour makes a new
        // trait collection each time, nine a frame for every row at work.
        let ink = ctx.resolve(.color(Theme.Text.secondary))
        for (rect, light) in dots(in: box.width, t.truncatingRemainder(dividingBy: period) / period) {
            ctx.opacity = light
            ctx.fill(Path(ellipseIn: rect), with: ink)
        }
    }
}

/// The panes of a tab with more than one.
struct AgentTabView: View {
    @AppEnvironment private var app
    @Environment(\.herdrComputer) private var computer
    /// Over Biny's home on a phone: the header is the page's own.
    @Environment(\.chatHeaderInPage) private var headerInPage
    let tabID: String

    var body: some View {
        let agents = app.agents(on: computer)
        let snapshot = agents?.snapshot ?? .empty
        let tab = snapshot.tab(tabID)
        List(tab.map { snapshot.panes(in: $0) } ?? []) { pane in
            NavigationLink(value: AgentRoute.pane(HerdrScope.scoped(pane.id, computer))) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading) {
                        Text(pane.displayName).foregroundStyle(Theme.Text.primary).lineLimit(1)
                        HStack(spacing: 4) {
                            AgentGlyph(agent: pane.agent)
                            PathLine(pane.shortCwd ?? "")
                        }
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                    }
                    Spacer(minLength: 0)
                    if pane.agent != nil { StatusAccessory(status: agents?.shownStatus(pane) ?? pane.agentStatus) }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background.ignoresSafeArea())
        .navigationTitle(tab?.displayName ?? String(localized: "Tab"))
        .navigationBarTitleDisplayMode(.inline)
        .headerInPage(headerInPage) {
            HStack(spacing: 8) {
                PageHeaderBack()
                Text(tab?.displayName ?? String(localized: "Tab"))
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .padding(.leading, 4)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
        }
        .overlay {
            if tab == nil, agents?.connected == true {
                ContentUnavailableView("Tab closed", systemImage: "rectangle.slash")
            }
        }
    }
}

/// Where a new tab will appear, while the Mac opens it.
private struct StartingRow: View {
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Starting…").font(.body.weight(.medium)).foregroundStyle(Theme.Text.primary)
                Text("Opening a tab on your computer").font(.caption).foregroundStyle(Theme.Text.secondary)
            }
            .breathing(low: 0.5, period: 0.9)
            Spacer(minLength: 0)
            ProgressView().controlSize(.small)
        }
        .padding(.vertical, 2)
    }
}

/// A new herdr workspace: a folder on the Mac (picked by walking its folders,
/// or from the recent ones), a name, and whether Claude starts in it right away.
private struct NewWorkspaceSheet: View {
    /// The computers the list shows; with more than one, the sheet's first
    /// row picks which one the workspace opens on.
    let computers: [AgentFleet.Member]
    @State var computerID: String
    /// The folders a computer's panes are in, most used first.
    let folders: (HerdrSnapshot) -> [String]
    /// The computer, the new workspace (to show it) and its pane (to open it).
    let done: (AgentFleet.Member, String?, String?) -> Void

    private var computer: AgentFleet.Member { computers.first { $0.id == computerID } ?? computers[0] }
    private var agents: AgentsModel { computer.model }
    /// The chosen computer's own API, for walking its folders.
    private var api: BinyAPI? { computer.scope == nil ? nil : BinyAPI(backend: computer.model.backend) }

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var folder = ""
    @State private var agent: AgentKind? = .claude
    @State private var creating = false
    @State private var error: String?
    /// More folders the workspace spans, shown once asked for: most
    /// workspaces have one folder, so the form starts without them.
    @State private var extraDirs: [String] = []
    @State private var extraTyped = ""
    @State private var extraShown: Bool = {
        #if DEBUG
        if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_NEWWS"] == "folders" { return true }
        #endif
        return false
    }()
    /// Whether the walk picks one of the more folders, not the main one.
    @State private var browsingExtra = false
    /// The folders being walked on the computer; the first is where the walk began.
    @State private var browse: [String] = {
        #if DEBUG
        if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_NEWWS"] == "browse" { return ["~"] }
        #endif
        return []
    }()
    @State private var detent: PresentationDetent = {
        #if DEBUG
        // The More Folders run shows the whole form.
        if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_NEWWS"] == "folders" { return .large }
        #endif
        return .medium
    }()
    @AppStorage("newProject.showHidden") private var showHidden = false

    var body: some View {
        NavigationStack(path: $browse) {
            Form {
                if computers.count > 1 {
                    Section {
                        Picker("Computer", selection: $computerID) {
                            ForEach(computers, id: \.id) { m in
                                Text(m.title).tag(m.id)
                            }
                        }
                    }
                }
                Section {
                    Button {
                        Haptics.selection()
                        browsingExtra = false
                        browse = [folder.isEmpty ? "~" : folder]
                    } label: {
                        HStack(spacing: 12) {
                            Text("Folder").foregroundStyle(Theme.Text.primary)
                            Spacer(minLength: 8)
                            Text(folder.isEmpty ? String(localized: "Home") : Self.short(folder))
                                .font(.body.monospaced())
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(1)
                                .truncationMode(.head)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                    TextField("Name", text: $name, prompt: Text(defaultName.isEmpty ? String(localized: "Name") : defaultName))
                        .submitLabel(.done)
                }
                let recent = folders(agents.snapshot)
                if !recent.isEmpty {
                    Section("Recent Folders") {
                        ForEach(recent.prefix(8), id: \.self) { f in
                            Button {
                                Haptics.selection()
                                withAnimation(Motion.snappy) { folder = f }
                            } label: {
                                HStack {
                                    Label(Self.short(f), systemImage: "folder")
                                        .foregroundStyle(Theme.Text.primary)
                                        .lineLimit(1)
                                        .truncationMode(.head)
                                    Spacer()
                                    if folder == f {
                                        Image(systemName: "checkmark").foregroundStyle(Theme.accent).transition(.scale.combined(with: .opacity))
                                    }
                                }
                            }
                        }
                    }
                }
                Section {
                    Picker("Start", selection: $agent) {
                        Text("Nothing").tag(AgentKind?.none)
                        ForEach(agents.startable) { agent in Label { Text(agent.title) } icon: { agent.menuIcon }.tag(Optional(agent)) }
                    }
                }
                if extraShown {
                    MoreFoldersSection(
                        folders: extraDirs, typed: $extraTyped, header: "More Folders",
                        onAdd: { p in
                            withAnimation(Motion.snappy) { extraDirs = MoreFolders.adding(p, to: extraDirs) }
                            extraTyped = ""
                        },
                        onRemove: { p in withAnimation(Motion.snappy) { extraDirs.removeAll { $0 == p } } },
                        onBrowse: {
                            browsingExtra = true
                            browse = ["~"]
                        }
                    )
                } else {
                    // Quiet until wanted: a workspace that spans a backend
                    // and a frontend repo, a shared library.
                    Section {
                        Button {
                            Haptics.selection()
                            withAnimation(Motion.snappy) { extraShown = true }
                        } label: {
                            Label("More Folders", systemImage: "plus")
                                .font(.subheadline)
                                .foregroundStyle(Theme.Text.secondary)
                        }
                        .accessibilityIdentifier("newWorkspace.moreFolders")
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.Text.destructive) }
                }
            }
            .navigationTitle("New Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if creating {
                        ProgressView()
                    } else {
                        Button("Create", action: create).fontWeight(.semibold)
                    }
                }
            }
            .navigationDestination(for: String.self) { p in
                ComputerFolderPage(
                    api: api,
                    path: p, isRoot: p == browse.first, showHidden: $showHidden, busy: false,
                    pickTitle: { _ in browsingExtra ? "Add Folder" : "Use This Folder" },
                    onUp: { listing in
                        guard let parent = listing.parent, !browse.isEmpty else { return }
                        Haptics.selection()
                        browse[0] = parent
                    },
                    onHome: {
                        Haptics.selection()
                        browse = ["~"]
                    },
                    onPick: { p in
                        Haptics.selection()
                        if browsingExtra {
                            extraDirs = MoreFolders.adding(p, to: extraDirs)
                        } else {
                            folder = p
                        }
                        browse = []
                    },
                    onOpen: { browse.append($0) }
                )
                .id(p)
            }
            .interactiveDismissDisabled(creating)
        }
        .tint(Theme.accent)
        // Walking folders wants the room; the form itself fits half the screen.
        .onChange(of: browse.isEmpty) { _, empty in
            if !empty { detent = .large }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        // A folder or an agent picked on one computer means nothing on another.
        .task(id: computerID) {
            await agents.loadAgents()
            if let a = agent, !agents.startable.contains(a) { agent = agents.startable.first }
        }
        .onChange(of: computerID) {
            folder = ""
            extraDirs = []
            extraTyped = ""
            error = nil
            if let a = agent, !agents.startable.contains(a) { agent = agents.startable.first }
        }
    }

    /// The folder's last component, the name herdr would show anyway.
    private var defaultName: String {
        let f = folder.trimmingCharacters(in: .whitespaces)
        return f.isEmpty ? "" : (f as NSString).lastPathComponent
    }

    private static func short(_ path: String) -> String {
        path.replacing(/^\/Users\/[^\/]+/, with: "~")
    }

    private func create() {
        let label = name.trimmingCharacters(in: .whitespaces)
        let cwd = folder.trimmingCharacters(in: .whitespaces)
        // A folder still in the field counts as added.
        let typed = extraTyped.trimmingCharacters(in: .whitespaces)
        let dirs = typed.isEmpty ? extraDirs : MoreFolders.adding(typed, to: extraDirs)
        creating = true
        error = nil
        let computer = computer
        let agents = computer.model
        Task {
            defer { creating = false }
            do {
                let before = Set(agents.snapshot.workspaces.map(\.id))
                let pane = try await agents.newWorkspace(label: label.isEmpty ? nil : label, cwd: cwd.isEmpty ? nil : cwd, agent: agent, extraDirs: dirs)
                let ws = pane.flatMap { agents.snapshot.pane($0)?.workspaceID } ?? agents.snapshot.workspaces.first { !before.contains($0.id) }?.id
                Haptics.notify(.success)
                dismiss()
                done(computer, ws, agent != nil ? pane : nil)
            } catch {
                Haptics.notify(.error)
                withAnimation(Motion.snappy) { self.error = error.localizedDescription }
            }
        }
    }
}

/// herdr isn't running on the computer: install Herdr Core there, or start
/// it, from here. The computer reports how it goes.
/// One computer's note about moving its old herdr chats into Herdr Core:
/// where it stands, the chats that stayed, and the button that starts it.
private struct MigrateNote: View {
    let migration: HerdrMigration
    /// The computer's name, when the list holds several.
    let computer: String?
    let snapshot: HerdrSnapshot
    let start: () -> Void
    let close: () -> Void
    let open: (String) -> Void

    var body: some View {
        let m = migration
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if m.running { SpinnerMark().font(.subheadline) }
                Text(computer.map { "\($0) · \(m.title)" } ?? m.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !m.running {
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Close"))
                }
            }
            if let detail = m.detail {
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(3)
            }
            if m.showsLeft {
                ForEach(Array(m.left.prefix(4))) { sk in
                    Button { open(sk.paneID) } label: {
                        Text(line(sk))
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    .disabled(snapshot.pane(sk.paneID) == nil)
                }
                if m.left.count > 4 {
                    Text("+\(m.left.count - 4)").font(.footnote).foregroundStyle(Theme.Text.secondary)
                }
            }
            if let label = m.button {
                Button(label, action: start)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .padding(.top, 6)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Theme.Surface.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Surface.separator, lineWidth: 0.5))
    }

    private func line(_ sk: HerdrMigration.Skipped) -> String {
        var text = "\(sk.title) · \(HerdrMigration.why(sk.reason))"
        if let pane = snapshot.pane(sk.paneID), let ws = snapshot.workspace(pane.workspaceID), !ws.label.isEmpty {
            text = "\(ws.label) · \(text)"
        }
        return text
    }
}

private struct CoreSetupRow: View {
    let setup: HerdrSetup
    let agents: AgentsModel

    var body: some View {
        VStack(spacing: 10) {
            switch setup.phase {
            case .installing, .starting:
                ProgressView()
                Text(setup.phase == .installing ? "Installing Herdr Core…" : "Starting herdr…")
                    .font(.subheadline.weight(.medium))
            default:
                Text(setup.phase == .missing ? "Herdr Core isn't installed" : "herdr isn't running")
                    .font(.subheadline.weight(.semibold))
                if let error = setup.error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .textSelection(.enabled)
                }
                Button(setup.phase == .missing ? "Install Herdr Core" : "Start herdr") {
                    if setup.phase == .missing { agents.installCore() } else { agents.startCore() }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
    }
}

/// What a row says beside a chat, finer than herdr's status: what a
/// blocked agent waits for, an agent that quit, or a chat put off.
enum RowNote: Hashable {
    case approval, answer, exited, usageLimit
    case later(Date)
    case snoozed(Date, Bool)
}

/// What a swipe just did, and how to take it back.
struct UndoNote {
    let id = UUID()
    let text: String
    let undo: () -> Void
    /// What makes it final once Undo is no longer on offer.
    var commit: (() -> Void)? = nil
}

/// When a chat put off comes back: in an hour, this evening, tomorrow morning.
struct LaterChoice {
    let title: String
    let date: Date

    static func all(from now: Date, calendar: Calendar = .current) -> [LaterChoice] {
        var out = [LaterChoice(title: String(localized: "In 1 Hour"), date: now.addingTimeInterval(3600))]
        if let evening = calendar.date(bySettingHour: 20, minute: 0, second: 0, of: now), evening.timeIntervalSince(now) > 2 * 3600 {
            out.append(LaterChoice(title: String(localized: "This Evening · \(when(evening, now: now))"), date: evening))
        }
        if let day = calendar.date(byAdding: .day, value: 1, to: now), let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) {
            out.append(LaterChoice(title: String(localized: "Tomorrow Morning · \(morning.formatted(date: .omitted, time: .shortened))"), date: morning))
        }
        return out
    }

    /// "20:00" today, "Tomorrow 9:00", else the weekday and time.
    static func when(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return String(localized: "Tomorrow \(time)")
        }
        return date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
    }
}

/// What a swipe just did, with a way back, as a glass capsule over the
/// bottom of the list for a few seconds.
struct UndoToast: View {
    let text: String
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Button("Undo", action: undo)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .buttonStyle(.pressable)
        }
        .padding(.leading, 18)
        .padding(.trailing, 16)
        .frame(height: 44)
        .floatingChrome(Capsule())
        .transition(.floatUp)
    }
}

/// The Agents list's search field, where the chats list has its own: on a
/// phone the system's, along the bottom; in a sidebar (an iPad, a Duo), or
/// before iOS 26, the field that floats at the foot of the list
/// (ThreadsView.swift's ListSearch).
private struct AgentListSearch: ViewModifier {
    @Binding var query: String
    var sidebar: Bool
    var openPage: String?
    /// Bumped (⌘K, /) to put the keyboard in the field.
    var focusRequest = 0
    /// Off where the list keeps a field of its own over it (`asSide`).
    var on = true
    @FocusState private var focused: Bool

    func body(content: Content) -> some View {
        if !on {
            content
        } else if !sidebar, #available(iOS 26.0, *) {
            content
                .searchable(text: $query, prompt: Text("Search"))
                .searchFocused($focused)
                .toolbar { DefaultToolbarItem(kind: .search, placement: .bottomBar) }
                .onChange(of: focusRequest) { _, _ in focused = true }
        } else {
            content.modifier(ListSearch(query: $query, openPage: openPage, focusRequest: focusRequest))
        }
    }
}

/// How far a list is pulled down past its top (positive), or scrolled up
/// from it (negative), as it changes. Before iOS 18 nothing is reported.
private struct PullPast: ViewModifier {
    let on: Bool
    let report: (CGFloat) -> Void

    func body(content: Content) -> some View {
        if on, #available(iOS 18.0, *) {
            content.onScrollGeometryChange(for: CGFloat.self) { -($0.contentOffset.y + $0.contentInsets.top) } action: { _, d in report(d) }
        } else {
            content
        }
    }
}

/// Stands in at the top for Needs You once it scrolled away: how many wait
/// on you, how many finished unread. A tap scrolls back up to them.
private struct QueuePill: View {
    let blocked: Int
    let done: Int
    let tap: () -> Void

    var body: some View {
        if blocked + done > 0 {
            Button(action: tap) {
                HStack(spacing: 10) {
                    if blocked > 0 {
                        HStack(spacing: 5) {
                            AgentStatusDot(status: .blocked)
                            Text(blocked, format: .number)
                        }
                    }
                    if done > 0 {
                        HStack(spacing: 5) {
                            AgentStatusDot(status: .done)
                            Text(done, format: .number)
                        }
                    }
                    Image(systemName: "arrow.up").font(.caption.weight(.semibold)).foregroundStyle(Theme.Text.secondary)
                }
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .floatingChrome(Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("\(blocked) waiting on you, \(done) finished"))
        }
    }
}

// A List finds a row for ScrollViewReader by its ForEach identity: an .id()
// on a row scrolled out of sight is not looked up, so the queue pill's
// scrollTo up to Needs You did nothing (2026-11-27, iPad). The rows' ForEach
// ids are the same strings the pill and the scrubber scroll to.
extension HerdrTab {
    var agentsRowID: String { AgentsHomeView.rowID(id) }
    var agentsNeedsRowID: String { AgentsHomeView.needsRowID(id) }
    var agentsPinRowID: String { AgentsHomeView.pinRowID(id) }
}


/// A computer's name over its workspaces, when the list is by workspace
/// and holds several computers.
private struct ComputerHeader: View {
    let title: String
    var offline = false

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "desktopcomputer")
            Text(title).lineLimit(1)
            if offline {
                Text("Offline").foregroundStyle(Theme.Text.secondary).fontWeight(.regular)
            }
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(Theme.Text.primary)
        .padding(.top, 6)
    }
}

/// Quiet connecting overlay that escalates past 10s with elapsed seconds and a
/// Retry trigger instead of spinning indefinitely on a stalled link.
private struct AgentsConnectingOverlay: View {
    let retry: () -> Void
    @State private var started = Date()
    @State private var elapsed: Int = 0

    private static let escalateAfter = 10

    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            if elapsed >= Self.escalateAfter {
                Text("Connecting · \(elapsed)s")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
                Button {
                    Haptics.selection()
                    started = Date()
                    elapsed = 0
                    retry()
                } label: {
                    Text("Retry")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 5)
                        .background(Theme.Text.primary.opacity(0.06), in: Capsule())
                        .overlay(Capsule().strokeBorder(Theme.Text.primary.opacity(0.14), lineWidth: 0.5))
                }
                .buttonStyle(.pressable)
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                elapsed = max(0, Int(Date().timeIntervalSince(started)))
            }
        }
    }
}
