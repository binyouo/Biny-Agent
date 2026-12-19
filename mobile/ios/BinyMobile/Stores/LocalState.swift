import Foundation

/// 待发消息：发出后还没收到电脑确认的一条。重发沿用同一 ID，电脑据此只执行一次。
struct OutboxItem: Codable, Equatable, Identifiable {
    let id: String
    let text: String
    let attachments: [AttachmentRef]
    let at: Date
    /// 已经自动重发过的次数；用完后等用户处理。
    var attempts: Int
}

/// 按配对的电脑分开保存在本机的界面状态：输入框草稿、待发队列和已读位置；输入历史全局共用。
/// 忘记一台电脑时删除它名下的全部键。键名与取值都不含配对码或其它凭据。
@MainActor
enum LocalState {
    private static let defaults = UserDefaults.standard
    /// 按电脑分开的键前缀；忘记电脑时逐个删除。
    private static let scoped = ["composer.drafts", "chat.outbox", "chat.seenReplies", "chat.seenRepliesSince", "threads.readAt", "relay.lan"]
    /// 待发消息只保留这么久，超过后不再显示也不再重发。
    static let outboxLifetime: TimeInterval = 7 * 24 * 3600
    private static let maxHistory = 200
    private static let maxSeenReplies = 800

    static func forget(computerId: String) {
        for key in scoped { defaults.removeObject(forKey: "\(key).\(computerId)") }
    }

    // MARK: - 草稿

    static func draft(computerId: String, sessionId: String) -> String? {
        dictionary("composer.drafts", computerId)[sessionId]
    }

    /// 空白草稿视为删除；内容没变时不重写。
    static func setDraft(_ text: String, computerId: String, sessionId: String) {
        var drafts = dictionary("composer.drafts", computerId)
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        guard drafts[sessionId] != value else { return }
        drafts[sessionId] = value
        setDictionary(drafts, "composer.drafts", computerId)
    }

    // MARK: - 待发队列

    static func outbox(computerId: String, sessionId: String) -> [OutboxItem] {
        let cutoff = Date.now.addingTimeInterval(-outboxLifetime)
        return (allOutbox(computerId)[sessionId] ?? []).filter { $0.at > cutoff }
    }

    /// 同一 ID 替换旧记录并移到最后。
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

    // MARK: - 快捷指令

    /// 从快捷指令收到、还没发出的话；App 被关掉后下次打开接着发。
    static var shortcuts: [String] {
        get { defaults.stringArray(forKey: "shortcut.pending") ?? [] }
        set { if newValue.isEmpty { defaults.removeObject(forKey: "shortcut.pending") } else { defaults.set(newValue, forKey: "shortcut.pending") } }
    }

    // MARK: - 已读

    /// 这条对话最后一次被看过的时间；会话列表据此标出有新回复的对话。
    static func readAt(computerId: String) -> [String: Date] {
        guard let data = defaults.data(forKey: "threads.readAt.\(computerId)") else { return [:] }
        return (try? JSONDecoder().decode([String: Date].self, from: data)) ?? [:]
    }

    static func markRead(computerId: String, sessionId: String, at date: Date = .now) {
        var all = readAt(computerId: computerId)
        all[sessionId] = date
        if let data = try? JSONEncoder().encode(all) { defaults.set(data, forKey: "threads.readAt.\(computerId)") }
    }

    /// 首次使用这台电脑的时间；之前已有的对话不算未读。
    static func readSince(computerId: String) -> Date {
        let key = "chat.seenRepliesSince.\(computerId)"
        if let value = defaults.object(forKey: key) as? Double { return Date(timeIntervalSince1970: value) }
        let now = Date.now
        defaults.set(now.timeIntervalSince1970, forKey: key)
        return now
    }

    /// 这条对话最后一条看过的回复（回合 ID）；再次打开时如果有更新的回复，就停在它的开头。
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

    // MARK: - 局域网直连

    /// 电脑上次报来的局域网地址（端口、主机名与私有地址）；连接时交给引擎，同网时先试直连。
    static func lan(computerId: String) -> JSONValue? {
        guard let data = defaults.data(forKey: "relay.lan.\(computerId)") else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    static func setLan(_ value: JSONValue?, computerId: String) {
        if let value, let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: "relay.lan.\(computerId)") }
        else { defaults.removeObject(forKey: "relay.lan.\(computerId)") }
    }

    // MARK: - 输入历史

    static var history: [String] { defaults.stringArray(forKey: "composer.history") ?? [] }

    /// 记下发出的文字；与上一条相同时不重复记录，只保留最近 200 条。
    static func remember(_ text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        var items = history
        if items.last == value { return }
        items.append(value)
        if items.count > maxHistory { items.removeFirst(items.count - maxHistory) }
        defaults.set(items, forKey: "composer.history")
    }

    // MARK: - 存取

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

/// 输入历史的浏览位置：上滑看更早的一条，下滑看更新的一条，越过最新一条回到空白。
/// 只有输入框为空或正在浏览、且文字没被改过时才翻动。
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
