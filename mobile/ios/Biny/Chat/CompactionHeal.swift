import Foundation

/// The "Compacting the conversation…" strip is started and stopped by two
/// one-shot socket events. A socket that is down when `context_compacted`
/// fires (phone backgrounded, screen off) loses it for good, so the strip
/// needs other evidence that the compaction is over: the server's
/// connect-time `generating_snapshot` lists the threads still compacting, and
/// a finished compaction leaves a divider message the thread did not have
/// when it began.
enum CompactionHeal {
    /// The dividers already in the thread, taken when a compaction starts.
    static func indicatorIds(_ messages: [ChatMessage]) -> Set<String> {
        Set(messages.lazy.filter(\.metadata.isCompactionIndicator).map(\.id))
    }

    /// The divider a compaction that began with `baseline` in view has since
    /// produced, or nil. No baseline (the thread was not loaded yet) proves
    /// nothing: an old divider would look new.
    static func finishedBy(baseline: Set<String>?, messages: [ChatMessage]) -> ChatMessage? {
        guard let baseline else { return nil }
        return messages.last { $0.metadata.isCompactionIndicator && !baseline.contains($0.id) }
    }

    static func savedTokens(_ indicator: ChatMessage) -> Int {
        guard let o = indicator.metadata.originalTokens, let c = indicator.metadata.compactedTokens else { return 0 }
        return max(o - c, 0)
    }

    /// Whether a `generating_snapshot` says `threadId` is compacting. Nil
    /// when the server predates the `compacting` field: then it says nothing.
    static func snapshotSaysCompacting(_ data: JSONValue, threadId: String) -> Bool? {
        guard let ids = data["compacting"]?.array else { return nil }
        return ids.contains { $0.string == threadId }
    }

    /// Keeps `ids`, the threads compacting now, up to date with one event:
    /// what a chat opened in the middle of a compaction starts from. Its own
    /// start event is long gone, and the snapshot only comes with a new
    /// connection.
    static func note(_ type: String, _ data: JSONValue, in ids: inout Set<String>) {
        switch type {
        case "generating_snapshot":
            if let now = data["compacting"]?.array { ids = Set(now.compactMap(\.string)) }
        case "context_compaction_started":
            if let id = data["threadId"]?.string { ids.insert(id) }
        case "context_compacted":
            if let id = data["threadId"]?.string { ids.remove(id) }
        default:
            break
        }
    }
}
