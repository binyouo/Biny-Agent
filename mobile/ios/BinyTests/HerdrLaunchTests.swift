import XCTest
@testable import Biny

/// A new chat's first message is made by the computer (POST
/// /api/herdr/launch): a phone that loses its link, or goes to its Home
/// Screen, while the agent starts asks again under the same id and picks up
/// the outcome; it never runs the steps a second time.
@MainActor
final class HerdrLaunchTests: XCTestCase {
    private final class LaunchBackend: Backend, @unchecked Sendable {
        /// What each POST answers, in turn: nil for a dropped link.
        var answers: [(Int, JSONValue)?] = []
        var bodies: [JSONValue] = []
        var rpcs = 0
        var onLaunch: (@MainActor (String) -> Void)?

        var displayName: String { "fake" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if path == "/api/herdr/rpc" {
                rpcs += 1
                return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["result": .object([:])]).encoded())
            }
            guard path == "/api/herdr/launch" else { return HTTPResponse(status: 404, headers: [:], body: Data()) }
            let json = body.flatMap(JSONValue.parse) ?? .null
            bodies.append(json)
            if let onLaunch, let id = json["id"]?.string { await onLaunch(id) }
            guard !answers.isEmpty, let next = answers.removeFirst() else { throw URLError(.networkConnectionLost) }
            let (status, out) = next
            return HTTPResponse(status: status, headers: [:], body: out.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private func model(_ mac: LaunchBackend) throws -> (AgentsModel, HerdrWorkspace) {
        let model = AgentsModel(backend: mac)
        model.apply(.object(["type": .string("snapshot"), "snapshot": .object([
            "workspaces": .array([.object(["workspace_id": .string("w1"), "label": .string("app"), "tab_count": .number(1)])]),
            "tabs": .array([.object(["tab_id": .string("t9"), "workspace_id": .string("w1"), "label": .string("9")])]),
            "panes": .array([.object(["pane_id": .string("p9"), "workspace_id": .string("w1"), "tab_id": .string("t9")])]),
        ])]))
        return (model, try XCTUnwrap(model.snapshot.workspace("w1")))
    }

    override func setUp() {
        AgentsModel.launchRetry = .milliseconds(5)
    }

    override func tearDown() {
        AgentsModel.launchRetry = .seconds(1)
        AgentsModel.launchRelinkFor = .seconds(300)
    }

    func testALostLinkAsksAgainUnderTheSameIDUntilTheComputerIsDone() async throws {
        let mac = LaunchBackend()
        mac.answers = [nil, (502, .object([:])), (200, .object(["state": .string("running")])), nil, (200, .object(["state": .string("done"), "pane_id": .string("p9")]))]
        mac.onLaunch = { [weak mac] id in
            // The computer's steps reach the page under the launch's id.
            if mac?.bodies.count == 1 { self.heardModel?.apply(.object(["type": .string("worktree_progress"), "id": .string(id), "step": .string("agent"), "detail": .string("Claude")])) }
        }
        let (model, ws) = try model(mac)
        heardModel = model
        var heard: [WorktreeStep] = []
        let scope = "launch-test-\(UUID().uuidString)"
        let out = try await model.newAgentTabAndPrompt(in: ws, cwd: "~/app", agent: .claude, worktree: false, prompt: "Fix the build", args: ["--model", "opus"], macScope: scope) {
            heard.append($0)
        }
        XCTAssertEqual(out?.paneID, "p9")
        XCTAssertNil(out?.promptError)
        XCTAssertEqual(heard, [WorktreeStep(step: "agent", detail: "Claude")])
        XCTAssertEqual(mac.bodies.count, 5)
        XCTAssertEqual(Set(mac.bodies.compactMap { $0["id"]?.string }).count, 1, "one id for every ask")
        let first = try XCTUnwrap(mac.bodies.first)
        XCTAssertEqual(first["workspace_id"]?.string, "w1")
        XCTAssertEqual(first["cwd"]?.string, "~/app")
        XCTAssertEqual(first["agent"]?.string, "claude")
        XCTAssertEqual(first["worktree"]?.bool, false)
        XCTAssertEqual(first["args"]?.array?.compactMap(\.string), ["--model", "opus"])
        XCTAssertEqual(first["prompt"]?.string, "Fix the build")
        XCTAssertEqual(mac.rpcs, 0, "the phone runs no step itself")
        XCTAssertEqual(model.chatModel(for: "p9").sending.compactMap(\.text), ["Fix the build"])
    }

    func testAMessageTheAgentDidNotTakeStaysAsADraftUnlessItWasTyped() async throws {
        let mac = LaunchBackend()
        mac.answers = [
            (200, .object(["state": .string("done"), "pane_id": .string("p9"), "prompt_error": .string("trust this folder?"), "typed": .bool(false)])),
            (200, .object(["state": .string("done"), "pane_id": .string("p9"), "prompt_error": .string("herdr went away"), "typed": .bool(true)])),
        ]
        let (model, ws) = try model(mac)
        let scope = "launch-test-\(UUID().uuidString)"
        let blocked = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .claude, worktree: true, prompt: "Hello", macScope: scope)
        XCTAssertEqual(blocked?.promptError, "trust this folder?")
        XCTAssertEqual(model.startFailures["p9"], "trust this folder?")
        XCTAssertTrue(AgentComposerDrafts.hasDraft(forScopedPane: HerdrScope.scoped("p9", scope)))
        AgentComposerDrafts.saveText("p9", "", mac: scope)

        let typed = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .claude, worktree: true, prompt: "Hello", macScope: scope)
        XCTAssertEqual(typed?.promptError, "herdr went away")
        XCTAssertFalse(AgentComposerDrafts.hasDraft(forScopedPane: HerdrScope.scoped("p9", scope)))
    }

    func testAFailedTabThrowsAndAnOlderComputerFallsBackToThePhoneSteps() async throws {
        let mac = LaunchBackend()
        mac.answers = [(200, .object(["state": .string("failed"), "error": .object(["code": .string("worktree_failed"), "message": .string("branch exists")])]))]
        let (model, ws) = try model(mac)
        do {
            _ = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .claude, worktree: true, prompt: "Hi")
            XCTFail("expected AgentError")
        } catch let e as AgentError {
            XCTAssertEqual(e.message, "branch exists")
            XCTAssertEqual(e.code, "worktree_failed")
        }
        XCTAssertEqual(mac.rpcs, 0)

        // No such route (an older Biny): the phone makes the tab itself.
        mac.answers = [(404, .object(["error": .string("Route not found")]))]
        _ = try? await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: nil, worktree: false, prompt: "")
        XCTAssertGreaterThan(mac.rpcs, 0)
    }

    func testALinkThatStaysDownGivesUp() async throws {
        AgentsModel.launchRelinkFor = .milliseconds(30)
        let mac = LaunchBackend()
        let (model, ws) = try model(mac)
        do {
            _ = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .claude, worktree: false, prompt: "Hi")
            XCTFail("expected the lost link")
        } catch let e as URLError {
            XCTAssertEqual(e.code, .networkConnectionLost)
        }
        XCTAssertGreaterThan(mac.bodies.count, 1)
    }

    private var heardModel: AgentsModel?
}
