import Foundation

/// What a list fetch reads: bootstrap reads everything refreshThreads
/// does, and the models, so it stands in for one.
enum ListFetch: Int, Comparable, Sendable {
    case refresh, bootstrap
    static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
}

/// One thread-list fetch at a time (AppModel's bootstrap and
/// refreshThreads). A call while one runs does not start another: it waits
/// for it, and one more run follows, the largest kind asked for meanwhile,
/// so whatever the running fetch was too early to see is still read once.
/// Before this every trigger fetched on its own: a foreground ran the
/// bootstrap and, a moment later, the socket's reconnect a refresh, and a
/// link that kept dropping fetched the list again on every reconnect
/// (Discord: pseudoyu, the relay serving the list hundreds of times a
/// minute). Android: ListFetches.kt.
@MainActor
final class ListFetches<Kind: Comparable & Sendable> {
    private var running: Task<Void, Never>?
    private var pending: Kind?
    /// Runs that started (for tests and the log).
    private(set) var runs = 0

    func run(_ kind: Kind, _ op: @escaping @MainActor (Kind) async -> Void) async {
        if let running {
            pending = pending.map { max($0, kind) } ?? kind
            await running.value
            return
        }
        let task = Task { @MainActor [weak self] in
            var next: Kind? = kind
            while let k = next {
                self?.runs += 1
                await op(k)
                next = self?.pending
                self?.pending = nil
            }
            self?.running = nil
        }
        running = task
        await task.value
    }
}
