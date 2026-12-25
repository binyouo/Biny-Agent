import Foundation

// Thread groups made on the computer (`metadata.threadGroup = {id, name}`,
// the desktop sidebar's sb_groups.go) in the phone's chat lists: a group's
// chats gather where its most recent one is, under a row with the group's
// name and count that folds them (Discord: Daniel).

extension ThreadGrouping {
    /// One row of a list with thread groups: a group's heading, or a chat
    /// (indented one step under a heading).
    enum GroupedRow: Identifiable, Equatable {
        case header(ThreadGroup, count: Int, collapsed: Bool)
        case thread(NestedThread, indent: Int)

        var id: String {
            switch self {
            case let .header(g, _, _): return ThreadGrouping.threadGroupKey(g.id)
            case let .thread(n, _): return n.id
            }
        }

        /// The chat on this row; nil on a heading.
        var threadId: String? {
            if case let .thread(n, _) = self { return n.id }
            return nil
        }
    }

    /// The key a group's fold is kept under, beside the projects'.
    static func threadGroupKey(_ id: String) -> String { "tg:" + id }

    /// A chat with the chats nested under it (a Lead's).
    private static func blocks(_ items: [NestedThread]) -> [[NestedThread]] {
        var out: [[NestedThread]] = []
        for it in items {
            if it.depth == 0 || out.isEmpty { out.append([it]) } else { out[out.count - 1].append(it) }
        }
        return out
    }

    /// items with each group's chats moved up to its first one, so a group
    /// reads as one place in the list. The rest keep their order.
    static func gatherThreadGroups(_ items: [NestedThread]) -> [NestedThread] {
        guard items.contains(where: { $0.depth == 0 && $0.thread.threadGroup != nil }) else { return items }
        var order: [String] = []
        var byKey: [String: [[NestedThread]]] = [:]
        for b in blocks(items) {
            let key = b[0].thread.threadGroup.map { threadGroupKey($0.id) } ?? "t:" + b[0].id
            if byKey[key] == nil { order.append(key) }
            byKey[key, default: []].append(b)
        }
        return order.flatMap { (byKey[$0] ?? []).flatMap { $0 } }
    }

    /// How many chats each group holds in items (top-level ones).
    static func threadGroupCounts(_ items: [NestedThread]) -> [String: Int] {
        var out: [String: Int] = [:]
        for it in items where it.depth == 0 {
            if let g = it.thread.threadGroup { out[g.id, default: 0] += 1 }
        }
        return out
    }

    /// The rows for items (gathered, then cut to what the list shows): a
    /// heading before each group's first chat, its chats one step in, none
    /// while it is folded but the open chat, which stays.
    static func threadGroupRows(_ items: [NestedThread], counts: [String: Int], isCollapsed: (String) -> Bool, openId: String?) -> [GroupedRow] {
        guard items.contains(where: { $0.depth == 0 && $0.thread.threadGroup != nil }) else {
            return items.map { .thread($0, indent: 0) }
        }
        var out: [GroupedRow] = []
        var headed: Set<String> = []
        for b in blocks(items) {
            guard b[0].depth == 0, let g = b[0].thread.threadGroup else {
                out += b.map { .thread($0, indent: 0) }
                continue
            }
            let folded = isCollapsed(g.id)
            if headed.insert(g.id).inserted {
                out.append(.header(g, count: counts[g.id] ?? 1, collapsed: folded))
            }
            out += b.filter { !folded || $0.id == openId }.map { .thread($0, indent: 1) }
        }
        return out
    }
}
