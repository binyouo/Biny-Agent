// Multi-bot personal agents, collaborative bot rooms, goal blackboards,
// and group chat memberships (/api/bots, /api/groups, /api/rooms).

import Foundation

struct BotAuthorMeta: Equatable, Hashable, Sendable {
    var botId: String
    var slug: String
    var name: String
    var avatar: String?
    var color: String?

    init?(_ j: JSONValue?) {
        guard let j else { return nil }
        let id = j["botId"]?.string ?? j["id"]?.string ?? ""
        let name = j["name"]?.string ?? ""
        guard !id.isEmpty || !name.isEmpty else { return nil }
        self.botId = id
        self.slug = j["slug"]?.string ?? id
        self.name = name.isEmpty ? self.slug : name
        self.avatar = j["avatar"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        self.color = j["color"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// A bot that came from a room member, a queued speaker or a bot profile
    /// rather than from a message's JSON.
    init(botId: String, slug: String, name: String, avatar: String? = nil, color: String? = nil) {
        self.botId = botId
        self.slug = slug.isEmpty ? botId : slug
        self.name = name.isEmpty ? self.slug : name
        self.avatar = avatar.flatMap { $0.isEmpty ? nil : $0 }
        self.color = color.flatMap { $0.isEmpty ? nil : $0 }
    }
}

struct BotProfile: Identifiable, Equatable, Sendable {
    let id: String
    var slug: String
    var name: String
    var avatar: String?
    var color: String?
    var description: String
    var model: String?
    var workspaceId: String?
    var dmThreadId: String?
    var isDefault: Bool
    var enabled: Bool
    var dailyBudgetUsd: Double?
    /// "Text you first": a check-in routine wakes it a few times a day.
    /// Nil from a Mac whose Biny predates it.
    var proactive: Bool?
    var permissions: [String: PersonalRules.Mode]?
    /// Chats that belong to the bot: their messages continue its DM thread.
    var channels: [BotChannelBinding]

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        slug = j["slug"]?.string ?? id
        name = j["name"]?.string ?? slug
        avatar = j["avatar"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        color = j["color"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        description = j["description"]?.string ?? ""
        model = j["model"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        workspaceId = j["workspaceId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        dmThreadId = j["dmThreadId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        isDefault = j["isDefault"]?.bool ?? (id == "biny")
        enabled = j["enabled"]?.bool ?? true
        dailyBudgetUsd = j["dailyBudgetUsd"]?.double
        proactive = j["proactive"]?.bool
        channels = (j["channels"]?.array ?? []).compactMap(BotChannelBinding.init)
        if case .object(let raw) = j["permissions"] {
            var map: [String: PersonalRules.Mode] = [:]
            for (k, v) in raw {
                if let s = v.string, let m = PersonalRules.Mode(rawValue: s) {
                    map[k] = m
                }
            }
            permissions = map.isEmpty ? nil : map
        } else {
            permissions = nil
        }
    }

    var badgeText: String {
        if let avatar, !avatar.isEmpty { return avatar }
        return String(name.prefix(1)).uppercased()
    }
}

struct BotTemplate: Identifiable, Equatable, Sendable {
    let id: String
    var name: String
    var slug: String
    var summary: String
    var avatar: String?
    var color: String?
    var model: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        name = j["name"]?.string ?? id
        slug = j["slug"]?.string ?? id
        summary = j["description"]?.string ?? j["summary"]?.string ?? ""
        avatar = j["avatar"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        color = j["color"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        model = j["model"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

struct BotProposal: Identifiable, Equatable, Sendable {
    let id: String
    var name: String
    var slug: String
    var description: String
    var reason: String
    var avatar: String?
    var color: String?
    var soul: String?
    var proposedByBotId: String?
    var status: String

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        let inp = j["input"] ?? j
        name = inp["name"]?.string ?? j["name"]?.string ?? "New Bot"
        slug = inp["slug"]?.string ?? j["slug"]?.string ?? ""
        description = inp["description"]?.string ?? j["description"]?.string ?? ""
        reason = j["reason"]?.string ?? ""
        avatar = (inp["avatar"]?.string ?? j["avatar"]?.string).flatMap { $0.isEmpty ? nil : $0 }
        color = (inp["color"]?.string ?? j["color"]?.string).flatMap { $0.isEmpty ? nil : $0 }
        soul = inp["soul"]?.string ?? j["soul"]?.string
        proposedByBotId = j["proposedByBotId"]?.string
        status = j["status"]?.string ?? "pending"
    }
}

struct BotGroupMembership: Identifiable, Equatable, Sendable {
    let id: String
    var botId: String
    var targetKind: String
    var platform: String
    var targetId: String
    var targetName: String
    var mode: String
    var enabled: Bool

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        botId = j["botId"]?.string ?? ""
        targetKind = j["targetKind"]?.string ?? "external_group"
        platform = j["platform"]?.string ?? "telegram"
        targetId = j["targetId"]?.string ?? ""
        targetName = j["targetName"]?.string ?? targetId
        mode = j["mode"]?.string ?? "on_mention"
        enabled = j["enabled"]?.bool ?? true
    }

    var modeLabel: String {
        switch mode {
        case "active": "Active"
        case "silent": "Silent"
        default: "On @mention"
        }
    }
}

/// A Telegram/Discord/Feishu/Lark/WeChat chat that belongs to a bot: one
/// conversation with the bot in the app and in that chat (X: Ari_Yin_).
struct BotChannelBinding: Identifiable, Equatable, Sendable {
    var platform: String
    var chatId: String
    var name: String
    var botId: String

    var id: String { "\(platform):\(chatId)" }
    var displayName: String { name.isEmpty ? chatId : name }

    init?(_ j: JSONValue) {
        guard let platform = j["platform"]?.string, let chatId = j["chatId"]?.string, !chatId.isEmpty else { return nil }
        self.platform = platform
        self.chatId = chatId
        self.name = j["name"]?.string ?? ""
        self.botId = j["botId"]?.string ?? ""
    }
}

struct GroupTarget: Identifiable, Equatable, Sendable {
    var targetKind: String
    var platform: String
    var targetId: String
    var targetName: String

    var id: String { "\(targetKind):\(platform):\(targetId)" }

    init?(_ j: JSONValue) {
        guard let targetId = j["targetId"]?.string, !targetId.isEmpty else { return nil }
        self.targetKind = j["targetKind"]?.string ?? "external_group"
        self.platform = j["platform"]?.string ?? "team"
        self.targetId = targetId
        self.targetName = j["targetName"]?.string ?? targetId
    }
}

struct BotRoomMember: Identifiable, Equatable, Sendable {
    let botId: String
    var slug: String
    var name: String
    var avatar: String?
    var color: String?
    var role: String
    var muted: Bool

    var id: String { botId }

    /// The member as a message author (the room's avatar and name).
    var author: BotAuthorMeta {
        BotAuthorMeta(botId: botId, slug: slug, name: name, avatar: avatar, color: color)
    }

    init?(_ j: JSONValue) {
        guard let botId = j["botId"]?.string else { return nil }
        self.botId = botId
        slug = j["slug"]?.string ?? botId
        name = j["name"]?.string ?? slug
        avatar = j["avatar"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        color = j["color"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        role = j["role"]?.string ?? "member"
        muted = j["muted"]?.bool ?? false
    }
}

struct BotGoalDecision: Identifiable, Equatable, Sendable {
    var text: String
    var byBotId: String?
    var at: String

    var id: String { "\(at)-\(text)" }

    init?(_ j: JSONValue) {
        guard let text = j["text"]?.string, !text.isEmpty else { return nil }
        self.text = text
        byBotId = j["byBotId"]?.string
        at = j["at"]?.string ?? ""
    }
}

struct BotGoalTask: Identifiable, Equatable, Sendable {
    let id: String
    var goalId: String
    var title: String
    var description: String
    var ownerBotId: String
    var dependsOn: [String]
    var status: String
    var runId: String?
    var runThreadId: String?
    var herdrPaneId: String?
    var resultSummary: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        goalId = j["goalId"]?.string ?? ""
        title = j["title"]?.string ?? ""
        description = j["description"]?.string ?? ""
        ownerBotId = j["ownerBotId"]?.string ?? ""
        dependsOn = (j["dependsOn"]?.array ?? []).compactMap(\.string)
        status = j["status"]?.string ?? "todo"
        runId = j["runId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        runThreadId = j["runThreadId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        herdrPaneId = j["herdrPaneId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        resultSummary = j["resultSummary"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

struct BotGoal: Identifiable, Equatable, Sendable {
    let id: String
    var roomThreadId: String
    var title: String
    var objective: String
    var acceptanceCriteria: [String]
    var decisions: [BotGoalDecision]
    var status: String
    var leadBotId: String?
    var tasks: [BotGoalTask]

    init?(_ j: JSONValue?) {
        guard let j, let id = j["id"]?.string else { return nil }
        self.id = id
        roomThreadId = j["roomThreadId"]?.string ?? ""
        title = j["title"]?.string ?? ""
        objective = j["objective"]?.string ?? ""
        acceptanceCriteria = (j["acceptanceCriteria"]?.array ?? []).compactMap(\.string)
        decisions = (j["decisions"]?.array ?? []).compactMap(BotGoalDecision.init)
        status = j["status"]?.string ?? "planning"
        leadBotId = j["leadBotId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        tasks = (j["tasks"]?.array ?? []).compactMap(BotGoalTask.init)
    }
}

struct BotRoom: Identifiable, Equatable, Sendable {
    let threadId: String
    var title: String
    var description: String
    var mode: String
    var maxConsecutiveTurns: Int
    var consecutiveBotTurns: Int
    /// The bots waiting their turn behind the one speaking now
    /// (`runtime.queuedBotIds`), from a Mac whose rooms took turns.
    var queuedBotIds: [String]
    /// Every member thinking now, longest first (`runtime.thinkingBotIds`):
    /// a room's members think at once. nil from a Mac before that, which
    /// only says who is speaking.
    var thinkingBotIds: [String]?
    var budgetUsd: Double?
    var spentUsd: Double
    var paused: Bool
    var pauseReason: String?
    var members: [BotRoomMember]
    var activeGoal: BotGoal?

    var id: String { threadId }

    init?(_ j: JSONValue) {
        guard let threadId = j["threadId"]?.string else { return nil }
        self.threadId = threadId
        title = j["title"]?.string ?? "Bot Room"
        description = j["description"]?.string ?? ""
        mode = j["mode"]?.string ?? "lead"
        maxConsecutiveTurns = j["maxConsecutiveTurns"]?.int ?? 8
        consecutiveBotTurns = j["runtime"]?["consecutiveBotTurns"]?.int ?? j["consecutiveBotTurns"]?.int ?? 0
        queuedBotIds = (j["runtime"]?["queuedBotIds"]?.array ?? []).compactMap(\.string).filter { !$0.isEmpty }
        thinkingBotIds = j["runtime"]?["thinkingBotIds"]?.array.map { $0.compactMap(\.string).filter { !$0.isEmpty } }
        budgetUsd = j["budgetUsd"]?.double
        spentUsd = j["spentUsd"]?.double ?? 0
        paused = j["paused"]?.bool ?? false
        pauseReason = j["pauseReason"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        members = (j["members"]?.array ?? []).compactMap(BotRoomMember.init)
        activeGoal = BotGoal(j["goal"] ?? j["activeGoal"])
    }

}

/// The name a room left unnamed takes, from its bots' names in the order
/// picked: "Ada", "Ada & Bo", "Ada, Bo & Cy", "Ada, Bo & 3 more" — the
/// desktop's New room and Android name it the same way.
func botGroupRoomTitle(_ names: [String]) -> String {
    switch names.count {
    case 0: return ""
    case 1: return names[0]
    case 2: return String(format: String(localized: "%@ & %@"), names[0], names[1])
    case 3: return String(format: String(localized: "%@, %@ & %@"), names[0], names[1], names[2])
    default: return String(format: String(localized: "%@, %@ & %lld more"), names[0], names[1], names.count - 2)
    }
}

extension BinyAPI {
    /// nil when the Mac's Biny predates multi-bot support (404).
    func botsOverview() async throws -> (bots: [BotProfile], templates: [BotTemplate], proposals: [BotProposal])? {
        let r = try await backend.get("/api/bots?all=1")
        if r.status == 404 { return nil }
        let j = try check(r).json
        let bots = (j?["bots"]?.array ?? []).compactMap(BotProfile.init)
        let proposals = (j?["proposals"]?.array ?? []).compactMap(BotProposal.init)
        var templates = (j?["templates"]?.array ?? []).compactMap(BotTemplate.init)
        if templates.isEmpty {
            let tr = try? await backend.get("/api/bots/templates")
            if let tr, tr.status >= 200 && tr.status < 300 {
                templates = (tr.json?["templates"]?.array ?? []).compactMap(BotTemplate.init)
            }
        }
        return (bots, templates, proposals)
    }

    func botDetail(_ id: String) async throws -> (bot: BotProfile, soul: String, groups: [BotGroupMembership]) {
        let enc = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let j = try check(await backend.get("/api/bots/\(enc)")).json
        guard let bot = (j?["bot"] ?? j).flatMap(BotProfile.init) else {
            throw APIError(status: 500, message: "Bad bot payload")
        }
        let soul = j?["soul"]?.string ?? ""
        let groups = (j?["groups"]?.array ?? []).compactMap(BotGroupMembership.init)
        return (bot, soul, groups)
    }

    @discardableResult
    func createBot(_ body: JSONValue) async throws -> BotProfile {
        let j = try check(await backend.post("/api/bots", json: body)).json
        guard let bot = j.flatMap(BotProfile.init) else { throw APIError(status: 500, message: "Bad bot payload") }
        return bot
    }

    @discardableResult
    func createBotFromTemplate(_ templateId: String) async throws -> BotProfile {
        let j = try check(await backend.post("/api/bots/from-template", json: ["templateId": .string(templateId)])).json
        guard let bot = j.flatMap(BotProfile.init) else { throw APIError(status: 500, message: "Bad bot payload") }
        return bot
    }

    @discardableResult
    func updateBot(_ id: String, body: JSONValue) async throws -> BotProfile {
        let j = try check(await backend.put("/api/bots/\(id)", json: body)).json
        guard let bot = j.flatMap(BotProfile.init) else { throw APIError(status: 500, message: "Bad bot payload") }
        return bot
    }

    func deleteBot(_ id: String) async throws {
        _ = try check(await backend.delete("/api/bots/\(id)"))
    }

    func updateBotSoul(_ id: String, content: String) async throws {
        _ = try check(await backend.put("/api/bots/\(id)/soul", json: ["content": .string(content)]))
    }

    func openBotDM(_ id: String) async throws -> String {
        let j = try check(await backend.post("/api/bots/\(id)/dm", json: .object([:]))).json
        guard let tid = j?["threadId"]?.string, !tid.isEmpty else {
            throw APIError(status: 500, message: "Missing DM threadId")
        }
        return tid
    }

    func decideBotProposal(_ id: String, approve: Bool) async throws {
        _ = try check(await backend.post("/api/bots/proposals/\(id)", json: ["decision": .string(approve ? "approve" : "deny")]))
    }

    func groupTargets() async throws -> (targets: [GroupTarget], memberships: [BotGroupMembership], bindings: [BotChannelBinding]) {
        let r = try await backend.get("/api/groups/targets")
        if r.status == 404 { return ([], [], []) }
        let j = try check(r).json
        return (
            (j?["targets"]?.array ?? []).compactMap(GroupTarget.init),
            (j?["memberships"]?.array ?? []).compactMap(BotGroupMembership.init),
            (j?["bindings"]?.array ?? []).compactMap(BotChannelBinding.init)
        )
    }

    /// Makes the chat belong to the bot (taking it from any other bot).
    @discardableResult
    func bindBotChannel(_ botId: String, platform: String, chatId: String, name: String) async throws -> BotProfile {
        let enc = botId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? botId
        let j = try check(await backend.post("/api/bots/\(enc)/channels", json: .object([
            "platform": .string(platform), "chatId": .string(chatId), "name": .string(name),
        ]))).json
        guard let bot = j.flatMap(BotProfile.init) else { throw APIError(status: 500, message: "Bad bot payload") }
        return bot
    }

    /// Lets the chat go back to a thread of its own.
    func unbindBotChannel(_ botId: String, platform: String, chatId: String) async throws {
        let enc = botId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? botId
        var q = URLComponents()
        q.queryItems = [URLQueryItem(name: "platform", value: platform), URLQueryItem(name: "chatId", value: chatId)]
        _ = try check(await backend.delete("/api/bots/\(enc)/channels?\(q.percentEncodedQuery ?? "")"))
    }

    @discardableResult
    func joinBotGroup(_ botId: String, body: JSONValue) async throws -> BotGroupMembership {
        let j = try check(await backend.post("/api/bots/\(botId)/groups", json: body)).json
        guard let m = j.flatMap(BotGroupMembership.init) else { throw APIError(status: 500, message: "Bad group membership") }
        return m
    }

    func leaveBotGroup(_ botId: String, targetOrMembershipId: String) async throws {
        let enc = targetOrMembershipId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? targetOrMembershipId
        _ = try check(await backend.delete("/api/bots/\(botId)/groups/\(enc)"))
    }

    func rooms() async throws -> [BotRoom] {
        let r = try await backend.get("/api/rooms")
        if r.status == 404 { return [] }
        let j = try check(r).json
        return (j?["rooms"]?.array ?? []).compactMap(BotRoom.init)
    }

    @discardableResult
    func createRoom(_ body: JSONValue) async throws -> BotRoom {
        let j = try check(await backend.post("/api/rooms", json: body)).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    @discardableResult
    func updateRoom(_ threadId: String, body: JSONValue) async throws -> BotRoom {
        let j = try check(await backend.put("/api/rooms/\(threadId)", json: body)).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    func deleteRoom(_ threadId: String, deleteThread: Bool = false) async throws {
        let suffix = deleteThread ? "?deleteThread=1" : ""
        _ = try check(await backend.delete("/api/rooms/\(threadId)\(suffix)"))
    }

    @discardableResult
    func addRoomMember(_ threadId: String, botId: String, role: String = "member") async throws -> BotRoom {
        let j = try check(await backend.post("/api/rooms/\(threadId)/members", json: ["botId": .string(botId), "role": .string(role)])).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    @discardableResult
    func removeRoomMember(_ threadId: String, botId: String) async throws -> BotRoom {
        let j = try check(await backend.delete("/api/rooms/\(threadId)/members/\(botId)")).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    @discardableResult
    func pauseRoom(_ threadId: String) async throws -> BotRoom {
        let j = try check(await backend.post("/api/rooms/\(threadId)/pause", json: .object([:]))).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    @discardableResult
    func resumeRoom(_ threadId: String) async throws -> BotRoom {
        let j = try check(await backend.post("/api/rooms/\(threadId)/resume", json: .object([:]))).json
        guard let room = j.flatMap(BotRoom.init) else { throw APIError(status: 500, message: "Bad room payload") }
        return room
    }

    @discardableResult
    func setRoomGoal(_ threadId: String, body: JSONValue) async throws -> BotGoal {
        let j = try check(await backend.put("/api/rooms/\(threadId)/goal", json: body)).json
        guard let goal = BotGoal(j) else { throw APIError(status: 500, message: "Bad goal payload") }
        return goal
    }

    @discardableResult
    func updateRoomGoalStatus(_ threadId: String, status: String) async throws -> BotGoal {
        let j = try check(await backend.post("/api/rooms/\(threadId)/goal/status", json: ["status": .string(status)])).json
        guard let goal = BotGoal(j) else { throw APIError(status: 500, message: "Bad goal payload") }
        return goal
    }

    @discardableResult
    func startRoomGoal(_ threadId: String) async throws -> BotGoal {
        let j = try check(await backend.post("/api/rooms/\(threadId)/goal/start", json: .object([:]))).json
        guard let goal = BotGoal(j?["goal"] ?? j) else { throw APIError(status: 500, message: "Bad goal payload") }
        return goal
    }

    @discardableResult
    func addRoomGoalTask(_ threadId: String, body: JSONValue) async throws -> BotGoalTask {
        let j = try check(await backend.post("/api/rooms/\(threadId)/goal/tasks", json: body)).json
        guard let task = j.flatMap(BotGoalTask.init) else { throw APIError(status: 500, message: "Bad task payload") }
        return task
    }

    @discardableResult
    func updateRoomGoalTask(_ threadId: String, taskId: String, body: JSONValue) async throws -> BotGoalTask {
        let j = try check(await backend.put("/api/rooms/\(threadId)/goal/tasks/\(taskId)", json: body)).json
        guard let task = j.flatMap(BotGoalTask.init) else { throw APIError(status: 500, message: "Bad task payload") }
        return task
    }
}

// MARK: - A bot's own routines and memory

/// One day's note in a bot's memory folder (memory/YYYY-MM-DD.md).
struct BotMemoryNoteRef: Identifiable, Equatable, Sendable {
    var date: String
    var path: String
    var size: Int

    var id: String { date }

    init?(_ j: JSONValue) {
        guard let date = j["date"]?.string, !date.isEmpty else { return nil }
        self.date = date
        path = j["path"]?.string ?? ""
        size = j["size"]?.int ?? 0
    }

    /// "Sat, Dec 20" (with the year when it isn't this one).
    var title: String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: date) else { return date }
        let sameYear = Calendar.current.isDate(d, equalTo: .now, toGranularity: .year)
        return sameYear
            ? d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
            : d.formatted(.dateTime.year().month(.abbreviated).day())
    }
}

/// Someone the bot keeps a profile of (people/<name>.md).
struct BotMemoryPerson: Identifiable, Equatable, Sendable {
    var name: String
    var path: String

    var id: String { path.isEmpty ? name : path }

    init?(_ j: JSONValue) {
        guard let name = j["name"]?.string, !name.isEmpty else { return nil }
        self.name = name
        path = j["path"]?.string ?? ""
    }
}

/// A bot's memory folder: MEMORY.md, its daily notes (newest first) and
/// the people it knows (GET/PUT /api/bots/:id/memory).
struct BotMemory: Equatable, Sendable {
    var dir: String
    var memoryPath: String
    var memory: String
    var notes: [BotMemoryNoteRef]
    var people: [BotMemoryPerson]

    init(_ j: JSONValue?) {
        dir = j?["dir"]?.string ?? ""
        memoryPath = j?["memoryPath"]?.string ?? ""
        memory = j?["memory"]?.string ?? ""
        notes = (j?["notes"]?.array ?? []).compactMap(BotMemoryNoteRef.init)
        people = (j?["people"]?.array ?? []).compactMap(BotMemoryPerson.init)
    }
}

/// One search hit: a line of one of its files, or a stored memory.
struct BotMemoryHit: Identifiable, Equatable, Sendable {
    enum Source: String, Sendable { case file, memory }

    var source: Source
    var text: String
    /// The file and line, for a file hit ("2026-12-20.md:12").
    var place: String?
    let id: String

    init?(_ j: JSONValue, index: Int = 0) {
        let source = Source(rawValue: j["source"]?.string ?? "") ?? (j["path"] != nil ? .file : .memory)
        let text = (source == .file ? j["text"]?.string : j["content"]?.string) ?? j["text"]?.string ?? j["content"]?.string ?? ""
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        self.source = source
        self.text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if source == .file, let path = j["path"]?.string, !path.isEmpty {
            let file = (path as NSString).lastPathComponent
            place = j["line"]?.int.map { "\(file):\($0)" } ?? file
        }
        id = j["id"]?.string ?? "\(index):\(place ?? ""):\(text.prefix(40))"
    }
}

/// The routine form, read from and written back to a cron job whose
/// `payload.botId` names the bot. "Daily" is a cron "M H * * *" in the
/// phone's time zone; a channel delivery runs isolated and posts there,
/// the 1:1 chat runs in the bot's DM thread (no threadId: the server
/// finds it at run time).
struct BotRoutineDraft: Equatable, Sendable {
    enum Mode: String, CaseIterable, Sendable { case daily, every, cron, once }
    enum Unit: String, CaseIterable, Sendable { case minutes = "m", hours = "h", days = "d" }

    var name = ""
    var prompt = ""
    var mode: Mode = .daily
    var hour = 9
    var minute = 0
    var everyCount = 1
    var everyUnit: Unit = .hours
    var cron = "0 9 * * 1-5"
    var once: Date
    var timezone: String
    /// "platform:chatId" of one of the bot's channels; nil = its 1:1 chat.
    var channel: String?
    var model = ""
    var effort = ""

    init(now: Date = .now, timezone: TimeZone = .current) {
        // An hour from now, on the hour.
        let cal = Calendar.current
        let next = cal.date(byAdding: .hour, value: 1, to: now) ?? now
        once = cal.date(bySetting: .minute, value: 0, of: next) ?? next
        self.timezone = timezone.identifier
    }

    init(_ r: Routine, now: Date = .now) {
        self.init(now: now)
        name = r.name
        prompt = r.prompt
        if let tz = r.timezone, !tz.isEmpty { timezone = tz }
        model = r.model ?? ""
        effort = r.reasoningEffort ?? ""
        if let to = r.deliverTo {
            channel = "\(r.deliveryPlatform ?? "telegram"):\(to)"
        }
        switch r.kind {
        case .every:
            let n = Int(r.schedule.dropLast()) ?? 0
            if n > 0, let u = r.schedule.last.flatMap({ Unit(rawValue: String($0)) }) {
                mode = .every; everyCount = n; everyUnit = u
            } else if n > 0, r.schedule.last == "s" {
                mode = .every; everyCount = max(1, n / 60); everyUnit = .minutes
            } else {
                mode = .cron; cron = r.schedule
            }
        case .at:
            mode = .once
            if let d = PersonalDates.parse(r.schedule) { once = d }
        case .cron:
            if let (h, m) = Self.daily(r.schedule) {
                mode = .daily; hour = h; minute = m
            } else {
                mode = .cron; cron = r.schedule
            }
        }
    }

    /// "30 7 * * *" → (7, 30); anything else isn't a plain daily time.
    static func daily(_ s: String) -> (Int, Int)? {
        let f = s.split(separator: " ")
        guard f.count == 5, f[2] == "*", f[3] == "*", f[4] == "*",
              let m = Int(f[0]), let h = Int(f[1]), (0..<60).contains(m), (0..<24).contains(h) else { return nil }
        return (h, m)
    }

    var scheduleType: String {
        switch mode {
        case .daily, .cron: "cron"
        case .every: "every"
        case .once: "at"
        }
    }

    var schedule: String {
        switch mode {
        case .daily: "\(minute) \(hour) * * *"
        case .every: "\(everyCount)\(everyUnit.rawValue)"
        case .cron: cron.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        case .once: Self.iso.string(from: once)
        }
    }

    nonisolated(unsafe) private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    var trimmedName: String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { return n }
        // Unnamed: the first line of what it does.
        let first = prompt.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n").first.map(String.init) ?? ""
        return first.count > 40 ? String(first.prefix(40)) + "…" : first
    }

    func isValid(now: Date = .now) -> Bool {
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        switch mode {
        case .daily: return true
        case .every: return everyCount > 0
        case .cron: return CronExpr(schedule) != nil
        case .once: return once > now
        }
    }

    /// What the schedule reads as, the same words as the routine lists.
    var summary: String { RoutineSchedule.describe(asRoutine()) }

    /// The draft as a routine, for the shared schedule and effort helpers.
    func asRoutine(id: String = "draft") -> Routine {
        var payload: [String: JSONValue] = ["agentTurn": .string(prompt)]
        if scheduleType == "cron" { payload["timezone"] = .string(timezone) }
        if !model.isEmpty { payload["model"] = .string(model) }
        if !effort.isEmpty { payload["reasoningEffort"] = .string(effort) }
        return Routine(.object([
            "id": .string(id), "name": .string(trimmedName), "scheduleType": .string(scheduleType),
            "schedule": .string(schedule), "enabled": .bool(true), "payload": .object(payload),
        ]))!
    }

    private var channelParts: (platform: String, chatId: String)? {
        guard let channel, let colon = channel.firstIndex(of: ":") else { return nil }
        let chatId = String(channel[channel.index(after: colon)...])
        return chatId.isEmpty ? nil : (String(channel[..<colon]), chatId)
    }

    /// POST /api/cron/jobs.
    func createBody(botId: String) -> JSONValue {
        var payload: [String: JSONValue] = [
            "botId": .string(botId),
            "agentTurn": .string(prompt.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]
        if scheduleType == "cron" { payload["timezone"] = .string(timezone) }
        if let to = channelParts {
            payload["deliverTo"] = .string(to.chatId)
            payload["deliveryPlatform"] = .string(to.platform)
        }
        if !model.isEmpty { payload["model"] = .string(model) }
        if !effort.isEmpty { payload["reasoningEffort"] = .string(effort) }
        return .object([
            "name": .string(trimmedName),
            "scheduleType": .string(scheduleType),
            "schedule": .string(schedule),
            "executionMode": .string(channelParts == nil ? "main" : "isolated"),
            "enabled": .bool(true),
            "payload": .object(payload),
        ])
    }

    /// PUT /api/cron/jobs/:id — the server merges the payload, so what the
    /// form cleared is sent empty (deliverTo "", model "", effort "").
    func patchBody(botId: String, original: Routine) -> JSONValue {
        guard case .object(var body) = createBody(botId: botId), case .object(var payload)? = body["payload"] else {
            return createBody(botId: botId)
        }
        if channelParts == nil, original.deliverTo != nil { payload["deliverTo"] = .string("") }
        if model.isEmpty, original.model != nil { payload["model"] = .string("") }
        if effort.isEmpty, original.reasoningEffort != nil { payload["reasoningEffort"] = .string("") }
        // The check-in's prompt is the Mac's own (it rewrites it on sync).
        if original.botCheckIn { payload["agentTurn"] = nil }
        body["payload"] = .object(payload)
        body["enabled"] = nil
        return .object(body)
    }
}

extension BinyAPI {
    private func botPath(_ id: String) -> String {
        "/api/bots/" + (id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id)
    }

    /// The bot's own routines; nil when the Mac's Biny predates them (404).
    func botRoutines(_ id: String) async throws -> [Routine]? {
        let r = try await backend.get(botPath(id) + "/routines")
        if r.status == 404 { return nil }
        return (try check(r).json?["routines"]?.array ?? []).compactMap(Routine.init)
    }

    /// nil when the Mac's Biny predates bot memory (404).
    func botMemory(_ id: String) async throws -> BotMemory? {
        let r = try await backend.get(botPath(id) + "/memory")
        if r.status == 404 { return nil }
        return BotMemory(try check(r).json)
    }

    @discardableResult
    func saveBotMemory(_ id: String, content: String) async throws -> BotMemory {
        BotMemory(try check(await backend.put(botPath(id) + "/memory", json: ["content": .string(content)])).json)
    }

    func botMemoryNote(_ id: String, date: String) async throws -> String {
        let enc = date.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? date
        return try check(await backend.get(botPath(id) + "/memory/notes/\(enc)")).json?["content"]?.string ?? ""
    }

    func searchBotMemory(_ id: String, query: String, limit: Int = 20) async throws -> [BotMemoryHit] {
        let r = try check(await backend.get(botPath(id) + "/memory/search" + Self.query([("q", query), ("limit", String(limit))])))
        return (r.json?["results"]?.array ?? []).enumerated().compactMap { BotMemoryHit($1, index: $0) }
    }
}
