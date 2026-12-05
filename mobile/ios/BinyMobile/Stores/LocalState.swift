import Foundation

struct OutboxItem: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let attachments: [AttachmentRef]
    let at: Date
    var attempts: Int
}

@MainActor
enum LocalState {
    private static let defaults = UserDefaults.standard
    private static let scoped = ["composer.drafts", "chat.outbox", "chat.seenReplies", "chat.seenRepliesSince", "threads.readAt", "relay.lan"]
    static let outboxLifetime: TimeInterval = 7 * 24 * 3600
    private static let maxHistory = 200
    private static let maxSeenReplies = 800

    static func forget(computerId: String) {
        for key in scoped { defaults.removeObject(forKey: "\(key).\(computerId)") }
    }

    static func draft(computerId: String, sessionId: String) -> String? {
        dictionary("composer.drafts", computerId)[sessionId]
    }

    static func setDraft(_ text: String, computerId: String, sessionId: String) {
        var drafts = dictionary("composer.drafts", computerId)
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        guard drafts[sessionId] != value else { return }
        drafts[sessionId] = value
        setDictionary(drafts, "composer.drafts", computerId)
    }

    static func outbox(computerId: String, sessionId: String) -> [OutboxItem] {
        let cutoff = Date.now.addingTimeInterval(-outboxLifetime)
        return (allOutbox(computerId)[sessionId] ?? []).filter { $0.at > cutoff }
    }

    static func upsertOutbox(_ item: OutboxItem, computerId: String, sessionId: String) {
        var all = allOutbox(computerId)
        var items = (all[sessionId] ?? []).filter { $0.id != item.id }
        items.append(item)
        all[sessionId] = items
        saveOutbox(all, computerId)
    }

    static func removeOutbox(id: String, computerId: String, sessionId: String) {
        var all = allOutbox(computerId)
        guard let items = all[sessionId], items.contains(where: { $0.id == id }) else { return }
        let rest = items.filter { $0.id != id }
        all[sessionId] = rest.isEmpty ? nil : rest
        saveOutbox(all, computerId)
    }

    static func readAt(computerId: String) -> [String: Date] {
        guard let data = defaults.data(forKey: "threads.readAt.\(computerId)") else { return [:] }
        return (try? JSONDecoder().decode([String: Date].self, from: data)) ?? [:]
    }

    static func markRead(computerId: String, sessionId: String, at date: Date = .now) {
        var all = readAt(computerId: computerId)
        all[sessionId] = date
        if let data = try? JSONEncoder().encode(all) { defaults.set(data, forKey: "threads.readAt.\(computerId)") }
    }

    static func readSince(computerId: String) -> Date {
        let key = "chat.seenRepliesSince.\(computerId)"
        if let value = defaults.object(forKey: key) as? Double { return Date(timeIntervalSince1970: value) }
        let now = Date.now
        defaults.set(now.timeIntervalSince1970, forKey: key)
        return now
    }

    static func seenReply(computerId: String, sessionId: String) -> String? {
        dictionary("chat.seenReplies", computerId)[sessionId]
    }

    static func setSeenReply(_ turnId: String, computerId: String, sessionId: String) {
        var seen = dictionary("chat.seenReplies", computerId)
        guard seen[sessionId] != turnId else { return }
        seen[sessionId] = turnId
        if seen.count > maxSeenReplies {
            for key in seen.keys.shuffled().prefix(seen.count - 600) where key != sessionId { seen[key] = nil }
        }
        setDictionary(seen, "chat.seenReplies", computerId)
    }

    static func lan(computerId: String) -> JSONValue? {
        guard let data = defaults.data(forKey: "relay.lan.\(computerId)") else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    static func setLan(_ value: JSONValue?, computerId: String) {
        if let value, let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: "relay.lan.\(computerId)") }
        else { defaults.removeObject(forKey: "relay.lan.\(computerId)") }
    }

    static var history: [String] { defaults.stringArray(forKey: "composer.history") ?? [] }

    static func remember(_ text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        var items = history
        if items.last == value { return }
        items.append(value)
        if items.count > maxHistory { items.removeFirst(items.count - maxHistory) }
        defaults.set(items, forKey: "composer.history")
    }

    private static func dictionary(_ key: String, _ computerId: String) -> [String: String] {
        defaults.dictionary(forKey: "\(key).\(computerId)") as? [String: String] ?? [:]
    }

    private static func setDictionary(_ value: [String: String], _ key: String, _ computerId: String) {
        if value.isEmpty { defaults.removeObject(forKey: "\(key).\(computerId)") } else { defaults.set(value, forKey: "\(key).\(computerId)") }
    }

    private static func allOutbox(_ computerId: String) -> [String: [OutboxItem]] {
        guard let data = defaults.data(forKey: "chat.outbox.\(computerId)") else { return [:] }
        return (try? JSONDecoder().decode([String: [OutboxItem]].self, from: data)) ?? [:]
    }

    private static func saveOutbox(_ value: [String: [OutboxItem]], _ computerId: String) {
        if value.isEmpty { defaults.removeObject(forKey: "chat.outbox.\(computerId)"); return }
        if let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: "chat.outbox.\(computerId)") }
    }
}

struct HistoryCursor {
    private var index: Int?
    private var shown: String?

    mutating func older(current: String, history: [String]) -> String? {
        guard !history.isEmpty else { return nil }
        if index == nil || shown != current {
            guard current.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            index = history.count
        }
        let next = max(0, index! - 1)
        index = next
        shown = history[next]
        return shown
    }

    mutating func newer(current: String, history: [String]) -> String? {
        guard let position = index, shown == current else { return nil }
        if position + 1 >= history.count {
            reset()
            return ""
        }
        index = position + 1
        shown = history[position + 1]
        return shown
    }

    mutating func reset() { index = nil; shown = nil }
}
