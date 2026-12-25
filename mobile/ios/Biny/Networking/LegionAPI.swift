// The legion's routes the phone uses (docs/legion.md, "The battle"): the
// operation a conversation belongs to, and the user's answers to it. A
// legion is a standing squad of coding agents commanded from one chat; on
// the phone the person watches the battle and answers its questions.
// Every type decodes from a JSONValue and tolerates fields it doesn't know.

import Foundation

/// Axial hex coordinates (pointy top).
struct LegionCell: Hashable, Sendable {
    let q: Int
    let r: Int
}

/// A folder of the project as a region of the board.
struct LegionRegion: Equatable, Sendable {
    enum State: String, Sendable { case idle, active, taken, conflict }

    let dir: String
    let cells: [LegionCell]
    let scouted: Bool
    let owner: String?
    let state: State
    /// 0..1 of its cells taken.
    let progress: Double

    init?(_ j: JSONValue) {
        guard let dir = j["dir"]?.string else { return nil }
        self.dir = dir
        cells = (j["cells"]?.array ?? []).compactMap { c in
            guard let q = c["q"]?.int, let r = c["r"]?.int else { return nil }
            return LegionCell(q: q, r: r)
        }
        scouted = j["scouted"]?.bool ?? false
        let owner = j["owner"]?.string
        self.owner = owner?.isEmpty == false ? owner : nil
        state = j["state"]?.string.flatMap(State.init(rawValue:)) ?? .idle
        progress = min(1, max(0, j["progress"]?.double ?? 0))
    }
}

struct LegionMember: Equatable, Sendable, Identifiable {
    var id: String { callsign }
    let callsign: String
    /// cmd, eng, rev, sco.
    let role: String
    let agent: String
    let model: String?
    /// Its conversation once started (a Lead child ref).
    let ref: String?
    /// pending, starting, working, needs_you, done, idle, error, stopped, missing, withdrawn.
    let state: String
    let area: String?
    let base: String?
    let round: Int?
    /// Dollars so far.
    let cost: Double

    init?(_ j: JSONValue) {
        guard let callsign = j["callsign"]?.string, !callsign.isEmpty else { return nil }
        self.callsign = callsign
        role = j["role"]?.string ?? "eng"
        agent = j["agent"]?.string ?? ""
        model = j["model"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        ref = j["ref"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        state = j["state"]?.string ?? "pending"
        area = j["area"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        base = j["base"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        round = j["round"]?.int
        cost = j["cost"]?.double ?? 0
    }

    var isWorking: Bool { state == "working" || state == "starting" }
    var needsYou: Bool { state == "needs_you" }
}

/// A question for the person: from the commander, or a member waiting.
struct LegionAsk: Equatable, Sendable, Identifiable {
    let id: String
    /// A callsign.
    let from: String
    let text: String
    /// Answers to pick; none: the person opens the conversation.
    let options: [String]
    let at: Date
    let answer: String?
    let answeredAt: Date?
    /// budget (raise / end), rework (once_more / withdraw), or none.
    let kind: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        from = j["from"]?.string ?? ""
        text = j["text"]?.string ?? ""
        options = (j["options"]?.array ?? []).compactMap(\.string).filter { !$0.isEmpty }
        at = Lead.date(j["at"])
        answer = j["answer"]?.string
        answeredAt = j["answeredAt"]?.double.map { Date(timeIntervalSince1970: $0 / 1000) }
        kind = j["kind"]?.string
    }

    var isOpen: Bool { answeredAt == nil }
}

struct LegionTask: Equatable, Sendable {
    let callsign: String
    let what: String
    let area: String?
    /// Minutes.
    let est: Int?

    init?(_ j: JSONValue) {
        guard let callsign = j["callsign"]?.string else { return nil }
        self.callsign = callsign
        what = j["what"]?.string ?? ""
        area = j["area"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        est = j["est"]?.int
    }
}

struct LegionRound: Equatable, Sendable {
    let title: String
    let tasks: [LegionTask]

    init(_ j: JSONValue) {
        title = j["title"]?.string ?? ""
        tasks = (j["tasks"]?.array ?? []).compactMap(LegionTask.init)
    }
}

/// An operation with what the squad bar and the battle sheet draw
/// (GET /api/legion/op: `{op, squad, progress}`).
struct LegionOpView: Equatable, Sendable {
    let id: String
    let task: String
    /// The commander's conversation, a Lead ref.
    let lead: String
    /// active, won, lost.
    let state: String
    /// briefing, battle; nil on operations from before the battle.
    let phase: String?
    let paused: Bool
    /// The round in progress (1-based); 0 before the first.
    let round: Int
    let rounds: [LegionRound]
    let members: [LegionMember]
    let asks: [LegionAsk]
    let regions: [LegionRegion]
    /// Dollars so far, every member and the commander.
    let cost: Double
    let squadName: String
    /// Dollars, from the squad's orders.
    let budget: Double?
    /// Members' share of their cells taken, by callsign.
    let progress: [String: Double]

    init?(_ j: JSONValue) {
        let op = j["op"] ?? .null
        guard let id = op["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        task = op["task"]?.string ?? ""
        lead = op["lead"]?.string ?? ""
        state = op["state"]?.string ?? "active"
        phase = op["phase"]?.string
        paused = op["paused"]?.bool ?? false
        round = op["round"]?.int ?? 0
        rounds = (op["rounds"]?.array ?? []).map(LegionRound.init)
        members = (op["members"]?.array ?? []).compactMap(LegionMember.init)
        asks = (op["asks"]?.array ?? []).compactMap(LegionAsk.init)
        regions = (op["board"]?["regions"]?.array ?? []).compactMap(LegionRegion.init)
        cost = op["cost"]?.double ?? 0
        let squad = j["squad"]
        squadName = squad?["name"]?.string ?? ""
        budget = squad?["orders"]?["budget"]?.double
        var progress: [String: Double] = [:]
        for (k, v) in j["progress"]?.object ?? [:] { if let p = v.double { progress[k] = min(1, max(0, p)) } }
        self.progress = progress
    }

    var isActive: Bool { state == "active" }
    var isBriefing: Bool { phase == "briefing" }
    var openAsks: [LegionAsk] { asks.filter(\.isOpen) }

    /// The member's open question, the newest.
    func openAsk(for callsign: String) -> LegionAsk? {
        asks.last { $0.isOpen && $0.from == callsign }
    }

    /// Open questions from no member of the list (the commander's: the budget).
    var commandAsks: [LegionAsk] {
        let known = Set(members.map(\.callsign))
        return openAsks.filter { !known.contains($0.from) }
    }

    /// Who waits on the person: a member waiting, or one with an open
    /// question (the commander's too), each once.
    var needsYou: Int {
        var who = Set(members.filter(\.needsYou).map(\.callsign))
        for a in openAsks { who.insert(a.from) }
        return who.count
    }

    var working: Int { members.filter(\.isWorking).count }
}

struct LegionAPI: Sendable {
    let backend: any Backend

    /// The operation `ref` commands or fights in; nil when there is none
    /// (404, also what a Biny from before the legion answers).
    func op(ref: String) async throws -> LegionOpView? {
        let r = try await backend.get("/api/legion/op" + BinyAPI.query([("ref", ref)]))
        if r.status == 404 { return nil }
        guard let v = LegionOpView(try LeadAPI.check(r)) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return v
    }

    func answer(op: String, ask: String, answer: String) async throws {
        _ = try LeadAPI.check(try await backend.post("/api/legion/answer", json: ["op": .string(op), "ask": .string(ask), "answer": .string(answer)]))
    }

    func pause(op: String, paused: Bool) async throws {
        _ = try LeadAPI.check(try await backend.post("/api/legion/pause", json: ["op": .string(op), "paused": .bool(paused)]))
    }

    func confirm(op: String) async throws {
        _ = try LeadAPI.check(try await backend.post("/api/legion/confirm", json: ["op": .string(op)]))
    }
}
