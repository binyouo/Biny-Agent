// The legion operation a conversation belongs to (docs/legion.md, "The
// battle"): fetched while its chat is on screen, again on every
// `legion_changed`, and the person's answers to it. The words the squad
// bar and the battle sheet use live here too, so tests can read them.

import Foundation
import Observation

/// Where a chat's operation is asked: its ref on the computer that shows
/// it, and, for a herdr chat on another computer, the ref the paired Mac's
/// legion knows it by (`herdr:<computerId>/<pane>`), since a squad's
/// members may run on any of the user's computers.
struct LegionContext: Equatable, Hashable, Sendable {
    struct Target: Equatable, Hashable, Sendable {
        let ref: String
        /// A pairing id; nil: the computer on screen.
        let scope: String?
    }

    let targets: [Target]

    static func biny(_ threadId: String) -> LegionContext? {
        guard let lead = LeadContext.biny(threadId) else { return nil }
        return LegionContext(targets: [Target(ref: lead.ref, scope: nil)])
    }

    /// A herdr chat: asked of its own computer, then, when that is another
    /// one (`computerId`: its push key), of the Mac on screen.
    static func herdr(pane: String, scope: String?, computerId: String?) -> LegionContext? {
        guard let lead = LeadContext.herdr(pane: pane, scope: scope) else { return nil }
        var targets = [Target(ref: lead.ref, scope: scope)]
        if scope != nil, let computerId, !computerId.isEmpty {
            targets.append(Target(ref: "herdr:\(computerId)/\(HerdrScope.local(pane))", scope: nil))
        }
        return LegionContext(targets: targets)
    }
}

@MainActor
@Observable
final class LegionModel {
    /// The operation as last fetched; nil for a chat in none.
    private(set) var view: LegionOpView?
    /// The last action's failure, for the sheet.
    var error: String?
    /// What is being sent: an ask's id, "pause" or "go".
    private(set) var sending: String?
    @ObservationIgnored private var backend: (any Backend)?
    /// The pairing whose server answered (nil: the one on screen): where
    /// a member's conversation is opened from.
    @ObservationIgnored private(set) var scope: String?
    @ObservationIgnored private var key: LegionContext?
    @ObservationIgnored private let nap = PollNap()

    /// The bar shows while the operation is under way.
    var shows: Bool { view?.isActive == true }

    /// Fetches the operation until cancelled (the chat's `.task`, so only
    /// while it is on screen): at once, on every `refresh()` (the socket's
    /// `legion_changed`), and now and then besides, since another
    /// computer's socket isn't this phone's.
    func run(_ context: LegionContext, backend: (String?) -> (any Backend)?) async {
        if context != key { view = nil }
        key = context
        var backoff = PollBackoff(base: 8, cap: 30)
        while !Task.isCancelled {
            var wait: Double = 90
            var found: LegionOpView?
            var failed = false
            for t in context.targets {
                guard let b = backend(t.scope) else { continue }
                do {
                    if let v = try await LegionAPI(backend: b).op(ref: t.ref) {
                        found = v
                        self.backend = b
                        scope = t.scope
                        break
                    }
                } catch {
                    failed = true
                }
            }
            if Task.isCancelled { return }
            if let found {
                let changed = found != view
                if changed { view = found }
                wait = found.isActive ? backoff.next(changed: changed) : 90
            } else if failed {
                // The link may be down: keep what was shown, ask again soon.
                wait = 15
            } else {
                view = nil
            }
            if await nap.sleep(wait) { backoff.reset() }
        }
    }

    /// Fetches again at once.
    func refresh() { nap.kick() }

    private func act(_ what: String, _ work: (LegionAPI, String) async throws -> Void) async -> Bool {
        guard let backend, let op = view?.id else { return false }
        sending = what
        defer { sending = nil }
        do {
            try await work(LegionAPI(backend: backend), op)
            error = nil
            refresh()
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func answer(_ ask: LegionAsk, _ answer: String) async -> Bool {
        await act(ask.id) { try await $0.answer(op: $1, ask: ask.id, answer: answer) }
    }

    @discardableResult
    func setPaused(_ paused: Bool) async -> Bool {
        await act("pause") { try await $0.pause(op: $1, paused: paused) }
    }

    @discardableResult
    func go() async -> Bool {
        await act("go") { try await $0.confirm(op: $1) }
    }
}

// MARK: - Words

enum Legion {
    /// `alpha` → `Alpha`, `x-ray` → `X-Ray`, as the server writes them.
    static func callsign(_ s: String) -> String {
        var out = ""
        var up = true
        for c in s {
            out.append(up ? Character(c.uppercased()) : c)
            up = c == "-"
        }
        return out
    }

    static func role(_ r: String) -> String {
        switch r {
        case "cmd": String(localized: "legion.role.cmd", defaultValue: "Commander")
        case "rev": String(localized: "legion.role.rev", defaultValue: "Reviewer")
        case "sco": String(localized: "legion.role.sco", defaultValue: "Scout")
        default: String(localized: "legion.role.eng", defaultValue: "Engineer")
        }
    }

    static func state(_ s: String) -> String {
        switch s {
        case "pending": String(localized: "legion.state.pending", defaultValue: "Waiting")
        case "starting": Lead.stateLabel(.starting)
        case "working": Lead.stateLabel(.working)
        case "needs_you": Lead.stateLabel(.needsYou)
        case "done": Lead.stateLabel(.done)
        case "error": Lead.stateLabel(.error)
        case "stopped": Lead.stateLabel(.stopped)
        case "missing": Lead.stateLabel(.missing)
        case "withdrawn": String(localized: "legion.state.withdrawn", defaultValue: "Withdrawn")
        default: Lead.stateLabel(.idle)
        }
    }

    /// `Claude Code · opus-4.5`.
    static func agent(_ m: LegionMember) -> String {
        [Lead.agentTitle(m.agent), m.model].compactMap { $0 }.joined(separator: " · ")
    }

    /// The bar's phase: Paused, Briefing, or the round.
    static func phase(_ v: LegionOpView) -> String {
        if v.paused { return paused }
        if v.isBriefing { return briefing }
        return round(max(1, v.round))
    }

    static func round(_ n: Int) -> String {
        String(localized: "legion.round", defaultValue: "Round \(n)")
    }

    static let paused = String(localized: "legion.paused", defaultValue: "Paused")
    static let briefing = String(localized: "legion.briefing", defaultValue: "Briefing")

    /// `$4.20`; whole dollars from $100, and for a budget that is whole.
    static func money(_ d: Double, whole: Bool = false) -> String {
        let v = max(0, d)
        if v >= 100 || (whole && v == v.rounded()) { return "$\(Int(v.rounded()))" }
        return String(format: "$%.2f", v)
    }

    /// `$4.20 / $20`, or the spend alone without a budget.
    static func spend(_ v: LegionOpView) -> String {
        guard let budget = v.budget, budget > 0 else { return money(v.cost) }
        return "\(money(v.cost)) / \(money(budget, whole: true))"
    }

    /// An answer as a button says it: the server's words for the asks it
    /// raises itself, anyone else's as written.
    static func option(_ o: String) -> String {
        switch o {
        case "raise": String(localized: "legion.option.raise", defaultValue: "Raise the budget")
        case "end": String(localized: "legion.option.end", defaultValue: "End it")
        case "once_more": String(localized: "legion.option.onceMore", defaultValue: "Once more")
        case "withdraw": String(localized: "legion.option.withdraw", defaultValue: "Withdraw")
        default: o
        }
    }

    /// The bar for VoiceOver: `Payments squad, Round 2, $4.20 of $20, 1 needs you, 3 working`.
    static func summary(_ v: LegionOpView) -> String {
        var parts = [v.squadName.isEmpty ? String(localized: "legion.squad", defaultValue: "Squad") : v.squadName, phase(v), spend(v)]
        if v.needsYou > 0 { parts.append(Lead.needsYou(v.needsYou)) }
        if v.working > 0 { parts.append(working(v.working)) }
        return parts.joined(separator: ", ")
    }

    static func working(_ n: Int) -> String {
        String(localized: "legion.nWorking", defaultValue: "\(n) working")
    }

    /// `~25m`: a task's estimate.
    static func minutes(_ n: Int) -> String {
        String(localized: "legion.minutes", defaultValue: "~\(n)m")
    }

    static let pause = String(localized: "legion.pause", defaultValue: "Pause")
    static let resume = String(localized: "legion.resume", defaultValue: "Resume")
    static let goTitle = String(localized: "legion.go", defaultValue: "Go")
    static let openConversation = String(localized: "legion.openConversation", defaultValue: "Open conversation")
    static let scouting = String(localized: "legion.scouting", defaultValue: "Scouting the code…")
    static let failed = String(localized: "legion.failed", defaultValue: "Couldn't send it")

    /// A member's conversation, as Lead opens a child: a Biny thread, or a
    /// herdr pane (on the computer the ref names).
    static func open(ref: String) -> LeadOpen? {
        guard let r = LeadRef(ref) else { return nil }
        switch r {
        case .biny(let id): return LeadOpen(threadId: id)
        case .herdr(let pane, let computer): return LeadOpen(pane: pane, computer: computer.map { LeadComputer(id: $0, label: $0) })
        }
    }
}

// MARK: - Push

extension AppModel {
    /// A tapped legion push whose member runs on another computer than the
    /// Mac that sent it (`computerId`): its pane opens there when the phone
    /// is paired with it, else the commander's conversation does. Returns
    /// false to leave the push to the usual reply/agent path.
    func openLegion(_ info: PushInfo, delivered: Date) -> Bool {
        guard info.kind == "legion", let pane = info.paneId, let computer = info.computerId, computer != info.mac else { return false }
        if pairings.contains(where: { $0.pushKey == computer }) {
            open(threadId: AgentRoute.panePrefix + HerdrScope.local(pane), mac: computer)
            return true
        }
        guard let lead = info.lead.flatMap(LeadRef.init) else { return false }
        switch lead {
        case .biny(let id):
            open(threadId: id, mac: info.mac)
            return true
        case .herdr(let p, .none):
            openAgentAlert(paneID: p, threadId: AgentRoute.panePrefix + p, mac: info.mac, delivered: delivered)
            return true
        case .herdr:
            return false
        }
    }
}
