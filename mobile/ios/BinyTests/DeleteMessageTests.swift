import XCTest
@testable import Biny

/// "Delete" in a message's long-press menu removes the message on the Mac
/// (`DELETE /api/messages/:id`, as the Mac's own message menu does) and then
/// from the list; a refusal leaves the list alone and says why.
@MainActor
final class DeleteMessageTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        var status = 204
        var requests: [String] = []
        var requestBodies: [String] = []
        var dedupeResponse: Data?
        var threadResponse: Data?
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            requests.append("\(method) \(path)")
            requestBodies.append(body.flatMap { String(data: $0, encoding: .utf8) } ?? "")
            if method == "POST", path.hasSuffix("/dedupe-replies"), let dedupeResponse {
                return HTTPResponse(status: 200, headers: [:], body: dedupeResponse)
            }
            if method == "GET", path.hasPrefix("/api/threads/t1"), let threadResponse {
                return HTTPResponse(status: 200, headers: [:], body: threadResponse)
            }
            let body = status < 300 ? Data() : Data(#"{"error":"Message not found"}"#.utf8)
            return HTTPResponse(status: status, headers: [:], body: body)
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?

    private func model(_ backend: FakeBackend) throws -> ThreadModel {
        let app = AppModel()
        self.app = app
        app.useBackendForTesting(backend)
        let model = ThreadModel(threadId: "t1", app: app)
        for (i, role) in ["user", "assistant", "user"].enumerated() {
            let json: JSONValue = .object(["type": "message_added", "data": .object([
                "id": .string("m\(i)"),
                "threadId": "t1",
                "message": .object(["role": .string(role), "parts": .array([.object(["type": "text", "text": .string("message \(i)")])])]),
            ])])
            model.handle(try XCTUnwrap(ThreadEvent(json)))
        }
        return model
    }

    func testDeleteRemovesTheMessageOnTheMacThenHere() async throws {
        let backend = FakeBackend()
        let model = try model(backend)
        let target = try XCTUnwrap(model.messages.first { $0.id == "m1" })
        model.beginReply(target, text: "a passage")
        let failure = await model.delete(target)
        XCTAssertNil(failure)
        XCTAssertEqual(backend.requests.filter { $0.hasPrefix("DELETE") }, ["DELETE /api/messages/m1"])
        XCTAssertEqual(model.messages.map(\.id), ["m0", "m2"])
        XCTAssertNil(model.replying, "a reply to a deleted message has nothing to point at")

        // The Mac's broadcast for the same delete is a no-op.
        model.handle(try XCTUnwrap(ThreadEvent(.object(["type": "message_deleted", "data": .object(["id": "m1", "threadId": "t1"])]))))
        XCTAssertEqual(model.messages.map(\.id), ["m0", "m2"])
    }

    func testRefusedDeleteKeepsTheMessage() async throws {
        let backend = FakeBackend()
        backend.status = 404
        let model = try model(backend)
        let failure = await model.delete(try XCTUnwrap(model.messages.first { $0.id == "m2" }))
        XCTAssertEqual(failure, "Message not found")
        XCTAssertEqual(model.messages.map(\.id), ["m0", "m1", "m2"])
    }

    func testQuotingAPassageRepliesWithJustThatPassage() throws {
        let model = try model(FakeBackend())
        let answer = try XCTUnwrap(model.messages.first { $0.id == "m1" })
        model.beginReply(answer, text: "  the part\n that matters ")
        XCTAssertEqual(model.replying, ReplyTo(messageId: "m1", threadId: "t1", role: .assistant, excerpt: "the part that matters"))
    }

    func testDedupeRepliesCallsEndpointReloadsAndSetsNotice() async throws {
        let backend = FakeBackend()
        backend.dedupeResponse = Data(#"{"success":true,"data":{"removed":2,"kept":2}}"#.utf8)
        backend.threadResponse = Data(#"{"id":"t1","title":"Biny","metadata":{"activePath":["m0","m1"]},"messages":[{"id":"m0","threadId":"t1","message":{"role":"user","parts":[{"type":"text","text":"hi"}]}},{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"text","text":"done"}]}}]}"#.utf8)
        let model = try model(backend)
        await model.dedupeReplies(messageId: "m1")
        XCTAssertTrue(backend.requests.contains("POST /api/threads/t1/dedupe-replies"))
        XCTAssertTrue(backend.requestBodies.contains { $0.contains("m1") })
        XCTAssertEqual(model.dedupeNotice, .removed(2))
        XCTAssertEqual(model.messages.map(\.id), ["m0", "m1"])
    }
}
