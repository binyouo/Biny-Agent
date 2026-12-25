import XCTest
@testable import Biny

/// pseudoyu (Discord): "iPhone Biny 1.69 走 relay 今天 GET /api/threads/:id 一共
/// 32.5 万次 约 10GB … 一分钟还有 2777 次". Home asked the Mac whether the
/// personal conversation still existed on every move of the thread list
/// when the list never showed it, with no limit on asks in flight; every
/// resync dropped the fetch on its way for a new one. Home now asks only
/// when the conversation leaves the list, one ask per thread at a time with
/// the answer kept a while, resyncs queue one fetch behind the running one,
/// and no loop can fetch one thread's page more than a few times in a row.
@MainActor
final class ThreadFetchStormTests: XCTestCase {
    private final class CountingBackend: Backend, @unchecked Sendable {
        let tid: String
        let delay: Duration
        private let lock = NSLock()
        private var _gets = 0
        var gets: Int { lock.withLock { _gets } }
        init(tid: String, delay: Duration = .zero) { self.tid = tid; self.delay = delay }

        private func body() throws -> Data {
            let messages: [[String: Any]] = (0..<2).map { i in
                let role = i % 2 == 0 ? "user" : "assistant"
                return ["id": "\(tid)--m\(i)", "threadId": tid, "message": ["id": "m\(i)", "role": role, "parts": [["type": "text", "text": "\(role) \(i)"]]]]
            }
            let thread: [String: Any] = ["id": tid, "title": "Home", "model": "p:m", "isGenerating": false, "isFavorited": false, "isIncognito": false,
                                         "createdAt": "2026-11-20T10:00:00.000Z", "updatedAt": "2026-11-22T10:00:00.000Z",
                                         "metadata": ["activePath": messages.map { $0["id"]! }], "messages": messages]
            return try JSONSerialization.data(withJSONObject: thread)
        }

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            guard method == "GET", path.hasPrefix("/api/threads/") else {
                return HTTPResponse(status: 404, headers: [:], body: Data(#"{"error":"nope"}"#.utf8))
            }
            lock.withLock { _gets += 1 }
            if delay > .zero { try await Task.sleep(for: delay) }
            guard path.hasPrefix("/api/threads/\(tid)?") else {
                return HTTPResponse(status: 404, headers: [:], body: Data(#"{"error":"Thread not found"}"#.utf8))
            }
            return HTTPResponse(status: 200, headers: [:], body: try self.body())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private var app: AppModel?

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit { try? await Task.sleep(for: .milliseconds(20)) }
    }

    // MARK: Home asks only when the conversation leaves the list

    func testHomeAsksOnlyWhenTheConversationLeavesTheList() {
        // A chat the Mac keeps off the list: the list moving is no news about it.
        XCTAssertFalse(PersonalThread.leftList("home", old: ["a", "b"], new: ["b", "a"]))
        XCTAssertFalse(PersonalThread.leftList("home", old: ["a"], new: ["a", "c"]))
        // Deleted on the Mac: it was there and is gone.
        XCTAssertTrue(PersonalThread.leftList("home", old: ["home", "a"], new: ["a"]))
        // Still there, only moved.
        XCTAssertFalse(PersonalThread.leftList("home", old: ["a", "home"], new: ["home", "a"]))
        XCTAssertFalse(PersonalThread.leftList("draft-1", old: ["draft-1"], new: []))
    }

    // MARK: Probes

    func testProbesShareOneAskAndKeepTheAnswer() async {
        let probes = ThreadProbes()
        let asks = Counter()
        let ask: @Sendable () async -> Bool? = {
            asks.bump()
            try? await Task.sleep(for: .milliseconds(100))
            return true
        }
        async let a = probes.exists("t", ask: ask)
        async let b = probes.exists("t", ask: ask)
        async let c = probes.exists("t", ask: ask)
        let all = await [a, b, c]
        XCTAssertEqual(all, [true, true, true])
        XCTAssertEqual(asks.value, 1, "three asks at once are one question to the Mac")
        _ = await probes.exists("t", ask: ask)
        XCTAssertEqual(asks.value, 1, "the answer holds a while")
    }

    func testAProbeAnswerExpiresAndAFailureIsNotKept() async {
        let probes = ThreadProbes()
        let clock = Clock0()
        let asks = Counter()
        let answer = Box<Bool?>(false)
        let ask: @Sendable () async -> Bool? = { asks.bump(); return answer.value }
        let now: @Sendable () -> Date = { clock.now }

        var v = await probes.exists("t", now: now, ask: ask)
        XCTAssertEqual(v, false)
        v = await probes.exists("t", now: now, ask: ask)
        XCTAssertEqual(v, false, "a 404 holds too")
        XCTAssertEqual(asks.value, 1)
        clock.advance(ThreadProbes.ttl + 1)
        answer.value = nil
        v = await probes.exists("t", now: now, ask: ask)
        XCTAssertNil(v)
        XCTAssertEqual(asks.value, 2, "expired: asked again")
        v = await probes.exists("t", now: now, ask: ask)
        XCTAssertNil(v)
        XCTAssertEqual(asks.value, 3, "no answer is not an answer to keep")
        answer.value = true
        v = await probes.exists("t", now: now, ask: ask)
        XCTAssertEqual(v, true)
        probes.forget("t")
        _ = await probes.exists("t", now: now, ask: ask)
        XCTAssertEqual(asks.value, 5, "forgotten: asked again")
    }

    func testThreadExistsGoesToTheMacOnceForManyAsks() async {
        let backend = CountingBackend(tid: "home", delay: .milliseconds(80))
        let api = BinyAPI(backend: backend)
        await withTaskGroup(of: Bool.self) { group in
            for _ in 0..<20 { group.addTask { await api.threadExists("home") } }
            for await v in group { XCTAssertTrue(v) }
        }
        let gone1 = await api.probeThread("gone")
        let gone2 = await api.probeThread("gone")
        XCTAssertEqual(gone1, false)
        XCTAssertEqual(gone2, false)
        XCTAssertEqual(backend.gets, 2)
    }

    // MARK: Pacer

    func testThePacerLetsAFewGoThenSpacesTheRest() {
        var p = FetchPacer()
        let t0 = Date(timeIntervalSince1970: 1_000)
        for _ in 0..<FetchPacer.free { XCTAssertEqual(p.claim("t", now: t0), 0) }
        XCTAssertTrue(p.throttling("t"))
        XCTAssertEqual(p.claim("t", now: t0), FetchPacer.firstGap, accuracy: 0.001)
        XCTAssertEqual(p.claim("other", now: t0), 0, "another thread is not held up")
        // Waiting claims nothing: a second caller gets the same wait.
        XCTAssertEqual(p.claim("t", now: t0), FetchPacer.firstGap, accuracy: 0.001)
        let t1 = t0.addingTimeInterval(FetchPacer.firstGap)
        XCTAssertEqual(p.claim("t", now: t1), 0)
        XCTAssertEqual(p.claim("t", now: t1), FetchPacer.firstGap * 2, accuracy: 0.001, "each one waits longer")
        // Kept at it, the gap stops growing at maxGap.
        var t = t1
        for _ in 0..<10 {
            let w = p.claim("t", now: t)
            t = t.addingTimeInterval(w)
            XCTAssertEqual(p.claim("t", now: t), 0)
        }
        XCTAssertEqual(p.claim("t", now: t), FetchPacer.maxGap, accuracy: 0.001)
        // Left alone for a while: free again.
        let later = t.addingTimeInterval(FetchPacer.maxGap + FetchPacer.quiet + 0.1)
        XCTAssertEqual(p.claim("t", now: later), 0)
        XCTAssertFalse(p.throttling("t"))
    }

    func testALoopCannotHammerOneThread() async {
        let backend = CountingBackend(tid: "home")
        let api = BinyAPI(backend: backend)
        let end = Date().addingTimeInterval(1.2)
        while Date() < end { _ = try? await api.threadPage("home", tail: 60) }
        // `free` at once, one at 0.5 s, and the one asked then waits until
        // 1.5 s: 8 in all, where the loop alone would have sent thousands.
        XCTAssertEqual(backend.gets, FetchPacer.free + 2)
    }

    func testACancelledWaitSendsNothing() async {
        let backend = CountingBackend(tid: "home")
        let api = BinyAPI(backend: backend)
        for _ in 0..<FetchPacer.free { _ = try? await api.threadPage("home", tail: 60) }
        let waiting = Task { try await api.threadPage("home", tail: 60) }
        try? await Task.sleep(for: .milliseconds(50))
        waiting.cancel()
        _ = await waiting.result
        try? await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(backend.gets, FetchPacer.free)
    }

    // MARK: Resync

    func testResyncsQueueOneFetchBehindTheRunningOne() async {
        let tid = "storm-\(UUID().uuidString.prefix(8))"
        let app = AppModel()
        self.app = app
        let backend = CountingBackend(tid: tid, delay: .milliseconds(150))
        app.useBackendForTesting(backend)
        let model = app.threadModel(for: tid)
        await wait { model.loaded }
        XCTAssertEqual(backend.gets, 1)

        let asked = Date()
        for _ in 0..<25 { model.resync() }
        XCTAssertTrue(model.loadAsked(since: asked))
        await wait { model.isFresh(since: asked) }
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(model.isFresh(since: asked))
        XCTAssertEqual(backend.gets, 3, "the first resync fetches; the other 24 are one more after it")
    }

    // MARK: Helpers

    private final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func bump() { lock.withLock { n += 1 } }
        var value: Int { lock.withLock { n } }
    }

    private final class Box<T>: @unchecked Sendable {
        private let lock = NSLock()
        private var v: T
        init(_ v: T) { self.v = v }
        var value: T {
            get { lock.withLock { v } }
            set { lock.withLock { v = newValue } }
        }
    }

    private final class Clock0: @unchecked Sendable {
        private let lock = NSLock()
        private var t = Date(timeIntervalSince1970: 1_000)
        var now: Date { lock.withLock { t } }
        func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
    }
}
