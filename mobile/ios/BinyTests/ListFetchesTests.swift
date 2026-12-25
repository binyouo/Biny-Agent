import XCTest
@testable import Biny

/// Thread-list fetches are coalesced: one at a time, and the triggers that
/// arrive while one runs share a single trailing run (Discord: pseudoyu,
/// GET /api/threads 150-600 times a minute through the relay).
@MainActor
final class ListFetchesTests: XCTestCase {
    /// Records the runs; with `hold`, the first one waits on `release()`.
    @MainActor private final class Fetcher {
        var ran: [ListFetch] = []
        let hold: Bool
        private var gate: CheckedContinuation<Void, Never>?
        init(hold: Bool) { self.hold = hold }
        var holding: Bool { gate != nil }
        func op(_ k: ListFetch) async {
            ran.append(k)
            if hold, ran.count == 1 { await withCheckedContinuation { gate = $0 } }
        }
        func release() { gate?.resume(); gate = nil }
    }

    private func settle() async { for _ in 0..<50 { await Task.yield() } }

    func testTriggersDuringAFetchShareOneTrailingRun() async {
        let f = ListFetches<ListFetch>()
        let x = Fetcher(hold: true)
        let first = Task { await f.run(.bootstrap) { await x.op($0) } }
        while !x.holding { await Task.yield() }
        // A reconnect and a few more while the bootstrap is still out.
        var others: [Task<Void, Never>] = []
        for _ in 0..<5 { others.append(Task { await f.run(.refresh) { await x.op($0) } }) }
        await settle()
        x.release()
        await first.value
        for t in others { await t.value }
        XCTAssertEqual(x.ran, [.bootstrap, .refresh], "six triggers, two fetches")
        XCTAssertEqual(f.runs, 2)
    }

    func testTheTrailingRunIsTheLargestKindAskedFor() async {
        let f = ListFetches<ListFetch>()
        let x = Fetcher(hold: true)
        let first = Task { await f.run(.refresh) { await x.op($0) } }
        while !x.holding { await Task.yield() }
        let a = Task { await f.run(.refresh) { await x.op($0) } }
        let b = Task { await f.run(.bootstrap) { await x.op($0) } }
        await settle()
        x.release()
        await first.value; await a.value; await b.value
        XCTAssertEqual(x.ran, [.refresh, .bootstrap])
    }

    func testSequentialTriggersEachFetch() async {
        let f = ListFetches<ListFetch>()
        let x = Fetcher(hold: false)
        await f.run(.refresh) { await x.op($0) }
        await f.run(.refresh) { await x.op($0) }
        XCTAssertEqual(x.ran, [.refresh, .refresh], "nothing is skipped once a fetch is done")
    }
}
