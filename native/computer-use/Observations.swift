import Foundation

struct ComputerObservation<Element> {
    let id: String
    let owner: String
    let pid: Int32
    let windowID: Int
    let createdAt: TimeInterval
    let elements: [String: Element]
    let geometry: [String: Double]
}

/// 观察资料按调用方和窗口保存，只保留每个窗口最近一次；输入读取不可变副本，可重复使用直到被新观察替换。
final class ComputerObservations<Element> {
    private let lock = NSLock()
    private var entries: [String: ComputerObservation<Element>] = [:]
    private let now: () -> TimeInterval
    private let limit: Int
    init(limit: Int = 64, now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.limit = limit; self.now = now
    }
    func save(id: String, owner: String, pid: Int32, windowID: Int, elements: [String: Element], geometry: [String: Double]) {
        lock.lock(); defer { lock.unlock() }
        entries = entries.filter { !($0.value.owner == owner && $0.value.pid == pid && $0.value.windowID == windowID) }
        if entries.count >= limit, let oldest = entries.min(by: { $0.value.createdAt < $1.value.createdAt }) { entries.removeValue(forKey: oldest.key) }
        entries[id] = ComputerObservation(id: id, owner: owner, pid: pid, windowID: windowID, createdAt: now(), elements: elements, geometry: geometry)
    }
    func latest(owner: String, pid: Int32, windowID: Int) throws -> ComputerObservation<Element> {
        lock.lock(); defer { lock.unlock() }
        guard let value = entries.values.first(where: { $0.owner == owner && $0.pid == pid && $0.windowID == windowID }) else {
            throw NSError(domain: "observation", code: 64, userInfo: [NSLocalizedDescriptionKey: "observation_invalid: 请先观察目标窗口"])
        }
        return value
    }
    func direct(pid: Int32?) -> ComputerObservation<Element>? {
        lock.lock(); defer { lock.unlock() }
        return entries.values.filter { $0.owner == "direct-cli" && (pid == nil || $0.pid == pid) }.max { $0.createdAt < $1.createdAt }
    }
}
