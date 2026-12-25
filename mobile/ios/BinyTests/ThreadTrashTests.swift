import XCTest
@testable import Biny

/// Recently Deleted: the Mac keeps a deleted chat 30 days
/// (GET /api/trash/threads); Restore puts it back on the list once, whether
/// the answer or the Mac's `thread_created` broadcast lands first.
@MainActor
final class ThreadTrashTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        var trashStatus = 200
        var requests: [String] = []
        var sockets: [AsyncStream<SocketMessage>.Continuation] = []
        let restored: JSONValue = .object(["id": "t1", "title": "Trip notes", "createdAt": "2026-10-01T10:00:00Z", "updatedAt": "2026-10-02T10:00:00Z"])
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            requests.append("\(method) \(path)")
            switch (method, path) {
            case ("GET", "/api/trash/threads"):
                guard trashStatus == 200 else { return HTTPResponse(status: trashStatus, headers: [:], body: Data()) }
                let json: JSONValue = .object(["threads": .array([
                    .object(["id": "t1", "title": "Trip notes", "deletedAt": "2026-11-20T10:00:00Z", "expiresAt": "2026-12-20T10:00:00Z", "messageCount": 4]),
                    .object(["id": "t2", "title": "", "deletedAt": "2026-11-01T10:00:00Z"]),
                    .object(["title": "no id"]),
                ])])
                return HTTPResponse(status: 200, headers: [:], body: json.encoded())
            case ("POST", "/api/trash/threads/t1/restore"):
                return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["thread": restored]).encoded())
            case ("POST", "/api/trash/threads/t9/restore"):
                return HTTPResponse(status: 409, headers: [:], body: Data(#"{"error":"A chat with this id already exists"}"#.utf8))
            case ("DELETE", "/api/trash/threads/t1"):
                return HTTPResponse(status: 204, headers: [:], body: Data())
            default:
                return HTTPResponse(status: 404, headers: [:], body: Data())
            }
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket {
            let s = FakeSocket()
            sockets.append(s.continuation)
            return s
        }
        func shutdown() async {}

        func broadcastCreated() {
            let json: JSONValue = .object(["type": "thread_created", "data": restored])
            for s in sockets { s.yield(.text(String(decoding: json.encoded(), as: UTF8.self))) }
        }
    }

    private final class FakeSocket: BackendSocket, @unchecked Sendable {
        let messages: AsyncStream<SocketMessage>
        let continuation: AsyncStream<SocketMessage>.Continuation
        init() { (messages, continuation) = AsyncStream.makeStream() }
        func send(text: String) async throws {}
        func close() async { continuation.finish() }
    }

    private var apps: [AppModel] = []

    private func makeApp(_ backend: FakeBackend) -> AppModel {
        let app = AppModel()
        apps.append(app)
        app.useBackendForTesting(backend)
        let at = "2026-11-24T10:00:00Z"
        app.seedThreadsForTesting([ChatThread(.object(["id": "t0", "title": "Kept", "createdAt": .string(at), "updatedAt": .string(at)]))!])
        return app
    }

    func testEntriesParseAndCountWholeDaysLeft() async throws {
        let api = BinyAPI(backend: FakeBackend())
        let fetched = try await api.deletedThreads()
        let list = try XCTUnwrap(fetched)
        XCTAssertEqual(list.map(\.id), ["t1", "t2"], "an entry with no id is skipped")
        XCTAssertEqual(list[1].displayTitle, String(localized: "New chat"))
        // No expiresAt: 30 days after it was deleted.
        XCTAssertEqual(list[1].expiresAt, list[1].deletedAt.addingTimeInterval(30 * 86_400))

        let t = list[0]
        XCTAssertEqual(t.daysLeft(now: t.deletedAt), 30)
        XCTAssertEqual(t.daysLeft(now: t.deletedAt.addingTimeInterval(3.5 * 86_400)), 27)
        XCTAssertEqual(t.daysLeft(now: t.expiresAt.addingTimeInterval(-3600)), 1)
        XCTAssertEqual(t.daysLeft(now: t.expiresAt.addingTimeInterval(3600)), 1, "never 0 or less while it's still listed")
        XCTAssertEqual(DeletedThread.remaining(1), String(localized: "1 day left"))
    }

    func testAMacWithoutRecentlyDeletedReadsAsUnsupported() async throws {
        let backend = FakeBackend()
        backend.trashStatus = 404
        let list = try await BinyAPI(backend: backend).deletedThreads()
        XCTAssertNil(list)

        backend.trashStatus = 500
        do {
            _ = try await BinyAPI(backend: backend).deletedThreads()
            XCTFail("a server error is an error, not an empty list")
        } catch {}
    }

    func testRestorePutsTheChatBackOnceWhicheverArrivesFirst() async throws {
        let backend = FakeBackend()
        let app = makeApp(backend)
        app.devListen(backend)
        let limit = Date().addingTimeInterval(5)
        while backend.sockets.isEmpty, Date() < limit { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(backend.sockets.isEmpty)

        try await app.restoreThread("t1")
        XCTAssertEqual(backend.requests.filter { $0.hasPrefix("POST") }, ["POST /api/trash/threads/t1/restore"])
        XCTAssertEqual(app.threads.map(\.id), ["t0", "t1"], "on the list at once, in its place by date")

        // The Mac's broadcast for the same restore changes nothing.
        backend.broadcastCreated()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(app.threads.map(\.id), ["t0", "t1"])
        XCTAssertEqual(app.threads.last?.title, "Trip notes")
    }

    func testARefusedRestoreLeavesTheListAlone() async throws {
        let app = makeApp(FakeBackend())
        do {
            try await app.restoreThread("t9")
            XCTFail("409 should throw")
        } catch {
            XCTAssertEqual((error as? APIError)?.status, 409)
            XCTAssertEqual(error.localizedDescription, "A chat with this id already exists")
        }
        XCTAssertEqual(app.threads.map(\.id), ["t0"])
    }

    func testDeleteNowPurges() async throws {
        let backend = FakeBackend()
        try await BinyAPI(backend: backend).purgeThread("t1")
        XCTAssertEqual(backend.requests, ["DELETE /api/trash/threads/t1"])
    }
}
