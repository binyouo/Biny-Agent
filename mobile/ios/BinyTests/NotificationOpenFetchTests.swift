import XCTest
@testable import Biny

/// X report: "手机下发任务，电脑去执行完把结果发给我，手机收到了通知，点开却加载
/// 不出来新消息". The chat was still open from the send; the tap ended its
/// turn at once (the reply-finished notification), and the page landed on
/// the rows it already held before the fetch brought the reply, turning
/// follow off so the reply grew below the screen. A tap now refetches an
/// open page, the landing waits for that fetch, and a refresh that fails
/// on a loaded page is tried again instead of waiting for a redial.
@MainActor
final class NotificationOpenFetchTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        let tid: String
        var count: Int
        var failures = 0
        var gets = 0
        init(tid: String, count: Int) { self.tid = tid; self.count = count }

        private func body() throws -> Data {
            var messages: [[String: Any]] = []
            for i in 0..<count {
                let role = i % 2 == 0 ? "user" : "assistant"
                messages.append(["id": "\(tid)--m\(i)", "threadId": tid, "message": ["id": "m\(i)", "role": role, "parts": [["type": "text", "text": "\(role) \(i)"]]]])
            }
            let thread: [String: Any] = ["id": tid, "title": "Task", "model": "p:m", "isGenerating": false, "isFavorited": false, "isIncognito": false,
                                         "createdAt": "2026-11-20T10:00:00.000Z", "updatedAt": "2026-11-22T10:00:00.000Z",
                                         "metadata": ["activePath": messages.map { $0["id"]! }], "messages": messages]
            return try JSONSerialization.data(withJSONObject: thread)
        }

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            guard method == "GET", path.hasPrefix("/api/threads/\(tid)") else {
                return HTTPResponse(status: 404, headers: [:], body: Data(#"{"error":"nope"}"#.utf8))
            }
            gets += 1
            if failures > 0 {
                failures -= 1
                throw RelayError.closed("Relay tunnel unresponsive after resume")
            }
            // A relay round trip: the tap's landing must not run before it.
            try await Task.sleep(for: .milliseconds(100))
            return HTTPResponse(status: 200, headers: [:], body: try self.body())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit { try? await Task.sleep(for: .milliseconds(20)) }
    }

    /// A chat open since the send: user, assistant, user — the reply not in yet.
    private func openChat() async throws -> (AppModel, FakeBackend, ThreadModel, String) {
        let tid = "notif-open-\(UUID().uuidString.prefix(8))"
        let app = AppModel()
        self.app = app
        let backend = FakeBackend(tid: tid, count: 3)
        app.useBackendForTesting(backend)
        let model = app.threadModel(for: tid)
        await wait { model.loaded }
        XCTAssertTrue(model.loaded)
        XCTAssertEqual(model.messages.count, 3)
        return (app, backend, model, tid)
    }

    func testTappingTheNotificationRefetchesAnOpenChatAndLandsOnlyAfterIt() async throws {
        let (app, backend, model, tid) = try await openChat()
        // The Mac finished while the phone was locked; the socket missed it.
        backend.count = 4
        let before = backend.gets
        app.open(threadId: tid, replyFinishedAt: Date())
        XCTAssertNotNil(app.landOnAnswerAskedAt)
        XCTAssertFalse(model.isFresh(since: app.landOnAnswerAskedAt), "the rows held before the tap are not what the landing is for")
        await wait { model.messages.count == 4 }
        XCTAssertEqual(model.messages.last?.id, "\(tid)--m3", "the reply is on the page")
        XCTAssertTrue(model.isFresh(since: app.landOnAnswerAskedAt))
        XCTAssertEqual(backend.gets, before + 1, "one fetch for the tap")
    }

    func testANotificationWithoutReplyFinishedStillRefetches() async throws {
        let (app, backend, model, tid) = try await openChat()
        backend.count = 4
        app.open(threadId: tid)
        await wait { model.messages.count == 4 }
        XCTAssertEqual(model.messages.count, 4)
    }

    func testAFailedRefreshOfALoadedChatIsTriedAgain() async throws {
        let (app, backend, model, tid) = try await openChat()
        backend.count = 4
        backend.failures = 1
        app.open(threadId: tid, replyFinishedAt: Date())
        await wait { model.needsLoad }
        XCTAssertTrue(model.needsLoad, "a page that failed to refresh is loaded again on the next connection change")
        XCTAssertEqual(model.messages.count, 3, "the rows it had stay on screen")
        await wait(6) { model.messages.count == 4 }
        XCTAssertEqual(model.messages.count, 4, "the retry brings the reply")
        XCTAssertFalse(model.needsLoad)
        XCTAssertTrue(model.isFresh(since: app.landOnAnswerAskedAt))
    }
}
