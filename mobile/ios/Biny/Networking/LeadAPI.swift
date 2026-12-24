// The server's lead endpoints (`/api/lead/*`, docs/lead.md): a lead is a
// conversation that directs threads (Biny chats, herdr chats on any of the
// user's computers) instead of doing the work. Every type decodes from a
// JSONValue and tolerates fields it doesn't know.

import Foundation

/// A computer as the server names it: nil is the server's own.
struct LeadComputer: Equatable, Hashable, Sendable {
    let id: String
    let label: String

    init(id: String, label: String) { self.id = id; self.label = label }

    init?(_ j: JSONValue?) {
        guard let j, let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        label = j["label"]?.string ?? id
    }
}

/// What a client opens for a conversation.
struct LeadOpen: Equatable, Hashable, Sendable {
    var threadId: String?
    var pane: String?
    var computer: LeadComputer?

    init(threadId: String? = nil, pane: String? = nil, computer: LeadComputer? = nil) {
        self.threadId = threadId; self.pane = pane; self.computer = computer
    }

    init(_ j: JSONValue?, ref: String) {
        threadId = j?["threadId"]?.string
        pane = j?["pane"]?.string
        computer = LeadComputer(j?["computer"])
        // Read off the ref when the server left `open` out.
        if threadId == nil, pane == nil, let r = LeadRef(ref) {
            switch r {
            case .biny(let id): threadId = id
            case .herdr(let p, _): pane = p
            }
        }
    }
}

/// `biny:<threadId>`, `herdr:<pane>` or `herdr:<computerId>/<pane>`.
enum LeadRef: Equatable, Sendable {
    case biny(String)
    /// A pane, and the computer it is on (nil: the server's own).
    case herdr(String, computer: String?)

    init?(_ s: String) {
        if s.hasPrefix("biny:") {
            let id = String(s.dropFirst(5))
            guard !id.isEmpty else { return nil }
            self = .biny(id)
        } else if s.hasPrefix("herdr:") {
            let rest = String(s.dropFirst(6))
            guard !rest.isEmpty else { return nil }
            // A computer id is 16 hex; a pane id never has a slash before
            // its own (`w2:p7`, `hc:…`).
            if let slash = rest.firstIndex(of: "/") {
                let head = String(rest[..<slash])
                if head.count == 16, head.allSatisfy(\.isHexDigit) {
                    self = .herdr(String(rest[rest.index(after: slash)...]), computer: head)
                    return
                }
            }
            self = .herdr(rest, computer: nil)
        } else {
            return nil
        }
    }

    var string: String {
        switch self {
        case .biny(let id): "biny:\(id)"
        case .herdr(let pane, let computer): computer.map { "herdr:\($0)/\(pane)" } ?? "herdr:\(pane)"
        }
    }
}

enum LeadState: String, Sendable, CaseIterable {
    case starting, working, needsYou = "needs_you", done, idle, error, stopped, missing
    /// Where the work of a thread at rest stands (its `phase`, docs/lead.md,
    /// Pull requests); never a state of its own.
    case review, merging, settled

    init(_ s: String?) { self = s.flatMap(LeadState.init(rawValue:)) ?? .idle }

    /// Still at it: the strip counts these as working.
    var isActive: Bool { self == .starting || self == .working }
    var atRest: Bool { self == .done || self == .idle }
}

struct LeadChild: Identifiable, Equatable, Sendable {
    var id: String { ref }
    let ref: String
    let n: Int
    let agent: String
    let kind: String
    let computer: LeadComputer?
    let title: String
    let origin: String
    let state: LeadState
    let lastReply: String?
    /// The last change of state.
    let updatedAt: Date
    let archived: Bool
    let open: LeadOpen
    /// What it waits on the person for; nil from a Biny that doesn't say.
    let ask: LeadAsk?
    /// The pull request of its branch.
    let pr: HerdrPR?
    /// Its state as shown: at rest, where its work stands, when the server
    /// knows; waiting on the person when its pull request's CI still fails
    /// after the thread's own tries.
    let stands: LeadState
    /// Why it waits, when that is the CI.
    let ciFailed: Bool

    var isBiny: Bool { kind == "biny" }

    init?(_ j: JSONValue) {
        guard let ref = j["ref"]?.string, !ref.isEmpty else { return nil }
        self.ref = ref
        n = j["n"]?.int ?? 0
        let kind = j["kind"]?.string ?? (ref.hasPrefix("biny:") ? "biny" : "herdr")
        self.kind = kind
        agent = j["agent"]?.string ?? (kind == "biny" ? "biny" : "")
        computer = LeadComputer(j["computer"])
        title = j["title"]?.string ?? ""
        origin = j["origin"]?.string ?? "spawn"
        state = LeadState(j["state"]?.string)
        let reply = j["lastReply"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        lastReply = reply?.isEmpty == false ? reply : nil
        updatedAt = Lead.date(j["updatedAt"])
        archived = j["archived"]?.bool ?? false
        open = LeadOpen(j["open"], ref: ref)
        ask = LeadAsk(j["ask"])
        pr = j["pr"].flatMap(HerdrPR.init)
        let phase = state.atRest ? j["phase"]?.string : nil
        ciFailed = phase == "ci_failed"
        switch phase {
        case "review": stands = .review
        case "merging": stands = .merging
        case "settled": stands = .settled
        case "ci_failed": stands = .needsYou
        default: stands = state
        }
    }
}

/// What a thread asks the person: its question, an approval, or the choice
/// on a coding agent's screen (docs/lead.md, The thread's ask). Answers name
/// options by number, from 1.
struct LeadAsk: Equatable, Sendable, Identifiable {
    enum Source: String, Sendable { case question, approval, screen }

    struct Option: Equatable, Sendable {
        /// What an option does, where Biny knows.
        enum Kind: String, Sendable { case allowOnce = "allow_once", allowAlways = "allow_always", deny, text }
        let label: String
        let detail: String
        let kind: Kind?
        let checked: Bool
    }

    struct Question: Equatable, Sendable {
        let header: String
        let text: String
        let multi: Bool
        /// Takes the person's own words.
        let custom: Bool
        let secret: Bool
        let options: [Option]
    }

    let id: String
    let source: Source
    let title: String
    let detail: String
    let code: String
    let danger: Bool
    let questions: [Question]

    init?(_ j: JSONValue?) {
        guard let j, let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        source = j["source"]?.string.flatMap(Source.init(rawValue:)) ?? .question
        func words(_ k: String) -> String { j[k]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        title = words("title")
        detail = words("detail")
        code = words("code")
        danger = j["danger"]?.bool ?? false
        questions = (j["questions"]?.array ?? []).map { q in
            Question(header: q["header"]?.string ?? "",
                     text: q["question"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
                     multi: q["multi"]?.bool ?? false, custom: q["custom"]?.bool ?? false, secret: q["secret"]?.bool ?? false,
                     options: (q["options"]?.array ?? []).map { o in
                         Option(label: o["label"]?.string ?? "", detail: o["description"]?.string ?? "",
                                kind: o["kind"]?.string.flatMap(Option.Kind.init(rawValue:)), checked: o["checked"]?.bool ?? false)
                     })
        }
        guard !questions.isEmpty else { return nil }
    }

    /// One question with one answer: a tap on an option is all of it.
    var atOnce: Bool { questions.count == 1 && !questions[0].multi }

    /// The ask in one line, for the thread's card.
    var line: String {
        func one(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        if source == .question, let q = questions.first(where: { !$0.text.isEmpty }) { return one(q.text) }
        let parts = [title, code].map(one).filter { !$0.isEmpty }
        return parts.isEmpty ? one(questions[0].text) : parts.joined(separator: " · ")
    }
}

/// One question's answer.
struct LeadAskAnswer: Equatable, Sendable {
    var selected: [Int] = []
    var text = ""

    var json: JSONValue {
        var o: [String: JSONValue] = ["selected": .array(selected.map { .number(Double($0)) })]
        if !text.isEmpty { o["text"] = .string(text) }
        return .object(o)
    }
}

/// A thread opened in the lead's sheet (GET /api/lead/detail).
struct LeadDetail: Equatable, Sendable {
    var child: LeadChild
    /// Its last message, whole.
    let says: String?
    let pr: HerdrPR?

    init?(_ j: JSONValue) {
        guard let c = j["child"].flatMap(LeadChild.init) else { return nil }
        child = c
        let s = j["says"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        says = s?.isEmpty == false ? s : nil
        pr = j["pr"].flatMap(HerdrPR.init)
    }
}

struct LeadInfo: Equatable, Sendable {
    let ref: String
    let title: String
    let goal: String
    let active: Bool
    let createdAt: Date
    let open: LeadOpen

    init?(_ j: JSONValue?) {
        guard let j, let ref = j["ref"]?.string, !ref.isEmpty else { return nil }
        self.ref = ref
        title = j["title"]?.string ?? ""
        goal = j["goal"]?.string ?? ""
        active = j["active"]?.bool ?? false
        createdAt = Lead.date(j["createdAt"])
        open = LeadOpen(j["open"], ref: ref)
    }
}

/// The other end of a handoff.
struct LeadLinkRef: Equatable, Sendable, Identifiable {
    var id: String { ref }
    let ref: String
    let agent: String
    let kind: String
    let computer: LeadComputer?
    let title: String
    let at: Date
    let open: LeadOpen

    init?(_ j: JSONValue?) {
        guard let j, let ref = j["ref"]?.string, !ref.isEmpty else { return nil }
        self.ref = ref
        let kind = j["kind"]?.string ?? (ref.hasPrefix("biny:") ? "biny" : "herdr")
        self.kind = kind
        agent = j["agent"]?.string ?? (kind == "biny" ? "biny" : "")
        computer = LeadComputer(j["computer"])
        title = j["title"]?.string ?? ""
        at = Lead.date(j["at"])
        open = LeadOpen(j["open"], ref: ref)
    }
}

/// Everything a chat view shows about its links (GET /api/lead/links).
struct LeadLinks: Equatable, Sendable {
    let etag: String
    let ref: String
    let lead: LeadInfo?
    private(set) var children: [LeadChild]
    let ledBy: LeadInfo?
    let handoffFrom: LeadLinkRef?
    let handoffTo: [LeadLinkRef]

    init?(_ j: JSONValue) {
        guard j.object != nil, j["unchanged"]?.bool != true else { return nil }
        etag = j["etag"]?.string ?? ""
        ref = j["ref"]?.string ?? ""
        lead = LeadInfo(j["lead"])
        children = (j["children"]?.array ?? []).compactMap(LeadChild.init).sorted { $0.n < $1.n }
        ledBy = LeadInfo(j["ledBy"])
        handoffFrom = LeadLinkRef(j["handoffFrom"])
        handoffTo = (j["handoffTo"]?.array ?? []).compactMap(LeadLinkRef.init)
    }

    /// The same links with one thread's row as an answer gave it.
    func with(_ child: LeadChild) -> LeadLinks {
        var l = self
        l.children = children.map { $0.ref == child.ref ? child : $0 }
        return l
    }

    /// The threads the cards show.
    var shown: [LeadChild] { children.filter { !$0.archived } }
    var archived: [LeadChild] { children.filter(\.archived) }
    var needsYou: Int { shown.filter { $0.stands == .needsYou }.count }
    var working: Int { shown.filter { $0.stands.isActive }.count }
    var review: Int { shown.filter { $0.stands == .review }.count }
    var done: Int { shown.filter { [.done, .merging, .settled].contains($0.stands) }.count }
    /// Where the conversation went last.
    var latestHandoff: LeadLinkRef? { handoffTo.max { $0.at < $1.at } }
}

struct LeadSummary: Identifiable, Equatable, Sendable {
    var id: String { ref }
    let ref: String
    let title: String
    let goal: String
    let active: Bool
    let open: LeadOpen
    let total: Int, working: Int, needsYou: Int, done: Int
    /// Biny child thread IDs belonging to this lead (from `children: ["biny:..."]`).
    let childThreadIds: [String]

    init?(_ j: JSONValue) {
        guard let ref = j["ref"]?.string, !ref.isEmpty else { return nil }
        self.ref = ref
        title = j["title"]?.string ?? ""
        goal = j["goal"]?.string ?? ""
        active = j["active"]?.bool ?? false
        open = LeadOpen(j["open"], ref: ref)
        let c = j["counts"]
        total = c?["total"]?.int ?? 0
        working = c?["working"]?.int ?? 0
        needsYou = c?["needs_you"]?.int ?? 0
        done = c?["done"]?.int ?? 0
        let selfBiny = ref.hasPrefix("biny:") ? String(ref.dropFirst(5)) : nil
        childThreadIds = (j["children"]?.array ?? []).compactMap { v in
            guard let s = v.string, s.hasPrefix("biny:") else { return nil }
            let tid = String(s.dropFirst(5))
            return (!tid.isEmpty && tid != selfBiny) ? tid : nil
        }
    }
}

/// What the Hand off sheet offers (GET /api/lead/targets).
struct LeadTargets: Equatable, Sendable {
    struct Agent: Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let installed: Bool
    }
    struct Computer: Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let state: String
        /// Coding agents on this computer when the server probed it; nil when unknown.
        let agents: [Agent]?
        /// Not reachable now: offered, but dimmed.
        var isOffline: Bool { state == "offline" || state == "unreachable" }
    }
    let agents: [Agent]
    let computers: [Computer]
    let computer: String?
    let cwd: String?
    let projectId: String?
    let defaultAgent: String

    init(_ j: JSONValue) {
        let decodeAgents: ([JSONValue]) -> [Agent] = { list in
            list.compactMap { a in
                guard let id = a["id"]?.string else { return nil }
                return Agent(id: id, label: a["label"]?.string ?? Lead.agentTitle(id), installed: a["installed"]?.bool ?? true)
            }
        }
        agents = decodeAgents(j["agents"]?.array ?? [])
        computers = (j["computers"]?.array ?? []).compactMap { c in
            guard let id = c["id"]?.string, !id.isEmpty else { return nil }
            let remote = c["agents"]?.array.map(decodeAgents)
            return Computer(id: id, label: c["label"]?.string ?? id, state: c["state"]?.string ?? "", agents: remote)
        }
        let computer = j["computer"]?.string
        self.computer = computer?.isEmpty == false ? computer : nil
        let cwd = j["cwd"]?.string
        self.cwd = cwd?.isEmpty == false ? cwd : nil
        projectId = j["projectId"]?.string
        defaultAgent = j["defaultAgent"]?.string ?? "biny"
    }

    var installedAgents: [Agent] { agents.filter(\.installed) }

    /// Installed agents offered when `computerId` is chosen (`nil` = this computer).
    /// Keeps Biny available alongside the chosen computer's installed coding agents.
    func installedAgents(for computerId: String?) -> [Agent] {
        guard let computerId, let remote = computers.first(where: { $0.id == computerId })?.agents else {
            return installedAgents
        }
        var out: [Agent] = []
        if let biny = agents.first(where: { $0.id == "biny" && $0.installed }) {
            out.append(biny)
        }
        out.append(contentsOf: remote.filter { $0.installed && $0.id != "biny" })
        return out
    }

    /// Reconciles `current` against the agents offered on `computerId`, staying on a
    /// coding agent when switching computers so the Computer picker stays in view.
    func reconciledAgent(current: String, for computerId: String?) -> String {
        let list = installedAgents(for: computerId)
        let coding = !current.isEmpty && current != "biny"
        if (computerId == nil || coding), list.contains(where: { $0.id == current }) { return current }
        if computerId != nil || coding {
            if defaultAgent != "biny", list.contains(where: { $0.id == defaultAgent }) { return defaultAgent }
            if let firstCoding = list.first(where: { $0.id != "biny" }) { return firstCoding.id }
        }
        if list.contains(where: { $0.id == defaultAgent }) { return defaultAgent }
        return list.first?.id ?? ""
    }


    /// Merges a probed computer's agents from a follow-up `/api/lead/targets?computer=...` call.
    func mergingAgents(from fresh: LeadTargets, for computerId: String) -> LeadTargets {
        guard let probed = fresh.computers.first(where: { $0.id == computerId })?.agents else { return self }
        let merged = computers.map { c in
            c.id == computerId ? Computer(id: c.id, label: c.label, state: c.state, agents: probed) : c
        }
        return LeadTargets(agents: agents, computers: merged, computer: computer, cwd: cwd, projectId: projectId, defaultAgent: defaultAgent)
    }

    init(agents: [Agent], computers: [Computer], computer: String? = nil, cwd: String?, projectId: String?, defaultAgent: String) {
        self.agents = agents
        self.computers = computers
        self.computer = computer
        self.cwd = cwd
        self.projectId = projectId
        self.defaultAgent = defaultAgent
    }
}

struct LeadHandoffResult: Equatable, Sendable {
    let target: LeadLinkRef
    let child: LeadChild?

    init?(_ j: JSONValue) {
        guard let target = LeadLinkRef(j["target"]) else { return nil }
        self.target = target
        child = j["child"].flatMap(LeadChild.init)
    }
}

/// Where a handoff goes.
struct LeadHandoffTarget: Equatable, Sendable {
    var agent: String
    var computer: String?
    var cwd: String?
    var workspace: String?
    var projectId: String?
    var model: String?

    var json: JSONValue {
        var o: [String: JSONValue] = ["agent": .string(agent)]
        if let computer { o["computer"] = .string(computer) }
        if let cwd, !cwd.isEmpty { o["cwd"] = .string(cwd) }
        if let workspace { o["workspace"] = .string(workspace) }
        if let projectId { o["projectId"] = .string(projectId) }
        if let model { o["model"] = .string(model) }
        return .object(o)
    }
}

struct LeadAPI: Sendable {
    let backend: any Backend

    /// The links of `ref`; nil when nothing changed since `etag`.
    func links(ref: String, etag: String? = nil) async throws -> LeadLinks? {
        let r = try await backend.get("/api/lead/links" + BinyAPI.query([("ref", ref), ("etag", etag?.isEmpty == false ? etag : nil)]))
        let j = try Self.check(r)
        if j["unchanged"]?.bool == true { return nil }
        guard let links = LeadLinks(j) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return links
    }

    func all() async throws -> [LeadSummary] {
        let j = try Self.check(try await backend.get("/api/lead/all"))
        return (j["leads"]?.array ?? []).compactMap(LeadSummary.init)
    }

    @discardableResult
    func start(ref: String, goal: String? = nil, title: String? = nil) async throws -> LeadInfo {
        var body: [String: JSONValue] = ["ref": .string(ref)]
        if let goal { body["goal"] = .string(goal) }
        if let title { body["title"] = .string(title) }
        return try info(try await backend.post("/api/lead/start", json: .object(body)))
    }

    @discardableResult
    func stop(ref: String) async throws -> LeadInfo {
        try info(try await backend.post("/api/lead/stop", json: ["ref": .string(ref)]))
    }

    @discardableResult
    func setGoal(ref: String, goal: String) async throws -> LeadInfo {
        try info(try await backend.post("/api/lead/goal", json: ["ref": .string(ref), "goal": .string(goal)]))
    }

    func spawn(lead: String, title: String, brief: String, agent: String? = nil, computer: String? = nil,
               cwd: String? = nil, workspace: String? = nil, projectId: String? = nil, model: String? = nil) async throws -> LeadChild {
        var body: [String: JSONValue] = ["lead": .string(lead), "title": .string(title), "brief": .string(brief)]
        for (k, v) in [("agent", agent), ("computer", computer), ("cwd", cwd), ("workspace", workspace), ("projectId", projectId), ("model", model)] {
            if let v { body[k] = .string(v) }
        }
        return try child(try await backend.post("/api/lead/spawn", json: .object(body)))
    }

    /// Whether the message steered a turn under way.
    @discardableResult
    func send(child: String, text: String, lead: String? = nil) async throws -> Bool {
        var body: [String: JSONValue] = ["child": .string(child), "text": .string(text)]
        if let lead { body["lead"] = .string(lead) }
        let j = try Self.check(try await backend.post("/api/lead/send", json: .object(body)))
        return j["steered"]?.bool ?? false
    }

    func wait(children: [String], any: Bool = false, timeoutMs: Int? = nil, lead: String? = nil) async throws -> (children: [LeadChild], timedOut: Bool) {
        var body: [String: JSONValue] = ["children": .array(children.map(JSONValue.string)), "any": .bool(any)]
        if let timeoutMs { body["timeoutMs"] = .number(Double(min(timeoutMs, 280_000))) }
        if let lead { body["lead"] = .string(lead) }
        let j = try Self.check(try await backend.post("/api/lead/wait", json: .object(body)))
        return ((j["children"]?.array ?? []).compactMap(LeadChild.init), j["timedOut"]?.bool ?? false)
    }

    func read(child: String, limit: Int? = nil) async throws -> (title: String, state: LeadState, text: String) {
        let j = try Self.check(try await backend.get("/api/lead/read" + BinyAPI.query([("child", child), ("limit", limit.map(String.init))])))
        return (j["title"]?.string ?? "", LeadState(j["state"]?.string), j["text"]?.string ?? "")
    }

    func attach(lead: String, child ref: String) async throws -> LeadChild {
        try child(try await backend.post("/api/lead/attach", json: ["lead": .string(lead), "child": .string(ref)]))
    }

    @discardableResult
    func archive(lead: String, child ref: String, archived: Bool = true) async throws -> LeadChild {
        try child(try await backend.post("/api/lead/archive", json: ["lead": .string(lead), "child": .string(ref), "archived": .bool(archived)]))
    }

    /// A thread as the sheet shows it opened.
    func detail(lead: String, child: String) async throws -> LeadDetail {
        let r = try await backend.get("/api/lead/detail" + BinyAPI.query([("lead", lead), ("child", child)]))
        guard let d = LeadDetail(try Self.check(r)) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return d
    }

    /// Answers what a thread asks, one answer per question. 409: it asks
    /// something else by now, and nothing was sent.
    func answer(lead: String, child ref: String, ask: String, answers: [LeadAskAnswer]) async throws -> LeadChild {
        try child(try await backend.post("/api/lead/answer", json: [
            "lead": .string(lead), "child": .string(ref), "ask": .string(ask), "answers": .array(answers.map(\.json)),
        ]))
    }

    func handoff(from: String, to: LeadHandoffTarget, note: String? = nil) async throws -> LeadHandoffResult {
        var body: [String: JSONValue] = ["from": .string(from), "to": to.json]
        if let note, !note.isEmpty { body["note"] = .string(note) }
        let r = try await backend.post("/api/lead/handoff", json: .object(body))
        guard let out = LeadHandoffResult(try Self.check(r)) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return out
    }

    func targets(ref: String?, computer: String? = nil) async throws -> LeadTargets {
        LeadTargets(try Self.check(try await backend.get("/api/lead/targets" + BinyAPI.query([("ref", ref), ("computer", computer)]))))
    }

    // MARK: Answers

    /// The answer's JSON, or the server's `{error}` thrown.
    static func check(_ r: HTTPResponse) throws -> JSONValue {
        guard r.isOK else {
            let message = r.json?["error"]?.string ?? r.json?["error"]?["message"]?.string ?? "HTTP \(r.status)"
            throw APIError(status: r.status, message: message)
        }
        return r.json ?? .object([:])
    }

    private func info(_ r: HTTPResponse) throws -> LeadInfo {
        guard let i = LeadInfo(try Self.check(r)) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return i
    }

    private func child(_ r: HTTPResponse) throws -> LeadChild {
        guard let c = LeadChild(try Self.check(r)) else { throw APIError(status: r.status, message: "Unexpected answer") }
        return c
    }
}
