import XCTest
@testable import Biny

/// Lead links (docs/lead.md): the answers decode as the contract writes
/// them, the strip counts what it should, and the banners and cards say
/// what the desktop's do.
@MainActor
final class LeadTests: XCTestCase {
    private static let linksJSON = """
    {"etag":"7","ref":"biny:c1",
     "lead":{"ref":"biny:c1","title":"Ship 0.4","goal":"Green CI","active":true,"createdAt":1764720000000,"open":{"threadId":"c1"}},
     "children":[
      {"ref":"herdr:a1b2c3d4e5f60718/w2:p7","n":2,"agent":"codex","kind":"herdr","computer":{"id":"a1b2c3d4e5f60718","label":"Studio"},
       "title":"Port tests","origin":"spawn","state":"working","lastReply":null,"updatedAt":1764720000000,"archived":false,
       "open":{"pane":"w2:p7","computer":{"id":"a1b2c3d4e5f60718","label":"Studio"}}},
      {"ref":"biny:t9","n":1,"agent":"biny","kind":"biny","computer":null,"title":"Notes","origin":"handoff","state":"needs_you",
       "lastReply":"  Which version?  ","updatedAt":1764720000000,"archived":false,"open":{"threadId":"t9"}},
      {"ref":"herdr:p3","n":3,"agent":"claude","kind":"herdr","computer":null,"title":"Old","origin":"attach","state":"done",
       "lastReply":"","updatedAt":1764720000000,"archived":true,"open":{"pane":"p3"}},
      {"ref":"herdr:p4","n":4,"agent":"pi","kind":"herdr","computer":null,"title":"Profile","origin":"spawn","state":"starting",
       "lastReply":null,"updatedAt":1764720000000,"archived":false,"open":{"pane":"p4"}},
      {"ref":"herdr:p5","n":5,"agent":"claude","kind":"herdr","computer":null,"title":"Done one","origin":"spawn","state":"done",
       "lastReply":null,"updatedAt":1764720000000,"archived":false,"open":{}}
     ],
     "ledBy":null,
     "handoffFrom":{"ref":"herdr:p1","agent":"claude","kind":"herdr","computer":null,"title":"Fix CI","at":1764710000000,"open":{"pane":"p1"}},
     "handoffTo":[
      {"ref":"biny:x","agent":"biny","kind":"biny","computer":null,"title":"First","at":1764700000000,"open":{"threadId":"x"}},
      {"ref":"herdr:a1b2c3d4e5f60718/p2","agent":"claude","kind":"herdr","computer":{"id":"a1b2c3d4e5f60718","label":"Mac mini"},
       "title":"Second","at":1764730000000,"open":{"pane":"p2","computer":{"id":"a1b2c3d4e5f60718","label":"Mac mini"}}}
     ]}
    """

    /// The words in the language the tests run in: English, or Chinese
    /// (a simulator set to it).
    private func w(_ en: String, _ zh: String) -> String {
        Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true ? zh : en
    }

    private func links() throws -> LeadLinks {
        try XCTUnwrap(LeadLinks(try XCTUnwrap(JSONValue.parse(Data(Self.linksJSON.utf8)))))
    }

    func testDecodesLinks() throws {
        let l = try links()
        XCTAssertEqual(l.etag, "7")
        XCTAssertEqual(l.lead?.goal, "Green CI")
        XCTAssertEqual(l.lead?.active, true)
        XCTAssertEqual(l.lead?.createdAt, Date(timeIntervalSince1970: 1_764_720_000))
        // In their numbers' order, whatever the server's.
        XCTAssertEqual(l.children.map(\.n), [1, 2, 3, 4, 5])
        let codex = l.children[1]
        XCTAssertEqual(codex.computer, LeadComputer(id: "a1b2c3d4e5f60718", label: "Studio"))
        XCTAssertEqual(codex.open.pane, "w2:p7")
        XCTAssertEqual(codex.open.computer?.label, "Studio")
        XCTAssertNil(codex.lastReply)
        let biny = l.children[0]
        XCTAssertTrue(biny.isBiny)
        XCTAssertEqual(biny.state, .needsYou)
        XCTAssertEqual(biny.lastReply, "Which version?")
        XCTAssertNil(l.children[2].lastReply, "an empty reply is none")
        // An empty `open` is read off the ref.
        XCTAssertEqual(l.children[4].open.pane, "p5")
        XCTAssertNil(l.ledBy)
        XCTAssertEqual(l.handoffFrom?.title, "Fix CI")
        XCTAssertEqual(l.latestHandoff?.title, "Second")
    }

    func testUnchangedIsNoLinks() {
        XCTAssertNil(LeadLinks(["unchanged": true]))
    }

    func testCounts() throws {
        let l = try links()
        XCTAssertEqual(l.shown.count, 4)
        XCTAssertEqual(l.archived.map(\.ref), ["herdr:p3"])
        XCTAssertEqual(l.needsYou, 1)
        XCTAssertEqual(l.working, 2, "starting counts as at work")
        XCTAssertEqual(l.done, 1)
        XCTAssertEqual(Lead.summary(l), w("4 threads · 1 needs you", "4 个线程 · 1 个等你回复"))
        XCTAssertEqual(Lead.threads(1), w("1 thread", "1 个线程"))
    }

    func testStateMapping() {
        XCTAssertEqual(LeadState("needs_you"), .needsYou)
        XCTAssertEqual(LeadState("missing"), .missing)
        XCTAssertEqual(LeadState("something new"), .idle)
        XCTAssertEqual(LeadState(nil), .idle)
        XCTAssertTrue(LeadState.starting.isActive)
        XCTAssertFalse(LeadState.needsYou.isActive)
        XCTAssertEqual(Lead.stateLabel(.needsYou), w("Needs you", "等你回复"))
        XCTAssertEqual(Lead.stateLabel(.missing), w("Gone", "已不在"))
    }

    func testRefs() {
        XCTAssertEqual(LeadRef("biny:abc"), .biny("abc"))
        XCTAssertEqual(LeadRef("herdr:w2:p7"), .herdr("w2:p7", computer: nil))
        XCTAssertEqual(LeadRef("herdr:a1b2c3d4e5f60718/w2:p7"), .herdr("w2:p7", computer: "a1b2c3d4e5f60718"))
        XCTAssertEqual(LeadRef("herdr:hc:x/y"), .herdr("hc:x/y", computer: nil), "only 16 hex is a computer")
        XCTAssertNil(LeadRef("biny:"))
        XCTAssertNil(LeadRef("w2:p7"))
        XCTAssertEqual(LeadRef.herdr("p1", computer: "a1b2c3d4e5f60718").string, "herdr:a1b2c3d4e5f60718/p1")
        XCTAssertEqual(LeadContext.biny("c1")?.ref, "biny:c1")
        XCTAssertNil(LeadContext.biny("draft-1"), "a draft has no row to lead yet")
        XCTAssertEqual(LeadContext.herdr(pane: "@peer/w1:p2", scope: "peer")?.ref, "herdr:w1:p2")
    }

    func testBanners() throws {
        let l = try links()
        XCTAssertEqual(Lead.continuedFrom(try XCTUnwrap(l.handoffFrom)), w("Continued from Fix CI", "接续自 Fix CI"))
        XCTAssertEqual(Lead.continuedIn(try XCTUnwrap(l.latestHandoff)),
                       w("Continued in Second · Claude Code on Mac mini", "已在 Second 继续 · Mac mini 上的 Claude Code"))
        XCTAssertEqual(Lead.continuedIn(l.handoffTo[0]), w("Continued in First · Biny", "已在 First 继续 · Biny"))
        XCTAssertEqual(Lead.ledBy(try XCTUnwrap(l.lead)), w("Led by Ship 0.4", "由 Ship 0.4 主导"))
        let untitled = try XCTUnwrap(LeadInfo(["ref": "biny:z", "title": " "]))
        XCTAssertEqual(Lead.ledBy(untitled), w("Led by Untitled", "由 未命名 主导"))
    }

    func testCardMeta() throws {
        let l = try links()
        let at = l.children[1].updatedAt
        XCTAssertEqual(Lead.meta(l.children[1], now: at.addingTimeInterval(180)), w("Codex · Studio · Working · 3m", "Codex · Studio · 干活中 · 3 分钟"))
        XCTAssertEqual(Lead.meta(l.children[0], now: at.addingTimeInterval(20)), w("Biny · Needs you · now", "Biny · 等你回复 · 刚刚"))
        XCTAssertEqual(Lead.ago(at, now: at.addingTimeInterval(7200)), w("2h", "2 小时"))
        XCTAssertEqual(Lead.ago(at, now: at.addingTimeInterval(3 * 86_400)), w("3d", "3 天"))
        XCTAssertEqual(Lead.ago(.distantPast, now: at), "", "no time, no word")
    }

    func testPlaces() {
        let peers: [(id: String, pushKey: String?)] = [("studio", "a1b2c3d4e5f60718"), ("lan", nil)]
        // The server's own computer is the chat's.
        XCTAssertEqual(Lead.place(of: nil, context: nil, current: "ffff000011112222", peers: peers), .scope(nil))
        XCTAssertEqual(Lead.place(of: nil, context: "studio", current: "ffff000011112222", peers: peers), .scope("studio"))
        XCTAssertEqual(Lead.place(of: "a1b2c3d4e5f60718", context: nil, current: "ffff000011112222", peers: peers), .scope("studio"))
        XCTAssertEqual(Lead.place(of: "ffff000011112222", context: "studio", current: "ffff000011112222", peers: peers), .scope(nil))
        XCTAssertEqual(Lead.place(of: "0123456789abcdef", context: nil, current: nil, peers: peers), .unpaired)
    }

    // MARK: The thread's ask

    private func ask(_ json: String) throws -> LeadAsk {
        try XCTUnwrap(LeadAsk(JSONValue.parse(Data(json.utf8))))
    }

    private static let twoQuestions = """
    {"id":"q1","source":"question","title":"","detail":"","code":"","questions":[
      {"header":"Key","question":"Which key?","multi":false,"custom":true,"options":[
        {"label":"The old one (Recommended)","description":"Trusted."},{"label":"A new one","description":""}]},
      {"header":"","question":"Which platforms?","multi":true,"custom":true,"options":[
        {"label":"iPhone","description":""},{"label":"iPad","description":"","checked":true}]}]}
    """

    private static let approval = """
    {"id":"a1","source":"approval","title":"Allow Bash Command?","detail":"","code":"rm -rf\\n  build","danger":true,"questions":[
      {"header":"","question":"","multi":false,"custom":false,"options":[
        {"label":"Allow","description":"","kind":"allow_once"},{"label":"Allow for this chat","description":"","kind":"allow_always"},
        {"label":"Deny","description":"","kind":"deny"}]}]}
    """

    func testDecodesAsk() throws {
        let a = try ask(Self.twoQuestions)
        XCTAssertEqual(a.source, .question)
        XCTAssertFalse(a.atOnce, "two questions wait for Submit")
        XCTAssertEqual(a.line, "Which key?")
        let first = a.questions[0].options[0]
        XCTAssertTrue(first.recommended)
        XCTAssertEqual(first.title, "The old one")
        XCTAssertTrue(a.questions[1].options[1].checked)

        let ok = try ask(Self.approval)
        XCTAssertTrue(ok.danger)
        XCTAssertTrue(ok.atOnce)
        XCTAssertEqual(ok.line, "Allow Bash Command? · rm -rf build")
        XCTAssertEqual(ok.questions[0].options.map(\.kind), [.allowOnce, .allowAlways, .deny])
        XCTAssertEqual(ok.questions[0].options.map(\.title), [w("Allow", "允许"), w("Allow in Chat", "本对话允许"), w("Deny", "拒绝")])
    }

    /// A Biny from before the ask, and anything that can't be answered: none.
    func testNoAsk() throws {
        XCTAssertTrue(try links().children.allSatisfy { $0.ask == nil })
        XCTAssertNil(LeadAsk(nil))
        XCTAssertNil(LeadAsk(.null))
        XCTAssertNil(LeadAsk(["id": "x", "source": "question", "questions": []]))
        XCTAssertNil(LeadAsk(["id": "", "questions": [["question": "?"]]]))
    }

    func testDraftOfTwoQuestions() throws {
        let a = try ask(Self.twoQuestions)
        var d = LeadAskDraft(a)
        XCTAssertTrue(d.picked(2, in: 1), "what is ticked on the screen starts ticked")
        XCTAssertNil(d.answers(a), "the first has no answer")
        d.pick(1, in: 0, multi: false)
        d.pick(2, in: 0, multi: false)
        d.pick(1, in: 1, multi: true)
        XCTAssertEqual(d.answers(a), [LeadAskAnswer(selected: [2]), LeadAskAnswer(selected: [1, 2])])
        // Own words are the answer where one is wanted, and go with the rest
        // where several are.
        d.write(" both ", in: 0, multi: false)
        d.write("Vision", in: 1, multi: true)
        XCTAssertEqual(d.answers(a), [LeadAskAnswer(selected: [], text: "both"), LeadAskAnswer(selected: [1, 2], text: "Vision")])
        d.pick(1, in: 0, multi: false)
        XCTAssertEqual(d.text(0), "")
        // Nothing ticked is no answer to a question asked in a chat.
        d.write("", in: 1, multi: true)
        d.pick(1, in: 1, multi: true)
        d.pick(2, in: 1, multi: true)
        XCTAssertNil(d.answers(a))
    }

    func testDraftOfAScreenWithBoxes() throws {
        let a = try ask("""
        {"id":"s1","source":"screen","questions":[{"question":"Which?","multi":true,"custom":false,"options":[{"label":"A"},{"label":"B"}]}]}
        """)
        XCTAssertEqual(LeadAskDraft(a).answers(a), [LeadAskAnswer()], "none ticked is an answer on a screen")
    }

    func testDetailAndAnswerRequests() async throws {
        let backend = StubLeadBackend()
        backend.answer = (200, try XCTUnwrap(JSONValue.parse(Data("""
        {"child":{"ref":"herdr:p1","n":1,"agent":"claude","state":"needs_you","ask":\(Self.approval)},"says":" Done. ",
         "pr":{"number":7,"url":"https://github.com/a/b/pull/7","title":"Fix","state":"OPEN","draft":false,"branch":"x","base":"main","checks":"failure"}}
        """.utf8))))
        let api = LeadAPI(backend: backend)
        let d = try await api.detail(lead: "biny:c1", child: "herdr:a1b2c3d4e5f60718/w2:p7")
        XCTAssertEqual(d.says, "Done.")
        XCTAssertEqual(d.pr?.number, 7)
        XCTAssertEqual(d.child.ask?.id, "a1")
        let asked = try XCTUnwrap(backend.calls.last)
        XCTAssertEqual(asked.method, "GET")
        let query = URLComponents(string: asked.path)?.queryItems ?? []
        XCTAssertEqual(query.first { $0.name == "lead" }?.value, "biny:c1")
        XCTAssertEqual(query.first { $0.name == "child" }?.value, "herdr:a1b2c3d4e5f60718/w2:p7")

        backend.answer = (200, ["ref": "herdr:p1", "n": 1, "agent": "claude", "state": "working"])
        let row = try await api.answer(lead: "biny:c1", child: "herdr:p1", ask: "a1", answers: [LeadAskAnswer(selected: [2]), LeadAskAnswer(text: "x")])
        XCTAssertEqual(row.state, .working)
        let sent = try XCTUnwrap(backend.calls.last)
        XCTAssertEqual(sent.path, "/api/lead/answer")
        XCTAssertEqual(sent.body, ["lead": "biny:c1", "child": "herdr:p1", "ask": "a1",
                                   "answers": [["selected": [2]], ["selected": [], "text": "x"]]])
    }

    /// The row an answer gave shows at once, and its question goes; the ask
    /// a thread keeps after that comes back.
    func testAnsweredAskGoes() throws {
        let model = LeadModel()
        let a = try ask(Self.approval)
        let asking = try XCTUnwrap(LeadChild(["ref": "herdr:p1", "n": 1, "state": "needs_you", "ask": try XCTUnwrap(JSONValue.parse(Data(Self.approval.utf8)))]))
        XCTAssertEqual(model.ask(of: asking)?.id, "a1")
        model.answered(a, asking)
        XCTAssertNil(model.ask(of: asking))
        var working = try XCTUnwrap(LeadChild(["ref": "herdr:p1", "n": 1, "state": "working"]))
        XCTAssertNil(model.ask(of: working))
        working = try XCTUnwrap(LeadChild(["ref": "herdr:p1", "n": 1, "state": "needs_you", "ask": ["id": "a2", "questions": [["question": "?"]]]]))
        XCTAssertEqual(model.ask(of: working)?.id, "a2", "the next question shows")
    }

    func testLinksTakeARow() throws {
        let l = try links()
        let row = try XCTUnwrap(LeadChild(["ref": "biny:t9", "n": 1, "agent": "biny", "title": "Notes", "state": "working"]))
        let after = l.with(row)
        XCTAssertEqual(after.children[0].state, .working)
        XCTAssertEqual(after.children.count, l.children.count)
        XCTAssertEqual(l.with(try XCTUnwrap(LeadChild(["ref": "herdr:gone", "n": 9]))), l, "a row not there adds none")
    }

    func testTargets() throws {
        let t = LeadTargets(try XCTUnwrap(JSONValue.parse(Data("""
        {"agents":[{"id":"biny","label":"Biny","installed":true},{"id":"claude","label":"Claude Code","installed":true},{"id":"pi","label":"pi","installed":false}],
         "computers":[
           {"id":"a1b2c3d4e5f60718","label":"Studio","state":"offline","agents":[{"id":"opencode","label":"OpenCode","installed":true},{"id":"grok","label":"Grok Build","installed":false}]},
           {"id":"bbbb000011112222","label":"Mini","state":"ready"}
         ],
         "cwd":"/Users/me/biny","projectId":null,"defaultAgent":"claude"}
        """.utf8))))
        XCTAssertEqual(t.installedAgents.map(\.id), ["biny", "claude"])
        XCTAssertEqual(t.installedAgents(for: "a1b2c3d4e5f60718").map(\.id), ["biny", "opencode"])
        XCTAssertEqual(t.installedAgents(for: "bbbb000011112222").map(\.id), ["biny", "claude"])
        XCTAssertEqual(t.reconciledAgent(current: "claude", for: "a1b2c3d4e5f60718"), "opencode")
        XCTAssertEqual(t.reconciledAgent(current: "biny", for: "a1b2c3d4e5f60718"), "opencode")
        let fresh = LeadTargets(try XCTUnwrap(JSONValue.parse(Data("""
        {"agents":[{"id":"biny","label":"Biny","installed":true}],
         "computers":[{"id":"bbbb000011112222","label":"Mini","state":"ready","agents":[{"id":"omp","label":"omp","installed":true},{"id":"agy","label":"Antigravity","installed":true}]}],
         "cwd":null,"projectId":null,"defaultAgent":"biny"}
        """.utf8))))
        let merged = t.mergingAgents(from: fresh, for: "bbbb000011112222")
        XCTAssertEqual(merged.installedAgents(for: "bbbb000011112222").map(\.id), ["biny", "omp", "agy"])
        XCTAssertEqual(merged.reconciledAgent(current: "claude", for: "bbbb000011112222"), "omp")
        XCTAssertEqual(t.computers.first?.isOffline, true)
        XCTAssertEqual(t.cwd, "/Users/me/biny")
        XCTAssertNil(t.projectId)
        XCTAssertEqual(LeadHandoffTarget(agent: "claude", computer: "a1", cwd: "").json, ["agent": "claude", "computer": "a1"])
        XCTAssertEqual(Lead.agentTitle("omp"), "omp")
        XCTAssertEqual(Lead.agentTitle("amp"), "Amp")
        XCTAssertEqual(Lead.agentTitle("opencode"), "OpenCode")
        XCTAssertEqual(Lead.agentTitle("devin"), "Devin")
        XCTAssertEqual(Lead.agentTitle("agy"), "Antigravity")
        XCTAssertEqual(Lead.agentTitle("grok"), "Grok Build")
    }

    func testClientRequests() async throws {
        let backend = StubLeadBackend()
        let api = LeadAPI(backend: backend)
        backend.answer = (200, ["unchanged": true])
        let none = try await api.links(ref: "herdr:w1:p2", etag: "e 1")
        XCTAssertNil(none)
        XCTAssertEqual(backend.calls.last?.path, "/api/lead/links?ref=herdr%3Aw1%3Ap2&etag=e%201")

        backend.answer = (201, ["ref": "biny:n", "n": 6, "agent": "biny", "kind": "biny", "title": "x", "state": "starting", "archived": false])
        let c = try await api.spawn(lead: "biny:c1", title: "x", brief: "do x")
        XCTAssertEqual(c.n, 6)
        XCTAssertEqual(backend.calls.last?.body?["brief"], "do x")
        XCTAssertNil(backend.calls.last?.body?["agent"])

        backend.answer = (409, ["error": "The chat is mid-turn"])
        do {
            try await api.send(child: "herdr:p1", text: "hi")
            XCTFail("a 409 throws")
        } catch let e as APIError {
            XCTAssertEqual(e.status, 409)
            XCTAssertEqual(e.message, "The chat is mid-turn")
        }

        backend.answer = (200, ["target": ["ref": "herdr:p9", "agent": "claude", "kind": "herdr", "computer": .null, "title": "t", "at": 1, "open": ["pane": "p9"]], "child": .null])
        let out = try await api.handoff(from: "biny:c1", to: LeadHandoffTarget(agent: "claude", cwd: "/x"), note: "")
        XCTAssertEqual(out.target.open.pane, "p9")
        XCTAssertNil(out.child)
        XCTAssertEqual(backend.calls.last?.body?["to"]?["cwd"], "/x")
        XCTAssertNil(backend.calls.last?.body?["note"], "an empty note isn't sent")

        backend.answer = (200, ["agents": [], "computers": [], "defaultAgent": "biny"])
        _ = try await api.targets(ref: "herdr:p1", computer: "a1b2c3d4e5f60718")
        XCTAssertEqual(backend.calls.last?.path, "/api/lead/targets?ref=herdr%3Ap1&computer=a1b2c3d4e5f60718")
    }


    /// Lead mode switched on in a chat with no thread yet still leaves the
    /// strip on screen: from the menu, nothing else showed it took.
    func testLeadModeShowsStripWithoutThreads() async throws {
        let backend = StubLeadBackend()
        backend.answer = (200, ["etag": "1", "ref": "herdr:w1:p2",
                                "lead": ["ref": "herdr:w1:p2", "title": "", "goal": "", "active": true, "createdAt": 1, "open": ["pane": "w1:p2"]],
                                "children": [], "ledBy": .null, "handoffFrom": .null, "handoffTo": []])
        let model = LeadModel()
        XCTAssertFalse(model.showsStrip)
        let poll = Task { await model.run(backend, ref: "herdr:w1:p2") }
        defer { poll.cancel() }
        for _ in 0..<50 where model.links == nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(model.leadModeOn)
        XCTAssertTrue(model.showsStrip)
    }

    /// A Biny from before Lead answers 404 "Route not found": the switch
    /// says the computer's Biny needs updating instead of failing silently.
    func testSwitchOnOldServerSaysUpdate() async {
        let backend = StubLeadBackend()
        backend.answer = (404, ["error": "Route not found", "path": "/api/lead/start"])
        let model = LeadModel()
        let ok = await model.setLeadMode(true, ref: "herdr:w1:p2", backend: backend)
        XCTAssertFalse(ok)
        XCTAssertEqual(backend.calls.last?.path, "/api/lead/start")
        XCTAssertEqual(model.error, Lead.unsupported)
    }

    private func makeChild(ref: String, n: Int, state: String, updatedAtMs: Double? = nil, archived: Bool = false) throws -> LeadChild {
        var obj: [String: JSONValue] = [
            "ref": .string(ref),
            "n": .number(Double(n)),
            "agent": "claude",
            "kind": "herdr",
            "title": .string("Thread \(n)"),
            "origin": "spawn",
            "state": .string(state),
            "archived": .bool(archived),
            "open": ["pane": .string(ref)],
        ]
        if let updatedAtMs { obj["updatedAt"] = .number(updatedAtMs) }
        return try XCTUnwrap(LeadChild(.object(obj)))
    }

    func testThreadSortRunningFirst() throws {
        let base = 1_765_000_000_000.0
        let children = try [
            makeChild(ref: "herdr:p1", n: 1, state: "done", updatedAtMs: base + 100),
            makeChild(ref: "herdr:p2", n: 2, state: "needs_you", updatedAtMs: base + 50),
            makeChild(ref: "herdr:p3", n: 3, state: "working", updatedAtMs: base + 200),
            makeChild(ref: "herdr:p4", n: 4, state: "error", updatedAtMs: base + 300),
            makeChild(ref: "herdr:p5", n: 5, state: "starting", updatedAtMs: base + 10),
            makeChild(ref: "herdr:p6", n: 6, state: "needs_you", updatedAtMs: base + 1),
            makeChild(ref: "herdr:p7", n: 7, state: "idle", updatedAtMs: base + 400),
            makeChild(ref: "herdr:p8", n: 8, state: "working", updatedAtMs: base + 20),
            makeChild(ref: "herdr:p9", n: 9, state: "stopped", updatedAtMs: base + 500),
            makeChild(ref: "herdr:p10", n: 10, state: "missing", updatedAtMs: base + 600),
        ]
        // needs_you (6, 2) -> working/starting (8, 5, 3) -> error (4) -> idle/done/stopped/missing (10, 9, 7, 1)
        XCTAssertEqual(LeadThreadSort.running.sort(children).map(\.n), [6, 2, 8, 5, 3, 4, 10, 9, 7, 1])
    }

    /// A thread at rest says where its work stands; one at work doesn't, and
    /// one whose pull request's CI still fails waits on the person.
    func testStands() throws {
        func child(_ n: Int, _ state: String, _ phase: String?) throws -> LeadChild {
            var o: [String: JSONValue] = ["ref": .string("herdr:p\(n)"), "n": .number(Double(n)), "agent": "claude", "state": .string(state),
                "pr": ["number": 7, "url": "https://github.com/acme/app/pull/7", "state": "OPEN", "checks": "failure"]]
            if let phase { o["phase"] = .string(phase) }
            return try XCTUnwrap(LeadChild(.object(o)))
        }
        let cases: [(String, String?, LeadState, String, String)] = [
            ("done", nil, .done, "Done", "已完成"),
            ("done", "review", .review, "In review", "待审"),
            ("idle", "merging", .merging, "Merging", "合并中"),
            ("done", "settled", .settled, "Settled", "已了结"),
            ("idle", "ci_failed", .needsYou, "Needs you", "等你回复"),
            ("done", "of a newer Biny", .done, "Done", "已完成"),
            ("working", "review", .working, "Working", "干活中"),
            ("error", "ci_failed", .error, "Error", "出错"),
        ]
        for (state, phase, want, en, zh) in cases {
            let c = try child(1, state, phase)
            XCTAssertEqual(c.stands, want, "\(state)/\(phase ?? "-")")
            XCTAssertEqual(c.ciFailed, want == .needsYou, "\(state)/\(phase ?? "-")")
            XCTAssertEqual(Lead.meta(c), "Claude Code · " + w(en, zh))
            XCTAssertEqual(c.pr?.number, 7)
        }

        func links(_ kids: [(String, String?)]) throws -> LeadLinks {
            let rows: [JSONValue] = kids.enumerated().map { i, k in
                var o: [String: JSONValue] = ["ref": .string("herdr:p\(i + 1)"), "n": .number(Double(i + 1)), "agent": "claude", "state": .string(k.0)]
                if let phase = k.1 { o["phase"] = .string(phase) }
                return .object(o)
            }
            return try XCTUnwrap(LeadLinks(["etag": "1", "ref": "biny:c1", "children": .array(rows)]))
        }
        let all = try links([("done", "settled"), ("done", "merging"), ("done", nil), ("idle", "review"), ("working", nil), ("done", "ci_failed")])
        XCTAssertEqual([all.needsYou, all.working, all.review, all.done], [1, 1, 1, 3])
        XCTAssertEqual(all.shown(sortedBy: .running).map(\.n), [6, 5, 4, 3, 2, 1])
        XCTAssertEqual(Lead.summary(all), w("6 threads · 1 needs you", "6 个线程 · 1 个等你回复"))
        XCTAssertEqual(Lead.summary(try links([("done", "review"), ("idle", "review"), ("done", nil)])), w("3 threads · 2 in review", "3 个线程 · 2 个待审"))
        XCTAssertEqual(Lead.summary(try links([("done", "review"), ("working", nil)])), w("2 threads", "2 个线程"), "something is still at work")
    }

    func testThreadSortNewestAndOldest() throws {
        let base = 1_765_000_000_000.0
        let children = try [
            makeChild(ref: "herdr:p2", n: 2, state: "done", updatedAtMs: base + 500),
            makeChild(ref: "herdr:p5", n: 5, state: "working", updatedAtMs: base + 100),
            makeChild(ref: "herdr:p1", n: 1, state: "needs_you", updatedAtMs: base + 900),
            makeChild(ref: "herdr:p4", n: 4, state: "starting", updatedAtMs: base + 200),
        ]
        XCTAssertEqual(LeadThreadSort.newest.sort(children).map(\.n), [5, 4, 2, 1])
        XCTAssertEqual(LeadThreadSort.oldest.sort(children).map(\.n), [1, 2, 4, 5])
    }

    func testThreadSortRecentlyActive() throws {
        let base = 1_765_000_000_000.0
        let children = try [
            makeChild(ref: "herdr:p1", n: 1, state: "done", updatedAtMs: base + 900),
            makeChild(ref: "herdr:p2", n: 2, state: "working", updatedAtMs: base + 500),
            makeChild(ref: "herdr:p3", n: 3, state: "starting", updatedAtMs: base + 500),
            makeChild(ref: "herdr:p4", n: 4, state: "needs_you", updatedAtMs: nil),
        ]
        // Higher updatedAt first; tie breaks by higher n; missing updatedAt last.
        XCTAssertEqual(LeadThreadSort.recent.sort(children).map(\.n), [1, 3, 2, 4])
    }

    func testThreadSortTieBreakersAndLinksHelpers() throws {
        let base = 1_765_000_000_000.0
        let ties = try [
            makeChild(ref: "herdr:b", n: 0, state: "working", updatedAtMs: base),
            makeChild(ref: "herdr:a", n: 0, state: "working", updatedAtMs: base),
            makeChild(ref: "herdr:c", n: 0, state: "working", updatedAtMs: base + 100),
        ]
        XCTAssertEqual(LeadThreadSort.newest.sort(ties).map(\.ref), ["herdr:c", "herdr:a", "herdr:b"])
        XCTAssertEqual(LeadThreadSort.oldest.sort(ties).map(\.ref), ["herdr:a", "herdr:b", "herdr:c"])
        XCTAssertEqual(LeadThreadSort.running.sort(ties).map(\.ref), ["herdr:c", "herdr:a", "herdr:b"])
        XCTAssertEqual(LeadThreadSort.recent.sort(ties).map(\.ref), ["herdr:c", "herdr:a", "herdr:b"])

        let l = try links()
        // Fixture shown: n=1 (needs_you), n=2 (working), n=4 (starting), n=5 (done); archived: n=3.
        XCTAssertEqual(l.shown(sortedBy: .running).map(\.n), [1, 4, 2, 5])
        XCTAssertEqual(l.shown(sortedBy: .newest).map(\.n), [5, 4, 2, 1])
        XCTAssertEqual(l.shown(sortedBy: .oldest).map(\.n), [1, 2, 4, 5])
        XCTAssertEqual(l.archived(sortedBy: .newest).map(\.n), [3])
    }

    func testThreadSortPersistenceAndLabels() throws {
        let suiteName = "LeadTests.sort.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        XCTAssertEqual(LeadThreadSort.load(from: defaults), .running)
        for mode in LeadThreadSort.allCases {
            LeadThreadSort.save(mode, to: defaults)
            XCTAssertEqual(LeadThreadSort.load(from: defaults), mode)
        }
        defaults.set("unknown_future_mode", forKey: LeadThreadSort.defaultsKey)
        XCTAssertEqual(LeadThreadSort.load(from: defaults), .default)

        XCTAssertEqual(LeadThreadSort.running.title, w("Running First", "运行中优先"))
        XCTAssertEqual(LeadThreadSort.newest.title, w("Newest First", "最新创建"))
        XCTAssertEqual(LeadThreadSort.oldest.title, w("Oldest First", "最早创建"))
        XCTAssertEqual(LeadThreadSort.recent.title, w("Recently Active", "最近活跃"))
    }
}

private final class StubLeadBackend: Backend, @unchecked Sendable {
    var answer: (Int, JSONValue) = (200, [:])
    var calls: [(method: String, path: String, body: JSONValue?)] = []
    var displayName: String { "Stub" }
    var isEncrypted: Bool { false }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        calls.append((method, path, body.flatMap { JSONValue.parse($0) }))
        return HTTPResponse(status: answer.0, headers: [:], body: answer.1.encoded())
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
    func shutdown() async {}
}
