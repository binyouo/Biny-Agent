struct NotificationGate {
    enum Change: Equatable {
        case finished(RunningTask)
        case waiting(RunningTask)
    }

    private let capacity: Int
    private var order: [String] = []
    private var seen = Set<String>()

    init(capacity: Int = 500) { self.capacity = capacity }

    mutating func admit(_ key: String, sessionId: String, foreground: Bool, viewingSessionId: String?) -> Bool {
        guard seen.insert(key).inserted else { return false }
        order.append(key)
        if order.count > capacity { seen.remove(order.removeFirst()) }
        return !(foreground && viewingSessionId == sessionId)
    }

    static func runningChanges(from previous: [RunningTask], to items: [RunningTask], activeSessionId: String?) -> [Change] {
        let finished = previous.filter { old in
            old.sessionId != activeSessionId && !items.contains { $0.sessionId == old.sessionId && $0.runId == old.runId }
        }.map(Change.finished)
        let waiting = items.filter { item in
            item.sessionId != activeSessionId && item.waiting
                && previous.first(where: { $0.sessionId == item.sessionId && $0.runId == item.runId })?.waiting != true
        }.map(Change.waiting)
        return finished + waiting
    }
}
