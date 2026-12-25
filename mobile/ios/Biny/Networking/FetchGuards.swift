// Guards between the app and the Mac for reads of one thread. pseudoyu's
// iPhone sent GET /api/threads/:id 325,000 times in a day over the relay
// (about 10 GB, 2,777 in one minute); whatever loop asks, one thread's
// page may not go out more than a few times in a row.

import Foundation
import os

/// Spaces out the starts of page fetches for one thread. A few in a row go
/// at once (opening a chat, a redial's resync, a notification's refetch);
/// past that, each waits longer than the one before, up to `maxGap`, until
/// the thread has been left alone for `quiet`. It only delays: a fetch
/// still starts after it was asked for, so its snapshot stays newer than
/// the `requestedAt` the ledger holds it to.
struct FetchPacer {
    static let free = 6
    static let quiet: TimeInterval = 2
    static let firstGap: TimeInterval = 0.5
    static let maxGap: TimeInterval = 8

    private struct Entry { var last: Date; var streak: Int }
    private var entries: [String: Entry] = [:]

    /// The wait before a fetch may start after `streak` quick ones.
    static func gap(after streak: Int) -> TimeInterval {
        guard streak >= free else { return 0 }
        return min(maxGap, firstGap * pow(2, Double(streak - free)))
    }

    /// Zero: the fetch for `key` starts now, and counts. Otherwise how long
    /// to wait before asking again; nothing is claimed, so a caller that is
    /// cancelled meanwhile holds no one up.
    mutating func claim(_ key: String, now: Date) -> TimeInterval {
        if entries.count > 256 { entries = entries.filter { now.timeIntervalSince($0.value.last) < Self.quiet + Self.maxGap } }
        guard var e = entries[key], now.timeIntervalSince(e.last) < Self.quiet + Self.gap(after: e.streak) else {
            entries[key] = Entry(last: now, streak: 1)
            return 0
        }
        let wait = e.last.addingTimeInterval(Self.gap(after: e.streak)).timeIntervalSince(now)
        if wait > 0 { return wait }
        e.last = now
        e.streak += 1
        entries[key] = e
        return 0
    }

    /// Whether `key` is being held back now (for the log).
    func throttling(_ key: String) -> Bool { (entries[key]?.streak ?? 0) >= Self.free }
}

/// "Is this thread still on the Mac?", asked by home and the personal
/// page's resolve whenever the list moves. One question per thread at a
/// time, and a definite answer (there, or 404) holds for `ttl`; a failed
/// ask (no link) holds nothing.
final class ThreadProbes: Sendable {
    static let ttl: TimeInterval = 30

    private enum Slot { case asking(Task<Bool?, Never>); case known(Bool, Date) }
    private let slots = OSAllocatedUnfairLock<[String: Slot]>(initialState: [:])

    /// True: there. False: the Mac said 404. Nil: no answer.
    func exists(_ id: String, now: @Sendable () -> Date = { Date() }, ask: @escaping @Sendable () async -> Bool?) async -> Bool? {
        enum Step { case known(Bool); case join(Task<Bool?, Never>); case own(Task<Bool?, Never>) }
        let step: Step = slots.withLock { slots in
            switch slots[id] {
            case .known(let v, let at) where now().timeIntervalSince(at) < Self.ttl:
                return .known(v)
            case .asking(let t):
                return .join(t)
            default:
                let t = Task { await ask() }
                slots[id] = .asking(t)
                return .own(t)
            }
        }
        switch step {
        case .known(let v): return v
        case .join(let t): return await t.value
        case .own(let t):
            let v = await t.value
            slots.withLock { slots in
                // Forgotten meanwhile: what this ask saw may be out of date.
                guard case .asking(let held) = slots[id], held == t else { return }
                slots[id] = v.map { .known($0, now()) }
            }
            return v
        }
    }

    /// Something said otherwise (the thread came or went): ask again next time.
    func forget(_ id: String) { _ = slots.withLock { $0.removeValue(forKey: id) } }
}
