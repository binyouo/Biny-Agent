// What the personal pages read from the Mac: its scheduled jobs
// (/api/cron) as routines, and its memories (/api/memories) as "About you".

import Foundation

struct Routine: Identifiable, Equatable, Sendable {
    enum Kind: String, Sendable { case at, every, cron }

    let id: String
    var name: String
    var kind: Kind
    /// A cron expression, an ISO date or an interval like "30m".
    var schedule: String
    var enabled: Bool
    var prompt: String
    var timezone: String?
    var lastRunAt: Date?
    var lastRunResult: String?
    var runCount: Int
    var model: String?
    var reasoningEffort: String?
    /// Biny's own "Check in" routine for the main conversation.
    var checkIn: Bool
    /// The bot it wakes ("biny" or none: the default one).
    var botId: String?
    /// A proactive bot's own "Check in" routine; deleting it turns the
    /// bot's "Text you first" off.
    var botCheckIn: Bool
    /// A bound chat the result goes to instead of the bot's 1:1 chat.
    var deliverTo: String?
    var deliveryPlatform: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        name = j["name"]?.string ?? String(localized: "Routine")
        kind = Kind(rawValue: j["scheduleType"]?.string ?? "") ?? .cron
        schedule = j["schedule"]?.string ?? ""
        enabled = j["enabled"]?.bool ?? false
        prompt = j["payload"]?["agentTurn"]?.string ?? j["payload"]?["systemEvent"]?.string ?? ""
        timezone = j["payload"]?["timezone"]?.string
        lastRunAt = j["lastRunAt"]?.string.flatMap(PersonalDates.parse)
        lastRunResult = j["lastRunResult"]?.string
        runCount = j["runCount"]?.int ?? 0
        model = j["payload"]?["model"]?.string.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        reasoningEffort = j["payload"]?["reasoningEffort"]?.string.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        checkIn = j["payload"]?["personalCheckIn"]?.bool ?? false
        botId = j["payload"]?["botId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        botCheckIn = j["payload"]?["botCheckIn"]?.bool ?? false
        deliverTo = j["payload"]?["deliverTo"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        deliveryPlatform = j["payload"]?["deliveryPlatform"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }
}

struct RoutineRun: Identifiable, Equatable, Sendable {
    let id: String
    let startedAt: Date?
    let completedAt: Date?
    let result: String?
    let error: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        startedAt = j["startedAt"]?.string.flatMap(PersonalDates.parse)
        completedAt = j["completedAt"]?.string.flatMap(PersonalDates.parse)
        // Delivery receipts ride in `error`; only a failed one is a failure.
        let raw = j["error"]?.string
        if raw?.hasPrefix("[Delivery Skipped]") == true {
            result = String(localized: "Nothing to say")
            error = nil
        } else {
            result = j["result"]?.string
            error = raw?.hasPrefix("[Delivery Success]") == true ? nil : raw
        }
    }
}

struct Memory: Identifiable, Equatable, Sendable {
    let id: String
    var content: String
    var tags: [String]
    var source: String?
    var permanent: Bool
    var accessCount: Int
    var createdAt: Date?
    var updatedAt: Date?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, let content = j["content"]?.string else { return nil }
        self.id = id
        self.content = content
        let meta = j["metadata"]
        tags = meta?["tags"]?.array?.compactMap(\.string) ?? []
        source = meta?["source"]?.string
        permanent = meta?["durability"]?.string == "permanent"
        accessCount = meta?["accessCount"]?.int ?? 0
        createdAt = j["createdAt"]?.string.flatMap(PersonalDates.parse)
        updatedAt = j["updatedAt"]?.string.flatMap(PersonalDates.parse)
    }
}

struct MemorySleep: Equatable, Sendable {
    var sleeping: Bool
    var nextRun: Date?
    var lastRunAt: Date?

    init(_ j: JSONValue?) {
        sleeping = j?["sleeping"]?.bool ?? false
        nextRun = j?["nextRunDate"]?.string.flatMap(PersonalDates.parse)
        lastRunAt = (j?["lastRun"]?["completedAt"]?.string ?? j?["lastRun"]?["startedAt"]?.string).flatMap(PersonalDates.parse)
    }
}

enum PersonalDates {
    nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) private static let plain = ISO8601DateFormatter()

    static func parse(_ s: String) -> Date? { fractional.date(from: s) ?? plain.date(from: s) }
}

extension BinyAPI {
    func routines() async throws -> [Routine] {
        let r = try check(await backend.get("/api/cron/jobs"))
        return (r.json?.array ?? []).compactMap(Routine.init)
    }

    @discardableResult
    func setRoutine(_ id: String, enabled: Bool) async throws -> Routine? {
        let r = try check(await backend.post("/api/cron/jobs/\(id)/toggle", json: ["enabled": .bool(enabled)]))
        return r.json.flatMap(Routine.init)
    }

    /// A new job; a bot's routine carries `payload.botId` (BotRoutineDraft).
    @discardableResult
    func createRoutine(_ body: JSONValue) async throws -> Routine? {
        let r = try check(await backend.post("/api/cron/jobs", json: body))
        return r.json.map { $0["job"] ?? $0 }.flatMap(Routine.init)
    }

    @discardableResult
    func updateRoutine(_ id: String, patch: JSONValue) async throws -> Routine? {
        let r = try check(await backend.put("/api/cron/jobs/\(id)", json: patch))
        return r.json.flatMap(Routine.init)
    }

    /// A pat on her face, kept on the Mac for the other devices (PersonalPats).
    func pat(_ threadId: String, at: Date) async throws {
        _ = try check(await backend.post("/api/threads/\(threadId)/pat", json: .object(["at": .number((at.timeIntervalSince1970 * 1000).rounded())])))
    }

    /// A chat read here, read on the other devices too (thread_read).
    func markRead(_ threadId: String) async throws {
        _ = try check(await backend.post("/api/threads/\(threadId)/read", json: .object([:])))
    }

    func runRoutineNow(_ id: String) async throws {
        _ = try check(await backend.post("/api/cron/jobs/\(id)/run", json: .object([:])))
    }

    func deleteRoutine(_ id: String) async throws {
        _ = try check(await backend.delete("/api/cron/jobs/\(id)"))
    }

    func routineRuns(_ id: String, limit: Int = 10) async throws -> [RoutineRun] {
        let r = try check(await backend.get("/api/cron/jobs/\(id)/runs" + Self.query([("limit", String(limit))])))
        return (r.json?.array ?? []).compactMap(RoutineRun.init)
    }

    /// The newest memories (by when they were learned) and how many there are in all.
    func memories(limit: Int, offset: Int = 0) async throws -> (items: [Memory], total: Int) {
        let r = try check(await backend.get("/api/memories" + Self.query([("limit", String(limit)), ("offset", String(offset))])))
        let items = (r.json?["items"]?.array ?? []).compactMap(Memory.init)
        return (items, r.json?["total"]?.int ?? items.count)
    }

    func deleteMemory(_ id: String) async throws {
        _ = try check(await backend.delete("/api/memories/\(id)"))
    }

    func memorySleep() async throws -> MemorySleep {
        MemorySleep(try check(await backend.get("/api/memories/sleep/status")).json)
    }
}
