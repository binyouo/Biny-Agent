// The swarm a herdr chat belongs to (electron/swarm, docs/swarm.md): a
// coordinator agent that ran `/swarm`, the workers it started in other
// panes, and the board they talk on with @mentions. Read from
// GET /api/herdr/swarm?pane=, every two seconds while the chat is open
// and in a swarm; the person posts to the board as `you`. The desktop's
// counterpart is desktop-native/internal/app/hdc_swarm.go.

import SwiftUI

// MARK: - What the server says (SwarmService.snapshot)

struct SwarmSnapshot: Equatable, Sendable {
    struct Info: Equatable, Sendable {
        var id: String
        var title: String
        var createdAt: Date?
        var done: Done?
        var counts: [String: Int]
        var stalls: Int
    }

    struct Done: Equatable, Sendable {
        var seq: Int
        var summary: String
    }

    struct Member: Equatable, Sendable, Identifiable {
        var name: String
        var role: String
        var pane: String
        var agent: String
        var model: String
        var parent: String
        var group: String
        var state: String
        var done: Bool
        var posts: Int
        var activity: String
        var unread: Int
        var brief: String
        var id: String { name }
        var isCoordinator: Bool { role == Swarm.coordinator }
        var isKilled: Bool { state == "killed" }
    }

    struct Post: Equatable, Sendable, Identifiable {
        var seq: Int
        var agent: String
        var text: String
        var time: Date?
        var channel: String
        var to: [String]
        var kind: String
        var id: Int { seq }
        func names(_ who: String) -> Bool { to.contains(who) }
    }

    struct Edge: Equatable, Sendable {
        var from: String
        var to: String
        var count: Int
        var last: Int
    }

    struct Thread: Equatable, Sendable {
        var id: String
        var title: String
        var goal: String
        var tasks: [String]
    }

    struct Plan: Equatable, Sendable {
        var goalTitle: String
        var goalLine: String
        var tasks: [String: String]
        var threads: [Thread]
    }

    var etag: String
    var me: String
    var total: Int
    var info: Info
    var members: [Member]
    var posts: [Post]
    var edges: [Edge]
    var channels: [String]
    var plan: Plan?

    /// A full snapshot; nil for `{swarm:null}`, `{unchanged:true}` or anything unreadable.
    init?(_ j: JSONValue?) {
        guard let j, let s = j["swarm"], let id = s["id"]?.string else { return nil }
        etag = j["etag"]?.string ?? ""
        me = j["me"]?.string ?? ""
        info = Info(id: id, title: s["title"]?.string ?? "", createdAt: Swarm.date(s["createdAt"]?.string),
                    done: s["done"]?.object.map { Done(seq: $0["seq"]?.int ?? 0, summary: $0["summary"]?.string ?? "") },
                    counts: (s["counts"]?.object ?? [:]).compactMapValues(\.int), stalls: s["stalls"]?.int ?? 0)
        members = (j["members"]?.array ?? []).compactMap { m in
            guard let name = m["name"]?.string else { return nil }
            return Member(name: name, role: m["role"]?.string ?? "worker", pane: m["pane"]?.string ?? "", agent: m["agent"]?.string ?? "",
                          model: m["model"]?.string ?? "", parent: m["parent"]?.string ?? "", group: m["group"]?.string ?? "",
                          state: m["state"]?.string ?? "waiting", done: m["done"]?.bool ?? false, posts: m["posts"]?.int ?? 0,
                          activity: m["activity"]?.string ?? "", unread: m["unread"]?.int ?? 0, brief: m["brief"]?.string ?? "")
        }
        posts = (j["posts"]?.array ?? []).compactMap { p in
            guard let seq = p["seq"]?.int else { return nil }
            return Post(seq: seq, agent: p["agent"]?.string ?? "", text: p["text"]?.string ?? "", time: Swarm.date(p["time"]?.string),
                        channel: p["channel"]?.string ?? "", to: (p["to"]?.array ?? []).compactMap(\.string), kind: p["kind"]?.string ?? "")
        }
        total = j["total"]?.int ?? posts.count
        edges = (j["edges"]?.array ?? []).compactMap { e in
            guard let from = e["from"]?.string, let to = e["to"]?.string else { return nil }
            return Edge(from: from, to: to, count: e["count"]?.int ?? 1, last: e["last"]?.int ?? 0)
        }
        channels = (j["channels"]?.array ?? []).compactMap { c in
            // A channel is `{name, archived?}`; an older Mac may send the name alone.
            if let name = c.string { return name }
            guard let name = c["name"]?.string, c["archived"]?.bool != true else { return nil }
            return name
        }
        if let p = j["plan"], p.object != nil {
            plan = Plan(goalTitle: p["goal"]?["title"]?.string ?? "", goalLine: p["goal"]?["line"]?.string ?? "",
                        tasks: (p["tasks"]?.object ?? [:]).compactMapValues(\.string),
                        threads: (p["threads"]?.array ?? []).enumerated().map { i, t in
                            Thread(id: t["id"]?.string ?? "\(i)", title: t["title"]?.string ?? "", goal: t["goal"]?.string ?? "",
                                   tasks: (t["tasks"]?.array ?? []).compactMap(\.string))
                        })
        }
    }

    func member(_ name: String) -> Member? { members.first { $0.name == name } }

    /// The members that do the work, in the order they joined.
    var workers: [Member] { members.filter { !$0.isCoordinator && !$0.isKilled } }

    var doneCount: Int { workers.filter(\.done).count }

    var title: String {
        if !info.title.isEmpty { return info.title }
        if let t = plan?.goalTitle, !t.isEmpty { return t }
        return String(localized: "swarm.untitled", defaultValue: "Swarm")
    }

    func count(_ state: String) -> Int {
        state == "working" ? (info.counts["working"] ?? 0) + (info.counts["starting"] ?? 0) : info.counts[state] ?? 0
    }

    /// Posts naming the person since they last posted.
    var mentions: Int {
        var n = 0
        for p in posts.reversed() {
            if p.agent == Swarm.you { break }
            if p.names(Swarm.you) { n += 1 }
        }
        return n
    }

    var blocked: Int { members.filter { $0.state == "blocked" }.count }

    /// Whether the person's attention is wanted: a member waits on them, or a post names them.
    var needsYou: Bool { info.done == nil && mentions + blocked > 0 }

    /// The members as the Members tab lists them: the coordinator, then each
    /// worker followed by its own helpers; the killed last.
    func tree() -> [(member: Member, depth: Int)] {
        var kids: [String: [Member]] = [:]
        var roots: [Member] = []
        var killed: [Member] = []
        for m in members {
            if m.isKilled {
                killed.append(m)
            } else if m.isCoordinator || m.parent.isEmpty || member(m.parent) == nil {
                roots.append(m)
            } else {
                kids[m.parent, default: []].append(m)
            }
        }
        roots = roots.filter(\.isCoordinator) + roots.filter { !$0.isCoordinator }
        var out: [(Member, Int)] = []
        var seen = Set<String>()
        func walk(_ m: Member, _ d: Int) {
            guard seen.insert(m.name).inserted else { return }
            out.append((m, d))
            for k in kids[m.name] ?? [] { walk(k, d + 1) }
        }
        for m in roots { walk(m, !m.isCoordinator && m.parent == Swarm.coordinator ? 1 : 0) }
        // Helpers whose parent was killed still show.
        for (_, list) in kids { for k in list where !seen.contains(k.name) { walk(k, 1) } }
        for m in killed { out.append((m, 0)) }
        return out
    }

    struct Section: Identifiable {
        var id: String
        var title: String
        var goal: String
        var members: [Member]
    }

    /// The plan's threads with their members, then any worker no thread
    /// names; with no plan, one section of every worker.
    func sections() -> [Section] {
        var out: [Section] = []
        var placed = Set<String>()
        for t in plan?.threads ?? [] {
            var sec = Section(id: t.id, title: t.title.isEmpty ? t.id : t.title, goal: t.goal, members: [])
            for raw in t.tasks {
                let name = raw.hasPrefix("@") ? String(raw.dropFirst()).lowercased() : raw.lowercased()
                if let m = member(name), placed.insert(name).inserted { sec.members.append(m) }
                // A thread naming a group takes its members.
                for m in members where m.group == name && placed.insert(m.name).inserted { sec.members.append(m) }
            }
            if !sec.members.isEmpty { out.append(sec) }
        }
        let rest = members.filter { !$0.isCoordinator && !$0.isKilled && !placed.contains($0.name) }
        if !rest.isEmpty {
            out.append(Section(id: "rest", title: out.isEmpty ? String(localized: "swarm.tasks", defaultValue: "Tasks") : String(localized: "swarm.other", defaultValue: "Other"),
                               goal: "", members: rest))
        }
        return out
    }

    func task(for m: Member) -> String {
        if let t = plan?.tasks[m.name], !t.isEmpty { return t }
        return m.brief
    }
}

// MARK: - Shared bits

enum Swarm {
    static let you = "you"
    static let monitor = "monitor"
    static let coordinator = "coordinator"

    /// Entering and anything the person started: a strong ease-out.
    static let enter = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.24)
    /// Moving or morphing in place: a strong ease-in-out.
    static let morph = Animation.timingCurve(0.77, 0, 0.175, 1, duration: 0.28)

    private nonisolated(unsafe) static let isoFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private nonisolated(unsafe) static let iso = ISO8601DateFormatter()
    private static let lock = NSLock()

    static func date(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        return lock.withLock { isoFrac.date(from: s) ?? iso.date(from: s) }
    }

    static func stateLabel(_ state: String) -> String {
        switch state {
        case "working": String(localized: "swarm.state.working", defaultValue: "Working")
        case "waiting": String(localized: "swarm.state.waiting", defaultValue: "Waiting")
        case "blocked": String(localized: "swarm.state.blocked", defaultValue: "Needs you")
        case "starting": String(localized: "swarm.state.starting", defaultValue: "Starting")
        case "stopped": String(localized: "swarm.state.stopped", defaultValue: "Stopped")
        case "killed": String(localized: "swarm.state.killed", defaultValue: "Killed")
        default: state
        }
    }

    /// A state's dot. Monochrome: the accent only for what waits on the person.
    static func stateColor(_ state: String) -> Color {
        switch state {
        case "working": Theme.Text.primary
        case "blocked": Theme.accent
        case "starting": Theme.Text.secondary
        case "stopped", "killed": Theme.Text.secondary.opacity(0.35)
        default: Theme.Text.secondary.opacity(0.55)
        }
    }

    static func stateLabelColor(_ state: String) -> Color {
        switch state {
        case "blocked": Theme.accent
        case "working": Theme.Text.primary.opacity(0.75)
        default: Theme.Text.secondary.opacity(0.8)
        }
    }

    /// A working member's breath: 0…1 over 1.6 s.
    static func pulse(_ now: Date, _ phase: Double) -> Double {
        let t = now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6 + phase
        return 0.5 - 0.5 * cos(2 * .pi * t)
    }

    static func initial(_ name: String) -> String {
        name.first.map { String($0).uppercased() } ?? "?"
    }

    static func displayName(_ name: String) -> String {
        name == you ? String(localized: "swarm.you", defaultValue: "You") : name
    }

    nonisolated(unsafe) static let clock: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()
}

// MARK: - Following the swarm

@MainActor
@Observable
final class SwarmModel {
    private(set) var snap: SwarmSnapshot?
    /// Posts that came in after the first read, and when: the board's rise
    /// and the graph's travelling dots.
    private(set) var arrived: [Int: Date] = [:]
    private(set) var sending = false
    var error: String?
    @ObservationIgnored private var seen = 0
    @ObservationIgnored private let nap = PollNap()
    @ObservationIgnored private var backend: (any Backend)?

    /// Follows the pane's swarm until cancelled: every 2 s while there is
    /// one, every 5 s while there is none (a /swarm may start one any
    /// time), every 10 s when the Mac doesn't answer or predates swarms.
    /// A swarm that has gone quiet is read less often, up to every 6 s.
    func run(_ backend: any Backend, pane: String) async {
        self.backend = backend
        var etag = ""
        var backoff = PollBackoff(base: 2, cap: 6)
        while !Task.isCancelled {
            var c = URLComponents()
            c.path = "/api/herdr/swarm"
            c.queryItems = [URLQueryItem(name: "pane", value: pane)] + (etag.isEmpty ? [] : [URLQueryItem(name: "etag", value: etag)])
            var wait: Double = 2
            let r = try? await backend.get(c.string ?? c.path)
            if Task.isCancelled { return }
            if let r, r.isOK, let j = r.json {
                if j["unchanged"]?.bool == true {
                    wait = backoff.next(changed: false)
                } else if let s = SwarmSnapshot(j) {
                    etag = s.etag
                    apply(s)
                    wait = backoff.next(changed: true)
                } else {
                    etag = ""
                    wait = 5
                    if snap != nil { withAnimation(Swarm.enter) { snap = nil } }
                }
            } else {
                wait = 10
            }
            if await nap.sleep(wait) {
                etag = ""
                backoff.reset()
            }
        }
    }

    func apply(_ s: SwarmSnapshot) {
        let now = Date()
        arrived = arrived.filter { now.timeIntervalSince($0.value) < 3 }
        let first = snap?.info.id != s.info.id
        let top = s.posts.map(\.seq).max() ?? 0
        if !first {
            for p in s.posts where p.seq > seen { arrived[p.seq] = now }
        }
        seen = first ? top : max(seen, top)
        if snap == nil {
            withAnimation(Swarm.enter) { snap = s }
        } else if snap != s {
            snap = s
        }
    }

    func refresh() { nap.kick() }

    func post(_ text: String, channel: String?) async -> Bool {
        guard let id = snap?.info.id else { return false }
        var body: [String: JSONValue] = ["as": .string(Swarm.you), "id": .string(id), "text": .string(text)]
        if let channel, channel != "main", !channel.isEmpty { body["channel"] = .string(channel) }
        return await call("/api/herdr/swarm/post", .object(body))
    }

    func kill(_ name: String) async {
        guard let id = snap?.info.id else { return }
        _ = await call("/api/herdr/swarm/kill", ["as": .string(Swarm.you), "id": .string(id), "name": .string(name)])
    }

    func end() async {
        guard let id = snap?.info.id else { return }
        _ = await call("/api/herdr/swarm/end", ["id": .string(id)])
    }

    /// An action as the person, then the swarm read again.
    private func call(_ path: String, _ body: JSONValue) async -> Bool {
        guard let backend else { return false }
        sending = true
        error = nil
        defer {
            sending = false
            refresh()
        }
        do {
            let r = try await backend.post(path, json: body)
            if r.isOK { return true }
            error = r.json?["error"]?["message"]?.string ?? "HTTP \(r.status)"
        } catch {
            self.error = error.localizedDescription
        }
        return false
    }

    #if DEBUG
    /// A snapshot set straight, for the design fixtures.
    func devSet(_ s: SwarmSnapshot) { apply(s) }
    #endif
}
