// How threads fall into projects. Mirrors the desktop ProjectSidebar:
// a thread belongs to the root of its workspace (worktrees fold into the
// project they were cut from), unknown or session workspaces mean "no
// project", and that group always comes last.

import Foundation

enum ThreadGrouping {
    static let uncategorized = "__uncategorized__"

    struct Group: Identifiable, Equatable {
        let id: String
        let workspace: Workspace?
        var threads: [ChatThread]

        var title: String { workspace?.displayName ?? String(localized: "No project") }
        var isProject: Bool { workspace != nil }
    }

    /// Follow parent links up to the root, guarding against cycles.
    static func rootId(of id: String, in map: [String: Workspace]) -> String {
        var current = id
        var seen: Set<String> = []
        while let ws = map[current], let parent = ws.parentWorkspaceId, seen.insert(current).inserted {
            current = parent
        }
        return current
    }

    /// The project a thread shows under, or nil for the "No project" group.
    static func project(for thread: ChatThread, in workspaces: [Workspace]) -> Workspace? {
        guard let wid = thread.workspaceId else { return nil }
        let map = Dictionary(workspaces.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        guard map[wid] != nil else { return nil }
        return map[rootId(of: wid, in: map)]
    }

    /// Projects in `order` first, in that order; the rest A→Z by name after
    /// them, as the desktop sidebar ranks them.
    static func ordered<T>(_ items: [T], order: [String], id: (T) -> String, name: (T) -> String) -> [T] {
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return items.sorted { a, b in
            switch (rank[id(a)], rank[id(b)]) {
            case let (x?, y?): return x < y
            case (.some, nil): return true
            case (nil, .some): return false
            case (nil, nil): return name(a).localizedCaseInsensitiveCompare(name(b)) == .orderedAscending
            }
        }
    }

    /// A project's threads: favorited ones first, then the rest, each part
    /// newest first. A star pins a thread within its own project, as the
    /// desktop sidebar does (src/lib/projectThreadOrder.ts). The Recent sort
    /// (`favoritesFirst` off) is newest first only.
    static func projectOrdered(_ threads: [ChatThread], favoritesFirst: Bool = true,
                               isFavorited: (ChatThread) -> Bool = { $0.isFavorited }) -> [ChatThread] {
        threads.sorted { a, b in
            if favoritesFirst {
                let fa = isFavorited(a), fb = isFavorited(b)
                if fa != fb { return fa }
            }
            return a.updatedAt > b.updatedAt
        }
    }

    /// A project's chats in the order they were dragged to on the Mac
    /// (desktop z9_threadorder.go; Discord: zyd147_79408): chats the order
    /// doesn't know (newer ones) lead in their usual order, the rest follow
    /// in the dragged order.
    static func dragOrdered(_ threads: [ChatThread], order: [String]?) -> [ChatThread] {
        guard let order, !order.isEmpty, threads.count > 1 else { return threads }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        let fresh = threads.filter { rank[$0.id] == nil }
        let known = threads.enumerated().filter { rank[$0.element.id] != nil }
            .sorted { (rank[$0.element.id]!, $0.offset) < (rank[$1.element.id]!, $1.offset) }.map(\.element)
        return fresh + known
    }

    /// Non-empty groups, projects in `order` (then A→Z by name), "No
    /// project" last. Threads inside a project are favorites first, then
    /// newest first; "No project" is newest first. `sort` is the phone's
    /// choice: Recent drops favorites-first everywhere, Pinned puts
    /// favorites first in "No project" too.
    static func groups(threads: [ChatThread], workspaces: [Workspace], order: [String] = [],
                       threadOrder: [String: [String]] = [:],
                       threadSort: ProjectThreadSort = .recent,
                       sort: ChatListSort? = nil,
                       isFavorited: (ChatThread) -> Bool = { $0.isFavorited }) -> [Group] {
        let favoritesFirst = sort != .recent
        let map = Dictionary(workspaces.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var buckets: [String: [ChatThread]] = [:]
        for t in threads {
            let key: String
            if let wid = t.workspaceId, map[wid] != nil { key = rootId(of: wid, in: map) } else { key = uncategorized }
            buckets[key, default: []].append(t)
        }
        var out: [Group] = []
        for (key, ts) in buckets where key != uncategorized {
            let ordered = projectOrdered(ts, favoritesFirst: favoritesFirst, isFavorited: isFavorited)
            let finalThreads = threadSort == .manual ? dragOrdered(ordered, order: threadOrder[key]) : ordered
            out.append(Group(id: key, workspace: map[key], threads: finalThreads))
        }
        out = ordered(out, order: order, id: \.id, name: { $0.workspace?.name ?? "" })
        if let rest = buckets[uncategorized], !rest.isEmpty {
            let threads = sort == .pinned ? projectOrdered(rest, isFavorited: isFavorited) : rest.sorted { $0.updatedAt > $1.updatedAt }
            out.append(Group(id: uncategorized, workspace: nil, threads: threads))
        }
        return out
    }

    /// A group shows this many chats until "Show all" is tapped, as the
    /// desktop sidebar does (PROJECT_RECENT_THREAD_LIMIT in ProjectSidebar).
    static let recentLimit = 5

    /// How long a card shown in full stays so while a chat covers the
    /// list: back within it, the card is still open where you left it
    /// (Discord: Been); away longer, it folds back to the recent five.
    static let revealHold: TimeInterval = 60

    static func keepsRevealed(coveredAt: Date?, now: Date = Date()) -> Bool {
        guard let coveredAt else { return true }
        return now.timeIntervalSince(coveredAt) <= revealHold
    }

    /// The chats a group card lists, and how many "Show all" would add.
    /// Folded, the first `recentLimit` show, plus the open chat when it sits
    /// further down, so the page beside the list keeps its row. `hidden` is
    /// nil when the group is too short to fold at all.
    static func folded(_ threads: [ChatThread], revealed: Bool, openId: String?, limit: Int = recentLimit) -> (shown: [ChatThread], hidden: Int?) {
        guard threads.count > limit else { return (threads, nil) }
        if revealed { return (threads, threads.count - limit) }
        var shown = Array(threads.prefix(limit))
        if let openId, let i = threads.firstIndex(where: { $0.id == openId }), i >= limit {
            shown.append(threads[i])
        }
        return (shown, threads.count - shown.count)
    }

    /// Desktop sidebar pins (slots 1…3), in slot order.
    static func pinned(_ threads: [ChatThread]) -> [ChatThread] {
        threads.filter { ($0.sidebarPinSlot ?? 0) >= 1 && ($0.sidebarPinSlot ?? 0) <= 3 }
            .sorted { ($0.sidebarPinSlot ?? 0) < ($1.sidebarPinSlot ?? 0) }
    }

    // MARK: Lead nesting

    struct NestedThread: Identifiable, Equatable {
        let thread: ChatThread
        let depth: Int
        /// How many chats nest right under it in the same list.
        var kids: Int = 0
        var id: String { thread.id }
    }

    static let maxNestDepth = 4

    /// Places each thread whose `leadParentId` is present in `threads` right
    /// under its Lead parent, indented by depth (cycle-safe). When no thread
    /// nests under another in `threads`, the original order is preserved.
    static func nested(_ threads: [ChatThread]) -> [NestedThread] {
        guard threads.count > 1 else {
            return threads.map { NestedThread(thread: $0, depth: 0) }
        }
        let shown = Set(threads.map(\.id))
        var kidsOf: [String: [ChatThread]] = [:]
        var top: [ChatThread] = []
        top.reserveCapacity(threads.count)
        for t in threads {
            if let pid = t.leadParentId, pid != t.id, shown.contains(pid) {
                kidsOf[pid, default: []].append(t)
            } else {
                top.append(t)
            }
        }
        if kidsOf.isEmpty {
            return threads.map { NestedThread(thread: $0, depth: 0) }
        }
        var out: [NestedThread] = []
        out.reserveCapacity(threads.count)
        var seen: Set<String> = []
        func emit(_ t: ChatThread, _ depth: Int) {
            guard seen.insert(t.id).inserted else { return }
            out.append(NestedThread(thread: t, depth: depth, kids: kidsOf[t.id]?.count ?? 0))
            for k in kidsOf[t.id] ?? [] {
                emit(k, min(depth + 1, maxNestDepth))
            }
        }
        for t in top { emit(t, 0) }
        // Guard against pure cycles among threads not reachable from top.
        for t in threads where !seen.contains(t.id) { emit(t, 0) }
        return out
    }

    /// `items` with the chats under each folded Lead left out, as the
    /// desktop sidebar's fold (lead_nest.go): the open chat and the Leads
    /// above it stay, so the page beside the list keeps its row.
    static func foldLeads(_ items: [NestedThread], isFolded: (String) -> Bool, openId: String?) -> [NestedThread] {
        guard items.contains(where: { $0.kids > 0 }) else { return items }
        var keep: Set<String> = []
        if let openId {
            let byId = Dictionary(items.map { ($0.thread.id, $0.thread) }, uniquingKeysWith: { a, _ in a })
            var id: String? = openId
            while let cur = id, byId[cur] != nil, keep.insert(cur).inserted { id = byId[cur]?.leadParentId }
        }
        var out: [NestedThread] = []
        out.reserveCapacity(items.count)
        var foldedAt = -1
        for it in items {
            if foldedAt >= 0 && it.depth <= foldedAt { foldedAt = -1 }
            if foldedAt >= 0 && !keep.contains(it.thread.id) { continue }
            out.append(it)
            if foldedAt < 0 && it.kids > 0 && isFolded(it.thread.id) { foldedAt = it.depth }
        }
        return out
    }

    // MARK: GTD

    /// The desktop GTD sidebar's statuses, in its order (GTDSidebar.tsx).
    static let gtdStatuses: [(id: String, title: String, symbol: String)] = [
        ("inbox", String(localized: "Inbox"), "tray"),
        ("todo", String(localized: "To Do"), "list.bullet"),
        ("in_progress", String(localized: "In Progress"), "clock"),
        ("done", String(localized: "gtd.done", defaultValue: "Done"), "checkmark.circle"),
        ("archived", String(localized: "Archived"), "archivebox"),
    ]

    /// A GTD section shows this many chats until "Show all" is tapped
    /// (MAX_THREADS_PER_SECTION on the desktop).
    static let gtdLimit = 20

    struct GTDSection: Identifiable, Equatable {
        enum Kind: Equatable { case favorites, status, label(color: String) }
        /// favorites, status-<id> or label-<id>, as the desktop keys them.
        let id: String
        let kind: Kind
        let title: String
        let symbol: String
        var threads: [ChatThread]
    }

    /// Effective GTD status for a thread in the GTD view: persisted non-inbox
    /// statuses are always respected; an inbox thread that is actively
    /// generating, running a background subagent, actively leading, or a Lead
    /// child of an in_progress Lead surfaces under `in_progress` instead of
    /// piling up in Inbox.
    static func effectiveGtdStatus(for thread: ChatThread, in byId: [String: ChatThread],
                                   activeLeadIds: Set<String> = [],
                                   subagentWorkingIds: Set<String> = [],
                                   memo: inout [String: String]) -> String {
        if let cached = memo[thread.id] { return cached }
        if thread.gtdStatus != "inbox" {
            memo[thread.id] = thread.gtdStatus
            return thread.gtdStatus
        }
        if thread.isGenerating || subagentWorkingIds.contains(thread.id) || activeLeadIds.contains(thread.id) {
            memo[thread.id] = "in_progress"
            return "in_progress"
        }
        memo[thread.id] = "inbox" // cycle guard
        if let pid = thread.leadParentId, let parent = byId[pid] {
            if effectiveGtdStatus(for: parent, in: byId, activeLeadIds: activeLeadIds, subagentWorkingIds: subagentWorkingIds, memo: &memo) == "in_progress" {
                memo[thread.id] = "in_progress"
                return "in_progress"
            }
        }
        return "inbox"
    }

    /// The desktop GTD sidebar's sections: Favorites (pinned favorites in
    /// their order, then the rest newest first), each status that has
    /// chats, then every label in its order (a label shows even when
    /// empty). A chat sits under its status and under each of its labels,
    /// newest first; sorted by Pinned, its favorites lead there.
    static func gtdSections(threads: [ChatThread], labels: [ThreadLabel],
                            sort: ChatListSort = .recent,
                            isFavorited: (ChatThread) -> Bool = { $0.isFavorited },
                            activeLeadIds: Set<String> = [],
                            subagentWorkingIds: Set<String> = []) -> [GTDSection] {
        let newest = threads.sorted { a, b in a.updatedAt != b.updatedAt ? a.updatedAt > b.updatedAt : a.id < b.id }
        // Status and label sections: newest first, or favorites first then newest.
        let listed = sort == .pinned ? newest.filter(isFavorited) + newest.filter { !isFavorited($0) } : newest
        let byId = Dictionary(newest.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var memo: [String: String] = [:]
        var out: [GTDSection] = []
        let favs = newest.filter(isFavorited)
        let pinnedFavs = favs.filter(\.isFavoritePinned).enumerated()
            .sorted { $0.element.favoritePinnedOrder != $1.element.favoritePinnedOrder ? $0.element.favoritePinnedOrder > $1.element.favoritePinnedOrder : $0.offset < $1.offset }
            .map(\.element)
        if !favs.isEmpty {
            out.append(GTDSection(id: "favorites", kind: .favorites, title: String(localized: "Favorites"), symbol: "star.fill",
                                  threads: pinnedFavs + favs.filter { !$0.isFavoritePinned }))
        }
        for st in gtdStatuses {
            let list = listed.filter { effectiveGtdStatus(for: $0, in: byId, activeLeadIds: activeLeadIds, subagentWorkingIds: subagentWorkingIds, memo: &memo) == st.id }
            if list.isEmpty { continue }
            out.append(GTDSection(id: "status-" + st.id, kind: .status, title: st.title, symbol: st.symbol, threads: list))
        }
        for lb in labels.enumerated().sorted(by: { $0.element.sortOrder != $1.element.sortOrder ? $0.element.sortOrder < $1.element.sortOrder : $0.offset < $1.offset }).map(\.element) {
            out.append(GTDSection(id: "label-" + lb.id, kind: .label(color: lb.color), title: lb.name, symbol: "tag.fill",
                                  threads: listed.filter { $0.labelIds.contains(lb.id) }))
        }
        return out
    }
}

/// A project's chats filtered from its menu, as the desktop's project menu
/// does (sb_filter.go, Discord: Been): the chats never renamed by hand,
/// those waiting on the person (a permission or a question), those with a
/// reply not yet read. Ticked together they narrow. Kept per phone, by
/// project id, in the desktop's bits.
struct ProjectChatFilter: OptionSet, Hashable, Sendable {
    let rawValue: UInt8
    static let unrenamed = ProjectChatFilter(rawValue: 1)
    static let waiting = ProjectChatFilter(rawValue: 2)
    static let unread = ProjectChatFilter(rawValue: 4)

    static let key = "biny.projectChatFilters"

    static func decode(_ raw: String) -> [String: ProjectChatFilter] {
        guard let d = raw.data(using: .utf8),
              let m = try? JSONDecoder().decode([String: UInt8].self, from: d) else { return [:] }
        return m.compactMapValues { $0 == 0 ? nil : ProjectChatFilter(rawValue: $0) }
    }

    static func encode(_ m: [String: ProjectChatFilter]) -> String {
        let plain = m.compactMapValues { $0.isEmpty ? nil : $0.rawValue }
        guard !plain.isEmpty, let d = try? JSONEncoder().encode(plain) else { return "" }
        return String(decoding: d, as: UTF8.self)
    }

    /// Whether a chat passes every filter here. `waiting` and `unread` say
    /// whether the chat waits on the person and has an unread reply.
    func matches(_ t: ChatThread, waiting: Bool, unread: Bool) -> Bool {
        if contains(.unrenamed) && t.titleByUser { return false }
        if contains(.waiting) && !waiting { return false }
        if contains(.unread) && !unread { return false }
        return true
    }
}
