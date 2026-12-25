// Port of shared/lib/threadStateLedger.ts. The invariant: a snapshot may only
// remove a message it can prove is outdated (tombstoned, or fetched after
// the message's last live write). Everything else is merge-only.

import Foundation

struct ThreadLedger: Sendable {
    private var liveWrites: [String: Date] = [:]
    private var tombstones: [String: Date] = [:]
    private var pathDropped: [String: Date] = [:]
    private var order: [String] = []
    private var fetchSeq: UInt64 = 0
    private var appliedSeq: UInt64 = 0
    private static let bound = 1000

    mutating func markLiveWrite(_ id: String, at now: Date = Date()) {
        liveWrites[id] = now
        pathDropped[id] = nil
        trim(&liveWrites)
    }

    mutating func addTombstone(_ id: String, at now: Date = Date()) {
        tombstones[id] = now
        trim(&tombstones)
    }

    mutating func markPathDropped(_ id: String, at now: Date = Date()) {
        pathDropped[id] = now
        trim(&pathDropped)
    }

    func isTombstoned(_ id: String) -> Bool { tombstones[id] != nil }
    func lastLiveWrite(_ id: String) -> Date? { liveWrites[id] }

    private func trim(_ dict: inout [String: Date]) {
        guard dict.count > Self.bound else { return }
        let oldest = dict.sorted { $0.value < $1.value }.prefix(dict.count - Self.bound)
        for (k, _) in oldest { dict[k] = nil }
    }

    /// Merge a live message into the list. Precedence mirrors
    /// mergeMessageIntoThread(): same id → replace; optimistic claim by
    /// optimisticId → replace; positional optimistic (depth+role) → replace;
    /// same slot, other id → truncate forward and append; else append.
    mutating func merge(_ incoming: ChatMessage, into list: inout [ChatMessage]) {
        var m = incoming
        if let i = list.firstIndex(where: { $0.id == m.id }) {
            if m.metadata.slotId == nil { m.metadata.slotId = list[i].metadata.slotId }
            list[i] = m
            return
        }
        if let opt = m.metadata.optimisticId, let i = list.firstIndex(where: { $0.id == opt && $0.isOptimistic }) {
            if m.metadata.slotId == nil { m.metadata.slotId = list[i].metadata.slotId }
            list[i] = m
            return
        }
        if let depth = m.metadata.depth,
           let i = list.firstIndex(where: { $0.isOptimistic && $0.metadata.depth == depth && $0.role == m.role }) {
            if m.metadata.slotId == nil { m.metadata.slotId = list[i].metadata.slotId }
            list[i] = m
            return
        }
        if let slot = m.metadata.slotId, !slot.isEmpty, let i = list.firstIndex(where: { $0.slotId == slot && $0.id != m.id }) {
            for dropped in list[i...] { markPathDropped(dropped.id) }
            list.removeSubrange(i...)
            list.append(m)
            return
        }
        list.append(m)
    }

    // MARK: Fetches

    /// One server fetch: its place in line and when it was requested.
    struct FetchTicket: Sendable, Equatable {
        let seq: UInt64
        let requestedAt: Date
    }

    /// What a landed fetch makes of the list, or nil when it is stale.
    struct Applied {
        let messages: [ChatMessage]
        let activePath: [String]
        let dropped: [String]
    }

    /// A tail window as a snapshot: the window, plus the held rows before it.
    struct Windowed {
        let snapshot: [ChatMessage]
        let earlier: Int
    }

    /// Call before the request goes out; `FetchTicket.requestedAt` is the recency fence.
    mutating func beginFetch(at now: Date = Date()) -> FetchTicket {
        fetchSeq &+= 1
        return FetchTicket(seq: fetchSeq, requestedAt: now)
    }

    /// Whether a fetch requested at `requestedAt` may stand in for `id`'s content.
    func snapshotIsCurrent(_ id: String, requestedAt: Date) -> Bool {
        guard let w = liveWrites[id] else { return true }
        return w <= requestedAt
    }

    /// Fold a landed fetch into `prev`, the live list. A fetch that started
    /// before one that already applied is stale and changes nothing. The
    /// rest reconcile (never replace), and the list takes the server's
    /// `snapshotPath` order, kept as the path along with `livePath` ids the
    /// snapshot is too old to know.
    mutating func applyFetch(ticket: FetchTicket, prev: [ChatMessage], snapshot: [ChatMessage], snapshotPath: [String], livePath: [String]) -> Applied? {
        guard ticket.seq > appliedSeq else { return nil }
        appliedSeq = ticket.seq
        let r = reconcile(prev: prev, snapshot: snapshot, requestedAt: ticket.requestedAt)
        if snapshotPath.isEmpty {
            return Applied(messages: r.messages, activePath: snapshotPath, dropped: r.dropped)
        }
        let ids = Set(r.messages.map(\.id))
        let known = Set(snapshotPath)
        let live = Set(livePath.filter { !known.contains($0) && ids.contains($0) })
        let path = Self.withLiveIds(snapshotPath, livePath: livePath, live: live)
        return Applied(messages: Self.orderedKeepingExtras(r.messages, path: path), activePath: path, dropped: r.dropped)
    }

    /// A refetch asks only for the end of the path; the rows held before
    /// that window come along in front of it, so the window never reads as
    /// the Mac removing them (merge-only for what it does not cover). They
    /// are kept only as far back as they run along `serverPath` up to the
    /// window, unless written live after `requestedAt`.
    func withHeldPrefix(held: [ChatMessage], window: [ChatMessage], offset: Int?, serverPath: [String], requestedAt: Date) -> Windowed {
        guard let offset else { return Windowed(snapshot: window, earlier: 0) }
        guard offset > 0, !held.isEmpty else { return Windowed(snapshot: window, earlier: max(0, offset)) }
        let inWindow = Set(window.map(\.id))
        guard let k = held.firstIndex(where: { inWindow.contains($0.id) }), k > 0 else {
            return Windowed(snapshot: window, earlier: offset)
        }
        if offset >= serverPath.count || serverPath[offset] != window.first?.id {
            let prefix = held[..<k].filter { !isTombstoned($0.id) }
            return Windowed(snapshot: prefix + window, earlier: max(0, offset - prefix.count))
        }
        var prefix: [ChatMessage] = []
        var i = offset - 1
        for m in held[..<k].reversed() {
            if isTombstoned(m.id) { continue }
            if i >= 0, serverPath[i] == m.id {
                prefix.append(m)
                i -= 1
            } else if !snapshotIsCurrent(m.id, requestedAt: requestedAt) {
                prefix.append(m)
            } else {
                break
            }
        }
        prefix.reverse()
        return Windowed(snapshot: prefix + window, earlier: i + 1)
    }

    static func orderedByPath(_ list: [ChatMessage], path: [String]) -> [ChatMessage] {
        guard !path.isEmpty, list.count >= 2 else { return list }
        var rank: [String: Int] = Dictionary(minimumCapacity: path.count)
        for (i, id) in path.enumerated() where rank[id] == nil { rank[id] = i }
        let onPath = list.filter { rank[$0.id] != nil }.sorted { rank[$0.id]! < rank[$1.id]! }
        let extras = list.filter { rank[$0.id] == nil }
        let ordered = onPath + extras
        for i in list.indices where ordered[i].id != list[i].id { return ordered }
        return list
    }

    static func withLiveIds(_ path: [String], livePath: [String], live: Set<String>) -> [String] {
        guard !live.isEmpty else { return path }
        var out = path
        var outSet = Set(out)
        for (k, id) in livePath.enumerated() where live.contains(id) {
            let next = livePath[(k + 1)...].first { outSet.contains($0) }
            if let next, let at = out.firstIndex(of: next) {
                out.insert(id, at: at)
            } else {
                out.append(id)
            }
            outSet.insert(id)
        }
        return out
    }

    static func orderedKeepingExtras(_ list: [ChatMessage], path: [String]) -> [ChatMessage] {
        let ordered = orderedByPath(list, path: path)
        if ordered.count == list.count, zip(ordered, list).allSatisfy({ $0.id == $1.id }) { return list }
        let rank = Set(path)
        var out = ordered.filter { rank.contains($0.id) }
        for (i, m) in list.enumerated() where !rank.contains(m.id) {
            let next = list[(i + 1)...].first { rank.contains($0.id) }
            if let next, let at = out.firstIndex(where: { $0.id == next.id }) {
                out.insert(m, at: at)
            } else {
                out.append(m)
            }
        }
        return out
    }

    static func placedByPath(_ list: [ChatMessage], path: [String]) -> [ChatMessage] {
        guard !path.isEmpty, list.count >= 2, let last = list.last, let r = path.firstIndex(of: last.id) else { return list }
        var rank: [String: Int] = Dictionary(minimumCapacity: path.count)
        for (i, id) in path.enumerated() where rank[id] == nil { rank[id] = i }
        guard let at = (0..<(list.count - 1)).first(where: { (rank[list[$0].id] ?? -1) > r }) else { return list }
        var out = list
        out.insert(out.removeLast(), at: at)
        return out
    }

    /// Reconcile a server snapshot requested at `requestedAt` against the
    /// live list. Returns the merged list and the ids it legitimately dropped.
    mutating func reconcile(prev: [ChatMessage]?, snapshot: [ChatMessage], requestedAt: Date) -> (messages: [ChatMessage], dropped: [String]) {
        guard let prev else {
            return (snapshot.filter { !isTombstoned($0.id) }, [])
        }
        let prevById = Dictionary(prev.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        var base: [ChatMessage] = []
        for s in snapshot {
            if isTombstoned(s.id) { continue }
            if let live = prevById[s.id] {
                var chosen = (liveWrites[s.id].map { $0 > requestedAt } ?? false) ? live : s
                if let slot = live.metadata.slotId { chosen.metadata.slotId = slot }
                base.append(chosen)
            } else {
                base.append(s)
            }
        }
        var dropped: [String] = []
        let baseIds = Set(base.map(\.id))
        let baseOptimisticIds = Set(base.compactMap(\.metadata.optimisticId))
        let baseSlots = Set(base.map(\.slotId))
        for (k, p) in prev.enumerated() where !baseIds.contains(p.id) && !isTombstoned(p.id) {
            if p.isOptimistic {
                if baseOptimisticIds.contains(p.id) || baseSlots.contains(p.slotId) { continue }
                mergeHeld(p, at: k, of: prev, into: &base)
                continue
            }
            if let w = liveWrites[p.id], w > requestedAt {
                mergeHeld(p, at: k, of: prev, into: &base)
            } else {
                dropped.append(p.id)
                markPathDropped(p.id)
            }
        }
        return (base, dropped)
    }

    /// `merge` for prev[k], a message the list already held that a
    /// snapshot lacks. merge's last resort is the end of the list: right
    /// for a message new to the thread, wrong for one that had rows after
    /// it. A user message a fetch did not have went below the reply
    /// streaming to it, and that reply, no longer last, read as the end of
    /// the answer before it. It goes back before the first row that
    /// followed it in prev and is still in the list; with none (it was
    /// last), at the end as before.
    private mutating func mergeHeld(_ m: ChatMessage, at k: Int, of prev: [ChatMessage], into list: inout [ChatMessage]) {
        let n = list.count
        merge(m, into: &list)
        guard list.count == n + 1, let last = list.last, last.id == m.id else { return }
        for after in prev[(k + 1)...] {
            if let i = list.dropLast().firstIndex(where: { $0.id == after.id || (after.isOptimistic && $0.metadata.optimisticId == after.id) }) {
                list.removeLast()
                list.insert(last, at: i)
                return
            }
        }
    }
}

// MARK: - Row identity (postmortem/364)

extension ChatMessage {
    /// The message's identity across the optimistic → server swap: the
    /// placeholder's id, which goes out as optimisticId and which the
    /// server keeps in its row's metadata, so the placeholder, its echo and
    /// every later fetch agree. A row with none is its own key.
    ///
    /// Whatever the chat keeps per row — the list's identity, a row's
    /// state, an appear animation — is keyed by this, never by `id`: the id
    /// changes when the server's row takes the placeholder's place, and a
    /// view keyed by it is torn down and built again. On the desktop that
    /// played the sent bubble's float-in a second time, again and again.
    var sendKey: String { metadata.optimisticId ?? id }
}

/// A chat list row: a message under its row key (`sendKey`, unique).
struct KeyedMessage: Identifiable {
    let id: String
    let message: ChatMessage
}

enum RowKeys {
    /// The rows of `messages`, keyed by send. Two rows of one send (the
    /// ledger never keeps both) fall back to their ids, then to
    /// id and index: keys must differ.
    static func keyed(_ messages: [ChatMessage]) -> [KeyedMessage] {
        var seen = Set<String>()
        seen.reserveCapacity(messages.count)
        return messages.enumerated().map { i, m in
            var k = m.sendKey
            if !seen.insert(k).inserted {
                k = m.id
                if !seen.insert(k).inserted {
                    k = "\(m.id)#\(i)"
                    seen.insert(k)
                }
            }
            return KeyedMessage(id: k, message: m)
        }
    }

    /// The row key of message `id` in `messages` (what a scroll to it
    /// targets); `id` itself when it is not there.
    static func key(of id: String, in messages: [ChatMessage]) -> String {
        keyed(messages).first { $0.message.id == id }?.id ?? id
    }
}
