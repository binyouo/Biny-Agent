import XCTest
@testable import Biny

/// Regression tests for severe Herdr chat message-list clear bugs:
/// 1. `since=end` resume response with a new `session_id` (e.g. agy rewind
///    branch flip `~cN`) or empty delta must re-fetch the full latest page
///    instead of replacing `items` with `[]`.
/// 2. `since=end` resume deltas (often empty when idle) must never overwrite
///    the full page stored in `AgentCache`.
/// 3. `missSince` must be cleared once `follow()` streams healthy frames (or on
///    link drop), and `read_failed`/`pane_not_found` must never consume grace.
@MainActor
final class AgentChatClearRegressionTests: XCTestCase {
    private final class FakeSocket: BackendSocket, @unchecked Sendable {
        let messages: AsyncStream<SocketMessage>
        let continuation: AsyncStream<SocketMessage>.Continuation
        init() { (messages, continuation) = AsyncStream.makeStream() }
        func send(text: String) async throws {}
        func close() async { continuation.finish() }
        func emit(_ json: JSONValue) {
            continuation.yield(.text(String(decoding: json.encoded(), as: UTF8.self)))
        }
    }

    private final class ScriptedBackend: Backend, @unchecked Sendable {
        @MainActor var handler: (@MainActor (String) -> HTTPResponse)?
        @MainActor var requestedPaths: [String] = []
        @MainActor var sockets: [FakeSocket] = []

        var displayName: String { "scripted" }
        var isEncrypted: Bool { true }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if path.hasPrefix("/api/herdr/chat/turns") {
                return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["turns": .array([])]).encoded())
            }
            return await MainActor.run {
                requestedPaths.append(path)
                return handler?(path) ?? HTTPResponse(status: 500, headers: [:], body: Data("{}".utf8))
            }
        }

        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }

        func socket(path: String) async throws -> any BackendSocket {
            await MainActor.run {
                let s = FakeSocket()
                sockets.append(s)
                return s
            }
        }

        func shutdown() async {}

        @MainActor
        func dropSockets() {
            for s in sockets { s.continuation.finish() }
            sockets.removeAll()
        }
    }

    private static func item(_ id: String, _ text: String) -> JSONValue {
        .object(["id": .string(id), "kind": .string("assistant"), "text": .string(text)])
    }

    private static func pageResponse(session: String, start: Int, end: Int, items: [JSONValue]) -> HTTPResponse {
        let json: JSONValue = .object([
            "session_id": .string(session),
            "page": .object([
                "start": .number(Double(start)),
                "end": .number(Double(end)),
                "items": .array(items),
            ]),
        ])
        return HTTPResponse(status: 200, headers: [:], body: json.encoded())
    }

    private static func errorResponse(_ code: String) -> HTTPResponse {
        let json: JSONValue = .object(["error": .object(["code": .string(code), "message": .string(code)])])
        return HTTPResponse(status: 200, headers: [:], body: json.encoded())
    }

    private var runs: [Task<Void, Never>] = []
    override func tearDown() async throws {
        runs.forEach { $0.cancel() }
        runs.removeAll()
    }

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit {
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    func testResumeSessionChangeDoesNotWipeWithEmptyDelta() async {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable { var session = "agy-1" }
        let state = Box()
        backend.handler = { path in
            let hasSince = URLComponents(string: path)?.queryItems?.contains { $0.name == "since" } == true
            if hasSince {
                // Reconnect after agy index rewind: session_id flipped, since=100 returned empty delta.
                return Self.pageResponse(session: state.session, start: 100, end: 100, items: [])
            }
            if state.session == "agy-1" {
                return Self.pageResponse(session: state.session, start: 0, end: 100, items: [
                    Self.item("m1", "first"), Self.item("m2", "second"), Self.item("m3", "third"),
                ])
            }
            return Self.pageResponse(session: state.session, start: 0, end: 60, items: [
                Self.item("m1", "first"), Self.item("m2", "second"),
            ])
        }

        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 3 && !backend.sockets.isEmpty }
        XCTAssertEqual(model.items.map(\.id), ["m1", "m2", "m3"])

        // Session flips to rewound branch while socket drops; resume gets empty since= delta.
        state.session = "agy-1~c2"
        backend.dropSockets()
        await wait { model.items.map(\.id) == ["m1", "m2"] && !backend.sockets.isEmpty }
        XCTAssertEqual(model.items.map(\.id), ["m1", "m2"], "must refetch full latest page instead of wiping with empty delta")
        XCTAssertEqual(model.phase, .ready)
        // Verify we sent a since= request and then immediately re-fetched without since=.
        XCTAssertGreaterThanOrEqual(backend.requestedPaths.count, 3)
        XCTAssertTrue(backend.requestedPaths[1].contains("since=100"))
        XCTAssertFalse(backend.requestedPaths[2].contains("since="))
    }

    func testResumeEmptyDeltaDoesNotOverwriteDiskCache() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("agent-cache-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let cache = AgentCache(dir: dir)

        let backend = ScriptedBackend()
        backend.handler = { path in
            let hasSince = URLComponents(string: path)?.queryItems?.contains { $0.name == "since" } == true
            if hasSince {
                return Self.pageResponse(session: "s1", start: 200, end: 200, items: [])
            }
            return Self.pageResponse(session: "s1", start: 0, end: 200, items: [
                Self.item("a", "hello"), Self.item("b", "world"),
            ])
        }

        let model = AgentChatModel(paneID: "p1", cache: cache)
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 && !backend.sockets.isEmpty }
        // Give AgentCache utility queue time to flush the full page.
        try await Task.sleep(for: .milliseconds(150))

        // Reconnect and receive an empty `since=` delta.
        backend.dropSockets()
        await wait { backend.requestedPaths.count >= 2 && !backend.sockets.isEmpty }
        try await Task.sleep(for: .milliseconds(150))

        // Disk cache must still have the 2-item full page, not the empty delta!
        let reopened = AgentChatModel(paneID: "p1", cache: cache)
        XCTAssertEqual(reopened.items.map(\.id), ["a", "b"])
    }

    func testStickyMissSinceClearedAfterHealthyStream() async throws {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable { var failNext = false }
        let state = Box()
        backend.handler = { path in
            if state.failNext {
                state.failNext = false
                return Self.errorResponse("no_agent_session")
            }
            let hasSince = URLComponents(string: path)?.queryItems?.contains { $0.name == "since" } == true
            if hasSince {
                return Self.pageResponse(session: "s1", start: 100, end: 100, items: [])
            }
            return Self.pageResponse(session: "s1", start: 0, end: 100, items: [
                Self.item("m1", "kept"), Self.item("m2", "alive"),
            ])
        }

        let model = AgentChatModel(paneID: "p1")
        model.missGrace = 0.25
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 && !backend.sockets.isEmpty }

        // First transient miss: within grace, items stay.
        state.failNext = true
        backend.dropSockets()
        await wait { backend.requestedPaths.count >= 2 && !backend.sockets.isEmpty }
        XCTAssertEqual(model.items.map(\.id), ["m1", "m2"])

        // Healthy stream runs past missGrace (0.35s > 0.25s) and receives a tick.
        backend.sockets.last?.emit(.object(["type": "tick", "end": 100]))
        try await Task.sleep(for: .milliseconds(350))

        // A single new transient miss much later must start a fresh grace window, NOT wipe!
        state.failNext = true
        let reqsBefore = backend.requestedPaths.count
        backend.dropSockets()
        await wait { backend.requestedPaths.count > reqsBefore && !backend.sockets.isEmpty }
        XCTAssertEqual(model.items.map(\.id), ["m1", "m2"], "healthy stream must have cleared missSince")
        XCTAssertEqual(model.phase, .ready)
    }

    func testResumeShrinkAndSyncSessionRestartStream() async throws {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable {
            var session = "s1"
            var shrank = false
        }
        let state = Box()
        backend.handler = { path in
            let hasSince = URLComponents(string: path)?.queryItems?.contains { $0.name == "since" } == true
            if state.session == "s2" {
                return Self.pageResponse(session: "s2", start: 0, end: 30, items: [Self.item("s2-1", "switched")])
            }
            if state.shrank {
                return Self.pageResponse(session: "s1", start: 0, end: 40, items: [Self.item("n1", "replaced")])
            }
            if hasSince {
                return Self.pageResponse(session: "s1", start: 100, end: 100, items: [])
            }
            return Self.pageResponse(session: "s1", start: 0, end: 100, items: [
                Self.item("m1", "old1"), Self.item("m2", "old2"),
            ])
        }

        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 && !backend.sockets.isEmpty }

        // Tick reporting end < current end signals shrink/replacement -> full reload replaces items.
        state.shrank = true
        backend.sockets.last?.emit(.object(["type": "tick", "end": 40]))
        await wait { model.items.map(\.id) == ["n1"] && backend.sockets.count >= 2 }

        // syncSession with a new non-empty session immediately closes active stream and reloads s2.
        state.session = "s2"
        model.syncSession("s2")
        await wait { model.items.map(\.id) == ["s2-1"] }
        XCTAssertEqual(model.items.map(\.id), ["s2-1"])
    }

    func testBacksOffOnKeptMissWithMustReplaceAndRepeatedSessionChanged() async throws {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable { var mode = "s1" }
        let state = Box()
        backend.handler = { _ in
            switch state.mode {
            case "s1":
                return Self.pageResponse(session: "s1", start: 0, end: 50, items: [Self.item("m1", "one")])
            case "err":
                return Self.errorResponse("pane_not_found")
            default:
                return Self.pageResponse(session: "s2", start: 0, end: 30, items: [Self.item("s2-1", "recovered")])
            }
        }

        let model = AgentChatModel(paneID: "p1")
        model.retryBase = .milliseconds(60)
        model.retryMax = .milliseconds(240)
        model.fastRetryBase = .milliseconds(30)
        model.settleWindow = .milliseconds(200)
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 1 && !backend.sockets.isEmpty }

        state.mode = "err"
        let baseReqs = backend.requestedPaths.count
        let baseSockets = backend.sockets.count
        backend.sockets.last?.emit(.object(["type": "session_changed"]))
        try await Task.sleep(for: .milliseconds(360))

        let deltaReqs = backend.requestedPaths.count - baseReqs
        XCTAssertGreaterThanOrEqual(deltaReqs, 1)
        XCTAssertLessThanOrEqual(deltaReqs, 5, "expected backoff instead of spinning GET /api/herdr/chat")
        XCTAssertEqual(backend.sockets.count, baseSockets, "must not dial WS while mustReplace and load failed")
        XCTAssertEqual(model.items.map(\.id), ["m1"])
        XCTAssertEqual(model.phase, .ready)

        // Recover to s2.
        state.mode = "s2"
        await wait { model.items.map(\.id) == ["s2-1"] && backend.sockets.count > baseSockets }
        XCTAssertEqual(model.items.map(\.id), ["s2-1"])

        // Repeated session_changed on every new socket must back off instead of spinning.
        let spamReqsBase = backend.requestedPaths.count
        let spamTask = Task { @MainActor in
            var emitted = 0
            for _ in 0..<40 {
                while emitted < backend.sockets.count {
                    backend.sockets[emitted].emit(.object(["type": "session_changed"]))
                    emitted += 1
                }
                try? await Task.sleep(for: .milliseconds(8))
            }
        }
        await spamTask.value
        let spamDelta = backend.requestedPaths.count - spamReqsBase
        XCTAssertLessThanOrEqual(spamDelta, 6, "expected repeated session_changed to back off")
    }

    /// The Mac reads the very session on screen back with nothing in it while
    /// its file is written over (an agent compacting): the conversation stays
    /// and is asked for again.
    func testTheSameSessionReadEmptyForAMomentKeepsTheChat() async throws {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable { var mode = "full"; var empties = 0 }
        let state = Box()
        backend.handler = { _ in
            switch state.mode {
            case "full":
                return Self.pageResponse(session: "agy-1", start: 0, end: 100, items: [Self.item("m1", "one"), Self.item("m2", "two")])
            case "empty":
                state.empties += 1
                return Self.pageResponse(session: "agy-1", start: 0, end: 0, items: [])
            default:
                return Self.pageResponse(session: "agy-1", start: 0, end: 40, items: [Self.item("m2", "two"), Self.item("m3", "three")])
            }
        }
        let model = AgentChatModel(paneID: "p1")
        model.retryBase = .milliseconds(20)
        model.retryMax = .milliseconds(80)
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 && !backend.sockets.isEmpty }

        state.mode = "empty"
        backend.sockets.last?.emit(.object(["type": "session_changed"]))
        let limit = Date().addingTimeInterval(3)
        while state.empties < 3, Date() < limit {
            XCTAssertEqual(model.items.map(\.id), ["m1", "m2"], "an empty read of the same session emptied the chat")
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertGreaterThanOrEqual(state.empties, 3)
        XCTAssertEqual(model.items.map(\.id), ["m1", "m2"])

        state.mode = "after"
        await wait { model.items.map(\.id) == ["m2", "m3"] }
        XCTAssertEqual(model.items.map(\.id), ["m2", "m3"])
    }

    /// Past the grace the session is taken as empty, and another session's
    /// empty page (/clear) is taken at once.
    func testAnEmptySessionIsShownEmptyInTheEnd() async throws {
        let backend = ScriptedBackend()
        final class Box: @unchecked Sendable { var session = "s1"; var empty = false }
        let state = Box()
        backend.handler = { _ in
            Self.pageResponse(session: state.session, start: 0, end: state.empty ? 0 : 100, items: state.empty ? [] : [Self.item("m1", "one")])
        }
        let model = AgentChatModel(paneID: "p1")
        model.retryBase = .milliseconds(20)
        model.retryMax = .milliseconds(80)
        model.missGrace = 0.3
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 1 && !backend.sockets.isEmpty }
        state.empty = true
        backend.sockets.last?.emit(.object(["type": "session_changed"]))
        await wait { model.items.isEmpty }
        XCTAssertTrue(model.items.isEmpty)
        XCTAssertEqual(model.phase, .ready)

        state.empty = false
        backend.dropSockets()
        await wait { model.items.count == 1 && !backend.sockets.isEmpty }
        model.missGrace = 60
        state.session = "s2"
        state.empty = true
        let from = Date()
        backend.sockets.last?.emit(.object(["type": "session_changed"]))
        await wait { model.items.isEmpty }
        XCTAssertTrue(model.items.isEmpty)
        XCTAssertLessThan(Date().timeIntervalSince(from), 4, "a new session's empty page is not a miss")
    }
}
