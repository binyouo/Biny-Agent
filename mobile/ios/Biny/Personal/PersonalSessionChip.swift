// Under a personal-agent message that some background work stands behind
// (a dispatched job, a routed message's work thread, a run asking for an
// OK): one quiet line with the session's name and how it is doing, live.
// Tapped, the session opens; when the message is about a herdr chat (a
// follow-up on work Biny handed to one), the chat itself opens instead.
// A message with nothing behind it shows nothing.
//
// Where the reference comes from: the notice's `metadata.personal`
// (`runId` / `threadId`), or the turn's own tool output when the main
// conversation dispatched work itself (`biny personal dispatch` prints
// `Dispatched "<title>" (run <id>) to thread <id>.`). Herdr chats a turn
// started already end the reply as a PersonalHerdrCard, so they get no chip.
//
// The status comes from the Mac's run list, refetched on its
// `personal_state_changed` broadcast, and from the thread socket's
// generating flags. Nothing polls.

import SwiftUI

struct PersonalSessionRef: Identifiable, Equatable {
    var threadId: String?
    var runId: String?
    var title: String?
    /// The status the notice was posted with: a stand-in until the run list
    /// arrives, and the answer for a run the Mac no longer keeps.
    var noticeStatus: String?
    /// The herdr chat the message is about, when it is: a tap opens that
    /// chat rather than the Biny session. nil on older messages.
    var paneId: String?
    var workspaceId: String?

    var id: String { runId ?? threadId ?? paneId.map(AgentRoute.pane) ?? "" }

    /// Everything a finished message points at, each once. `ownThread` is
    /// the conversation the message is in: it never links to itself.
    static func find(notice: PersonalNotice?, parts: [Part], ownThread: String) -> [PersonalSessionRef] {
        var out: [PersonalSessionRef] = []
        func add(_ r: PersonalSessionRef) {
            guard r.runId != nil || r.threadId != nil || r.paneId != nil, r.threadId != ownThread else { return }
            if out.contains(where: {
                ($0.runId != nil && $0.runId == r.runId) || ($0.threadId != nil && $0.threadId == r.threadId)
                    || ($0.paneId != nil && $0.paneId == r.paneId)
            }) { return }
            out.append(r)
        }
        if let n = notice, n.type != "routine", n.runId != nil || n.threadId != nil || n.herdrPaneId != nil {
            add(PersonalSessionRef(
                threadId: n.threadId, runId: n.runId, title: n.title, noticeStatus: n.status,
                paneId: n.herdrPaneId, workspaceId: n.herdrWorkspaceId
            ))
        }
        // Only a call that dispatched is read: tool output can be long, and
        // this runs for every finished row.
        for p in parts where p.kind == .tool && (p.input["command"]?.string?.contains("personal dispatch") ?? false) {
            for r in parseDispatch(HerdrChatMade.text(p.output)) { add(r) }
        }
        return out
    }

    static func parseDispatch(_ s: String) -> [PersonalSessionRef] {
        s.matches(of: /Dispatched "([^"\n]*)" \(run (\S+)\) to thread (\S+?)\.(?:\s|$)/).map {
            PersonalSessionRef(threadId: String($0.3), runId: String($0.2), title: String($0.1), noticeStatus: "running")
        }
    }
}

/// How a session is doing, in the fewest words.
enum PersonalSessionPhase: Equatable {
    case running, waiting, done, failed, skipped, idle

    /// `loaded`: the run list has arrived, so a missing run means the Mac no
    /// longer has it, not that we haven't asked yet.
    static func resolve(run: BackgroundRun?, noticeStatus: String?, generating: Bool, loaded: Bool) -> PersonalSessionPhase {
        if generating { return .running }
        if let run {
            switch run.status {
            case .running: return .running
            case .waiting: return .waiting
            case .done: return .done
            case .failed: return .failed
            case .skipped: return .skipped
            }
        }
        switch noticeStatus {
        case "done": return .done
        case "failed": return .failed
        case "skipped": return .skipped
        case "pending": return .waiting
        // Said when the notice was posted; without a run to confirm it and
        // with nothing generating, it isn't running now.
        case "running", "progress": return loaded ? .idle : .running
        default: return .idle
        }
    }

    var label: String {
        switch self {
        case .running: String(localized: "Running")
        case .waiting: String(localized: "Waiting")
        case .done: String(localized: "Done")
        case .failed: String(localized: "Failed")
        case .skipped: String(localized: "Skipped")
        case .idle: String(localized: "Idle")
        }
    }

    /// Picked for both appearances: the dark variants are lifted so a 6pt
    /// dot still reads on the near-black page.
    var color: Color {
        switch self {
        case .running: Theme.dyn(0x5b7fbf, 0x7f9dd6)
        case .done: Theme.dyn(0x4f9a6b, 0x67b583)
        case .failed: Theme.dyn(0xc9574f, 0xe58a82)
        case .waiting, .skipped, .idle: Theme.dyn(0x85858d, 0x8b8b94)
        }
    }
}

/// What the chip can do right now. Never a silent no-op: a chip either
/// opens its session or says why it can't; one that leads nowhere isn't
/// shown.
enum PersonalSessionChipState: Equatable {
    /// Tapped, the session's thread opens.
    case open(threadId: String)
    /// Tapped, the herdr chat the message is about opens (its agent page).
    case openAgent(paneId: String)
    /// The Mac isn't reachable (still connecting, or offline). Dimmed; a
    /// tap says so instead of doing nothing (a chip `.disabled` while the
    /// link came up read as "the chip is broken").
    case offline
    /// The Mac no longer has the run, the run has no thread to open, or
    /// the herdr chat it points at is closed. No chip.
    case unavailable
    /// The run list hasn't answered yet and nothing names the thread: no
    /// chip until it does, so none flickers from grey to live.
    case resolving

    /// Whether there is a chip to draw: one that opens something, or says
    /// why it can't right now.
    var shows: Bool {
        switch self {
        case .open, .openAgent, .offline: true
        case .unavailable, .resolving: false
        }
    }

    /// Whether the herdr chat a ref names is still open on the Mac.
    enum Pane: Equatable {
        /// The live herdr snapshot has it.
        case present
        /// The live herdr snapshot doesn't: the chat was closed.
        case gone
        /// No live snapshot to ask (connecting, herdr down, nothing listed
        /// yet): the chat's page says for itself once it loads.
        case unknown
        /// This Mac's Biny serves no herdr chats: the Biny session is all
        /// there is to open.
        case unsupported
    }

    /// `run`: the run the store holds for the ref, if any. `runsLoaded`: the
    /// list has arrived once. `runGone`: the Mac answered 404 for the run.
    /// `pane`: how the ref's herdr chat stands, when it names one.
    static func resolve(ref: PersonalSessionRef, run: BackgroundRun?, runsLoaded: Bool, runGone: Bool, pane: Pane = .unknown,
                        status: ConnectionStatus) -> Self {
        // A message about a herdr chat opens the chat, not the Biny run
        // that reported on it.
        if let paneId = ref.paneId, pane != .unsupported {
            guard status.isOnline else { return .offline }
            return pane == .gone ? .unavailable : .openAgent(paneId: paneId)
        }
        if let tid = ref.threadId ?? run?.threadId {
            return status.isOnline ? .open(threadId: tid) : .offline
        }
        // Nothing to open, and the Mac has said so: the run is gone, it
        // never got a thread, or the list came back without it.
        if run != nil || runGone || runsLoaded { return .unavailable }
        // Not asked yet. Offline, we can't ask: say that rather than nothing.
        return status.isOnline ? .resolving : .offline
    }

    @MainActor
    static func of(_ ref: PersonalSessionRef, in app: AppModel) -> Self {
        let store = app.personalRuns
        return resolve(
            ref: ref,
            run: store.run(id: ref.runId, thread: ref.threadId),
            runsLoaded: store.loaded,
            runGone: store.isGone(ref.runId),
            pane: ref.paneId.map { pane($0, in: app.agents) } ?? .unknown,
            status: app.status
        )
    }

    @MainActor
    static func pane(_ id: String, in agents: AgentsModel?) -> Pane {
        guard let agents, agents.available != false else { return .unsupported }
        // The same test as the running-tasks list: only a snapshot herdr
        // is live-feeding says a chat is closed (the cached one may be old).
        guard agents.connected, agents.herdrOnline, !agents.snapshot.panes.isEmpty else { return .unknown }
        return agents.snapshot.pane(id) != nil ? .present : .gone
    }

    /// What a tap on an offline chip says.
    static func offlineHint(_ status: ConnectionStatus) -> String {
        switch status {
        case .connecting: String(localized: "Connecting to your Mac…")
        default: String(localized: "Your Mac is offline")
        }
    }
}

struct PersonalSessionChip: View {
    @AppEnvironment private var app
    let ref: PersonalSessionRef
    /// The offline hint, shown in place of the status for a moment.
    @State private var hint: String?
    @State private var hintTask: Task<Void, Never>?

    private var run: BackgroundRun? { app.personalRuns.run(id: ref.runId, thread: ref.threadId) }

    var body: some View {
        let state = PersonalSessionChipState.of(ref, in: app)
        let tid = app.personalRuns.threadId(for: ref)
        let phase = PersonalSessionPhase.resolve(
            run: run,
            noticeStatus: ref.noticeStatus,
            generating: tid.map(app.generatingIds.contains) ?? false,
            loaded: app.personalRuns.loaded
        )
        let name = title(tid)
        SwiftUI.Group {
            switch state {
            case .open(let target):
                Button {
                    Haptics.selection()
                    Log.app.info("session chip open \(target.suffix(8)) run=\(ref.runId ?? "-")")
                    app.open(threadId: target, push: true)
                } label: {
                    label(title: name, phase: phase, status: nil, chevron: true)
                }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "\(name), \(phase.label)"))
                .accessibilityHint(Text("Opens the session"))
            case .openAgent(let paneId):
                Button {
                    Haptics.selection()
                    Log.app.info("session chip open herdr pane \(paneId) run=\(ref.runId ?? "-")")
                    app.open(threadId: AgentRoute.pane(paneId), push: true)
                } label: {
                    label(title: name, phase: phase, status: nil, chevron: true)
                }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "\(name), \(phase.label)"))
                .accessibilityHint(Text("Opens the herdr chat"))
            case .offline:
                Button {
                    Haptics.notify(.warning)
                    Log.app.info("session chip tapped while \(String(describing: app.status)); hinting")
                    showHint(PersonalSessionChipState.offlineHint(app.status))
                } label: {
                    label(title: name, phase: phase, status: hint, chevron: true)
                        .opacity(0.55)
                }
                .buttonStyle(.pressable)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "\(name), \(PersonalSessionChipState.offlineHint(app.status))"))
            case .unavailable, .resolving:
                // Nothing to open: a routed message Biny only told you
                // about, a run the Mac no longer keeps, a closed chat. The
                // message says it all; a grey "Unavailable" pill under it
                // was noise (Discord: tangcuyu).
                EmptyView()
            }
        }
        .onChange(of: state) { _, s in if s != .offline { hint = nil } }
    }

    private func showHint(_ text: String) {
        withAnimation(Motion.snappy) { hint = text }
        hintTask?.cancel()
        hintTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled else { return }
            withAnimation(Motion.snappy) { hint = nil }
        }
    }

    private func title(_ tid: String?) -> String {
        if let t = run?.title, !t.isEmpty { return t }
        if let t = ref.title, !t.isEmpty { return t }
        if let tid, let t = app.threads.first(where: { $0.id == tid })?.title, !t.isEmpty { return t }
        return String(localized: "Session")
    }

    /// `status`: words shown in place of the phase (the offline hint).
    private func label(title: String, phase: PersonalSessionPhase, status: String?, chevron: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: "link")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(Theme.Personal.muted)
            Text(title)
                .font(.system(size: 12.5, weight: .medium))
                // A step under the bubble's ink: it names the session, it doesn't speak.
                .foregroundStyle(Theme.Personal.ink.opacity(0.82))
                .lineLimit(1)
                .truncationMode(.tail)
            Text(verbatim: "·")
                .font(.system(size: 12))
                .foregroundStyle(Theme.Personal.muted.opacity(0.6))
            if status == nil { PersonalSessionDot(phase: phase) }
            Text(status ?? phase.label)
                .font(.system(size: 12))
                .foregroundStyle(Theme.Personal.muted)
                .lineLimit(1)
                .fixedSize()
                .contentTransition(.opacity)
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(Theme.Personal.muted.opacity(0.7))
            }
        }
        .padding(.leading, 9)
        .padding(.trailing, 8)
        .frame(height: 24)
        .background(Theme.Personal.well, in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.Personal.hairline, lineWidth: 0.5))
        .frame(maxWidth: 300, alignment: .leading)
        // The capsule stays 24pt; the tap target is a comfortable 36.
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .animation(Motion.snappy, value: phase)
    }
}

/// The status dot. Running breathes (still under Reduce Motion).
private struct PersonalSessionDot: View {
    let phase: PersonalSessionPhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        BreathingDot(color: phase.color, size: 6, breathing: phase == .running && !reduceMotion, low: 0.3)
    }
}

/// The Mac's background runs, for the chips on screen. Fetched when the
/// first row with a chip shows and again (coalesced) on each
/// `personal_state_changed` while any is visible; a run older than the
/// list is fetched by id.
@MainActor
@Observable
final class PersonalRunStore {
    private(set) var runs: [String: BackgroundRun] = [:]
    /// The newest run working in each thread.
    private(set) var byThread: [String: String] = [:]
    /// The list has arrived at least once from this Mac.
    private(set) var loaded = false

    @ObservationIgnored private var watchers = 0
    @ObservationIgnored private var stale = true
    @ObservationIgnored private var wanted: Set<String> = []
    /// Ids the Mac answered 404 for; not asked again. Observed: a chip
    /// waiting on one goes away when the answer comes.
    private var gone: Set<String> = []
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var again = false
    @ObservationIgnored private weak var lastAPI: BinyAPI?

    func run(id: String?, thread: String?) -> BackgroundRun? {
        if let id, let r = runs[id] { return r }
        if let thread, let rid = byThread[thread] { return runs[rid] }
        return nil
    }

    /// The Mac answered 404 for this run.
    func isGone(_ id: String?) -> Bool { id.map(gone.contains) ?? false }

    /// The thread a chip opens: the one the message named, else its run's.
    func threadId(for ref: PersonalSessionRef) -> String? {
        ref.threadId ?? ref.runId.flatMap { runs[$0]?.threadId }
    }

    /// A row pointing at these runs came on screen.
    func appeared(runIds: [String], api: BinyAPI?) {
        watchers += 1
        var fresh = false
        for id in runIds where !wanted.contains(id) {
            wanted.insert(id)
            if runs[id] == nil && !gone.contains(id) { fresh = true }
        }
        if stale || (fresh && loaded) { schedule(api, after: .milliseconds(150)) }
    }

    func disappeared() { watchers = max(0, watchers - 1) }

    /// The Mac said something changed (or the socket came back).
    func changed(api: BinyAPI?) {
        stale = true
        if watchers > 0 { schedule(api, after: .milliseconds(500)) }
    }

    /// Another Mac, or none: nothing here belongs to it.
    func reset() {
        task?.cancel()
        task = nil
        again = false
        runs = [:]
        byThread = [:]
        loaded = false
        stale = true
        wanted = []
        gone = []
    }

    private func schedule(_ api: BinyAPI?, after delay: Duration) {
        guard let api = api ?? lastAPI else { return }
        lastAPI = api
        if task != nil { again = true; return }
        task = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.fetch(api)
        }
    }

    private func fetch(_ api: BinyAPI) async {
        stale = false
        var next = runs
        var ok = false
        if let list = try? await api.personalActivity(limit: 60).runs {
            ok = true
            for r in list { next[r.id] = r }
            // A chip for a run past the list's end: fetched by id, unless it
            // has settled (done / failed / skipped don't change back).
            let listed = Set(list.map(\.id))
            for id in wanted.subtracting(listed).subtracting(gone) {
                if let r = next[id], r.status != .running, r.status != .waiting { continue }
                guard !Task.isCancelled else { break }
                switch await api.personalRun(id) {
                case .found(let r): next[id] = r
                case .missing: gone.insert(id)
                case .failed: break
                }
            }
        }
        guard !Task.isCancelled else { return }
        if next != runs {
            runs = next
            var map: [String: String] = [:]
            for r in next.values.sorted(by: { ($0.startedAt ?? .distantPast) < ($1.startedAt ?? .distantPast) }) {
                if let t = r.threadId { map[t] = r.id }
            }
            byThread = map
        }
        if ok, !loaded { loaded = true }
        task = nil
        // Only while a chip is still on screen to want it.
        if again, watchers > 0 {
            again = false
            schedule(api, after: .milliseconds(500))
        }
        again = false
    }
}
