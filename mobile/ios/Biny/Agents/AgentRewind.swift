// Rewind: Claude Code's /rewind, for every agent a chat can run. The Mac
// (electron/herdr/rewind.ts, checkpoints.ts) puts the conversation back to
// before one of the user's messages (a new session cut there), the code
// back to how it stood then (a snapshot of the worktree), or both; the
// message comes back for the composer. The desktop's herdr/rewind.go and
// app/hdc_rewind.go.

import SwiftUI

enum HerdrRewind {
    /// What a message can be rewound by, as the Mac names it.
    enum Mode: String, CaseIterable, Identifiable, Sendable {
        case both, conversation, code
        var id: String { rawValue }

        var label: String {
            switch self {
            case .both: String(localized: "Restore code and conversation")
            case .conversation: String(localized: "Restore conversation")
            case .code: String(localized: "Restore code")
            }
        }

        /// Puts the code back, alone or with the conversation.
        var touchesCode: Bool { self != .conversation }
    }

    /// A message the chat can be rewound to before.
    struct Point: Identifiable, Equatable, Sendable {
        let id: String
        let text: String
        let time: Date?
        /// Best first; none, it can't be rewound to.
        let modes: [Mode]

        /// What was typed, as its bubble shows it: no card's context, and
        /// after a quote on top (shown as its cite card) only the rest.
        var said: String {
            let said = BoardContext.split(AgentQueuedStack.display(text)).0.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let rest = HerdrQuote.splitAll(said)?.rest, !rest.isEmpty else { return said }
            return rest
        }

        /// Its first line, for a row.
        var summary: String {
            let said = said
            return said.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true).first.map(String.init) ?? said
        }
    }

    /// GET /api/herdr/rewind/points.
    struct Info: Equatable, Sendable {
        var supported = false
        /// Why not: remote, pane_not_found, transcript_not_found…
        var reason: String?
        /// Oldest first.
        var points: [Point] = []

        init(supported: Bool = false, reason: String? = nil, points: [Point] = []) {
            self.supported = supported
            self.reason = reason
            self.points = points
        }

        init(_ j: JSONValue?) {
            supported = j?["supported"]?.bool ?? false
            reason = j?["reason"]?.string
            points = (j?["points"]?.array ?? []).compactMap { p in
                guard let id = p["id"]?.string, !id.isEmpty else { return nil }
                let time = p["time"]?.string.flatMap {
                    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0)) ?? (try? Date.ISO8601FormatStyle().parse($0))
                }
                return Point(id: id, text: p["text"]?.string ?? "", time: time,
                             modes: (p["modes"]?.array ?? []).compactMap { $0.string.flatMap(Mode.init(rawValue:)) })
            }
        }

        func point(_ id: String) -> Point? { points.first { $0.id == id } }
    }

    /// What putting the code back would change.
    struct Changes: Equatable, Sendable {
        var files = 0
        var insertions = 0
        var deletions = 0
        /// Up to five.
        var paths: [String] = []

        init(files: Int = 0, insertions: Int = 0, deletions: Int = 0, paths: [String] = []) {
            self.files = files
            self.insertions = insertions
            self.deletions = deletions
            self.paths = paths
        }

        init?(_ j: JSONValue?) {
            guard let j, j.object != nil else { return nil }
            files = j["files"]?.int ?? 0
            insertions = j["insertions"]?.int ?? 0
            deletions = j["deletions"]?.int ?? 0
            paths = (j["paths"]?.array ?? []).compactMap(\.string)
        }

        /// "3 files go back (+12 −4): a.swift, b.swift +1".
        var line: String {
            guard files > 0 else { return String(localized: "The code hasn't changed since then.") }
            var list = paths.joined(separator: ", ")
            if files > paths.count { list += " +\(files - paths.count)" }
            return String(localized: "\(files) files go back (+\(insertions) −\(deletions)): \(list)")
        }
    }

    /// A rewind done.
    struct Done: Equatable, Sendable {
        /// The message rewound to, for the composer.
        var text: String
        /// Files the code rewind changed.
        var files: Int?
        /// The session the conversation goes on in.
        var sessionID: String?
    }

    /// A rewind the Mac refused or couldn't do, as a sentence.
    struct Failure: LocalizedError, Equatable {
        let message: String
        /// The Mac's code for it (agent_busy…), when it gave one.
        var code: String? = nil
        var errorDescription: String? { message }
    }

    /// A Biny on the Mac from before rewind.
    static var tooOld: Failure { Failure(message: String(localized: "Update Biny on that computer to rewind its chats.")) }

    /// Whose chats can be rewound: the agents the desktop's builtin slash
    /// commands know (herdr.SlashAgent, BuiltinSlashCommands).
    static let agents: Set<String> = ["claude", "codex", "pi", "omp", "agy"]
    /// Whose chats can be branched into a new tab (file-forkable sessions).
    static let branchAgents: Set<String> = ["claude", "codex", "pi", "omp"]

    static func rewindable(_ pane: HerdrPane) -> Bool {
        rewindable(agent: pane.agent, sessionAgent: pane.sessionAgent)
    }

    static func rewindable(agent: String?, sessionAgent: String?) -> Bool {
        // omp gives its sessions out as pi's.
        let who = agent == "omp" ? "omp" : (sessionAgent?.isEmpty == false ? sessionAgent : agent)
        return agents.contains(who ?? "")
    }

    static func branchable(_ pane: HerdrPane) -> Bool {
        branchable(agent: pane.agent, sessionAgent: pane.sessionAgent)
    }

    static func branchable(agent: String?, sessionAgent: String?) -> Bool {
        let who = agent == "omp" ? "omp" : (sessionAgent?.isEmpty == false ? sessionAgent : agent)
        return branchAgents.contains(who ?? "")
    }

    enum BranchMode: String, Sendable {
        case after, before
    }

    struct BranchDone: Equatable, Sendable {
        let paneID: String
        let sessionID: String?
        let text: String?
    }

    static var branchTooOld: Failure { Failure(message: String(localized: "Update Biny on that computer to branch a chat.")) }

    static func branchDone(status: Int, json: JSONValue?) throws -> BranchDone {
        if status == 404 { throw branchTooOld }
        if let e = json?["error"], e.object != nil {
            let detail = e["message"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let msg = detail.isEmpty ? String(localized: "Couldn't create the branch.") : capitalized(detail)
            throw Failure(message: msg, code: e["code"]?.string)
        }
        guard (200..<300).contains(status) else { throw Failure(message: String(localized: "The computer answered with HTTP \(status).")) }
        guard let paneID = json?["pane_id"]?.string, !paneID.isEmpty else {
            throw Failure(message: String(localized: "Couldn't create the branch."))
        }
        return BranchDone(paneID: paneID, sessionID: json?["session_id"]?.string, text: json?["text"]?.string)
    }

    /// Forks the pane's chat at `message` into a new tab (POST /api/herdr/branch).
    static func branch(_ backend: any Backend, pane: String, message: String, mode: BranchMode) async throws -> BranchDone {
        let key = Idempotency.newKey()
        let body: JSONValue = .object(["pane_id": .string(pane), "message_id": .string(message), "mode": .string(mode.rawValue)])
        let deadline = ContinuousClock.now + patience
        while true {
            do {
                let r = try await backend.post("/api/herdr/branch", json: body, idempotencyKey: key)
                return try branchDone(status: r.status, json: r.json)
            } catch let failure as Failure {
                throw failure
            } catch {
                guard error.isLinkDrop, !Task.isCancelled, ContinuousClock.now < deadline else {
                    throw error.isLinkDrop ? Failure(message: String(localized: "Lost touch with the computer while branching. Check the chat.")) : error
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    /// The Mac's rewind error, as a sentence.
    static func message(code: String?, detail: String?) -> String {
        let detail = detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        switch code {
        case "agent_busy": return String(localized: "The agent is working. Stop it, then rewind.")
        case "no_checkpoint": return String(localized: "There's no snapshot of the code from then.")
        case "message_not_found": return String(localized: "That message isn't in the chat any more.")
        case "unsupported_agent": return String(localized: "This agent's chats can't be rewound.")
        case "unsupported": return detail.isEmpty ? String(localized: "This chat can't be rewound.") : capitalized(detail) + "."
        case "herdr_unavailable": return String(localized: "Couldn't reach the agent's terminal.")
        default: return detail.isEmpty ? String(localized: "Couldn't rewind.") : capitalized(detail)
        }
    }

    /// Why a chat has nothing to rewind to.
    static func reason(_ reason: String?) -> String {
        switch reason {
        case "remote": String(localized: "Chats on another computer can't be rewound yet.")
        case "pane_not_found": String(localized: "This chat's agent isn't running any more.")
        default: String(localized: "This chat has nothing to rewind to yet.")
        }
    }

    /// What a rewind done says under the composer.
    static func notice(_ mode: Mode, files: Int?) -> String {
        switch mode {
        case .code: String(localized: "The code is back as it was. \(files ?? 0) files changed.")
        case .conversation: String(localized: "Rewound the conversation. Your message is back in the box.")
        case .both: String(localized: "Rewound the conversation and the code. Your message is back in the box.")
        }
    }

    private static func capitalized(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

    private static func query(_ path: String, _ items: [String: String]) -> String {
        var c = URLComponents()
        c.path = path
        c.queryItems = items.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        return c.string ?? path
    }

    // MARK: Requests

    static func points(_ backend: any Backend, pane: String) async throws -> Info {
        let r = try await backend.get(query("/api/herdr/rewind/points", ["pane": pane]))
        if r.status == 404 { throw tooOld }
        guard r.isOK else { throw Failure(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        return Info(r.json)
    }

    /// What putting the code back to before `message` would change now;
    /// nil when there's no snapshot from then.
    static func preview(_ backend: any Backend, pane: String, message: String) async throws -> Changes? {
        let r = try await backend.get(query("/api/herdr/rewind/preview", ["pane": pane, "message": message]))
        guard r.isOK else { throw Failure(message: String(localized: "The computer answered with HTTP \(r.status).")) }
        return Changes(r.json?["changes"])
    }

    /// The answer to POST /api/herdr/rewind.
    static func done(status: Int, json: JSONValue?) throws -> Done {
        if status == 404 { throw tooOld }
        if let e = json?["error"], e.object != nil {
            throw Failure(message: message(code: e["code"]?.string, detail: e["message"]?.string), code: e["code"]?.string)
        }
        guard (200..<300).contains(status) else { throw Failure(message: String(localized: "The computer answered with HTTP \(status).")) }
        return Done(text: json?["text"]?.string ?? "", files: json?["files"]?.int, sessionID: json?["session_id"]?.string)
    }

    /// How long a rewind may take: the agent is restarted on the cut session.
    static let patience: Duration = .seconds(150)

    /// Rewinds the pane's chat to before `message`. Keyed, so a request
    /// that runs out of time while the agent restarts is asked again and
    /// waits on the first run instead of rewinding twice
    /// (electron/idempotent-requests.ts).
    static func rewind(_ backend: any Backend, pane: String, message: String, mode: Mode) async throws -> Done {
        let key = Idempotency.newKey()
        let body: JSONValue = .object(["pane_id": .string(pane), "message_id": .string(message), "mode": .string(mode.rawValue)])
        let deadline = ContinuousClock.now + patience
        while true {
            do {
                let r = try await backend.post("/api/herdr/rewind", json: body, idempotencyKey: key)
                return try done(status: r.status, json: r.json)
            } catch let failure as Failure {
                throw failure
            } catch {
                guard error.isLinkDrop, !Task.isCancelled, ContinuousClock.now < deadline else {
                    throw error.isLinkDrop ? Failure(message: String(localized: "Lost touch with the computer while rewinding. Check the chat.")) : error
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }
}

extension AgentCommand {
    /// Biny's own /rewind: every rewindable chat has it, and Biny answers it
    /// rather than the agent's terminal.
    static var rewind: AgentCommand { AgentCommand("rewind", String(localized: "Rewind the chat and its code to before a message")) }

    /// A message that is just /rewind.
    static func isRewind(_ message: String) -> Bool {
        message.trimmingCharacters(in: .whitespacesAndNewlines) == "/rewind"
    }

    /// The list with Biny's /rewind in place of any the agent has.
    static func withRewind(_ list: [AgentCommand], _ rewindable: Bool) -> [AgentCommand] {
        guard rewindable else { return list }
        return list.filter { $0.name != "rewind" } + [rewind]
    }
}

extension EnvironmentValues {
    /// Opens Rewind at a sent message (by its chat item id); nil where the
    /// chat can't be rewound.
    @Entry var herdrRewind: ((String) -> Void)? = nil
    /// Branches the chat into a new tab at a message (id, mode); nil where unsupported.
    @Entry var herdrBranch: ((String, HerdrRewind.BranchMode) -> Void)? = nil
    /// Whether a branch request is currently in flight.
    @Entry var herdrBranching: Bool = false
}

/// The rewind a chat asked for: at a message, or (nil) at the list of them.
struct RewindRequest: Identifiable, Equatable {
    let id = UUID()
    let messageID: String?
}

/// A rewind done, on its way to the composer: its message back in the
/// field (none for the code alone), and a word on what happened.
struct RewoundPrompt: Equatable {
    let id = UUID()
    let text: String?
    let notice: String
}

// MARK: - Sheet

/// Which message (from /rewind), then which way back, with what putting
/// the code back would change.
struct AgentRewindSheet: View {
    let backend: any Backend
    let paneID: String
    /// Opened at a message; nil asks which first.
    let messageID: String?
    /// The way back taken, its answer, and the message rewound to.
    let onDone: (HerdrRewind.Mode, HerdrRewind.Done, String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var info: HerdrRewind.Info?
    @State private var loadError: String?
    @State private var path: [String] = []
    @State private var busy = false

    var body: some View {
        NavigationStack(path: $path) {
            root
                .navigationDestination(for: String.self) { id in options(id) }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.medium, .large])
        .task { await load() }
    }

    @ViewBuilder
    private var root: some View {
        SwiftUI.Group {
            if let loadError {
                message(loadError)
            } else if let info {
                if let messageID {
                    if info.point(messageID) != nil {
                        options(messageID)
                    } else {
                        message(HerdrRewind.message(code: "message_not_found", detail: nil))
                    }
                } else if info.points.isEmpty {
                    message(HerdrRewind.reason(nil))
                } else {
                    list(Array(info.points.reversed()))
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle("Rewind")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
        }
    }

    private func message(_ text: String) -> some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(Theme.Text.secondary)
            .multilineTextAlignment(.center)
            .padding(32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// The chat's messages, newest first.
    private func list(_ points: [HerdrRewind.Point]) -> some View {
        List(points) { point in
            NavigationLink(value: point.id) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(point.summary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let time = point.time {
                        Text(Self.time(time))
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                            .fixedSize()
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    private static func time(_ date: Date) -> String {
        Calendar.current.isDateInToday(date)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    @ViewBuilder
    private func options(_ id: String) -> some View {
        if let point = info?.point(id) {
            AgentRewindOptions(backend: backend, paneID: paneID, point: point, busy: $busy) { mode, done, id in
                onDone(mode, done, id)
                dismiss()
            }
        }
    }

    private func load() async {
        guard info == nil else { return }
        do {
            let got = try await HerdrRewind.points(backend, pane: paneID)
            if !got.supported {
                loadError = HerdrRewind.reason(got.reason)
            }
            info = got
        } catch {
            loadError = error.localizedDescription
        }
    }
}

/// A message and the ways back to before it.
private struct AgentRewindOptions: View {
    let backend: any Backend
    let paneID: String
    let point: HerdrRewind.Point
    @Binding var busy: Bool
    /// The way back taken, its answer, and the message rewound to.
    let onDone: (HerdrRewind.Mode, HerdrRewind.Done, String) -> Void

    @State private var mode: HerdrRewind.Mode?
    @State private var changes: HerdrRewind.Changes?
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                Text(point.said)
                    .font(.callout)
                    .lineLimit(4)
            }
            if point.modes.isEmpty {
                Section {
                    Text("This message can't be rewound to.").foregroundStyle(Theme.Text.secondary)
                }
            } else {
                Section {
                    ForEach(point.modes) { m in
                        Button {
                            Haptics.selection()
                            mode = m
                            error = nil
                        } label: {
                            HStack {
                                Text(m.label).foregroundStyle(Theme.Text.primary)
                                Spacer()
                                if m == mode {
                                    Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(.tint)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .disabled(busy)
                        .accessibilityAddTraits(m == mode ? .isSelected : [])
                    }
                } footer: {
                    if let line = previewLine { Text(line) }
                }
            }
            if let error {
                Section {
                    Text(error).foregroundStyle(Theme.Text.destructive)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Rewind")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView().accessibilityLabel("Rewinding…")
                } else {
                    // The one that acts, apart from Cancel.
                    Button("Rewind") { run() }
                        .buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                        .disabled(mode == nil)
                }
            }
        }
        .onAppear { if mode == nil { mode = point.modes.first } }
        .task(id: point.id) { await check() }
        .animation(Motion.snappy, value: error)
    }

    /// What putting the code back would change, while the mode does.
    private var previewLine: String? {
        guard mode?.touchesCode == true else { return nil }
        if checking { return String(localized: "Checking the code…") }
        return changes?.line
    }

    private func check() async {
        guard point.modes.contains(where: \.touchesCode) else { return }
        checking = true
        changes = try? await HerdrRewind.preview(backend, pane: paneID, message: point.id)
        checking = false
    }

    private func run() {
        guard let mode, !busy else { return }
        busy = true
        error = nil
        Task {
            do {
                let done = try await HerdrRewind.rewind(backend, pane: paneID, message: point.id, mode: mode)
                busy = false
                Haptics.notify(.success)
                onDone(mode, done, point.id)
            } catch {
                busy = false
                Haptics.notify(.error)
                self.error = error.localizedDescription
            }
        }
    }
}
