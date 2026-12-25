import XCTest
@testable import Biny

/// A new agent chat's model and thinking level (AgentLaunch.swift): GET
/// /api/herdr/models read whole, the arguments the picks add to
/// `agent.start`, and what is remembered per agent.
@MainActor
final class AgentLaunchTests: XCTestCase {
    /// The simulator may run in another language.
    private func L(_ s: String.LocalizationValue) -> String { String(localized: s) }

    private func json(_ s: String) -> JSONValue { JSONValue.parse(Data(s.utf8))! }

    private var claude: JSONValue {
        json("""
        {"models":[{"id":"opus","label":"Opus"},{"id":"opusplan","label":"Opus Plan Mode"},{"id":"opus[1m]","label":"Opus (1M context)"},
                   {"id":"haiku","label":"Haiku","efforts":[]},{"id":"bad id"},{"id":"opus","label":"again"}],
         "efforts":["low","medium","high","xhigh","max"],
         "launch":{"model":["--model","{model}"],"effort":["--effort","{effort}"]}}
        """)
    }

    private var codex: JSONValue {
        json("""
        {"models":[{"id":"gpt-5.5-codex","label":"GPT-5.5 Codex","description":"Fast","efforts":["low","medium","high","ultra"],"defaultEffort":"medium"}],
         "efforts":["low","medium","high","xhigh"],
         "launch":{"model":["-m","{model}"],"effort":["-c","model_reasoning_effort={effort}"]}}
        """)
    }

    private func defaults() -> UserDefaults {
        let name = "AgentLaunchTests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    func testReadsModelsLevelsAndTemplates() {
        let l = AgentLaunch(claude)
        XCTAssertEqual(l.models.map(\.id), ["opus", "opusplan", "opus[1m]", "haiku"], "a model that isn't one word, and a repeat, are left out")
        XCTAssertEqual(l.model("opus[1m]")?.name, "Opus (1M context)")
        XCTAssertEqual(l.efforts, ["low", "medium", "high", "xhigh", "max"])
        XCTAssertTrue(l.canPick)
        XCTAssertEqual(l.efforts(for: nil), l.efforts, "the default model takes the agent's levels")
        XCTAssertEqual(l.efforts(for: "opus"), l.efforts)
        XCTAssertEqual(l.efforts(for: "haiku"), [], "efforts: [] is a model that doesn't think")
        XCTAssertEqual(l.efforts(for: "typed-model"), l.efforts)

        let c = AgentLaunch(codex)
        let m = c.model("gpt-5.5-codex")
        XCTAssertEqual(m?.description, "Fast")
        XCTAssertEqual(m?.defaultEffort, "medium")
        XCTAssertEqual(c.efforts(for: "gpt-5.5-codex"), ["low", "medium", "high", "ultra"], "a model's own levels override the agent's")
    }

    func testAnOldHostOrAnAgentWithoutFlagsOffersNoPickers() {
        let old = AgentLaunch(json(#"{"models":[{"id":"opus"},{"id":"sonnet"}]}"#))
        XCTAssertEqual(old.models.count, 2)
        XCTAssertFalse(old.canPick)
        XCTAssertEqual(old.args(model: "opus", effort: "high"), [])
        XCTAssertEqual(old.efforts(for: nil), [])

        let opencode = AgentLaunch(json(#"{"models":[],"efforts":[]}"#))
        XCTAssertFalse(opencode.canPick)

        // A template without its placeholder can't carry a pick.
        let broken = AgentLaunch(json(#"{"models":[],"efforts":["low"],"launch":{"model":["--model"],"effort":["--effort","{effort}"]}}"#))
        XCTAssertFalse(broken.canPickModel)
        XCTAssertTrue(broken.canPick)
        XCTAssertEqual(broken.args(model: "x", effort: "low"), ["--effort", "low"])
    }

    func testArgsSubstituteAndValidate() {
        let l = AgentLaunch(claude)
        XCTAssertEqual(l.args(model: nil, effort: nil), [])
        XCTAssertEqual(l.args(model: "opus[1m]", effort: "max"), ["--model", "opus[1m]", "--effort", "max"])
        XCTAssertEqual(l.args(model: "haiku", effort: "high"), ["--model", "haiku"], "a level the model doesn't take is left out")
        XCTAssertEqual(l.args(model: nil, effort: "ultra"), [], "a level the agent doesn't take is left out")
        XCTAssertEqual(l.args(model: "two words", effort: nil), [])
        XCTAssertEqual(l.args(model: "bell\u{7}", effort: nil), [])
        XCTAssertEqual(l.args(model: "glm-4.6", effort: nil), ["--model", "glm-4.6"], "a typed model goes as is")

        let c = AgentLaunch(codex)
        XCTAssertEqual(c.args(model: "gpt-5.5-codex", effort: "ultra"), ["-m", "gpt-5.5-codex", "-c", "model_reasoning_effort=ultra"])
        XCTAssertEqual(c.args(model: nil, effort: "xhigh"), ["-c", "model_reasoning_effort=xhigh"])
    }

    func testSectionsKeepTheHostsOrderUngroupedFirst() {
        let l = AgentLaunch(json("""
        {"models":[{"id":"a/x","group":"anthropic"},{"id":"o/y","group":"openai"},{"id":"plain"},{"id":"a/z","group":"anthropic"}],
         "efforts":[],"launch":{"model":["--model","{model}"]}}
        """))
        let s = l.sections
        XCTAssertEqual(s.map(\.group), [nil, "anthropic", "openai"])
        XCTAssertEqual(s[1].models.map(\.id), ["a/x", "a/z"])
        XCTAssertTrue(AgentLaunch.matches(l.models[0], "ANTHRO"))
        XCTAssertFalse(AgentLaunch.matches(l.models[1], "anthro"))
        XCTAssertEqual(AgentLaunch.effortName("someday"), "Someday")
    }

    func testTheLastPickIsRememberedPerAgentAndOnlyWhatTheHostTakesIsApplied() {
        let d = defaults()
        let l = AgentLaunch(claude)
        AgentLaunchPick(model: "opusplan", effort: "max").save("claude", in: d)
        XCTAssertEqual(AgentLaunchPick.saved("claude", in: d), AgentLaunchPick(model: "opusplan", effort: "max"))
        XCTAssertEqual(AgentLaunchPick.saved("codex", in: d), AgentLaunchPick(), "per agent")
        XCTAssertEqual(AgentLaunchPick.saved("claude", in: d).applied(to: l), AgentLaunchPick(model: "opusplan", effort: "max"))

        // A model the host no longer lists is dropped; a typed one is kept.
        XCTAssertEqual(AgentLaunchPick(model: "gone", effort: "high").applied(to: l), AgentLaunchPick(model: nil, effort: "high"))
        XCTAssertEqual(AgentLaunchPick(model: "glm-4.6", effort: "high", custom: true).applied(to: l), AgentLaunchPick(model: "glm-4.6", effort: "high", custom: true))
        // A level the model doesn't take is dropped.
        XCTAssertEqual(AgentLaunchPick(model: "haiku", effort: "high").applied(to: l), AgentLaunchPick(model: "haiku", effort: nil))
        // A host that can't start on a pick keeps nothing.
        XCTAssertEqual(AgentLaunchPick(model: "opus", effort: "high").applied(to: AgentLaunch(json(#"{"models":[{"id":"opus"}]}"#))), AgentLaunchPick())

        AgentLaunchPick().save("claude", in: d)
        XCTAssertNil(d.data(forKey: AgentLaunchPick.key("claude")), "the defaults leave nothing behind")
    }

    func testPickerAppliesTheRememberedPickAndSavesNewOnes() {
        let d = defaults()
        AgentLaunchPick(model: "opus", effort: "xhigh").save("claude", in: d)
        let p = AgentLaunchPicker(agent: .claude, defaults: d, launch: AgentLaunch(claude))
        XCTAssertTrue(p.shown)
        XCTAssertEqual(p.modelName, "Opus")
        XCTAssertEqual(p.args, ["--model", "opus", "--effort", "xhigh"])

        p.choose(model: "haiku")
        XCTAssertEqual(p.pick, AgentLaunchPick(model: "haiku", effort: nil), "haiku takes no level")
        XCTAssertTrue(p.efforts.isEmpty)
        XCTAssertEqual(p.args, ["--model", "haiku"])

        p.choose(model: nil)
        p.choose(effort: "low")
        p.choose(effort: "ultra")
        XCTAssertEqual(p.pick.effort, nil, "a level the model doesn't take can't be picked")
        p.choose(effort: "high")
        XCTAssertEqual(p.args, ["--effort", "high"])

        p.choose(model: "my-proxy-model", custom: true)
        XCTAssertEqual(AgentLaunchPick.saved("claude", in: d), AgentLaunchPick(model: "my-proxy-model", effort: "high", custom: true))
        let again = AgentLaunchPicker(agent: .claude, defaults: d, launch: AgentLaunch(claude))
        XCTAssertEqual(again.modelName, "my-proxy-model")
        XCTAssertEqual(again.args, ["--model", "my-proxy-model", "--effort", "high"])
    }

    func testPickerLoadsOnceAndShowsNothingWithoutLaunch() async {
        var asked = 0
        let p = AgentLaunchPicker(agent: .grok, defaults: defaults()) {
            asked += 1
            return AgentLaunch(self.json(#"{"models":[{"id":"grok-4"}]}"#))
        }
        XCTAssertFalse(p.shown)
        p.start()
        p.start()
        for _ in 0..<200 where p.launch == nil { try? await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(asked, 1)
        XCTAssertNotNil(p.launch)
        XCTAssertFalse(p.shown, "an old host: no launch, no pickers")
        XCTAssertEqual(p.args, [])
    }

    func testReadsWhatTheAgentStartsOn() {
        let l = AgentLaunch(json(#"{"models":[{"id":"opus","label":"Opus"}],"efforts":["low","high"],"launch":{"model":["--model","{model}"],"effort":["--effort","{effort}"]},"current":{"model":" opus ","effort":"HIGH"}}"#))
        XCTAssertEqual(l.current, AgentLaunch.Current(model: "opus", effort: "high"))
        XCTAssertEqual(AgentLaunch(json(#"{"models":[],"current":{"effort":"low"}}"#)).current, AgentLaunch.Current(model: nil, effort: "low"))
        XCTAssertEqual(AgentLaunch(json(#"{"models":[],"current":{"model":"","effort":7}}"#)).current, AgentLaunch.Current())
        XCTAssertNil(AgentLaunch(json(#"{"models":[]}"#)).current, "an older Mac says nothing")
        XCTAssertNil(AgentLaunch(json(#"{"models":[],"current":"opus"}"#)).current)
        XCTAssertEqual(l.name(of: "OPUS"), "Opus", "listed, its case aside")
        XCTAssertEqual(l.name(of: "claude-opus-5-5"), "Opus 5.5")
        XCTAssertEqual(l.name(of: "glm-4.6"), "glm-4.6")

        // A non-thinking default model hides the thinking levels and drops --thinking.
        let pi = AgentLaunch(json(#"{"models":[{"id":"magpie/auto/gemini-4-neon","label":"auto/gemini-4-neon","group":"magpie"},{"id":"magpie/orch","label":"orch","group":"magpie","efforts":[]}],"efforts":["off","low","xhigh"],"launch":{"model":["--model","{model}"],"effort":["--thinking","{effort}"]},"current":{"model":"magpie/orch","effort":"xhigh"}}"#))
        XCTAssertEqual(pi.efforts(for: nil), [])
        XCTAssertEqual(pi.args(model: nil, effort: "xhigh"), [])
        XCTAssertEqual(pi.efforts(for: "magpie/auto/gemini-4-neon"), ["off", "low", "xhigh"])
    }

    func testTheMenuNamesWhatTheAgentStartsOnInsteadOfDefault() {
        var l = AgentLaunch(claude)
        l.current = .init(model: "opus", effort: "high")
        let p = AgentLaunchPicker(agent: .claude, defaults: defaults(), launch: l)
        XCTAssertEqual(p.modelName, "Opus")
        XCTAssertEqual(p.effortName, L("High"))
        XCTAssertEqual(p.state.defaultModelRow, String(localized: "Default · \("Opus")"))
        XCTAssertEqual(p.state.defaultEffortRow, String(localized: "Default · \(L("High"))"))
        XCTAssertFalse(p.state.modelSet, "the agent's own default stays quiet")
        XCTAssertEqual(p.state.model, "opus", "the model menu checks what runs, not a Default row")
        XCTAssertEqual(p.state.effort, "high")
        XCTAssertFalse(p.state.offersDefault)
        XCTAssertNil(p.state.unlisted)
        XCTAssertEqual(p.args, [], "still no flags")

        p.choose(model: "opusplan")
        XCTAssertEqual(p.modelName, "Opus Plan Mode")
        XCTAssertEqual(p.effortName, L("High"), "the config's level holds for a picked model")
        XCTAssertEqual(p.state.model, "opusplan")
        XCTAssertTrue(p.state.modelSet)
        p.choose(effort: "low")
        XCTAssertEqual(p.effortName, L("Low"))

        // Picking what runs anyway is no pick: no flag.
        p.choose(model: "opus")
        XCTAssertNil(p.pick.model)
        XCTAssertEqual(p.state.model, "opus")
        p.choose(effort: "high")
        XCTAssertNil(p.pick.effort)
        XCTAssertEqual(p.args, [])
        p.choose(effort: "low")

        p.choose(model: "glm-4.6", custom: true)
        XCTAssertNil(p.state.model)
        XCTAssertEqual(p.state.unlisted, "glm-4.6", "a typed model shows checked over the list")

        // A model the config names that the list doesn't, by its name.
        var other = AgentLaunch(claude)
        other.current = .init(model: "claude-opus-5-5")
        let q = AgentLaunchPicker(agent: .claude, defaults: defaults(), launch: other)
        XCTAssertEqual(q.modelName, "Opus 5.5")
        XCTAssertEqual(q.state.unlisted, "claude-opus-5-5", "checked over the list")
        XCTAssertFalse(q.state.offersDefault)
        XCTAssertEqual(q.effortName, L("Default"), "no level known")
        XCTAssertEqual(q.state.defaultEffortRow, L("Default"))
    }

    func testALevelFallsBackToTheModelsOwnDefault() {
        var c = AgentLaunch(codex)
        c.current = .init(model: "gpt-5.5-codex")
        let p = AgentLaunchPicker(agent: .codex, defaults: defaults(), launch: c)
        XCTAssertEqual(p.modelName, "GPT-5.5 Codex")
        XCTAssertEqual(p.effortName, L("Medium"))
        XCTAssertEqual(p.state.defaultEffortRow, String(localized: "Default · \(L("Medium"))"))
        XCTAssertEqual(p.state.effort, p.efforts.contains("medium") ? "medium" : nil)

        // Nothing known at all: Default, as before.
        let bare = AgentLaunchPicker(agent: .codex, defaults: defaults(), launch: AgentLaunch(codex))
        XCTAssertEqual(bare.modelName, L("Default"))
        XCTAssertEqual(bare.effortName, L("Default"))
        XCTAssertEqual(bare.state.defaultModelRow, L("Default"))
        XCTAssertTrue(bare.state.offersDefault, "only an old computer keeps the Default row")

        // Configured effort unsupported by the resolved model falls back to that model's defaultEffort (e.g. Grok max on grok-4.7).
        let grok = AgentLaunch(json(#"""
        {"models":[{"id":"grok-4.7","label":"Grok 4.7","efforts":["low","medium","high","xhigh"],"defaultEffort":"high"}],
         "efforts":["low","medium","high","xhigh"],
         "launch":{"model":["-m","{model}"],"effort":["--reasoning-effort","{effort}"]},
         "current":{"model":"grok-4.7","effort":"max"}}
        """#))
        let gp = AgentLaunchPicker(agent: .grok, defaults: defaults(), launch: grok)
        XCTAssertEqual(gp.modelName, "Grok 4.7")
        XCTAssertEqual(gp.effortName, L("High"))
        XCTAssertEqual(gp.state.effort, "high")

        // agy: collapses per-level entries into model families so new chat shows "Gemini 4 Neon" + "Extra high" and never emits conflicting --model/--effort.
        let agy = AgentLaunch(json(#"""
        {"models":[
            {"id":"gemini-4-neon-high","label":"Gemini 4 Neon (High)"},
            {"id":"gemini-4-neon-xhigh","label":"Gemini 4 Neon (XHigh)"},
            {"id":"gemini-4-neon-low","label":"Gemini 4 Neon (Low)"},
            {"id":"gemini-pro-orchestrator-neon","label":"Orchestrator (Neon)"},
            {"id":"claude-opus-5-5-low","label":"Claude Opus 5.5 (Low)"},
            {"id":"claude-opus-5-5-medium","label":"Claude Opus 5.5 (Medium)"}
        ],
         "efforts":["low","medium","high","xhigh","max"],
         "launch":{"model":["--model","{model}"],"effort":["--effort","{effort}"]},
         "current":{"model":"gemini-4-neon-xhigh","effort":"xhigh"}}
        """#))
        let ap = AgentLaunchPicker(agent: .agy, defaults: defaults(), launch: agy)
        XCTAssertEqual(ap.modelName, "Gemini 4 Neon")
        XCTAssertEqual(ap.effortName, L("Extra high"))
        XCTAssertEqual(ap.state.model, "gemini-4-neon")
        XCTAssertEqual(ap.efforts, ["low", "high", "xhigh"])
        ap.choose(model: "claude-opus-5-5")
        XCTAssertEqual(ap.effortName, L("Medium"))
        XCTAssertEqual(ap.args, ["--model", "claude-opus-5-5"])
        ap.choose(effort: "low")
        XCTAssertEqual(ap.args, ["--model", "claude-opus-5-5", "--effort", "low"])
        ap.choose(model: "gemini-pro-orchestrator-neon")
        XCTAssertEqual(ap.efforts, [])
        XCTAssertEqual(ap.args, ["--model", "gemini-pro-orchestrator-neon"])

        // Cold loading preview with display-only current model (spaces, empty catalog) still names the real model and effort, never "Default".
        let agyCold = AgentLaunch(json(#"""
        {"models":[],
         "efforts":["low","medium","high","xhigh","max"],
         "launch":{"model":["--model","{model}"],"effort":["--effort","{effort}"]},
         "current":{"model":"Gemini 4 Neon","effort":"xhigh"},
         "loading":true}
        """#))
        XCTAssertTrue(agyCold.loading)
        let apCold = AgentLaunchPicker(agent: .agy, defaults: defaults(), launch: agyCold)
        XCTAssertEqual(apCold.modelName, "Gemini 4 Neon")
        XCTAssertEqual(apCold.effortName, L("Extra high"))
        XCTAssertEqual(apCold.state.unlisted, "Gemini 4 Neon")
        XCTAssertFalse(apCold.state.offersDefault)
        XCTAssertEqual(apCold.args, [])
    }

    func testTypedCommandQuotesWhatTheShellWouldRead() {
        XCTAssertEqual(AgentsModel.typedCommand(.claude, args: []), "claude")
        XCTAssertEqual(AgentsModel.typedCommand(.claude, args: ["--model", "opus[1m]", "--effort", "max"]), "claude --model 'opus[1m]' --effort max")
        XCTAssertEqual(AgentsModel.typedCommand(.codex, args: ["-c", "model_reasoning_effort=high"]), "codex -c model_reasoning_effort=high")
        XCTAssertEqual(AgentsModel.typedCommand(.pi, args: ["--model", "it's"]), "pi --model 'it'\\''s'")
    }

    private final class ModelsBackend: Backend, @unchecked Sendable {
        var answer: String
        var gets = 0
        var paths: [String] = []
        var rpcs: [JSONValue] = []
        init(_ answer: String) { self.answer = answer }
        var displayName: String { "fake" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if path.hasPrefix("/api/herdr/models") {
                gets += 1
                paths.append(path)
                return HTTPResponse(status: 200, headers: [:], body: Data(answer.utf8))
            }
            if path == "/api/herdr/rpc" {
                let json = body.flatMap(JSONValue.parse) ?? .null
                rpcs.append(json)
                switch json["method"]?.string {
                case "tab.create":
                    return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["result": .object(["tab": .object(["tab_id": .string("t9")]), "root_pane": .object(["pane_id": .string("p9")])])]).encoded())
                default:
                    return HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["result": .object([:])]).encoded())
                }
            }
            return HTTPResponse(status: 404, headers: [:], body: Data())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    func testTheComputerIsAskedOnceAndThePicksReachAgentStart() async throws {
        AgentsModel.startRetry = .milliseconds(5)
        AgentsModel.promptRetry = .milliseconds(5)
        AgentsModel.promptSettle = .milliseconds(200)
        defer {
            AgentsModel.startRetry = .milliseconds(500)
            AgentsModel.promptSettle = .seconds(30)
            AgentsModel.promptRetry = .milliseconds(500)
        }
        let mac = ModelsBackend(#"{"models":[{"id":"gpt-5.5-codex"}],"efforts":["low","high"],"launch":{"model":["-m","{model}"],"effort":["-c","model_reasoning_effort={effort}"]}}"#)
        let model = AgentsModel(backend: mac)
        let launch = await model.launchOptions(.codex)
        _ = await model.launchOptions(.codex)
        XCTAssertEqual(mac.gets, 1, "kept a few minutes")
        XCTAssertEqual(mac.paths, ["/api/herdr/models?agent=codex"])
        // In a folder, the project's settings count: asked, and kept, per folder.
        _ = await model.launchOptions(.codex, cwd: "/Users/me/a+b c")
        _ = await model.launchOptions(.codex, cwd: "/Users/me/a+b c")
        _ = await model.launchOptions(.codex, cwd: "relative")
        XCTAssertEqual(mac.paths, ["/api/herdr/models?agent=codex", "/api/herdr/models?agent=codex&cwd=/Users/me/a%2Bb%20c"])
        let args = try XCTUnwrap(launch).args(model: "gpt-5.5-codex", effort: "high")

        model.apply(.object(["type": .string("snapshot"), "snapshot": .object([
            "workspaces": .array([.object(["workspace_id": .string("w1"), "label": .string("app"), "tab_count": .number(1)])]),
            "tabs": .array([.object(["tab_id": .string("t9"), "workspace_id": .string("w1"), "label": .string("9")])]),
            "panes": .array([.object(["pane_id": .string("p9"), "workspace_id": .string("w1"), "tab_id": .string("t9")])]),
        ])]))
        let ws = try XCTUnwrap(model.snapshot.workspace("w1"))
        let scope = "launch-test-\(UUID().uuidString)"
        _ = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .codex, worktree: false, prompt: "Hi", args: args, macScope: scope)
        let start = try XCTUnwrap(mac.rpcs.last { $0["method"]?.string == "agent.start" }?["params"])
        XCTAssertEqual(start["kind"]?.string, "codex")
        XCTAssertEqual(start["args"]?.array?.compactMap(\.string), ["-m", "gpt-5.5-codex", "-c", "model_reasoning_effort=high"])

        // No picks: no args key at all, as before.
        _ = try await model.newAgentTabAndPrompt(in: ws, cwd: nil, agent: .codex, worktree: false, prompt: "Hi", macScope: scope)
        let plain = try XCTUnwrap(mac.rpcs.last { $0["method"]?.string == "agent.start" }?["params"])
        XCTAssertNil(plain["args"])
        AgentComposerDrafts.saveText("p9", "", mac: scope)
    }

    func testANewChatOutsideAWorktreeWaitsForItsFirstMessageToo() async {
        let s = WorktreeCreations()
        var asked: [(Bool, String?)] = []
        var answers: [Result<(paneID: String, promptError: String?), AgentError>] = [.failure(AgentError(message: "no")), .success(("p1", nil))]
        let picker = AgentLaunchPicker(agent: .claude, defaults: defaults(), launch: AgentLaunch(claude))
        let route = s.begin(title: "app", agentName: "Claude", base: "", lazy: true, worktree: false, agent: .claude, picker: picker,
                            make: { wt, prompt, _ in
                                asked.append((wt, prompt))
                                return try answers.removeFirst().get()
                            },
                            open: { _, _ in },
                            failedAway: { _ in })
        let c = try! XCTUnwrap(s.items[String(route.dropFirst(AgentRoute.creatingPrefix.count))])
        XCTAssertFalse(c.inWorktree)
        XCTAssertFalse(c.worktree)
        XCTAssertTrue(c.picker === picker)
        XCTAssertTrue(asked.isEmpty)
        await s.submit(c, text: "Hello")?.value
        XCTAssertEqual(c.error, "no")
        await s.run(c, worktree: c.inWorktree)?.value
        XCTAssertEqual(asked.map(\.0), [false, false])
        XCTAssertEqual(asked.map(\.1), ["Hello", "Hello"])

        // A terminal (not lazy) has no picker, whatever it was handed.
        let t = s.begin(title: "app", base: "", lazy: false, picker: picker, make: { _, _, _ in ("p2", nil) }, open: { _, _ in }, failedAway: { _ in })
        XCTAssertNil(s.items[String(t.dropFirst(AgentRoute.creatingPrefix.count))]?.picker)
    }

    func testCodexAstraPersistentEffortLaunchAndModelPicker() {
        let astra = AgentLaunch(json("""
        {"models":[
            {"id":"gpt-6.3-astra","label":"GPT-6.3-Astra","efforts":["low","medium","high","xhigh","max","ultra","persistent"],"defaultEffort":"medium"},
            {"id":"gpt-6.2-astra","label":"GPT-6.2-Astra","efforts":["low","medium","high","xhigh","max","ultra"],"defaultEffort":"low"}
         ],
         "efforts":["low","medium","high","xhigh"],
         "launch":{"model":["-m","{model}"],"effort":["-c","model_reasoning_effort={effort}"]}}
        """))
        XCTAssertEqual(astra.efforts(for: "gpt-6.3-astra"), ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"])
        XCTAssertEqual(astra.args(model: "gpt-6.3-astra", effort: "persistent"), ["-m", "gpt-6.3-astra", "-c", "model_reasoning_effort=persistent"])
        XCTAssertEqual(astra.args(model: "gpt-6.2-astra", effort: "persistent"), ["-m", "gpt-6.2-astra"], "models without persistent omit the effort flag")
        XCTAssertEqual(AgentLaunch.effortName("persistent"), L("Persistent"))
        XCTAssertEqual(ModelPickerView.label("persistent"), L("Persistent"))
        XCTAssertEqual(ModelPickerView.label("ultra"), L("Ultra"))

        let astraModel = ModelInfo(json("""
        {"providerId":"codex","providerType":"acp","id":"gpt-6.3-astra","name":"GPT-6.3-Astra",
         "capabilities":{"reasoning":true,"reasoningLevels":["low","medium","high","xhigh","max","ultra","persistent"]}}
        """))!
        let plainModel = ModelInfo(json("""
        {"providerId":"openai","providerType":"openai","id":"gpt-5.4","name":"GPT-5.4",
         "capabilities":{"reasoning":true}}
        """))!
        XCTAssertEqual(ModelPickerView.levels(astraModel), ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"])
        XCTAssertFalse(ModelPickerView.levels(plainModel).contains("persistent"))
    }

    func testPerPanePermissionModeDecodingAndOverride() {
        let bypassPane = HerdrPane(json("""
        {"pane_id":"p1","workspace_id":"w1","tab_id":"t1","agent":"claude","permission_mode":"bypass"}
        """))!
        XCTAssertEqual(bypassPane.permissionMode, "bypass")
        XCTAssertTrue(bypassPane.supportsPermissionMode)
        XCTAssertTrue(bypassPane.canSetPermission)
        XCTAssertEqual(bypassPane.effectivePermissionMode, "bypass")

        let sleepingCodex = HerdrPane(json("""
        {"pane_id":"p2","workspace_id":"w1","tab_id":"t2","sleeping":true,"agent_session":{"agent":"codex","kind":"id","value":"s1"},"permission_mode":"ask"}
        """))!
        XCTAssertEqual(sleepingCodex.permissionMode, "ask")
        XCTAssertTrue(sleepingCodex.supportsPermissionMode)
        XCTAssertTrue(sleepingCodex.canSetPermission)
        XCTAssertEqual(sleepingCodex.effectivePermissionMode, "ask")

        let piPane = HerdrPane(json("""
        {"pane_id":"p3","workspace_id":"w1","tab_id":"t3","agent":"pi","permission_mode":"ask"}
        """))!
        XCTAssertTrue(piPane.supportsPermissionMode)
        XCTAssertTrue(piPane.canSetPermission)
        XCTAssertEqual(piPane.effectivePermissionMode, "ask")

        for agent in ["agy", "omp", "opencode", "grok", "devin", "amp", "gemini"] {
            let p = HerdrPane(json("""
            {"pane_id":"p-\(agent)","workspace_id":"w1","tab_id":"t3","agent":"\(agent)","permission_mode":"bypass"}
            """))!
            XCTAssertTrue(p.supportsPermissionMode, "\(agent) should support permission mode")
            XCTAssertTrue(p.canSetPermission, "\(agent) should allow setting permission")
            XCTAssertEqual(p.effectivePermissionMode, "bypass")
        }

        let shellPane = HerdrPane(json("""
        {"pane_id":"p4","workspace_id":"w1","tab_id":"t4"}
        """))!
        XCTAssertFalse(shellPane.supportsPermissionMode)
        XCTAssertFalse(shellPane.canSetPermission)
        XCTAssertNil(shellPane.effectivePermissionMode)

        let launch = AgentLaunch(json("""
        {"models":[{"id":"opus","label":"Opus"}],"efforts":["high"],"launch":{"model":["--model","{model}"]},"defaultPermissionMode":"bypass"}
        """))
        XCTAssertEqual(launch.defaultPermissionMode, "bypass")
        let picker = AgentLaunchPicker(agent: .pi, defaults: defaults(), launch: launch)
        XCTAssertTrue(picker.supportsPermissionMode)
        XCTAssertNil(picker.permissionMode)
        XCTAssertEqual(picker.effectivePermissionMode, "bypass")
        // Explicit "ask" overrides host default "bypass".
        picker.choose(permissionMode: "ask")
        XCTAssertEqual(picker.permissionMode, "ask")
        XCTAssertEqual(picker.effectivePermissionMode, "ask")
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: ["--model", "opus"], agent: .claude), ["--model", "opus", "--dangerously-skip-permissions"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("ask", to: ["--model", "opus"], agent: .claude), ["--model", "opus"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: ["--model", "m1"], agent: .agy), ["--model", "m1", "--dangerously-skip-permissions"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: ["--model", "opus"], agent: .pi), ["--model", "opus", "--approve"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: ["--model", "opus"], agent: .omp), ["--model", "opus", "--auto-approve"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("ask", to: ["--model", "opus"], agent: .omp), ["--approval-mode", "always-ask", "--model", "opus"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: [], agent: .opencode), ["--auto"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: [], agent: .grok), ["--always-approve"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: [], agent: .devin), ["--permission-mode", "dangerous"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("ask", to: [], agent: .devin), ["--permission-mode", "auto"])
        XCTAssertEqual(AgentLaunch.applyPermissionMode("bypass", to: [], agent: .amp), ["--dangerously-allow-all"])
    }

    func testPermissionModeIsRememberedPerAgentAndSurvivesModelChanges() {
        let d = defaults()
        let ompLaunch = AgentLaunch(json("""
        {"models":[{"id":"auto/gemini-4-neon","label":"Gemini 4 Neon"}],"efforts":["low","high"],"launch":{"model":["--model","{model}"],"effort":["--thinking","{effort}"]},"defaultPermissionMode":"ask"}
        """))
        let claudeLaunch = AgentLaunch(json("""
        {"models":[{"id":"opus","label":"Opus"}],"efforts":["high"],"launch":{"model":["--model","{model}"]},"defaultPermissionMode":"ask"}
        """))

        // Picking permission mode on a new chat persists it per agent.
        let p1 = AgentLaunchPicker(agent: .omp, defaults: d, launch: ompLaunch)
        XCTAssertNil(p1.permissionMode)
        XCTAssertEqual(p1.effectivePermissionMode, "ask")
        p1.choose(model: "auto/gemini-4-neon")
        p1.choose(permissionMode: "bypass")
        XCTAssertEqual(AgentLaunchPick.savedPermissionMode(for: "omp", in: d), "bypass")
        XCTAssertNil(AgentLaunchPick.savedPermissionMode(for: "claude", in: d))

        // Next new omp chat restores "bypass" even when host defaultPermissionMode is "ask".
        let p2 = AgentLaunchPicker(agent: .omp, defaults: d, launch: ompLaunch)
        XCTAssertEqual(p2.permissionMode, "bypass")
        XCTAssertEqual(p2.effectivePermissionMode, "bypass")
        XCTAssertEqual(p2.pick.model, "auto/gemini-4-neon")

        // Resetting model back to default keeps the remembered permission mode.
        p2.choose(model: nil)
        XCTAssertEqual(AgentLaunchPick.savedPermissionMode(for: "omp", in: d), "bypass")

        // Other agents stay unaffected.
        let c1 = AgentLaunchPicker(agent: .claude, defaults: d, launch: claudeLaunch)
        XCTAssertNil(c1.permissionMode)
        XCTAssertEqual(c1.effectivePermissionMode, "ask")

        // Running omp pane (whose agent_session reports "pi") resolves permissionAgentKind to "omp".
        let ompPane = HerdrPane(json("""
        {"pane_id":"p-omp","workspace_id":"w1","tab_id":"t1","agent":"omp","agent_session":{"agent":"pi","kind":"file","value":"/tmp/s.jsonl"},"permission_mode":"bypass"}
        """))!
        XCTAssertEqual(ompPane.permissionAgentKind, "omp")
        AgentLaunchPick.savePermissionMode("ask", for: ompPane.permissionAgentKind!, in: d)
        let p3 = AgentLaunchPicker(agent: .omp, defaults: d, launch: ompLaunch)
        XCTAssertEqual(p3.permissionMode, "ask")
        XCTAssertEqual(p3.effectivePermissionMode, "ask")
    }

    func testClaudeAutoPermissionModePreservedAndStrippedOnSwitch() {
        let autoPane = HerdrPane(json("""
        {"pane_id":"p-auto","workspace_id":"w1","tab_id":"t1","agent":"claude","permission_mode":"auto"}
        """))!
        XCTAssertEqual(autoPane.permissionMode, "auto")
        XCTAssertEqual(autoPane.effectivePermissionMode, "auto")
        XCTAssertTrue(autoPane.canSetPermission)
        XCTAssertEqual(PermissionMark.symbol(for: "auto"), "shield.lefthalf.filled")
        XCTAssertEqual(PermissionMark.symbol(for: "ask"), "checkmark.shield")
        XCTAssertEqual(PermissionMark.symbol(for: "bypass"), "shield.slash")

        XCTAssertEqual(
            AgentLaunch.applyPermissionMode("ask", to: ["--permission-mode", "auto", "--model", "opus"], agent: .claude),
            ["--model", "opus"]
        )
        XCTAssertEqual(
            AgentLaunch.applyPermissionMode("bypass", to: ["--permission-mode=auto", "--model", "opus"], agent: .claude),
            ["--model", "opus", "--dangerously-skip-permissions"]
        )
    }
}
