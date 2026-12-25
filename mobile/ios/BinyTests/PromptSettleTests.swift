import XCTest
@testable import Biny

/// A message from the phone's field to an agent herdr still holds as
/// starting: asked again while its output settles, then pasted in with
/// Enter, as a new tab's first prompt is (yetone/alma-releases#952).
@MainActor
final class PromptSettleTests: XCTestCase {
    private final class Host: Backend, @unchecked Sendable {
        /// agent.prompt is refused this many times (-1: always).
        var holds = 0
        var code = "agent_not_ready"
        var message = "codex-1 is not ready"
        var asks = 0
        var methods: [String] = []

        var displayName: String { "fake" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let json = body.flatMap(JSONValue.parse) ?? .null
            let m = json["method"]?.string ?? ""
            methods.append(m)
            var out: JSONValue = .object(["result": .object([:])])
            if m == "agent.prompt" {
                asks += 1
                if holds < 0 || asks <= holds {
                    out = .object(["error": .object(["code": .string(code), "message": .string(message)])])
                }
            }
            return HTTPResponse(status: 200, headers: [:], body: out.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    override func setUp() {
        super.setUp()
        AgentsModel.promptRetry = .milliseconds(5)
    }

    override func tearDown() {
        AgentsModel.promptRetry = .milliseconds(500)
        AgentsModel.composerSettle = .seconds(8)
        super.tearDown()
    }

    func testWaitsOutAnAgentStillStarting() async throws {
        AgentsModel.composerSettle = .seconds(5)
        let mac = Host()
        mac.holds = 3
        try await AgentsModel(backend: mac).prompt(paneID: "p1", "hi")
        XCTAssertEqual(mac.methods, Array(repeating: "agent.prompt", count: 4))
    }

    func testPastesIntoOneThatNeverSettles() async throws {
        AgentsModel.composerSettle = .milliseconds(60)
        let mac = Host()
        mac.holds = -1
        mac.code = "unavailable"
        mac.message = "codex-1 is still starting: its output has not settled"
        try await AgentsModel(backend: mac).prompt(paneID: "p1", "hi")
        XCTAssertGreaterThan(mac.methods.count, 2)
        XCTAssertEqual(Array(mac.methods.suffix(2)), ["pane.send_text", "pane.send_keys"])
    }

    func testOtherRefusalsComeBackAtOnce() async {
        let mac = Host()
        mac.holds = -1
        mac.code = "agent_blocked"
        mac.message = "trust this folder?"
        do {
            try await AgentsModel(backend: mac).prompt(paneID: "p1", "hi")
            XCTFail("expected a failure")
        } catch {
            XCTAssertEqual((error as? AgentError)?.code, "agent_blocked")
        }
        XCTAssertEqual(mac.methods, ["agent.prompt"])
    }
}
