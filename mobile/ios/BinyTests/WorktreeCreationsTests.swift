import XCTest
@testable import Biny

/// A new chat in a worktree: chat-capable agents open lazily until the first
/// message is sent and stream worktree + agent launch steps inline, while bare
/// terminals start right away. Failures stay on the page with recorded steps,
/// Try Again, and "Open without worktree".
@MainActor
final class WorktreeCreationsTests: XCTestCase {
    @MainActor private final class Log {
        var asked: [(worktree: Bool, prompt: String?)] = []
        var opened: [(pane: String, followUp: String?)] = []
        var failedAway: [String] = []
        var stepsPerAttempt: [[WorktreeStep]] = []
        /// The step callback of the latest try, to tell it more steps.
        var tell: ((WorktreeStep) -> Void)?
        /// What each try answers, in turn: a pane, or an error's message.
        var answers: [Result<(paneID: String, promptError: String?), AgentError>] = []
    }

    private final class FakeBackend: Backend, @unchecked Sendable {
        var mode = "ok"
        var onTabCreate: (@MainActor (String?) -> Void)?
        var startCalls = 0
        var promptCalls = 0
        var rpcs: [JSONValue] = []

        var displayName: String { "fake" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            guard path == "/api/herdr/rpc" else { return HTTPResponse(status: 404, headers: [:], body: Data()) }
            let json = body.flatMap(JSONValue.parse) ?? .null
            rpcs.append(json)
            let rpcMethod = json["method"]?.string
            let params = json["params"]
            let out: JSONValue
            switch rpcMethod {
            case "tab.create":
                let progress = params?["worktree"]?["progress"]?.string
                if let onTabCreate { await onTabCreate(progress) }
                if mode == "tab_fail" {
                    out = .object(["error": .object(["code": .string("worktree_failed"), "message": .string("branch exists")])])
                } else {
                    out = .object(["result": .object(["tab": .object(["tab_id": .string("t9")]), "root_pane": .object(["pane_id": .string("p9")])])])
                }
            case "agent.start":
                startCalls += 1
                if mode == "ok" && startCalls == 1 {
                    out = .object(["error": .object(["code": .string("invalid_state"), "message": .string("pane p9 is not an available shell")])])
                } else {
                    out = .object(["result": .object([:])])
                }
            case "agent.prompt":
                promptCalls += 1
                if mode == "blocked" {
                    out = .object(["error": .object(["code": .string("agent_blocked"), "message": .string("trust this folder?")])])
                } else if mode == "ok" && promptCalls == 1 {
                    out = .object(["error": .object(["code": .string("agent_not_ready"), "message": .string("warming up")])])
                } else if mode == "ok" && promptCalls == 2 {
                    out = .object(["error": .object(["code": .string("unavailable"), "message": .string("terminal is still starting")])])
                } else {
                    out = .object(["result": .object([:])])
                }
            default:
                out = .object(["result": .object([:])])
            }
            return HTTPResponse(status: 200, headers: [:], body: out.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    override func tearDown() {
        AgentsModel.startRetry = .milliseconds(500)
        AgentsModel.promptSettle = .seconds(30)
        AgentsModel.promptRetry = .milliseconds(500)
        super.tearDown()
    }

    private func begin(_ s: WorktreeCreations, _ log: Log, base: String = "", agentName: String? = nil, lazy: Bool = false) -> String {
        let route = s.begin(
            title: "biny",
            agentName: agentName,
            base: base,
            lazy: lazy,
            make: { wt, prompt, onStep in
                log.asked.append((wt, prompt))
                log.tell = onStep
                if !log.stepsPerAttempt.isEmpty {
                    for st in log.stepsPerAttempt.removeFirst() { onStep(st) }
                }
                try await Task.sleep(for: .milliseconds(20))
                return try log.answers.removeFirst().get()
            },
            open: { log.opened.append(($0, $1)) },
            failedAway: { log.failedAway.append($0) }
        )
        XCTAssertTrue(route.hasPrefix(AgentRoute.creatingPrefix))
        XCTAssertTrue(AgentRoute.isAgentPage(route))
        return String(route.dropFirst(AgentRoute.creatingPrefix.count))
    }

    private func settle(_ c: WorktreeCreation) async {
        for _ in 0..<500 where c.busy { try? await Task.sleep(for: .milliseconds(5)) }
    }

    func testLazyCreationWaitsForFirstMessageAndCarriesFollowUpDraft() async {
        let s = WorktreeCreations(), log = Log()
        log.stepsPerAttempt = [[WorktreeStep(step: "repo", detail: "biny"), WorktreeStep(step: "fetch", detail: "origin")]]
        log.answers = [.success(("@mac/p9", nil))]
        let id = begin(s, log, base: "develop", agentName: "Claude", lazy: true)
        let c = try! XCTUnwrap(s.items[id])
        XCTAssertFalse(c.busy)
        XCTAssertTrue(log.asked.isEmpty)
        XCTAssertNil(s.submit(c, text: "   "))

        c.draft = "Fix flaky test"
        let task = s.submit(c)
        XCTAssertNotNil(task)
        XCTAssertTrue(c.busy)
        XCTAssertEqual(c.pendingPrompt, "Fix flaky test")
        XCTAssertEqual(c.draft, "")
        c.draft = "Also check CI"
        await task?.value
        XCTAssertEqual(log.asked.map(\.worktree), [true])
        XCTAssertEqual(log.asked.map(\.prompt), ["Fix flaky test"])
        XCTAssertEqual(c.steps.map(\.step.step), ["repo", "fetch"])
        XCTAssertEqual(log.opened.count, 1)
        XCTAssertEqual(log.opened[0].pane, "@mac/p9")
        XCTAssertEqual(log.opened[0].followUp, "Also check CI")
        XCTAssertNil(s.items[id])
        XCTAssertTrue(AgentKind.claude.hasChat)
        XCTAssertFalse(AgentKind.amp.hasChat)
    }

    func testNewAgentTabAndPromptStreamsStepsRetriesAndPreservesPaneOnBlocked() async throws {
        AgentsModel.startRetry = .milliseconds(5)
        AgentsModel.promptRetry = .milliseconds(5)
        AgentsModel.promptSettle = .milliseconds(200)
        let mac = FakeBackend()
        let model = AgentsModel(backend: mac)
        let rawSnap: JSONValue = .object([
            "workspaces": .array([.object(["workspace_id": .string("w1"), "label": .string("app"), "tab_count": .number(1), "git_repo": .bool(true), "worktree_setting": .object(["on": .bool(true), "base": .string("develop")])])]),
            "tabs": .array([.object(["tab_id": .string("t9"), "workspace_id": .string("w1"), "label": .string("9")])]),
            "panes": .array([.object(["pane_id": .string("p9"), "workspace_id": .string("w1"), "tab_id": .string("t9")])]),
        ])
        model.apply(.object(["type": .string("snapshot"), "snapshot": rawSnap]))
        let ws = try XCTUnwrap(model.snapshot.workspace("w1"))

        mac.onTabCreate = { [weak model] id in
            XCTAssertTrue(id?.hasPrefix("wt-") == true)
            model?.apply(.object(["type": .string("worktree_progress"), "id": .string("other"), "step": .string("repo"), "detail": .string("ignored")]))
            model?.apply(.object(["type": .string("worktree_progress"), "id": .string(id ?? ""), "step": .string("fetch"), "detail": .string("origin")]))
            model?.apply(.object(["type": .string("worktree_progress"), "id": .string(id ?? ""), "step": .string("open"), "detail": .string("calm-fox")]))
        }
        var heard: [WorktreeStep] = []
        let scope = "wt-test-\(UUID().uuidString)"
        let out = try await model.newAgentTabAndPrompt(in: ws, cwd: "/r/app", agent: .claude, worktree: true, prompt: "Fix the build", macScope: scope) {
            heard.append($0)
        }
        XCTAssertEqual(out?.paneID, "p9")
        XCTAssertNil(out?.promptError)
        XCTAssertEqual(heard, [
            WorktreeStep(step: "fetch", detail: "origin"),
            WorktreeStep(step: "open", detail: "calm-fox"),
            WorktreeStep(step: "agent", detail: "Claude"),
            WorktreeStep(step: "send", detail: ""),
        ])
        XCTAssertEqual(mac.startCalls, 2)
        XCTAssertEqual(mac.promptCalls, 3)
        let startedName = mac.rpcs.last { $0["method"]?.string == "agent.start" }?["params"]?["name"]?.string
        let promptParams = mac.rpcs.last { $0["method"]?.string == "agent.prompt" }?["params"]
        XCTAssertTrue(startedName?.hasPrefix("claude-") == true)
        XCTAssertEqual(promptParams?["target"]?.string, startedName)
        XCTAssertEqual(promptParams?["text"]?.string, "Fix the build")
        XCTAssertEqual(model.chatModel(for: "p9").sending.compactMap(\.text), ["Fix the build"])

        // Post-tab.create failure returns the created pane id and saves the draft.
        mac.mode = "blocked"
        mac.onTabCreate = nil
        let blocked = try await model.newAgentTabAndPrompt(in: ws, cwd: "/r/app", agent: .claude, worktree: true, prompt: "Hello", macScope: scope)
        XCTAssertEqual(blocked?.paneID, "p9")
        XCTAssertEqual(blocked?.promptError, "trust this folder?")
        XCTAssertEqual(model.startFailures["p9"], "trust this folder?")
        XCTAssertTrue(AgentComposerDrafts.hasDraft(forScopedPane: HerdrScope.scoped("p9", scope)))
        AgentComposerDrafts.saveText("p9", "", mac: scope)

        // Without worktree emits open before agent and send.
        mac.mode = "plain"
        heard = []
        let plain = try await model.newAgentTabAndPrompt(in: ws, cwd: "/r/app", agent: .claude, worktree: false, prompt: "Hi", macScope: scope) {
            heard.append($0)
        }
        XCTAssertEqual(plain?.paneID, "p9")
        XCTAssertNil(plain?.promptError)
        XCTAssertEqual(heard, [
            WorktreeStep(step: "open", detail: ""),
            WorktreeStep(step: "agent", detail: "Claude"),
            WorktreeStep(step: "send", detail: ""),
        ])

        // Worktree failure throws without invoking agent.start.
        mac.mode = "tab_fail"
        let startsBefore = mac.startCalls
        do {
            _ = try await model.newAgentTabAndPrompt(in: ws, cwd: "/r/app", agent: .claude, worktree: true, prompt: "Hi", macScope: scope)
            XCTFail("expected AgentError")
        } catch let e as AgentError {
            XCTAssertEqual(e.message, "branch exists")
        }
        XCTAssertEqual(mac.startCalls, startsBefore)
    }

    func testTheChatTakesThePageOnceMade() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.success(("@mac/p9", nil))]
        let id = begin(s, log, base: "develop")
        let c = try! XCTUnwrap(s.items[id])
        XCTAssertTrue(c.busy)
        XCTAssertEqual(c.base, "develop")
        await settle(c)
        XCTAssertEqual(log.asked.map(\.worktree), [true])
        XCTAssertEqual(log.opened.map(\.pane), ["@mac/p9"])
        XCTAssertNil(s.items[id])
    }

    func testAFailureKeepsStepsAndTryAgainClearsAndRetriesIt() async {
        let s = WorktreeCreations(), log = Log()
        log.stepsPerAttempt = [[WorktreeStep(step: "repo", detail: "biny")], []]
        log.answers = [.failure(AgentError(message: "fatal: a branch named 'x' already exists")), .success(("p10", nil))]
        let id = begin(s, log, agentName: "Claude", lazy: true)
        let c = try! XCTUnwrap(s.items[id])
        await s.submit(c, text: "Ship it")?.value
        XCTAssertEqual(c.error, "fatal: a branch named 'x' already exists")
        XCTAssertEqual(c.steps.map(\.step.step), ["repo"])
        XCTAssertTrue(log.opened.isEmpty)
        XCTAssertNotNil(s.items[id])

        await s.run(c, worktree: true)?.value
        XCTAssertEqual(log.asked.map(\.worktree), [true, true])
        XCTAssertEqual(log.asked.map(\.prompt), ["Ship it", "Ship it"])
        XCTAssertNil(c.error)
        XCTAssertTrue(c.steps.isEmpty)
        XCTAssertEqual(log.opened.map(\.pane), ["p10"])
        XCTAssertNil(s.items[id])
    }

    func testThePageLogsTheStepsOfThisTryOnly() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.failure(AgentError(message: "fatal: no remote")), .success(("p14", nil))]
        log.stepsPerAttempt = [[WorktreeStep(step: "repo", detail: "biny"), WorktreeStep(step: "someday", detail: "x"),
                                WorktreeStep(step: "fetch", detail: "origin")]]
        let id = begin(s, log)
        let c = try! XCTUnwrap(s.items[id])
        for _ in 0..<200 where log.tell == nil { try? await Task.sleep(for: .milliseconds(1)) }
        XCTAssertEqual(c.steps.map(\.step.step), ["repo", "fetch"], "a step this app doesn't know is left out")
        XCTAssertTrue(c.steps.last?.step.text?.contains("origin") == true, "the remote in the line, in either language")
        for i in 0..<30 { log.tell?(WorktreeStep(step: "dir", detail: "~/x\(i)")) }
        XCTAssertEqual(c.steps.count, 16, "kept bounded")
        await settle(c)
        log.tell?(WorktreeStep(step: "open", detail: "late"))
        XCTAssertEqual(c.steps.count, 16, "nothing after the try")

        let again = s.run(c, worktree: true)
        XCTAssertTrue(c.steps.isEmpty, "a new try starts a new log")
        await again?.value
    }

    func testOpenWithoutWorktreeAsksForNone() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.failure(AgentError(message: "no free name")), .success(("p11", nil))]
        let id = begin(s, log)
        let c = try! XCTUnwrap(s.items[id])
        await settle(c)
        await s.run(c, worktree: false)?.value
        XCTAssertEqual(log.asked.map(\.worktree), [true, false])
        XCTAssertEqual(log.opened.map(\.pane), ["p11"])
    }

    func testOneRunAtATime() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.success(("p12", nil))]
        let id = begin(s, log)
        let c = try! XCTUnwrap(s.items[id])
        XCTAssertNil(s.run(c, worktree: false))
        await settle(c)
        XCTAssertEqual(log.asked.map(\.worktree), [true])
    }

    func testAFailureAfterThePageWasLeftIsToldAsAFailedStart() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.failure(AgentError(message: "no free name"))]
        let id = begin(s, log)
        let c = try! XCTUnwrap(s.items[id])
        s.left(c)
        XCTAssertNotNil(s.items[id], "still running: kept until it ends")
        await settle(c)
        XCTAssertEqual(log.failedAway, ["no free name"])
        XCTAssertNil(s.items[id])
    }

    func testMadeAfterThePageWasLeftOpensNothing() async {
        let s = WorktreeCreations(), log = Log()
        log.answers = [.success(("p13", nil))]
        let id = begin(s, log)
        let c = try! XCTUnwrap(s.items[id])
        s.left(c)
        await settle(c)
        XCTAssertTrue(log.opened.isEmpty)
        XCTAssertNil(s.items[id])
    }

    func testLazyAttachmentsGateSendQuotePathsAndReportUploadFailure() async {
        let s = WorktreeCreations()
        var gate: CheckedContinuation<String, Error>?
        var sent: [(worktree: Bool, prompt: String?)] = []
        var opened: [(String, String?)] = []
        let route = s.begin(
            title: "biny",
            agentName: "Claude",
            base: "",
            lazy: true,
            make: { wt, prompt, _ in
                sent.append((wt, prompt))
                return ("p20", nil)
            },
            open: { opened.append(($0, $1)) },
            failedAway: { _ in },
            uploadData: { _, _, name in
                if name == "bad.bin" { throw AgentError(message: "too large") }
                return try await withCheckedThrowingContinuation { gate = $0 }
            }
        )
        let id = String(route.dropFirst(AgentRoute.creatingPrefix.count))
        let c = try! XCTUnwrap(s.items[id])
        XCTAssertTrue(c.canUpload)

        let up = Task { await s.upload(c, thumbnail: nil, data: Data([1, 2, 3]), mimeType: "application/pdf", name: "my spec.pdf") }
        for _ in 0..<100 where gate == nil { await Task.yield() }
        XCTAssertEqual(c.attachments.count, 1)
        XCTAssertFalse(c.canSend, "cannot send while an upload is in flight")
        XCTAssertNil(s.submit(c, text: "Review this"))

        gate?.resume(returning: "/tmp/my spec.pdf")
        await up.value
        XCTAssertTrue(c.canSend)

        await s.upload(c, thumbnail: nil, data: Data([4]), mimeType: "application/octet-stream", name: "bad.bin")
        XCTAssertEqual(c.attachments.count, 1)
        XCTAssertEqual(c.uploadError, "too large")

        await s.submit(c, text: "Review this")?.value
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0].worktree, true)
        XCTAssertEqual(sent[0].prompt, "\"/tmp/my spec.pdf\" Review this")
        XCTAssertEqual(c.pendingText, "Review this")
        XCTAssertEqual(c.pendingFileNames, ["my spec.pdf"])
        XCTAssertTrue(c.attachments.isEmpty)
        XCTAssertNil(c.uploadError)
        XCTAssertEqual(opened.first?.0, "p20")
    }
}
