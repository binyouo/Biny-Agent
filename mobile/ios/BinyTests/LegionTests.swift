import XCTest
@testable import Biny

/// A legion operation (docs/legion.md, "The battle"): GET /api/legion/op
/// decodes as the server writes it, and the squad bar counts and says what
/// it should.
@MainActor
final class LegionTests: XCTestCase {
    private static let opJSON = """
    {"op":{"id":"op-1","squad":"sq-1","task":"Move payments to PaymentIntent","lead":"biny:c1","state":"active",
      "phase":"battle","paused":false,"round":2,"cost":4.2,"startedAt":1764720000000,
      "rounds":[{"title":"Take the core","tasks":[{"callsign":"alpha","what":"Charges","area":"src/payments","est":25},
                                                  {"callsign":"bravo","what":"Proration"}]},
                {"title":"Review","tasks":[{"callsign":"x-ray","what":"Review merges","est":15}]}],
      "members":[
        {"callsign":"alpha","role":"eng","agent":"claude","model":"opus-4.5","ref":"biny:t1","state":"done","area":"src/payments","cost":1.84},
        {"callsign":"bravo","role":"eng","agent":"codex","model":"","ref":"herdr:a1b2c3d4e5f60718/w2:p7","state":"needs_you","cost":1.12},
        {"callsign":"charlie","role":"eng","agent":"claude","ref":"herdr:p3","state":"working","cost":0.76},
        {"callsign":"x-ray","role":"rev","agent":"claude","state":"starting"},
        {"callsign":"delta","role":"sco","agent":"pi","state":"withdrawn","cost":0.1},
        {"role":"eng"}
      ],
      "asks":[
        {"id":"a1","from":"bravo","text":"Once more?","options":["once_more","withdraw"],"at":1764720000000,"kind":"rework"},
        {"id":"a2","from":"charlie","text":"Keep v1?","options":[],"at":1764720000000},
        {"id":"a3","from":"commander","text":"Budget spent","options":["raise","end"],"at":1764720000000,"kind":"budget"},
        {"id":"a4","from":"alpha","text":"Old","options":[],"at":1764719000000,"answer":"yes","answeredAt":1764720100000}
      ],
      "board":{"cols":6,"regions":[
        {"dir":"src/payments","cells":[{"q":0,"r":0},{"q":1,"r":0}],"scouted":true,"owner":"alpha","state":"taken","progress":1},
        {"dir":"src/api","cells":[{"q":-1,"r":1}],"scouted":true,"owner":"charlie","state":"active","progress":1.7},
        {"dir":"docs","cells":[{"q":2,"r":-1}],"scouted":false,"owner":null,"state":"weird"},
        {"cells":[]}
      ]}},
     "squad":{"id":"sq-1","name":"Payments","orders":{"budget":20,"rounds":3}},
     "progress":{"alpha":1,"bravo":0.5,"charlie":-2}}
    """

    /// The phone's language: the strings table answers in it.
    private func w(_ en: String, _ zh: String) -> String {
        Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true ? zh : en
    }

    private func view(_ json: String = opJSON) throws -> LegionOpView {
        try XCTUnwrap(LegionOpView(try XCTUnwrap(JSONValue.parse(json))))
    }

    func testDecodesTheOperation() throws {
        let v = try view()
        XCTAssertEqual(v.id, "op-1")
        XCTAssertEqual(v.lead, "biny:c1")
        XCTAssertTrue(v.isActive)
        XCTAssertFalse(v.isBriefing)
        XCTAssertEqual(v.round, 2)
        XCTAssertEqual(v.cost, 4.2, accuracy: 0.001)
        XCTAssertEqual(v.squadName, "Payments")
        XCTAssertEqual(v.budget, 20)
        XCTAssertEqual(v.rounds.map(\.title), ["Take the core", "Review"])
        XCTAssertEqual(v.rounds[0].tasks.map(\.callsign), ["alpha", "bravo"])
        XCTAssertEqual(v.rounds[0].tasks[0].est, 25)
        XCTAssertNil(v.rounds[0].tasks[1].est)
        // A member without a callsign is dropped; an empty model is none.
        XCTAssertEqual(v.members.map(\.callsign), ["alpha", "bravo", "charlie", "x-ray", "delta"])
        XCTAssertNil(v.members[1].model)
        XCTAssertEqual(v.members[0].model, "opus-4.5")
        XCTAssertNil(v.members[3].ref)
        XCTAssertEqual(v.members[3].cost, 0)
        // Regions: a dir is required, progress is clamped, an unknown state is idle.
        XCTAssertEqual(v.regions.map(\.dir), ["src/payments", "src/api", "docs"])
        XCTAssertEqual(v.regions[0].state, .taken)
        XCTAssertEqual(v.regions[0].cells, [LegionCell(q: 0, r: 0), LegionCell(q: 1, r: 0)])
        XCTAssertEqual(v.regions[1].progress, 1)
        XCTAssertEqual(v.regions[2].state, .idle)
        XCTAssertFalse(v.regions[2].scouted)
        XCTAssertNil(v.regions[2].owner)
        XCTAssertEqual(v.progress["bravo"], 0.5)
        XCTAssertEqual(v.progress["charlie"], 0)
        // Asks: answered ones are closed.
        XCTAssertEqual(v.asks.count, 4)
        XCTAssertEqual(v.openAsks.map(\.id), ["a1", "a2", "a3"])
        XCTAssertFalse(v.asks[3].isOpen)
        XCTAssertEqual(v.asks[3].answer, "yes")
        XCTAssertEqual(v.openAsk(for: "bravo")?.options, ["once_more", "withdraw"])
        XCTAssertNil(v.openAsk(for: "alpha"))
        // The commander's budget question belongs to no member's row.
        XCTAssertEqual(v.commandAsks.map(\.id), ["a3"])
    }

    func testOlderAnswersAndNoOperation() {
        XCTAssertNil(LegionOpView(["error": "no operation here"]))
        XCTAssertNil(LegionOpView(["op": ["id": ""]]))
        // An operation from before the battle: no phase, board or squad.
        let v = LegionOpView(["op": ["id": "op-2", "task": "x", "lead": "herdr:p1", "state": "won"]])
        XCTAssertEqual(v?.isActive, false)
        XCTAssertNil(v?.phase)
        XCTAssertEqual(v?.regions.isEmpty, true)
        XCTAssertNil(v?.budget)
        XCTAssertEqual(v.map(Legion.spend), "$0.00")
    }

    func testBarCounts() throws {
        let v = try view()
        // bravo waits (and asks), charlie asks, the commander asks: each once.
        XCTAssertEqual(v.needsYou, 3)
        // charlie working, x-ray starting.
        XCTAssertEqual(v.working, 2)
        // Answering the questions leaves bravo, still waiting.
        let answered = try view(Self.opJSON.replacingOccurrences(of: "\"at\":1764720000000", with: "\"at\":1764720000000,\"answeredAt\":1764720200000"))
        XCTAssertEqual(answered.needsYou, 1)
        XCTAssertTrue(answered.commandAsks.isEmpty)
    }

    func testBarWords() throws {
        let v = try view()
        XCTAssertEqual(Legion.phase(v), w("Round 2", "第 2 轮"))
        XCTAssertEqual(Legion.spend(v), "$4.20 / $20")
        let briefing = try view(Self.opJSON.replacingOccurrences(of: "\"phase\":\"battle\"", with: "\"phase\":\"briefing\"")
            .replacingOccurrences(of: "\"round\":2", with: "\"round\":0"))
        XCTAssertTrue(briefing.isBriefing)
        XCTAssertEqual(Legion.phase(briefing), w("Briefing", "简报中"))
        let paused = try view(Self.opJSON.replacingOccurrences(of: "\"paused\":false", with: "\"paused\":true"))
        XCTAssertEqual(Legion.phase(paused), w("Paused", "已暂停"))
        // A battle not yet in its first round still says Round 1.
        let early = try view(Self.opJSON.replacingOccurrences(of: "\"round\":2", with: "\"round\":0"))
        XCTAssertEqual(Legion.phase(early), w("Round 1", "第 1 轮"))
        XCTAssertEqual(Legion.summary(v), "Payments, \(w("Round 2", "第 2 轮")), $4.20 / $20, \(Lead.needsYou(3)), \(w("2 working", "2 个在干活"))")
    }

    func testMoney() {
        XCTAssertEqual(Legion.money(4.2), "$4.20")
        XCTAssertEqual(Legion.money(0), "$0.00")
        XCTAssertEqual(Legion.money(-1), "$0.00")
        XCTAssertEqual(Legion.money(123.4), "$123")
        XCTAssertEqual(Legion.money(20, whole: true), "$20")
        XCTAssertEqual(Legion.money(20.5, whole: true), "$20.50")
    }

    func testMemberWords() {
        XCTAssertEqual(Legion.callsign("alpha"), "Alpha")
        XCTAssertEqual(Legion.callsign("x-ray"), "X-Ray")
        XCTAssertEqual(Legion.callsign(""), "")
        XCTAssertEqual(Legion.role("rev"), w("Reviewer", "审查员"))
        XCTAssertEqual(Legion.role("sco"), w("Scout", "侦察兵"))
        XCTAssertEqual(Legion.role("cmd"), w("Commander", "指挥官"))
        XCTAssertEqual(Legion.role("eng"), w("Engineer", "工程师"))
        XCTAssertEqual(Legion.state("pending"), w("Waiting", "待命"))
        XCTAssertEqual(Legion.state("withdrawn"), w("Withdrawn", "已撤下"))
        XCTAssertEqual(Legion.state("needs_you"), Lead.stateLabel(.needsYou))
        XCTAssertEqual(Legion.option("once_more"), w("Once more", "再来一次"))
        XCTAssertEqual(Legion.option("raise"), w("Raise the budget", "提高预算"))
        XCTAssertEqual(Legion.option("Keep it"), "Keep it")
    }

    func testOpensMembers() {
        XCTAssertEqual(Legion.open(ref: "biny:t1"), LeadOpen(threadId: "t1"))
        XCTAssertEqual(Legion.open(ref: "herdr:w2:p7"), LeadOpen(pane: "w2:p7"))
        XCTAssertEqual(Legion.open(ref: "herdr:a1b2c3d4e5f60718/w2:p7"),
                       LeadOpen(pane: "w2:p7", computer: LeadComputer(id: "a1b2c3d4e5f60718", label: "a1b2c3d4e5f60718")))
        XCTAssertNil(Legion.open(ref: "nope"))
    }

    func testContexts() {
        XCTAssertEqual(LegionContext.biny("c1")?.targets, [.init(ref: "biny:c1", scope: nil)])
        // A pane on the Mac on screen: asked once.
        XCTAssertEqual(LegionContext.herdr(pane: "p1", scope: nil, computerId: "a1b2c3d4e5f60718")?.targets.count, 1)
        // Another computer's pane: asked there, then of the Mac on screen by its computer id.
        let other = LegionContext.herdr(pane: HerdrScope.scoped("p1", "peer"), scope: "peer", computerId: "a1b2c3d4e5f60718")
        XCTAssertEqual(other?.targets.count, 2)
        XCTAssertEqual(other?.targets.first?.scope, "peer")
        XCTAssertEqual(other?.targets.last, .init(ref: "herdr:a1b2c3d4e5f60718/p1", scope: nil))
    }

    func testPushInfo() {
        let info = PushInfo(["biny": ["kind": "legion", "threadId": "herdr:p3", "paneId": "p3", "lead": "biny:c1",
                                      "legionOp": "op-1", "legionAsk": "a2", "computerId": "a1b2c3d4e5f60718", "mac": "k"]])
        XCTAssertEqual(info?.legionOp, "op-1")
        XCTAssertEqual(info?.computerId, "a1b2c3d4e5f60718")
        XCTAssertEqual(info?.isLegionQuestion, true)
        let note = PushInfo(["biny": ["kind": "legion", "threadId": "c1", "lead": "biny:c1", "legionOp": "op-1", "legionAsk": ""]])
        XCTAssertEqual(note?.isLegionQuestion, false)
        XCTAssertEqual(PushInfo(["biny": ["threadId": "c1", "legionAsk": "a"]])?.isLegionQuestion, false)
    }

    func testRequestLapses() {
        XCTAssertTrue(LegionRequest(op: "op-1", at: .now).isFresh)
        XCTAssertFalse(LegionRequest(op: "op-1", at: .now.addingTimeInterval(-120)).isFresh)
    }
}
