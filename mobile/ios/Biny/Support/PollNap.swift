import Foundation

/// The pause between two reads of a poll loop, cut short by `kick()`.
/// The loops it replaced woke every 100 ms to look at a flag: an open chat
/// (its lead links) and an open agent (its swarm) kept the main thread
/// busy ten to twenty times a second while nothing changed.
@MainActor
final class PollNap {
    private var nap: Task<Void, Never>?
    private var kicked = false

    /// Ends the current pause now (or the next one at once).
    func kick() {
        kicked = true
        nap?.cancel()
    }

    /// Waits `seconds`, until `kick()`, or until the caller is cancelled.
    /// True when it was kicked (and that is then used up).
    func sleep(_ seconds: Double) async -> Bool {
        if !kicked, !Task.isCancelled {
            let n = Task { _ = try? await Task.sleep(for: .seconds(seconds)) }
            nap = n
            await withTaskCancellationHandler { await n.value } onCancel: { n.cancel() }
            nap = nil
        }
        defer { kicked = false }
        return kicked
    }
}

/// How long a poll waits after an answer that changed nothing: its usual
/// wait at first, then longer, up to `cap`. Something that changed (or a
/// kick) starts it over, so a chat that is being worked on reads as fast
/// as before and one left open on the table stops asking every 2 s.
struct PollBackoff {
    let base: Double
    let cap: Double
    private var quiet = 0

    init(base: Double, cap: Double) {
        self.base = base
        self.cap = cap
    }

    /// The wait after an answer; `changed`: it brought something new.
    mutating func next(changed: Bool) -> Double {
        quiet = changed ? 0 : quiet + 1
        // Two quiet answers at the usual pace, then half as long again each time.
        return min(cap, base * pow(1.5, Double(max(0, quiet - 2))))
    }

    mutating func reset() { quiet = 0 }
}
