enum TimelineMerge {
    static func same(_ existing: TimelineTurn, _ incoming: TimelineTurn) -> Bool {
        existing.id == incoming.id || (incoming.userMessageId != nil && existing.userMessageId == incoming.userMessageId)
    }

    static func latest(_ page: [TimelineTurn], onto current: [TimelineTurn]?) -> [TimelineTurn]? {
        guard let current, let first = page.first, let index = current.firstIndex(where: { same($0, first) }) else { return nil }
        return Array(current[..<index]) + page
    }

    static func earlier(_ page: [TimelineTurn], before current: [TimelineTurn]) -> [TimelineTurn] {
        page.filter { earlier in !current.contains { same($0, earlier) } } + current
    }

    static func upsert(_ turn: TimelineTurn, into current: [TimelineTurn]) -> [TimelineTurn] {
        var result = current
        if let index = result.firstIndex(where: { same($0, turn) }) { result[index] = turn } else { result.append(turn) }
        return result
    }
}
