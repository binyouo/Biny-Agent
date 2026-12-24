import XCTest
@testable import Biny

/// herdr offline on the computer: its Biny says whether Herdr Core can be
/// installed or started, and the buttons here ask it to.
@MainActor
final class HerdrCoreSetupTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        var status = 200
        var requests: [String] = []
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            requests.append("\(method) \(path)")
            return HTTPResponse(status: status, headers: [:], body: Data("{}".utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private func offline(_ phase: String) -> JSONValue {
        .object(["type": "herdr", "online": false, "reason": "No herdr socket", "setup": .object(["phase": .string(phase)])])
    }

    func testSetupComesWithHerdrOffline() {
        let model = AgentsModel(backend: FakeBackend())
        _ = model.apply(.object(["type": "herdr", "online": false, "setup": .object(["phase": "missing", "error": "curl: (6)"])]))
        XCTAssertEqual(model.herdrSetup, HerdrSetup(phase: .missing, error: "curl: (6)"))
        _ = model.apply(.object(["type": "herdr", "online": true]))
        XCTAssertNil(model.herdrSetup)
        // An older Biny says nothing about setup.
        _ = model.apply(.object(["type": "herdr", "online": false]))
        XCTAssertNil(model.herdrSetup)
    }

    func testInstallAsksTheComputerOnce() async throws {
        let backend = FakeBackend()
        let model = AgentsModel(backend: backend)
        _ = model.apply(offline("missing"))
        model.installCore()
        XCTAssertEqual(model.herdrSetup?.phase, .installing)
        model.installCore()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(backend.requests, ["POST /api/herdr/setup/install"])
        _ = model.apply(offline("starting"))
        XCTAssertEqual(model.herdrSetup?.phase, .starting)
    }

    func testStartOnAnOlderBinySaysToUpdate() async throws {
        let backend = FakeBackend()
        backend.status = 404
        let model = AgentsModel(backend: backend)
        _ = model.apply(offline("stopped"))
        model.startCore()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(backend.requests, ["POST /api/herdr/setup/start"])
        XCTAssertEqual(model.herdrSetup?.phase, .stopped)
        XCTAssertNotNil(model.herdrSetup?.error)
    }
}
