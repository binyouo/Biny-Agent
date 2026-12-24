// Root observable state: pairing → backend → socket → threads. One instance
// lives for the app's lifetime and is injected into the environment.

import Foundation
import Observation
import SwiftUI
import UserNotifications

enum ConnectionStatus: Sendable, Equatable {
    case unpaired
    case connecting
    case online
    case offline(String)

    var isOnline: Bool { self == .online }
}

@MainActor
@Observable
final class AppModel {
    /// The Mac on screen. A phone can be paired with several; one is
    /// connected at a time.
    private(set) var pairing: Pairing?
    /// Every paired Mac, in the order they were paired.
    private(set) var pairings: [Pairing] = []
    private(set) var backend: (any Backend)? {
        didSet { LiveTranslator.shared.attach(backend) } // Chat/LiveTranslate.swift
    }
    private(set) var api: BinyAPI?

    /// Tests: answer requests from `backend` without pairing or a socket.
    func useBackendForTesting(_ backend: any Backend) {
        self.backend = backend
        api = BinyAPI(backend: backend)
    }
    private(set) var socket: ThreadSocket?
    private var questionSocket: HandoffSocket?
    private var approvalSocket: HandoffSocket?
    /// The coding agents in herdr on this Mac, when its Biny serves them.
    private(set) var agents: AgentsModel?
    /// The agents on every other paired computer, kept connected beside the
    /// one on screen: the agents page lists them all together, and each
    /// one's actions go to its own computer (X: @Orz_C).
    private(set) var peerAgents: [String: AgentsModel] = [:]
    /// Stand-in computers beside the one on screen (BINY_DEV_HERDR_PEERS).
    @ObservationIgnored var devPeers: [Pairing] = []
    @ObservationIgnored private var peerBackends: [String: any Backend] = [:]
    @ObservationIgnored private var peerAPIs: [String: BinyAPI] = [:]
    /// Questions the Mac is blocked on right now, newest last.
    private(set) var pendingQuestions: [PendingQuestion] = []
    /// Tool calls (a Bash command, say) waiting on the user's OK, newest last.
    private(set) var pendingApprovals: [PendingApproval] = []
    private(set) var status: ConnectionStatus = .unpaired
    /// The other paired computers: online or not, as the relay last said,
    /// for the device menus and Settings → Your Devices (Discord: jjb).
    private(set) var presence: [String: PairingPresence] = [:]
    @ObservationIgnored private var presenceAskedAt: ContinuousClock.Instant?
    /// Which road a relay pairing's tunnel is on right now: straight to the
    /// Mac on this network, or through the relay. Nil while not connected.
    /// Which direct road (the LAN, Tailscale, the internet); nil on the
    /// relay or while not connected.
    private(set) var road: DirectRoad?
    private(set) var route: TunnelRoute? {
        didSet {
            guard let route else { return }
            // Off the relay and onto the Mac's own network: worth a word (unless muted, Discord: Steven).
            if route == .direct, lastRoute == .relay, LocalRouteNotice.isEnabled { movedToLocal = .now }
            lastRoute = route
            for fn in redialers.values { fn() }
            agents?.redialNow()
            if let s = socket { Task { await s.redialNow() } }
            if let q = questionSocket { Task { await q.redialNow() } }
            if let ap = approvalSocket { Task { await ap.redialNow() } }
        }
    }
    /// Incremented whenever the app resumes into the foreground, so
    /// `ReconnectingNote` resets any elapsed time accrued while suspended.
    private(set) var foregroundTick: UInt64 = 0
    /// Monotonic counter bumped on every `sync_connected` event so an in-flight
    /// `bootstrapNow()` failure cannot clobber a newer `.online` transition.
    @ObservationIgnored private var syncConnectedGen: UInt64 = 0
    /// Monotonic counter bumped on `resume()` so a pre-background `holdBanner`
    /// wait does not expire immediately upon returning to the foreground.
    @ObservationIgnored private var resumeGeneration: UInt64 = 0
    /// Live sockets that redial the moment the tunnel comes back or moves
    /// between the relay and the LAN, rather than after their backoff.
    @ObservationIgnored private var redialers: [UUID: @MainActor () -> Void] = [:]

    func onRedial(_ fn: @escaping @MainActor () -> Void) -> UUID {
        let id = UUID()
        redialers[id] = fn
        return id
    }

    func removeRedial(_ id: UUID) { redialers[id] = nil }
    /// The road before the last one, through the gaps of a switch.
    @ObservationIgnored private var lastRoute: TunnelRoute?
    /// When the tunnel last moved from the relay onto the local network;
    /// the root shows a short note unless muted via LocalRouteNotice.
    var movedToLocal: Date?
    /// since; the root says so where the reader is.
    var herdrChatClosedAt: Date?
    /// Bumped each time a backend is stood up. A chat page on screen
    /// re-attaches and reloads on the change, so a page opened across a
    /// re-pair never keeps a spinner or an empty list from the old link.
    private(set) var connectionGeneration = 0

    private(set) var settings = AppSettings(nil)
    private(set) var models: [ModelInfo] = []
    private(set) var threads: [ChatThread] = []
    private(set) var generatingIds: Set<String> = []
    /// Chats compacting right now, open here or not; see
    /// `CompactionHeal.note(_:_:in:)`. No view reads it.
    @ObservationIgnored private var compactingIds: Set<String> = []
    /// Biny thread IDs with an active background subagent run still streaming.
    private(set) var subagentWorkingIds: Set<String> = []
    /// Biny thread IDs currently actively leading (Lead mode on or working/needs-you children).
    private(set) var activeLeadIds: Set<String> = []
    /// Biny thread IDs that are Leads with at least one actively working child.
    private(set) var workingLeadIds: Set<String> = []
    /// Local Herdr pane IDs that are Leads with at least one actively working child.
    private(set) var workingHerdrLeadPaneIds: Set<String> = []
    /// Biny thread IDs currently linked as children of any Lead session.
    private(set) var leadChildIds: Set<String> = []
    /// Connect-time generating_snapshot subagent thread IDs, before individual runs are fetched.
    @ObservationIgnored private var subagentSnapshotIds: Set<String> = []
    /// Live subagent message IDs seen streaming per thread.
    @ObservationIgnored private var liveSubagentRuns: [String: Set<String>] = [:]
    /// `generatingIds` is the Mac's word only from the connect-time
    /// snapshot until the socket drops: a turn that ends while it is down
    /// stays in the set until the next snapshot.
    @ObservationIgnored private(set) var generatingIdsCurrent = false
    /// When each thread was last seen generating (live or in a snapshot),
    /// so a "reply finished" notification older than that is ignored.
    @ObservationIgnored private var generatingSeenAt: [String: Date] = [:]
    /// The personal agent's background runs, for the session chips on screen.
    let personalRuns = PersonalRunStore()
    /// The Mac's boards (docs/board.md), for the Boards page.
    let boards = BoardStore()
    private(set) var threadsLoaded = false
    private(set) var workspaces: [Workspace] = []
    /// The GTD layout's labels (GET /api/thread-labels).
    private(set) var threadLabels: [ThreadLabel] = []
    /// This Mac's chats as the phone last saw them (see ThreadCache).
    var threadCache: ThreadCache? {
        #if DEBUG
        if let threadCacheForTesting { return threadCacheForTesting }
        #endif
        return ThreadCache(pairing: pairing?.id)
    }
    #if DEBUG
    @ObservationIgnored var threadCacheForTesting: ThreadCache?
    /// Tests: a tap on the side switch over the chat list (pickSide).
    var devSideRequest: SidebarSide?
    /// Tests: a phone's tabs and herdr stack, as a tap on the bar or a row
    /// changes them (PM-393).
    @ObservationIgnored weak var devPhoneTabs: PhoneTabsNav?
    #endif

    /// A pairing link that arrived from outside the app, awaiting confirmation.
    var pendingPairingLink: PairingLink?

    // Notifications (see PushNotifications.swift)

    /// APNs device token, hex. Arrives once per launch on an authorized phone.
    private(set) var pushToken: String?
    private(set) var notificationStatus: UNAuthorizationStatus = .notDetermined
    /// Whether the Mac can actually deliver a push: it needs a live relay
    /// tunnel, a LAN pairing has no road to a locked phone. Nil until the
    /// Mac has been asked.
    private(set) var pushCapable: Bool?
    /// The computer's own Biny update, as its updater reports it (nil
    /// until asked, or from a Biny that doesn't say).
    private(set) var desktopUpdate: DesktopUpdate?
    /// Set while the computer restarts into an update this phone asked
    /// for: the connection note says so instead of "Connection lost".
    private(set) var desktopRestarting: DesktopRestart?
    @ObservationIgnored private var desktopUpdatePoll: Task<Void, Never>?
    /// Asks the computer until it is back from that restart.
    @ObservationIgnored private var desktopRestartPoll: Task<Void, Never>?
    /// The conversation on screen right now; its own notifications stay
    /// silent while the reader is looking at it. Compared by `threadId`,
    /// which follows a draft into its adopted server id.
    weak var visibleThread: ThreadModel? {
        didSet { if let id = visibleThread?.threadId { markReplySeen(id) } }
    }
    /// Replies that ended while their chat was off screen, and when: the
    /// list's New Replies, until the chat is opened. Kept on this phone.
    private(set) var unseenReplies: [String: Date] = [:]
    /// Chats whose last reply failed while they were not on screen; a bot's
    /// avatar shows it until the chat is read or its next turn starts.
    private(set) var failedReplies: Set<String> = []
    /// A hardware-keyboard command from the menu bar (BinyCommands); the
    /// list carries it out.
    var keyRequest: KeyRequest?
    /// The agent pane on screen right now (chat or screen), likewise:
    /// its "finished" and "needs you" pushes stay silent while it is shown.
    @ObservationIgnored var visibleAgentPane: String?
    /// The chat list is open over Biny's home (ThreadsView keeps this).
    /// Another computer picked from there opens on its list too, not on
    /// its home (Discord: Been).
    @ObservationIgnored var chatListOpen = false
    /// Set by a switch made from the chat list; the new computer's
    /// ThreadsView takes it and opens its list.
    @ObservationIgnored var landOnChatList = false
    /// Settings is up (RootView shows it). It stays up across a switch
    /// to another computer made in it (Discord: Been).
    var settingsOpen = false
    /// A thread a tapped notification wants opened; the list consumes it.
    var requestedThreadId: String?
    /// Bumped when a chat's New Replies dots go back to the list, which
    /// then scrolls to New Replies (ThreadsView.repliesAnchor).
    var revealRepliesTick = 0
    /// What a shortcut (Siri, the Action Button) asked for; ThreadsView
    /// opens the page and hands the composer its part (BinyIntents.swift).
    var pendingIntent: PendingIntent?
    /// Biny's conversation is on screen for a shortcut: its composer
    /// listens, or sends these words.
    var composerIntent: PendingIntent?
    /// Something shared to Biny from another app (the BinyShare
    /// extension), waiting for the reader to pick its chat.
    var pendingShare: ShareInbox.Payload?
    /// A shared thing on its way into a chat's composer.
    var shareDraft: ShareDraft?
    /// A tapped compose link (ComposeLink) the chat list opens.
    var composeLink: ComposeLink?

    /// Picks up a share the extension left, if none is being placed.
    func takeShares() {
        guard pairing != nil, pendingShare == nil, shareDraft == nil else { return }
        pendingShare = ShareInbox.pending().last
    }
    /// Bumped when the Mac says its personal agent's runs or approvals
    /// changed: what the personal pages reload on instead of polling.
    private(set) var personalTick = 0
    /// Multi-bot personal agents, collaborative rooms, and speaking-bot state.
    let bots = BotsModel()
    /// Bumped when a legion operation on the Mac moved (`legion_changed`):
    /// the open chat's squad bar refetches.
    private(set) var legionTick = 0
    /// A tapped legion question: the chat showing that operation opens its
    /// battle sheet, and consumes this.
    var requestedLegion: LegionRequest?
    /// The request opens its page over the one showing (Back returns
    /// there), rather than making it the only page.
    var requestedPush = false
    /// A thread a tapped notification opened, whose page should land on the
    /// start of the last reply rather than its end; the chat consumes it.
    var landOnAnswerThreadId: String?
    /// When that was asked: the landing waits for a fetch requested since,
    /// not the rows an open page already held.
    private(set) var landOnAnswerAskedAt: Date?
    private var pushRegistrationTask: Task<Void, Never>?
    /// The `notify` the computers were last given (NotifyPrefs): a change
    /// to the settings or to the paired cores registers again.
    @ObservationIgnored private var toldNotify: JSONValue?
    @ObservationIgnored private var notifyResend: Task<Void, Never>?
    @ObservationIgnored private var mirrorsWatch: Task<Void, Never>?

    /// Model the composer uses for new threads, kept per paired computer:
    /// each has its own providers, and one computer's pick was reset
    /// whenever another lacked it.
    var selectedModel: String? {
        didSet { saveMacPref(selectedModel, "composer.model") }
    }
    var reasoningEffort: String? {
        didSet { saveMacPref(reasoningEffort, "composer.effort") }
    }
    /// Fast for new chats, the last one chosen (nil: never chosen).
    var fastMode: Bool? {
        didSet { saveMacPref(fastMode.map { $0 ? "on" : "off" }, "composer.fast") }
    }

    private func saveMacPref(_ value: String?, _ base: String) {
        // Nothing paired: nothing to keep it for.
        guard let id = pairing?.id else { return }
        UserDefaults.standard.set(value, forKey: MacScope.key(base, id))
    }

    /// The computer on screen's own preferences (MacScope), the ones kept
    /// before they were per computer moved into it first.
    private func loadMacPrefs() {
        MacScope.current = pairing?.id
        guard let id = pairing?.id else {
            selectedModel = nil
            reasoningEffort = nil
            fastMode = nil
            return
        }
        MacScope.adoptLegacy(into: id)
        // Both project orders from the first frame, before the Mac answers
        // (Discord: Been): the list opened in the Mac's order and then
        // jumped to the phone's own.
        loadPhoneProjectOrder()
        selectedModel = UserDefaults.standard.string(forKey: MacScope.key("composer.model", id))
        reasoningEffort = UserDefaults.standard.string(forKey: MacScope.key("composer.effort", id))
        fastMode = UserDefaults.standard.string(forKey: MacScope.key("composer.fast", id)).map { $0 == "on" }
    }

    /// Open per-thread models, kept alive while their views are on the stack.
    private var threadModels: [String: ThreadModel] = [:]
    private var eventTask: Task<Void, Never>?
    private var questionTask: Task<Void, Never>?
    private var approvalTask: Task<Void, Never>?
    private var observerToken: UUID?
    /// When the app last came to the foreground. iOS reclaims a frozen
    /// app's sockets, so the link usually drops right after, and its full
    /// redial (TLS, the E2E handshake through the relay, the socket open)
    /// takes a few seconds: the note used to flash on nearly every unlock.
    @ObservationIgnored private var resumedAt: ContinuousClock.Instant?
    static let resumeDropWindow: Duration = .seconds(10)
    /// A thread Biny opened to look at a herdr chat that stopped. Its result
    /// goes back to the main conversation, so the server leaves it out of the
    /// thread list and a live event must not bring it in (X: @khoilv). Older
    /// ones carry no flag and are told by their title.
    nonisolated static func isHerdrFollowUp(_ thread: JSONValue) -> Bool {
        guard let run = thread["metadata"]?["personalRun"] else { return false }
        if run["herdrFollowUp"]?.bool == true { return true }
        guard let title = thread["title"]?.string else { return false }
        return run["kind"]?.string == "dispatch" && (title == "herdr" || title.hasPrefix("herdr · "))
    }
    /// The server's list as `threads` holds it: newest first, without the
    /// threads that are no conversation (`ChatThread.isHidden`). The copy
    /// the next difference applies to (`ThreadListing`) keeps every row.
    nonisolated static func listed(_ list: [ChatThread]) -> [ChatThread] {
        list.filter { !$0.isHidden }.sorted { $0.updatedAt > $1.updatedAt }
    }
    /// How long an expected drop gets to come back before it is reported.
    static let expectedDropHold: Duration = .seconds(6)
    /// Any other drop: the Mac reconnecting to the relay, a phone network
    /// hiccup. Long enough for one to come back.
    static let dropHold: Duration = .seconds(5)
    /// When the threads socket last dropped, for the "back after" log line.
    @ObservationIgnored private var linkDownAt: ContinuousClock.Instant?
    @ObservationIgnored private var bootstrapRetry: Task<Void, Never>?
    @ObservationIgnored private var bootstrapRetryDelay: Double = 2

    init() {
        Log.app.info("launch \(Log.deviceLine)")
        pairings = PairingStore.loadAll()
        pairing = pairings.first { $0.id == PairingStore.activeId } ?? pairings.first
        // Pairings saved before one computer was known by its id.
        let folded = PairingStore.duplicates(in: pairings, active: pairing?.id)
        if !folded.isEmpty {
            folded.forEach(PairingStore.remove)
            pairings = PairingStore.loadAll()
        }
        pendingIntent = IntentInbox.takeEarly()
        #if DEBUG
        if pairing == nil, let dev = ProcessInfo.processInfo.environment["BINY_DEV_BASE_URL"], let link = PairingLink.parse("biny://connect?u=\(dev)") {
            pairing = Pairing(id: "dev", link: link, pairedAt: Date())
        }
        if let id = ProcessInfo.processInfo.environment["BINY_DEV_SWITCH"] {
            // Headless runs: switch to another paired Mac 3s in.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(3))
                self?.switchTo(id)
            }
        }
        #endif
        loadMacPrefs()
        if pairing != nil { connect() }
        watchPushMirrors()
    }

    // MARK: Pairing

    /// Pair with a Mac (again, if it is already on the list) and show it.
    func pair(with link: PairingLink) throws {
        let p = try PairingStore.save(link)
        pairings = PairingStore.loadAll()
        switchTo(p.id, force: true)
    }

    /// Show another paired Mac. Its conversations replace this one's; the
    /// Mac left behind keeps pushing, so its notifications still arrive.
    func switchTo(_ id: String, force: Bool = false) {
        guard let p = pairings.first(where: { $0.id == id }) else { return }
        guard force || p.id != pairing?.id else { return }
        Log.app.info("switch to Mac \(p.id)")
        landOnChatList = chatListOpen
        PairingStore.activeId = p.id
        disconnect()
        resetMacState()
        pairing = p
        loadMacPrefs()
        connect()
    }

    /// Forget the Mac on screen.
    func unpair() {
        if let id = pairing?.id { forget(id) }
    }

    /// Forget a paired Mac. The one on screen hands over to another
    /// paired Mac, or back to the pairing screen when it was the last.
    func forget(_ id: String) {
        let isActive = pairing?.id == id
        // Say goodbye first: that Mac must stop pushing to a phone that no
        // longer shows its conversations. Only the connected Mac can be
        // told; another one learns when a push to this phone bounces.
        if isActive, let api, let token = pushToken {
            Task { _ = try? await api.backend.delete("/api/mobile/push-devices/\(token)") }
        }
        PairingStore.remove(id)
        MacScope.forget(id)
        pairings = PairingStore.loadAll()
        guard isActive else { syncPeerAgents(); return }
        if let next = pairings.first {
            switchTo(next.id, force: true)
        } else {
            disconnect()
            resetMacState()
            pairing = nil
            settingsOpen = false
            loadMacPrefs()
        }
    }

    /// The Mac removed this phone in its Settings and refuses it now. Forget
    /// that pairing, and the id it knew us by: scanning its code again
    /// pairs afresh rather than being refused again.
    private func removedByMac(_ id: String) {
        guard let p = pairings.first(where: { $0.id == id }) else { return }
        Log.app.info("this phone was removed by the Mac; forgetting the pairing")
        DeviceIdentity.forget(p.link)
        forget(id)
    }

    /// Everything that belongs to the Mac being left.
    private func resetMacState() {
        pushCapable = nil
        desktopUpdate = nil
        desktopRestarting = nil
        desktopUpdatePoll?.cancel()
        desktopUpdatePoll = nil
        desktopRestartPoll?.cancel()
        desktopRestartPoll = nil
        threads = []
        unseenReplies = [:]
        settingsFresh = false
        workspaces = []
        threadLabels = []
        threadsLoaded = false
        models = []
        generatingIds = []
        compactingIds = []
        subagentWorkingIds = []
        activeLeadIds = []
        workingLeadIds = []
        workingHerdrLeadPaneIds = []
        leadChildIds = []
        subagentSnapshotIds = []
        liveSubagentRuns = [:]
        generatingIdsCurrent = false
        generatingSeenAt = [:]
        personalRuns.reset()
        boards.reset()
        requestedThreadId = nil
        landOnAnswerThreadId = nil
        landOnAnswerAskedAt = nil
        composerIntent = nil
        status = .unpaired
    }

    // MARK: Connection

    func connect() {
        guard let pairing else { return }
        if backend != nil { return }
        let pairingId = pairing.id
        let identity = BackendIdentity(deviceId: DeviceIdentity.id(for: pairing.link), name: UIDevice.current.name) { [weak self] in
            Task { @MainActor in self?.removedByMac(pairingId) }
        }
        let b: any Backend = pairing.link.e2e
            ? RelayBackend(origin: pairing.link.target, code: pairing.link.code, identity: identity)
            : DirectBackend(base: pairing.link.target, identity: identity)
        backend = b
        route = nil
        road = nil
        lastRoute = nil
        if let relay = b as? RelayBackend {
            let onRoute: @Sendable (TunnelRoute?, DirectRoad?) -> Void = { [weak self] r, d in
                guard let model = self else { return }
                Task { @MainActor in
                    guard model.backend === relay else { return }
                    model.road = d
                    if model.route != r { model.route = r }
                }
            }
            Task { _ = await relay.tunnel.observeRoute(onRoute) }
        }
        let api = BinyAPI(backend: b, scope: pairingId)
        self.api = api
        let socket = ThreadSocket(backend: b)
        self.socket = socket
        status = .connecting
        listFetches = ListFetches()
        connectionGeneration &+= 1
        eventTask = Task { [weak self] in
            let events = await socket.events()
            await socket.start()
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                self.handle(e)
            }
        }
        let qs = HandoffSocket(backend: b, path: "/ws/handoff/user-questions")
        questionSocket = qs
        questionTask = Task { [weak self] in
            let events = await qs.events()
            await qs.start()
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                self.handleQuestion(e)
            }
        }
        // While the phone listens here, a server with no desktop window
        // (a headless biny-server) asks the phone instead of refusing.
        let aps = HandoffSocket(backend: b, path: "/ws/handoff/tool-approvals")
        approvalSocket = aps
        approvalTask = Task { [weak self] in
            let events = await aps.events()
            await aps.start()
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                self.handleApproval(e)
            }
        }
        // The list as it was last time, until the Mac's own answer. Read
        // off the main thread: a Mac with a couple of thousand chats keeps a
        // list of megabytes, and parsing it here held the first frames of
        // every cold start.
        if !threadsLoaded, threads.isEmpty, let cache = threadCache {
            let mac = pairing.id
            let copy = Task.detached(priority: .userInitiated) { () -> ThreadCache.List? in
                guard var l = cache.list() else { return nil }
                l.threads.sort { $0.updatedAt > $1.updatedAt }
                return l
            }
            api.startFrom(Task.detached(priority: .userInitiated) { await copy.value?.listing })
            Task { [weak self] in
                let cached = await copy.value
                guard let self, let cached, self.pairing?.id == mac, !self.threadsLoaded, self.threads.isEmpty else { return }
                self.threads = Self.listed(cached.threads)
                if self.workspaces.isEmpty { self.workspaces = cached.workspaces }
            }
        }
        let agents = AgentsModel(backend: b, cache: AgentCache(pairing: pairing.id))
        agents.activity = AgentsActivity(backend: b, pairing: pairing.id)
        self.agents = agents
        agents.start()
        syncPeerAgents()
        Task { await self.bootstrap() }
    }

    // MARK: Every computer's agents

    /// The agents of the computer a page belongs to: nil for the one on
    /// screen, else a pairing's id.
    func agents(on computer: String?) -> AgentsModel? {
        guard let computer else { return agents }
        return peerAgents[computer]
    }

    /// The backend of the computer a page belongs to.
    func backend(on computer: String?) -> (any Backend)? {
        guard let computer else { return backend }
        return peerAgents[computer]?.backend
    }

    /// Whether the computer a page belongs to has a screen Remote Desktop
    /// can show: a server said it has none.
    func hasScreen(on computer: String? = nil) -> Bool {
        guard let computer else { return pairing?.noDisplay != true }
        return pairings.first { $0.id == computer }?.noDisplay != true
    }

    /// The API client of the computer a page belongs to (nil for the active Mac).
    func api(on computer: String?) -> BinyAPI? {
        guard let computer else { return api }
        guard let b = peerAgents[computer]?.backend else { return nil }
        if let existing = peerAPIs[computer], existing.backend === b { return existing }
        let created = BinyAPI(backend: b, scope: computer)
        peerAPIs[computer] = created
        return created
    }

    /// The API client of the computer whose boards are shown (BoardStore.computer).
    var boardsAPI: BinyAPI? { api(on: boards.computer) }

    /// Whether any connected computer has an agent waiting on user input,
    /// without allocating an `AgentFleet` or merging snapshots.
    var anyAgentBlocked: Bool {
        if agents?.snapshot.anyBlocked == true { return true }
        return peerAgents.values.contains { $0.available != false && $0.snapshot.anyBlocked }
    }

    /// The computers the agents page lists, the one on screen first: every
    /// paired one, or only `only`. Nil while nothing is connected.
    func agentFleet(only: String? = nil) -> AgentFleet? {
        guard let agents else { return nil }
        var members: [AgentFleet.Member] = []
        let here = pairing?.id ?? ""
        if only == nil || only == "" || only == here {
            members.append(.init(id: here, title: pairing?.title ?? agents.backend.displayName, model: agents, scope: nil))
        }
        for p in peerPairings where only == nil || only == "" || only == p.id {
            // A computer whose Biny has no herdr isn't listed.
            guard let m = peerAgents[p.id], m.available != false else { continue }
            members.append(.init(id: p.id, title: p.title, model: m, scope: p.id))
        }
        // A filter naming a computer gone since lists them all.
        if members.isEmpty { return agentFleet(only: nil) }
        return AgentFleet(members)
    }

    /// Every computer whose agents the list can show, the one on screen
    /// first: for the list's computer filter.
    var agentComputers: [(id: String, title: String)] {
        guard let agents else { return [] }
        var out: [(id: String, title: String)] = [(pairing?.id ?? "", pairing?.title ?? agents.backend.displayName)]
        for p in peerPairings where peerAgents[p.id].map({ $0.available != false }) == true { out.append((p.id, p.title)) }
        return out
    }

    /// The other paired computers, in the order they were paired.
    var peerPairings: [Pairing] {
        #if DEBUG
        if !devPeers.isEmpty { return devPeers }
        #endif
        return pairings.filter { $0.id != pairing?.id }
    }

    private func makeBackend(_ pairing: Pairing) -> any Backend {
        let pairingId = pairing.id
        let identity = BackendIdentity(deviceId: DeviceIdentity.id(for: pairing.link), name: UIDevice.current.name) { [weak self] in
            Task { @MainActor in self?.removedByMac(pairingId) }
        }
        return pairing.link.e2e
            ? RelayBackend(origin: pairing.link.target, code: pairing.link.code, identity: identity)
            : DirectBackend(base: pairing.link.target, identity: identity)
    }

    /// One agents link per other paired computer: started for each new
    /// one, stopped for one forgotten or now on screen (it has the main
    /// link then).
    func syncPeerAgents() {
        #if DEBUG
        if !devPeers.isEmpty { return }
        #endif
        let want = Set(peerPairings.map(\.id))
        for (id, model) in peerAgents where !want.contains(id) {
            model.stop()
            peerAgents[id] = nil
            peerAPIs[id] = nil
            let b = peerBackends.removeValue(forKey: id)
            Task { await b?.shutdown() }
        }
        for p in peerPairings where peerAgents[p.id] == nil {
            let b = makeBackend(p)
            let model = AgentsModel(backend: b, cache: AgentCache(pairing: p.id))
            peerBackends[p.id] = b
            peerAgents[p.id] = model
            if let relay = b as? RelayBackend {
                // Back, or moved between the relay and the LAN: dial now.
                let onRoute: @Sendable (TunnelRoute?, DirectRoad?) -> Void = { [weak model] r, _ in
                    guard r != nil else { return }
                    Task { @MainActor in model?.redialNow() }
                }
                Task { _ = await relay.tunnel.observeRoute(onRoute) }
            }
            model.start()
            if let token = pushToken {
                let body = Self.pushDeviceBody(token: token, link: p.link, notify: notifyBody)
                Task { _ = try? await b.post("/api/mobile/push-devices", json: body) }
            }
        }
    }

    /// The pairing a push came from when it isn't the computer on screen.
    func peerPairing(pushKey mac: String?) -> Pairing? {
        guard let mac, pairing?.pushKey != mac else { return nil }
        return pairings.first { $0.pushKey == mac }
    }

    /// Foreground: each other computer's link is proved, or redialled.
    private func resumePeers() {
        for (id, model) in peerAgents {
            if let relay = peerBackends[id] as? RelayBackend {
                model.recheckIfUnavailable()
                Task { await relay.tunnel.checkAlive() }
            } else {
                model.kick()
            }
        }
    }

    func disconnect() {
        eventTask?.cancel()
        eventTask = nil
        questionTask?.cancel()
        questionTask = nil
        approvalTask?.cancel()
        approvalTask = nil
        let s = socket
        let q = questionSocket
        let ap = approvalSocket
        let b = backend
        Task {
            await s?.stop()
            await q?.stop()
            await ap?.stop()
            await b?.shutdown()
        }
        agents?.stop()
        agents = nil
        peerAPIs = [:]
        bootstrapRetry?.cancel()
        bootstrapRetry = nil
        bootstrapRetryDelay = 2
        linkDownAt = nil
        socket = nil
        questionSocket = nil
        pendingQuestions = []
        approvalSocket = nil
        pendingApprovals = []
        backend = nil
        route = nil
        road = nil
        api = nil
        threadModels = [:]
        bots.clear()
    }

    /// Foreground / network change: the tunnel is usually dead by now.
    func resume() {
        guard pairing != nil else { return }
        AppPresence.becameActive()
        foregroundTick &+= 1
        resumeGeneration &+= 1
        Log.app.info("resume (backend \(self.backend == nil ? "absent" : "present"))")
        if backend == nil { connect(); return }
        resumedAt = .now
        resumePeers()
        if backend is RelayBackend {
            // `checkAlive` below proves the tunnel or tears it down, and a
            // teardown ends the agents' socket so it redials on its own.
            agents?.recheckIfUnavailable()
            agents?.redialNow()
        } else {
            agents?.kick()
        }
        Task { [weak self, backend, socket, questionSocket, approvalSocket] in
            if let relay = backend as? RelayBackend {
                // A dead tunnel is torn down here, which finishes its sockets
                // so they redial; a live one carries its sockets unharmed.
                await relay.tunnel.checkAlive()
                await socket?.redialNow()
                await questionSocket?.redialNow()
                await approvalSocket?.redialNow()
                if let self, self.backend === backend, let socket, await socket.isConnected, self.status != .online,
                   !(await relay.tunnel.pairingReplaced) {
                    self.status = .online
                }
            } else {
                await socket?.kick()
                await questionSocket?.kick()
                await approvalSocket?.kick()
            }
            guard let self, self.backend === backend else { return }
            await self.bootstrap()
            // The pages on the stack were built on the old link: any that
            // never loaded, or whose fetch failed, is loaded again now; so is
            // one still showing a turn, which may have ended while the app
            // was away (a tunnel that survived the resume redials nothing,
            // so no sync_connected would resync it).
            for m in self.openThreadModels() where m.needsLoad || m.isGenerating { m.load() }
            self.refreshContextUsage()
        }
    }

    /// The composer's ring asks again for every chat that shows one: its
    /// window may have been changed on the computer while the phone was away
    /// (Settings → Providers → a model's context window), and a chat left
    /// open has nothing else that refetches it (Discord: Blues).
    private func refreshContextUsage() {
        for m in openThreadModels() where m.contextUsage != nil && !m.isGenerating {
            guard let model = m.thread?.model ?? selectedModel, !model.isEmpty else { continue }
            Task { await m.fetchContextUsage(model: model) }
        }
    }

    /// Explicit tap on the reconnecting banner: cancels any stalled dial,
    /// clears temporary LAN failure bans, and wakes every socket loop now.
    func retryConnection() {
        guard pairing != nil else { return }
        AppPresence.becameActive()
        resumeGeneration &+= 1
        if backend == nil { connect(); return }
        resumedAt = .now
        resumePeers()
        if backend is RelayBackend {
            agents?.recheckIfUnavailable()
            agents?.redialNow()
        } else {
            agents?.kick()
        }
        Task { [weak self, backend, socket, questionSocket, approvalSocket] in
            if let relay = backend as? RelayBackend {
                await relay.tunnel.retryNow()
                await socket?.redialNow()
                await questionSocket?.redialNow()
                await approvalSocket?.redialNow()
                if let self, self.backend === backend, let socket, await socket.isConnected, self.status != .online,
                   !(await relay.tunnel.pairingReplaced) {
                    self.status = .online
                }
            } else {
                await socket?.kick()
                await questionSocket?.kick()
                await approvalSocket?.kick()
            }
            guard let self, self.backend === backend else { return }
            await self.bootstrap()
            for m in self.openThreadModels() where m.needsLoad || m.isGenerating { m.load() }
        }
    }

    /// Every distinct open model (a draft keeps two slots for one model).
    private func openThreadModels() -> [ThreadModel] {
        var seen = Set<ObjectIdentifier>()
        return threadModels.values.filter { seen.insert(ObjectIdentifier($0)).inserted }
    }

    /// Replaced with each connection, so a fetch stuck on the old link is
    /// never waited on.
    @ObservationIgnored private var listFetches = ListFetches<ListFetch>()

    private func bootstrap() async {
        await listFetches.run(.bootstrap) { [weak self] k in await self?.fetchList(k) }
        Task { await refreshActiveLeads() }
    }

    private func fetchList(_ kind: ListFetch) async {
        switch kind {
        case .bootstrap: await bootstrapNow()
        case .refresh: await refreshThreadsNow()
        }
    }

    private func bootstrapNow() async {
        guard let api else { return }
        do {
            async let s = api.settings()
            async let m = api.models()
            async let t = api.threads()
            async let w = api.workspaces()
            async let l = api.threadLabels()
            let (settings, models, threads) = try await (s, m, t)
            guard self.api === api else { return }
            adoptSettings(settings)
            loadPhoneProjectOrder()
            TerminalScheme.noteMacThemes(dark: settings.darkTheme, light: settings.lightTheme)
            self.models = models
            self.threads = Self.listed(threads)
            // Projects are decoration on the list; the list must not wait on them.
            self.workspaces = (try? await w) ?? self.workspaces
            self.threadLabels = (try? await l) ?? self.threadLabels
            threadsLoaded = true
            loadUnseenReplies()
            takeDeliveredReplies()
            if let sent = api.listing { threadCache?.save(listing: sent, workspaces: self.workspaces) }
            if selectedModel == nil || !models.contains(where: { $0.id == selectedModel }) {
                selectedModel = settings.defaultModel ?? models.first?.id
            }
            status = .online
            bootstrapRetryDelay = 2
            learnMacName(api)
            bots.scheduleRefresh(api)
            Task { await self.refreshDesktopUpdate() }
            // This Mac is reachable: tell it where to push, and ask the
            // reader once, now that there is something worth hearing about.
            await refreshNotificationStatus()
            registerPushDevice()
            askForNotificationsOnce()
        } catch {
            guard self.api === api else { return }
            Log.app.error("bootstrap failed: \(error.localizedDescription)")
            if case RelayError.pairingReplaced = error {
                status = .offline(error.localizedDescription)
                return
            }
            takeDeliveredReplies()
            let genBefore = syncConnectedGen
            let socketUp: Bool
            if let socket { socketUp = await socket.isConnected } else { socketUp = false }
            guard self.api === api else { return }
            if socketUp || syncConnectedGen != genBefore {
                // The live socket says the Mac is there (or just reconnected
                // while we hopped to the actor): one request failing is not a
                // lost link. Reconcile `.online` and retry the load instead.
                if status != .online { status = .online }
                scheduleBootstrapRetry()
            } else if status == .online {
                // `holdBanner` already owns promoting an expected drop from
                // `.online` to `.offline` if the socket stays down past grace.
                holdBanner("bootstrap failed", for: Self.expectedDropHold)
            } else {
                status = .offline(error.localizedDescription)
            }
        }
    }

    // MARK: The computer's Biny update

    /// Asks the computer what its updater has (on every connect, reconnect
    /// and resume).
    func refreshDesktopUpdate() async {
        guard let api, let u = try? await api.desktopUpdate(), self.api === api else { return }
        applyDesktopUpdate(u)
    }

    /// Every answer of the computer's updater lands here, so none can leave
    /// a finished restart on screen beside the version it brought.
    private func applyDesktopUpdate(_ u: DesktopUpdate) {
        desktopUpdate = u
        if let r = desktopRestarting, r.isOver(u) { desktopRestarting = nil }
        if u.downloading || u.checking { followDesktopDownload() }
    }

    /// Has the computer look for an update now. A download it starts is
    /// followed like one asked for; the message to show when the check
    /// failed, nil otherwise.
    func checkDesktopUpdate() async -> String? {
        guard let api, var u = desktopUpdate, u.canCheck, !u.checking else { return nil }
        u.status = "checking"
        desktopUpdate = u
        let failed: String?
        do {
            let r = try await api.checkDesktopUpdate()
            failed = r.status == "error" ? (r.message ?? String(localized: "Couldn't check for updates.")) : nil
        } catch {
            failed = error.localizedDescription
        }
        guard self.api === api else { return nil }
        await refreshDesktopUpdate()
        return failed
    }

    /// Starts the computer's download and follows it to the end.
    func downloadDesktopUpdate() {
        guard let api, var u = desktopUpdate, !u.downloading else { return }
        u.status = "downloading"
        u.percent = 0
        desktopUpdate = u
        Task {
            try? await api.downloadDesktopUpdate()
            await self.refreshDesktopUpdate()
        }
        followDesktopDownload()
    }

    private func followDesktopDownload() {
        guard desktopUpdatePoll == nil else { return }
        desktopUpdatePoll = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                guard let self, !Task.isCancelled, let api = self.api else { return }
                if let u = try? await api.desktopUpdate(), self.api === api, !Task.isCancelled { self.applyDesktopUpdate(u) }
                if self.desktopUpdate?.downloading != true, self.desktopUpdate?.checking != true { break }
            }
            self?.desktopUpdatePoll = nil
        }
    }

    enum DesktopInstall: Equatable {
        /// The computer is restarting into the update.
        case restarting
        /// Its Biny asked at the computer instead (an older Biny).
        case askedOnComputer
        case failed(String)
    }

    /// Restarts the computer's Biny into the downloaded update.
    func installDesktopUpdate() async -> DesktopInstall {
        guard let api, let u = desktopUpdate, u.ready else { return .failed(String(localized: "No update is ready on the computer.")) }
        do {
            switch try await api.installDesktopUpdate() {
            case "installing":
                let restart = DesktopRestart(from: u.current, at: .now)
                desktopRestarting = restart
                followDesktopRestart(restart)
                return .restarting
            case "not-ready":
                await refreshDesktopUpdate()
                return .failed(String(localized: "The update isn't downloaded on the computer yet."))
            default:
                return .askedOnComputer
            }
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    // MARK: Updating every paired computer

    /// What Update All came to on one computer.
    enum DeviceUpdateOutcome: Equatable, Sendable {
        case restarting, upToDate, askedOnComputer, unsupported, unreachable, failed
    }

    struct UpdateAllProgress: Equatable {
        var done: Int
        var total: Int
    }

    /// Update All under way: how many computers are through of how many.
    private(set) var updatingAll: UpdateAllProgress?

    /// Brings every paired computer to its newest Biny at once, instead of
    /// one at a time from each one's own Settings (Discord: Been): each
    /// looks for its update, downloads it and restarts into it, side by
    /// side. The computer on screen is then followed through its restart as
    /// from its own row.
    func updateAllDevices() async -> [DeviceUpdateOutcome] {
        guard updatingAll == nil else { return [] }
        var targets: [(id: String, api: BinyAPI)] = []
        var outcomes: [DeviceUpdateOutcome] = []
        for p in pairings {
            if p.id == pairing?.id, let api {
                targets.append((p.id, api))
            } else if let b = peerBackends[p.id] {
                targets.append((p.id, BinyAPI(backend: b, scope: p.id)))
            } else {
                outcomes.append(.unreachable)
            }
        }
        updatingAll = UpdateAllProgress(done: outcomes.count, total: outcomes.count + targets.count)
        // Side by side: every computer starts at once, then each is waited for.
        var running: [(id: String, task: Task<(DeviceUpdateOutcome, String?), Never>)] = []
        for target in targets {
            let api = target.api
            running.append((target.id, Task { await Self.updateComputer(api) }))
        }
        for item in running {
            let (o, from) = await item.task.value
            outcomes.append(o)
            updatingAll?.done += 1
            if o == .restarting, item.id == pairing?.id {
                let restart = DesktopRestart(from: from, at: .now)
                desktopRestarting = restart
                followDesktopRestart(restart)
            }
        }
        updatingAll = nil
        if desktopRestarting == nil { await refreshDesktopUpdate() }
        return outcomes
    }

    /// One computer through Update All, and the version it ran.
    private static func updateComputer(_ api: BinyAPI) async -> (DeviceUpdateOutcome, String?) {
        guard var u = try? await api.desktopUpdate() else { return (.unreachable, nil) }
        let from = u.current
        guard u.supported else { return (.unsupported, from) }
        if !u.ready, !u.available, !u.downloading {
            guard let r = try? await api.checkDesktopUpdate() else { return (.unreachable, from) }
            if r.status == "error" { return (.failed, from) }
            guard let v = try? await api.desktopUpdate() else { return (.unreachable, from) }
            u = v
        }
        // A check may start the download on its own; one it doesn't is
        // fired here (its answer comes only when it is done) and followed.
        let deadline = ContinuousClock.now + .seconds(20 * 60)
        var fetching = false
        while !u.ready {
            if u.status == "error" { return (.failed, from) }
            if u.available, !fetching {
                fetching = true
                Task { try? await api.downloadDesktopUpdate() }
            } else if !u.available, !u.downloading, !u.checking {
                return (.upToDate, from)
            }
            if ContinuousClock.now > deadline { return (.failed, from) }
            try? await Task.sleep(for: .seconds(2))
            if let v = try? await api.desktopUpdate() { u = v }
        }
        guard let s = try? await api.installDesktopUpdate() else { return (.unreachable, from) }
        switch s {
        case "installing": return (.restarting, from)
        case "not-ready", "error": return (.failed, from)
        default: return (.askedOnComputer, from)
        }
    }

    /// Asks the computer every two seconds until it is back from the
    /// restart: nothing else would. Through the relay the phone's own link
    /// may outlive the computer's restart, so no connect or resume comes to
    /// ask again, and Settings said "Restarting to Update…" beside the old
    /// version long after the computer was back on the new one.
    private func followDesktopRestart(_ restart: DesktopRestart) {
        desktopRestartPoll?.cancel()
        desktopRestartPoll = Task { [weak self] in
            let deadline = ContinuousClock.now + .seconds(180)
            while !Task.isCancelled, ContinuousClock.now < deadline {
                try? await Task.sleep(for: .seconds(2))
                guard let self, !Task.isCancelled, self.desktopRestarting == restart else { return }
                // Down mid-restart: the request fails, and the next one asks.
                if let api = self.api, let u = try? await api.desktopUpdate(), self.api === api, !Task.isCancelled {
                    self.applyDesktopUpdate(u)
                }
                if self.desktopRestarting != restart { return }
            }
            // Never stuck on "Restarting": a computer that doesn't come back
            // is the plain connection note's to report.
            guard let self, !Task.isCancelled, self.desktopRestarting == restart else { return }
            self.desktopRestarting = nil
            await self.refreshDesktopUpdate()
        }
    }

    private func scheduleBootstrapRetry() {
        guard bootstrapRetry == nil else { return }
        let b = backend
        let delay = bootstrapRetryDelay
        bootstrapRetryDelay = min(delay * 2, 30)
        Log.app.info("bootstrap retry in \(delay)s (threads socket still connected)")
        bootstrapRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !Task.isCancelled else { return }
            self.bootstrapRetry = nil
            guard let b, self.backend === b else { return }
            await self.bootstrap()
        }
    }

    /// Label the pairing with the Mac's own name; every relay pairing
    /// shares the relay's host, so the host alone cannot tell two apart.
    ///
    /// The name goes on the pairing this connection was made for, and only
    /// while it is still the one in use: read from `pairing` after a
    /// bootstrap that outlived a switch, it named the newly chosen computer
    /// after the one left (Discord: Been: two computers both "公司电脑").
    private func learnMacName(_ api: BinyAPI) {
        guard let id = api.scope ?? pairing?.id, self.api === api else { return }
        Task { [weak self] in
            guard let identity = try? await api.macIdentity(), let self, self.api === api else { return }
            self.learnIdentity(identity, for: id)
        }
    }

    /// Keep what /api/health said about a pairing's computer, then fold the
    /// pairings that reach the same computer into one row (Discord: Been).
    func learnIdentity(_ identity: MacIdentity, for id: String) {
        guard let i = pairings.firstIndex(where: { $0.id == id }) else { return }
        let name = identity.name ?? pairings[i].name
        let deviceId = identity.deviceId ?? pairings[i].deviceId
        let noDisplay = identity.noDisplay
        if pairings[i].name != name || pairings[i].deviceId != deviceId || pairings[i].noDisplay != noDisplay {
            PairingStore.setIdentity(name: name, deviceId: deviceId, noDisplay: noDisplay, for: id)
            pairings[i].name = name
            pairings[i].deviceId = deviceId
            pairings[i].noDisplay = noDisplay
            if pairing?.id == id {
                pairing?.name = name
                pairing?.deviceId = deviceId
                pairing?.noDisplay = noDisplay
            }
        }
        foldSameComputers()
    }

    /// One row per computer: drop the other pairings of the computer on
    /// screen (or of one not on screen, all but the newest).
    private func foldSameComputers() {
        let drop = PairingStore.duplicates(in: pairings, active: pairing?.id)
        guard !drop.isEmpty else { return }
        for id in drop {
            Log.app.info("pairing \(id) reaches a computer already paired; folded")
            PairingStore.remove(id)
        }
        pairings = PairingStore.loadAll()
        syncPeerAgents()
    }

    func refreshThreads() async {
        await listFetches.run(.refresh) { [weak self] k in await self?.fetchList(k) }
        Task { await refreshActiveLeads() }
    }

    func isThreadWorking(_ thread: ChatThread) -> Bool {
        thread.isGenerating || generatingIds.contains(thread.id) || subagentWorkingIds.contains(thread.id) || workingLeadIds.contains(thread.id)
    }

    func hasActiveSubagent(_ id: String) -> Bool {
        subagentWorkingIds.contains(id)
    }

    private func syncSubagentWorkingIds() {
        var next = subagentSnapshotIds
        for (tid, runs) in liveSubagentRuns where !runs.isEmpty {
            next.insert(tid)
        }
        if subagentWorkingIds != next { subagentWorkingIds = next }
    }

    private func settleLiveSubagents(threadId: String) async {
        guard let api else { return }
        guard let live = try? await api.liveSubagents(threadId: threadId) else { return }
        guard self.api === api else { return }
        subagentSnapshotIds.remove(threadId)
        let ids = Set(live.map(\.message.id))
        if ids.isEmpty {
            liveSubagentRuns.removeValue(forKey: threadId)
        } else {
            liveSubagentRuns[threadId] = ids
        }
        syncSubagentWorkingIds()
    }

    func refreshActiveLeads() async {
        guard let api else { return }
        guard let summaries = try? await LeadAPI(backend: api.backend).all() else { return }
        guard self.api === api else { return }
        var ids: Set<String> = []
        var workingBiny: Set<String> = []
        var workingHerdr: Set<String> = []
        var kids: Set<String> = []
        for l in summaries {
            for cid in l.childThreadIds { kids.insert(cid) }
            let active = l.active || l.working > 0 || l.needsYou > 0
            if l.ref.hasPrefix("biny:") {
                let tid = String(l.ref.dropFirst(5))
                if !tid.isEmpty {
                    if active { ids.insert(tid) }
                    if l.working > 0 { workingBiny.insert(tid) }
                }
            } else if l.working > 0, case let .herdr(pane, computer)? = LeadRef(l.ref), computer == nil, !pane.isEmpty {
                workingHerdr.insert(pane)
            }
        }
        if activeLeadIds != ids { activeLeadIds = ids }
        if workingLeadIds != workingBiny { workingLeadIds = workingBiny }
        if workingHerdrLeadPaneIds != workingHerdr { workingHerdrLeadPaneIds = workingHerdr }
        if leadChildIds != kids {
            leadChildIds = kids
            pruneSuppressedLeadChildUnseen()
        }
    }

    // Linearizability: monotonic sequences + API-instance identity fences so
    // an older/slower fetch (or one from a previous paired computer) can never
    // clobber newer settings, models, workspaces, or thread lists.
    private var settingsFetchSeq: UInt64 = 0
    private var modelsFetchSeq: UInt64 = 0
    private var workspacesFetchSeq: UInt64 = 0
    private var threadsFetchSeq: UInt64 = 0

    private func refreshThreadsNow() async {
        guard let api else { return }
        threadsFetchSeq &+= 1
        let tSeq = threadsFetchSeq
        settingsFetchSeq &+= 1
        let sSeq = settingsFetchSeq
        workspacesFetchSeq &+= 1
        let wSeq = workspacesFetchSeq
        async let w = api.workspaces()
        async let s = api.settings()
        async let l = api.threadLabels()
        let t = try? await api.threads()
        guard self.api === api else { return }
        if let t, threadsFetchSeq == tSeq { threads = Self.listed(t) }
        if let w = try? await w, self.api === api, workspacesFetchSeq == wSeq { workspaces = w }
        if let l = try? await l, self.api === api, threadsFetchSeq == tSeq { threadLabels = l }
        if t != nil, self.api === api, threadsFetchSeq == tSeq {
            if let sent = api.listing { threadCache?.save(listing: sent, workspaces: workspaces) }
            loadUnseenReplies()
        }
        if let s = try? await s, self.api === api, settingsFetchSeq == sSeq { adoptSettings(s) }
        bots.scheduleRefresh(api)
    }

    /// Re-read settings alone (e.g. a star added on the Mac since launch).
    func refreshSettings() async {
        guard let api else { return }
        settingsFetchSeq &+= 1
        let seq = settingsFetchSeq
        guard let s = try? await api.settings(), self.api === api, settingsFetchSeq == seq else { return }
        adoptSettings(s)
    }

    /// The model list, again: it was only read when the Mac connected, so a
    /// provider added or enabled there since (or a list that came back
    /// empty while the Mac was still starting) left nothing to pick.
    func refreshModels() async {
        guard let api else { return }
        modelsFetchSeq &+= 1
        let seq = modelsFetchSeq
        guard let m = try? await api.models(), !m.isEmpty, self.api === api, modelsFetchSeq == seq else { return }
        models = m
        if selectedModel == nil || !m.contains(where: { $0.id == selectedModel }) {
            selectedModel = settings.defaultModel ?? m.first?.id
        }
    }

    func refreshWorkspaces() async {
        guard let api else { return }
        workspacesFetchSeq &+= 1
        let seq = workspacesFetchSeq
        guard let w = try? await api.workspaces(), self.api === api, workspacesFetchSeq == seq else { return }
        workspaces = w
    }

    // MARK: Project order

    /// This phone's own project order for the Mac on screen, or nil to
    /// follow the Mac's sidebar. Kept per Mac: workspace ids are per Mac,
    /// and so is the reader's sense of which projects matter there.
    private(set) var phoneProjectOrder: [String]?

    private var projectOrderKey: String? { pairing.map { "threads.projectOrder.\($0.id)" } }

    private func loadPhoneProjectOrder() {
        phoneProjectOrder = projectOrderKey.flatMap { UserDefaults.standard.stringArray(forKey: $0) }
    }

    /// The Mac's sidebar order as last read, kept per Mac: until this
    /// launch's settings arrive the list keeps the order it had, rather
    /// than sorting by name and then jumping (Discord: Been).
    private var macProjectOrderKey: String? { pairing.map { "threads.macProjectOrder.\($0.id)" } }
    private var macProjectThreadSortKey: String? { pairing.map { "threads.macProjectThreadSort.\($0.id)" } }
    private var macShowLeadChildrenInUnreadKey: String? { pairing.map { "threads.macShowLeadChildrenInUnread.\($0.id)" } }

    private func adoptSettings(_ s: AppSettings) {
        settings = s
        settingsFresh = true
        if let key = macProjectOrderKey { UserDefaults.standard.set(s.projectOrder, forKey: key) }
        if let key = macProjectThreadSortKey { UserDefaults.standard.set(s.projectThreadSort.rawValue, forKey: key) }
        if let key = macShowLeadChildrenInUnreadKey { UserDefaults.standard.set(s.showLeadChildrenInUnread, forKey: key) }
        if !s.showLeadChildrenInUnread { pruneSuppressedLeadChildUnseen() }
    }
    /// Settings were read from the Mac on screen (not left from another).
    private var settingsFresh = false
    /// This launch has read the computer's settings.
    var settingsKnown: Bool { settingsFresh }

    /// The order the list shows projects in: the phone's own once the
    /// reader has arranged them, the Mac's otherwise.
    /// Root, durable workspaces: the projects a chat can be started in.
    var projectWorkspaces: [Workspace] {
        workspaces.filter { !$0.isSession && !$0.isTemporary && !$0.isWorktree && $0.parentWorkspaceId == nil }
    }
    var projectOrder: [String] {
        if let phoneProjectOrder { return phoneProjectOrder }
        if !settingsFresh, let key = macProjectOrderKey, let kept = UserDefaults.standard.stringArray(forKey: key) { return kept }
        return settings.projectOrder
    }

    /// How chats inside each project sort: recent activity (default) or manual order.
    /// Kept cached per paired computer so restarts stay consistent before settings arrive.
    var projectThreadSort: ProjectThreadSort {
        if !settingsFresh, let key = macProjectThreadSortKey, let raw = UserDefaults.standard.string(forKey: key) {
            return ProjectThreadSort(raw: raw)
        }
        return settings.projectThreadSort
    }

    func setProjectThreadSort(_ mode: ProjectThreadSort) {
        settings.projectThreadSort = mode
        settingsFresh = true
        if let key = macProjectThreadSortKey { UserDefaults.standard.set(mode.rawValue, forKey: key) }
        guard let api else { return }
        Task {
            if let updated = try? await api.setProjectThreadSort(mode), self.api === api {
                adoptSettings(updated)
            } else {
                await refreshSettings()
            }
        }
    }

    /// Whether completed Lead child sessions appear in Unread lists and badges (default false).
    /// Kept cached per paired computer so restarts stay consistent before settings arrive.
    var showLeadChildrenInUnread: Bool {
        if !settingsFresh, let key = macShowLeadChildrenInUnreadKey, UserDefaults.standard.object(forKey: key) != nil {
            return UserDefaults.standard.bool(forKey: key)
        }
        return settings.showLeadChildrenInUnread
    }

    func setShowLeadChildrenInUnread(_ on: Bool) {
        settings.showLeadChildrenInUnread = on
        settingsFresh = true
        if let key = macShowLeadChildrenInUnreadKey { UserDefaults.standard.set(on, forKey: key) }
        if !on { pruneSuppressedLeadChildUnseen() }
        guard let api else { return }
        Task {
            if let updated = try? await api.setShowLeadChildrenInUnread(on), self.api === api {
                adoptSettings(updated)
            } else {
                await refreshSettings()
            }
        }
    }

    /// Settings → Notifications: a Lead child's notifications, decided by the computer
    /// for its pushes and its own toasts alike (server lead_mute.go).
    var muteLeadChildNotifications: Bool { settings.muteLeadChildNotifications }
    var notifyLeadChildNeedsYou: Bool { settings.notifyLeadChildNeedsYou }

    func setMuteLeadChildNotifications(_ on: Bool) {
        settings.muteLeadChildNotifications = on
        saveUISwitch("muteLeadChildNotifications", on)
    }

    /// Whether a Lead's chats start folded under it in the chat list, the
    /// desktop sidebar's switch (settings.ui.foldLeadThreads).
    var foldLeadThreads: Bool { settings.foldLeadThreads }

    func setFoldLeadThreads(_ on: Bool) {
        settings.foldLeadThreads = on
        saveUISwitch("foldLeadThreads", on)
    }

    func setNotifyLeadChildNeedsYou(_ on: Bool) {
        settings.notifyLeadChildNeedsYou = on
        saveUISwitch("notifyLeadChildNeedsYou", on)
    }

    /// One feature on or off (Settings/Features.swift). Two switched in a
    /// row are two whole lists: an older one's answer is dropped, or it
    /// would switch the second back.
    func setFeature(_ f: Feature, shown: Bool) {
        settings.hiddenFeatures = Feature.setting(f, shown: shown, in: settings.hiddenFeatures)
        settingsFresh = true
        featureEdits += 1
        guard let api else { return }
        let edit = featureEdits, ids = settings.hiddenFeatures, before = featureSave
        featureSave = Task {
            await before?.value
            guard edit == featureEdits, self.api === api else { return }
            let updated = try? await api.setHiddenFeatures(ids)
            guard edit == featureEdits, self.api === api else { return }
            if let updated { adoptSettings(updated) } else { await refreshSettings() }
        }
    }
    @ObservationIgnored private var featureEdits = 0
    @ObservationIgnored private var featureSave: Task<Void, Never>?

    private func saveUISwitch(_ key: String, _ on: Bool) {
        settingsFresh = true
        guard let api else { return }
        Task {
            if let updated = try? await api.setUISwitch(key, on), self.api === api {
                adoptSettings(updated)
            } else {
                await refreshSettings()
            }
        }
    }

    func isLeadChildThread(_ id: String) -> Bool {
        if leadChildIds.contains(id) { return true }
        return threads.first(where: { $0.id == id })?.leadParentId != nil
    }

    func shouldSuppressLeadChildUnread(_ id: String) -> Bool {
        !showLeadChildrenInUnread && isLeadChildThread(id)
    }

    /// As above for a chat in hand: no search of `threads`, so a pass over
    /// every chat stays linear (postmortem/379).
    func shouldSuppressLeadChildUnread(_ t: ChatThread) -> Bool {
        !showLeadChildrenInUnread && (leadChildIds.contains(t.id) || t.leadParentId != nil)
    }

    func waitingKind(for threadId: String) -> ThreadWaitingKind? {
        if pendingApprovals.contains(where: { $0.threadId == threadId }) { return .approval }
        if pendingQuestions.contains(where: { $0.threadId == threadId }) { return .question }
        return nil
    }

    /// Threads currently waiting on tool approval or a user question.
    /// Always includes Lead child sessions even when completed Lead children
    /// are hidden from Unread.
    var needsYouThreads: [ChatThread] {
        guard !pendingApprovals.isEmpty || !pendingQuestions.isEmpty else { return [] }
        let ids = Set(pendingApprovals.compactMap(\.threadId) + pendingQuestions.compactMap(\.threadId))
        guard !ids.isEmpty else { return [] }
        return threads.filter { ids.contains($0.id) }
    }

    func setPhoneProjectOrder(_ ids: [String]?) {
        phoneProjectOrder = ids
        guard let key = projectOrderKey else { return }
        if let ids { UserDefaults.standard.set(ids, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
    }

    func workspace(for thread: ChatThread) -> Workspace? {
        ThreadGrouping.project(for: thread, in: workspaces)
    }

    // MARK: Threads

    func threadModel(for id: String) -> ThreadModel {
        if let m = threadModels[id] { return m }
        let m = ThreadModel(threadId: id, app: self)
        threadModels[id] = m
        if compactingIds.contains(id) { m.joinCompaction() }
        return m
    }


    /// Opens a new chat before the server row exists; the id returned is
    /// what the navigation path carries.
    /// `noProject`: a chat in the "No project" group, which the Mac's
    /// default project must not claim.
    func newDraftThread(workspaceId: String? = nil, noProject: Bool = false) -> String {
        let id = "draft-\(UUID().uuidString)"
        threadModels[id] = ThreadModel(draft: id, workspaceId: workspaceId, noProject: noProject, app: self)
        return id
    }

    /// The model open for `id`, if one is.
    func openThreadModel(_ id: String) -> ThreadModel? { threadModels[id] }

    /// The draft `id`'s model, made (a draft whose row waits for its first
    /// send) when there is none: a page that keeps a draft's id across its
    /// model being let go gets the draft back, not a model loading a
    /// thread the Mac never had.
    func lazyDraftModel(_ id: String, title: String, setUp: (ThreadModel) -> Void) -> ThreadModel {
        if let m = threadModels[id] { return m }
        let m = ThreadModel(draft: id, workspaceId: nil, title: title, lazy: true, app: self)
        setUp(m)
        threadModels[id] = m
        return m
    }

    /// The draft's server row landed: route its events under the real id.
    func adoptDraft(_ m: ThreadModel, as id: String) {
        threadModels[id] = m
    }

    /// A chat view on screen must own its registry slot: a release fired
    /// by a presentation change (or a sibling view's teardown) would
    /// otherwise leave a live page whose events route nowhere.
    func attach(_ m: ThreadModel) {
        threadModels[m.threadId] = m
        if let draft = m.draftId { threadModels[draft] = m }
    }

    /// How many chat pages hold each model (see `ThreadModelLease`).
    @ObservationIgnored private var modelHolds: [ObjectIdentifier: Int] = [:]

    /// A chat page took its model for as long as the page exists. Not for
    /// as long as it is visible: a page pushed over it (a session chip, a
    /// thread link) hides it without ending it, and releasing then made
    /// the parent build a fresh, empty model for the same thread; the
    /// page refilled from the Mac and landed at the end instead of where
    /// the reader left it.
    func holdThreadModel(_ m: ThreadModel) {
        modelHolds[ObjectIdentifier(m), default: 0] += 1
        attach(m)
    }

    /// The page holding `m` is gone. The last one out releases it.
    func dropThreadModel(_ m: ThreadModel) {
        let key = ObjectIdentifier(m)
        let left = (modelHolds[key] ?? 0) - 1
        if left > 0 { modelHolds[key] = left; return }
        modelHolds[key] = nil
        releaseThreadModel(m)
    }

    func isHolding(_ m: ThreadModel) -> Bool { (modelHolds[ObjectIdentifier(m)] ?? 0) > 0 }

    /// Only the instance that owns the slot may vacate it: a page that was
    /// replaced by a fresh model for the same thread must not evict it.
    func releaseThreadModel(_ m: ThreadModel) {
        guard threadModels[m.threadId] === m else { return }
        // Still replying or sending: it goes once that is over (`releaseSettled`).
        if m.hasPendingWork { settling.insert(ObjectIdentifier(m)); return }
        settling.remove(ObjectIdentifier(m))
        threadModels[m.threadId] = nil
        if let draft = m.draftId, threadModels[draft] === m { threadModels[draft] = nil }
    }

    /// Models whose pages closed while they were still at work. Each used
    /// to stay for good, its whole conversation with it: a few sessions
    /// left generating took a 3 GB iPhone past its memory limit.
    @ObservationIgnored private var settling: Set<ObjectIdentifier> = []

    /// Let go of the closed pages' models that have finished their work.
    private func releaseSettled() {
        guard !settling.isEmpty else { return }
        for m in openThreadModels() where settling.contains(ObjectIdentifier(m)) {
            if isHolding(m) { settling.remove(ObjectIdentifier(m)); continue }
            if !m.hasPendingWork { releaseThreadModel(m) }
        }
        // Gone some other way (deleted, unpaired): nothing left to release.
        let open = Set(openThreadModels().map(ObjectIdentifier.init))
        settling.formIntersection(open)
    }

    func createThread(title: String, workspaceId: String? = nil, noProject: Bool = false) async throws -> ChatThread {
        guard let api else { throw RelayError.notConnected }
        var t = try await api.createThread(title: title, model: selectedModel, reasoningEffort: reasoningEffort,
                                           workspaceId: workspaceId, noProject: noProject)
        // A Mac from before `noProject` still files the chat under its
        // default project: take it back out.
        // Not fatal: the row exists, and a retry would make a second one.
        if noProject, workspaceId == nil, t.workspaceId != nil,
           (try? await api.updateThread(t.id, fields: ["workspaceId": .null, "skipUpdatedAt": .bool(true)])) != nil {
            t.workspaceId = nil
        }
        upsert(t)
        return t
    }

    /// Make a folder on the computer a project (or find the project it
    /// already is), and have it in the list before returning.
    func createProject(path: String) async throws -> Workspace {
        guard let api else { throw RelayError.notConnected }
        let name = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
        let ws = try await api.createProject(path: path, name: name.isEmpty ? path : name)
        if let i = workspaces.firstIndex(where: { $0.id == ws.id }) { workspaces[i] = ws } else { workspaces.append(ws) }
        await refreshWorkspaces()
        return ws
    }

    /// Saves a project's more folders and keeps the list's copy in step;
    /// the folders as the computer kept them.
    @discardableResult
    func setProjectFolders(_ id: String, _ paths: [String]) async throws -> [String] {
        guard let api else { throw RelayError.notConnected }
        let ws = try await api.setProjectFolders(id, paths: paths)
        if let i = workspaces.firstIndex(where: { $0.id == id }) { workspaces[i].folders = ws.folders }
        return ws.folders
    }

    /// Bumped when a chat is deleted here or on the Mac: Recently Deleted,
    /// if open, reads its list again.
    private(set) var deletedTick = 0

    func deleteThread(_ id: String) async {
        guard let api else { return }
        let previous = threads.first { $0.id == id }
        let previousModel = threadModels[id]
        threadsFetchSeq &+= 1
        threads.removeAll { $0.id == id }
        threadModels[id] = nil
        do {
            try await api.deleteThread(id)
            deletedTick &+= 1
        } catch {
            // Optimistic rollback: if deletion didn't reach the Mac, restore
            // the row rather than pretending it's gone until next refresh.
            if self.api === api, let previous, !threads.contains(where: { $0.id == id }) {
                upsert(previous)
                if let previousModel { threadModels[id] = previousModel }
            }
            Log.app.error("deleteThread failed: \(error.localizedDescription)")
        }
    }

    /// Out of Recently Deleted and back on the list. The Mac broadcasts
    /// `thread_created` too; both land on the same row, whichever comes
    /// first, so a socket that is redialing still shows it.
    func restoreThread(_ id: String) async throws {
        guard let api else { throw APIError(status: 0, message: String(localized: "Not connected to the computer.")) }
        let t = try await api.restoreThread(id)
        upsert(t)
    }

    /// Set a chat's GTD status (`inbox`, `todo`, `in_progress`, `done`, `archived`).
    /// Optimistically cascades `done` / `archived` (and restores `leadStatusCascade`)
    /// across Lead descendants while the computer persists and broadcasts the same.
    func setThreadStatus(_ id: String, to status: String) async {
        guard let api, let i = threads.firstIndex(where: { $0.id == id }) else { return }
        let prev = threads[i].gtdStatus
        guard prev != status else { return }
        if status == "archived" && (threads[i].isGenerating || subagentWorkingIds.contains(id)) { return }
        let snapshots: [(String, JSONValue)] = [(id, threads[i].raw)] + leadDescendantIds(of: id).compactMap { cid in
            threads.first(where: { $0.id == cid }).map { (cid, $0.raw) }
        }
        var metaPatch: [String: JSONValue] = ["gtdStatus": .string(status)]
        if status == "archived" {
            metaPatch["archivedFrom"] = .string(prev)
        } else if prev == "archived" {
            metaPatch["archivedFrom"] = .null
        }
        applyLocalMetadataPatch(id: id, patch: metaPatch, clearCascade: true)
        applyLocalLeadStatusCascade(parentId: id, prevStatus: prev, newStatus: status)
        threadsFetchSeq &+= 1
        do {
            try await api.updateThread(id, fields: ["metadata": .object(metaPatch), "skipUpdatedAt": .bool(true)])
        } catch {
            if self.api === api {
                for (tid, raw) in snapshots {
                    if let j = threads.firstIndex(where: { $0.id == tid }) { threads[j].apply(raw) }
                }
            }
            Log.app.error("setThreadStatus failed: \(error.localizedDescription)")
        }
    }

    /// Archive a chat (same `gtdStatus = "archived"` + `archivedFrom` as desktop).
    func archiveThread(_ id: String) async {
        await setThreadStatus(id, to: "archived")
    }

    /// Back out of Archived, under the GTD status it had before
    /// (`metadata.archivedFrom`, Inbox when unknown), as the desktop's
    /// Unarchive does. Applied here at once; the Mac's `thread_updated`
    /// broadcast confirms it.
    func unarchiveThread(_ id: String) async {
        guard let i = threads.firstIndex(where: { $0.id == id }), threads[i].isArchived else { return }
        let from = threads[i].raw["metadata"]?["archivedFrom"]?.string ?? ""
        let to = from.isEmpty || from == "archived" ? "inbox" : from
        await setThreadStatus(id, to: to)
    }

    private func leadDescendantIds(of parentId: String) -> [String] {
        var kidsByParent: [String: [String]] = [:]
        for t in threads {
            if let pid = t.leadParentId, !pid.isEmpty, pid != t.id {
                kidsByParent[pid, default: []].append(t.id)
            }
        }
        var seen: Set<String> = [parentId]
        var out: [String] = []
        var queue: [(String, Int)] = [(parentId, 0)]
        while !queue.isEmpty {
            let (cur, depth) = queue.removeFirst()
            if depth >= 8 { continue }
            for cid in kidsByParent[cur] ?? [] where seen.insert(cid).inserted {
                out.append(cid)
                queue.append((cid, depth + 1))
            }
        }
        return out
    }

    private func applyLocalMetadataPatch(id: String, patch: [String: JSONValue], clearCascade: Bool = false) {
        guard let i = threads.firstIndex(where: { $0.id == id }) else { return }
        var meta: [String: JSONValue] = [:]
        if case .object(let m)? = threads[i].raw["metadata"] { meta = m }
        if clearCascade && patch["leadStatusCascade"] == nil {
            meta["leadStatusCascade"] = nil
        }
        for (k, v) in patch {
            if v.isNull { meta[k] = nil } else { meta[k] = v }
        }
        var next: [String: JSONValue] = [:]
        if case .object(let o) = threads[i].raw { next = o }
        next["metadata"] = .object(meta)
        threads[i].apply(.object(next))
    }

    private func applyLocalLeadStatusCascade(parentId: String, prevStatus: String, newStatus: String) {
        let kids = leadDescendantIds(of: parentId)
        guard !kids.isEmpty else { return }
        if newStatus == "done" || newStatus == "archived" {
            for cid in kids {
                guard let idx = threads.firstIndex(where: { $0.id == cid }) else { continue }
                let child = threads[idx]
                let cs = child.gtdStatus
                if newStatus == "done" {
                    if cs == "done" || cs == "archived" { continue }
                } else {
                    if cs == "archived" || child.isGenerating || subagentWorkingIds.contains(cid) { continue }
                }
                var patch: [String: JSONValue] = [
                    "gtdStatus": .string(newStatus),
                    "leadStatusCascade": .object(["by": .string(parentId), "to": .string(newStatus), "from": .string(cs)]),
                ]
                if newStatus == "archived" { patch["archivedFrom"] = .string(cs) }
                applyLocalMetadataPatch(id: cid, patch: patch)
            }
            return
        }
        let restoringDone = prevStatus == "done" && newStatus != "done" && newStatus != "archived"
        let restoringArchived = prevStatus == "archived" && newStatus != "archived"
        guard restoringDone || restoringArchived else { return }
        for cid in kids {
            guard let idx = threads.firstIndex(where: { $0.id == cid }) else { continue }
            let child = threads[idx]
            guard child.gtdStatus == prevStatus,
                  let cas = child.raw["metadata"]?["leadStatusCascade"]?.object,
                  cas["by"]?.string == parentId,
                  cas["to"]?.string == prevStatus else { continue }
            let rawFrom = cas["from"]?.string ?? "inbox"
            let restoreTo = rawFrom.isEmpty || rawFrom == prevStatus ? "inbox" : rawFrom
            var patch: [String: JSONValue] = ["gtdStatus": .string(restoreTo), "leadStatusCascade": .null]
            if prevStatus == "archived" { patch["archivedFrom"] = .null }
            applyLocalMetadataPatch(id: cid, patch: patch)
        }
    }

    /// Name a chat. Applied here at once so the list and the open chat
    /// both show it; the Mac's `thread_updated` broadcast confirms it.
    func renameThread(_ id: String, to title: String) async {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api, !name.isEmpty else { return }
        let oldTitle = threads.first { $0.id == id }?.title
        threadsFetchSeq &+= 1
        if let i = threads.firstIndex(where: { $0.id == id }) { threads[i].title = name }
        threadModels[id]?.applyTitle(name)
        do {
            try await api.updateThread(id, fields: ["title": .string(name), "skipUpdatedAt": .bool(true)])
        } catch {
            if self.api === api, let oldTitle, let i = threads.firstIndex(where: { $0.id == id }), threads[i].title == name {
                threads[i].title = oldTitle
                threadModels[id]?.applyTitle(oldTitle)
            }
            Log.app.error("renameThread failed: \(error.localizedDescription)")
        }
    }

    /// Switch an existing chat's model. The chat's own model wins over the
    /// composer default when sending, so changing only `selectedModel` left
    /// an open chat on its old (possibly disabled) model.
    func setThreadModel(_ id: String, to model: String) async {
        guard let api else { return }
        if let i = threads.firstIndex(where: { $0.id == id }) { threads[i].model = model }
        threadModels[id]?.applyModel(model)
        do {
            try await api.updateThread(id, fields: ["model": .string(model), "skipUpdatedAt": .bool(true)])
        } catch {
            // Keep the local choice; the next send carries it explicitly too.
            Log.app.error("setThreadModel failed: \(error.localizedDescription)")
        }
    }

    /// Switch an existing chat's thinking level. Like the model, the chat
    /// keeps its own level (the Mac reads it when the chat is opened), so
    /// changing only the composer default left the two apps disagreeing.
    func setThreadEffort(_ id: String, to effort: String) async {
        guard let api else { return }
        if let i = threads.firstIndex(where: { $0.id == id }) { threads[i].reasoningEffort = effort }
        threadModels[id]?.applyEffort(effort)
        do {
            try await api.updateThread(id, fields: ["reasoningEffort": .string(effort), "skipUpdatedAt": .bool(true)])
        } catch {
            Log.app.error("setThreadEffort failed: \(error.localizedDescription)")
        }
    }

    /// Move a chat with no messages yet to another project (nil: No
    /// project), as the Mac composer's project chip does before the first
    /// message (Discord: xiaoyumuxi).
    func setThreadProject(_ id: String, to workspaceId: String?) async {
        if let i = threads.firstIndex(where: { $0.id == id }) { threads[i].workspaceId = workspaceId }
        threadModels[id]?.applyProject(workspaceId)
        guard let api, !id.hasPrefix("draft-") else { return }
        do {
            try await api.updateThread(id, fields: ["workspaceId": workspaceId.map(JSONValue.string) ?? .null, "skipUpdatedAt": .bool(true)])
        } catch {
            Log.app.error("setThreadProject failed: \(error.localizedDescription)")
        }
    }

    /// Set (or, with nil, cancel) a chat's scheduled send. False when the
    /// computer refused it, after showing why.
    @discardableResult
    func setScheduledSend(_ id: String, text: String?, at: Date = Date()) async -> Bool {
        guard let api else { return false }
        let before = threadModels[id]?.thread?.scheduledSend
        threadModels[id]?.applyScheduledSend(text.map { ScheduledSend(text: $0, at: max(at, Date())) })
        do {
            if let text { try await api.setScheduledSend(id, text: text, at: at) } else { try await api.cancelScheduledSend(id) }
            return true
        } catch {
            threadModels[id]?.applyScheduledSend(before)
            threadModels[id]?.report(error.localizedDescription)
            Log.app.error("setScheduledSend failed: \(error.localizedDescription)")
            return false
        }
    }

    /// Switch an existing chat's Fast mode, kept on the chat like its
    /// thinking level so the Mac shows the same (Discord: Blues).
    func setThreadFast(_ id: String, to on: Bool) async {
        guard let api else { return }
        if let i = threads.firstIndex(where: { $0.id == id }) { threads[i].fastMode = on }
        threadModels[id]?.applyFast(on)
        do {
            try await api.updateThread(id, fields: ["fastMode": .bool(on), "skipUpdatedAt": .bool(true)])
        } catch {
            Log.app.error("setThreadFast failed: \(error.localizedDescription)")
        }
    }

    /// Favorites the phone asked for that the Mac hasn't confirmed yet, as
    /// thread → the state asked for. The row shows an outlined star meanwhile,
    /// so a tap over a slow relay isn't left looking like nothing happened
    /// (Discord: Been).
    private(set) var pendingFavorites: [String: Bool] = [:]

    /// Whether a thread is favorited, counting a change still on its way to the Mac.
    func isFavorited(_ t: ChatThread) -> Bool {
        pendingFavorites[t.id] ?? t.isFavorited
    }

    func toggleFavorite(_ t: ChatThread) async {
        guard let api else { return }
        let target = !isFavorited(t)
        pendingFavorites[t.id] = target
        do {
            try await api.updateThread(t.id, fields: ["isFavorited": .bool(target)])
            if let i = threads.firstIndex(where: { $0.id == t.id }) { threads[i].isFavorited = target }
        } catch {
            Log.app.error("toggleFavorite failed: \(error.localizedDescription)")
        }
        // A later tap owns the pending state now.
        if pendingFavorites[t.id] == target { pendingFavorites[t.id] = nil }
    }

    #if DEBUG
    /// Tests: a loaded list without a Mac.
    func seedThreadsForTesting(_ list: [ChatThread]) {
        threads = Self.listed(list)
        threadsLoaded = true
        loadUnseenReplies()
    }

    func handleForTesting(_ e: ThreadEvent) { handle(e) }
    #endif

    private func upsert(_ t: ChatThread) {
        // A bot room member's own thread, or a team channel: never listed,
        // and one that got in goes.
        if t.isHidden {
            if threads.contains(where: { $0.id == t.id }) { threads.removeAll { $0.id == t.id } }
            return
        }
        if let i = threads.firstIndex(where: { $0.id == t.id }) { threads[i] = t } else { threads.insert(t, at: 0) }
        threads.sort { $0.updatedAt > $1.updatedAt }
        if t.leadParentId != nil { pruneSuppressedLeadChildUnseen() }
        if let at = unseenReplies[t.id], let read = t.readAt, read >= at {
            unseenReplies[t.id] = nil
            UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
            PushCenter.removeReplyNotifications(threadId: t.id)
        }
    }

    /// Activity newer than the row's `updatedAt` that was held back (see
    /// `bumpThreadActivity`'s `coalesce`).
    @ObservationIgnored private var heldActivity: [String: Date] = [:]

    /// A chat's latest activity, held-back writes included.
    func latestActivity(_ t: ChatThread) -> Date {
        max(t.updatedAt, heldActivity[t.id] ?? .distantPast)
    }

    /// Advance a thread's updatedAt monotonically on live conversation activity
    /// so recent-activity project lists move it to the top immediately (Discord: 不想睡觉).
    /// `coalesce`: a message added or updated while the chat already sits
    /// where the new time puts it is held back for up to
    /// `activityCoalesce`. Every write to `threads` re-runs every view that
    /// reads it — the whole chat list (thousands of rows on a busy Mac),
    /// even under the open chat — and an agent at work updates its
    /// messages several times a second.
    private func bumpThreadActivity(_ id: String, at given: Date, coalesce: Bool = false) {
        guard let i = threads.firstIndex(where: { $0.id == id }) else { return }
        let date = max(given, heldActivity[id] ?? .distantPast)
        guard date > threads[i].updatedAt else { return }
        // One move, not a sort of every chat: this runs on each message a
        // reply adds or updates.
        let to = threads[..<i].firstIndex(where: { $0.updatedAt < date }) ?? i
        if coalesce, to == i, date.timeIntervalSince(threads[i].updatedAt) < Self.activityCoalesce {
            heldActivity[id] = date
            return
        }
        heldActivity[id] = nil
        var t = threads[i]
        t.updatedAt = date
        if to == i {
            threads[i] = t
        } else {
            threads.remove(at: i)
            threads.insert(t, at: to)
        }
    }

    private static let activityCoalesce: TimeInterval = 20

    // MARK: Notifications

    func didReceivePushToken(_ hex: String) {
        guard pushToken != hex else { return }
        pushToken = hex
        registerPushDevice()
    }

    func refreshNotificationStatus() async {
        await PushCenter.shared.refresh()
        notificationStatus = PushCenter.shared.status
    }

    /// The system prompt, from the Settings button.
    func requestNotifications() async {
        _ = await PushCenter.shared.request()
        notificationStatus = PushCenter.shared.status
        UserDefaults.standard.set(true, forKey: "notifications.asked")
    }

    /// First successful connection on this phone: one system prompt, a
    /// beat after the list has drawn. A decline is final until the reader
    /// visits Settings; the app never nags on later launches.
    private func askForNotificationsOnce() {
        guard notificationStatus == .notDetermined, !UserDefaults.standard.bool(forKey: "notifications.asked") else { return }
        UserDefaults.standard.set(true, forKey: "notifications.asked")
        Task {
            try? await Task.sleep(for: .seconds(1.2))
            guard status.isOnline else { return }
            _ = await PushCenter.shared.request()
            notificationStatus = PushCenter.shared.status
        }
    }

    /// Hand the Mac our token. Idempotent on the Mac's side, so it runs on
    /// every connection and every token change; the answer says whether a
    /// push can travel at all (relay tunnel, not LAN).
    static func pushDeviceBody(token: String, link: PairingLink, notify: JSONValue?) -> JSONValue {
        #if DEBUG
        let environment = "development"
        #else
        let environment = "production"
        #endif
        var body: [String: JSONValue] = [
            "token": .string(token),
            "platform": .string("ios"),
            "environment": .string(environment),
            "deviceName": .string(UIDevice.current.name),
            "appVersion": .string(Bundle.main.versionString),
            "deviceId": .string(DeviceIdentity.id(for: link)),
        ]
        if let notify { body["notify"] = notify }
        return .object(body)
    }

    /// Every paired computer's Herdr Core id, from its agents list.
    var pushMirrors: [String] {
        NotifyPrefs.mirrors(([agents] + peerAgents.values.map(Optional.some)).compactMap { $0?.snapshot })
    }

    /// What the computers hear about how this phone wants notifications.
    var notifyBody: JSONValue {
        NotifyPrefs.body(NotifyPrefs.current(), mirrors: pushMirrors,
                         lang: NotifyPrefs.lang(Bundle.main.preferredLocalizations.first))
    }

    /// Settings changed how this phone is notified: every computer hears,
    /// once the picking has settled.
    func notifyPrefsChanged() {
        notifyResend?.cancel()
        notifyResend = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            self?.registerPushIfNotifyChanged()
        }
    }

    private func registerPushIfNotifyChanged() {
        guard pushToken != nil, notifyBody != toldNotify else { return }
        registerPushDevice()
    }

    /// A computer's core first named (or gone): the others are told, at
    /// most every few seconds while snapshots stream in.
    private func watchPushMirrors() {
        guard mirrorsWatch == nil else { return }
        mirrorsWatch = Task { [weak self] in
            while !Task.isCancelled {
                guard await self?.pushMirrorsChange() != nil else { return }
                self?.registerPushIfNotifyChanged()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    /// Returns once something the mirrors are read from has changed.
    private func pushMirrorsChange() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            withObservationTracking { _ = pushMirrors } onChange: { c.resume() }
        }
    }

    /// The other paired computers get the token too: their agents' alerts
    /// reach the phone whichever computer is on screen.
    private func registerPushOnPeers() {
        guard let token = pushToken else { return }
        let notify = notifyBody
        for p in peerPairings {
            guard let b = peerBackends[p.id] else { continue }
            let body = Self.pushDeviceBody(token: token, link: p.link, notify: notify)
            Task { _ = try? await b.post("/api/mobile/push-devices", json: body) }
        }
    }

    private func registerPushDevice() {
        guard let token = pushToken else { return }
        let notify = notifyBody
        toldNotify = notify
        registerPushOnPeers()
        guard let api, let link = pairing?.link else { return }
        pushRegistrationTask?.cancel()
        pushRegistrationTask = Task { [weak self] in
            #if DEBUG
            let environment = "development"
            #else
            let environment = "production"
            #endif
            let body = Self.pushDeviceBody(token: token, link: link, notify: notify)
            do {
                let r = try await api.backend.post("/api/mobile/push-devices", json: body)
                guard let self, !Task.isCancelled else { return }
                if r.isOK {
                    self.pushCapable = r.json?["pushCapable"]?.bool ?? false
                    Log.app.info("push device registered (\(environment), capable=\(self.pushCapable == true))")
                } else {
                    Log.app.error("push device registration rejected: HTTP \(r.status)")
                }
            } catch {
                Log.app.error("push device registration failed: \(error.localizedDescription)")
            }
        }
    }

    /// A tapped notification: the list shows this conversation next,
    /// switching first when it came from another paired Mac.
    /// `replyFinishedAt`: the tap was on a "reply finished" notification
    /// delivered then.
    func open(threadId: String, mac: String? = nil, push: Bool = false, replyFinishedAt: Date? = nil) {
        var threadId = threadId
        if let mac, pairing?.pushKey != mac, let other = pairings.first(where: { $0.pushKey == mac }) {
            if threadId.hasPrefix(AgentRoute.panePrefix), peerAgents[other.id] != nil {
                // Another computer's agent opens beside this one's, with
                // no switch: the agents list holds every computer's.
                threadId = AgentRoute.pane(HerdrScope.scoped(String(threadId.dropFirst(AgentRoute.panePrefix.count)), other.id))
            } else {
                switchTo(other.id)
            }
        }
        let asked = Date()
        landOnAnswerAskedAt = asked
        if let replyFinishedAt { replyFinished(threadId: threadId, mac: mac, at: replyFinishedAt) }
        // The page shows what the Mac has now, whatever the notification
        // said: one already open (it waited on the chat with the phone
        // locked) holds what it had then, over a link that may have missed
        // the rest, so it fetches again (X: "点开却加载不出来新消息").
        if let m = threadModels[threadId], !m.loadAsked(since: asked) { m.resync() }
        requestedPush = push
        requestedThreadId = threadId
        landOnAnswerThreadId = threadId
    }

    /// A tapped herdr alert: its chat opens, unless herdr has closed it
    /// since, as when Biny's turn ran `biny herdr close` on the chat it had
    /// finished, along with the workspace it opened. The page then said
    /// only "Pane closed" (Discord: Lifesign); a note says so where the
    /// reader is instead. `mesh` is the terminal's key across the computers
    /// of an hc mesh (core-ids.ts meshOf): the list shows such a terminal
    /// once, under the computer it runs on, and the alert may have come from
    /// another computer of the mesh, by ids of its own the list doesn't hold,
    /// or from one this phone isn't paired with (X: @Orz_C).
    func openAgentAlert(paneID: String, threadId: String, mac: String?, mesh: String? = nil, delivered: Date) {
        if let mesh, !mesh.isEmpty, let fleet = agentFleet()?.snapshot {
            // Where the list would hold the alert's own id: as is for the
            // computer on screen, scoped for a paired one beside it.
            let scope = mac.flatMap { m in m == pairing?.pushKey ? nil : pairings.first(where: { $0.pushKey == m })?.id }
            let own = HerdrScope.scoped(paneID, scope)
            if fleet.pane(own) == nil, let listed = fleet.panes.first(where: { $0.meshKey?.key == mesh }) {
                open(threadId: AgentRoute.pane(listed.id))
                return
            }
        }
        guard mac == nil || pairing?.pushKey == mac, let agents, agents.snapshot.pane(paneID) == nil else {
            open(threadId: threadId, mac: mac)
            return
        }
        Task { [weak self] in
            // A phone woken by the tap redials: herdr's snapshot comes within
            // a moment, and only one sent after the alert can say it's gone.
            let deadline = ContinuousClock.now + .milliseconds(1500)
            while agents.snapshot.pane(paneID) == nil, (agents.snapshotAt ?? .distantPast) < delivered, ContinuousClock.now < deadline {
                try? await Task.sleep(for: .milliseconds(100))
            }
            guard let self else { return }
            if self.agents === agents, agents.chatClosed(paneID, since: delivered) {
                Log.app.info("notification tapped → herdr chat \(paneID), closed")
                self.herdrChatClosedAt = .now
            } else {
                self.open(threadId: threadId, mac: mac)
            }
        }
    }

    /// The Mac pushed "reply finished" for this thread. The socket that
    /// should have said so first may be down, or dead and not yet noticed
    /// (the push comes through APNs, not the tunnel): the list and an open
    /// page stop showing the turn as running, unless it was seen running
    /// after the push, and an open page fetches the reply. Before this the
    /// page opened from the notification sat on "Thinking…" with a stop
    /// button until the link came back, or for good if it never did
    /// (X: NobodyOrc).
    func replyFinished(threadId: String, mac: String?, at: Date) {
        guard mac == nil || pairing?.pushKey == mac else { return }
        if (generatingSeenAt[threadId] ?? .distantPast) < at {
            if generatingIds.contains(threadId) || threads.first(where: { $0.id == threadId })?.isGenerating == true { noteReplyEnded(threadId) }
            generatingIds.remove(threadId)
            if let i = threads.firstIndex(where: { $0.id == threadId }) { threads[i].isGenerating = false }
        }
        guard let m = threadModels[threadId] else { return }
        m.replyFinished(at: at)
        m.resync()
        releaseSettled()
    }

    // MARK: Questions

    func pendingQuestions(for threadId: String) -> [PendingQuestion] {
        pendingQuestions.filter { $0.threadId == threadId }
    }

    private func handleQuestion(_ e: HandoffEvent) {
        switch e {
        case .connected:
            Task { await refreshPendingQuestions() }
        case .show(let json):
            guard let q = PendingQuestion(json) else { return }
            if let i = pendingQuestions.firstIndex(where: { $0.requestId == q.requestId }) { pendingQuestions[i] = q } else { pendingQuestions.append(q) }
        case .resolved(let rid):
            pendingQuestions.removeAll { $0.requestId == rid }
        }
    }

    private func refreshPendingQuestions() async {
        guard let api else { return }
        if let list = try? await api.pendingQuestions() { pendingQuestions = list }
    }

    /// Answer (or skip) a pending question. The row leaves the list at once;
    /// the socket's `resolved` frame is the authoritative confirmation.
    /// On a transport error (not a 404 / already-answered response), the card
    /// rolls back into `pendingQuestions` so the agent is never deadlocked.
    func answerQuestion(_ q: PendingQuestion, answers: [QuestionAnswer]?) async {
        guard let api else { return }
        let action = answers == nil ? "decline" : "accept"
        pendingQuestions.removeAll { $0.requestId == q.requestId }
        do {
            let ok = try await api.respond(to: q.requestId, action: action, answers: answers)
            if !ok { await refreshPendingQuestions() }
        } catch {
            if self.api === api, !pendingQuestions.contains(where: { $0.requestId == q.requestId }) {
                pendingQuestions.append(q)
            }
            await refreshPendingQuestions()
        }
    }

    // MARK: Tool approvals

    /// The approval waiting on one of these tool calls, if any.
    func pendingApproval(forToolCalls ids: [String]) -> PendingApproval? {
        pendingApprovals.first { a in a.toolCallId.map(ids.contains) ?? false }
    }

    /// Tool calls a background run of Biny's waits on, for the personal
    /// chat `mainId` to show over its composer: the run's own chat is one
    /// tap away, and nothing said it was waiting (Discord: fan).
    func personalRunApprovals(mainId: String) -> [PendingApproval] {
        guard !pendingApprovals.isEmpty else { return [] }
        let runThreads = personalRuns.byThread
        return pendingApprovals.filter { a in
            guard let t = a.threadId, t != mainId else { return false }
            return runThreads[t] != nil || threads.contains { $0.id == t && $0.isBackgroundRun }
        }
    }

    private func handleApproval(_ e: HandoffEvent) {
        switch e {
        case .connected:
            Task { await refreshPendingApprovals() }
        case .show(let json):
            guard let a = PendingApproval(json) else { return }
            if let i = pendingApprovals.firstIndex(where: { $0.requestId == a.requestId }) { pendingApprovals[i] = a } else { pendingApprovals.append(a) }
        case .resolved(let rid):
            pendingApprovals.removeAll { $0.requestId == rid }
        }
    }

    private func refreshPendingApprovals() async {
        guard let api else { return }
        if let list = try? await api.pendingApprovals(), self.api === api { pendingApprovals = list }
    }

    /// Allow or deny. The card leaves at once; the socket's `resolved` frame
    /// confirms it, and a request already gone brings the list back in line.
    /// "Run every tool without asking from now on": commits optimistically at
    /// once and runs auto-approve + allow concurrently (perceived latency).
    func approveAllTools(_ a: PendingApproval) async {
        guard let api else { return }
        pendingApprovals.removeAll { $0.requestId == a.requestId }
        async let autoTask: Void = { _ = try? await api.setAutoApproveToolRequests(true) }()
        async let allowTask = { try await api.respond(toApproval: a.requestId, action: "allow_once") }()
        _ = await autoTask
        do {
            let ok = try await allowTask
            if !ok { await refreshPendingApprovals() }
        } catch {
            if self.api === api, !pendingApprovals.contains(where: { $0.requestId == a.requestId }) {
                pendingApprovals.append(a)
            }
            await refreshPendingApprovals()
        }
    }

    func answerApproval(_ a: PendingApproval, action: String) async {
        guard let api else { return }
        pendingApprovals.removeAll { $0.requestId == a.requestId }
        do {
            let ok = try await api.respond(toApproval: a.requestId, action: action)
            if !ok { await refreshPendingApprovals() }
        } catch {
            // Optimistic rollback: keep the card reachable if the Mac never
            // heard the decision, preventing a deadlocked tool call.
            if self.api === api, !pendingApprovals.contains(where: { $0.requestId == a.requestId }) {
                pendingApprovals.append(a)
            }
            await refreshPendingApprovals()
        }
    }

    /// A drop we expect (a route or network switch, a return to the
    /// foreground) stays quiet while the socket redials; only one that is
    /// still down after `window` says so.
    private func holdBanner(_ why: String, for window: Duration) {
        Log.app.info("sync_disconnected (\(why)); holding the banner up to \(window)")
        guard let b = backend else { return }
        let resGen = resumeGeneration
        Task { [weak self] in
            await RelayTunnel.sleepAwake(for: window)
            guard let self, self.backend === b, self.status == .online, let socket = self.socket else { return }
            if await socket.isConnected { return }
            // Returning to the foreground started a fresh grace period: wait
            // out the remainder from resume rather than flashing immediately.
            if self.resumeGeneration != resGen, let r = self.resumedAt {
                let left = Self.expectedDropHold - (ContinuousClock.now - r)
                if left > .zero {
                    await RelayTunnel.sleepAwake(for: left)
                    guard self.backend === b, self.status == .online, let socket = self.socket else { return }
                    if await socket.isConnected { return }
                }
            }
            Log.app.info("link still down after the hold (\(why))")
            self.status = .offline(String(localized: "Reconnecting…"))
        }
    }

    // MARK: Events

    private func handle(_ e: ThreadEvent) {
        CompactionHeal.note(e.type, e.data, in: &compactingIds)
        switch e.type {
        case "sync_connected":
            syncConnectedGen &+= 1
            if let down = linkDownAt {
                Log.app.info("link back after \(ContinuousClock.now - down)")
                linkDownAt = nil
            }
            Log.app.info("sync_connected; resyncing \(self.threadModels.count) open threads")
            status = .online
            // A first load that failed (the phone had no network yet, as on
            // the first launch after an update) is redone in full: refreshing
            // the list alone left it on skeletons with no models, and with
            // the status online the banner's Retry was gone too, so only a
            // relaunch recovered (Been: "更新以后第一次连不上…不重启就不显示内容").
            Task { if threadsLoaded { await refreshThreads() } else { await bootstrap() } }
            // The computer may have restarted (into an update, or not)
            // while the link was down: its version and updater are asked
            // again, not kept from before.
            if threadsLoaded { Task { await refreshDesktopUpdate() } }
            // Runs may have moved on while the link was down.
            personalRuns.changed(api: api)
            // Cards too.
            boards.changed(boardId: nil, api: api)
            bots.scheduleRefresh(api)
            refreshContextUsage()
        case "sync_disconnected":
            Log.app.info("sync_disconnected")
            generatingIdsCurrent = false
            linkDownAt = linkDownAt ?? .now
            if status == .online {
                if let relay = backend as? RelayBackend, relay.tunnel.isSwitchingRoute {
                    // The tunnel moved between relay and direct on purpose,
                    // or the network under it changed; the socket is back in
                    // a moment. Only say so if not.
                    holdBanner("route or network switch", for: RelayTunnel.routeSwitchWindow)
                } else if let r = resumedAt, ContinuousClock.now - r < Self.resumeDropWindow {
                    holdBanner("just back in the foreground", for: Self.expectedDropHold)
                } else {
                    // The Mac's own link to the relay drops now and then and
                    // is back in about 2.5 s, and the relay closes every phone
                    // socket when it does; the full redial takes a few seconds
                    // more. Each one used to flash "Connection lost".
                    holdBanner("link dropped", for: Self.dropHold)
                }
            }
        case "generating_snapshot":
            let next = Set(e.data["ids"]?.array?.compactMap(\.string) ?? [])
            if generatingIdsCurrent { for id in generatingIds.subtracting(next) { noteReplyEnded(id) } }
            if generatingIds != next { generatingIds = next }
            if !generatingIdsCurrent { generatingIdsCurrent = true }
            for id in generatingIds { generatingSeenAt[id] = Date() }
            // Only the rows that changed: a write to any element re-runs
            // every view that read the list (postmortem 371).
            for i in threads.indices where threads[i].isGenerating != generatingIds.contains(threads[i].id) {
                threads[i].isGenerating.toggle()
            }
            let nextSub = Set(e.data["subagents"]?.array?.compactMap(\.string) ?? [])
            subagentSnapshotIds = nextSub
            for tid in Array(liveSubagentRuns.keys) where !nextSub.contains(tid) {
                Task { await settleLiveSubagents(threadId: tid) }
            }
            syncSubagentWorkingIds()
            for m in openThreadModels() { m.applyGeneratingSnapshot(e.data) }
        case "thread_generating":
            guard let id = e.data["id"]?.string else { break }
            let on = e.data["isGenerating"]?.bool ?? false
            let was = generatingIds.contains(id)
            if on {
                if !was { generatingIds.insert(id) }
                generatingSeenAt[id] = Date()
                if failedReplies.contains(id) { failedReplies.remove(id) }
            } else {
                // A room's round that ended with no one posting ends with
                // reason "reset": nothing new to read there.
                let quietRoom = e.data["reason"]?.string == "reset" && bots.room(for: id) != nil
                if was, !quietRoom { noteReplyEnded(id) }
                if was { generatingIds.remove(id) }
                if subagentWorkingIds.contains(id) {
                    Task { await settleLiveSubagents(threadId: id) }
                }
            }
            if let i = threads.firstIndex(where: { $0.id == id }), threads[i].isGenerating != on { threads[i].isGenerating = on }
            bots.handleThreadGenerating(threadId: id, isGenerating: on, data: e.data)
            if e.data["reason"]?.string != "reset", on || was {
                bumpThreadActivity(id, at: e.timestamp)
            }
        case "message_added", "message_updated":
            if e.data["parentToolCallId"]?.string == nil, let tid = e.threadId {
                let at = Date.fromISO(e.data["updatedAt"]?.string) ?? Date.fromISO(e.data["timestamp"]?.string) ?? e.timestamp
                bumpThreadActivity(tid, at: at, coalesce: true)
            }
        case "generation_completed":
            if let tid = e.threadId {
                bumpThreadActivity(tid, at: e.timestamp)
            }
        case "generation_error":
            if let tid = e.threadId, visibleThread?.threadId != tid {
                failedReplies.insert(tid)
            }
        case "settings_changed":
            Task { await refreshSettings() }
        case "subagent_message_added", "subagent_message_delta":
            let ctx = e.data["context"]
            let tid = ctx?["threadId"]?.string ?? e.threadId
            let subId = ctx?["subagentMessageId"]?.string
            if let tid, !tid.isEmpty, let subId, !subId.isEmpty {
                liveSubagentRuns[tid, default: []].insert(subId)
                syncSubagentWorkingIds()
            }
        case "subagent_message_completed":
            let ctx = e.data["context"]
            let tid = ctx?["threadId"]?.string ?? e.threadId
            let subId = ctx?["subagentMessageId"]?.string
            if let tid, !tid.isEmpty {
                if let subId, !subId.isEmpty {
                    liveSubagentRuns[tid]?.remove(subId)
                    if liveSubagentRuns[tid]?.isEmpty == true { liveSubagentRuns.removeValue(forKey: tid) }
                }
                if subagentSnapshotIds.contains(tid) && liveSubagentRuns[tid] == nil {
                    if api != nil {
                        Task { await settleLiveSubagents(threadId: tid) }
                    } else {
                        subagentSnapshotIds.remove(tid)
                    }
                }
                syncSubagentWorkingIds()
            }
        case "lead_changed":
            Task { await refreshActiveLeads() }
        case "thread_created", "thread_updated":
            if let t = ChatThread(e.data) {
                // A herdr follow-up posts back to the main conversation: not listed (X: @khoilv).
                if Self.isHerdrFollowUp(e.data) { break }
                upsert(t)
            }
        case "context_usage_update":
            if let id = e.data["threadId"]?.string, let u = ContextUsage(e.data) { threadModels[id]?.contextUsage = u }
        case "thread_workspace_set":
            if let id = e.data["id"]?.string, let ws = e.data["workspaceId"]?.string, !ws.isEmpty,
               let i = threads.firstIndex(where: { $0.id == id }) { threads[i].workspaceId = ws }
        case "thread_deleted":
            if let id = e.data["id"]?.string { threads.removeAll { $0.id == id }; threadModels[id] = nil }
            deletedTick &+= 1
        case "title_generated":
            if let id = e.data["id"]?.string, let title = e.data["title"]?.string,
               let i = threads.firstIndex(where: { $0.id == id }) { threads[i].title = title }
        case "tool_group_summary":
            ToolGroupSummaryStore.shared.applyJSON(key: e.data["segmentKey"]?.string, json: e.data["summaries"])
        case "personal_state_changed":
            // A run started, moved on, finished or is waiting: the chips and
            // the header's running-tasks list both refetch.
            personalRuns.changed(api: api)
            personalTick &+= 1
        case "bot_state_changed", "room_state_changed":
            if e.type == "room_state_changed" { bots.handleRoomChanged(e.data) }
            bots.scheduleRefresh(api)
        case "thread_read":
            // Read on another device: not a new reply here any more.
            if let tid = e.threadId { noteReadElsewhere(tid) }
        case "pats_updated":
            // A pat on her face from another device (PersonalPats).
            if let tid = e.threadId, let ms = e.data["pats"]?.array?.compactMap(\.double) { PersonalPats.shared.merge(tid, ms: ms) }
        case "legion_changed":
            legionTick &+= 1
        case "board_changed":
            // The payload names the board (none: the list); what's shown is refetched.
            boards.changed(boardId: e.data["boardId"]?.string, api: api)
        case "workspace_created", "workspace_updated", "workspace_deleted":
            // Same as the desktop hook: the payload is a hint, the list is the truth.
            Task { await refreshWorkspaces() }
        default:
            break
        }
        if let tid = e.threadId, let m = threadModels[tid] { m.handle(e) }
        releaseSettled()
        if e.type == "sync_connected" {
            for m in openThreadModels() { m.resync() }
        }
    }
}

// MARK: New Replies

extension AppModel {
    private var unseenKey: String { MacScope.active("threads.unseen") }

    func loadUnseenReplies() {
        let known = Set(threads.map(\.id))
        let stored = ThreadLater.decode(UserDefaults.standard.string(forKey: unseenKey) ?? "")
        unseenReplies = stored.filter { (known.isEmpty || known.contains($0.key)) && !shouldSuppressLeadChildUnread($0.key) }
        // Read on another device after the reply ended (metadata.readAt).
        var readDates: [String: Date]?
        var readChanged = false
        for t in threads {
            if let at = unseenReplies[t.id], let read = t.readAt, read >= at {
                unseenReplies[t.id] = nil
                PushCenter.removeReplyNotifications(threadId: t.id)
                var local = readDates ?? ThreadLater.decode(UserDefaults.standard.string(forKey: readKey) ?? "")
                let ceiled = Self.ceilToSecond(read)
                if ceiled > (local[t.id] ?? .distantPast) {
                    local[t.id] = ceiled
                    readChanged = true
                }
                readDates = local
            }
        }
        if readChanged, let readDates {
            UserDefaults.standard.set(ThreadLater.encode(readDates), forKey: readKey)
        }
        // A chat deleted or archived since its reply ended is gone for good:
        // dropped from the store too, not only hidden until the next launch.
        if unseenReplies.count != stored.count {
            UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
        }
    }

    /// The chats New Replies lists, newest first: unread, still in the list
    /// and not running again. The count beside a chat's back button reads
    /// this too, so it never counts a chat the list can't show — a deleted,
    /// archived or long-running one counted there and could not be found
    /// to read (Discord: Been, "这标记 ·3 … 怎么找都找不回去").
    var shownUnseenReplies: [ChatThread] {
        let unseen = unseenReplies
        guard !unseen.isEmpty else { return [] }
        return threads.filter { unseen[$0.id] != nil && !isThreadWorking($0) && !shouldSuppressLeadChildUnread($0) && waitingKind(for: $0.id) == nil }
            .sorted { unseen[$0.id]! > unseen[$1.id]! }
    }

    func pruneSuppressedLeadChildUnseen() {
        guard !showLeadChildrenInUnread, !unseenReplies.isEmpty else { return }
        let filtered = unseenReplies.filter { !shouldSuppressLeadChildUnread($0.key) }
        if filtered.count != unseenReplies.count {
            unseenReplies = filtered
            UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
        }
    }

    /// When each chat was last read, so a reply's notification still in
    /// Notification Center doesn't bring back one already read.
    private var readKey: String { MacScope.active("threads.readAt") }
    /// Notifications delivered before New Replies read them are left out:
    /// what they announce may have been read long since.
    private var notesSinceKey: String { MacScope.active("threads.unseenNotesSince") }

    /// A reply ended; unless its chat is on screen, it waits under New Replies.
    func noteReplyEnded(_ id: String, at: Date = .now) {
        // Ended in front of the person: read, on the other devices too.
        guard visibleThread?.threadId != id else { return postRead(id) }
        guard !shouldSuppressLeadChildUnread(id) else { return }
        if unseenReplies.isEmpty { loadUnseenReplies() }
        if let had = unseenReplies[id], had >= at { return }
        unseenReplies[id] = at
        UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
    }

    private static func ceilToSecond(_ date: Date) -> Date {
        Date(timeIntervalSince1970: ceil(date.timeIntervalSince1970))
    }

    func markReplySeen(_ id: String) {
        var read = ThreadLater.decode(UserDefaults.standard.string(forKey: readKey) ?? "")
        read[id] = Self.ceilToSecond(.now)
        let known = Set(threads.map(\.id))
        if !known.isEmpty { read = read.filter { known.contains($0.key) } }
        UserDefaults.standard.set(ThreadLater.encode(read), forKey: readKey)
        PushCenter.removeReplyNotifications(threadId: id)
        // Read here, read on the computer and the other phones too
        // (Discord: Been, "已读的 Replies 电脑和移动端没有同步"): whenever
        // the chat changed since it was last read anywhere.
        let t = threads.first { $0.id == id }
        if unseenReplies[id] != nil || t.map({ ($0.readAt ?? .distantPast) < latestActivity($0) }) == true {
            postRead(id)
        }
        failedReplies.remove(id)
        guard unseenReplies[id] != nil else { return }
        unseenReplies[id] = nil
        UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
    }

    private func postRead(_ id: String) {
        guard !id.hasPrefix("draft-"), let api else { return }
        Task { try? await api.markRead(id) }
    }

    /// thread_read: the chat was read on another device.
    func noteReadElsewhere(_ id: String) {
        var read = ThreadLater.decode(UserDefaults.standard.string(forKey: readKey) ?? "")
        read[id] = Self.ceilToSecond(.now)
        UserDefaults.standard.set(ThreadLater.encode(read), forKey: readKey)
        PushCenter.removeReplyNotifications(threadId: id)
        if unseenReplies.isEmpty { loadUnseenReplies() }
        guard unseenReplies[id] != nil else { return }
        unseenReplies[id] = nil
        UserDefaults.standard.set(ThreadLater.encode(unseenReplies), forKey: unseenKey)
    }

    /// Replies that ended while the app was closed or asleep: no code ran
    /// for their push, but the notification is still in Notification
    /// Center. Coming to the front, each one not yet read puts its chat
    /// under New Replies, as the live socket would have.
    func takeDeliveredReplies() {
        guard let mac = pairing?.pushKey else { return }
        UNUserNotificationCenter.current().getDeliveredNotifications { notes in
            let found: [DeliveredReply] = notes.compactMap { n in
                guard let info = PushInfo(n.request.content.userInfo), info.kind == "reply", info.paneId == nil, info.mac == nil || info.mac == mac else { return nil }
                return DeliveredReply(threadId: info.threadId, at: n.date)
            }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let app = AppDelegate.app, app.pairing?.pushKey == mac else { return }
                    app.noteDeliveredReplies(found)
                }
            }
        }
    }

    func noteDeliveredReplies(_ found: [DeliveredReply]) {
        let defaults = UserDefaults.standard
        guard let since = defaults.object(forKey: notesSinceKey) as? Date else {
            defaults.set(Date.now, forKey: notesSinceKey)
            return
        }
        guard !found.isEmpty else { return }
        var read = ThreadLater.decode(defaults.string(forKey: readKey) ?? "")
        var readChanged = false
        let byId = Dictionary(threads.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for r in found where r.at > since {
            let thread = byId[r.threadId]
            if threadsLoaded && thread == nil {
                PushCenter.removeReplyNotifications(threadId: r.threadId)
                continue
            }
            let localRead = read[r.threadId] ?? .distantPast
            let serverRead = thread?.readAt ?? .distantPast
            if r.at <= max(localRead, serverRead) {
                PushCenter.removeReplyNotifications(threadId: r.threadId)
                let ceiled = Self.ceilToSecond(serverRead)
                if serverRead > localRead && ceiled > localRead {
                    read[r.threadId] = ceiled
                    readChanged = true
                }
                continue
            }
            noteReplyEnded(r.threadId, at: r.at)
        }
        if readChanged {
            UserDefaults.standard.set(ThreadLater.encode(read), forKey: readKey)
        }
    }
}

struct DeliveredReply: Sendable, Equatable {
    let threadId: String
    let at: Date
}

enum ThreadWaitingKind: Sendable, Equatable {
    case approval
    case question
}

#if DEBUG
extension AppModel {
    func devSeedUnseen(_ unseen: [String: Date]) {
        unseenReplies = unseen
    }

    func devSeedSettings(_ json: JSONValue) {
        settings = AppSettings(json)
    }

    func devSeedPending(approvals: [PendingApproval] = [], questions: [PendingQuestion] = []) {
        pendingApprovals = approvals
        pendingQuestions = questions
    }

    func devSeedLeadChildren(_ ids: Set<String>) {
        leadChildIds = ids
        pruneSuppressedLeadChildUnseen()
    }

    /// Design mockups: agents from a stand-in Mac, no pairing.
    /// A fixed chat list with no Mac behind it (DevThreadsSurface).
    func devSeedThreads(_ threads: [ChatThread], workspaces: [Workspace], labels: [ThreadLabel] = []) {
        self.threads = threads.filter { !$0.isHidden }
        self.workspaces = workspaces
        self.threadLabels = labels
        threadsLoaded = true
        status = .online
    }

    /// The model sheet with no Mac behind it (BINY_DEV_SCREEN=models).
    func devSeedModels(_ models: [ModelInfo], selected: String, effort: String) {
        self.models = models
        selectedModel = selected
        reasoningEffort = effort
    }

    /// BINY_DEV_HERDR_PAIRED=1: the stand-in Mac and its peers as paired
    /// computers, so the device menu lists them.
    func devSeedPairings(_ here: Pairing) {
        pairing = here
        pairings = [here] + devPeers
    }

    func devUsePeer(_ pairing: Pairing, _ model: AgentsModel, snapshot: JSONValue?) {
        devPeers.append(pairing)
        if let snapshot { model.devShow(snapshot) }
        peerAgents[pairing.id] = model
        model.start()
    }

    func devUseAgents(_ model: AgentsModel, snapshot: JSONValue?) {
        if let snapshot { model.devShow(snapshot) }
        agents?.stop()
        agents = model
        model.start()
    }

    /// The stand-in Mac's /ws/threads, read the way a paired Mac's is
    /// (BINY_DEV_SCREEN=board: its `board_changed` events).
    func devListen(_ backend: any Backend) {
        let socket = ThreadSocket(backend: backend)
        self.socket = socket
        status = .online
        eventTask?.cancel()
        eventTask = Task { [weak self] in
            let events = await socket.events()
            await socket.start()
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                self.handle(e)
            }
        }
    }
}
#endif

// MARK: - Presence of the other computers

extension AppModel {
    /// Asks about the paired computers not on screen, unless that was done
    /// in the last `minGap`: the device menus and Settings share one answer.
    func probePresence(minGap: Duration = .seconds(10)) async {
        let now = ContinuousClock.now
        if let t = presenceAskedAt, now - t < minGap { return }
        presenceAskedAt = now
        // Stand-in computers (BINY_DEV_HERDR_PEERS) have their state set.
        let others = pairings.filter { $0.id != pairing?.id && !$0.id.hasPrefix("dev-") }
        await withTaskGroup(of: (String, PairingPresence?, MacIdentity?).self) { group in
            for p in others {
                group.addTask {
                    let r = await PairingPresenceProbe.probeWithIdentity(p.link)
                    return (p.id, r.presence, r.identity)
                }
            }
            for await (id, state, identity) in group {
                presence[id] = state
                // A LAN pairing names its computer here: one reached over
                // the relay too folds into a single row.
                if let identity { learnIdentity(identity, for: id) }
            }
        }
    }

    /// The line under a computer in a device menu: the one on screen says
    /// how its link is, the others what the relay last said; nil while
    /// nothing is known yet.
    func presenceLine(_ p: Pairing) -> String? {
        if p.id == pairing?.id {
            switch status {
            case .online: return String(localized: "Online")
            case .connecting: return String(localized: "Connecting…")
            case .offline, .unpaired: return String(localized: "Offline")
            }
        }
        switch presence[p.id] {
        case .online?: return String(localized: "Online")
        case .offline?: return String(localized: "Offline")
        case nil: return nil
        }
    }

    func devSetPresence(_ id: String, _ state: PairingPresence) { presence[id] = state }
}
