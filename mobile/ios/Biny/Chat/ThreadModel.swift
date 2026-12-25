// Per-thread live state: the message list, the streaming accumulators and
// the ledger that keeps snapshots from clobbering live writes.

import Foundation
import Observation

@MainActor
@Observable
final class ThreadModel {
    /// The server id. A draft starts out with its client-side draft id
    /// and takes the real one once the row exists.
    private(set) var threadId: String
    /// Set when this chat was opened before the server row existed.
    let draftId: String?
    /// The project a draft is created under, if any.
    private var draftWorkspaceId: String?
    /// A draft started in the "No project" group: no default project.
    private var draftNoProject: Bool
    /// The title a draft's row is created with.
    private var draftTitle = ChatThread.untitled
    /// A draft's row was made on the Mac.
    @ObservationIgnored var onCreated: (@MainActor (ChatThread) -> Void)?
    /// A new lead (New Lead, or Lead mode switched on in the draft): its
    /// row turns Lead mode on before the first message goes, so the first
    /// turn already leads.
    var startsLead = false
    /// Whether the chat has a stocking in it, and so snow.
    @ObservationIgnored let christmas = Christmas.Scan()
    private unowned let app: AppModel
    /// The paired computer this conversation is on. A model can outlive a
    /// switch to another computer (a send awaiting its upload, an ack
    /// watch): it then reaches nothing, rather than the next computer's
    /// connection, and its outbox entries stay with their own computer.
    let mac: String?
    private var onItsMac: Bool { app.pairing?.id == mac }
    private var api: BinyAPI? { onItsMac ? app.api : nil }
    private var socket: ThreadSocket? { onItsMac ? app.socket : nil }

    private(set) var thread: ChatThread? {
        // The pats the Mac keeps for it (PersonalPats), with each fetch.
        didSet {
            if let t = thread, let ms = t.raw["metadata"]?["pats"]?.array?.compactMap(\.double) { PersonalPats.shared.merge(t.id, ms: ms) }
        }
    }
    /// Files and changes panel state; lives with the thread so it keeps
    /// its place between opens.
    let workspace: WorkspaceModel
    private(set) var messages: [ChatMessage] = [] {
        didSet {
            let nextTail = MessagesTail(messages)
            if nextTail != tail { tail = nextTail }
            guard !suppressSubagentRefresh else { return }
            refreshSubagentCache()
            nonStreamingMutationTick &+= 1
            userMarksRevision &+= 1
            recentStreamingIds.removeAll(keepingCapacity: true)
        }
    }
    /// What the chat page's own body needs of `messages`, set only when it
    /// changes: a view reading `messages` itself re-runs on every streamed
    /// delta (up to 30 a second), and the chat page is a big one.
    private(set) var tail = MessagesTail([])
    /// Cached subagent presence and calls, refreshed on structural/tool changes
    /// rather than scanning every message on pure text delta flushes.
    private(set) var hasSubagentCalls = false
    private(set) var subagentCalls: [Part] = []
    @ObservationIgnored private var suppressSubagentRefresh = false
    /// Monotonic revision bumped whenever non-streaming message mutations occur
    /// so ChatView and ChatCollectionView can skip O(N) scans during text streaming.
    @ObservationIgnored private(set) var nonStreamingMutationTick = 0
    @ObservationIgnored private(set) var userMarksRevision = 0
    @ObservationIgnored private(set) var recentStreamingIds: Set<String> = []
    /// Each reply's activity segments as the reader folded them, by
    /// TurnFold.key: the user message's fold-all sets a whole turn's.
    var segmentFold: [String: Bool] = [:]
    private(set) var isGenerating = false {
        didSet {
            guard isGenerating != oldValue else { return }
            generatingChangedAt = Date()
            if isGenerating {
                generatingSince = generatingChangedAt
                armStreamLivenessWatchdog()
            } else {
                speed.reset()
                streamLivenessTask?.cancel()
                streamLivenessTask = nil
                stopReconcileTask?.cancel()
                stopReconcileTask = nil
            }
        }
    }
    /// Liveness: if a generating turn sees no WS activity for 25s (e.g. missed
    /// `thread_generating:false`), trigger one quiet reconciliation fetch.
    @ObservationIgnored private var lastStreamActivityAt = Date.distantPast
    /// The running reply's speed, read by the Working capsule once a second.
    @ObservationIgnored private(set) var speed = StreamSpeed()
    @ObservationIgnored private var streamLivenessTask: Task<Void, Never>?
    @ObservationIgnored private var stopReconcileTask: Task<Void, Never>?
    static let streamStallSeconds: TimeInterval = 25
    static let stopReconcileSeconds: TimeInterval = 4
    /// When the flag last changed: a fetch requested before that is older
    /// news than what the page already knows.
    private var generatingChangedAt: Date?
    /// When this page last saw a turn start (a send, a live
    /// `thread_generating`, a snapshot): evidence newer than a "reply
    /// finished" notification outranks it.
    private var generatingSince: Date?
    private(set) var loaded = false
    private(set) var loadError: String?
    private(set) var lastError: String?
    /// Count of steering messages still queued when the last turn was stopped.
    private(set) var stoppedUnprocessedSteerCount = 0
    /// Active upstream retry status (HTTP 499/5xx/429/network backoff); nil outside retries.
    private(set) var retryStatus: RetryStatus?
    /// Bumped once per applied delta batch; views observing it re-render cheaply.
    private(set) var streamTick = 0
    /// Bumped when a reply stops streaming, so the view can settle the
    /// conversation against the composer once the final render is in.
    private(set) var turnEndTick = 0
    /// The composer has the keyboard (Biny's character listens).
    var composerFocused = false
    /// The composer's mic, drawn beside Hide Keyboard over the composer's
    /// corner rather than at the field's end next to Send, where a thumb
    /// on its way to Send kept starting it (Discord: Been). The composer
    /// owns the dictation; these are how the button outside it reaches it.
    var composerMicShown = false
    var composerMicHeld = false
    @ObservationIgnored var composerMic: ComposerMicActions?
    /// Bumped when the user sends: the list follows their own message.
    private(set) var sendTick = 0
    /// The sent words flying from the composer to their bubble.
    let flight = SendFlight()
    #if DEBUG
    /// A send with no computer plays a made-up turn instead of failing:
    /// a pause, then a reply streamed a few words at a time.
    var devTurn = false
    #endif
    /// A user message being rewritten in the composer; sending replaces it
    /// as a new version and regenerates everything after it.
    struct EditTarget: Equatable { let id: String; let text: String; var replyTo: ReplyTo? }
    private(set) var editing: EditTarget?
    /// The message the composer is replying to (Telegram-style); the
    /// composer takes it when it sends (`takeReply`).
    private(set) var replying: ReplyTo?
    /// Monotonic token incremented whenever `beginReply` or `beginQuote` runs,
    /// so the composer focuses and pops the keyboard even when re-replying to
    /// the same message after the keyboard was dismissed.
    private(set) var replyFocusToken = 0
    /// A reply's quote was tapped: ChatView scrolls to the original and
    /// flashes it. The token lets the same quote be tapped twice.
    /// `cite`: the jump is a cite's, which marks its passage at the source.
    /// `top`: the turn rail's jump, the message landed at the top of the
    /// reading area and not lit.
    struct JumpRequest: Equatable { let messageId: String; let token: Int; var cite: Cite? = nil; var top = false }
    private(set) var jumpRequest: JumpRequest?
    /// A long thread opens with its last `tailPage` messages: active-path
    /// messages before the first one held, which "Load earlier messages"
    /// fetches a page at a time. A conversation of 10,000 messages used to
    /// come over whole, through the relay, before it showed.
    private(set) var earlierCount = 0
    /// Every message sent on the path, while some of it is not held
    /// (`fetchTurns`): the rail built from the held messages alone left out
    /// every earlier one. nil: not known (a Mac too old to list them).
    private(set) var allTurns: [TurnRailMark]?
    /// What `allTurns` answers: the last message sent that is held.
    private var turnsKey: String?
    private(set) var loadingEarlier = false
    /// Rows put above the first one held since the page opened, so marks
    /// kept as indices (ChatView's floor and tail) can move with them.
    private(set) var prependedCount = 0
    /// ChatView draws the last `historyPage` (60) rows before the newest
    /// exchange anyway: a first page of 300 (~2 MB on a busy chat) kept a
    /// chat the phone had not cached yet spinning over the relay for rows
    /// nobody had scrolled to.
    static let tailPage = 60
    static let earlierPage = 200

    private var ledger = ThreadLedger()
    private var accumulators: [String: DeltaAccumulator] = [:]
    private var earlyDeltas: [String: [MessageDelta]] = [:]
    private var gapResync = GapResync()
    @ObservationIgnored private var missedTurn = MissedTurn()
    private var gapResyncTask: Task<Void, Never>?
    @ObservationIgnored private var dirtyStreamingIds: Set<String> = []
    @ObservationIgnored private var lastDeltaFlush: TimeInterval = 0
    @ObservationIgnored private var deltaFlushTask: Task<Void, Never>?
    private static let structuralDeltaTypes: Set<String> = [
        "part_add", "part_update", "text_done", "tool_output_set", "metadata_update",
    ]
    private var activePath: [String] = []
    private var pathKnown = false
    private var loadTask: Task<Void, Never>?
    private var creation: Task<Bool, Never>?
    /// The page opened on the copy kept on disk (ThreadCache) and is still
    /// waiting for the Mac's answer, which replaces it through the ledger.
    private(set) var fromCache = false
    private var cacheSave: Task<Void, Never>?

    init(threadId: String, app: AppModel) {
        self.threadId = threadId
        self.draftId = nil
        self.draftWorkspaceId = nil
        self.draftNoProject = false
        self.app = app
        mac = app.pairing?.id
        workspace = WorkspaceModel(threadId: threadId, app: app)
        if let t = app.threads.first(where: { $0.id == threadId }) {
            thread = t
            isGenerating = t.isGenerating
        }
        // What this phone last saw, on screen at once; the fetch below
        // settles it against the Mac. Only from memory here: reading the
        // file on the main thread put its decode into the frame of the tap
        // that opened the chat (postmortem/378). The list warms the newest
        // chats' copies; any other is read in the background and shown if
        // the Mac has not answered first.
        if let cache = app.threadCache {
            if let hit = cache.cached(threadId) {
                takeCached(hit)
            } else {
                Task { @MainActor [weak self] in
                    if let c = await cache.load(threadId) { self?.takeCached(c) }
                }
            }
        }
        Log.chat.info("model init \(threadId) seeded=\(self.thread != nil) cached=\(self.messages.count) api=\(app.api != nil)")
        load()
    }

    /// The copy on screen until the Mac's first page settles it; never
    /// over a page that has that answer, or live rows.
    private func takeCached(_ cached: ThreadCache.Conversation) {
        guard !cached.messages.isEmpty, !loaded, loadError == nil, messages.isEmpty else { return }
        if thread == nil { thread = cached.thread }
        messages = cached.messages
        refreshSubagentCache()
        takeServerPath(cached.thread.activePath)
        fromCache = true
    }

    /// A new chat opens instantly: the page is empty and ready to type
    /// into while the server row is created behind it. Sending waits for
    /// that row, and nothing else needs it. `lazy`: the row waits for
    /// something that needs it (the first send) instead.
    init(draft draftId: String, workspaceId: String?, noProject: Bool = false, title: String = ChatThread.untitled, lazy: Bool = false, app: AppModel) {
        self.threadId = draftId
        self.draftId = draftId
        self.draftWorkspaceId = workspaceId
        self.draftNoProject = noProject
        self.app = app
        mac = app.pairing?.id
        workspace = WorkspaceModel(threadId: draftId, app: app)
        loaded = true
        draftTitle = title
        if !lazy { creation = Task { [weak self] in await self?.createOnServer() ?? false } }
    }

    private func createOnServer() async -> Bool {
        guard onItsMac else {
            lastError = RelayError.notConnected.localizedDescription
            return false
        }
        do {
            let asked = draftWorkspaceId
            let t = try await app.createThread(title: draftTitle, workspaceId: draftWorkspaceId, noProject: draftNoProject)
            thread = t
            let from = threadId
            threadId = t.id
            // A send waiting on this creation keeps its disk copy.
            SendOutbox.rename(from, to: t.id, mac: mac)
            // What was sent from the draft is this chat's history now: a
            // swipe up in it brings back its first message (ComposerHistory).
            ComposerHistory.biny.rename(from, to: t.id)
            takeServerPath(t.activePath)
            workspace.rebind(threadId: t.id)
            app.adoptDraft(self, as: t.id)
            // Another project picked from the menu while the row was made.
            if draftWorkspaceId != asked { Task { [app, draftWorkspaceId] in await app.setThreadProject(t.id, to: draftWorkspaceId) } }
            if startsLead, let api {
                // Not fatal: the chat exists, and Lead mode can be switched
                // on from its menu.
                do {
                    try await LeadAPI(backend: api.backend).start(ref: "biny:\(t.id)")
                } catch {
                    Log.chat.error("lead start failed \(t.id): \(error.localizedDescription)")
                }
            }
            lastError = nil
            onCreated?(t)
            return true
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    /// True once the server row exists; a failed creation is retried here.
    private func ensureCreated() async -> Bool {
        guard draftId != nil, thread == nil else { return true }
        if let creation, await creation.value { return true }
        let task = Task { await createOnServer() }
        creation = task
        return await task.value
    }

    var title: String { thread?.title ?? "" }

    /// A rename made on this phone, shown before the Mac echoes it back.
    func applyTitle(_ title: String) { thread?.title = title }
    func applyModel(_ id: String) { thread?.model = id }
    func applyEffort(_ effort: String) { thread?.reasoningEffort = effort }
    /// Another project for a chat with no messages yet (nil: No project),
    /// before its row exists too.
    func applyProject(_ id: String?) {
        draftWorkspaceId = id
        draftNoProject = id == nil
        thread?.workspaceId = id
    }
    /// A failure of something done from the chat's menus, shown as a send's is.
    func report(_ message: String) { lastError = message }
    /// `metadata.scheduledSend` set here at once; `thread_updated` brings the same.
    func applyScheduledSend(_ send: ScheduledSend?) {
        guard var t = thread, case .object(var o) = t.raw else { return }
        var meta: [String: JSONValue] = [:]
        if case .object(let m)? = o["metadata"] { meta = m }
        meta["scheduledSend"] = send.map { ["text": .string($0.text), "at": .number(($0.at.timeIntervalSince1970 * 1000).rounded())] } ?? .null
        o["metadata"] = .object(meta)
        t.raw = .object(o)
        thread = t
    }
    func applyFast(_ on: Bool) { thread?.fastMode = on }

    /// How full the model's context window is (the composer's ring): asked
    /// for when the chat opens, the model changes or a reply ends, and kept
    /// current by `context_usage_update`.
    var contextUsage: ContextUsage?

    func fetchContextUsage(model modelID: String) async {
        guard thread != nil, !messages.isEmpty, let api else { return }
        do {
            let u = try await api.contextUsage(threadId, model: modelID)
            guard !Task.isCancelled else { return }
            contextUsage = u
        } catch {
            Log.chat.error("context usage \(self.threadId) failed: \(error.localizedDescription)")
        }
    }

    /// The project the thread lives in (a draft knows it before the row exists).
    var workspaceId: String? { thread?.workspaceId ?? draftWorkspaceId }

    // MARK: Skills

    /// The explicit skill selection; empty lets the Mac pick per message.
    /// Until the phone touches it, this mirrors what the Mac stored on the
    /// thread; after that it is the phone's own list, so a draft can select
    /// skills before its row exists.
    var skillIds: [String] { skillIdsSeeded ? localSkillIds : (thread?.skillIds ?? []) }
    private var localSkillIds: [String] = []
    private var skillIdsSeeded = false

    /// `/skill` in the composer toggles a skill; the Mac stores the set on
    /// the thread, like the desktop composer's skill picker does.
    func toggleSkill(_ id: String) async {
        if !skillIdsSeeded { skillIdsSeeded = true; localSkillIds = thread?.skillIds ?? [] }
        if let i = localSkillIds.firstIndex(of: id) { localSkillIds.remove(at: i) } else { localSkillIds.append(id) }
        let ids = localSkillIds
        guard await ensureCreated(), let api = self.api else { return }
        do {
            try await api.updateThread(threadId, fields: ["skillIds": .array(ids.map { .string($0) })])
            thread?.skillIds = ids
        } catch {
            Log.chat.error("skills: update failed: \(error.localizedDescription)")
        }
    }

    // MARK: Compaction

    enum Compaction: Equatable {
        case running
        case done(savedTokens: Int)
        case nothing
        case failed(String)
    }
    /// What `/compact` is doing, for the composer's status line; clears
    /// itself a few seconds after finishing.
    private(set) var compaction: Compaction?
    private var compactionClear: Task<Void, Never>?
    /// Dividers in view when the running compaction began; see `CompactionHeal`.
    private var compactionBaseline: Set<String>?

    /// `/compact`: fold older turns into a summary on the Mac.
    func compact() async {
        guard draftId == nil || thread != nil, let api = self.api else {
            setCompaction(.nothing)
            return
        }
        guard messages.count > 1 else {
            setCompaction(.nothing)
            return
        }
        setCompaction(.running)
        do {
            let r = try await api.compactThread(threadId, model: thread?.model ?? app.selectedModel)
            if r.success {
                setCompaction(.done(savedTokens: r.savedTokens))
            } else if r.code == "nothing_to_compact" {
                setCompaction(.nothing)
            } else {
                setCompaction(.failed(r.error ?? String(localized: "Couldn't compact")))
            }
        } catch {
            // The request can outlive the tunnel's timeout while the Mac is
            // still summarising; the socket's context_compacted then settles it.
            if compaction == .running, (error as? URLError)?.code == .timedOut { return }
            setCompaction(.failed(error.localizedDescription))
        }
        load()
    }

    private func setCompaction(_ c: Compaction?) {
        if c == .running {
            if compaction != .running { compactionBaseline = loaded ? CompactionHeal.indicatorIds(messages) : nil }
        } else {
            compactionBaseline = nil
        }
        compaction = c
        compactionClear?.cancel()
        guard c != nil, c != .running else { return }
        compactionClear = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            self?.compaction = nil
        }
    }

    enum PluginNotice: Equatable {
        case running(String)
        case done(String)
        case failed(String)
    }
    /// Status strip for a plugin's command picked from `/`; clears itself a few seconds after it ends.
    private(set) var pluginNotice: PluginNotice?
    private var pluginClear: Task<Void, Never>?

    func runPluginCommand(_ command: PluginCommandInfo) async {
        guard let api = self.api else {
            setPluginNotice(.failed(RelayError.notConnected.localizedDescription))
            return
        }
        setPluginNotice(.running(command.name))
        do {
            try await api.runPluginCommand(command.id)
            setPluginNotice(.done(command.name))
        } catch {
            // One that asks something on the computer waits for its answer
            // there, longer than the request does: it has not failed.
            if case RelayError.timeout = error { setPluginNotice(nil); return }
            if (error as? URLError)?.code == .timedOut { setPluginNotice(nil); return }
            setPluginNotice(.failed("\(command.name): \(error.localizedDescription)"))
        }
    }

    private func setPluginNotice(_ n: PluginNotice?) {
        pluginNotice = n
        pluginClear?.cancel()
        guard let n else { return }
        if case .running = n { return }
        pluginClear = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            self?.pluginNotice = nil
        }
    }

    enum DedupeNotice: Equatable {
        case running
        case removed(Int)
        case none
        case failed(String)
    }
    /// Status strip for "Remove Duplicate Replies"; clears itself a few seconds after finishing.
    private(set) var dedupeNotice: DedupeNotice?
    private var dedupeClear: Task<Void, Never>?

    func dedupeReplies(messageId: String? = nil) async {
        guard draftId == nil || thread != nil, let api = self.api else {
            setDedupeNotice(.none)
            return
        }
        guard !isGenerating else { return }
        setDedupeNotice(.running)
        do {
            let r = try await api.dedupeReplies(threadId, messageId: messageId)
            if r.removed > 0 {
                setDedupeNotice(.removed(r.removed))
                await fetch()
            } else {
                setDedupeNotice(.none)
            }
        } catch {
            setDedupeNotice(.failed(error.localizedDescription))
        }
    }

    private func setDedupeNotice(_ n: DedupeNotice?) {
        dedupeNotice = n
        dedupeClear?.cancel()
        guard n != nil, n != .running else { return }
        dedupeClear = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            self?.dedupeNotice = nil
        }
    }

    /// The strip waits on a one-shot `context_compacted`; a socket that was
    /// down when it fired never delivers it. A divider that was not there
    /// when the compaction began means it finished.
    private func healCompaction() {
        guard compaction == .running,
              let done = CompactionHeal.finishedBy(baseline: compactionBaseline, messages: messages) else { return }
        Log.chat.info("compaction \(self.threadId): divider \(done.id) arrived without context_compacted; clearing")
        setCompaction(.done(savedTokens: CompactionHeal.savedTokens(done)))
    }

    /// This page opened on a chat already compacting: the start event went
    /// by before it.
    func joinCompaction() {
        if compaction == nil { setCompaction(.running) }
    }

    /// The server's connect-time `generating_snapshot`, which lists the
    /// threads still compacting.
    /// It also lists the threads generating right now: the one-shot
    /// `thread_generating:false` of a turn that ended while the link was
    /// down is gone for good, and without this the page kept its stop
    /// button and "Thinking…" after the reconnect (X: NobodyOrc).
    func applyGeneratingSnapshot(_ data: JSONValue) {
        if let ids = data["ids"]?.array {
            let on = ids.contains { $0.string == threadId }
            if on {
                isGenerating = true
            } else if isGenerating {
                if ownSendInFlight {
                    Log.chat.info("snapshot says \(self.threadId) idle; keeping generating for a send in flight")
                } else {
                    Log.chat.info("snapshot says \(self.threadId) idle; ending the turn missed while the link was down")
                    endTurnFromSync()
                }
            } else {
                retryStatus = nil
            }
        }
        guard let compacting = CompactionHeal.snapshotSaysCompacting(data, threadId: threadId) else { return }
        if compacting {
            if compaction != .running { setCompaction(.running) }
        } else if compaction == .running {
            Log.chat.info("compaction \(self.threadId): snapshot says idle; clearing")
            setCompaction(nil)
        }
    }

    /// A send this page made that the Mac has not echoed yet: its turn may
    /// not have begun on the Mac, so "idle" from the Mac is not news.
    private var ownSendInFlight: Bool { sendsInFlight > 0 || !unacked.isEmpty }
    private var sendsInFlight = 0

    /// The Mac's state says the turn is over, though its end never reached
    /// this page: settle the streaming rows as `thread_generating:false`
    /// does. A sync, not a turn transition (postmortem 012): no
    /// `turnEndTick`, which is for the live end of a turn.
    private func endTurnFromSync() {
        flushPendingDeltas(structural: true)
        isGenerating = false
        retryStatus = nil
        for id in accumulators.keys { finalizeStreaming(id) }
        earlyDeltas.removeAll()
        gapResyncTask?.cancel()
        gapResyncTask = nil
        gapResync.resetAll()
        scheduleCacheSave()
        drainQueue()
    }

    private func scheduleGapResync(id: String) {
        if let acc = accumulators[id], acc.isStalled, gapResync.due(id) {
            gapResyncTask?.cancel()
            gapResyncTask = nil
            Log.chat.info("delta gap for …\(id.suffix(6)): resync (#\(self.gapResync.count(id)))")
            resync()
            return
        }
        if (earlyDeltas[id]?.count ?? 0) >= 20, gapResync.due(id) {
            gapResyncTask?.cancel()
            gapResyncTask = nil
            Log.chat.info("deltas for unseen …\(id.suffix(6)): resync (#\(self.gapResync.count(id)))")
            resync()
            return
        }
        guard gapResyncTask == nil else { return }
        gapResyncTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: GapResync.debounceNs)
            guard let self, !Task.isCancelled else { return }
            self.gapResyncTask = nil
            let stalledIds = self.accumulators.compactMap { $0.value.hasGap ? $0.key : nil }
            let orphanIds = self.earlyDeltas.compactMap { !$0.value.isEmpty ? $0.key : nil }
            guard let target = (stalledIds + orphanIds).first(where: { self.gapResync.due($0) }) else { return }
            Log.chat.info("delta gap timer for …\(target.suffix(6)): resync (#\(self.gapResync.count(target)))")
            self.resync()
        }
    }

    /// A "reply finished" notification for this thread arrived at `at`.
    /// The link that should have said so may be down or not yet redialled
    /// (the page then sat on "Thinking…" under "Connection lost"): unless
    /// this page saw a turn start after it, the turn is over. The reply
    /// itself comes with the fetch.
    func replyFinished(at: Date) {
        guard isGenerating, !ownSendInFlight, (generatingSince ?? .distantPast) < at else { return }
        Log.chat.info("reply-finished notification for \(self.threadId); ending the turn")
        endTurnFromSync()
    }

    func load() {
        loadAskedAt = Date()
        followUp = false
        loadTask?.cancel()
        loadGeneration &+= 1
        let generation = loadGeneration
        loadStartedAt = Date()
        loadTask = Task { [weak self] in
            await self?.fetch()
            guard let self, self.loadGeneration == generation else { return }
            self.loadStartedAt = nil
            if self.followUp {
                self.followUp = false
                self.load()
            }
        }
    }

    /// "What the Mac has now, please" (a redial, a notification, the app
    /// back in front). A fetch already on its way is kept and one more runs
    /// after it, however many times this is asked meanwhile: dropping it
    /// for a new one each time did not stop the Mac answering it, and a
    /// burst of asks became a burst of whole pages over the relay. One
    /// running longer than `staleLoad` is given up on as before.
    func resync() {
        guard let started = loadStartedAt, Date().timeIntervalSince(started) < Self.staleLoad else { return load() }
        loadAskedAt = Date()
        followUp = true
    }
    static let staleLoad: TimeInterval = 10
    @ObservationIgnored private var loadGeneration = 0
    @ObservationIgnored private var loadStartedAt: Date?
    @ObservationIgnored private var followUp = false

    /// When the latest load was asked for.
    private(set) var loadAskedAt: Date?
    /// When the fetch whose answer the page now holds was requested.
    private(set) var freshAt: Date?
    func loadAsked(since: Date) -> Bool { (loadAskedAt ?? .distantPast) >= since }
    /// The page holds the Mac's answer to a fetch requested at or after `since`.
    func isFresh(since: Date?) -> Bool {
        guard let since else { return true }
        return (freshAt ?? .distantPast) >= since
    }

    /// A loaded page whose latest fetch failed: it still shows its rows,
    /// but not what the Mac has now. It used to stay that way until the
    /// socket redialled, so a fetch lost while the link came back (a tap on
    /// a notification) left the reply missing for good.
    private var refreshFailed = false
    private var refreshRetries = 0
    private var refreshRetry: Task<Void, Never>?
    static let refreshRetryLimit = 3

    /// A page that never got its history, got an error instead, or failed
    /// to refresh: the next connection change loads it again without the
    /// reader's help.
    var needsLoad: Bool { draftId == nil && (!loaded || loadError != nil || refreshFailed) }

    private func retryRefresh() {
        guard refreshRetries < Self.refreshRetryLimit else { return }
        refreshRetries += 1
        let delay = Double(1 << refreshRetries)
        refreshRetry?.cancel()
        refreshRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self, self.refreshFailed else { return }
            Log.chat.info("fetch \(self.threadId) retry \(self.refreshRetries)")
            self.load()
        }
    }

    private func takeServerPath(_ serverPath: [String], merged: [String]? = nil) {
        guard !serverPath.isEmpty else { return }
        pathKnown = true
        activePath = merged ?? serverPath
    }

    private func mergeLive(_ m: ChatMessage) {
        let before = messages.count
        ledger.merge(m, into: &messages)
        if messages.count == before + 1, pathKnown {
            messages = ThreadLedger.placedByPath(messages, path: activePath)
        }
    }

    private func fetch() async {
        guard let api = self.api else {
            Log.chat.error("fetch \(self.threadId) skipped: no api")
            return
        }
        let ticket = ledger.beginFetch()
        let requestedAt = ticket.requestedAt
        do {
            let page = try await api.threadPage(threadId, tail: Self.tailPage)
            let t = page.thread
            guard !Task.isCancelled else {
                Log.chat.info("fetch \(self.threadId) cancelled after \(Date().timeIntervalSince(requestedAt).secs)")
                return
            }
            flushPendingDeltas(structural: true)
            // A window covers the end of the path only: the held rows before
            // it come along in front of it, so it never reads as the Mac
            // removing them (merge-only for what it does not cover). Not a
            // cached page's rows: the snapshot replaces those, as before.
            let w = ledger.withHeldPrefix(
                held: loaded ? messages : [],
                window: page.messages,
                offset: page.offset,
                serverPath: t.activePath,
                requestedAt: requestedAt
            )
            let snapshot = w.snapshot
            let earlier = w.earlier
            // Always reconcile against the live list, even on the first load:
            // messages sent or written by the socket while this GET was in
            // flight must never be wiped. Monotonic ticket drops stale
            // out-of-order fetches (e.g. concurrent watchAck / switchVersion).
            guard let applied = ledger.applyFetch(
                ticket: ticket,
                prev: messages,
                snapshot: snapshot,
                snapshotPath: t.activePath,
                livePath: activePath
            ) else {
                Log.chat.info("fetch \(self.threadId) #\(ticket.seq) dropped: a newer fetch already applied (\(Date().timeIntervalSince(requestedAt).secs))")
                return
            }
            let merged = applied.messages
            thread = t
            // The live set only counts while the socket that keeps it is up:
            // a turn that ended while it was down is still in it.
            let serverSays = t.isGenerating || (app.generatingIdsCurrent && app.generatingIds.contains(threadId))
            messages = merged
            earlierCount = earlier
            takeServerPath(t.activePath, merged: applied.activePath)
            let rawById = Dictionary(snapshot.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
            for m in merged where accumulators[m.id] != nil {
                let raw = rawById[m.id]
                let hadGap = accumulators[m.id]?.hasGap == true
                let wm = raw.map(DeltaAccumulator.watermark(of:))
                let hasWatermark = wm?.epoch != nil || (wm?.hasSeq == true)
                if let raw, hadGap || hasWatermark {
                    accumulators[m.id]?.reconcile(snapshot: raw, authoritative: true)
                } else {
                    accumulators[m.id]?.reconcile(snapshot: m, authoritative: ledger.snapshotIsCurrent(m.id, requestedAt: requestedAt))
                }
                if let updated = accumulators[m.id] {
                    replace(updated.message)
                    if updated.hasGap {
                        scheduleGapResync(id: m.id)
                    } else {
                        gapResync.reset(m.id)
                    }
                }
            }
            // Rows streaming in whose message_added was missed: the fetch
            // brought them, with the deltas buffered for them behind.
            for m in merged where accumulators[m.id] == nil {
                guard let early = earlyDeltas.removeValue(forKey: m.id) else { continue }
                let source = rawById[m.id] ?? m
                var acc = DeltaAccumulator(message: source)
                acc.adopt(early, row: source)
                accumulators[m.id] = acc
                replace(acc.message)
                if acc.hasGap {
                    scheduleGapResync(id: m.id)
                } else {
                    gapResync.reset(m.id)
                }
            }
            if let changed = generatingChangedAt, changed > requestedAt {
                // A live event (or a send) moved the flag while this was in flight.
            } else if serverSays {
                isGenerating = true
            } else if isGenerating && !ownSendInFlight {
                endTurnFromSync()
            }
            healCompaction()
            Log.chat.info("fetch \(self.threadId) ok: snapshot=\(snapshot.count) merged=\(merged.count) wasLoaded=\(self.loaded) title=\(t.title) \(Date().timeIntervalSince(requestedAt).secs)")
            let firstLoad = !loaded
            loaded = true
            fromCache = false
            loadError = nil
            freshAt = requestedAt
            refreshFailed = false
            refreshRetries = 0
            refreshRetry?.cancel()
            saveCache()
            scheduleToolGroupSummaries()
            if firstLoad { restoreOutbox(snapshot: snapshot) }
            await settleUnacked(snapshot: snapshot, requestedAt: requestedAt)
        } catch {
            // A newer load took over; its answer is the one that counts.
            if Task.isCancelled || error is CancellationError {
                Log.chat.info("fetch \(self.threadId) cancelled after \(Date().timeIntervalSince(requestedAt).secs)")
                return
            }
            Log.chat.error("fetch \(self.threadId) failed: \(error.localizedDescription)")
            if let e = error as? APIError, e.status == 404 {
                // Gone on the Mac: so is the copy.
                app.threadCache?.remove(threadId)
                if fromCache && !hasPendingWork {
                    fromCache = false
                    messages = []
                }
            }
            if !loaded {
                loadError = error.localizedDescription
            } else if (error as? APIError)?.status != 404 {
                refreshFailed = true
                retryRefresh()
            }
        }
    }

    /// Asks the Mac for every message sent on the path while part of it is
    /// not held: on opening, and again when a new one comes in.
    func fetchTurns() async {
        guard earlierCount > 0, let api else { return }
        let key = messages.last(where: { $0.role == .user })?.id ?? ""
        guard key != turnsKey else { return }
        do {
            let turns = try await api.threadTurns(threadId)
            guard !Task.isCancelled else { return }
            allTurns = turns
            turnsKey = key
        } catch {
            Log.chat.error("turns \(self.threadId) failed: \(error.localizedDescription)")
        }
    }

    /// Fetch the page before the first message held and put it above.
    /// Returns how many rows came in. Adding only: nothing held changes.
    @discardableResult
    func loadEarlier() async -> Int {
        guard earlierCount > 0, !loadingEarlier, let api, let anchor = messages.first?.id else { return 0 }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page = try await api.threadPage(threadId, before: anchor, limit: Self.earlierPage)
            // The list changed under the request: the reader asks again.
            guard messages.first?.id == anchor, let offset = page.offset else { return 0 }
            let held = Set(messages.map(\.id))
            let add = page.messages.filter { !held.contains($0.id) && !ledger.isTombstoned($0.id) }
            messages = add + messages
            prependedCount += add.count
            earlierCount = offset
            scheduleToolGroupSummaries()
            Log.chat.info("earlier \(self.threadId): +\(add.count), \(offset) still on the Mac")
            return add.count
        } catch {
            Log.chat.error("earlier \(self.threadId) failed: \(error.localizedDescription)")
            // The anchor left the path (a retry or an edit): the tail again.
            if let e = error as? APIError, e.status == 409 { load() }
            return 0
        }
    }

    // MARK: Sending

    /// `attempt` counts automatic resends of the same message (see
    /// `settleUnacked`); a send by the reader starts at zero.
    /// `voice`: the text was spoken, and this is its recording (a file on
    /// the phone until uploaded here, or the Mac's clip on a resend).
    /// `resendOf`: the optimistic id of the bubble this sends again. A resend
    /// keeps it, so the Mac, which takes a send once per id, drops a copy it
    /// already has instead of running it again (Discord: pseudoyu).
    func send(text: String, files: [(mediaType: String, dataURL: String, filename: String)], attempt: Int = 0, replyTo: ReplyTo? = nil, voice: VoiceNote? = nil, resendOf: String? = nil) async {
        let t0 = Date()
        sendsInFlight += 1
        defer { sendsInFlight -= 1 }
        let replacing = editing?.id
        // An edit is text: the old recording no longer says what it says.
        var voice = replacing == nil ? voice : nil
        // An edit keeps the reply the original message carried.
        let replyTo = replacing == nil ? replyTo : (replyTo ?? editing?.replyTo)
        editing = nil
        // The bubble lands the moment the reader sends, before the server
        // row exists or the frame is on the wire: a slow tunnel must never
        // make a sent message look lost (the composer has already cleared).
        // An edit lands as a sibling of the old message: the server's
        // message_added truncates the old tail through the ledger, so no
        // optimistic row is needed (and one would double up the slot).
        let optimisticId = replacing == nil ? (resendOf ?? "optimistic-\(Int(Date().timeIntervalSince1970 * 1000))") : nil
        // Sent while a reply is streaming: it joins that turn at the next
        // step (as on the Mac) rather than waiting or racing a second turn.
        // An edit branches the tree, so it is never a steer. Nor is a bot
        // room's message: its members think at once, there is no one turn
        // to join, and every one of them reads it.
        let roomBusy = isGenerating && app.bots.room(for: threadId) != nil
        let steer = isGenerating && replacing == nil && !roomBusy
        // A new turn: whatever held the queue was about the one before.
        if !steer { holdQueue = false }
        if let optimisticId {
            ledger.merge(ChatMessage(optimisticId: optimisticId, threadId: threadId, text: text, files: files, replyTo: replyTo, voice: voice), into: &messages)
            // The composer's words fly into this bubble (SendFlight); it is
            // hidden from the frame it is added in until they land.
            flight.claim(optimisticId, text: text)
            // On disk from this moment, not only once the chat row exists
            // and the photos are up: on a weak network those can take long
            // enough for the app to be closed or killed, and the words lived
            // only in memory (Discord: pancras.lu.xox). The entry follows
            // the chat to its id once a draft is created.
            SendOutbox.put(threadId, id: optimisticId, text: text, voice: voice, mac: mac)
        } else {
            flight.land()
        }
        stoppedUnprocessedSteerCount = 0
        isGenerating = true
        lastError = nil
        pendingSend = nil
        sendTick &+= 1
        Log.chat.info("send: optimistic \(optimisticId ?? "none (edit)") messages=\(messages.count)")
        #if DEBUG
        if devTurn { devPlayTurn(); return }
        #endif
        // Whatever fails below, the bubble stays and Retry resends it: a
        // message the reader typed is never silently thrown away.
        func fail(_ reason: String) {
            pendingSend = optimisticId.map { PendingSend(optimisticId: $0, text: text, files: files, attempt: attempt, replyTo: replyTo, voice: voice) }
            // An edit has no bubble of its own: its words go back into the
            // field, still as the edit, instead of being gone.
            if let replacing, editing == nil {
                editing = EditTarget(id: replacing, text: text, replyTo: replyTo)
            }
            // A failed steer leaves the running reply running, as a failed
            // send leaves a room's members thinking.
            if !steer, !roomBusy { isGenerating = false }
            lastError = reason
        }
        guard await ensureCreated() else {
            Log.chat.error("send: thread creation failed after \(Date().timeIntervalSince(t0).secs): \(self.lastError ?? "")")
            fail(lastError ?? String(localized: "Couldn't create the chat"))
            return
        }
        Log.chat.info("send: thread ready after \(Date().timeIntervalSince(t0).secs)")
        // Attachments go up over HTTP first; the message then only names them.
        let sent: [(mediaType: String, dataURL: String, filename: String)]
        do {
            sent = try await uploadInlineFiles(files)
        } catch {
            Log.chat.error("send: attachment upload failed after \(Date().timeIntervalSince(t0).secs): \(error.localizedDescription)")
            fail(String(localized: "Couldn't send the attachment to your computer: \(error.localizedDescription)"))
            return
        }
        // The recording goes up the same way; the message then names the clip.
        if let v = voice, v.localFile != nil {
            do {
                voice = try await uploadVoice(v)
            } catch let e as APIError where e.status == 404 {
                // A Mac from before voice messages: the words still go.
                Log.chat.error("send: Mac has no voice-note endpoint; sending the transcript only")
                voice = nil
                if let optimisticId, messages.contains(where: { $0.id == optimisticId }) {
                    ledger.merge(ChatMessage(optimisticId: optimisticId, threadId: threadId, text: text, files: files, replyTo: replyTo), into: &messages)
                }
            } catch {
                Log.chat.error("send: voice upload failed after \(Date().timeIntervalSince(t0).secs): \(error.localizedDescription)")
                fail(String(localized: "Couldn't send the voice message to your computer: \(error.localizedDescription)"))
                return
            }
        }
        // From here the text is kept on disk until the Mac acknowledges it.
        if let optimisticId { SendOutbox.put(threadId, id: optimisticId, text: text, voice: voice, mac: mac) }
        guard let socket = self.socket else {
            Log.chat.error("send: no thread socket")
            fail(RelayError.notConnected.localizedDescription)
            return
        }
        let model = thread?.model ?? app.selectedModel
        let info = app.models.first(where: { $0.id == model })
        let effort = info?.reasoning == true ? (thread?.reasoningEffort ?? app.reasoningEffort) : nil
        let fast = info?.fast == true ? (thread?.fastMode ?? app.fastMode) : nil
        do {
            let session = try await socket.generate(.init(threadId: threadId, model: model, text: text, files: sent, optimisticId: optimisticId, replaceMessageId: replacing, reasoningEffort: effort, fastMode: fast, steer: steer, replyTo: replyTo, voice: voice))
            Log.chat.info("send: \(steer ? "steer_generation" : "generate_response") sent after \(Date().timeIntervalSince(t0).secs)")
            // Written is not delivered: a frame put on a tunnel that dies
            // a moment later reaches nobody. The send stays pending until
            // the Mac echoes it back (message_added with our optimistic id)
            // or a resync proves it landed; otherwise it is sent again.
            if let optimisticId {
                unacked[optimisticId] = PendingSend(optimisticId: optimisticId, text: text, files: sent, attempt: attempt, replyTo: replyTo, voice: voice,
                                                    sentOn: SentOn(socket: ObjectIdentifier(socket), session: session, at: Date()))
                watchAck(optimisticId)
            }
        } catch {
            Log.chat.error("send: \(steer ? "steer_generation" : "generate_response") failed after \(Date().timeIntervalSince(t0).secs): \(error.localizedDescription)")
            fail(error.localizedDescription)
        }
    }

    /// A message whose send did not reach the Mac (row creation, socket
    /// gap, tunnel error); its bubble stays and Retry sends it again.
    private struct PendingSend {
        let optimisticId: String
        let text: String
        let files: [(mediaType: String, dataURL: String, filename: String)]
        var attempt = 0
        var replyTo: ReplyTo?
        var voice: VoiceNote?
        /// Where and when its frame was written (unacknowledged sends).
        var sentOn: SentOn?
        /// Snapshots taken since that still lacked it, the link up throughout.
        var checks = 0
    }

    private struct SentOn {
        let socket: ObjectIdentifier
        let session: Int
        let at: Date
    }

    /// Upload a recording; the clip as the Mac names it. Its bytes are
    /// already on the phone, so its bubble plays without a fetch.
    private func uploadVoice(_ v: VoiceNote) async throws -> VoiceNote {
        guard let api = self.api else { throw RelayError.notConnected }
        guard let file = v.localFile, let data = try? Data(contentsOf: file), !data.isEmpty else {
            throw APIError(status: 0, message: String(localized: "The recording is gone"))
        }
        let t0 = Date()
        var attempt = 0
        while true {
            do {
                let up = try await api.uploadVoiceNote(data, mediaType: v.mediaType)
                Log.chat.info("send: uploaded voice \(data.count)B in \(Date().timeIntervalSince(t0).secs)")
                VoiceNoteFiles.seed(up.url, mediaType: up.mediaType, from: file)
                return VoiceNote(url: up.url, mediaType: up.mediaType, durationMs: v.durationMs, waveform: v.waveform)
            } catch where attempt < Self.uploadRetryDelays.count && Self.isTunnelDrop(error) {
                Log.chat.error("send: voice upload hit a dropped tunnel (\(error.localizedDescription)); retrying")
                try await Task.sleep(for: Self.uploadRetryDelays[attempt])
                attempt += 1
            }
        }
    }
    /// A photo inlined as a data URL rode inside the generate frame: a
    /// multi-megabyte frame "sent" once buffered, so the 15s ack check fired
    /// while it was still draining up a slow link, found no row and resent
    /// the photo, until the cap gave up with "didn't reach your Mac" (Discord
    /// report: every photo failed, text fine). Uploading first gives a real
    /// receipt (the Mac's reply) and leaves a frame that is a few hundred
    /// bytes; a resend reuses the uploaded URL. A Mac too old for the
    /// endpoint (404) still gets it inline when it fits in one frame.
    private func uploadInlineFiles(_ files: [(mediaType: String, dataURL: String, filename: String)]) async throws -> [(mediaType: String, dataURL: String, filename: String)] {
        guard files.contains(where: { $0.dataURL.hasPrefix("data:") }) else { return files }
        guard let api = self.api else { throw RelayError.notConnected }
        var out = files
        for (i, f) in files.enumerated() where f.dataURL.hasPrefix("data:") {
            let data = try await api.imageData(url: f.dataURL)
            let t0 = Date()
            var attempt = 0
            while true {
                do {
                    out[i].dataURL = f.dataURL.hasPrefix("data:image/")
                        ? try await api.uploadImage(data, mediaType: f.mediaType).url
                        : try await api.uploadFile(data, mediaType: f.mediaType, filename: f.filename, threadId: threadId)
                    Log.chat.info("send: uploaded \(f.filename) \(data.count)B in \(Date().timeIntervalSince(t0).secs)")
                } catch let e as APIError where e.status == 404 {
                    Log.chat.error("send: Mac has no upload endpoint; sending \(f.filename) inline")
                } catch where attempt < Self.uploadRetryDelays.count && Self.isTunnelDrop(error) {
                    // The tunnel often dies while the camera is up (the app
                    // is backgrounded); a second copy does no harm, so
                    // ride a fresh tunnel instead of failing the send.
                    Log.chat.error("send: upload of \(f.filename) hit a dropped tunnel (\(error.localizedDescription)); retrying")
                    try await Task.sleep(for: Self.uploadRetryDelays[attempt])
                    attempt += 1
                    continue
                }
                break
            }
        }
        return out
    }

    private static let uploadRetryDelays: [Duration] = [.milliseconds(500), .seconds(2)]

    private static func isTunnelDrop(_ error: Error) -> Bool {
        if error is URLError { return true }
        guard let e = error as? RelayError else { return false }
        switch e {
        case .notConnected, .timeout, .closed: return true
        default: return false
        }
    }

    /// Automatic resends per message before the bubble waits for Retry.
    /// Unbounded, a send that kills the tunnel (a photo on a slow uplink)
    /// resent itself forever while the app showed "reconnecting".
    private static let maxAutoResends = 2
    private var pendingSend: PendingSend?
    /// Sends whose frame was written but not yet echoed by the Mac.
    private var unacked: [String: PendingSend] = [:]
    private var ackWatches: [String: Task<Void, Never>] = [:]

    /// True while this thread still has work the reader expects to land.
    var hasPendingWork: Bool { isGenerating || !unacked.isEmpty || pendingSend != nil }

    private func acknowledge(_ optimisticId: String) {
        SendOutbox.remove(threadId, id: optimisticId, mac: mac)
        guard unacked.removeValue(forKey: optimisticId) != nil else { return }
        ackWatches.removeValue(forKey: optimisticId)?.cancel()
        Log.chat.info("send acknowledged \(optimisticId)")
    }

    /// If the echo has not arrived after a healthy interval, ask the Mac
    /// directly; the fetch either proves the row exists or resends.
    private func watchAck(_ optimisticId: String, after: TimeInterval = SendSettle.watch) {
        ackWatches[optimisticId]?.cancel()
        ackWatches[optimisticId] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(after))
            guard !Task.isCancelled, let self, self.unacked[optimisticId] != nil else { return }
            Log.chat.error("send \(optimisticId) unacknowledged after \(after.secs); verifying")
            await self.fetch()
        }
    }

    /// A message sent before the app was closed (or killed while the link
    /// was down) that the Mac never got comes back as an unsent bubble with
    /// Retry. It is not sent again by itself: hours later the reader may no
    /// longer want it, and the latest one is what Retry resends.
    private func restoreOutbox(snapshot: [ChatMessage]) {
        let landed = Set(snapshot.compactMap(\.metadata.optimisticId))
        for e in SendOutbox.entries(threadId, mac: mac) {
            if landed.contains(e.id) {
                SendOutbox.remove(threadId, id: e.id, mac: mac)
                continue
            }
            guard unacked[e.id] == nil, pendingSend?.optimisticId != e.id,
                  !messages.contains(where: { $0.id == e.id }) else { continue }
            Log.chat.error("send \(e.id) restored from the outbox: never reached the Mac")
            // A recording the system has since cleared goes as words only.
            let voice = e.voice?.relocated()
            ledger.merge(ChatMessage(optimisticId: e.id, threadId: threadId, text: e.text, files: [], voice: voice), into: &messages)
            pendingSend = PendingSend(optimisticId: e.id, text: e.text, files: [], attempt: Self.maxAutoResends, voice: voice)
            lastError = String(localized: "Your message didn't reach your computer.")
        }
    }

    /// After a snapshot: a pending send the Mac does not have is sent again
    /// (its bubble moves to the end, as a fresh send would) only when the
    /// snapshot proves it lost (`SendSettle`). A snapshot requested before
    /// the Mac could have stored it proves nothing, nor does one while the
    /// link the frame went out on is still up. Resending on those sent one
    /// message twice right after the app came back to the foreground: the
    /// resync the reconnect started was answered without the row the Mac
    /// was still storing, and the copy reached the Mac 2 s after the first
    /// (Discord: pseudoyu).
    private func settleUnacked(snapshot: [ChatMessage], requestedAt: Date) async {
        guard !unacked.isEmpty else { return }
        let landed = Set(snapshot.compactMap(\.metadata.optimisticId))
        let ids = Array(unacked.keys)
        for id in ids {
            guard let p = unacked[id] else { continue }
            if landed.contains(id) || !messages.contains(where: { $0.id == id && $0.isOptimistic }) {
                acknowledge(id)
                continue
            }
            var linkUp = false
            if let on = p.sentOn, let socket, ObjectIdentifier(socket) == on.socket {
                linkUp = await socket.carries(on.session)
            }
            switch SendSettle.decide(writtenAt: p.sentOn?.at ?? .distantPast, requestedAt: requestedAt, now: Date(), linkUp: linkUp, checks: p.checks) {
            case .keep:
                continue
            case .recheck(let after):
                if linkUp { unacked[id]?.checks += 1 }
                Log.chat.info("send \(id) not in a snapshot \(linkUp ? "its link outlived" : "too early to prove it lost"); checking again in \(after.secs)")
                watchAck(id, after: after)
                continue
            case .stopWatching:
                Log.chat.info("send \(id) went out on a link that stayed up; waiting for its echo")
                ackWatches.removeValue(forKey: id)?.cancel()
                continue
            case .resend:
                break
            }
            // The snapshot may have waited on a slow link while the echo came.
            guard unacked[id] != nil else { continue }
            unacked[id] = nil
            ackWatches.removeValue(forKey: id)?.cancel()
            guard p.attempt < Self.maxAutoResends else {
                Log.chat.error("send \(id) never reached the Mac after \(p.attempt) resends; waiting for Retry")
                pendingSend = p
                isGenerating = false
                lastError = String(localized: "Your message didn't reach your computer.")
                continue
            }
            Log.chat.error("send \(id) never reached the Mac; resending")
            messages.removeAll { $0.id == id }
            SendOutbox.remove(threadId, id: id, mac: mac)
            await send(text: p.text, files: p.files, attempt: p.attempt + 1, replyTo: p.replyTo, voice: p.voice, resendOf: id)
        }
    }

    func retry(assistantMessageId: String) async {
        guard let socket = self.socket else { return }
        stoppedUnprocessedSteerCount = 0
        isGenerating = true
        lastError = nil
        try? await socket.generate(.init(threadId: threadId, model: thread?.model ?? app.selectedModel, text: nil, retryOfMessageId: assistantMessageId))
    }
    /// A new chat from this one up to `messageId`, opened over this one so
    /// Back returns here, as desktop's Branch does (Discord: Taichi94).
    /// A Branch on its way: a second tap waits for it instead of making a
    /// second copy (Discord: Taichi94).
    private(set) var branching = false

    func branch(at messageId: String) async {
        guard let api, !branching else { return }
        branching = true
        defer { branching = false }
        do {
            let t = try await api.branchThread(threadId, at: messageId)
            Haptics.impact(.light)
            app.open(threadId: t.id, push: true)
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Regenerate the reply to a user message: its next assistant turn on
    /// the visible path, or a fresh one if it has none yet.
    func retry(afterUserMessageId id: String) async {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        if let next = messages[(i + 1)...].first(where: { $0.role == .assistant && !$0.isOptimistic }) {
            await retry(assistantMessageId: next.id)
        } else {
            await retryLast()
        }
    }

    /// The bubble of a send that never reached the Mac and waits for
    /// Retry; Edit and Delete also apply to it.
    var unsentId: String? { pendingSend?.optimisticId }

    /// What an unsent message's Edit hands back to the composer. The token
    /// lets the same words come back twice.
    struct Refill: Equatable {
        let text: String
        let files: [ComposerFile]
        let token: Int
    }
    struct ComposerFile: Equatable { let mediaType: String; let dataURL: String; let filename: String }
    private(set) var refill: Refill?

    /// The unsent message goes back into the composer, to change before
    /// sending it again; its bubble goes. A spoken one comes back as words.
    func editUnsent() {
        guard let p = pendingSend else { return }
        discardUnsent()
        if let reply = p.replyTo { replying = reply }
        refill = Refill(text: p.text, files: p.files.map { ComposerFile(mediaType: $0.mediaType, dataURL: $0.dataURL, filename: $0.filename) },
                        token: (refill?.token ?? 0) &+ 1)
    }

    /// Drop the unsent message. It never reached the Mac, so there is
    /// nothing to delete there: the bubble and the outbox copy go.
    func discardUnsent() {
        guard let p = pendingSend else { return }
        pendingSend = nil
        lastError = nil
        ledger.addTombstone(p.optimisticId)
        messages.removeAll { $0.id == p.optimisticId }
        SendOutbox.remove(threadId, id: p.optimisticId, mac: mac)
    }

    func retryLast() async {
        stoppedUnprocessedSteerCount = 0
        lastError = nil
        if let p = pendingSend {
            pendingSend = nil
            messages.removeAll { $0.id == p.optimisticId }
            SendOutbox.remove(threadId, id: p.optimisticId, mac: mac)
            await send(text: p.text, files: p.files, replyTo: p.replyTo, voice: p.voice, resendOf: p.optimisticId)
            return
        }
        if draftId != nil, thread == nil { _ = await ensureCreated(); return }
        let settled = messages.filter { !$0.isOptimistic && ($0.role == .user || $0.role == .assistant) }
        // A turn that failed before writing its reply leaves the thread on
        // the user's message. Retrying "the last assistant" then retried the
        // reply before it: the Mac cut the history back to that older turn
        // (DeepSeek refused it, "reasoning_text … must be passed back"), and
        // a success would have replaced that reply and taken the user's
        // message off the path. Reply to the user's message instead.
        if settled.last?.role == .user {
            await regenerateFromEnd()
        } else if let last = settled.last {
            await retry(assistantMessageId: last.id)
        }
    }

    /// A new reply to the user message the thread ends on.
    func regenerateFromEnd() async {
        guard let socket = self.socket else { return }
        stoppedUnprocessedSteerCount = 0
        isGenerating = true
        lastError = nil
        try? await socket.generate(.init(threadId: threadId, model: thread?.model ?? app.selectedModel, text: nil, regenerate: true))
    }

    func dismissStoppedSteerNotice() {
        stoppedUnprocessedSteerCount = 0
    }

    // MARK: Versions

    func beginEdit(_ m: ChatMessage) {
        replying = nil
        editing = EditTarget(id: m.id, text: m.plainText, replyTo: m.metadata.replyTo)
    }

    func cancelEdit() { editing = nil }

    // MARK: Replies

    /// Reply to `m`, whose visible text is `text`. Not while an edit is in
    /// the field: the edit owns it (and keeps its own reply).
    func beginReply(_ m: ChatMessage, text: String) {
        guard editing == nil, let reply = ReplyTo(replyingTo: m, text: text) else { return }
        replying = reply
        replyFocusToken &+= 1
    }

    /// Quote a passage the reader selected in `m`, whose text as shown
    /// is `shown`: a reply to `m` with that passage as its excerpt, plus a
    /// cite carrying the passage and a little of its context, taken where
    /// it was selected (`at`, UTF-16 in `shown`).
    func beginQuote(_ m: ChatMessage, text: String, shown: String, at selected: NSRange? = nil) {
        guard editing == nil, var reply = ReplyTo(replyingTo: m, text: text) else { return }
        reply.cite = Cite(quoting: text, in: shown, selected: selected, messageId: m.id, threadId: m.threadId)
        replying = reply
        replyFocusToken &+= 1
    }

    func cancelReply() { replying = nil }

    // MARK: Deleting

    /// Delete one message, as the Mac's message menu does. Removed from the
    /// list only once the Mac has it gone: a tombstone then keeps a stale
    /// snapshot from bringing it back (the `message_deleted` broadcast that
    /// follows finds it already removed). Returns why it failed, for the
    /// row to say: the chat's error row offers Retry, which means resend.
    func delete(_ m: ChatMessage) async -> String? {
        guard !m.isOptimistic else { return nil }
        guard let api = self.api else { return RelayError.notConnected.localizedDescription }
        do {
            try await api.deleteMessage(m.id)
        } catch {
            return error.localizedDescription
        }
        ledger.addTombstone(m.id)
        messages.removeAll { $0.id == m.id }
        accumulators[m.id] = nil
        if replying?.messageId == m.id { replying = nil }
        if editing?.id == m.id { editing = nil }
        return nil
    }

    /// The reply for the message being sent now, cleared from the composer.
    func takeReply() -> ReplyTo? {
        defer { replying = nil }
        return replying
    }

    /// Whether the message a quote points at is in the list (else the quote
    /// is inert: compacted away, on another branch, or not loaded).
    func isListed(_ messageId: String) -> Bool { messages.contains { $0.id == messageId } }

    /// An older message brought into the list a page at a time (at most
    /// `pages`), then gone to: the Today page's rows open the message a run
    /// left in the conversation, which may be days back. False when it
    /// isn't there (another branch, compacted away, too far back).
    @discardableResult
    func reveal(_ messageId: String, pages: Int = 15, top: Bool = false) async -> Bool {
        for _ in 0..<50 where !loaded { try? await Task.sleep(for: .milliseconds(100)) }
        var left = pages
        while !isListed(messageId), earlierCount > 0, left > 0 {
            left -= 1
            if loadingEarlier {
                try? await Task.sleep(for: .milliseconds(150))
                continue
            }
            await loadEarlier()
        }
        guard isListed(messageId) else { return false }
        jump(to: messageId, top: top)
        return true
    }

    func jump(to messageId: String, cite: Cite? = nil, top: Bool = false) {
        guard isListed(messageId) else { return }
        jumpRequest = JumpRequest(messageId: messageId, token: (jumpRequest?.token ?? 0) &+ 1, cite: cite, top: top)
    }

    /// Step to a sibling version (retry or edit) of a message. The server
    /// swaps the tail of the active path and the refetch settles the list
    /// through the ledger, so live writes are never clobbered.
    func switchVersion(_ messageId: String, direction: String) async {
        guard let api = self.api else { return }
        do {
            takeServerPath(try await api.switchVersion(messageId: messageId, direction: direction))
            await fetch()
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Put an emoji on a message, or take it back off. The list changes here
    /// first; the Mac's answer (and its message_updated to every client)
    /// settles it, and a failure puts the old list back.
    func toggleReaction(_ messageId: String, emoji: String) async {
        guard let api = self.api, let current = messages.first(where: { $0.id == messageId }) else { return }
        let before = current.metadata.reactions
        let add = !before.contains { $0.emoji == emoji }
        if add, before.count >= MessageReaction.maxPerMessage { return }
        let next = add
            ? before + [MessageReaction(emoji: emoji, reactedAt: ISO8601DateFormatter().string(from: Date()))]
            : before.filter { $0.emoji != emoji }
        setReactions(next, on: messageId)
        do {
            if let row = try await api.setReaction(messageId: messageId, emoji: emoji, add: add) {
                setReactions(row.metadata.reactions, on: messageId)
            }
        } catch {
            setReactions(before, on: messageId)
            lastError = error.localizedDescription
        }
    }

    /// Create (accept) or dismiss the skill suggested under a reply. The
    /// Mac rewrites the message's extractedSkill and sends the row to every
    /// client as message_updated; until then the answer shows here too.
    /// The error's text, or nil once it is done.
    func answerSkillSuggestion(_ messageId: String, accept: Bool) async -> String? {
        guard let api = self.api else { return RelayError.notConnected.localizedDescription }
        do {
            try await api.answerSkillSuggestion(messageId: messageId, accept: accept)
        } catch {
            return error.localizedDescription
        }
        if let i = messages.firstIndex(where: { $0.id == messageId }),
           var skill = messages[i].metadata.raw["extractedSkill"]?.object {
            if accept { skill["suggested"] = .bool(false) } else { skill["dismissed"] = .bool(true) }
            messages[i].metadata.merge(.object(["extractedSkill": .object(skill)]))
        }
        return nil
    }

    /// The guide under the turn that needed the user's browser, kept here so
    /// it doesn't start over when its row does.
    @ObservationIgnored private(set) var browserGuide: BrowserGuideModel?

    func follow(_ want: BrowserGuide.Want) {
        if let g = browserGuide, g.messageId == want.messageId {
            if g.need != want.need { g.need = want.need }
        } else {
            browserGuide = BrowserGuideModel(want) { [weak self] in self?.api }
        }
    }

    private func setReactions(_ list: [MessageReaction], on messageId: String) {
        guard let i = messages.firstIndex(where: { $0.id == messageId }) else { return }
        messages[i].metadata.merge(.object(["reactions": .array(list.map(\.json))]))
    }

    /// A tool call by id, as the thread has it now: the latest message first,
    /// since a call is never split across messages.
    func part(toolCallId id: String) -> Part? {
        for m in messages.reversed() {
            if let p = m.parts.first(where: { $0.toolCallId == id }) { return p }
        }
        return nil
    }

    private func refreshSubagentCache() {
        var found: [Part] = []
        for m in messages {
            for p in m.parts where SubagentCall.isSubagent(p) {
                found.append(p.withThread(m.threadId))
            }
        }
        let hasAny = !found.isEmpty
        if hasSubagentCalls != hasAny { hasSubagentCalls = hasAny }
        if subagentCalls != found { subagentCalls = found }
    }

    private func flushPendingDeltas(structural: Bool = true) {
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        guard !dirtyStreamingIds.isEmpty else { return }
        let ids = dirtyStreamingIds
        dirtyStreamingIds.removeAll(keepingCapacity: true)
        lastDeltaFlush = ProcessInfo.processInfo.systemUptime
        if !structural {
            suppressSubagentRefresh = true
        }
        defer {
            if !structural {
                suppressSubagentRefresh = false
            }
        }
        for id in ids {
            guard let acc = accumulators[id] else { continue }
            replace(acc.message)
            if !structural {
                recentStreamingIds.insert(id)
            }
        }
        streamTick &+= 1
    }

    func stop() async {
        guard let socket = self.socket else { return }
        // A reply you stopped is not one to follow up on by itself: what
        // waits behind it stays until you send it.
        if !queued.isEmpty { holdQueue = true }
        try? await socket.stopGeneration(threadId: threadId)
        // Liveness: if the stop frame was lost or the server was already idle,
        // reconcile after 4s so the Stop spinner can never wedge permanently.
        stopReconcileTask?.cancel()
        stopReconcileTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(Self.stopReconcileSeconds))
            guard !Task.isCancelled, let self, self.isGenerating else { return }
            self.load()
        }
    }

    private func noteStreamActivity() {
        lastStreamActivityAt = Date()
    }

    private func armStreamLivenessWatchdog() {
        lastStreamActivityAt = Date()
        streamLivenessTask?.cancel()
        streamLivenessTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.streamStallSeconds))
                guard !Task.isCancelled, let self, self.isGenerating else { return }
                let silent = Date().timeIntervalSince(self.lastStreamActivityAt)
                if silent >= Self.streamStallSeconds {
                    self.lastStreamActivityAt = Date()
                    self.load()
                }
            }
        }
    }

    // MARK: Queue

    /// A message held until the running reply ends (long press on Send).
    struct QueuedSend: Identifiable, Equatable {
        let id = UUID()
        let text: String
        let files: [(mediaType: String, dataURL: String, filename: String)]
        static func == (a: Self, b: Self) -> Bool { a.id == b.id }
    }

    /// Messages waiting for the running reply to end, oldest first. Each
    /// goes out as its own turn once the one before it has finished.
    private(set) var queued: [QueuedSend] = []
    /// The reply was stopped by hand: the queue waits for the reader.
    private var holdQueue = false

    func enqueue(text: String, files: [(mediaType: String, dataURL: String, filename: String)]) {
        guard isGenerating else {
            Task { await send(text: text, files: files) }
            return
        }
        queued.append(QueuedSend(text: text, files: files))
    }

    func unqueue(_ id: UUID) {
        queued.removeAll { $0.id == id }
    }

    /// Out of the queue and sent now: into the running reply, if one is.
    func sendQueued(_ id: UUID) async {
        guard let q = queued.first(where: { $0.id == id }) else { return }
        queued.removeAll { $0.id == id }
        await send(text: q.text, files: q.files)
    }

    /// The reply finished on its own: the next message in line goes out.
    private func drainQueue() {
        if holdQueue {
            holdQueue = false
            return
        }
        guard let next = queued.first else { return }
        Task { await sendQueued(next.id) }
    }

    // MARK: Events

    func handle(_ e: ThreadEvent) {
        apply(e)
        healCompaction()
        trace(e)
    }

    /// Deltas seen per message, so the log carries the first and every
    /// 200th instead of all of them.
    private var deltaCounts: [String: Int] = [:]

    /// What the event did to this model, in the connection log: the phone
    /// in the wild reports "no messages", and without this the log proves
    /// the send was acknowledged but nothing about whether the reply's
    /// rows and deltas ever arrived or where they went.
    private func trace(_ e: ThreadEvent) {
        switch e.type {
        case "message_delta":
            let id = e.data["messageId"]?.string ?? "?"
            let n = (deltaCounts[id] ?? 0) + 1
            deltaCounts[id] = n
            if n == 1 || n % 200 == 0 {
                Log.chat.info("delta #\(n) for …\(id.suffix(6)) known=\(messages.contains { $0.id == id }) acc=\(accumulators[id] != nil) early=\(earlyDeltas[id]?.count ?? 0) messages=\(messages.count)")
            }
        case "message_added", "message_updated", "message_sync", "message_streaming":
            let id = e.data["id"]?.string ?? "?"
            let role = e.data["message"]?["role"]?.string ?? "?"
            let parts = e.data["message"]?["parts"]?.array?.count ?? -1
            Log.chat.info("\(e.type) \(role) …\(id.suffix(6)) parts=\(parts) known=\(messages.contains { $0.id == id }) messages=\(messages.count) generating=\(isGenerating)")
        case "thread_generating":
            Log.chat.info("thread_generating \(isGenerating) reason=\(e.data["reason"]?.string ?? "-") messages=\(messages.count)")
        case "generation_completed", "generation_error", "message_deleted", "message_rollback", "thread_messages_reloaded", "thread_updated", "thread_workspace_set", "title_generated":
            Log.chat.info("\(e.type) messages=\(messages.count)\(e.type == "generation_error" ? " error=\(lastError ?? "")" : "")")
        default:
            break
        }
    }

    /// The running turn's output came in; see `MissedTurn`.
    private func noteTurnOutput() {
        guard missedTurn.due(generating: isGenerating) else { return }
        Log.chat.info("output for \(self.threadId) while it says idle; asking the computer")
        resync()
    }

    private func apply(_ e: ThreadEvent) {
        switch e.type {
        case "thread_generating":
            let on = e.data["isGenerating"]?.bool ?? false
            let reason = e.data["reason"]?.string
            if !on {
                flushPendingDeltas(structural: true)
            }
            isGenerating = on
            if on {
                stoppedUnprocessedSteerCount = 0
                retryStatus = nil
                noteStreamActivity()
            }
            if !on && reason != "reset" {
                retryStatus = nil
                for id in accumulators.keys { finalizeStreaming(id) }
                earlyDeltas.removeAll()
                gapResyncTask?.cancel()
                gapResyncTask = nil
                gapResync.resetAll()
                turnEndTick &+= 1
                scheduleCacheSave()
                drainQueue()
            }
        case "generation_retry":
            noteStreamActivity()
            switch RetryStatus.parse(e.data) {
            case .set(let status):
                retryStatus = status
            case .clear:
                retryStatus = nil
            case nil:
                break
            }
        case "message_added":
            flushPendingDeltas(structural: true)
            noteStreamActivity()
            guard let m = ChatMessage(e.data) else {
                Log.chat.error("message_added without a usable payload: \((e.data.object?.keys.sorted() ?? []).joined(separator: ","))")
                break
            }
            if m.role == .assistant, RetryStatus.hasOutputToClear(m.parts) {
                retryStatus = nil
            }
            if let opt = m.metadata.optimisticId { acknowledge(opt) }
            ledger.markLiveWrite(m.id)
            if !activePath.contains(m.id) { activePath.append(m.id) }
            mergeLive(m)
            if m.role == .assistant {
                var acc = DeltaAccumulator(message: m)
                if let early = earlyDeltas.removeValue(forKey: m.id) { _ = acc.apply(early) }
                accumulators[m.id] = acc
                replace(acc.message)
                if acc.hasGap {
                    scheduleGapResync(id: m.id)
                } else {
                    gapResync.reset(m.id)
                }
            }
        case "message_delta":
            noteStreamActivity()
            if retryStatus != nil { retryStatus = nil }
            guard let id = e.data["messageId"]?.string else { break }
            let deltas = (e.data["deltas"]?.array ?? []).compactMap(MessageDelta.init)
            guard !deltas.isEmpty else { break }
            if deltas.contains(where: { MissedTurn.output.contains($0.type) }) { noteTurnOutput() }
            ledger.markLiveWrite(id)
            for d in deltas where d.type == "text_append" {
                if let text = d.json["text"]?.string { speed.note(text) }
            }
            if accumulators[id] == nil {
                if let existing = messages.first(where: { $0.id == id }) {
                    accumulators[id] = DeltaAccumulator(message: existing)
                } else {
                    let cur = earlyDeltas[id]?.count ?? 0
                    let room = DeltaAccumulator.maxPendingDeltas - cur
                    if room > 0 {
                        earlyDeltas[id, default: []].append(contentsOf: deltas.prefix(room))
                    }
                    // A stream sends only deltas: even a short burst for an
                    // unseen row (when message_added was dropped) must trigger
                    // a debounced/backed-off refetch.
                    scheduleGapResync(id: id)
                    break
                }
            }
            let changed = accumulators[id]!.apply(deltas)
            if accumulators[id]!.hasGap {
                scheduleGapResync(id: id)
            } else {
                gapResync.reset(id)
            }
            if changed {
                dirtyStreamingIds.insert(id)
                let isStructural = deltas.contains { Self.structuralDeltaTypes.contains($0.type) }
                let now = ProcessInfo.processInfo.systemUptime
                // StreamPacer: a few redraws a second while the user types
                // or the main thread is loaded, so keys are not kept waiting.
                let interval = StreamPacer.interval
                if isStructural || now - lastDeltaFlush >= interval {
                    flushPendingDeltas(structural: isStructural)
                } else if deltaFlushTask == nil {
                    let wait = max(0.005, interval - (now - lastDeltaFlush))
                    deltaFlushTask = Task { @MainActor [weak self] in
                        try? await Task.sleep(for: .seconds(wait))
                        guard let self, !Task.isCancelled else { return }
                        self.flushPendingDeltas(structural: false)
                    }
                }
            }
        case "message_updated", "message_sync", "message_streaming":
            flushPendingDeltas(structural: true)
            guard let m = ChatMessage(e.data) else { break }
            ledger.markLiveWrite(m.id)
            let hadVoice = messages.first(where: { $0.id == m.id })?.metadata.voice != nil
            if accumulators[m.id] != nil {
                accumulators[m.id]!.reconcile(snapshot: m, authoritative: e.type == "message_sync")
                replace(accumulators[m.id]!.message)
                if accumulators[m.id]!.hasGap {
                    scheduleGapResync(id: m.id)
                } else {
                    gapResync.reset(m.id)
                }
            } else {
                mergeLive(m)
            }
            // A reply's voice lands after the turn has ended; its capsule
            // grows the last row, and a reader following the end stays
            // there instead of the answer sliding under the composer.
            if !hadVoice, m.metadata.voice != nil, messages.last?.id == m.id {
                streamTick &+= 1
            }
        case "message_deleted":
            flushPendingDeltas(structural: true)
            guard let id = e.data["id"]?.string else { break }
            ledger.addTombstone(id)
            messages.removeAll { $0.id == id }
            accumulators[id] = nil
            scheduleCacheSave()
        case "message_rollback":
            flushPendingDeltas(structural: true)
            if e.data["mode"]?.string == "files-and-messages" {
                for id in e.data["deletedMessageIds"]?.array?.compactMap(\.string) ?? [] {
                    ledger.addTombstone(id)
                    messages.removeAll { $0.id == id }
                    accumulators[id] = nil
                }
            }
        case "thread_messages_reloaded":
            load()
        case "thread_updated":
            if let t = ChatThread(e.data) {
                thread = t
                let live = Set(messages.map(\.id))
                takeServerPath(t.activePath, merged: t.activePath + activePath.filter { !t.activePath.contains($0) && live.contains($0) })
            }
        case "thread_workspace_set":
            // A workspace assigned mid-turn (a fresh thread's first turn
            // provisions one). The desktop patches its cached thread from
            // this event too; without it the folder button only appears
            // on the next fetch, i.e. after leaving and re-entering.
            if e.data["id"]?.string == threadId, let ws = e.data["workspaceId"]?.string, !ws.isEmpty {
                thread?.workspaceId = ws
            }
        case "terminal_created", "terminal_closed":
            workspace.handleTerminalEvent(e)
        case "generation_error":
            flushPendingDeltas(structural: true)
            lastError = e.data["error"]?.string
            isGenerating = false
            retryStatus = nil
            for id in accumulators.keys { finalizeStreaming(id) }
            earlyDeltas.removeAll()
            gapResyncTask?.cancel()
            gapResyncTask = nil
            gapResync.resetAll()
            // After a failed reply, what waits is the reader's to send.
            if !queued.isEmpty { holdQueue = true }
        case "generation_stopped":
            flushPendingDeltas(structural: true)
            retryStatus = nil
            let dropped = e.data["unprocessedSteerCount"]?.int ?? 0
            if dropped > 0 { stoppedUnprocessedSteerCount = dropped }
        case "generation_completed":
            flushPendingDeltas(structural: true)
            retryStatus = nil
            if let id = e.data["assistantMessageId"]?.string { finalizeStreaming(id) }
            turnEndTick &+= 1
            scheduleCacheSave()
            scheduleToolGroupSummaries()
        case "tool_group_summary":
            ToolGroupSummaryStore.shared.applyJSON(key: e.data["segmentKey"]?.string, json: e.data["summaries"])
        case "title_generated":
            if let title = e.data["title"]?.string { thread?.title = title }
        case "context_compaction_started":
            noteTurnOutput()
            setCompaction(.running)
        case "context_compacted":
            if e.data["success"]?.bool == true {
                let saved = (e.data["originalTokens"]?.int ?? 0) - (e.data["compactedTokens"]?.int ?? 0)
                setCompaction(.done(savedTokens: max(saved, 0)))
                load()
            } else if compaction == .running {
                setCompaction(.nothing)
            }
        default:
            break
        }
    }

    // MARK: Cache

    /// Only a page that has the Mac's answer writes the copy: a cached page
    /// writing itself back would keep a stale copy alive.
    private func saveCache() {
        guard loaded, draftId == nil || thread != nil, let thread, let cache = app.threadCache else { return }
        cache.save(thread: thread, messages: messages)
    }

    /// After a turn, once the last rows have settled.
    private func scheduleCacheSave() {
        cacheSave?.cancel()
        cacheSave = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            self?.saveCache()
        }
    }

    private func scheduleToolGroupSummaries() {
        guard draftId == nil, let backend = api?.backend else { return }
        let tid = threadId
        let snapshot = messages
        Task {
            await ToolGroupSummaryStore.shared.resolveBiny(backend: backend, threadId: tid, messages: snapshot)
        }
    }

    private func finalizeStreaming(_ id: String) {
        flushPendingDeltas(structural: true)
        dirtyStreamingIds.remove(id)
        guard var acc = accumulators[id] else { return }
        var m = acc.message
        for i in m.parts.indices where m.parts[i].state == "streaming" { m.parts[i].state = "done" }
        acc = DeltaAccumulator(message: m)
        accumulators[id] = nil
        replace(m)
    }

    private func replace(_ m: ChatMessage) {
        // From the end: the message a reply updates is nearly always the last.
        if let i = messages.lastIndex(where: { $0.id == m.id }) {
            var mm = m
            if mm.metadata.slotId == nil { mm.metadata.slotId = messages[i].metadata.slotId }
            messages[i] = mm
        } else {
            ledger.merge(m, into: &messages)
        }
    }
}

private extension TimeInterval {
    var secs: String { String(format: "%.2fs", self) }
}

#if DEBUG
extension ThreadModel {
    /// A fixed conversation, mid-turn, with no Mac behind it (DevDesignSurface).
    private func devPlayTurn() {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            let id = "dev-reply-\(sendTick)"
            let words = "The archive fails because the vendored framework has no slice for the new deployment target, so the linker skips it and the build stops at the first symbol it needs.".split(separator: " ")
            for n in 1...words.count {
                let json: JSONValue = ["id": .string(id), "threadId": .string(threadId), "createdAt": .string(ISO8601DateFormatter().string(from: Date())),
                                       "message": ["role": "assistant", "parts": [["type": "text", "text": .string(words.prefix(n).joined(separator: " "))]]]]
                if let m = ChatMessage(json) { ledger.merge(m, into: &messages) }
                streamTick &+= 1
                try? await Task.sleep(for: .milliseconds(60))
            }
            isGenerating = false
            turnEndTick &+= 1
        }
    }

    func devSeed(thread: ChatThread, messages: [ChatMessage], generating: Bool) {
        loadTask?.cancel()
        self.thread = thread
        self.messages = messages
        isGenerating = generating
        loaded = true
        loadError = nil
    }
}
#endif

/// The few facts about a thread's messages the chat page's body reads, kept
/// apart so a delta that only grows a reply's text leaves them equal.
struct MessagesTail: Equatable {
    var count = 0
    var lastId: String?
    var lastRole: MessageRole?
    var lastUserId: String?
    /// The newest reply's latest tool call drives the Mac's desktop.
    var onScreen = false
    /// The newest reply's latest tool call opens or drives a page in the Mac's sidebar browser.
    var inBrowser = false

    init(_ messages: [ChatMessage]) {
        count = messages.count
        guard let last = messages.last else { return }
        lastId = last.id
        lastRole = last.role
        lastUserId = messages.last(where: { $0.role == .user })?.id
        guard last.role == .assistant, let tool = last.parts.last(where: { $0.isTool }) else { return }
        let cmd = tool.toolName == "Bash" ? tool.input["command"]?.string : nil
        if tool.toolName?.hasPrefix("computer-use__") == true {
            onScreen = true
        } else if let cmd {
            onScreen = cmd.contains("biny cu ") || cmd.contains("biny computer-use ")
        }
        if let name = tool.toolName, name.hasPrefix("Browser") {
            inBrowser = name != "BrowserClose"
        } else if let cmd {
            inBrowser = cmd.contains("biny iab ") && !cmd.contains("biny iab pip ")
        }
    }
}
