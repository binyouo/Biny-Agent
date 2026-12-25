// A conversation's lead links, polled while its chat is on screen
// (docs/lead.md): the threads it leads, the lead that leads it, and where
// it was handed off from and to. The words the strip, cards and banners
// use live here too, so tests can read them.

import Foundation
import Observation

/// Which conversation a chat is, to the lead endpoints: its ref, and the
/// paired computer whose server is asked (nil: the one on screen).
struct LeadContext: Equatable, Hashable, Sendable {
    let ref: String
    let scope: String?

    static func biny(_ threadId: String) -> LeadContext? {
        guard !threadId.isEmpty, !threadId.hasPrefix("draft-") else { return nil }
        return LeadContext(ref: "biny:\(threadId)", scope: nil)
    }

    /// A herdr chat, asked of its own computer: the pane is that one's.
    static func herdr(pane: String, scope: String?) -> LeadContext? {
        guard !pane.isEmpty else { return nil }
        return LeadContext(ref: "herdr:\(HerdrScope.local(pane))", scope: scope)
    }
}

@MainActor
@Observable
final class LeadModel {
    /// The last links the server sent; nil before the first answer or for
    /// a chat that has none.
    private(set) var links: LeadLinks?
    /// The last action's failure, for the sheet.
    var error: String?
    private(set) var busy = false
    @ObservationIgnored private(set) var backend: (any Backend)?
    @ObservationIgnored private(set) var ref = ""
    @ObservationIgnored private let nap = PollNap()
    /// The computer's Biny can't open a thread here (it is from before
    /// that): a card goes to its chat, as it did.
    private(set) var noDetail = false

    /// The strip shows once one thread isn't archived, or while Lead mode
    /// is on: switching it from a menu must leave something on screen.
    var showsStrip: Bool { !(links?.shown.isEmpty ?? true) || leadModeOn }

    /// Polls `ref`'s links every 2 s (with the etag) until cancelled: the
    /// chat's `.task`, so only while it is on screen. While nothing changes
    /// it asks less often, up to every 8 s; an action here asks at once.
    func run(_ backend: any Backend, ref: String) async {
        if ref != self.ref { links = nil }
        self.backend = backend
        self.ref = ref
        noDetail = false
        var etag = ""
        var backoff = PollBackoff(base: 2, cap: 8)
        while !Task.isCancelled {
            var wait: Double
            do {
                let l = try await LeadAPI(backend: backend).links(ref: ref, etag: etag)
                if Task.isCancelled { return }
                if let l {
                    etag = l.etag
                    if l != links { links = l }
                }
                wait = backoff.next(changed: l != nil)
            } catch let e as APIError where e.status == 404 {
                // A server without leads yet: ask again now and then.
                if Task.isCancelled { return }
                links = nil
                wait = 30
            } catch {
                if Task.isCancelled { return }
                wait = 10
            }
            if await nap.sleep(wait) {
                etag = ""
                backoff.reset()
            }
        }
    }

    /// Fetches again at once.
    func refresh() { nap.kick() }

    /// The conversation leading the threads on screen.
    var leadRef: String { links?.lead?.ref ?? ref }

    /// A thread's row as another read gave it, before the next poll.
    func take(_ child: LeadChild) {
        let l = links?.with(child)
        if l != links { links = l }
    }

    /// The ask just answered here: hidden while the thread still reads as
    /// asking it.
    private var answeredAsk: String?
    @ObservationIgnored private var answeredClear: Task<Void, Never>?

    /// What `child` asks now.
    func ask(of child: LeadChild) -> LeadAsk? {
        guard child.state == .needsYou, let ask = child.ask, ask.id != answeredAsk else { return nil }
        return ask
    }

    func answered(_ ask: LeadAsk, _ child: LeadChild) {
        answeredAsk = ask.id
        take(child)
        answeredClear?.cancel()
        answeredClear = Task { [weak self] in
            // Still asked after this: the answer didn't take, and it shows.
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { self?.answeredAsk = nil }
        }
    }

    func detailUnsupported() { noDetail = true }

    private var api: LeadAPI? { backend.map(LeadAPI.init) }

    private func act(_ work: (LeadAPI) async throws -> Void) async -> Bool {
        guard let api else { return false }
        busy = true
        defer { busy = false }
        do {
            try await work(api)
            error = nil
            refresh()
            return true
        } catch let e as APIError where e.status == 404 {
            // A Biny from before Lead: "Route not found" says nothing.
            self.error = Lead.unsupported
            return false
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func setGoal(_ goal: String) async -> Bool {
        let ref = links?.lead?.ref ?? self.ref
        return await act { try await $0.setGoal(ref: ref, goal: goal) }
    }

    /// Lead mode on or off (Biny chats, herdr chats).
    @discardableResult
    func setLeadMode(_ on: Bool) async -> Bool {
        let ref = self.ref
        return await act { api in
            if on { try await api.start(ref: ref) } else { try await api.stop(ref: ref) }
        }
    }

    /// Lead mode for `ref` from a menu, when the chat may not be on screen
    /// (a herdr chat showing its terminal): the model takes the chat's
    /// server and ref if it has none yet.
    @discardableResult
    func setLeadMode(_ on: Bool, ref: String, backend: any Backend) async -> Bool {
        if self.backend == nil || self.ref != ref {
            if ref != self.ref { links = nil }
            self.backend = backend
            self.ref = ref
        }
        return await setLeadMode(on)
    }

    /// Lead mode as the server last said.
    var leadModeOn: Bool { links?.lead?.active == true }

    @discardableResult
    func archive(_ child: LeadChild, _ archived: Bool = true) async -> Bool {
        let lead = links?.lead?.ref ?? ref
        return await act { try await $0.archive(lead: lead, child: child.ref, archived: archived) }
    }
}

/// How a lead's threads are ordered in the strip and sheet (Discord: CHENTUOYAN).
enum LeadThreadSort: String, CaseIterable, Identifiable, Sendable {
    /// Needs you first, then active (working / starting), then errors, then
    /// finished; newest created first within each group.
    case running
    /// Newest created first (descending `#n`).
    case newest
    /// Oldest created first (ascending `#n`, original chronological order).
    case oldest
    /// Most recently active first (descending `updatedAt`).
    case recent

    static let defaultsKey = "lead.threadSort"
    static let `default`: Self = .running

    var id: String { rawValue }

    init(rawValueOrDefault raw: String?) {
        self = raw.flatMap(Self.init(rawValue:)) ?? .default
    }

    var title: String {
        switch self {
        case .running: String(localized: "lead.sort.running", defaultValue: "Running First")
        case .newest: String(localized: "lead.sort.newest", defaultValue: "Newest First")
        case .oldest: String(localized: "lead.sort.oldest", defaultValue: "Oldest First")
        case .recent: String(localized: "lead.sort.recent", defaultValue: "Recently Active")
        }
    }

    var symbol: String {
        switch self {
        case .running: "waveform.path.ecg"
        case .newest: "arrow.down"
        case .oldest: "arrow.up"
        case .recent: "clock"
        }
    }

    /// Lower sorts first in `running` mode: what needs the person, then
    /// active threads, then errors, then what waits for review, then
    /// finished / idle; what is on its way in or settled goes last.
    static func statusRank(_ state: LeadState) -> Int {
        switch state {
        case .needsYou: 0
        case .working, .starting: 1
        case .error: 2
        case .review: 3
        case .idle, .done, .stopped, .missing: 4
        case .merging: 5
        case .settled: 6
        }
    }

    /// Orders `children` by this mode with deterministic tie-breaking.
    func sort(_ children: [LeadChild]) -> [LeadChild] {
        children.sorted { Self.comesBefore($0, $1, by: self) }
    }

    static func comesBefore(_ a: LeadChild, _ b: LeadChild, by mode: Self) -> Bool {
        switch mode {
        case .running:
            let ra = statusRank(a.stands), rb = statusRank(b.stands)
            if ra != rb { return ra < rb }
            if a.n != b.n { return a.n > b.n }
            if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            return a.ref < b.ref
        case .newest:
            if a.n != b.n { return a.n > b.n }
            if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            return a.ref < b.ref
        case .oldest:
            if a.n != b.n { return a.n < b.n }
            if a.updatedAt != b.updatedAt { return a.updatedAt < b.updatedAt }
            return a.ref < b.ref
        case .recent:
            if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            if a.n != b.n { return a.n > b.n }
            return a.ref < b.ref
        }
    }

    static func load(from defaults: UserDefaults = .standard) -> Self {
        Self(rawValueOrDefault: defaults.string(forKey: defaultsKey))
    }

    static func save(_ mode: Self, to defaults: UserDefaults = .standard) {
        defaults.set(mode.rawValue, forKey: defaultsKey)
    }
}

extension LeadLinks {
    func shown(sortedBy sort: LeadThreadSort) -> [LeadChild] { sort.sort(shown) }
    func archived(sortedBy sort: LeadThreadSort) -> [LeadChild] { sort.sort(archived) }
}

// MARK: - Words and places

enum Lead {
    /// Entering, and what the person started: a strong ease-out.
    static let enter = Swarm.enter

    /// A time as the server sends it: ms since 1970, or an ISO string.
    static func date(_ j: JSONValue?) -> Date {
        if let ms = j?.double { return Date(timeIntervalSince1970: ms / 1000) }
        if let d = Swarm.date(j?.string) { return d }
        return .distantPast
    }

    static func agentTitle(_ agent: String) -> String {
        switch agent {
        case "biny": "Biny"
        default: AgentKind(rawValue: agent)?.title ?? agent
        }
    }

    static func stateLabel(_ s: LeadState) -> String {
        switch s {
        case .starting: String(localized: "lead.state.starting", defaultValue: "Starting")
        case .working: String(localized: "lead.state.working", defaultValue: "Working")
        case .needsYou: String(localized: "lead.state.needsYou", defaultValue: "Needs you")
        case .done: String(localized: "lead.state.done", defaultValue: "Done")
        case .idle: String(localized: "lead.state.idle", defaultValue: "Idle")
        case .error: String(localized: "lead.state.error", defaultValue: "Error")
        case .stopped: String(localized: "lead.state.stopped", defaultValue: "Stopped")
        case .missing: String(localized: "lead.state.missing", defaultValue: "Gone")
        case .review: String(localized: "lead.state.review", defaultValue: "In review")
        case .merging: String(localized: "lead.state.merging", defaultValue: "Merging")
        case .settled: String(localized: "lead.state.settled", defaultValue: "Settled")
        }
    }

    static func untitled(_ title: String) -> String {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? String(localized: "lead.untitled", defaultValue: "Untitled") : t
    }

    /// `3 threads`, the strip's count.
    static func threads(_ n: Int) -> String {
        n == 1 ? String(localized: "lead.thread.one", defaultValue: "1 thread")
            : String(localized: "lead.threads", defaultValue: "\(n) threads")
    }

    static func needsYou(_ n: Int) -> String {
        String(localized: "lead.nNeedsYou", defaultValue: "\(n) needs you")
    }

    static func inReview(_ n: Int) -> String {
        String(localized: "lead.nReview", defaultValue: "\(n) in review")
    }

    /// A pull request whose CI the thread couldn't get to pass.
    static let ciFailed = String(localized: "lead.ciFailed", defaultValue: "CI still fails")

    /// After the strip's count: what needs the person, else, with nothing
    /// at work, what waits for review.
    static func waits(_ links: LeadLinks) -> (words: String, onPerson: Bool)? {
        if links.needsYou > 0 { return (needsYou(links.needsYou), true) }
        if links.working == 0, links.review > 0 { return (inReview(links.review), false) }
        return nil
    }

    /// The strip's words: `3 threads · 1 needs you`.
    static func summary(_ links: LeadLinks) -> String {
        ([threads(links.shown.count)] + [waits(links)?.words].compactMap { $0 }).joined(separator: " · ")
    }

    /// `3m`: how long ago, in the card's few characters.
    static func ago(_ date: Date, now: Date = .now) -> String {
        let s = max(0, Int(now.timeIntervalSince(date)))
        if date == .distantPast { return "" }
        if s < 60 { return String(localized: "lead.ago.now", defaultValue: "now") }
        if s < 3600 { return String(localized: "lead.ago.m", defaultValue: "\(s / 60)m") }
        if s < 86_400 { return String(localized: "lead.ago.h", defaultValue: "\(s / 3600)h") }
        return String(localized: "lead.ago.d", defaultValue: "\(s / 86_400)d")
    }

    /// A card's second line: `Claude Code · Mac mini · Working · 3m`. The
    /// computer only when it is another one.
    static func meta(_ c: LeadChild, now: Date = .now) -> String {
        var parts = [agentTitle(c.agent)]
        if let computer = c.computer { parts.append(computer.label) }
        parts.append(stateLabel(c.stands))
        let t = ago(c.updatedAt, now: now)
        if !t.isEmpty { parts.append(t) }
        return parts.joined(separator: " · ")
    }

    static func ledBy(_ lead: LeadInfo) -> String {
        let title = untitled(lead.title)
        return String(localized: "lead.ledBy", defaultValue: "Led by \(title)")
    }

    static func continuedFrom(_ link: LeadLinkRef) -> String {
        let title = untitled(link.title)
        return String(localized: "lead.continuedFrom", defaultValue: "Continued from \(title)")
    }

    /// `Continued in Fix CI · Claude Code on Mac mini`.
    static func continuedIn(_ link: LeadLinkRef) -> String {
        let title = untitled(link.title)
        let agent = agentTitle(link.agent)
        let place: String
        if let computer = link.computer {
            let label = computer.label
            place = String(localized: "lead.agentOn", defaultValue: "\(agent) on \(label)")
        } else {
            place = agent
        }
        return String(localized: "lead.continuedIn", defaultValue: "Continued in \(title)") + " · " + place
    }

    /// The computer's Biny answers the lead routes with 404.
    static let unsupported = String(localized: "lead.unsupported", defaultValue: "The Biny on this computer doesn't have Lead yet. Update it, then try again.")

    static let placeholder = String(localized: "lead.placeholder", defaultValue: "Describe the goal — the lead splits it into threads")

    // MARK: Places

    /// Where a lead computer is on this phone, seen from a chat on
    /// `context` (a pairing id; nil: the computer on screen).
    enum Place: Equatable {
        /// A pairing id, nil for the computer on screen.
        case scope(String?)
        /// A computer this phone isn't paired with.
        case unpaired
    }

    /// `computer` (nil: the server's own, which is `context`'s) as a
    /// pairing. A lead computer's id is the hash of its connect code, as a
    /// pairing's push key.
    static func place(of computer: String?, context: String?, current: String?, peers: [(id: String, pushKey: String?)]) -> Place {
        guard let computer else { return .scope(context) }
        if current == computer { return .scope(nil) }
        if let p = peers.first(where: { $0.pushKey == computer }) { return .scope(p.id) }
        return .unpaired
    }

    /// Opens a lead's conversation; the reason it can't, otherwise.
    @MainActor
    static func open(_ open: LeadOpen, context: String?, app: AppModel) -> String? {
        let peers = app.peerPairings.map { (id: $0.id, pushKey: $0.pushKey) }
        let current = app.pairing?.pushKey
        let place = place(of: open.computer?.id, context: context, current: current, peers: peers)
        guard case .scope(let scope) = place else {
            let label = open.computer?.label ?? ""
            return String(localized: "lead.unpaired", defaultValue: "Pair \(label) with this phone to open it.")
        }
        if let pane = open.pane {
            app.requestedPush = true
            app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(pane, scope))
            return nil
        }
        guard let threadId = open.threadId else { return nil }
        if let scope {
            // Another computer's Biny chat: switch to it.
            guard let key = app.peerPairings.first(where: { $0.id == scope })?.pushKey else {
                return String(localized: "lead.unpaired", defaultValue: "Pair \(open.computer?.label ?? "") with this phone to open it.")
            }
            app.open(threadId: threadId, mac: key, push: true)
        } else {
            app.open(threadId: threadId, push: true)
        }
        return nil
    }
}
