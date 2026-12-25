import XCTest
@testable import Biny

/// The first message of a new agent chat. The pane has no transcript until
/// the agent writes one, and what was sent has to show at once all the same,
/// alone: not hidden behind "No conversation yet", and not under the talk of
/// a session the pane had before.
@MainActor
final class HerdrFirstSendTests: XCTestCase {
    /// A Mac whose pane has no session (`error`) until `items` is set.
    private final class FakeBackend: Backend, @unchecked Sendable {
        var error: String? = "no_agent_session"
        var items: [JSONValue] = []

        static func item(_ id: String, _ kind: String, _ text: String) -> JSONValue {
            .object(["id": .string(id), "kind": .string(kind), "text": .string(text)])
        }

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let json: JSONValue
            if let error {
                json = .object(["error": .object(["code": .string(error)])])
            } else {
                json = .object(["page": .object([
                    "items": .array(items), "start": .number(0), "end": .number(Double(items.count)),
                ])])
            }
            return HTTPResponse(status: 200, headers: [:], body: json.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private var runs: [Task<Void, Never>] = []
    override func tearDown() async throws {
        runs.forEach { $0.cancel() }
        runs = []
    }

    private func wait(_ timeout: TimeInterval = 5, until done: () -> Bool) async {
        let limit = Date().addingTimeInterval(timeout)
        while !done(), Date() < limit { try? await Task.sleep(for: .milliseconds(20)) }
    }

    func testFirstMessageShowsUntilTheTranscriptHasIt() async {
        let backend = FakeBackend()
        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.phase == .unavailable("no_agent_session") }
        XCTAssertEqual(model.phase, .unavailable("no_agent_session"))

        let id = model.send("hello there")
        XCTAssertEqual(model.sending.map(\.id), [id], "shown the moment it's sent, though the pane has no transcript")
        model.sent(id)

        backend.error = nil
        backend.items = [FakeBackend.item("u1", "user", "hello there")]
        model.nudge()
        await wait { model.phase == .ready }
        XCTAssertEqual(model.items.map(\.id), ["u1"])
        XCTAssertTrue(model.sending.isEmpty, "the transcript's row takes the place of the one shown")
    }

    func testANewSessionDropsTheLastSessionsTalk() async {
        let backend = FakeBackend()
        backend.error = nil
        backend.items = [FakeBackend.item("old1", "user", "earlier"), FakeBackend.item("old2", "assistant", "reply")]
        let model = AgentChatModel(paneID: "p1")
        // The miss lasts past the grace a moment's miss is kept through.
        model.missGrace = 0
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 }
        XCTAssertEqual(model.items.count, 2)

        // The pane's agent quit and a new one started: no session yet.
        backend.error = "no_agent_session"
        await wait { model.phase == .unavailable("no_agent_session") }
        XCTAssertEqual(model.phase, .unavailable("no_agent_session"))
        XCTAssertTrue(model.items.isEmpty, "the first message of the new session shows alone")
        XCTAssertFalse(model.hasOlder)
    }

    /// The chat emptied out at random: a read the Mac answered with the
    /// pane missing for a moment (its herdr read timed out) or no session
    /// for a moment wiped every message.
    func testAMomentsMissKeepsTheChat() async {
        let backend = FakeBackend()
        backend.error = nil
        backend.items = [FakeBackend.item("u1", "user", "hello"), FakeBackend.item("a1", "assistant", "hi")]
        let model = AgentChatModel(paneID: "p1")
        runs.append(Task { await model.run(backend) })
        await wait { model.items.count == 2 }
        for code in ["pane_not_found", "no_agent_session", "transcript_not_found", "read_failed"] {
            backend.error = code
            model.nudge()
            try? await Task.sleep(for: .milliseconds(1500))
            XCTAssertEqual(model.items.map(\.id), ["u1", "a1"], "\(code) emptied the chat")
            XCTAssertEqual(model.phase, .ready, code)
            backend.error = nil
            try? await Task.sleep(for: .milliseconds(1500))
        }
    }

    func testOnlyALastingMissEmptiesTheChat() {
        var since: Date?
        let t0 = Date()
        XCTAssertTrue(AgentChatModel.keepsThrough("no_agent_session", since: &since, now: t0, grace: 10))
        XCTAssertTrue(AgentChatModel.keepsThrough("no_agent_session", since: &since, now: t0.addingTimeInterval(9), grace: 10))
        XCTAssertFalse(AgentChatModel.keepsThrough("no_agent_session", since: &since, now: t0.addingTimeInterval(11), grace: 10))
        XCTAssertTrue(AgentChatModel.keepsThrough("pane_not_found", since: &since, now: t0.addingTimeInterval(3600), grace: 10))
    }
}
