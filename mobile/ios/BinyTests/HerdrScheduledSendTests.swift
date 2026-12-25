import XCTest
@testable import Biny

/// A herdr chat's scheduled send: the pane's `scheduled_send` as the strip
/// reads it, and what Schedule, Send Now and Cancel ask of the computer.
@MainActor
final class HerdrScheduledSendTests: XCTestCase {
    private static let at = 1_800_000_000_000.0

    private static func snapshot(send: JSONValue? = nil) -> JSONValue {
        var pane: [String: JSONValue] = ["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "agent_status": "idle"]
        if let send { pane["scheduled_send"] = send }
        return [
            "workspaces": .array([["workspace_id": "w1", "label": "biny"]]),
            "tabs": .array([["tab_id": "t1", "workspace_id": "w1", "label": "a", "agent_status": "idle"]]),
            "panes": .array([.object(pane)]),
        ]
    }

    func testReadsTheScheduledSend() throws {
        let raw: JSONValue = ["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1",
                              "scheduled_send": ["text": "Continue", "at": .number(Self.at), "created_at": .number(Self.at - 60_000)]]
        let send = try XCTUnwrap(HerdrPane(raw)?.scheduledSend)
        XCTAssertEqual(send.text, "Continue")
        XCTAssertEqual(send.at.timeIntervalSince1970, Self.at / 1000, accuracy: 0.001)
    }

    func testNoneWhenAbsentNullOrBlank() {
        let base: [String: JSONValue] = ["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1"]
        XCTAssertNil(HerdrPane(.object(base))?.scheduledSend)
        var null = base
        null["scheduled_send"] = .null
        XCTAssertNil(HerdrPane(.object(null))?.scheduledSend)
        var blank = base
        blank["scheduled_send"] = ["text": "  \n", "at": .number(Self.at)]
        XCTAssertNil(HerdrPane(.object(blank))?.scheduledSend)
        var noTime = base
        noTime["scheduled_send"] = ["text": "Continue"]
        XCTAssertNil(HerdrPane(.object(noTime))?.scheduledSend)
    }

    func testBody() {
        let body = AgentsModel.scheduledSendBody(pane: "p1", text: "Continue", at: Date(timeIntervalSince1970: Self.at / 1000 + 0.0004))
        XCTAssertEqual(body, ["pane_id": .string("p1"), "text": .string("Continue"), "at": .number(Self.at)])
    }

    /// Schedule PUTs pane, text and time in ms and shows the strip at once;
    /// Cancel DELETEs with the pane in the query and takes it away.
    func testScheduleThenCancel() async throws {
        let backend = ScheduledSendBackend()
        let m = AgentsModel(backend: backend)
        m.devShow(Self.snapshot())
        let pane = try XCTUnwrap(m.snapshot.pane("p1"))
        let at = Date().addingTimeInterval(3600)

        try await m.setScheduledSend(pane, text: "Run the tests", at: at)
        let put = try XCTUnwrap(backend.calls.last)
        XCTAssertEqual(put.method, "PUT")
        XCTAssertEqual(put.path, "/api/herdr/scheduled-send")
        XCTAssertEqual(put.body?["pane_id"]?.string, "p1")
        XCTAssertEqual(put.body?["text"]?.string, "Run the tests")
        XCTAssertEqual(put.body?["at"]?.double ?? 0, (at.timeIntervalSince1970 * 1000).rounded(), accuracy: 0.5)
        XCTAssertEqual(m.snapshot.pane("p1")?.scheduledSend?.text, "Run the tests")

        try await m.cancelScheduledSend(pane)
        let delete = try XCTUnwrap(backend.calls.last)
        XCTAssertEqual(delete.method, "DELETE")
        XCTAssertEqual(delete.path, "/api/herdr/scheduled-send?pane_id=p1")
        XCTAssertNil(delete.body)
        XCTAssertNil(m.snapshot.pane("p1")?.scheduledSend)
    }

    /// Send Now is a PUT at the present: the computer sends it once the agent is free.
    func testSendNowPutsTheTimeNow() async throws {
        let backend = ScheduledSendBackend()
        let m = AgentsModel(backend: backend)
        m.devShow(Self.snapshot(send: ["text": "Continue", "at": .number(Self.at)]))
        let pane = try XCTUnwrap(m.snapshot.pane("p1"))
        let send = try XCTUnwrap(pane.scheduledSend)
        let before = Date().timeIntervalSince1970 * 1000
        try await m.setScheduledSend(pane, text: send.text, at: Date())
        let sent = try XCTUnwrap(backend.calls.last?.body?["at"]?.double)
        XCTAssertGreaterThanOrEqual(sent, before.rounded() - 1)
        XCTAssertLessThan(sent, Date().timeIntervalSince1970 * 1000 + 1)
    }

    /// Refused (400): the reason is thrown and the strip goes back as it was.
    func testRefusedPutRestoresTheStrip() async throws {
        let backend = ScheduledSendBackend()
        backend.answer = (400, ["error": ["code": "bad_request", "message": "at is more than 30 days ahead"]])
        let m = AgentsModel(backend: backend)
        m.devShow(Self.snapshot(send: ["text": "Continue", "at": .number(Self.at)]))
        let pane = try XCTUnwrap(m.snapshot.pane("p1"))
        do {
            try await m.setScheduledSend(pane, text: "Later", at: Date().addingTimeInterval(40 * 86400))
            XCTFail("a refused send must throw")
        } catch {
            XCTAssertEqual(error.localizedDescription, "at is more than 30 days ahead")
        }
        XCTAssertEqual(m.snapshot.pane("p1")?.scheduledSend?.text, "Continue")
        XCTAssertTrue(m.scheduledSendSupported)
    }

    /// An older Biny (404): the entry goes away and nothing stays on screen.
    func testAnOlderBinyTurnsItOff() async throws {
        let backend = ScheduledSendBackend()
        backend.answer = (404, ["error": "Not found"])
        let m = AgentsModel(backend: backend)
        m.devShow(Self.snapshot())
        let pane = try XCTUnwrap(m.snapshot.pane("p1"))
        do {
            try await m.setScheduledSend(pane, text: "Continue", at: Date().addingTimeInterval(3600))
            XCTFail("a 404 must throw")
        } catch {}
        XCTAssertFalse(m.scheduledSendSupported)
        XCTAssertNil(m.snapshot.pane("p1")?.scheduledSend)
    }
}

/// Answers /api/herdr/scheduled-send with what the test sets, and keeps
/// every call; nothing else.
private final class ScheduledSendBackend: Backend, @unchecked Sendable {
    var answer: (Int, JSONValue) = (200, ["result": .null])
    var calls: [(method: String, path: String, body: JSONValue?)] = []
    var displayName: String { "Test" }
    var isEncrypted: Bool { false }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        guard path.hasPrefix("/api/herdr/scheduled-send") else { throw URLError(.timedOut) }
        calls.append((method, path, body.flatMap { JSONValue.parse($0) }))
        return HTTPResponse(status: answer.0, headers: ["content-type": "application/json"], body: answer.1.encoded())
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.timedOut)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.timedOut) }
    func shutdown() async {}
}
