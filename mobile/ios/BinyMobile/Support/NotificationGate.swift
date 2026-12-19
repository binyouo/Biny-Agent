/// 本地通知的判定规则：哪些主机事件值得提醒、同一事件只提醒一次、正在看的对话不提醒。
/// 只处理数据；发通知与系统授权由 Notifier 负责。
struct NotificationGate {
    /// 运行中列表变化推出的提醒。
    enum Change: Equatable {
        /// 这一轮从运行中列表里消失，即已结束。
        case finished(RunningTask)
        /// 从不等待变为等你授权或回答，或换成了另一件要你处理的事。
        case waiting(RunningTask)
    }

    private let capacity: Int
    private var order: [String] = []
    private var seen = Set<String>()

    /// 只保留最近 capacity 个事件，足够覆盖一次连接内的重复推送。
    init(capacity: Int = 500) { self.capacity = capacity }

    /// 第一次见到这个事件、且不是前台正停在这条对话上时才提醒。
    /// 正在看时这次也算处理过，之后离开页面或进入后台不会补发。
    mutating func admit(_ key: String, sessionId: String, foreground: Bool, viewingSessionId: String?) -> Bool {
        guard seen.insert(key).inserted else { return false }
        order.append(key)
        if order.count > capacity { seen.remove(order.removeFirst()) }
        // 电脑标为静默的消息只进对话：用户多半已在电脑上看过原通知。
        return !key.hasPrefix("done:notice-silent-") && !(foreground && viewingSessionId == sessionId)
    }

    /// 其它对话只能从运行中列表的变化得知状态。当前所选会话由会话页的实时事件负责，这里跳过，避免同一件事提醒两次。
    /// 运行中列表只在变化时推送，同一轮从不等待变为等待、或等的换成另一件事，就是一次新的请求。
    static func runningChanges(from previous: [RunningTask], to items: [RunningTask], activeSessionId: String?) -> [Change] {
        let finished = previous.filter { old in
            // 隐藏运行由主对话的实际送达事件提醒，静默结果不会有送达事件。
            old.background != true && old.sessionId != activeSessionId && !items.contains { $0.sessionId == old.sessionId && $0.runId == old.runId }
        }.map(Change.finished)
        let waiting = items.filter { item in
            guard item.sessionId != activeSessionId, item.waiting else { return false }
            let old = previous.first { $0.sessionId == item.sessionId && $0.runId == item.runId }
            return old?.waiting != true || old?.waitingKey != item.waitingKey
        }.map(Change.waiting)
        return finished + waiting
    }
}
