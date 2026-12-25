// Live multi-bot, room, group-membership, and speaking-bot state kept in sync
// with the Mac over /ws/threads events (`bot_state_changed`, `room_state_changed`,
// `thread_generating`).

import Foundation
import Observation

@MainActor
@Observable
final class BotsModel {
    private(set) var bots: [BotProfile] = []
    private(set) var templates: [BotTemplate] = []
    private(set) var proposals: [BotProposal] = []
    private(set) var rooms: [BotRoom] = []
    private(set) var groupTargets: [GroupTarget] = []
    private(set) var groupMemberships: [BotGroupMembership] = []
    private(set) var channelBindings: [BotChannelBinding] = []
    private(set) var speakingByThread: [String: BotAuthorMeta] = [:]
    /// Each room's members thinking now, as the newest room_state_changed
    /// said, and when: they light up at once, and a refresh that began
    /// before it cannot put back an older set.
    private(set) var thinkingByRoom: [String: [String]] = [:]
    private var thinkingAt: [String: Date] = [:]
    private(set) var supported = true
    private(set) var loaded = false
    private(set) var lastError: String?

    private var reloadTask: Task<Void, Never>?

    var pendingProposals: [BotProposal] {
        proposals.filter { $0.status == "pending" }
    }

    #if DEBUG
    /// Bots with no Mac behind them (BINY_DEV_SCREEN=bots); a delete
    /// drops the row here instead of asking the server.
    private(set) var devSeeded = false
    func devSeed(_ bots: [BotProfile], rooms: [BotRoom] = []) {
        self.bots = bots
        self.rooms = rooms
        devSeeded = true
        loaded = true
    }
    func devDelete(_ id: String) { bots.removeAll { $0.id == id } }
    #endif

    func room(for threadId: String) -> BotRoom? {
        rooms.first { $0.threadId == threadId }
    }

    func bot(for id: String) -> BotProfile? {
        bots.first { $0.id == id || $0.slug == id }
    }

    func memberships(for botId: String) -> [BotGroupMembership] {
        groupMemberships.filter { $0.botId == botId }
    }

    func speakingBot(for threadId: String) -> BotAuthorMeta? {
        speakingByThread[threadId]
    }

    /// The bot chat this thread is, if it is one: a room, or a bot's own 1:1.
    /// Those read as a messenger (BotIMStream), not as an agent's work log.
    func imKind(for threadId: String) -> BotIMKind? {
        if rooms.contains(where: { $0.threadId == threadId }) { return .room }
        // The default bot's chat is Biny's own conversation, not a bot DM.
        if bots.contains(where: { !$0.isDefault && $0.dmThreadId == threadId }) { return .dm }
        return nil
    }

    /// Who in a room is thinking now, longest first: what the newest
    /// room_state_changed said, else the room as last read, else the one bot
    /// a Mac from before concurrent rooms says is speaking. Members only,
    /// each once.
    func thinkingBots(in threadId: String) -> [BotAuthorMeta] {
        guard let room = room(for: threadId) else { return [] }
        let ids = thinkingByRoom[threadId] ?? room.thinkingBotIds
            ?? speakingByThread[threadId].map { [$0.botId] } ?? []
        var seen: Set<String> = []
        return ids.compactMap { id in
            guard seen.insert(id).inserted else { return nil }
            return room.members.first { $0.botId == id || $0.slug == id }?.author
        }
    }

    /// A room's change, as the Mac sends it: who is thinking comes with it.
    func handleRoomChanged(_ data: JSONValue) {
        guard let id = data["threadId"]?.string, !id.isEmpty,
              let list = data["thinkingBotIds"]?.array else { return }
        let ids = list.compactMap(\.string).filter { !$0.isEmpty }
        if thinkingByRoom[id] != ids { thinkingByRoom[id] = ids }
        thinkingAt[id] = Date()
    }

    func handleThreadGenerating(threadId: String, isGenerating: Bool, data: JSONValue) {
        // Written only on a change: every chat's start and stop comes
        // through here, and a write, even of nothing, re-runs each view that
        // read the map (the chat list's bot cards among them).
        if !isGenerating {
            if speakingByThread[threadId] != nil { speakingByThread.removeValue(forKey: threadId) }
            // A room stops generating when none of its members thinks.
            if room(for: threadId) != nil {
                if thinkingByRoom[threadId] != [] { thinkingByRoom[threadId] = [] }
                thinkingAt[threadId] = Date()
            }
            return
        }
        if let author = BotAuthorMeta(data["botAuthor"]) {
            if speakingByThread[threadId] != author { speakingByThread[threadId] = author }
        } else if let botId = data["botId"]?.string, !botId.isEmpty {
            let name = data["botName"]?.string ?? bot(for: botId)?.name ?? botId
            let slug = data["botSlug"]?.string ?? bot(for: botId)?.slug ?? botId
            let existing = bot(for: botId)
            let author = BotAuthorMeta(
                .object([
                    "botId": .string(botId),
                    "slug": .string(slug),
                    "name": .string(name),
                    "avatar": .string(existing?.avatar ?? ""),
                    "color": .string(existing?.color ?? ""),
                ])
            )
            if speakingByThread[threadId] != author { speakingByThread[threadId] = author }
        }
    }

    func scheduleRefresh(_ api: BinyAPI?) {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            await self?.refresh(api)
        }
    }

    func refresh(_ api: BinyAPI?) async {
        guard let api else { return }
        let started = Date()
        do {
            guard let overview = try await api.botsOverview() else {
                supported = false
                loaded = true
                return
            }
            supported = true
            async let roomsReq = api.rooms()
            async let groupsReq = api.groupTargets()
            let (fetchedRooms, fetchedGroups) = try await (roomsReq, groupsReq)
            bots = overview.bots
            templates = overview.templates
            proposals = overview.proposals
            rooms = fetchedRooms
            // The rooms as read are newer than an event they began after.
            for (id, at) in thinkingAt where at < started {
                thinkingAt.removeValue(forKey: id)
                thinkingByRoom.removeValue(forKey: id)
            }
            groupTargets = fetchedGroups.targets
            groupMemberships = fetchedGroups.memberships
            channelBindings = fetchedGroups.bindings
            lastError = nil
            loaded = true
        } catch is CancellationError {
            return
        } catch {
            lastError = error.localizedDescription
        }
    }

    func clear() {
        reloadTask?.cancel()
        reloadTask = nil
        bots = []
        templates = []
        proposals = []
        rooms = []
        groupTargets = []
        groupMemberships = []
        channelBindings = []
        speakingByThread = [:]
        thinkingByRoom = [:]
        thinkingAt = [:]
        loaded = false
        lastError = nil
    }
}

/// One bot's routines and memory, for its page. A Mac whose Biny predates
/// them answers 404, and the page leaves those sections out.
@MainActor
@Observable
final class BotPageModel {
    let botId: String
    /// The default bot's "Text you first" is the personal agent's rule.
    let isDefault: Bool
    /// "Text you first"; nil leaves the switch out (a Mac that predates it).
    private(set) var proactive: Bool?
    private(set) var routines: [Routine] = []
    private(set) var routinesLoaded = false
    private(set) var routinesSupported = true
    private(set) var memory: BotMemory?
    private(set) var memorySupported = true
    private(set) var hits: [BotMemoryHit] = []
    /// The query `hits` answer (nil before the first search).
    private(set) var searched: String?
    var error: String?
    /// The routine form (an existing routine, or a new one) and the delete
    /// question, shown by BotRoutinePresentations.
    var editing: Routine?
    var creating = false
    var pendingDelete: Routine?

    init(botId: String, isDefault: Bool = false, proactive: Bool? = nil) {
        self.botId = botId
        self.isDefault = isDefault
        self.proactive = proactive
    }

    static func sorted(_ list: [Routine]) -> [Routine] {
        list.sorted { a, b in
            if a.enabled != b.enabled { return a.enabled }
            return RoutineSchedule.sortKey(a) < RoutineSchedule.sortKey(b)
        }
    }

    func load(_ api: BinyAPI?) async {
        #if DEBUG
        if devSeeded { return }
        #endif
        async let r: Void = loadRoutines(api)
        async let m: Void = loadMemory(api)
        async let p: Void = loadProactive(api)
        _ = await (r, m, p)
    }

    /// The default bot reads it from the personal agent's rules; the others
    /// came with their profile.
    func loadProactive(_ api: BinyAPI?) async {
        guard isDefault, let api else { return }
        if let o = try? await api.personalOverview() { proactive = o.rules.proactive }
    }

    /// Turns "Text you first" on or off. The Mac adds or removes the bot's
    /// check-in routine with it, so the routines are read again.
    func setProactive(_ on: Bool, api: BinyAPI?) async {
        let before = proactive
        proactive = on
        #if DEBUG
        if devSeeded {
            routines.removeAll { $0.botCheckIn }
            if on, let r = Self.devCheckIn(botId) { routines = Self.sorted(routines + [r]) }
            return
        }
        #endif
        guard let api else { return }
        do {
            if isDefault {
                proactive = try await api.updatePersonalRules(["proactive": .bool(on)]).rules.proactive
            } else {
                proactive = try await api.updateBot(botId, body: ["proactive": .bool(on)]).proactive ?? on
            }
        } catch {
            proactive = before
            Haptics.notify(.error)
            return
        }
        await loadRoutines(api)
    }

    func loadRoutines(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            if let list = try await api.botRoutines(botId) {
                routines = Self.sorted(list)
                routinesSupported = true
            } else {
                routinesSupported = false
            }
        } catch {
            if error.isCancellation { return }
            self.error = error.localizedDescription
        }
        routinesLoaded = true
    }

    func loadMemory(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            if let m = try await api.botMemory(botId) {
                memory = m
                memorySupported = true
            } else {
                memorySupported = false
            }
        } catch {
            if error.isCancellation { return }
            self.error = error.localizedDescription
        }
    }

    func set(_ r: Routine, enabled: Bool, api: BinyAPI?) async {
        guard let i = routines.firstIndex(where: { $0.id == r.id }) else { return }
        routines[i].enabled = enabled
        #if DEBUG
        if devSeeded { return }
        #endif
        guard let api else { return }
        do {
            if let fresh = try await api.setRoutine(r.id, enabled: enabled), let j = routines.firstIndex(where: { $0.id == r.id }) {
                routines[j] = fresh
            }
        } catch {
            // The Mac said no: put the switch back.
            if let j = routines.firstIndex(where: { $0.id == r.id }) { routines[j].enabled = !enabled }
            Haptics.notify(.error)
        }
    }

    func delete(_ r: Routine, api: BinyAPI?) async {
        let before = routines
        routines.removeAll { $0.id == r.id }
        // Without its check-in routine the bot no longer texts first.
        if r.botCheckIn { proactive = false }
        #if DEBUG
        if devSeeded { return }
        #endif
        guard let api else { return }
        do { try await api.deleteRoutine(r.id) } catch {
            routines = before
            if r.botCheckIn { proactive = true }
            self.error = error.localizedDescription
        }
    }

    /// Creates the routine, or saves `editing` with the form's values.
    func save(_ draft: BotRoutineDraft, editing: Routine?, api: BinyAPI?) async throws {
        #if DEBUG
        if devSeeded {
            var r = draft.asRoutine(id: editing?.id ?? "dev-\(routines.count)")
            r.enabled = editing?.enabled ?? true
            routines = Self.sorted(routines.filter { $0.id != r.id } + [r])
            return
        }
        #endif
        guard let api else { throw APIError(status: 0, message: String(localized: "Not connected")) }
        if let editing {
            _ = try await api.updateRoutine(editing.id, patch: draft.patchBody(botId: botId, original: editing))
        } else {
            _ = try await api.createRoutine(draft.createBody(botId: botId))
        }
        await loadRoutines(api)
    }

    func runNow(_ r: Routine, api: BinyAPI?) async {
        #if DEBUG
        if devSeeded { return }
        #endif
        guard let api else { return }
        do {
            try await api.runRoutineNow(r.id)
            Haptics.notify(.success)
        } catch {
            self.error = error.localizedDescription
            Haptics.notify(.error)
        }
        await loadRoutines(api)
    }

    func saveMemory(_ content: String, api: BinyAPI?) async throws {
        #if DEBUG
        if devSeeded { memory?.memory = content; return }
        #endif
        guard let api else { throw APIError(status: 0, message: String(localized: "Not connected")) }
        memory = try await api.saveBotMemory(botId, content: content)
    }

    func note(_ date: String, api: BinyAPI?) async throws -> String {
        #if DEBUG
        if devSeeded { return Self.devNote }
        #endif
        guard let api else { return "" }
        return try await api.botMemoryNote(botId, date: date)
    }

    /// Searches the bot's memory; an empty query clears the results.
    func search(_ query: String, api: BinyAPI?) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { hits = []; searched = nil; return }
        #if DEBUG
        if devSeeded {
            let lines = (memory?.memory ?? "").split(separator: "\n").enumerated()
            hits = lines.filter { $0.element.localizedCaseInsensitiveContains(q) }.map {
                BotMemoryHit(.object(["source": "file", "path": "/x/MEMORY.md", "line": .number(Double($0.offset + 1)), "text": .string(String($0.element))]), index: $0.offset)!
            }
            searched = q
            return
        }
        #endif
        guard let api else { return }
        do {
            let found = try await api.searchBotMemory(botId, query: q)
            guard !Task.isCancelled else { return }
            hits = found
            searched = q
        } catch {
            if error.isCancellation { return }
            hits = []
            searched = q
        }
    }

    #if DEBUG
    /// Routines and memory with no Mac behind them (BINY_DEV_SCREEN=bots).
    private(set) var devSeeded = false
    static let devNote = "## Morning\n- Drafted the launch post; Yin wants it shorter.\n- Design review moved to Thursday.\n\n## Evening\n- Sent the weekly digest to Design review."

    /// The check-in routine the Mac keeps for a proactive bot.
    static func devCheckIn(_ botId: String) -> Routine? {
        Routine(["id": "check-in", "name": "Check in", "scheduleType": "cron", "schedule": "30 9,13,17,21 * * *", "enabled": true,
                 "payload": ["botId": .string(botId), "botCheckIn": true, "systemEvent": "[System: check-in.]"]])
    }

    func devSeed(channels: [BotChannelBinding]) {
        devSeeded = true
        let day: TimeInterval = 86_400
        let iso = ISO8601DateFormatter()
        let list: [JSONValue] = [
            ["id": "r1", "name": "Morning brief", "scheduleType": "cron", "schedule": "30 8 * * *", "enabled": true,
             "lastRunAt": .string(iso.string(from: .now.addingTimeInterval(-3 * 3600))),
             "payload": ["botId": .string(botId), "agentTurn": "Summarise what changed overnight", "timezone": "Asia/Shanghai"]],
            ["id": "r2", "name": "Weekly digest", "scheduleType": "cron", "schedule": "0 17 * * 5", "enabled": true,
             "payload": ["botId": .string(botId), "agentTurn": "Write the week's digest",
                         "deliverTo": .string(channels.first?.chatId ?? "oc_1"), "deliveryPlatform": .string(channels.first?.platform ?? "feishu")]],
            ["id": "r3", "name": "Check the inbox", "scheduleType": "every", "schedule": "2h", "enabled": false,
             "payload": ["botId": .string(botId), "agentTurn": "Look for anything urgent"]],
        ]
        proactive = true
        routines = Self.sorted(list.compactMap(Routine.init) + [Self.devCheckIn(botId)].compactMap { $0 })
        routinesLoaded = true
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let notes: [JSONValue] = (0..<5).map { i in
            ["date": .string(f.string(from: .now.addingTimeInterval(-Double(i) * day))), "path": "/x/memory/n.md", "size": .number(Double(900 - i * 120))]
        }
        memory = BotMemory(.object([
            "dir": "~/.config/biny/bots/writer",
            "memoryPath": "~/.config/biny/bots/writer/MEMORY.md",
            "memory": "# Writer\n\n- Yin prefers short paragraphs and no emoji.\n- The launch post goes out on Mondays.\n- Design review is in Feishu, Thursdays 15:00.\n",
            "notes": .array(notes),
            "people": [["name": "yin", "path": "/x/people/yin.md"], ["name": "ari", "path": "/x/people/ari.md"]],
        ]))
    }
    #endif
}
