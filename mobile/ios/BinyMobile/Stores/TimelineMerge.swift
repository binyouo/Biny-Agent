/// 会话时间线的合并规则：最近一页、更早一页与实时推送如何并入已加载的轮次。只处理数据，不发请求。
enum TimelineMerge {
    /// 与 src/desktop/renderer/src/remoteClient/remoteTurns.ts 相同：按 id 或用户消息 id 认定同一回合。
    static func same(_ existing: TimelineTurn, _ incoming: TimelineTurn) -> Bool {
        existing.id == incoming.id || (incoming.userMessageId != nil && existing.userMessageId == incoming.userMessageId)
    }

    /// 最近一页从它的第一轮起覆盖本地，之前已加载的更早轮次保留。
    /// 本地没有与这一页第一轮相同的轮次时（首次读取，或期间新增的轮次超过一页）返回 nil，由调用方整体替换。
    static func latest(_ page: [TimelineTurn], onto current: [TimelineTurn]?) -> [TimelineTurn]? {
        guard let current, let first = page.first, let index = current.firstIndex(where: { same($0, first) }) else { return nil }
        return Array(current[..<index]) + page
    }

    /// 更早的一页插到前面；与已加载轮次重复的去掉，以本地为准。
    static func earlier(_ page: [TimelineTurn], before current: [TimelineTurn]) -> [TimelineTurn] {
        page.filter { earlier in !current.contains { same($0, earlier) } } + current
    }

    /// 实时推送的回合：已有同一回合时整体替换，否则追加到最后。
    static func upsert(_ turn: TimelineTurn, into current: [TimelineTurn]) -> [TimelineTurn] {
        var result = current
        if let index = result.firstIndex(where: { same($0, turn) }) { result[index] = turn } else { result.append(turn) }
        return result
    }
}
