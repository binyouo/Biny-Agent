// The coding agents on the paired Mac, through Biny's own backend: herdr
// state over /ws/herdr, actions over /api/herdr/rpc. One per connection, so
// switching Macs swaps it with everything else that belongs to a Mac.

import Foundation
import Observation
import UIKit
import UserNotifications

/// Herdr Core on the computer while herdr isn't running there.
struct HerdrSetup: Equatable {
    enum Phase: String {
        case missing, stopped, installing, starting, unsupported
    }

    var phase: Phase
    /// What went wrong with the last install or start.
    var error: String?

    var busy: Bool { phase == .installing || phase == .starting }

    init(phase: Phase, error: String? = nil) {
        self.phase = phase
        self.error = error
    }

    init?(_ j: JSONValue?) {
        guard let raw = j?["phase"]?.string, let phase = Phase(rawValue: raw) else { return nil }
        self.init(phase: phase, error: j?["error"]?.string)
    }
}

struct AgentError: LocalizedError {
    let message: String
    let code: String?
    init(message: String, code: String? = nil) {
        self.message = message
        self.code = code
    }
    var errorDescription: String? { message }
    /// The message was refused because the agent waits on the person
    /// (`agent_blocked`; herdr-core's own "t13 is blocked (permission)").
    /// Those words are herdr-core's, never the user's to read (X: @_Orion0o).
    var agentBlocked: Bool {
        code == "agent_blocked" || code == "blocked" || message.wholeMatch(of: /\S+ is blocked \([\w-]+\)/) != nil
    }
}

@MainActor
@Observable
final class AgentsModel {
    /// nil until the Mac answers; false when its Biny has no herdr support.
    private(set) var available: Bool?
    /// Whether herdr is running on the Mac.
    private(set) var herdrOnline = true
    /// Why herdr is offline, as the Mac's Biny says: where it looked, or
    /// what failed. nil from an older Biny.
    private(set) var herdrOfflineReason: String?
    /// Herdr Core on the computer while herdr is offline: whether it can be
    /// installed or started from here. nil from an older Biny.
    private(set) var herdrSetup: HerdrSetup?
    /// Where moving the old herdr's chats into Herdr Core stands; nil from
    /// a Biny that can't move them (AgentMigration.swift).
    var migration: HerdrMigration?
    /// Chats that moved into Herdr Core: old pane id → new one.
    var moves: [String: String] = [:]
    private(set) var snapshot = HerdrSnapshot.empty
    /// The socket is open and has said hello — or was, less than
    /// `dropGrace` ago and is redialling. The Mac's own relay link drops now
    /// and then, the relay closes the phone's sockets with it, and the whole
    /// round trip back takes a few seconds; the page used to say
    /// "Reconnecting…" and lock its composer for each one.
    private(set) var connected = false
    static let dropGrace: Duration = .seconds(5)
    private var dropTimer: Task<Void, Never>?
    /// The backoff wait between dials; `redialNow()` cuts it short.
    private var backoff: Task<Void, Never>?

    /// The tunnel is back or moved: dial now instead of after the backoff.
    func redialNow() { backoff?.cancel() }

    private func linkUp() {
        dropTimer?.cancel()
        dropTimer = nil
        connected = true
    }

    private func linkDown() {
        guard connected, dropTimer == nil else { return }
        dropTimer = Task { [weak self] in
            await RelayTunnel.sleepAwake(for: Self.dropGrace)
            guard let self, !Task.isCancelled else { return }
            self.dropTimer = nil
            self.connected = false
        }
    }
    /// Workspaces whose agents don't buzz the phone; nil when the Mac's
    /// Biny can't mute.
    private(set) var muted: Set<String>?
    /// Tabs muted on their own; nil when the Mac's Biny mutes only spaces.
    private(set) var mutedTabs: Set<String>?
    /// The chats pinned to the top of the list, in pin order, kept by the
    /// Mac for all its clients; nil when its Biny doesn't keep them (an
    /// older one), and the phone keeps its own.
    private(set) var pinned: [String]?
    /// The workspaces pinned to the front of the workspace list, in pin order,
    /// kept by the Mac alongside `pinned`; nil when an older Biny doesn't keep
    /// workspace pins yet.
    private(set) var pinnedWorkspaces: [String]?
    /// User- or agent-defined tab groups kept by the host (/api/herdr/groups);
    /// nil when the host is an older Biny without groups.
    private(set) var groups: [String: ThreadGroup]?
    /// The agents a new tab can start on the computer (its
    /// /api/herdr/agents); nil when it can't tell, or is an older Biny,
    /// and the menus list every kind.
    private(set) var installed: Set<String>?

    /// Why the agent a new tab asked for didn't start (pane → the
    /// computer's words, e.g. it isn't installed on the machine the tab is
    /// on), for its page to say instead of showing a bare shell.
    var startFailures: [String: String] = [:]

    /// The agents for a New Tab or New Workspace menu: the installed ones,
    /// every kind when that isn't known (Discord: flyingcrp).
    var startable: [AgentKind] {
        guard let installed else { return AgentKind.allCases }
        let kinds = AgentKind.allCases.filter { installed.contains($0.rawValue) }
        return kinds.isEmpty ? AgentKind.allCases : kinds
    }
    /// The pull request each pane's folder is on, by pane id. Empty from an
    /// older Biny, or a computer without `gh`.
    private(set) var prs: [String: HerdrPR] = [:]
    /// Whether each pane's folder has landed in origin's default branch, by
    /// pane id. Empty from an older Biny, or outside a repository with a remote.
    private(set) var landed: [String: HerdrLanded] = [:]
    /// Each workspace's own logo, found by the computer's Biny in the folder
    /// its panes are in (an app icon, a logo, a favicon), by workspace id:
    /// the cards show it in place of the letter. Empty from an older Biny.
    private(set) var workspaceIcons: [String: UIImage] = [:]
    /// Each chat's goal and loop, by pane id: only the panes that have one.
    /// Empty from an older Biny.
    private(set) var ongoing: [String: HerdrOngoing] = [:]
    /// How many chats the Mac has archived (closed to free it, kept to
    /// open again); nil when its Biny doesn't archive (an older one).
    private(set) var archivedCount: Int?
    /// The archived chats and how archiving goes, read while the
    /// Archived page is open; nil until then.
    private(set) var archive: HerdrArchive?
    /// The Archived page is on screen: a change on the Mac reads it again.
    @ObservationIgnored var archiveShown = 0
    /// When the Mac puts idle chats to sleep (HerdrSleepSetting.swift);
    /// nil until Settings reads it, or from a Biny that doesn't sleep them.
    var sleepSetting: HerdrSleepSetting?

    let backend: any Backend
    private var loop: Task<Void, Never>?
    private var socket: (any BackendSocket)?

    let cache: AgentCache?
    /// Each pane's chat, kept in a bounded MRU pool so switching back and
    /// forth between recent panes (or Duo fold/unfold) is instant without
    /// leaking memory across dozens of long agent transcripts.
    static let maxCachedChats = 6
    @ObservationIgnored private var chats: [String: AgentChatModel] = [:]
    @ObservationIgnored private var chatMRU: [String] = []
    @ObservationIgnored nonisolated(unsafe) private var memoryObserver: NSObjectProtocol?
    /// Monotonic linearizability sequence counters per ancillary endpoint so
    /// slower stale GETs cannot overwrite newer answers or resurrect optimistic edits.
    @ObservationIgnored private var prsSeq = 0
    @ObservationIgnored private var ongoingSeq = 0
    @ObservationIgnored private var swarmsSeq = 0
    @ObservationIgnored private var mutesSeq = 0
    @ObservationIgnored private var agentsSeq = 0
    @ObservationIgnored private var pinsSeq = 0
    @ObservationIgnored private var groupsSeq = 0
    @ObservationIgnored private var archiveSeq = 0

    func chatModel(for paneID: String) -> AgentChatModel {
        touchChatMRU(paneID)
        if let model = chats[paneID] { return model }
        let model = AgentChatModel(paneID: paneID, cache: cache)
        chats[paneID] = model
        evictInactiveChats(keeping: paneID, limit: max(0, Self.maxCachedChats - 1))
        return model
    }

    var cachedChatCount: Int { chats.count }

    private func touchChatMRU(_ paneID: String) {
        chatMRU.removeAll { $0 == paneID }
        chatMRU.append(paneID)
    }

    /// Evicts oldest inactive chat models above `limit` (or all inactive ones
    /// when `limit == 0`, e.g. on memory warnings). Never evicts `keeping` or
    /// a pane whose live `run(_:)` task is currently active on screen.
    func evictInactiveChats(keeping pinned: String? = nil, limit: Int) {
        var inactiveCount = 0
        for id in chatMRU {
            guard id != pinned, let m = chats[id], !m.isActive else { continue }
            inactiveCount += 1
        }
        guard inactiveCount > limit else { return }
        var toDrop = inactiveCount - limit
        var remaining: [String] = []
        remaining.reserveCapacity(chatMRU.count)
        for id in chatMRU {
            if toDrop > 0, id != pinned, let m = chats[id], !m.isActive {
                chats.removeValue(forKey: id)
                toDrop -= 1
            } else if chats[id] != nil {
                remaining.append(id)
            }
        }
        chatMRU = remaining
    }

    /// Drops cached inactive chat models whose panes no longer exist in the snapshot.
    private func pruneClosedChatModels(keeping livePanes: Set<String>) {
        guard !chats.isEmpty else { return }
        for (id, model) in chats where !model.isActive && !livePanes.contains(id) {
            chats.removeValue(forKey: id)
        }
        chatMRU.removeAll { chats[$0] == nil }
    }

    /// The Live Activity this Mac's agents show while they work.
    @ObservationIgnored var activity: AgentsActivity?

    init(backend: any Backend, cache: AgentCache? = nil) {
        self.backend = backend
        self.cache = cache
        if let j = cache?.snapshot() { snapshot = HerdrSnapshot(j) }
        readDone = cache?.readDone() ?? []
        handled = cache?.handled() ?? []
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.evictInactiveChats(limit: 0)
            }
        }
    }

    deinit {
        if let memoryObserver {
            NotificationCenter.default.removeObserver(memoryObserver)
        }
    }

    /// Finished agents the user has opened since they finished. They leave
    /// Needs You (the list still has them), as the Mac counts them; a
    /// question stays until it is answered (Discord: Fu Hsi).
    private(set) var readDone: Set<String> = []

    /// What the user swiped away as handled (`HerdrPane.attentionKey`): it
    /// leaves Needs You until the pane waits for something new.
    private(set) var handled: Set<String> = []

    /// Needs You: every question and the agents that quit, less what was
    /// handled. A finished agent is news, not a request: it stays in
    /// Settled with its dot (T3's quiet Completed), so scheduled checks
    /// finishing every few minutes don't bury Working.
    var needsYou: [HerdrPane] {
        snapshot.needsYou.filter { pane in
            if pane.agent != nil, pane.agentStatus == .done { return false }
            return pane.attentionKey.map { !handled.contains($0) } ?? true
        }
    }

    /// Finished chats not opened since, newest first: news, not requests,
    /// so they stay out of Needs You, but the queue walks them after it.
    var doneUnread: [HerdrPane] {
        snapshot.panes
            .filter { $0.agent != nil && $0.agentStatus == .done && !readDone.contains($0.id) }
            .sorted { ($0.lastActive ?? .distantPast) > ($1.lastActive ?? .distantPast) }
    }

    /// What to go through next, one chat each: what waits on you, then
    /// finished chats not yet read. A question leaves once answered, a
    /// finished chat once opened.
    var queue: [HerdrPane] {
        var seen = Set<String>()
        return (needsYou + doneUnread).filter { seen.insert($0.tabID).inserted }
    }

    /// The chats whose own words hold every word of `query`, by pane, each
    /// with the words around the match. Empty when the Mac is too old to
    /// search them, or doesn't answer.
    func searchChats(_ query: String) async -> [String: String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2, let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))),
              let r = try? await backend.get("/api/herdr/search?q=\(enc)"), r.isOK,
              case .array(let hits)? = r.json?["hits"] else { return [:] }
        var out: [String: String] = [:]
        for hit in hits {
            if let pane = hit["pane"]?.string, let snippet = hit["snippet"]?.string, out[pane] == nil { out[pane] = snippet }
        }
        return out
    }

    /// A finished tab the user has opened since: its dot goes, though
    /// herdr says done until the pane is looked at on the computer itself.
    func isReadDone(_ tab: HerdrTab) -> Bool { isReadDone(among: snapshot.panes(in: tab)) }
    func isReadDone(among panes: [HerdrPane]) -> Bool {
        let done = panes.filter { $0.agent != nil && $0.agentStatus == .done }
        return !done.isEmpty && done.allSatisfy { readDone.contains($0.id) }
    }

    /// A pane's state as its row shows it: finished and opened since reads
    /// as idle, so its dot goes, as a tab's does.
    func shownStatus(_ pane: HerdrPane) -> AgentStatus {
        pane.agentStatus == .done && readDone.contains(pane.id) ? .idle : pane.agentStatus
    }

    /// The user is looking at this pane: if its agent is done, that is
    /// read; if it quit, that is seen.
    func markRead(_ paneID: String) {
        guard let pane = snapshot.pane(paneID) else { return }
        if pane.exited, let key = pane.attentionKey, !handled.contains(key) {
            handled.insert(key)
            cache?.save(handled: handled)
        }
        guard pane.agentStatus == .done, pane.agent != nil, !readDone.contains(paneID) else { return }
        readDone.insert(paneID)
        cache?.save(readDone: readDone)
    }

    /// Takes a pane out of Needs You until it waits for something new.
    /// Returns what undoes it.
    @discardableResult
    func markHandled(_ pane: HerdrPane) -> String? {
        guard let key = pane.attentionKey, !handled.contains(key) else { return nil }
        handled.insert(key)
        cache?.save(handled: handled)
        return key
    }

    func unmarkHandled(_ key: String) {
        guard handled.remove(key) != nil else { return }
        cache?.save(handled: handled)
    }

    /// A pane back at work, or gone, has news again next time it finishes,
    /// asks or quits.
    private func forgetUnfinishedReads() {
        let still = readDone.filter { snapshot.pane($0)?.agentStatus == .done }
        if still != readDone {
            readDone = still
            cache?.save(readDone: still)
        }
        let keys = Set(snapshot.panes.compactMap(\.attentionKey))
        let kept = handled.intersection(keys)
        if kept != handled {
            handled = kept
            cache?.save(handled: kept)
        }
    }

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in await self?.run() }
        prLoop = Task { [weak self] in await self?.pollPRs() }
        landedLoop = Task { [weak self] in await self?.pollLanded() }
        iconLoop = Task { [weak self] in await self?.pollIcons() }
        swarmLoop = Task { [weak self] in await self?.pollSwarms() }
        ongoingLoop = Task { [weak self] in await self?.pollOngoing() }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        backoff?.cancel()
        backoff = nil
        dropTimer?.cancel()
        dropTimer = nil
        prLoop?.cancel()
        prLoop = nil
        landedLoop?.cancel()
        landedLoop = nil
        iconLoop?.cancel()
        iconLoop = nil
        swarmLoop?.cancel()
        swarmLoop = nil
        ongoingLoop?.cancel()
        ongoingLoop = nil
        let s = socket
        socket = nil
        Task { await s?.close() }
    }

    /// After a resume: a Biny that lacked herdr may have been updated, and
    /// a socket on a dead link redials.
    func kick() {
        if recheckIfUnavailable() { return }
        refreshPRs()
        refreshOngoing()
        let s = socket
        Task { await s?.close() }
    }

    /// Ask a Biny that lacked herdr again, and leave a working socket
    /// alone. Over the relay this is all a resume needs: the socket rides
    /// the tunnel, which the resume proves or tears down (ending the socket,
    /// so it redials by itself). Closing it on every foreground (a glance
    /// at Control Center counts) only made the page lose the Mac for a beat.
    @discardableResult
    func recheckIfUnavailable() -> Bool {
        guard available == false else { return false }
        available = nil
        stop()
        start()
        return true
    }

    private func run() async {
        // An older Biny answers unknown routes with its web app, not JSON.
        while available == nil, !Task.isCancelled {
            // Only a definite no hides herdr: a 404, or a page that isn't
            // the info JSON. A 5xx or a relay hiccup is asked again, or the
            // Agents button would vanish until the next resume.
            if let r = try? await backend.get("/api/herdr/info"), r.isOK || r.status == 404 {
                available = r.isOK && r.json?["online"]?.bool != nil
            } else {
                try? await Task.sleep(for: .seconds(3))
            }
        }
        guard available == true else { return }
        await loadMutes()
        await loadPins()
        await loadGroups()
        await loadAgents()
        var delay: Double = 1
        // A socket that just closed redials once straight away before the
        // page says it lost the Mac: a tunnel moving between the relay and
        // the LAN closes every socket on purpose and is back within a second.
        var redialNow = false
        while !Task.isCancelled {
            var heard = false
            // delta=1: after one whole snapshot the Mac sends what changed
            // (HerdrSnapshotDelta); a Mac too old for it sends whole ones.
            if let s = try? await backend.socket(path: "/ws/herdr?delta=1") {
                socket = s
                rawSnapshot = nil
                for await m in s.messages {
                    guard case .text(let text) = m else { continue }
                    let prevRaw = rawSnapshot
                    let prevSeq = snapshotSeq
                    guard let decoded = await Self.decodeSocketMessage(text, prevRaw: prevRaw, prevSeq: prevSeq) else { continue }
                    delay = 1
                    heard = true
                    linkUp()
                    if !applyDecoded(decoded) {
                        // Out of step: a new socket starts with a whole snapshot.
                        await s.close()
                        break
                    }
                }
                rawSnapshot = nil
                socket = nil
            }
            guard !Task.isCancelled else { return }
            if AppPresence.inBackground {
                linkDown()
                await AppPresence.waitUntilActive()
                guard !Task.isCancelled else { return }
                delay = 1
                redialNow = true
                continue
            }
            if heard {
                linkDown()
                redialNow = true
                try? await Task.sleep(for: .milliseconds(200))
                continue
            }
            if redialNow {
                redialNow = false
                try? await Task.sleep(for: .milliseconds(300))
                continue
            }
            linkDown()
            let wait = Task { _ = try? await Task.sleep(for: .seconds(delay)) }
            backoff = wait
            await wait.value
            backoff = nil
            delay = min(delay * 2, 8)
        }
    }

    /// Who hears a worktree's steps, by the progress id its tab.create sent.
    private var worktreeSteps: [String: @MainActor (WorktreeStep) -> Void] = [:]

    /// The last whole snapshot this socket holds, and its seq, for deltas.
    private var rawSnapshot: JSONValue?
    private var snapshotSeq: Double = 0
    /// Retry pacing for freshly spawned tabs; tests shorten these.
    static var startRetry: Duration = .milliseconds(500)
    static var promptSettle: Duration = .seconds(30)
    static var promptRetry: Duration = .milliseconds(500)
    /// How long a message from the field waits for an agent still starting.
    static var composerSettle: Duration = .seconds(8)

    /// False when a delta doesn't fit what is held.
    @discardableResult
    func apply(_ j: JSONValue) -> Bool {
        switch j["type"]?.string {
        case "snapshot":
            let raw = j["snapshot"] ?? .null
            rawSnapshot = raw
            snapshotSeq = j["seq"]?.double ?? 0
            take(raw)
        case "snapshot_delta":
            guard let seq = j["seq"]?.double, seq == snapshotSeq + 1, let prev = rawSnapshot,
                  let raw = HerdrSnapshotDelta.apply(j, to: prev) else {
                rawSnapshot = nil
                return false
            }
            rawSnapshot = raw
            snapshotSeq = seq
            take(raw)
        case "herdr":
            let wasOnline = herdrOnline
            herdrOnline = j["online"]?.bool ?? true
            herdrOfflineReason = herdrOnline ? nil : j["reason"]?.string
            herdrSetup = herdrOnline ? nil : HerdrSetup(j["setup"])
            if !herdrOnline {
                snapshot = .empty
                live = true
            } else if !wasOnline, snapshot.panes.isEmpty, snapshot.workspaces.isEmpty {
                // Back from offline: the blank held is offline's, not this
                // herdr's (its snapshot comes next). Live on it read every
                // chat as closed and every pin as gone for that moment.
                live = false
            }
        case "pins":
            takePins(j)
        case "groups":
            takeGroups(j)
        case "migrate":
            let m = HerdrMigration(j)
            if m != migration { migration = m }
        case "moved":
            if let m = HerdrMoved(j) { takeMoved(m) }
        case "worktree_progress":
            // A step of a worktree being made, for the page that asked.
            if let id = j["id"]?.string, let hear = worktreeSteps[id] {
                hear(WorktreeStep(step: j["step"]?.string ?? "", detail: j["detail"]?.string ?? ""))
            }
        case "archived":
            let count = j["count"]?.int ?? 0
            if count != archivedCount { archivedCount = count }
            // The list itself too: a workspace's Archived row counts its own
            // chats from it, and a row with nothing to count never shows to
            // ask for it.
            if archiveShown > 0 || (archive?.chats.count ?? 0) != count { Task { await loadArchive() } }
        default:
            // Status changes reach the phone as push notifications.
            break
        }
        return true
    }

    private enum DecodedMessage: Sendable {
        case snapshot(raw: JSONValue, seq: Double, snap: HerdrSnapshot)
        case deltaMismatch
        case other(JSONValue)
    }

    /// Parses JSON, applies `snapshot_delta`, and builds the indexed `HerdrSnapshot`
    /// off the main actor so incoming `/ws/herdr` traffic never stalls UI switches.
    nonisolated private static func decodeSocketMessage(_ text: String, prevRaw: JSONValue?, prevSeq: Double) async -> DecodedMessage? {
        await Task.detached(priority: .userInitiated) {
            guard let json = JSONValue.parse(text) else { return nil }
            switch json["type"]?.string {
            case "snapshot":
                let raw = json["snapshot"] ?? .null
                let seq = json["seq"]?.double ?? 0
                return .snapshot(raw: raw, seq: seq, snap: HerdrSnapshot(raw))
            case "snapshot_delta":
                guard let seq = json["seq"]?.double, seq == prevSeq + 1, let prevRaw,
                      let raw = HerdrSnapshotDelta.apply(json, to: prevRaw) else {
                    return .deltaMismatch
                }
                return .snapshot(raw: raw, seq: seq, snap: HerdrSnapshot(raw))
            default:
                return .other(json)
            }
        }.value
    }

    private func applyDecoded(_ decoded: DecodedMessage) -> Bool {
        switch decoded {
        case .snapshot(let raw, let seq, let snap):
            rawSnapshot = raw
            snapshotSeq = seq
            take(raw, prebuilt: snap)
            return true
        case .deltaMismatch:
            rawSnapshot = nil
            return false
        case .other(let json):
            return apply(json)
        }
    }

    private func take(_ raw: JSONValue, prebuilt: HerdrSnapshot? = nil) {
        let snap = prebuilt ?? HerdrSnapshot(raw)
        if snap != snapshot || !live {
            let livePanes = Set(snap.panes.map(\.id))
            if livePanes != Set(snapshot.panes.map(\.id)) || !live {
                cache?.prune(keeping: livePanes)
                pruneClosedChatModels(keeping: livePanes)
            }
            snapshot = snap
            cache?.save(snapshot: raw)
        }
        live = true
        snapshotAt = .now
        forgetUnfinishedReads()
        clearSettledNotifications()
        followRestarts()
        activity?.sync(snapshot)
    }

    /// The snapshot came from the Mac, not the disk cache.
    private(set) var live = false
    /// When the Mac's herdr last sent its snapshot (whole or a delta).
    @ObservationIgnored private(set) var snapshotAt: Date?

    /// herdr is up, its snapshot is its own, and it doesn't list this chat:
    /// the chat was closed. A herdr with no panes at all counts too —
    /// `biny herdr close` shuts the workspace it opened along with its last
    /// chat, and when that was the only one the chat card stayed "New chat"
    /// and opened "Pane closed" (Discord: Lifesign).
    func chatGone(_ paneID: String) -> Bool {
        Self.chatGone(connected: connected, live: live, herdrOnline: herdrOnline, listed: snapshot.pane(paneID) != nil)
    }

    nonisolated static func chatGone(connected: Bool, live: Bool, herdrOnline: Bool, listed: Bool) -> Bool {
        connected && live && herdrOnline && !listed
    }

    /// A chat an alert delivered at `delivered` is about is gone, by a
    /// snapshot sent after it. An older one can be a dead link's: a chat
    /// started while the phone slept isn't in it yet.
    func chatClosed(_ paneID: String, since delivered: Date) -> Bool {
        Self.chatClosed(gone: chatGone(paneID), snapshotAt: snapshotAt, delivered: delivered)
    }

    nonisolated static func chatClosed(gone: Bool, snapshotAt: Date?, delivered: Date) -> Bool {
        gone && (snapshotAt ?? .distantPast) >= delivered
    }

    /// Panes that needed the user at the last snapshot.
    private var waiting: Set<String>?

    /// An agent answered on the Mac, or back at work, no longer needs the
    /// user: its notification comes off the lock screen. Only panes the
    /// snapshot shows count; herdr going away says nothing about them.
    private func clearSettledNotifications() {
        let now = Set(snapshot.needsYou.map(\.id))
        guard now != waiting else { return }
        waiting = now
        let settled = Set(snapshot.panes.map(\.id)).subtracting(now)
        AgentNotifications.remove(panes: settled)
    }

    // MARK: Actions

    /// Calls a herdr socket method on the Mac.
    @discardableResult
    func rpc(_ method: String, _ params: [String: JSONValue] = [:]) async throws -> JSONValue {
        try await call(method, params, keyed: false).result
    }

    /// `keyed`: the call changes something (a prompt, a key press), so it
    /// carries an idempotency key. A link that drops after it went out
    /// then gets it sent again on the next one, and the Mac runs it once;
    /// `interrupted` says that happened.
    private func call(_ method: String, _ params: [String: JSONValue], keyed: Bool) async throws -> (result: JSONValue, interrupted: Bool) {
        let body: JSONValue = ["method": .string(method), "params": .object(params)]
        let r = keyed
            ? try await backend.post("/api/herdr/rpc", json: body, idempotencyKey: Idempotency.newKey())
            : try await backend.post("/api/herdr/rpc", json: body)
        let json = r.json
        if let e = json?["error"] { throw AgentError(message: e["message"]?.string ?? "herdr error", code: e["code"]?.string) }
        guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        return (json?["result"] ?? .null, r.interrupted)
    }

    /// A prompt the Mac took. `interrupted`: the link dropped under it and
    /// the answer came from asking again (the Mac ran it once).
    struct PromptReceipt: Equatable, Sendable {
        var interrupted = false
    }

    @discardableResult
    func prompt(_ pane: HerdrPane, _ text: String) async throws -> PromptReceipt {
        try await prompt(paneID: pane.id, text)
    }

    /// Throws `DeliveryUnknown` when the Mac may have the prompt: the
    /// caller must not hand it back to be sent again.
    @discardableResult
    func prompt(paneID: String, _ text: String) async throws -> PromptReceipt {
        let deadline = ContinuousClock.now + Self.composerSettle
        while true {
            do {
                let r = try await call("agent.prompt", ["target": .string(paneID), "text": .string(text)], keyed: true)
                return PromptReceipt(interrupted: r.interrupted)
            } catch let e as AgentError where Self.starting(e) && ContinuousClock.now < deadline {
                // herdr holds an agent whose output has not settled as still
                // starting (Codex redraws its spinner from the first moment):
                // asked again a moment later. One that never settles (Codex
                // on Windows) is pasted into, as a new tab's first prompt
                // is; the field gave up at once, and a new Codex chat took
                // nothing from it until a message was typed in its terminal
                // (yetone/alma-releases#952).
                try await Task.sleep(for: Self.promptRetry)
            } catch let e as AgentError where Self.notReady(e) || Self.starting(e) {
                return try await pastePrompt(paneID: paneID, text)
            }
        }
    }

    /// The text pasted into the agent's box, and Enter pressed.
    private func pastePrompt(paneID: String, _ text: String) async throws -> PromptReceipt {
        do {
            // herdr never calls a pi it started with agent.start ready (its
            // hook owns the state, so the screen isn't checked), and turns
            // every prompt away. Paste it in and press Enter instead.
            let pasted = try await call("pane.send_text", ["pane_id": .string(paneID), "text": .string("\u{1b}[200~\(text)\u{1b}[201~")], keyed: true)
            // The text is in the agent's box now: sent again from the
            // phone's field it would go in twice.
            do {
                try await Task.sleep(for: .milliseconds(150))
                let entered = try await call("pane.send_keys", ["pane_id": .string(paneID), "keys": ["enter"]], keyed: true)
                return PromptReceipt(interrupted: pasted.interrupted || entered.interrupted)
            } catch let e as CancellationError {
                throw e
            } catch let e as DeliveryUnknown {
                throw e
            } catch {
                throw DeliveryUnknown(reason: error.localizedDescription)
            }
        }
    }

    /// herdr's answer to a prompt for an agent it started but never saw
    /// become ready, or a herdr before 0.7.5's, which has no agent.prompt
    /// ("invalid request: unknown variant `agent.prompt`").
    nonisolated static func notReady(_ e: AgentError) -> Bool {
        e.message.contains("is not an active named agent") || e.message.contains("unknown variant")
    }

    /// herdr holds the agent as still starting: its output has not settled.
    nonisolated static func starting(_ e: AgentError) -> Bool {
        e.code == "agent_not_ready" || ((e.code == "unavailable" || e.code == nil) && e.message.contains("still starting"))
    }

    func sendKeys(_ pane: HerdrPane, _ keys: [String]) async throws {
        _ = try await call("pane.send_keys", ["pane_id": .string(pane.id), "keys": .array(keys.map { .string($0) })], keyed: true)
    }

    /// Stops the agent's turn (Esc). The first Esc may go to something
    /// else on the screen (an open menu, vim's insert mode), so an agent
    /// whose screen still shows it at work gets it again. Throws when the
    /// first never reached the computer. Returns what `takeBack` does.
    func stop(_ pane: HerdrPane, sent: [String], look: [Double] = [2, 2.5]) async throws -> String? {
        try await sendKeys(pane, ["esc"])
        if pane.agent == "claude", let text = await takeBack(pane, sent: sent) { return text }
        for delay in look {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let now = try? await screen(pane, ansi: false),
                  AgentStatusLine.parse(now)?.live == true, !Task.isCancelled else { return nil }
            try? await sendKeys(pane, ["esc"])
        }
        return nil
    }

    /// Claude Code, stopped before it answers, puts the prompt back in its
    /// input box: that text is taken out of the box and returned, for the
    /// phone's own field. Left there, the next message would be typed onto
    /// its end and sent with it.
    /// `sent`: the user's latest messages, oldest first, to give the
    /// prompt back as written rather than as the terminal wrapped it.
    private func takeBack(_ pane: HerdrPane, sent: [String]) async -> String? {
        for delay in [0.3, 0.5, 0.7, 1.0, 1.5] {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return nil }
            guard let before = try? await self.screen(pane, ansi: true),
                  let rows = ClaudeInput.typedRows(ansi: before) else { continue }
            // ⌃U clears a row, and one more each joins it to the row above.
            try? await sendKeys(pane, Array(repeating: "ctrl+u", count: rows.count * 2 + 1))
            try? await Task.sleep(for: .milliseconds(200))
            guard let after = try? await self.screen(pane, ansi: true), ClaudeInput.typedRows(ansi: after) == nil else { return nil }
            return ClaudeInput.restored(rows, sent: sent)
        }
        return nil
    }

    /// The pane's agent's own slash commands, from its folders on the Mac.
    func commands(for pane: HerdrPane) async -> [AgentCommand] {
        await commands(agent: pane.agent ?? "", paneID: pane.id, cwd: pane.cwd)
    }

    /// Slash commands for a lazy new chat (no pane yet) or an existing pane.
    func commands(agent: String, paneID: String = "", cwd: String? = nil) async -> [AgentCommand] {
        var c = URLComponents()
        c.path = "/api/herdr/commands"
        var items = [URLQueryItem(name: "agent", value: agent), URLQueryItem(name: "pane", value: paneID)]
        if let cwd, !cwd.isEmpty { items.append(URLQueryItem(name: "cwd", value: cwd)) }
        c.queryItems = items
        guard let r = try? await backend.get(c.string ?? c.path), r.isOK else { return [] }
        return (r.json?["commands"]?.array ?? []).compactMap(AgentCommand.init)
    }

    /// What the pane's agent takes after "@" or "$" (Claude Code's
    /// subagents, codex's skills), from its folders on the Mac; none from
    /// one too old to say.
    func mentions(for pane: HerdrPane) async -> [AgentCommand] {
        await mentions(agent: pane.agent ?? "", paneID: pane.id, cwd: pane.cwd)
    }

    /// Mentions for a lazy new chat (no pane yet) or an existing pane.
    func mentions(agent: String, paneID: String = "", cwd: String? = nil) async -> [AgentCommand] {
        var c = URLComponents()
        c.path = "/api/herdr/commands"
        var items = [
            URLQueryItem(name: "kind", value: "mentions"),
            URLQueryItem(name: "agent", value: agent),
            URLQueryItem(name: "pane", value: paneID),
        ]
        if let cwd, !cwd.isEmpty { items.append(URLQueryItem(name: "cwd", value: cwd)) }
        c.queryItems = items
        guard let r = try? await backend.get(c.string ?? c.path), r.isOK else { return [] }
        return (r.json?["commands"]?.array ?? []).compactMap(AgentCommand.init)
    }

    func sendText(_ pane: HerdrPane, _ text: String) async throws {
        _ = try await call("pane.send_text", ["pane_id": .string(pane.id), "text": .string(text)], keyed: true)
    }

    // MARK: Herdr Core

    /// Installs Herdr Core on the computer, which then starts it.
    func installCore() { setupCall("/api/herdr/setup/install", .installing) }

    /// Starts Herdr Core on the computer.
    func startCore() { setupCall("/api/herdr/setup/start", .starting) }

    /// The computer says how it goes over /ws/herdr: an install outlasts a
    /// request, so a request that times out changes nothing here.
    private func setupCall(_ path: String, _ phase: HerdrSetup.Phase) {
        guard let before = herdrSetup, !before.busy else { return }
        herdrSetup = HerdrSetup(phase: phase)
        Task {
            do {
                let r = try await backend.post(path, json: .object([:]))
                if r.status == 404, herdrSetup?.phase == phase {
                    herdrSetup = HerdrSetup(phase: before.phase, error: String(localized: "Update Biny on your computer to do this from here."))
                }
            } catch let e as URLError where e.code == .timedOut {
                // Still under way on the computer.
            } catch {
                if herdrSetup?.phase == phase { herdrSetup = HerdrSetup(phase: before.phase, error: error.localizedDescription) }
            }
        }
    }

    // MARK: Restart

    /// Restarts asked for from this phone, by pane: in progress, failed, or
    /// done (then the chat marks where the new process starts).
    private(set) var restarts: [String: AgentRestart] = [:]

    /// Quits the pane's agent and opens its session again, then sends
    /// `thenPrompt`. The Mac does it all in one request, so a phone that
    /// drops off halfway can't leave the agent quit.
    func restartAgent(_ pane: HerdrPane, thenPrompt: String? = nil) {
        guard pane.canRestart, restarts[pane.id]?.running != true else { return }
        let id = pane.id
        let name = pane.agentName
        restarts[id] = AgentRestart(agentName: name, thenPrompt: thenPrompt)
        Task {
            var body: [String: JSONValue] = ["pane_id": .string(id)]
            if let thenPrompt { body["then_prompt"] = .string(thenPrompt) }
            do {
                let r = try await backend.post("/api/herdr/restart-agent", json: .object(body))
                if r.status == 404 {
                    failRestart(id, String(localized: "Update Biny on your computer to restart \(name) from here."))
                } else if let e = r.json?["error"] {
                    failRestart(id, AgentRestart.message(code: e["code"]?.string, detail: e["message"]?.string, name: name))
                } else if !r.isOK {
                    failRestart(id, String(localized: "The computer answered with HTTP \(r.status)."))
                } else {
                    finishRestart(id)
                }
            } catch {
                // The Mac carries on without the phone: follow it in the
                // snapshot, as long as a restart can take.
                restarts[id]?.lost = true
                followRestarts()
                try? await Task.sleep(for: .seconds(90))
                if restarts[id]?.running == true {
                    failRestart(id, String(localized: "Lost touch with the computer while \(name) restarted. Check the screen."))
                }
            }
        }
    }

    /// Switches a pane's permission level ("ask" or "bypass"). Sleeping panes
    /// update in place; live panes restart in the background via POST
    /// /api/herdr/permission-mode and reuse `restarts[pane.id]` for status.
    func setPermissionMode(_ pane: HerdrPane, mode: String) {
        guard pane.canSetPermission, mode == "ask" || mode == "bypass" else { return }
        if let kind = pane.permissionAgentKind {
            AgentLaunchPick.savePermissionMode(mode, for: kind)
        }
        guard pane.effectivePermissionMode != mode else { return }
        let id = pane.id
        let name = pane.agentName
        if pane.sleeping {
            let prev = snapshot.panes.first(where: { $0.id == id })?.permissionMode
            if let i = snapshot.panes.firstIndex(where: { $0.id == id }) {
                snapshot.panes[i].permissionMode = mode
            }
            Task {
                let body: [String: JSONValue] = ["pane_id": .string(id), "mode": .string(mode)]
                do {
                    let r = try await backend.post("/api/herdr/permission-mode", json: .object(body))
                    if r.isOK, r.json?["error"] == nil {
                        Haptics.notify(.success)
                        kick()
                    } else {
                        if let i = snapshot.panes.firstIndex(where: { $0.id == id }) {
                            snapshot.panes[i].permissionMode = prev
                        }
                        Haptics.notify(.error)
                    }
                } catch {
                    if let i = snapshot.panes.firstIndex(where: { $0.id == id }) {
                        snapshot.panes[i].permissionMode = prev
                    }
                    Haptics.notify(.error)
                }
            }
            return
        }
        guard restarts[id]?.running != true else { return }
        restarts[id] = AgentRestart(agentName: name, thenPrompt: nil)
        Task {
            var body: [String: JSONValue] = ["pane_id": .string(id), "mode": .string(mode)]
            if let sid = pane.sessionID, !sid.isEmpty { body["session_id"] = .string(sid) }
            do {
                let r = try await backend.post("/api/herdr/permission-mode", json: .object(body))
                if r.status == 404 {
                    failRestart(id, String(localized: "Update Biny on your computer to change permissions from here."))
                } else if let e = r.json?["error"] {
                    failRestart(id, AgentRestart.message(code: e["code"]?.string, detail: e["message"]?.string, name: name))
                } else if !r.isOK {
                    failRestart(id, String(localized: "The computer answered with HTTP \(r.status)."))
                } else {
                    if let i = snapshot.panes.firstIndex(where: { $0.id == id }) {
                        snapshot.panes[i].permissionMode = mode
                    }
                    finishRestart(id)
                    kick()
                }
            } catch {
                restarts[id]?.lost = true
                followRestarts()
                try? await Task.sleep(for: .seconds(90))
                if restarts[id]?.running == true {
                    failRestart(id, String(localized: "Lost touch with the computer while changing permissions for \(name). Check the screen."))
                }
            }
        }
    }

    func dismissRestart(_ paneID: String) {
        guard restarts[paneID]?.running == false else { return }
        restarts[paneID] = nil
    }

    func scheduleResume(_ pane: HerdrPane, sendAt: Date, text: String? = nil, reason: String = "usage_limit") async throws {
        var body: [String: JSONValue] = [
            "pane_id": .string(pane.id),
            "send_at": .number(sendAt.timeIntervalSince1970 * 1000),
            "reason": .string(reason),
        ]
        if let text, !text.isEmpty { body["text"] = .string(text) }
        let r = try await backend.post("/api/herdr/schedule-resume", json: .object(body))
        if let e = r.json?["error"] {
            throw AgentError(message: e["message"]?.string ?? "herdr error", code: e["code"]?.string)
        }
        guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
    }

    func cancelScheduledResume(_ pane: HerdrPane) async throws {
        let r = try await backend.post("/api/herdr/cancel-resume", json: .object(["pane_id": .string(pane.id)]))
        if let e = r.json?["error"] {
            throw AgentError(message: e["message"]?.string ?? "herdr error", code: e["code"]?.string)
        }
        guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
    }

    func resumeNow(_ pane: HerdrPane, text: String? = nil, sendPrompt: Bool = true) async throws {
        var body: [String: JSONValue] = [
            "pane_id": .string(pane.id),
            "send": .bool(sendPrompt),
        ]
        if let text, !text.isEmpty { body["text"] = .string(text) }
        let r = try await backend.post("/api/herdr/resume-now", json: .object(body))
        if let e = r.json?["error"] {
            throw AgentError(message: e["message"]?.string ?? "herdr error", code: e["code"]?.string)
        }
        guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
    }

    /// False once the computer answered 404: an older Biny, with no
    /// scheduled sends in agent chats. The composer stops offering one.
    private(set) var scheduledSendSupported = true

    /// Sets the pane's scheduled send (PUT /api/herdr/scheduled-send),
    /// replacing the one there; a time already past sends it as soon as
    /// the agent is free. It shows at once, and back as it was if refused.
    func setScheduledSend(_ pane: HerdrPane, text: String, at: Date) async throws {
        let body: JSONValue = .object(Self.scheduledSendBody(pane: pane.id, text: text, at: at))
        try await changeScheduledSend(pane.id, to: ScheduledSend(text: text, at: max(at, Date()))) {
            try await backend.put("/api/herdr/scheduled-send", json: body)
        }
    }

    /// Drops the pane's scheduled send (DELETE /api/herdr/scheduled-send).
    func cancelScheduledSend(_ pane: HerdrPane) async throws {
        let path = "/api/herdr/scheduled-send" + BinyAPI.query([("pane_id", pane.id)])
        try await changeScheduledSend(pane.id, to: nil) { try await backend.delete(path) }
    }

    nonisolated static func scheduledSendBody(pane: String, text: String, at: Date) -> [String: JSONValue] {
        ["pane_id": .string(pane), "text": .string(text), "at": .number((at.timeIntervalSince1970 * 1000).rounded())]
    }

    private func changeScheduledSend(_ paneID: String, to send: ScheduledSend?, _ call: () async throws -> HTTPResponse) async throws {
        let index = snapshot.panes.firstIndex { $0.id == paneID }
        let before = index.map { snapshot.panes[$0].scheduledSend } ?? nil
        if let index { snapshot.panes[index].scheduledSend = send }
        func undo() {
            if let i = snapshot.panes.firstIndex(where: { $0.id == paneID }), snapshot.panes[i].scheduledSend == send {
                snapshot.panes[i].scheduledSend = before
            }
        }
        do {
            let r = try await call()
            if r.status == 404 {
                scheduledSendSupported = false
                throw AgentError(message: String(localized: "Update Biny on your computer to do this from here."))
            }
            if let e = r.json?["error"] {
                throw AgentError(message: e["message"]?.string ?? "herdr error", code: e["code"]?.string)
            }
            guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        } catch {
            undo()
            throw error
        }
    }

    /// Where the "Restarted" line goes: after the last chat item seen when
    /// the restart began.
    func anchorRestart(_ paneID: String, after itemID: String?) {
        guard restarts[paneID]?.anchored == false else { return }
        restarts[paneID]?.afterItemID = itemID
        restarts[paneID]?.anchored = true
    }

    /// The steps read off the pane: back at the shell, then an agent again.
    private func followRestarts() {
        for (id, r) in restarts where r.running {
            guard let pane = snapshot.pane(id) else { continue }
            if pane.agent == nil, r.phase == .quitting {
                restarts[id]?.phase = .reopening
            } else if pane.agent != nil, r.phase == .reopening, r.lost {
                finishRestart(id)
            }
        }
    }

    private func finishRestart(_ id: String) {
        guard restarts[id]?.running == true else { return }
        restarts[id]?.phase = .ready
        restarts[id]?.finished = Date()
        Haptics.notify(.success)
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            if restarts[id]?.phase == .ready { restarts[id]?.phase = .done }
        }
    }

    private func failRestart(_ id: String, _ message: String) {
        guard restarts[id] != nil else { return }
        restarts[id]?.phase = .failed(message)
        Haptics.notify(.error)
    }

    /// Text the pane shows now. `ansi` keeps colors.
    func screen(_ pane: HerdrPane, ansi: Bool) async throws -> String {
        let res = try await rpc("pane.read", ["pane_id": .string(pane.id), "source": "visible", "format": .string(ansi ? "ansi" : "text")])
        return res["read"]?["text"]?.string ?? ""
    }

    /// Codex's screen ahead of a `/model` that switches at once, for
    /// `codexRefusal`; nil for any other message.
    func screenBeforeSwitch(_ pane: HerdrPane, _ message: String) async -> String? {
        guard pane.agent == "codex", CodexModelSwitch.isSwitch(message) else { return nil }
        return try? await screen(pane, ansi: false)
    }

    /// Why Codex didn't switch, in its words; nil when it did, or nothing says.
    func codexRefusal(_ pane: HerdrPane, since before: String?) async -> String? {
        guard let before else { return nil }
        return await CodexModelSwitch.refusal(before: before) { try? await self.screen(pane, ansi: false) }
    }

    private func createTab(in workspace: HerdrWorkspace, cwd: String?, worktree: Bool?, onStep: (@MainActor (WorktreeStep) -> Void)?) async throws -> String? {
        var params: [String: JSONValue] = ["workspace_id": .string(workspace.id), "focus": false]
        if let cwd { params["cwd"] = .string(cwd) }
        // In a worktree of its own when the workspace says so, as it is now
        // (its switch may have just moved); the computer makes it, and
        // tells `onStep` each step under a progress id of this call's.
        let ws = snapshot.workspaces.first { $0.id == workspace.id } ?? workspace
        var progress: String?
        if worktree ?? ws.worktreeOn {
            if let onStep {
                let id = Self.worktreeProgressID()
                progress = id
                worktreeSteps[id] = onStep
                params["worktree"] = ["progress": .string(id)]
            } else {
                params["worktree"] = true
            }
        }
        defer { if let progress { worktreeSteps[progress] = nil } }
        let res = try await rpc("tab.create", params)
        return Self.first("pane_id", in: res)
    }

    private func waitForPane(_ paneID: String) async throws {
        // A tab on another machine reaches the snapshot seconds later.
        for _ in 0..<120 where snapshot.pane(paneID) == nil {
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    /// Opens a tab in the workspace, starts the agent in it (nil: the tab
    /// stays a plain terminal) and returns its pane once the snapshot
    /// shows it, so a page can open on it. `worktree`: nil goes by the
    /// workspace's switch; false opens it in the workspace's own folder.
    @discardableResult
    func newAgentTab(in workspace: HerdrWorkspace, cwd: String?, agent: AgentKind? = .claude, worktree: Bool? = nil, onStep: (@MainActor (WorktreeStep) -> Void)? = nil) async throws -> String? {
        guard let paneID = try await createTab(in: workspace, cwd: cwd, worktree: worktree, onStep: onStep) else { return nil }
        if let agent { start(agent, in: paneID) }
        try await waitForPane(paneID)
        return paneID
    }

    /// A worktree's progress id: "wt-" and 16 hex digits.
    nonisolated static func worktreeProgressID() -> String {
        "wt-" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16)).lowercased()
    }

    /// Opens a tab in the workspace (optionally in a fresh worktree), waits
    /// for `agent` to launch, and delivers the first `prompt`. If `tab.create`
    /// already succeeded and launching or sending fails, returns the pane id
    /// with `promptError` set (and records `startFailures[paneID]`) so callers
    /// open that tab instead of creating a second worktree.
    /// `args` follow the agent's command (AgentLaunch.args: the model and
    /// level picked on the new chat's page).
    func newAgentTabAndPrompt(in workspace: HerdrWorkspace, cwd: String?, agent: AgentKind?, worktree: Bool, prompt: String, args: [String] = [], permissionMode: String? = nil, macScope: String? = MacScope.current, onStep: (@MainActor (WorktreeStep) -> Void)? = nil) async throws -> (paneID: String, promptError: String?)? {
        // The computer runs it all when it can: a phone that goes to its
        // Home Screen while the agent starts no longer leaves half a chat.
        if let launched = try await launchOnComputer(in: workspace, cwd: cwd, agent: agent, worktree: worktree, prompt: prompt, args: args, permissionMode: permissionMode, onStep: onStep) {
            guard let paneID = launched.paneID else { return nil }
            if let promptError = launched.promptError {
                startFailures[paneID] = promptError
                if !launched.typed, !prompt.isEmpty {
                    AgentComposerDrafts.saveText(paneID, prompt, mac: macScope)
                }
            } else if !prompt.isEmpty, !prompt.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/") {
                let chat = chatModel(for: paneID)
                chat.sent(chat.send(prompt))
            }
            try await waitForPane(paneID)
            return (paneID, launched.promptError)
        }
        if !worktree { onStep?(WorktreeStep(step: "open", detail: "")) }
        guard let paneID = try await createTab(in: workspace, cwd: cwd, worktree: worktree, onStep: onStep) else { return nil }
        var target = paneID
        var promptError: String?
        var deliveryUnknown = false
        if let agent {
            onStep?(WorktreeStep(step: "agent", detail: agent.shortName))
            do {
                let startArgs = AgentLaunch.applyPermissionMode(permissionMode, to: args, agent: agent)
                if let name = try await startAndWait(agent, in: paneID, args: startArgs, permissionMode: permissionMode, fallbackOnTimeout: false) {
                    target = name
                }
            } catch let e as CancellationError {
                throw e
            } catch {
                promptError = (error as? AgentError)?.message ?? error.localizedDescription
            }
        }
        if promptError == nil, !prompt.isEmpty {
            onStep?(WorktreeStep(step: "send", detail: ""))
            do {
                try await promptStarted(paneID: paneID, target: target, text: prompt)
                if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/") {
                    let chat = chatModel(for: paneID)
                    chat.sent(chat.send(prompt))
                }
            } catch let e as CancellationError {
                throw e
            } catch let e as DeliveryUnknown {
                deliveryUnknown = true
                promptError = e.localizedDescription
            } catch {
                promptError = (error as? AgentError)?.message ?? error.localizedDescription
            }
        }
        if let promptError {
            startFailures[paneID] = promptError
            if !deliveryUnknown, !prompt.isEmpty {
                AgentComposerDrafts.saveText(paneID, prompt, mac: macScope)
            }
        }
        try await waitForPane(paneID)
        return (paneID, promptError)
    }

    /// How long a lost link is waited out while the computer makes a new
    /// chat.
    static var launchRelinkFor: Duration = .seconds(300)
    static var launchRetry: Duration = .seconds(1)

    /// POST /api/herdr/launch: the computer makes the tab, starts the agent
    /// and sends the first message on its own, under an id of ours; asked
    /// again under it, it answers how that is going, so a phone that went
    /// to its Home Screen, or lost its link, picks up where it left off and
    /// never makes a second tab. nil: an older Biny without it (the phone
    /// runs the steps itself). A nil `paneID`: no tab was made.
    private func launchOnComputer(in workspace: HerdrWorkspace, cwd: String?, agent: AgentKind?, worktree: Bool, prompt: String, args: [String], permissionMode: String? = nil, onStep: (@MainActor (WorktreeStep) -> Void)?) async throws -> (paneID: String?, promptError: String?, typed: Bool)? {
        let id = "launch-" + UUID().uuidString.lowercased()
        var body: [String: JSONValue] = ["id": .string(id), "workspace_id": .string(workspace.id), "worktree": .bool(worktree), "prompt": .string(prompt)]
        if let cwd { body["cwd"] = .string(cwd) }
        if let agent {
            body["agent"] = .string(agent.rawValue)
            body["agent_name"] = .string(agent.shortName)
        }
        if !args.isEmpty { body["args"] = .array(args.map(JSONValue.string)) }
        if let permissionMode, !permissionMode.isEmpty { body["permission_mode"] = .string(permissionMode) }
        if let onStep { worktreeSteps[id] = onStep }
        defer { worktreeSteps[id] = nil }
        var answered = false
        // Suspended time doesn't count: the computer goes on meanwhile.
        var lostSince: SuspendingClock.Instant?
        while true {
            try Task.checkCancellation()
            let r: HTTPResponse
            do {
                r = try await backend.post("/api/herdr/launch", json: .object(body))
            } catch let e as CancellationError {
                throw e
            } catch {
                // The link dropped (or the app was suspended mid-request):
                // the computer carries on, and is asked again.
                let since = lostSince ?? SuspendingClock.now
                lostSince = since
                if SuspendingClock.now - since > Self.launchRelinkFor { throw error }
                try await Task.sleep(for: Self.launchRetry)
                continue
            }
            if r.status == 404, !answered { return nil }
            if r.status >= 500 || r.status == 408 || r.status == 429 {
                let since = lostSince ?? SuspendingClock.now
                lostSince = since
                if SuspendingClock.now - since > Self.launchRelinkFor {
                    throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status)."))
                }
                try await Task.sleep(for: Self.launchRetry)
                continue
            }
            lostSince = nil
            guard r.isOK, let j = r.json else {
                if let msg = r.json?["error"]?["message"]?.string ?? r.json?["error"]?.string { throw AgentError(message: msg) }
                throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status)."))
            }
            answered = true
            switch j["state"]?.string {
            case "running":
                continue
            case "failed":
                throw AgentError(message: j["error"]?["message"]?.string ?? String(localized: "The computer answered with HTTP \(r.status)."), code: j["error"]?["code"]?.string)
            case "done":
                return (j["pane_id"]?.string, j["prompt_error"]?.string, j["typed"]?.bool ?? false)
            default:
                throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status)."))
            }
        }
    }

    /// Opens a workspace in `cwd` and, when asked, starts an agent in its
    /// first pane. Returns that pane once the snapshot shows it.
    /// `extraDirs`: more folders the workspace spans (paths on the computer),
    /// handed to every agent started in it.
    @discardableResult
    func newWorkspace(label: String?, cwd: String?, agent: AgentKind?, extraDirs: [String] = []) async throws -> String? {
        var params: [String: JSONValue] = ["focus": false]
        if let label, !label.isEmpty { params["label"] = .string(label) }
        if let cwd, !cwd.isEmpty { params["cwd"] = .string(cwd) }
        if !extraDirs.isEmpty { params["extra_dirs"] = .array(extraDirs.map(JSONValue.string)) }
        let res = try await rpc("workspace.create", params)
        guard let paneID = Self.first("pane_id", in: res) else { return nil }
        if let agent { start(agent, in: paneID) }
        // A tab on another machine reaches the snapshot seconds later.
        for _ in 0..<120 where snapshot.pane(paneID) == nil {
            try await Task.sleep(for: .milliseconds(100))
        }
        return paneID
    }

    /// Sets the folders a workspace spans besides its own (PUT
    /// /api/herdr/workspace-dirs); the folders as the computer kept them.
    /// The snapshot that follows carries them; the list takes them now.
    @discardableResult
    func setWorkspaceDirs(_ workspace: HerdrWorkspace, _ dirs: [String]) async throws -> [String] {
        let r = try await backend.put("/api/herdr/workspace-dirs", json: ["workspace": .string(workspace.id), "dirs": .array(dirs.map(JSONValue.string))])
        guard r.isOK else {
            if let msg = r.json?["error"]?["message"]?.string ?? r.json?["error"]?.string { throw AgentError(message: msg) }
            if r.status == 404 { throw AgentError(message: String(localized: "Update Biny on that computer to give a workspace more folders.")) }
            throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status)."))
        }
        let out = (r.json?["dirs"]?.array ?? []).compactMap(\.string)
        if let i = snapshot.workspaces.firstIndex(where: { $0.id == workspace.id }) { snapshot.workspaces[i].extraDirs = out }
        return out
    }

    /// Turns a workspace's worktree on or off and sets the branch its chats
    /// start from (PUT /api/herdr/worktree-settings); the computer keeps
    /// both. The switch moves at once and goes back if the computer refuses.
    @discardableResult
    func setWorktree(_ workspace: HerdrWorkspace, on: Bool? = nil, base: String? = nil) async throws -> WorktreeSetting {
        let id = workspace.id
        let was = snapshot.workspaces.first { $0.id == id }?.worktree
        func set(_ w: WorktreeSetting) {
            if let i = snapshot.workspaces.firstIndex(where: { $0.id == id }) { snapshot.workspaces[i].worktree = w }
        }
        if var next = was {
            if let on { next.on = on }
            if let base { next.base = base.trimmingCharacters(in: .whitespaces) }
            set(next)
        }
        var body: [String: JSONValue] = ["workspace": .string(id)]
        if let on { body["on"] = .bool(on) }
        if let base { body["base"] = .string(base.trimmingCharacters(in: .whitespaces)) }
        do {
            let r = try await backend.put("/api/herdr/worktree-settings", json: .object(body))
            guard r.isOK else {
                if let msg = r.json?["error"]?["message"]?.string ?? r.json?["error"]?.string { throw AgentError(message: msg) }
                if r.status == 404 { throw AgentError(message: String(localized: "Update Biny on that computer to give chats a worktree.")) }
                throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status)."))
            }
            let got = r.json.map(WorktreeSetting.init) ?? WorktreeSetting()
            set(got)
            return got
        } catch {
            if let was { set(was) }
            throw error
        }
    }

    /// Starts the agent in a fresh pane with herdr's `agent.start`. herdr
    /// refuses it while the new shell is still reading its rc ("not an
    /// available shell"), which in a big repo takes seconds, so it's asked
    /// again until the prompt is up; the page opens meanwhile. A herdr or
    /// Mac without it, or a shell that never settles, gets the command typed.
    private func startAndWait(_ agent: AgentKind, in paneID: String, args: [String] = [], permissionMode: String? = nil, fallbackOnTimeout: Bool) async throws -> String? {
        let name = "\(agent.rawValue)-\(UUID().uuidString.prefix(8).lowercased())"
        var params: [String: JSONValue] = ["name": .string(name), "kind": .string(agent.rawValue), "pane_id": .string(paneID)]
        if !args.isEmpty { params["args"] = .array(args.map(JSONValue.string)) }
        if let permissionMode, permissionMode == "ask" || permissionMode == "bypass" {
            params["permission_mode"] = .string(permissionMode)
        }
        var lastError: AgentError?
        for attempt in 0..<60 {
            do {
                try await rpc("agent.start", params)
                return name
            } catch let e as AgentError where Self.shellNotReady(e) && attempt < 59 {
                lastError = e
                try await Task.sleep(for: Self.startRetry)
            } catch let e as AgentError where Self.lacksMethod(e) || (Self.shellNotReady(e) && !e.message.contains("the shell asks")) {
                // A question the shell's startup still waits on would take the typed command.
                lastError = e
                break
            }
        }
        if !fallbackOnTimeout, let lastError, !Self.lacksMethod(lastError) {
            throw lastError
        }
        try await rpc("pane.send_text", ["pane_id": .string(paneID), "text": .string(Self.typedCommand(agent, args: args))])
        try await rpc("pane.send_keys", ["pane_id": .string(paneID), "keys": ["enter"]])
        if !fallbackOnTimeout, let lastError {
            // Without agent.start we cannot tell when the agent finishes
            // launching; open the tab with the draft intact instead of pasting into sh.
            throw lastError
        }
        return nil
    }

    private func start(_ agent: AgentKind, in paneID: String) {
        Task {
            do {
                let savedPerm = AgentLaunchPick.savedPermissionMode(for: agent.rawValue)
                let startArgs = AgentLaunch.applyPermissionMode(savedPerm, to: [], agent: agent)
                _ = try await startAndWait(agent, in: paneID, args: startArgs, permissionMode: savedPerm, fallbackOnTimeout: true)
            } catch {
                startFailures[paneID] = (error as? AgentError)?.message ?? error.localizedDescription
            }
        }
    }

    private func promptStarted(paneID: String, target: String, text: String) async throws {
        let deadline = ContinuousClock.now + Self.promptSettle
        while true {
            do {
                _ = try await call("agent.prompt", ["target": .string(target), "text": .string(text)], keyed: true)
                return
            } catch let e as AgentError {
                let warming = e.code == "agent_not_ready" || ((e.code == "unavailable" || e.code == nil) && e.message.contains("still starting"))
                if warming, ContinuousClock.now < deadline {
                    try await Task.sleep(for: Self.promptRetry)
                    continue
                }
                if warming || Self.notReady(e) {
                    _ = try await call("pane.send_text", ["pane_id": .string(paneID), "text": .string("\u{1b}[200~\(text)\u{1b}[201~")], keyed: true)
                    do {
                        try await Task.sleep(for: .milliseconds(150))
                        _ = try await call("pane.send_keys", ["pane_id": .string(paneID), "keys": ["enter"]], keyed: true)
                        return
                    } catch let e as CancellationError {
                        throw e
                    } catch let e as DeliveryUnknown {
                        throw e
                    } catch {
                        throw DeliveryUnknown(reason: error.localizedDescription)
                    }
                }
                throw e
            }
        }
    }

    /// The agent's command as typed into its shell when herdr can't start
    /// it: each argument quoted where the shell would read it otherwise
    /// (`opus[1m]` is a glob to zsh).
    nonisolated static func typedCommand(_ agent: AgentKind, args: [String]) -> String {
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./=:,@+%")
        let words = args.map { a in
            !a.isEmpty && !a.hasPrefix("=") && a.unicodeScalars.allSatisfy(plain.contains) ? a : "'" + a.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }
        return ([agent.rawValue] + words).joined(separator: " ")
    }

    /// What a new chat of `agent` can start on (GET /api/herdr/models?agent=),
    /// and on what it starts with no flags, in `cwd` where it is known (a
    /// project's settings count); kept a few minutes per agent and folder:
    /// pi lists hundreds of models. Nil when the computer can't say.
    func launchOptions(_ agent: AgentKind, cwd: String? = nil, fast: Bool = false) async -> AgentLaunch? {
        let cwd = cwd.flatMap { $0.hasPrefix("/") ? $0 : nil }
        let key = Self.launchKey(agent, cwd: cwd)
        if let hit = launchCache[key], hit.at.timeIntervalSinceNow > -300 { return hit.launch }
        var c = URLComponents()
        c.path = "/api/herdr/models"
        c.queryItems = [URLQueryItem(name: "agent", value: agent.rawValue)]
            + (cwd.map { [URLQueryItem(name: "cwd", value: $0)] } ?? [])
            + (fast ? [URLQueryItem(name: "fast", value: "1")] : [])
        // A "+" in a folder's name would read as a space.
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let path = c.string, let r = try? await backend.get(path), r.isOK,
              let j = r.json, j["models"]?.array != nil else { return nil }
        let launch = AgentLaunch(j)
        if !launch.loading && (!launch.models.isEmpty || !launch.canPick) {
            launchCache[key] = (Date(), launch)
        }
        return launch
    }

    /// The last answer, however old: what to show while asking again.
    func heldLaunch(_ agent: AgentKind, cwd: String?) -> AgentLaunch? { launchCache[Self.launchKey(agent, cwd: cwd)]?.launch }

    private static func launchKey(_ agent: AgentKind, cwd: String?) -> String {
        agent.rawValue + "\u{0}" + (cwd.flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "")
    }

    @ObservationIgnored private var launchCache: [String: (at: Date, launch: AgentLaunch)] = [:]

    /// herdr's answer to `agent.start` in a pane whose shell isn't at its
    /// prompt yet.
    nonisolated static func shellNotReady(_ e: AgentError) -> Bool {
        e.message.contains("not an available shell")
    }

    /// herdr's answer to a method it doesn't know, or an older Mac's to one
    /// it doesn't let the phone call.
    nonisolated static func lacksMethod(_ e: AgentError) -> Bool {
        e.message.contains("unknown variant") || e.message.contains("not available from the phone")
    }

    // MARK: Pull requests

    @ObservationIgnored private var prLoop: Task<Void, Never>?
    /// Bumped to ask again before the minute is up.
    @ObservationIgnored private var prAsk = 0
    /// False once the computer's Biny turned GET /api/herdr/prs away.
    @ObservationIgnored private var prsSupported = true

    /// The PR on a tab's row: its agent's pane's, else any of its panes'.
    func pr(for tab: HerdrTab) -> (pr: HerdrPR, pane: HerdrPane)? { pr(among: snapshot.panes(in: tab)) }
    func pr(among panes: [HerdrPane]) -> (pr: HerdrPR, pane: HerdrPane)? {
        let ordered = panes.filter { $0.agent != nil } + panes.filter { $0.agent == nil }
        for p in ordered { if let pr = prs[p.id] { return (pr, p) } }
        return nil
    }

    /// Ask again now: after a resume, a pull to refresh, a merge.
    func refreshPRs() {
        prAsk += 1
        landedAsk += 1
    }

    /// Once a minute while connected, sooner when asked or when a pane opens
    /// in a folder not yet asked about.
    private func pollPRs() async {
        var folders: Set<String> = []
        var asked = prAsk
        while !Task.isCancelled, prsSupported {
            if available == true, connected, herdrOnline {
                folders = Set(snapshot.panes.compactMap(\.cwd))
                asked = prAsk
                await loadPRs()
            }
            for _ in 0..<30 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                if prAsk != asked { break }
                if connected, !Set(snapshot.panes.compactMap(\.cwd)).isSubset(of: folders) { break }
            }
        }
    }

    private func loadPRs() async {
        prsSeq += 1
        let seq = prsSeq
        guard let r = try? await backend.get("/api/herdr/prs") else { return }
        guard seq == prsSeq else { return }
        guard r.isOK, let map = r.json?["prs"]?.object else {
            // An older Biny answers with its web app, or 404.
            if r.status == 404 || (r.isOK && r.json?["prs"] == nil) { prsSupported = false }
            return
        }
        let next = map.compactMapValues(HerdrPR.init)
        if next != prs { prs = next }
    }

    // MARK: Landed in the default branch

    @ObservationIgnored private var landedLoop: Task<Void, Never>?
    @ObservationIgnored private var landedAsk = 0
    @ObservationIgnored private var landedSupported = true
    @ObservationIgnored private var landedSeq = 0

    /// Whether a tab's work is in origin's default branch: its agent's
    /// pane's folder, else any of its panes'.
    func landed(for tab: HerdrTab) -> HerdrLanded? { landed(among: snapshot.panes(in: tab)) }
    /// The tab's panes as the caller has them: a list's row reading this
    /// snapshot was built again on every change of herdr's state (PM-382).
    func landed(among panes: [HerdrPane]) -> HerdrLanded? {
        let ordered = panes.filter { $0.agent != nil } + panes.filter { $0.agent == nil }
        for p in ordered { if let l = landed[p.id] { return l } }
        return nil
    }

    /// Every 20 seconds while connected (git only, no network, cached a
    /// while by the computer), sooner when asked or when a pane opens in a
    /// folder not yet asked about.
    private func pollLanded() async {
        var folders: Set<String> = []
        var asked = landedAsk
        while !Task.isCancelled, landedSupported {
            if available == true, connected, herdrOnline {
                folders = Set(snapshot.panes.compactMap(\.cwd))
                asked = landedAsk
                await loadLanded()
            }
            for _ in 0..<10 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                if landedAsk != asked { break }
                if connected, !Set(snapshot.panes.compactMap(\.cwd)).isSubset(of: folders) { break }
            }
        }
    }

    private func loadLanded() async {
        landedSeq += 1
        let seq = landedSeq
        guard let r = try? await backend.get("/api/herdr/landed") else { return }
        guard seq == landedSeq else { return }
        guard r.isOK, let map = r.json?["landed"]?.object else {
            // An older Biny answers with its web app, or 404.
            if r.status == 404 || (r.isOK && r.json?["landed"] == nil) { landedSupported = false }
            return
        }
        let next = map.compactMapValues(HerdrLanded.init)
        if next != landed { landed = next }
    }

    // MARK: Workspace logos

    @ObservationIgnored private var iconLoop: Task<Void, Never>?
    /// The data: URL each logo was decoded from, so an unchanged answer
    /// decodes nothing.
    @ObservationIgnored private var iconURLs: [String: String] = [:]

    /// Every five minutes while connected (a logo rarely changes), and at
    /// once when a workspace or pane opens in a folder not asked about yet.
    private func pollIcons() async {
        var folders: Set<String> = []
        let iconFolders: () -> Set<String> = {
            Set(self.snapshot.workspaces.compactMap(\.folder) + self.snapshot.panes.compactMap(\.cwd))
        }
        while !Task.isCancelled {
            if available == true, connected, herdrOnline {
                folders = iconFolders()
                if await !loadIcons() { return }
            }
            for _ in 0..<150 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                if connected, !iconFolders().isSubset(of: folders) { break }
            }
        }
    }

    /// False when the computer's Biny doesn't know the route.
    private func loadIcons() async -> Bool {
        guard let r = try? await backend.get("/api/herdr/workspace-icons") else { return true }
        guard r.isOK, let map = r.json?["icons"]?.object else {
            return !(r.status == 404 || (r.isOK && r.json?["icons"] == nil))
        }
        let urls = map.compactMapValues(\.string)
        guard urls != iconURLs else { return true }
        var next: [String: UIImage] = [:]
        for (ws, url) in urls {
            if url == iconURLs[ws], let old = workspaceIcons[ws] { next[ws] = old; continue }
            if let img = Self.dataImage(url) { next[ws] = img }
        }
        iconURLs = urls
        workspaceIcons = next
        return true
    }

    /// A data: URL's picture, at the screen's scale for a 24pt tile.
    static func dataImage(_ url: String) -> UIImage? {
        guard url.hasPrefix("data:"), let comma = url.firstIndex(of: ","),
              let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
              let img = UIImage(data: data, scale: 3) else { return nil }
        return img
    }

    // MARK: Goals and loops

    @ObservationIgnored private var ongoingLoop: Task<Void, Never>?
    @ObservationIgnored private var ongoingAsk = 0
    /// False once the computer's Biny turned GET /api/herdr/ongoing away:
    /// an older one, so no chip, no sheet, and no asking again.
    private(set) var ongoingSupported = true

    /// The goal or loop on a tab's row: its agent's pane's.
    func rowOngoing(for tab: HerdrTab) -> HerdrOngoing? { rowOngoing(among: snapshot.panes(in: tab)) }
    func rowOngoing(among panes: [HerdrPane]) -> HerdrOngoing? {
        for p in panes where p.agent != nil {
            if let o = ongoing[p.id] { return o }
        }
        return nil
    }

    func refreshOngoing() { ongoingAsk += 1 }

    /// Every 30 seconds while connected, sooner when asked. A goal's checks
    /// and a loop's runs are written by the agent as it works; the chip
    /// only needs to keep up to the half minute.
    private func pollOngoing() async {
        var asked = ongoingAsk
        var loaded = false
        while !Task.isCancelled, ongoingSupported {
            if available == true, connected, herdrOnline {
                asked = ongoingAsk
                await loadOngoing()
                loaded = true
            }
            for _ in 0..<15 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                if ongoingAsk != asked { break }
                // The first answer as soon as the computer is there, not
                // half a minute after the app came up.
                if !loaded, available == true, connected, herdrOnline { break }
            }
        }
    }

    /// Every chat's, or one pane's (a chat just opened, an action just sent).
    func loadOngoing(pane: String? = nil) async {
        guard ongoingSupported else { return }
        ongoingSeq += 1
        let seq = ongoingSeq
        let path = pane.map { "/api/herdr/ongoing?pane=\($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0)" } ?? "/api/herdr/ongoing"
        guard let r = try? await backend.get(path) else { return }
        guard seq == ongoingSeq else { return }
        guard r.isOK, let map = r.json?["ongoing"]?.object else {
            if r.status == 404 || (r.isOK && r.json?["ongoing"] == nil) {
                ongoingSupported = false
                if !ongoing.isEmpty { ongoing = [:] }
            }
            return
        }
        // The computer's clock, against the phone's: a loop's next run is
        // shown as a time of day, and a minute off reads as wrong.
        let skew = r.json?["now"]?.double.map { $0 / 1000 - Date.now.timeIntervalSince1970 } ?? 0
        let fresh = map.compactMapValues { HerdrOngoing($0, skew: abs(skew) > 5 ? skew : 0) }
        var next = ongoing
        if let pane {
            next[pane] = fresh[pane]
        } else {
            next = fresh
        }
        if next != ongoing { ongoing = next }
    }

    /// After a /goal or /loop went to a pane: ask now, and again once the
    /// agent has had a moment to take it.
    func ongoingChanged(pane: String) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            await self?.loadOngoing(pane: pane)
            try? await Task.sleep(for: .seconds(5))
            await self?.loadOngoing(pane: pane)
        }
    }

    // MARK: Swarms

    /// The computer's swarms, as the list needs them: each coordinator's
    /// pane and its workers'. A worker runs in a tab of its own, which the
    /// list shows under its coordinator's row, not again beside it
    /// (X: Miaouqb5l).
    private(set) var swarms: [AgentSwarmTeam] = []
    @ObservationIgnored private var swarmLoop: Task<Void, Never>?
    /// False once the computer's Biny turned GET /api/herdr/swarms away.
    @ObservationIgnored private var swarmsSupported = true

    /// Each swarm worker's tab, to its coordinator's tab.
    var swarmUnder: [String: String] { AgentSwarmTeam.under(snapshot, swarms) }

    /// Every 30 seconds while connected, and soon after a tab opens or
    /// closes: a swarm adding workers opens their tabs.
    private func pollSwarms() async {
        var tabs: Set<String> = []
        while !Task.isCancelled, swarmsSupported {
            if available == true, connected, herdrOnline {
                tabs = Set(snapshot.tabs.map(\.id))
                await loadSwarms()
            }
            for _ in 0..<15 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                if connected, herdrOnline, Set(snapshot.tabs.map(\.id)) != tabs {
                    // Once the swarm saved its new members.
                    try? await Task.sleep(for: .seconds(2))
                    break
                }
            }
        }
    }

    private func loadSwarms() async {
        swarmsSeq += 1
        let seq = swarmsSeq
        guard let r = try? await backend.get("/api/herdr/swarms") else { return }
        guard seq == swarmsSeq else { return }
        guard r.isOK, let list = r.json?["swarms"]?.array else {
            // An older Biny answers with its web app, or 404.
            if r.status == 404 || (r.isOK && r.json?["swarms"] == nil) { swarmsSupported = false }
            return
        }
        var next = list.compactMap(AgentSwarmTeam.init)
        // A legion commander's members, under its row too.
        if let l = try? await backend.get("/api/lead/all"), l.isOK {
            next += AgentSwarmTeam.leadTeams(l.json?["leads"])
        }
        guard seq == swarmsSeq else { return }
        if next != swarms { swarms = next }
    }

    /// Merges the PR a pane's folder is on, the way its repository allows.
    func mergePR(_ pr: HerdrPR, pane: HerdrPane) async throws {
        let r = try await backend.post("/api/herdr/pr/merge", json: ["pane": .string(pane.id), "number": .number(Double(pr.number))])
        if let e = r.json?["error"]?.string ?? r.json?["error"]?["message"]?.string { throw AgentError(message: e) }
        guard r.isOK, r.json?["ok"]?.bool == true else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        refreshPRs()
    }

    /// Asks the pane's agent to read the failed checks and fix them.
    func fixCI(_ pr: HerdrPR, pane: HerdrPane) async throws {
        try await prompt(pane, Self.fixCIPrompt(pr))
    }

    nonisolated static func fixCIPrompt(_ pr: HerdrPR) -> String {
        "The CI checks are failing on PR #\(pr.number). Find the failed run with `gh pr checks \(pr.number)` and read its log with `gh run view <run-id> --log-failed`, fix what broke, then commit and push to this branch."
    }

    private func loadMutes() async {
        mutesSeq += 1
        let seq = mutesSeq
        guard let r = try? await backend.get("/api/herdr/mutes"), r.isOK else { return }
        guard seq == mutesSeq else { return }
        takeMutes(r.json)
    }

    /// False when the answer wasn't a list of mutes.
    @discardableResult
    private func takeMutes(_ json: JSONValue?) -> Bool {
        guard let list = json?["workspaces"]?.array else { return false }
        muted = Set(list.compactMap(\.string))
        mutedTabs = json?["tabs"]?.array.map { Set($0.compactMap(\.string)) }
        return true
    }

    func setMuted(_ workspace: HerdrWorkspace, _ on: Bool) async throws {
        // A folded workspace's others go with it (HerdrSnapshot.fold).
        for id in workspace.ids where id == workspace.id || muted?.contains(id) != on {
            let r = try await backend.put("/api/herdr/mutes", json: ["workspace": .string(id), "muted": .bool(on)])
            guard r.isOK, takeMutes(r.json) else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        }
        // Its agents' notifications already on the lock screen go too.
        if on { AgentNotifications.remove(panes: Set(snapshot.panes.filter { $0.workspaceID == workspace.id }.map(\.id))) }
    }

    func setMuted(_ tab: HerdrTab, _ on: Bool) async throws {
        let r = try await backend.put("/api/herdr/mutes", json: ["tab": .string(tab.id), "muted": .bool(on)])
        guard r.isOK, takeMutes(r.json), mutedTabs != nil else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        if on { AgentNotifications.remove(panes: Set(snapshot.panes(in: tab).map(\.id))) }
    }

    /// Reads the installed agents again, for a menu about to show, so one
    /// installed since shows without reconnecting.
    func loadAgents() async {
        guard available == true else { return }
        agentsSeq += 1
        let seq = agentsSeq
        guard let r = try? await backend.get("/api/herdr/agents"), r.isOK,
              seq == agentsSeq,
              let list = r.json?["installed"]?.array else { return }
        let kinds = Set(list.compactMap(\.string))
        installed = kinds.isEmpty ? nil : kinds
    }

    private func loadPins() async {
        pinsSeq += 1
        let seq = pinsSeq
        guard let r = try? await backend.get("/api/herdr/pins"), r.isOK else { return }
        guard seq == pinsSeq else { return }
        takePins(r.json)
    }

    /// False when the answer wasn't a list of pins.
    @discardableResult
    private func takePins(_ json: JSONValue?) -> Bool {
        guard let list = json?["tabs"]?.array else { return false }
        pinned = list.compactMap(\.string)
        if let wsList = json?["workspaces"]?.array {
            pinnedWorkspaces = wsList.compactMap(\.string)
        }
        return true
    }

    /// Pins a tab last or unpins it. The list changes here at once; if the
    /// Mac refuses, it is read again.
    func setPinned(_ tabID: String, _ on: Bool) async throws {
        let prevTabs = pinned, prevWs = pinnedWorkspaces
        var next = (pinned ?? []).filter { $0 != tabID }
        if on {
            if pinned?.contains(tabID) == true { return }
            next.append(tabID)
        }
        pinsSeq += 1
        pinned = next
        try await putPins(["tab": .string(tabID), "pinned": .bool(on)], rollbackTabs: prevTabs, rollbackWorkspaces: prevWs)
    }

    /// Pins a workspace last or unpins it (including any folded legacy IDs in
    /// `ws.also`). The list changes here at once; if the Mac refuses, it rolls
    /// back and reads the list again.
    func setWorkspacePinned(_ ws: HerdrWorkspace, _ on: Bool) async throws {
        let prevTabs = pinned, prevWs = pinnedWorkspaces
        let ids = Set(ws.ids)
        if on, (pinnedWorkspaces ?? []).contains(where: ids.contains) { return }
        var next = (pinnedWorkspaces ?? []).filter { !ids.contains($0) }
        if on { next.append(ws.id) }
        pinsSeq += 1
        pinnedWorkspaces = next
        let body: JSONValue = (!on && !ws.also.isEmpty)
            ? ["workspaces": .array(next.map(JSONValue.string))]
            : ["workspace": .string(ws.id), "pinned": .bool(on)]
        try await putPins(body, rollbackTabs: prevTabs, rollbackWorkspaces: prevWs)
    }

    /// Notes a chat that moved into Herdr Core and moves its pin and mutes
    /// after it: the new tab takes the old one's place among the pins.
    func takeMoved(_ m: HerdrMoved) {
        moves[m.fromPane] = m.toPane
        let repinWs = !m.toWorkspace.isEmpty && pinnedWorkspaces?.contains(m.fromWorkspace) == true
        var wsPins: [String] = []
        if repinWs {
            for id in pinnedWorkspaces ?? [] {
                let id = id == m.fromWorkspace ? m.toWorkspace : id
                if !wsPins.contains(id) { wsPins.append(id) }
            }
        }
        let repin = !m.toTab.isEmpty && pinned?.contains(m.fromTab) == true
        var pins: [String] = []
        if repin {
            for id in pinned ?? [] {
                let id = id == m.fromTab ? m.toTab : id
                if !pins.contains(id) { pins.append(id) }
            }
        }
        let movedGroup: ThreadGroup? = (!m.toTab.isEmpty && m.fromTab != m.toTab) ? groups?[m.fromTab] : nil
        let muteTab = !m.toTab.isEmpty && mutedTabs?.contains(m.fromTab) == true && mutedTabs?.contains(m.toTab) != true
        let muteSpace = !m.toWorkspace.isEmpty && muted?.contains(m.fromWorkspace) == true && muted?.contains(m.toWorkspace) != true
        guard repin || repinWs || movedGroup != nil || muteTab || muteSpace else { return }
        Task {
            if repin { try? await setPins(pins) }
            if repinWs { try? await setWorkspacePins(wsPins) }
            if let movedGroup {
                try? await setTabGroup(m.toTab, movedGroup)
                try? await setTabGroup(m.fromTab, nil)
            }
            if muteTab, let r = try? await backend.put("/api/herdr/mutes", json: ["tab": .string(m.toTab), "muted": .bool(true)]), r.isOK { takeMutes(r.json) }
            if muteSpace, let r = try? await backend.put("/api/herdr/mutes", json: ["workspace": .string(m.toWorkspace), "muted": .bool(true)]), r.isOK { takeMutes(r.json) }
        }
    }

    /// Replaces the whole tab list: pins of tabs that are gone left out, or the
    /// pins the phone kept itself before the Mac kept them.
    func setPins(_ tabs: [String]) async throws {
        let prevTabs = pinned, prevWs = pinnedWorkspaces
        pinsSeq += 1
        pinned = tabs
        try await putPins(["tabs": .array(tabs.map(JSONValue.string))], rollbackTabs: prevTabs, rollbackWorkspaces: prevWs)
    }

    /// Replaces the whole workspace pin list.
    func setWorkspacePins(_ workspaces: [String]) async throws {
        let prevTabs = pinned, prevWs = pinnedWorkspaces
        pinsSeq += 1
        pinnedWorkspaces = workspaces
        try await putPins(["workspaces": .array(workspaces.map(JSONValue.string))], rollbackTabs: prevTabs, rollbackWorkspaces: prevWs)
    }

    private func putPins(_ body: JSONValue, rollbackTabs prevTabs: [String]?, rollbackWorkspaces prevWs: [String]?) async throws {
        do {
            let r = try await backend.put("/api/herdr/pins", json: body)
            guard r.isOK, takePins(r.json) else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        } catch {
            // Immediate exact rollback so offline failures never keep unpersisted pins.
            pinned = prevTabs
            pinnedWorkspaces = prevWs
            await loadPins()
            throw error
        }
    }

    private func loadGroups() async {
        groupsSeq += 1
        let seq = groupsSeq
        guard let r = try? await backend.get("/api/herdr/groups"), r.isOK else { return }
        guard seq == groupsSeq else { return }
        takeGroups(r.json)
    }

    @discardableResult
    private func takeGroups(_ json: JSONValue?) -> Bool {
        guard let raw = json?["groups"]?.object else { return false }
        var next: [String: ThreadGroup] = [:]
        for (tabID, val) in raw {
            let tid = tabID.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !tid.isEmpty,
                  let o = val.object,
                  let id = o["id"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty,
                  let name = o["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { continue }
            next[tid] = ThreadGroup(id: id, name: name)
        }
        groups = next
        return true
    }

    func setTabGroup(_ tabID: String, _ group: ThreadGroup?) async throws {
        let prev = groups
        var next = groups ?? [:]
        let body: JSONValue
        if let group {
            next[tabID] = group
            body = ["tab": .string(tabID), "group": ["id": .string(group.id), "name": .string(group.name)]]
        } else {
            next.removeValue(forKey: tabID)
            body = ["tab": .string(tabID), "group": .null]
        }
        groupsSeq += 1
        groups = next
        try await putGroups(body, rollback: prev)
    }

    func renameGroup(_ groupID: String, to name: String) async throws {
        let prev = groups
        if var next = groups {
            for (tabID, g) in next where g.id == groupID {
                next[tabID] = ThreadGroup(id: groupID, name: name)
            }
            groups = next
        }
        groupsSeq += 1
        try await putGroups(["rename": ["id": .string(groupID), "name": .string(name)]], rollback: prev)
    }

    func dissolveGroup(_ groupID: String) async throws {
        let prev = groups
        if var next = groups {
            next = next.filter { $0.value.id != groupID }
            groups = next
        }
        groupsSeq += 1
        try await putGroups(["dissolve": .string(groupID)], rollback: prev)
    }

    private func putGroups(_ body: JSONValue, rollback prev: [String: ThreadGroup]?) async throws {
        do {
            let r = try await backend.put("/api/herdr/groups", json: body)
            guard r.isOK, takeGroups(r.json) else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        } catch {
            groups = prev
            await loadGroups()
            throw error
        }
    }

    // MARK: Archived chats

    /// Reads the archived chats.
    func loadArchive() async {
        archiveSeq += 1
        let seq = archiveSeq
        guard let r = try? await backend.get("/api/herdr/archive"), r.isOK,
              seq == archiveSeq,
              let list = HerdrArchive(r.json) else { return }
        archive = list
        archivedCount = list.chats.count
    }

    /// Closes the pane's tab on the Mac, kept to open again later.
    /// The count comes over /ws/herdr.
    func archiveChat(_ pane: HerdrPane) async throws {
        let r = try await backend.post("/api/herdr/archive", json: ["pane": .string(pane.id)])
        try Self.archiveError(r)
    }

    /// Opens an archived chat again, in a new tab of its workspace, and
    /// returns its pane once the snapshot shows it (nil if not yet).
    func reopen(_ chat: HerdrArchivedChat) async throws -> String? {
        let r = try await backend.post("/api/herdr/archive/reopen", json: ["id": .string(chat.id)])
        try Self.archiveError(r)
        archiveSeq += 1
        dropArchived(chat.id)
        guard let paneID = r.json?["pane_id"]?.string else { return nil }
        for _ in 0..<60 where snapshot.pane(paneID) == nil {
            try await Task.sleep(for: .milliseconds(100))
        }
        return snapshot.pane(paneID) == nil ? nil : paneID
    }

    /// Forgets an archived chat; its session stays on the Mac.
    /// It leaves the list at once; an error restores the prior snapshot right
    /// away (so offline failures don't drop it silently) before refreshing.
    func forget(_ chat: HerdrArchivedChat) async throws {
        let prevArchive = archive
        let prevCount = archivedCount
        archiveSeq += 1
        dropArchived(chat.id)
        let id = chat.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? chat.id
        do {
            let r = try await backend.delete("/api/herdr/archive/\(id)")
            guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        } catch {
            archive = prevArchive
            archivedCount = prevCount
            await loadArchive()
            throw error
        }
    }

    /// Forgets every chat of `chats` at once (Discord: 许浩然: a long archive
    /// was one row at a time). One DELETE each, as forget's, so a Mac on an
    /// older Biny takes it too. They leave the list at once; a failure
    /// reads the list back, so the ones still archived show again.
    func forgetAll(_ chats: [HerdrArchivedChat]) async throws {
        guard !chats.isEmpty else { return }
        archiveSeq += 1
        for chat in chats { dropArchived(chat.id) }
        var failed: Error?
        for chat in chats {
            let id = chat.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? chat.id
            do {
                let r = try await backend.delete("/api/herdr/archive/\(id)")
                if !r.isOK { failed = AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
            } catch {
                failed = error
            }
        }
        if let failed {
            await loadArchive()
            throw failed
        }
    }

    private func dropArchived(_ id: String) {
        guard archive?.chats.contains(where: { $0.id == id }) == true else { return }
        archive?.chats.removeAll { $0.id == id }
        archivedCount = archive?.chats.count
    }

    /// The Mac answers a refused archive call with `{error}`, with 200 when
    /// it's the chat, not the request, that can't be.
    private static func archiveError(_ r: HTTPResponse) throws {
        if let e = r.json?["error"] {
            throw AgentError(message: e["message"]?.string ?? e["code"]?.string ?? String(localized: "The computer answered with HTTP \(r.status)."))
        }
        guard r.isOK else { throw AgentError(message: String(localized: "The computer answered with HTTP \(r.status).")) }
    }

    func rename(_ tab: HerdrTab, to label: String) async throws {
        try await rpc("tab.rename", ["tab_id": .string(tab.id), "label": .string(label)])
    }

    /// Renames a workspace, and those folded into it, as the desktop's
    /// card menu does (Store.RenameWorkspace).
    func rename(_ workspace: HerdrWorkspace, to label: String) async throws {
        for id in workspace.ids {
            try await rpc("workspace.rename", ["workspace_id": .string(id), "label": .string(label)])
        }
    }

    /// Closes a workspace, and those folded into it: every tab in it
    /// closes and its agents quit (Store.CloseWorkspace).
    func close(_ workspace: HerdrWorkspace) async throws {
        for id in workspace.ids {
            try await rpc("workspace.close", ["workspace_id": .string(id)])
        }
    }

    /// herdr drops a workspace whose last tab closes, so the next chat
    /// there meant making the workspace again (Discord: INNOKSADK). A plain
    /// terminal opens in its folder first and the workspace stays, as
    /// archiving its last chat already does. Closing that terminal, or any
    /// tab with no agent in it, opens no other: it had come back as a new
    /// Tab 1 each time it was closed (Discord: xiaoyumuxi). The workspace
    /// then stays with no tabs, until it is closed itself (keep_workspace;
    /// Discord: Ian).
    func close(_ tab: HerdrTab) async throws {
        if Self.tabRunsAgent(snapshot, tab.id), let keep = Self.keepWorkspaceParams(snapshot, tab) {
            _ = try? await rpc("tab.create", keep)
        }
        try await rpc("tab.close", ["tab_id": .string(tab.id), "keep_workspace": true])
    }

    /// Whether an agent runs in a pane of tab `id`.
    static func tabRunsAgent(_ snap: HerdrSnapshot, _ id: String) -> Bool {
        snap.panes.contains { $0.tabID == id && !($0.agent ?? "").isEmpty }
    }

    /// The tab.create that keeps `tab`'s workspace once it closes; nil when
    /// the workspace has another tab.
    static func keepWorkspaceParams(_ snap: HerdrSnapshot, _ tab: HerdrTab) -> [String: JSONValue]? {
        let wid = tab.workspaceID
        guard !wid.isEmpty,
              !snap.tabs.contains(where: { $0.workspaceID == wid && $0.id != tab.id }),
              !snap.panes.contains(where: { $0.workspaceID == wid && $0.tabID != tab.id })
        else { return nil }
        var params: [String: JSONValue] = ["workspace_id": .string(wid), "focus": false]
        let cwd = snap.workspace(wid)?.folder.flatMap { $0.isEmpty ? nil : $0 }
            ?? snap.panes.first(where: { $0.tabID == tab.id && !($0.cwd ?? "").isEmpty })?.cwd
        if let cwd {
            params["cwd"] = .string(cwd)
        }
        return params
    }

    /// Moves a tab to `offset` among its workspace's tabs. The offset
    /// counts as a list's onMove counts it, before the tab is taken out,
    /// which is how herdr's tab.move counts too. The new order shows at
    /// once; a failed move is undone by the next snapshot.
    func move(_ tab: HerdrTab, to offset: Int) async throws {
        snapshot.tabs = Self.moving(tab.id, to: offset, in: snapshot.tabs, id: \.id) { $0.workspaceID == tab.workspaceID }
        try await rpc("tab.move", ["tab_id": .string(tab.id), "insert_index": .number(Double(offset))])
    }

    /// The same for a workspace among all of them.
    func move(_ workspace: HerdrWorkspace, to offset: Int) async throws {
        snapshot.workspaces = Self.moving(workspace.id, to: offset, in: snapshot.workspaces, id: \.id) { _ in true }
        try await rpc("workspace.move", ["workspace_id": .string(workspace.id), "insert_index": .number(Double(offset))])
    }

    /// `items` with the one named `moved` put at `offset` among those that
    /// are `inGroup`, the rest left where they are.
    static func moving<T>(_ moved: String, to offset: Int, in items: [T], id: (T) -> String, inGroup: (T) -> Bool) -> [T] {
        var group = items.filter(inGroup)
        guard let from = group.firstIndex(where: { id($0) == moved }) else { return items }
        let item = group.remove(at: from)
        group.insert(item, at: min(max(offset > from ? offset - 1 : offset, 0), group.count))
        var next = group.makeIterator()
        return items.map { inGroup($0) ? next.next()! : $0 }
    }

    /// Puts an image, or any file under `name`, on the Mac; returns its path there.
    func upload(_ data: Data, mimeType: String, name: String? = nil) async throws -> String {
        var c = URLComponents()
        c.path = "/api/herdr/upload"
        if let name { c.queryItems = [URLQueryItem(name: "name", value: name)] }
        // A named file is bytes to the computer: sent as application/json, say,
        // the server's JSON parser would take it before the upload saw it.
        let r = try await backend.request("POST", c.string ?? c.path, headers: ["content-type": name == nil ? mimeType : "application/octet-stream"], body: data)
        guard r.isOK, let path = r.json?["path"]?.string else {
            // An older Biny on the Mac takes images only.
            if r.status == 415, name != nil { throw AgentError(message: String(localized: "Update Biny on your computer to send files.")) }
            throw AgentError(message: r.json?["error"]?.string ?? "Upload failed (HTTP \(r.status)).")
        }
        return path
    }

    /// A file too big for one request through the relay (32 MiB a message)
    /// goes up in parts, appended in order on the Mac.
    func upload(file url: URL, mimeType: String, name: String) async throws -> String {
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        let part = 8 * 1024 * 1024
        if data.count <= part { return try await upload(data, mimeType: mimeType, name: name) }
        let id = UUID().uuidString
        var offset = 0
        while offset < data.count {
            let end = min(offset + part, data.count)
            let done = end == data.count
            var c = URLComponents()
            c.path = "/api/herdr/upload"
            c.queryItems = [
                URLQueryItem(name: "name", value: name), URLQueryItem(name: "upload", value: id),
                URLQueryItem(name: "offset", value: String(offset)),
            ] + (done ? [URLQueryItem(name: "done", value: "1")] : [])
            let r = try await backend.request("POST", c.string ?? c.path, headers: ["content-type": "application/octet-stream"], body: data.subdata(in: offset..<end))
            guard r.isOK else {
                if r.status == 415 { throw AgentError(message: String(localized: "Update Biny on your computer to send files.")) }
                throw AgentError(message: r.json?["error"]?.string ?? "Upload failed (HTTP \(r.status)).")
            }
            if done {
                guard let path = r.json?["path"]?.string else { throw AgentError(message: String(localized: "Upload failed.")) }
                return path
            }
            // An older Biny saves each part as a file of its own.
            guard r.json?["received"] != nil else { throw AgentError(message: "Update Biny on your computer to send videos.") }
            offset = end
        }
        throw AgentError(message: String(localized: "Upload failed."))
    }

    /// The first string found under `key` anywhere in a value.
    private static func first(_ key: String, in value: JSONValue) -> String? {
        switch value {
        case .object(let o):
            if let s = o[key]?.string { return s }
            for v in o.values { if let s = first(key, in: v) { return s } }
            return nil
        case .array(let a):
            for v in a { if let s = first(key, in: v) { return s } }
            return nil
        default:
            return nil
        }
    }
}

/// One agent pane's conversation: a page of history, older pages on demand,
/// and live items from /ws/herdr/chat.
@MainActor
@Observable
final class AgentChatModel {
    @ObservationIgnored private let greetings = Christmas.GreetingScan()
    /// Who said Merry Christmas here, while it is Christmas.
    var greeting: Christmas.Greeting {
        Christmas.isOn() ? greetings.find(items, sending: sending, pane: paneID) : Christmas.Greeting()
    }

    enum Phase: Equatable {
        case loading
        case ready
        /// The pane has no transcript the app can read (another agent, or none yet).
        case unavailable(String)
        case failed(String)
    }

    /// What the Mac tried when it couldn't tell which session a pane is in
    /// (a Codex pane's `error.detail`), so the empty chat can say why.
    struct SessionMiss: Equatable, Sendable {
        var cwd: String
        var searched: [String]
        /// A session in the folder the pane could have started, and the
        /// other panes that could have started it as well.
        var thread: String?
        var rivals: [String]

        init?(_ json: JSONValue?) {
            guard let cwd = json?["cwd"]?.string else { return nil }
            self.cwd = cwd
            searched = json?["searched"]?.array?.compactMap(\.string) ?? []
            thread = json?["thread"]?.string
            rivals = json?["rivals"]?.array?.compactMap(\.string) ?? []
        }
    }

    let paneID: String
    private(set) var items: [HerdrChatItem] = []
    private(set) var phase: Phase = .loading
    private(set) var miss: SessionMiss?
    private(set) var loadingOlder = false
    /// Bumped when new items arrive at the bottom, so the view can follow.
    private(set) var appendCount = 0
    /// When each reply that came in live while the pane was followed
    /// arrived: it flows in (RevealMarkdown) instead of popping in. Not
    /// watched: a row reads it as it draws. Handed down as a dictionary, it
    /// changed with every reply and drew every reply on screen again.
    let arrivals = HerdrArrivals()
    /// Sent while the agent works, not taken in yet.
    private(set) var queued: [HerdrQueuedMessage] = []
    /// The session's latest todo list (from `/api/herdr/chat` and `/ws/herdr/chat` `todos`).
    private(set) var todos: [AgentPlan.Step] = []
    private(set) var hasServerTodos = false
    /// The model and effort the session runs on; empty for other agents.
    private(set) var settings = HerdrAgentSettings()
    /// Sent from the phone and shown at once, before the transcript or the
    /// queue has it: a slow tunnel must not make a sent message look lost.
    private(set) var sending: [HerdrChatItem] = []
    /// The last row the chat held when each shown message was sent (by
    /// its id): a fresh page has the message only after that row.
    @ObservationIgnored private var sentAfter: [String: String] = [:]
    /// Counts sends: what the chat animates on, so a sent message moves in
    /// but its swap for the real one doesn't.
    private(set) var sendSeq = 0
    /// The sent words flying from the composer to their bubble.
    let flight = SendFlight()
    /// How many items at the front came from "Load earlier". The view lays
    /// those out lazily; the boundary never moves as new items arrive.
    private(set) var olderCount = 0
    /// The pane moved to another session: the next load starts over.
    private var mustReplace = true
    /// When the Mac began saying, of a chat with messages on screen, that
    /// it has none (missGrace).
    @ObservationIgnored private var missSince: Date?
    /// How long the Mac may say a chat with messages has no conversation
    /// before they go. Its herdr read can miss the pane for a moment, and
    /// the agent's session can be unknown for a moment while herdr looks
    /// again; the chat emptied out each time. An agent that quit for real
    /// still clears it, a little later.
    @ObservationIgnored var missGrace: TimeInterval = 10
    @ObservationIgnored var retryBase: Duration = .seconds(1)
    @ObservationIgnored var retryMax: Duration = .seconds(5)
    @ObservationIgnored var fastRetryBase: Duration = .milliseconds(250)
    @ObservationIgnored var settleWindow: Duration = .seconds(2)

    private enum LoadOutcome {
        case loaded
        case missed
        case linkDrop
    }

    private static func backoff(_ base: Duration, max maxDuration: Duration, attempt: Int) -> Duration {
        guard attempt > 0, base < maxDuration else { return min(base, maxDuration) }
        return min(base * (1 << min(attempt, 10)), maxDuration)
    }

    /// Whether a chat with messages keeps them through the error its latest
    /// read got. A reading error and a pane the Mac can't find say nothing
    /// about the session, so they never empty it; the rest do once they
    /// outlast grace.
    static func keepsThrough(_ code: String, since: inout Date?, now: Date, grace: TimeInterval) -> Bool {
        if code == "read_failed" || code == "pane_not_found" { return true }
        let first = since ?? now
        since = first
        return now.timeIntervalSince(first) < grace
    }
    /// The most rows the chat takes in after its latest page while the
    /// reader follows the end. Those rows are laid out whole, not lazily, so
    /// a weeks-long agy session kept open (or opened again after hours of
    /// work) grew that part by thousands of rows, each new one redoing them
    /// all, and the phone lagged and ran hot (X: @Orz_C). Past it, the chat
    /// starts again from the latest page, the rest a scroll up.
    static let liveMax = 200
    /// The rows after "Load earlier"'s when the chat last started over.
    @ObservationIgnored private var liveBase = 0
    /// The reader is at the end of the chat, as the view says: rows far
    /// above can go without moving anything they read.
    @ObservationIgnored var readerAtEnd = true
    private var liveTooLong: Bool { items.count - olderCount - liveBase > Self.liveMax }
    /// The session the items are from, as the Mac said.
    private var session: String?
    /// The session the rows on screen were read from: `session` moves on
    /// first, and its rows come with the page after.
    @ObservationIgnored private var shownSession: String?
    /// Bumped when the history starts over, so an older page asked for
    /// before it is dropped.
    private(set) var generation = 0

    private var start: Int64 = 0
    private var end: Int64 = 0
    private var index: [String: Int] = [:]

    var hasOlder: Bool { start > 0 }

    /// Every message the reader sent in the session, as the Mac lists them:
    /// the rail's marks. The items hold only the pages read so far, so marks
    /// taken from them left the earlier messages out and numbered the rest
    /// from there. Nil until the Mac answers, or from a Mac without the list.
    private(set) var turns: [TurnRailMark]?
    @ObservationIgnored private var turnsKey: String?
    @ObservationIgnored private var turnsLoading = false

    func has(_ id: String) -> Bool { index[id] != nil }

    /// Asks the Mac for the list again when there is something new to list:
    /// another session, or another message sent.
    private func refreshTurns(_ backend: any Backend) async {
        while !turnsLoading {
            let key = "\(session ?? "")\u{1F}\(items.last { $0.kind == .user }?.id ?? "")"
            guard key != turnsKey, phase == .ready else { return }
            turnsLoading = true
            defer { turnsLoading = false }
            var c = URLComponents()
            c.path = "/api/herdr/chat/turns"
            c.queryItems = [URLQueryItem(name: "pane", value: paneID)]
            let asked = generation
            guard let r = try? await backend.get(c.string ?? c.path) else { return }
            guard asked == generation else { continue }
            turnsKey = key
            // A Mac from before the list: the rail keeps to what is loaded.
            guard r.isOK, let json = r.json, json["error"] == nil, let list = json["turns"]?.array else {
                turns = nil
                return
            }
            let fresh = list.compactMap { t -> TurnRailMark? in
                guard let id = t["id"]?.string else { return nil }
                return TurnRailMark(id: id, text: AgentQueuedStack.display(t["text"]?.string ?? ""))
            }
            if fresh != turns { turns = fresh }
        }
    }

    // MARK: Recaps (AgentRecap.swift)

    /// The session's recaps, oldest first, as the Mac last listed them.
    private(set) var recaps: [HerdrRecap] = []
    /// The session they are of.
    @ObservationIgnored private var recapSession: String?
    @ObservationIgnored private var recapAsking = false
    /// False once the Mac turned /api/herdr/recap away (an older Biny).
    @ObservationIgnored private(set) var recapSupported = true

    /// Takes in what the Mac answered about recaps, unless the chat has
    /// moved on to another session since.
    private func takeRecaps(_ r: HTTPResponse) {
        if r.status == 404 { recapSupported = false; return }
        guard r.isOK, let answer = HerdrRecapAnswer(r.json) else { return }
        if let session, session != answer.sessionID { return }
        recapSession = answer.sessionID
        if answer.recaps != recaps { recaps = answer.recaps }
    }

    /// The pane moved to another session: its recaps aren't this one's.
    private func dropRecaps(unless id: String?) {
        guard recapSession != nil, recapSession != id else { return }
        recapSession = nil
        if !recaps.isEmpty { recaps = [] }
    }

    /// The recaps made so far, shown as soon as the chat opens.
    func loadRecaps(_ backend: any Backend) async {
        guard recapSupported else { return }
        var c = URLComponents()
        c.path = "/api/herdr/recap"
        c.queryItems = [URLQueryItem(name: "pane", value: paneID)]
        guard let r = try? await backend.get(c.string ?? c.path) else { return }
        takeRecaps(r)
    }

    /// Asks the Mac to recap the session, which it does only when something
    /// new happened since the last one. At most once a minute per pane,
    /// never while an ask is out; it can take half a minute.
    func makeRecap(_ backend: any Backend, now: Date = .now) async {
        guard recapSupported, !recapAsking else { return }
        if let last = AgentRecaps.asked[paneID], now.timeIntervalSince(last) < AgentRecaps.interval { return }
        AgentRecaps.asked[paneID] = now
        recapAsking = true
        defer { recapAsking = false }
        guard let r = try? await backend.post("/api/herdr/recap", json: ["pane_id": .string(paneID)]) else { return }
        takeRecaps(r)
    }

    #if DEBUG
    func devTakeRecaps(_ r: HTTPResponse) { takeRecaps(r) }
    func devSetSession(_ id: String?) { session = id }
    #endif

    private let cache: AgentCache?

    /// Starts from the page last seen of this pane, if any, until the Mac
    /// answers. Uses `AgentCache.chatPage` so warm switches hit RAM in O(1)
    /// without synchronous disk I/O or JSON parsing on the main thread.
    init(paneID: String, cache: AgentCache? = nil) {
        self.paneID = paneID
        self.cache = cache
        if let page = cache?.chatPage(paneID) {
            replace(with: page.items)
            start = page.start
        }
    }

    /// The model outlives its page, and a page being built again starts
    /// its own loop while the old one's still runs (or the system shows a
    /// second copy for a moment): one loop reads at a time, and the next
    /// takes over when it ends.
    @ObservationIgnored private var running = false
    var isActive: Bool { running }

    private struct DecodedLatest: Sendable {
        let errorCode: String?
        let miss: SessionMiss?
        let rawPage: JSONValue?
        let page: HerdrChatPage?
        let incomingSession: String?
        let queued: [HerdrQueuedMessage]
        let hasServerTodos: Bool
        let todos: [AgentPlan.Step]
        let settings: HerdrAgentSettings
    }

    /// Parses `/api/herdr/chat` JSON and constructs `HerdrChatItem` models off
    /// the main actor so switching into a busy coding-agent pane does not stall UI frames.
    private nonisolated static func decodeLatest(_ body: Data) async -> DecodedLatest {
        await Task.detached(priority: .userInitiated) {
            let json = JSONValue.parse(body)
            let errorCode = json?["error"]?["code"]?.string
            let miss = errorCode != nil ? SessionMiss(json?["error"]?["detail"]) : nil
            let rawPage = json?["page"]
            let page = HerdrChatPage(rawPage)
            let incomingSession = json?["session_id"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            let queued = HerdrQueuedMessage.list(json?["queued"])
            let parsedTodos = AgentPlan.parse(json?["todos"])
            let settings = HerdrAgentSettings(json?["settings"])
            return DecodedLatest(
                errorCode: errorCode,
                miss: miss,
                rawPage: rawPage,
                page: page,
                incomingSession: incomingSession,
                queued: queued,
                hasServerTodos: parsedTodos != nil,
                todos: parsedTodos ?? [],
                settings: settings
            )
        }.value
    }

    private nonisolated static func decodePage(_ body: Data) async -> HerdrChatPage? {
        await Task.detached(priority: .userInitiated) {
            HerdrChatPage(JSONValue.parse(body)?["page"])
        }.value
    }

    func run(_ backend: any Backend) async {
        while running {
            if Task.isCancelled { return }
            try? await Task.sleep(for: .milliseconds(150))
        }
        running = true
        missSince = nil
        defer { running = false }
        var failStreak = 0
        var fastStreak = 0
        while !Task.isCancelled {
            if AppPresence.inBackground {
                await AppPresence.waitUntilActive()
                // Time spent in the background must not eat the transient-miss grace.
                missSince = nil
                failStreak = 0
                fastStreak = 0
                continue
            }
            let outcome = await loadLatest(backend)
            if outcome == .loaded {
                await refreshTurns(backend)
            }
            // A new chat has no transcript until its first message: keep
            // asking, so what is sent next shows without leaving the chat.
            // An ask the link dropped is asked again soon, not after the
            // wait for a nudge: back from a lost link the chat sat on "No
            // conversation yet" for most of a minute with the agent at work.
            if case .unavailable = phase {
                failStreak = 0
                fastStreak = 0
                if outcome != .linkDrop { await waitForNudge() } else { try? await Task.sleep(for: retryBase * 2) }
                continue
            }
            // A first load that failed (the tunnel still coming up) left the
            // page from the cache on screen: ending here froze the chat on
            // that old page while the agent went on (Discord: jplay0647).
            guard phase == .ready else {
                fastStreak = 0
                try? await Task.sleep(for: retryBase * 2)
                continue
            }
            if outcome != .loaded && mustReplace {
                let wait = Self.backoff(retryBase, max: retryMax, attempt: failStreak)
                failStreak += 1
                fastStreak = 0
                try? await Task.sleep(for: wait)
                continue
            }
            if outcome == .loaded {
                failStreak = 0
            }
            let followStart = ContinuousClock.now
            let changed = await follow(backend)
            if ContinuousClock.now - followStart >= settleWindow {
                fastStreak = 0
                failStreak = 0
            }
            if changed {
                mustReplace = true
            }
            if changed || mustReplace {
                if outcome != .loaded {
                    let wait = Self.backoff(retryBase, max: retryMax, attempt: failStreak)
                    failStreak += 1
                    fastStreak = 0
                    try? await Task.sleep(for: wait)
                    continue
                }
                if fastStreak > 0 {
                    let wait = Self.backoff(fastRetryBase, max: retryMax, attempt: fastStreak - 1)
                    try? await Task.sleep(for: wait)
                }
                fastStreak += 1
                continue
            }
            fastStreak = 0
            if outcome != .loaded {
                let wait = Self.backoff(retryBase, max: retryMax, attempt: failStreak)
                failStreak += 1
                try? await Task.sleep(for: wait)
            } else {
                try? await Task.sleep(for: retryBase)
            }
        }
    }

    private var nudges = 0
    private var working = false
    @ObservationIgnored private var activeSocket: (any BackendSocket)?

    /// Something about the pane changed (its session, its status, a message
    /// sent) that may mean a transcript now exists.
    func nudge() { nudges += 1 }

    /// Tracks whether the pane's agent is actively working so an unavailable
    /// chat retries promptly while its session/transcript is created.
    func setWorking(_ value: Bool) {
        guard working != value else { return }
        working = value
        if value { nudges += 1 }
    }

    /// Immediately restarts the live stream when the snapshot reports a
    /// different non-empty session for this pane than the model holds.
    func syncSession(_ id: String?) {
        guard let id, !id.isEmpty, let current = session, current != id else { return }
        mustReplace = true
        nudges += 1
        let s = activeSocket
        activeSocket = nil
        if let s { Task { await s.close() } }
    }

    /// Waits for a nudge, or a while in case none comes, before asking the
    /// Mac again; the snapshot already says when anything happens.
    private func waitForNudge() async {
        let seen = nudges
        let retrySoon: Bool
        if working, case .unavailable(let code) = phase, code == "no_agent_session" || code == "transcript_not_found" {
            retrySoon = true
        } else {
            retrySoon = false
        }
        let steps = retrySoon ? 4 : 30
        for _ in 0..<steps where nudges == seen && !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(500))
        }
        // The transcript file lands a moment after the status turns.
        if nudges != seen { try? await Task.sleep(for: .milliseconds(400)) }
    }

    /// Max page size `/api/herdr/chat` serves when seeking an older turn.
    static let seekPageLimit = 400

    private func chatPath(before: Int64? = nil, since: Int64? = nil, limit: Int = 60) -> String {
        var c = URLComponents()
        c.path = "/api/herdr/chat"
        c.queryItems = [URLQueryItem(name: "pane", value: paneID), URLQueryItem(name: "limit", value: String(limit))]
        if let before { c.queryItems?.append(URLQueryItem(name: "before", value: String(before))) }
        if let since { c.queryItems?.append(URLQueryItem(name: "since", value: String(since))) }
        return c.string ?? c.path
    }

    /// Returns `.loaded` when a page was applied, `.linkDrop` when the link
    /// dropped before the Mac answered, and `.missed` otherwise.
    private func loadLatest(_ backend: any Backend, allowSince: Bool = true) async -> LoadOutcome {
        do {
            // Holding the chat up to `end`, ask for everything after it: a
            // Mac that knows `since` answers with all that came meanwhile, so
            // nothing is skipped however long the link was down.
            let resume = allowSince && !mustReplace && !items.isEmpty && end > 0
            let r = try await backend.get(chatPath(since: resume ? end : nil))
            let decoded = await Self.decodeLatest(r.body)
            if let code = decoded.errorCode {
                // A chat with messages on screen keeps them through a miss
                // that may be a moment's (keepsThrough): emptied at once,
                // the whole conversation vanished for a herdr read that
                // timed out on the Mac.
                if !items.isEmpty && Self.keepsThrough(code, since: &missSince, now: Date(), grace: missGrace) { return .missed }
                // No conversation now (the agent quit, or a new one hasn't
                // written yet): what comes next is another session's, not
                // more of this one (X: duoyuli_x).
                if code != "read_failed" {
                    mustReplace = true
                    session = nil
                    hasServerTodos = false
                    todos = []
                    dropRecaps(unless: nil)
                    // The next session's first message shows on its own,
                    // not under the last session's talk.
                    if !items.isEmpty {
                        replace(with: [])
                        olderCount = 0
                        start = 0
                        end = 0
                        generation += 1
                    }
                    turns = nil
                    turnsKey = nil
                }
                miss = decoded.miss
                phase = .unavailable(code)
                return .missed
            }
            guard let raw = decoded.rawPage, let page = decoded.page else {
                if items.isEmpty { phase = .failed(String(localized: "The computer answered with HTTP \(r.status).")) }
                return .missed
            }
            let incomingSession = decoded.incomingSession
            let sessionChanged = incomingSession != nil && session != nil && session != incomingSession
            let shrank = end > 0 && page.end < end
            // A `since=` request asks for a delta after `end`, never a full
            // page: if the session changed meanwhile (e.g. an agy rewind
            // branch flip), the file shrank/was replaced, a reset was requested
            // in flight, too many rows arrived, or an empty gap came back,
            // re-fetch the latest full page once.
            if resume && (mustReplace || sessionChanged || shrank || page.items.count > Self.liveMax || (end > 0 && page.start > end && page.items.isEmpty)) {
                if sessionChanged {
                    session = incomingSession
                    dropRecaps(unless: incomingSession)
                    turns = nil
                    turnsKey = nil
                }
                mustReplace = true
                return await loadLatest(backend, allowSince: false)
            }
            // Another session than the one shown, though no stream said so
            // (the link dropped while the pane moved on): merged, the new
            // session's page sat below the old one's whole talk.
            if let id = incomingSession {
                if let held = session, held != id {
                    mustReplace = true
                    turns = nil
                    turnsKey = nil
                }
                session = id
                dropRecaps(unless: id)
            }
            // More arrived while the link was down than one page holds: the
            // page starts past what was followed, and merging it left the
            // messages between out with nothing to show they were missing.
            // Start over from the page, the older ones a scroll up.
            let gap = !items.isEmpty && end > 0 && page.start > end
            let replaced = mustReplace || items.isEmpty || gap || shrank
            // The session on screen read back with nothing in it: its file is
            // being written over (an agent compacting its context). Taken at
            // once, the whole conversation went, and the page was blank until
            // the next read. Asked again shortly; what stays empty is empty.
            if replaced, page.items.isEmpty, !items.isEmpty, session != nil, session == shownSession,
               Self.keepsThrough("empty_page", since: &missSince, now: Date(), grace: missGrace) {
                mustReplace = true
                return .missed
            }
            if replaced {
                replace(with: page.items)
                if gap { appendCount += 1 }
                olderCount = 0
                start = page.start
                // Another session is another file: following it from the old
                // file's offset replayed its history at the bottom of the chat.
                end = page.end
                generation += 1
                mustReplace = false
                liveBase = items.count
            } else {
                // A link that dropped and came back: what is on screen stays,
                // and what arrived meanwhile joins it.
                let before = items.count
                for item in page.items { upsert(item) }
                if items.count != before { appendCount += 1 }
                end = max(end, page.end)
            }
            shownSession = session
            setQueued(decoded.queued)
            hasServerTodos = decoded.hasServerTodos
            if decoded.hasServerTodos {
                todos = decoded.todos
            } else {
                let extracted = AgentPlan.extract(in: page.items)
                if extracted.found {
                    todos = extracted.steps
                } else if replaced {
                    todos = []
                }
            }
            settings = decoded.settings
            phase = .ready
            missSince = nil
            // A `since=` response is only a delta (often empty when idle);
            // saving it would overwrite the cached full page with an empty one.
            if !resume || gap {
                cache?.save(chat: raw, parsed: page, pane: paneID)
            }
            return .loaded
        } catch {
            // Cancelled (the link was rebuilt and `run` starts over on the
            // new one) or the link dropped: the connection banner says so,
            // and the chat keeps loading rather than turning into "couldn't
            // load" with Swift's own English for a cancelled task.
            if error.isLinkDrop {
                missSince = nil
                return .linkDrop
            }
            if items.isEmpty { phase = .failed(error.localizedDescription) }
            return .missed
        }
    }

    /// Follows the transcript until the socket closes. Returns true when the
    /// pane moved to another session, or the chat grew past `liveMax` under
    /// a reader at its end, and the history must be reloaded.
    private static let silenceLimit: Duration = .seconds(30)
    private static let untickedSilenceLimit: Duration = .seconds(90)
    @ObservationIgnored private var heard = ContinuousClock.now
    @ObservationIgnored private var ticks = false

    private func follow(_ backend: any Backend) async -> Bool {
        var c = URLComponents()
        c.path = "/ws/herdr/chat"
        c.queryItems = [URLQueryItem(name: "pane", value: paneID), URLQueryItem(name: "from", value: String(end))]
        guard let s = try? await backend.socket(path: c.string ?? c.path) else { return false }
        activeSocket = s
        // A Mac that ticks says something every 10s. Over the relay a stream
        // whose far side is gone stays open and silent (the tunnel's
        // heartbeat only reaches the relay), and the chat stopped showing new
        // messages: past this much silence it is dropped, and the reload
        // fills in what came meanwhile.
        heard = .now
        ticks = false
        let watchdog = Task { [weak self, weak s] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard !Task.isCancelled, let self else { return }
                // A stream that never ticked: a Mac too old to tick, or one
                // whose far side was gone from the start (the Mac restarted
                // under it). Given longer, then reopened all the same.
                let limit = self.ticks ? Self.silenceLimit : Self.untickedSilenceLimit
                if ContinuousClock.now - self.heard > limit {
                    Log.relay.info("herdr chat stream silent; reopening")
                    await s?.close()
                    return
                }
            }
        }
        defer {
            if activeSocket === s { activeSocket = nil }
            watchdog.cancel()
            Task { await s.close() }
        }
        for await m in s.messages {
            if Task.isCancelled { return false }
            heard = .now
            guard case .text(let text) = m, let j = JSONValue.parse(text) else { continue }
            switch j["type"]?.string {
            case "tick":
                missSince = nil
                ticks = true
                // File shrank/replaced under us, or the Mac has read further than this stream delivered.
                if let e = j["end"]?.double {
                    if end > 0 && Int64(e) < end { return true }
                    if Int64(e) > end { return false }
                }
            case "items":
                missSince = nil
                let fresh = (j["items"]?.array ?? []).compactMap(HerdrChatItem.init)
                let now = Date.now
                for item in fresh where item.kind == .assistant && index[item.id] == nil { arrivals.at[item.id] = now }
                for item in fresh { upsert(item) }
                if let e = j["end"]?.double { end = Int64(e) }
                if !fresh.isEmpty {
                    appendCount += 1
                    let extracted = AgentPlan.extract(in: fresh)
                    if extracted.found { todos = extracted.steps }
                }
                if fresh.contains(where: { $0.kind == .user }) {
                    Task { await refreshTurns(backend) }
                }
                if readerAtEnd && liveTooLong { return true }
            case "todos":
                missSince = nil
                hasServerTodos = true
                todos = AgentPlan.parse(j["todos"]) ?? []
            case "queued":
                missSince = nil
                setQueued(HerdrQueuedMessage.list(j["queued"]))
            case "settings":
                missSince = nil
                settings = HerdrAgentSettings(j["settings"])
            case "step_summary":
                missSince = nil
                ToolGroupSummaryStore.shared.applyJSON(key: j["segment_key"]?.string, json: j["summaries"])
            case "session_changed":
                return true
            default:
                break
            }
        }
        return false
    }

    func resolveStepSummaries(_ backend: any Backend, groups: [AgentChatGroup], working: Bool) async {
        await ToolGroupSummaryStore.shared.resolveHerdr(
            backend: backend,
            paneId: paneID,
            sessionId: session,
            groups: groups,
            working: working
        )
    }

    func loadOlder(_ backend: any Backend, limit: Int = 60) async {
        guard hasOlder, !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        let asked = generation
        guard let r = try? await backend.get(chatPath(before: start, limit: limit)), let page = await Self.decodePage(r.body) else { return }
        // The pane moved to another session meanwhile: this page is the old one's.
        guard asked == generation else { return }
        // Each id once: a row twice in a ForEach is undefined, and a page
        // can overlap what is already here.
        var seen = Set(index.keys)
        let fresh = page.items.filter { seen.insert($0.id).inserted }
        start = page.start
        guard !fresh.isEmpty else { return }
        replace(with: fresh + items)
        olderCount += fresh.count
        if !hasServerTodos && todos.isEmpty {
            let extracted = AgentPlan.extract(in: fresh)
            if extracted.found { todos = extracted.steps }
        }
    }

    /// Loads earlier pages (at `seekPageLimit` items per request) until `id`
    /// is present or history runs out, committing all fetched pages in one
    /// prepend so the transcript does not rebuild on every page.
    func loadUntil(_ id: String, backend: any Backend, maxPages: Int = 100) async -> Bool {
        if has(id) { return true }
        while loadingOlder && !Task.isCancelled && !has(id) {
            try? await Task.sleep(for: .milliseconds(50))
        }
        if has(id) { return true }
        guard hasOlder, !Task.isCancelled else { return false }
        loadingOlder = true
        defer { loadingOlder = false }
        let asked = generation
        var cursor = start
        var seen = Set(index.keys)
        var chunks: [[HerdrChatItem]] = []
        for _ in 0..<maxPages where cursor > 0 && !Task.isCancelled {
            guard let r = try? await backend.get(chatPath(before: cursor, limit: Self.seekPageLimit)),
                  let page = await Self.decodePage(r.body),
                  asked == generation
            else { break }
            let fresh = page.items.filter { seen.insert($0.id).inserted }
            if !fresh.isEmpty { chunks.append(fresh) }
            let next = page.start
            if fresh.contains(where: { $0.id == id }) {
                cursor = next
                break
            }
            if next >= cursor {
                cursor = next
                break
            }
            cursor = next
        }
        guard asked == generation else { return has(id) }
        if cursor < start { start = cursor }
        if !chunks.isEmpty {
            var currentSeen = Set(index.keys)
            var prepended: [HerdrChatItem] = []
            for chunk in chunks.reversed() {
                for item in chunk where currentSeen.insert(item.id).inserted {
                    prepended.append(item)
                }
            }
            if !prepended.isEmpty {
                replace(with: prepended + items)
                olderCount += prepended.count
            }
        }
        return has(id)
    }

    private func setQueued(_ list: [HerdrQueuedMessage]) {
        guard list != queued else { return }
        let known = Set(queued.map(\.id))
        queued = list
        for q in list where !known.contains(q.id) { arrived(AgentQueuedStack.display(q.text)) }
    }

    /// What a `/model` or `/effort` just sent will make it, until the
    /// transcript says so itself.
    func assume(model: String? = nil, effort: String? = nil) {
        if let model { settings.model = model }
        if let effort { settings.effort = effort }
    }

    /// The agent never took it: what was assumed for it goes back to how
    /// it was, unless something newer has been read since.
    func takeBack(_ assumed: HerdrAgentSettings, to before: HerdrAgentSettings) {
        if settings.model == assumed.model { settings.model = before.model }
        if settings.effort == assumed.effort { settings.effort = before.effort }
    }

    /// Shows `text` as sent. Returns its id for `sent` or `unsend`.
    func send(_ text: String) -> String {
        let item = HerdrChatItem(sending: text)
        sentAfter[item.id] = items.last?.id
        sending.append(item)
        sendSeq += 1
        appendCount += 1
        return item.id
    }

    /// The Mac took it. It stays until the transcript or the queue shows
    /// it, or a while in case neither ever does (a pane with no transcript).
    /// While the chat is still waiting for its transcript it stays: a new
    /// chat's first message, sent just before the phone lost its link, went
    /// after 20s while the chat had not read the transcript yet, and the
    /// chat said "No conversation yet" under a working agent — the message
    /// looked lost.
    func sent(_ id: String) {
        let hold = Self.sentHold
        Task { [weak self] in
            let since = ContinuousClock.now
            repeat {
                try? await Task.sleep(for: hold)
            } while self?.waitingForTranscript == true && ContinuousClock.now - since < hold * 90
            self?.sending.removeAll { $0.id == id }
        }
    }

    /// How long a sent message is shown before the transcript or the queue
    /// has it; tests shorten it.
    static var sentHold: Duration = .seconds(20)

    /// The chat has not read the transcript a message just sent will be in:
    /// its first load is still to come or failed, or the agent has not
    /// written its session yet.
    var waitingForTranscript: Bool {
        switch phase {
        case .ready: return false
        case .loading, .failed: return true
        case .unavailable(let code): return code == "transcript_not_found" || code == "no_agent_session"
        }
    }

    /// The Mac didn't take it.
    func unsend(_ id: String) {
        sending.removeAll { $0.id == id }
    }

    /// The real message is here: the one shown for it goes. The transcript
    /// may have reworded it (a paste, a path), so failing a match the
    /// oldest one goes.
    private func arrived(_ text: String?) {
        guard !sending.isEmpty else { return }
        let key = Self.normalized(text ?? "")
        if let i = sending.firstIndex(where: { Self.normalized($0.text ?? "") == key }) {
            sending.remove(at: i)
        } else if text != nil {
            sending.removeFirst()
        }
    }

    private static func normalized(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private func replace(with list: [HerdrChatItem]) {
        var seen = Set<String>()
        let list = list.filter { seen.insert($0.id).inserted }
        items = list
        arrivals.at = [:]
        index = Dictionary(uniqueKeysWithValues: list.enumerated().map { ($1.id, $0) })
        let kept = Self.unmatched(sending, in: list, after: sentAfter)
        if kept.count != sending.count { sending = kept }
        sentAfter = sentAfter.filter { id, _ in kept.contains { $0.id == id } }
    }

    /// The shown messages a fresh page doesn't have yet. A shown message is
    /// had by a user message of the same words after what the chat held
    /// when it was sent (anywhere in the page when it held nothing, or the
    /// page starts past it), each user message standing for one. Only the
    /// page's last 20 rows were read before: a new tab's first message,
    /// sent from the new-chat page, was at the top of the page the chat
    /// opened on minutes later, so its sent bubble stayed at the bottom
    /// under the agent's work — the message twice.
    static func unmatched(_ sending: [HerdrChatItem], in list: [HerdrChatItem], after: [String: String]) -> [HerdrChatItem] {
        guard !sending.isEmpty else { return sending }
        var used = Set<Int>()
        return sending.filter { s in
            var from = 0
            if let anchor = after[s.id], let i = list.firstIndex(where: { $0.id == anchor }) { from = i + 1 }
            let key = normalized(s.text ?? "")
            guard from < list.count,
                  let hit = list[from...].indices.first(where: { !used.contains($0) && list[$0].kind == .user && normalized(list[$0].text ?? "") == key })
            else { return true }
            used.insert(hit)
            return false
        }
    }

    private func upsert(_ item: HerdrChatItem) {
        if let i = index[item.id] {
            items[i] = item
        } else {
            index[item.id] = items.count
            items.append(item)
            if item.kind == .user { arrived(item.text) }
        }
    }
}

/// The notifications herdr agents put on the phone, one thread per pane.
#if DEBUG
extension AgentsModel {
    /// Design mockups: last time's list, before the Mac answers; `live`,
    /// as if the Mac had just sent it.
    func devShow(_ raw: JSONValue, live: Bool = false) {
        snapshot = HerdrSnapshot(raw)
        if live {
            self.live = true
            connected = true
        }
    }
}
#endif

enum AgentNotifications {
    /// Takes the delivered notifications of these panes off the phone.
    nonisolated static func remove(panes: Set<String>) {
        guard !panes.isEmpty else { return }
        let threads = Set(panes.map(AgentRoute.pane))
        UNUserNotificationCenter.current().getDeliveredNotifications { notes in
            let ids = notes.filter { threads.contains($0.request.content.threadIdentifier) }.map(\.request.identifier)
            if !ids.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }
}

/// What a prompt's result means for the composer and the chat. Only a send
/// that surely never reached the Mac goes back into the field: one that may
/// have reached it, sent again by hand, would run twice.
enum HerdrSendOutcome: Equatable {
    case sent
    /// The link dropped under it and asking again found the Mac had it.
    case sentAfterDrop
    /// The link dropped after it went out and no new one came in time.
    case maybeSent
    case notSent(String)

    static func of(_ receipt: AgentsModel.PromptReceipt) -> Self {
        receipt.interrupted ? .sentAfterDrop : .sent
    }

    static func of(_ error: Error) -> Self {
        if error is DeliveryUnknown { return .maybeSent }
        return .notSent(String(localized: "Not sent; it's back in the field: \(error.localizedDescription)"))
    }

    /// The quiet line under the field, for a send that went through a drop.
    var notice: String? {
        switch self {
        case .sentAfterDrop: String(localized: "The connection dropped; the message was delivered.")
        case .maybeSent: String(localized: "The connection dropped; the message may have reached the computer.")
        case .sent, .notSent: nil
        }
    }
}
