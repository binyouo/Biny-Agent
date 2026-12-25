import XCTest
@testable import Biny

/// Stop on an agent's chat (Discord: tuantuantrader — "Stopping…" stayed and
/// the turn went on): Esc again while the screen still shows it at work, and
/// an Esc that never reached the computer is an error, not a silent wait.
@MainActor
final class AgentStopTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        var escs = 0
        var stopsAt = 1
        var offline = false
        static let working = "✻ Onioning… (22s · ↓ 767 tokens)\n\n────\n› \n────"
        static let idle = "✻ Sautéed for 2s · done 11:01 PM\n\n────\n› \n────"

        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if offline { throw RelayError.notConnected }
            let rpc = body.flatMap { JSONValue.parse($0) }
            var result: JSONValue = .object([:])
            if rpc?["method"]?.string == "pane.send_keys" {
                escs += 1
            } else {
                result = .object(["read": .object(["text": .string(escs >= stopsAt ? Self.idle : Self.working)])])
            }
            return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["result": result]).encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private func pane() -> HerdrPane {
        HerdrPane(JSONValue.parse(#"{"pane_id":"p1","tab_id":"t1","workspace_id":"w1","agent":"codex"}"#)!)!
    }

    func testEscGoesAgainOnlyWhileItWorks() async throws {
        for (stopsAt, want) in [(1, 1), (2, 2), (99, 3)] {
            let backend = FakeBackend()
            backend.stopsAt = stopsAt
            _ = try await AgentsModel(backend: backend).stop(pane(), sent: [], look: [0.01, 0.01])
            XCTAssertEqual(backend.escs, want, "stops at \(stopsAt)")
        }
    }

    func testAnEscThatNeverArrivedThrows() async {
        let backend = FakeBackend()
        backend.offline = true
        do {
            _ = try await AgentsModel(backend: backend).stop(pane(), sent: [], look: [])
            XCTFail("it said nothing")
        } catch {}
    }
}
