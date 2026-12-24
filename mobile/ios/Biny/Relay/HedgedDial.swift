// A dial that always comes back, and doesn't bet the whole connect on one
// TCP flow.
//
// The tunnel's dial used to await one handshake to its end. Its timeout
// cancelled the URLSessionWebSocketTask and counted on the pending
// receive() to throw; when it never did (a flow stuck inside a proxy app
// such as Surge on cellular), the dial never returned, the tunnel stayed
// `.connecting`, and every request and socket queued behind it waited for
// good: only killing the app got a fresh tunnel. And on cellular one
// first flow that stalls (a lost SYN, a dead upstream connection the proxy
// picked) held the first connect for the whole 20 s handshake timeout even
// though a second try would have gone through in a second or two.
//
// `HedgedDial.run` starts an attempt, starts another one if nothing has
// finished after `stagger`, hands back the first success (the losers are
// cancelled and any late success is discarded), and settles at `deadline`
// whether or not the attempts ever return.

import Foundation

enum HedgedDial {
    /// No attempt finished before the deadline.
    struct Timeout: Error {}

    /// The first of up to `attempts` staggered runs of `operation` to
    /// succeed. When every attempt started so far has failed, the last
    /// failure is thrown at once (no waiting for the next stagger): a
    /// refused upgrade is the caller's to retry. Throws `Timeout` at
    /// `deadline`, and `CancellationError` when the caller is cancelled,
    /// in both cases without waiting for the attempts to wind down.
    static func run<T: Sendable>(
        attempts: Int = 1,
        stagger: Duration,
        deadline: Duration,
        discard: @escaping @Sendable (T) -> Void = { _ in },
        onLaunch: @escaping @Sendable (Int) -> Void = { _ in },
        _ operation: @escaping @Sendable (Int) async throws -> T
    ) async throws -> T {
        let race = Race<T>(discard: discard)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<T, Error>) in
                guard race.begin(c) else { return }
                race.launch(0, onLaunch: onLaunch, operation)
                race.supervise(Task {
                    var waited: Duration = .zero
                    for n in 1..<max(attempts, 1) {
                        try? await Task.sleep(for: stagger)
                        waited += stagger
                        guard !Task.isCancelled, race.isOpen else { return }
                        race.launch(n, onLaunch: onLaunch, operation)
                    }
                    try? await Task.sleep(for: max(deadline - waited, .zero))
                    guard !Task.isCancelled else { return }
                    race.settle(.failure(Timeout()))
                })
            }
        } onCancel: {
            race.settle(.failure(CancellationError()))
        }
    }

    private final class Race<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private let discard: @Sendable (T) -> Void
        private var continuation: CheckedContinuation<T, Error>?
        /// Settled before `begin` (cancelled before it started).
        private var early: Result<T, Error>?
        private var done = false
        private var running = 0
        private var tasks: [Task<Void, Never>] = []

        init(discard: @escaping @Sendable (T) -> Void) { self.discard = discard }

        var isOpen: Bool { lock.withLock { !done } }

        /// False when the race was already settled (the continuation is resumed here).
        func begin(_ c: CheckedContinuation<T, Error>) -> Bool {
            lock.lock()
            if let early {
                lock.unlock()
                c.resume(with: early)
                return false
            }
            continuation = c
            lock.unlock()
            return true
        }

        func launch(_ n: Int, onLaunch: @escaping @Sendable (Int) -> Void, _ operation: @escaping @Sendable (Int) async throws -> T) {
            lock.lock()
            guard !done else { lock.unlock(); return }
            running += 1
            let task = Task {
                do {
                    let value = try await operation(n)
                    if !self.settle(.success(value)) { self.discard(value) }
                } catch {
                    self.attemptFailed(error)
                }
            }
            tasks.append(task)
            lock.unlock()
            onLaunch(n)
        }

        func supervise(_ task: Task<Void, Never>) {
            lock.lock()
            if done {
                lock.unlock()
                task.cancel()
                return
            }
            tasks.append(task)
            lock.unlock()
        }

        private func attemptFailed(_ error: Error) {
            lock.lock()
            running -= 1
            let last = running == 0
            lock.unlock()
            if last { settle(.failure(error)) }
        }

        /// True when this call decided the race.
        @discardableResult
        func settle(_ result: Result<T, Error>) -> Bool {
            lock.lock()
            guard !done else { lock.unlock(); return false }
            done = true
            let c = continuation
            continuation = nil
            if c == nil { early = result }
            let all = tasks
            tasks = []
            lock.unlock()
            // The winner's own task is finishing anyway; cancelling it is a no-op.
            all.forEach { $0.cancel() }
            c?.resume(with: result)
            return true
        }
    }
}
