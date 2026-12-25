// A herdr chat's dock on the phone: the desktop's right-hand panel for an
// agent pane (desktop-native/internal/app/hd_art.go) as one sheet. Files,
// the whole chat's Changes, the folder's git (Commit), shells in the
// folder (Terminal), and the files the chat made (Outputs).
//
// Every call goes to the computer the pane is on (`backend`), with the
// pane's own id: a second paired computer's agent answers from its own
// computer, never from the one on screen.

import Foundation
import Observation

enum AgentDockPaths {
    /// The terminal list a pane's shells live under, the desktop's own
    /// (artHdOwner: "hd:" + host + ":" + pane). The computer the pane is on
    /// is "local" to itself, so a shell opened on the phone is the one its
    /// desktop shows for the chat, and the other way round.
    static func terminalThread(pane: String) -> String { "hd:local:" + pane }

    /// `p` as a path on the computer: absolute and `~/…` as they are, any
    /// other against the chat's folder.
    static func resolve(_ p: String, cwd: String?) -> String {
        if p.hasPrefix("~/"), let home = home(of: cwd) { return home + p.dropFirst(1) }
        if p.isEmpty || HerdrSent.isAbsolute(p) { return p }
        guard let cwd, !cwd.isEmpty else { return p }
        var rel = Substring(p)
        while rel.hasPrefix("./") { rel = rel.dropFirst(2) }
        return (cwd.hasSuffix("/") ? cwd : cwd + "/") + rel
    }

    /// The home folder a chat's folder sits in (`/Users/me`, `/home/me`),
    /// so `~/biny/out/a.png` an agent sent reads as inside `/Users/me/biny`.
    static func home(of cwd: String?) -> String? {
        guard let cwd else { return nil }
        let parts = cwd.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count >= 3, parts[0].isEmpty, parts[1] == "Users" || parts[1] == "home", !parts[2].isEmpty else { return nil }
        return "/\(parts[1])/\(parts[2])"
    }

    /// `p` relative to `root` when inside it ("" for root itself), else `p`.
    static func relative(_ p: String, to root: String?) -> String {
        guard let root, !root.isEmpty else { return p }
        let r = root.hasSuffix("/") ? String(root.dropLast()) : root
        if p == r { return "" }
        if p.hasPrefix(r + "/") { return String(p.dropFirst(r.count + 1)) }
        return p
    }

    /// Whether `p` (already resolved) is inside `root`.
    static func isInside(_ p: String, _ root: String?) -> Bool {
        guard let root, !root.isEmpty else { return false }
        return relative(p, to: root) != p
    }
}

/// The chat's transcript for the dock: every page the computer has, with
/// what the live chat holds laid over it (a call that finished since, the
/// newest turns).
enum AgentDockTranscript {
    static func merge(_ full: [HerdrChatItem], _ live: [HerdrChatItem]) -> [HerdrChatItem] {
        guard !full.isEmpty else { return live }
        guard !live.isEmpty else { return full }
        var newer: [String: HerdrChatItem] = [:]
        for it in live { newer[it.id] = it }
        var out = full.map { newer.removeValue(forKey: $0.id) ?? $0 }
        for it in live where newer[it.id] != nil { out.append(it) }
        return out
    }
}

/// The files a chat made: what its calls wrote or edited and what it sent
/// with `biny send`, newest first, each once; and its subagents, newest
/// first. desktop-native/internal/app/out_panel.go (hdcCollect).
struct HerdrOutputs: Equatable {
    struct File: Identifiable, Equatable {
        /// On the computer, resolved against the chat's folder.
        var path: String
        var at: Date?
        var added = 0
        var removed = 0
        /// Sent with `biny send` (served by /api/herdr/sent).
        var sent = false
        /// Written or edited by a call (its diffs are in Changes).
        var changed = false
        var id: String { path }
        var name: String { HerdrSent.name(path) }
    }

    struct Subagent: Identifiable, Equatable {
        var tool: HerdrToolCall
        var title: String
        var kind: String?
        var at: Date?
        var id: String { tool.id }
        var running: Bool { !tool.done }
        var failed: Bool { tool.isError }
    }

    private(set) var files: [File] = []
    private(set) var subagents: [Subagent] = []

    static func isSubagent(_ tool: HerdrToolCall) -> Bool { tool.name == "Agent" || tool.name == "Task" }

    init(_ items: [HerdrChatItem], cwd: String?) {
        var at: [String: Int] = [:]
        func slot(_ raw: String) -> Int {
            let key = AgentDockPaths.resolve(raw, cwd: cwd)
            if let i = at[key] { return i }
            files.append(File(path: key))
            at[key] = files.count - 1
            return files.count - 1
        }
        for item in items {
            guard item.kind == .tool, let tool = item.tool else { continue }
            for path in HerdrSent.files(tool) {
                let i = slot(path)
                files[i].sent = true
                if files[i].at == nil { files[i].at = item.time }
            }
            if Self.isSubagent(tool) {
                let title = tool.string("description") ?? tool.summary.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Subagent")
                subagents.append(Subagent(tool: tool, title: title, kind: tool.string("subagent_type"), at: item.time))
                continue
            }
            for file in AgentTurnChanges([tool]).files {
                let i = slot(file.path)
                files[i].added += file.added
                files[i].removed += file.removed
                files[i].changed = true
                // A later call moves the file up.
                if let t = item.time { files[i].at = t }
            }
        }
        // Newest first; the order made breaks ties (the later one first).
        files = files.enumerated().sorted { a, b in
            let ta = a.element.at ?? .distantPast, tb = b.element.at ?? .distantPast
            return ta != tb ? ta > tb : a.offset > b.offset
        }.map(\.element)
        subagents.reverse()
    }

    /// The files by the day they were last touched, newest day first; files
    /// with no time go last, under nil.
    static func days(_ files: [File], calendar: Calendar = .current) -> [(day: Date?, files: [File])] {
        var out: [(day: Date?, files: [File])] = []
        for f in files {
            let day = f.at.map { calendar.startOfDay(for: $0) }
            if let i = out.firstIndex(where: { $0.day == day }) {
                out[i].files.append(f)
            } else {
                out.append((day, [f]))
            }
        }
        return out.sorted { ($0.day ?? .distantPast) > ($1.day ?? .distantPast) }
    }
}

@MainActor
@Observable
final class AgentDockModel: Identifiable, TerminalSource {
    let paneID: String
    /// The pane's folder on its computer.
    let cwd: String?
    nonisolated var id: String { paneID }
    @ObservationIgnored let backend: any Backend
    @ObservationIgnored private let client: BinyAPI
    var api: BinyAPI? { client }
    let files: AgentFilesModel
    /// The live chat, laid over the transcript read here.
    @ObservationIgnored private let chat: AgentChatModel?

    init(paneID: String, cwd: String?, backend: any Backend, chat: AgentChatModel? = nil) {
        self.paneID = paneID
        self.cwd = cwd
        self.backend = backend
        self.chat = chat
        client = BinyAPI(backend: backend)
        files = AgentFilesModel(paneID: paneID, backend: backend)
    }

    // MARK: - Workspace

    /// The folder's workspace on the computer (its git top level), which
    /// Commit and Terminal work in.
    private(set) var workspace: Workspace?
    private(set) var resolved = false
    private(set) var workspaceMissing = false
    var workspaceId: String? { workspace?.id }

    func resolve() async {
        guard !resolved || workspace == nil else { return }
        #if DEBUG
        // Git without a computer, for a simulator run: BINY_DEV_DOCK_GIT=1
        // (changes only) or =staged (some staged too).
        if let fx = ProcessInfo.processInfo.environment["BINY_DEV_DOCK_GIT"] {
            devGit(staged: fx == "staged")
            resolved = true
            return
        }
        #endif
        guard let cwd, !cwd.isEmpty else {
            workspaceMissing = true
            resolved = true
            return
        }
        do {
            workspace = try await client.resolveWorkspace(path: cwd)
            workspaceMissing = false
        } catch {
            if error.isCancellation { return }
            workspaceMissing = true
        }
        resolved = true
    }

    #if DEBUG
    private func devGit(staged: Bool) {
        let files = [".github/workflows/tests.yml", "CLAUDE.md", "README.md", "android-native/app/src/main/AndroidManifest.xml",
                     "android-native/app/src/main/java/me/yetone/alma/app/AppModel.kt", "android-native/app/src/main/java/me/yetone/alma/app/MainActivity.kt",
                     "desktop-native/internal/app/sidebar_layer.go", "ios-native/Biny/Design/Spinner.swift"]
        let file = { (p: String, st: String) -> JSONValue in .object(["path": .string(p), "status": .string(st)]) }
        let s: JSONValue = .object([
            "isGitRepo": .bool(true), "branch": .string("desktop-native-mygo"), "upstream": .string("origin/desktop-native-mygo"),
            "ahead": .number(3), "behind": .number(1),
            "staged": .array(staged ? [file("ios-native/Biny/Agents/AgentDockSheet.swift", "modified"), file("ios-native/Biny/Design/Spinner.swift", "added")] : []),
            "unstaged": .array(files.enumerated().map { file($1, $0 == 7 ? "untracked" : $0 == 5 ? "deleted" : "modified") }),
        ])
        status = GitStatus(s)
        commits = ["fix(desktop-native): both sidebars keep their lists even", "fix(ios): an agent at work is read from its panes", "feat(herdr): sort the agents list by attention"].enumerated().compactMap { i, m in
            GitCommit(.object(["hash": .string("5f5174eeb\(i)abcdef"), "message": .string(m), "date": .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(Double(-3600 * (i + 1) * 5))))]))
        }
    }
    #endif

    // MARK: - Transcript

    private(set) var history: [HerdrChatItem] = []
    private(set) var historyLoaded = false

    /// The whole chat: every page the computer keeps, then what the live
    /// chat has on top.
    var items: [HerdrChatItem] { AgentDockTranscript.merge(history, chat?.items ?? []) }

    /// Pages read back from the newest; past `maxPages` the oldest stay out.
    static let pageSize = 400
    static let maxPages = 20

    func loadHistory() async {
        var pages: [[HerdrChatItem]] = []
        var before: Int64?
        for _ in 0..<Self.maxPages {
            var c = URLComponents()
            c.path = "/api/herdr/chat"
            c.queryItems = [URLQueryItem(name: "pane", value: paneID), URLQueryItem(name: "limit", value: String(Self.pageSize))]
            if let before { c.queryItems?.append(URLQueryItem(name: "before", value: String(before))) }
            guard let r = try? await backend.get(c.string ?? c.path), let page = HerdrChatPage(r.json?["page"]) else { break }
            pages.insert(page.items, at: 0)
            if page.start <= 0 || page.items.isEmpty { break }
            before = page.start
        }
        if !pages.isEmpty || history.isEmpty { history = pages.flatMap { $0 } }
        historyLoaded = true
    }

    // Worked out again only when the calls they come from change.
    @ObservationIgnored private var changesMemo: (key: String, value: AgentTurnChanges)?
    @ObservationIgnored private var outputsMemo: (key: String, value: HerdrOutputs)?

    func changes(_ items: [HerdrChatItem]) -> AgentTurnChanges {
        let tools = items.compactMap(\.tool).filter(AgentTurnChanges.counts)
        let key = tools.map(\.id).joined(separator: "|")
        if let m = changesMemo, m.key == key { return m.value }
        let value = AgentTurnChanges(tools)
        changesMemo = (key, value)
        return value
    }

    func outputs(_ items: [HerdrChatItem]) -> HerdrOutputs {
        let key = items.compactMap { it -> String? in
            guard let t = it.tool else { return nil }
            return "\(t.id):\(t.done ? 1 : 0)\(t.isError ? 1 : 0)"
        }.joined(separator: "|")
        if let m = outputsMemo, m.key == key { return m.value }
        let value = HerdrOutputs(items, cwd: cwd)
        outputsMemo = (key, value)
        return value
    }

    // MARK: - Outputs

    /// The subagent (its call's id) whose outputs Outputs shows; nil, the main chat's.
    private(set) var pickedSubagent: String?
    /// That subagent's own transcript, read from its computer.
    private(set) var subagent: AgentSubagentModel?

    func pick(_ toolID: String?) {
        guard toolID != pickedSubagent else { return }
        pickedSubagent = toolID
        subagent = toolID.map { AgentSubagentModel(paneID: paneID, toolID: $0) }
    }

    // MARK: - Git

    private(set) var status: GitStatus?
    private(set) var statusError: String?
    private(set) var commits: [GitCommit] = []
    var message = ""
    /// What is under way: file ids, and "commit", "generate", "push",
    /// "pull", "fetch", "all".
    private(set) var busy: Set<String> = []
    /// The last thing that failed, for an alert.
    var failure: String?

    func refreshGit() async {
        guard let ws = workspaceId else { return }
        do {
            let s = try await client.gitStatus(workspaceId: ws)
            if s != status { status = s }
            statusError = nil
            if s.isRepo, let log = try? await client.gitLog(workspaceId: ws, limit: 10), log != commits { commits = log }
        } catch {
            if error.isCancellation || error.isLinkDrop { return }
            if status == nil { statusError = error.localizedDescription }
        }
    }

    /// Runs `op` with `key` marked busy, then reads the status again.
    private func run(_ key: String, _ op: (BinyAPI, String) async throws -> Void) async {
        guard let ws = workspaceId, !busy.contains(key) else { return }
        busy.insert(key)
        defer { busy.remove(key) }
        do {
            try await op(client, ws)
        } catch {
            if !error.isCancellation { failure = error.localizedDescription }
        }
        await refreshGit()
    }

    func stage(_ f: GitFile) async { await run(f.id) { try await $0.gitStage(workspaceId: $1, paths: [f.path]) } }
    func unstage(_ f: GitFile) async { await run(f.id) { try await $0.gitUnstage(workspaceId: $1, paths: [f.path]) } }
    func discard(_ f: GitFile) async { await run(f.id) { try await $0.gitDiscard(workspaceId: $1, paths: [f.path]) } }
    func stageAll() async { await run("all") { try await $0.gitStageAll(workspaceId: $1) } }
    func unstageAll() async { await run("all") { try await $0.gitUnstageAll(workspaceId: $1) } }
    func pull() async { await run("pull") { try await $0.gitPull(workspaceId: $1) } }
    func fetch() async { await run("fetch") { try await $0.gitFetch(workspaceId: $1) } }

    func push() async {
        let upstream = status?.upstream == nil
        await run("push") { try await $0.gitPush(workspaceId: $1, setUpstream: upstream) }
    }

    var canCommit: Bool {
        !(status?.staged.isEmpty ?? true) && !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy.contains("commit")
    }

    /// Commits what is staged; true when it went in.
    @discardableResult
    func commit() async -> Bool {
        guard canCommit else { return false }
        let msg = message.trimmingCharacters(in: .whitespacesAndNewlines)
        var ok = false
        await run("commit") {
            try await $0.gitCommit(workspaceId: $1, message: msg)
            ok = true
        }
        if ok { message = "" }
        return ok
    }

    func generateMessage() async {
        await run("generate") { api, ws in
            let text = try await api.gitGenerateCommitMessage(workspaceId: ws)
            if !text.isEmpty { self.message = text }
        }
    }

    func diff(_ f: GitFile) async throws -> String {
        guard let ws = workspaceId else { return "" }
        return try await client.gitDiff(workspaceId: ws, path: f.path, staged: f.staged)
    }

    // MARK: - Terminals

    private(set) var terminals: [TerminalSessionInfo] = []
    private(set) var terminalsLoaded = false
    var activeTerminalId: String?
    var activeTerminal: TerminalSessionInfo? {
        terminals.first { $0.id == activeTerminalId } ?? terminals.last
    }

    var terminalThread: String { AgentDockPaths.terminalThread(pane: paneID) }

    func loadTerminals() async {
        guard workspaceId != nil else { terminalsLoaded = true; return }
        if let list = try? await client.terminalSessions(threadId: terminalThread) {
            terminals = list
            if activeTerminalId == nil || !list.contains(where: { $0.id == activeTerminalId }) {
                activeTerminalId = list.last?.id
            }
        }
        terminalsLoaded = true
    }

    /// A shell in the pane's folder, listed under the chat on the desktop too.
    func createTerminal() async {
        guard let ws = workspaceId else { return }
        let name = String(localized: "Terminal \(terminals.count + 1)")
        do {
            let id = try await client.createTerminal(workspaceId: ws, threadId: terminalThread, name: name, cwd: cwd)
            await loadTerminals()
            // A list read before the new one was filed still shows it.
            if !terminals.contains(where: { $0.id == id }),
               let made = TerminalSessionInfo(.object(["id": .string(id), "name": .string(name)])) {
                terminals.append(made)
            }
            activeTerminalId = id
        } catch {
            if !error.isCancellation { failure = error.localizedDescription }
        }
    }

    func closeTerminal(_ id: String) async {
        try? await client.killTerminal(id: id)
        terminals.removeAll { $0.id == id }
        if activeTerminalId == id { activeTerminalId = terminals.last?.id }
    }
}
