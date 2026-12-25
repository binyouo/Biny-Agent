// State behind the workspace panel for one thread: the file tree, the
// agent's writes, and a live socket that keeps both fresh while the panel
// is open. Created with the ThreadModel so the panel remembers where the
// reader was between opens.

import Foundation
import Observation

@MainActor @Observable
final class WorkspaceModel {
    private(set) var threadId: String
    private unowned let app: AppModel
    /// The paired computer the thread is on; after a switch to another
    /// one, this panel reaches nothing (see ThreadModel.mac).
    private let mac: String?

    private(set) var workspaceId: String?
    private(set) var workspace: Workspace?
    /// The thread has no workspace, or the Mac no longer knows it.
    private(set) var workspaceMissing = false

    private(set) var files: [FileNode] = []
    private(set) var filesLoaded = false
    private(set) var filesError: String?

    private(set) var writes: [FileWrite] = []
    private(set) var stats: DiffStats?
    private(set) var changesLoaded = false

    /// Bumped per relative path on every file_change so an open preview reloads.
    private(set) var fileVersions: [String: Int] = [:]

    var showHidden: Bool = UserDefaults.standard.bool(forKey: "workspace.showHidden") {
        didSet {
            guard oldValue != showHidden else { return }
            UserDefaults.standard.set(showHidden, forKey: "workspace.showHidden")
            Task { await sendHiddenPreference(); await loadFiles() }
        }
    }

    @ObservationIgnored private var socket: (any BackendSocket)?
    @ObservationIgnored private var socketLoop: Task<Void, Never>?
    @ObservationIgnored private var connectedFor: String?

    /// The Mac's in-app browser for this thread, streamed live (Browser tab).
    let browser: BrowserLiveModel
    /// The Mac's whole desktop, streamed live and driven from here (Screen tab,
    /// and the floating thumbnail over the chat while the agent uses the Mac).
    /// Made when first shown, not with the chat: every chat opened made one,
    /// with its observers, and most chats never show the screen.
    @ObservationIgnored private(set) lazy var screen = ScreenLiveModel(app: app)

    /// The Mac's terminals for this thread (Terminal tab); each one is a PTY
    /// on the Mac that the phone mirrors over `/ws/terminal/<id>`.
    private(set) var terminals: [TerminalSessionInfo] = []
    private(set) var terminalsLoaded = false
    var activeTerminalId: String?
    var activeTerminal: TerminalSessionInfo? {
        terminals.first { $0.id == activeTerminalId } ?? terminals.last
    }

    /// A draft chat's server row landed under a different id.
    func rebind(threadId: String) { self.threadId = threadId }

    init(threadId: String, app: AppModel) {
        self.threadId = threadId
        self.app = app
        mac = app.pairing?.id
        browser = BrowserLiveModel(app: app)
    }

    var api: BinyAPI? { app.pairing?.id == mac ? app.api : nil }

    /// The writes by path with their line counts. Kept, not computed: each
    /// count is a line diff of the file before and after, and as a computed
    /// property the sheet, its tab picker and the Changes list each ran every
    /// diff of the thread again on the main thread at every redraw (and one
    /// came each second while an agent wrote) — the folder button froze.
    private(set) var groups: [FileChangeGroup] = []
    @ObservationIgnored private var groupsGeneration = 0
    var hasChanges: Bool { !writes.isEmpty }

    /// Set by a tool row in the chat; ChatView presents the panel and the
    /// sheet navigates there, then clears it.
    var openRequest: WorkspaceRoute?
    /// Set from outside the chat (the Personal home's header): ChatView
    /// presents the panel as it is, then clears it.
    var sheetRequested = false

    /// Whether this thread wrote the file at an absolute path.
    func hasWrites(for absolutePath: String) -> Bool {
        writes.contains { $0.filePath == absolutePath }
    }

    /// Point the panel at a workspace; a nil id means "no project".
    func bind(workspaceId: String?) {
        guard workspaceId != self.workspaceId else { return }
        self.workspaceId = workspaceId
        workspace = nil
        files = []
        filesLoaded = false
        filesError = nil
        workspaceMissing = workspaceId == nil
        terminals = []
        terminalsLoaded = false
        activeTerminalId = nil
        if connectedFor != nil { disconnect(); connect() }
    }

    // MARK: - Terminals

    func loadTerminals() async {
        guard let api = self.api, workspaceId != nil else { terminalsLoaded = true; return }
        if let list = try? await api.terminalSessions(threadId: threadId) {
            terminals = list
            if activeTerminalId == nil || !list.contains(where: { $0.id == activeTerminalId }) {
                activeTerminalId = list.last?.id
            }
        }
        terminalsLoaded = true
    }

    /// Opens a PTY on the Mac (in this workspace) and shows it, on both ends.
    func createTerminal() async {
        guard let api = self.api, let wsId = workspaceId else { return }
        let name = "Terminal \(terminals.count + 1)"
        if let id = try? await api.createTerminal(workspaceId: wsId, threadId: threadId, name: name) {
            activeTerminalId = id
            await loadTerminals()
        }
    }

    /// Kills the Mac's PTY; the terminal_closed broadcast drops it everywhere.
    func closeTerminal(_ id: String) async {
        guard let api = self.api else { return }
        try? await api.killTerminal(id: id)
        removeTerminal(id)
    }

    private func removeTerminal(_ id: String) {
        guard terminals.contains(where: { $0.id == id }) else { return }
        terminals.removeAll { $0.id == id }
        if activeTerminalId == id { activeTerminalId = terminals.last?.id }
    }

    /// terminal_created / terminal_closed for this thread (routed by ThreadModel).
    func handleTerminalEvent(_ e: ThreadEvent) {
        switch e.type {
        case "terminal_created":
            // The listing carries the PTY's grid; the event does not.
            if let id = e.data["sessionId"]?.string { activeTerminalId = id }
            Task { await loadTerminals() }
        case "terminal_closed":
            if let id = e.data["sessionId"]?.string { removeTerminal(id) }
        default:
            break
        }
    }

    func loadAll() async {
        async let w: Void = loadWorkspace()
        async let f: Void = loadFiles()
        async let c: Void = loadChanges()
        async let t: Void = loadTerminals()
        _ = await (w, f, c, t)
    }

    func loadWorkspace() async {
        guard let api = self.api, let id = workspaceId else { workspaceMissing = true; return }
        do {
            let next = try await api.workspace(id: id)
            let moved = next.path != workspace?.path
            workspace = next
            workspaceMissing = false
            // The relative paths in Changes hang off the workspace's folder.
            if moved, !writes.isEmpty { await regroup() }
        } catch {
            if (error as? APIError)?.status == 404 { workspaceMissing = true }
        }
    }

    func loadFiles() async {
        guard let id = workspaceId else { filesLoaded = true; return }
        // No link to the Mac yet: say so, rather than show the project as empty.
        guard let api = self.api else {
            if files.isEmpty { filesError = String(localized: "Not connected to your computer.") }
            filesLoaded = true
            return
        }
        do {
            files = try await api.workspaceFiles(id: id, showHidden: showHidden)
            filesError = nil
        } catch {
            if error.isCancellation { return }
            if files.isEmpty { filesError = error.localizedDescription }
        }
        filesLoaded = true
    }

    func loadChanges() async {
        guard let api = self.api else { return }
        async let w = api.threadFileWrites(threadId: threadId)
        async let s = api.threadDiffStats(threadId: threadId)
        if let w = try? await w, w != writes {
            writes = w
            await regroup()
        }
        if let s = try? await s { stats = s }
        changesLoaded = true
    }

    /// Groups the writes off the main thread; a newer call wins.
    private func regroup() async {
        groupsGeneration += 1
        let generation = groupsGeneration
        let next = await Self.grouped(writes, workspacePath: workspace?.path)
        if generation == groupsGeneration { groups = next }
    }

    private nonisolated static func grouped(_ writes: [FileWrite], workspacePath: String?) async -> [FileChangeGroup] {
        FileChangeGroup.group(writes, workspacePath: workspacePath)
    }

    func node(at path: String) -> FileNode? { FileNode.find(path, in: files) }

    func children(of path: String?) -> [FileNode] {
        guard let path, !path.isEmpty else { return files }
        return node(at: path)?.children ?? []
    }

    // MARK: - Live updates

    func connect() {
        guard let id = workspaceId, connectedFor != id, let backend = self.api?.backend else { return }
        connectedFor = id
        socketLoop = Task { [weak self] in
            guard let self else { return }
            do {
                let s = try await backend.socket(path: "/ws/workspace/\(id)")
                socket = s
                if showHidden { await sendHiddenPreference() }
                for await m in s.messages {
                    guard case .text(let text) = m else { continue }
                    // A tree sync is the whole project (up to 20 000 entries,
                    // megabytes of JSON) and comes again a second after every
                    // change: read it off the main thread.
                    guard let event = await Self.decode(text) else { continue }
                    apply(event)
                }
            } catch {
                // The panel still works from plain fetches; pull-to-refresh covers it.
            }
            if connectedFor == id { connectedFor = nil }
        }
    }

    func disconnect() {
        socketLoop?.cancel()
        socketLoop = nil
        if let s = socket { Task { await s.close() } }
        socket = nil
        connectedFor = nil
    }

    private func sendHiddenPreference() async {
        guard let socket else { return }
        let msg: JSONValue = ["type": "set_show_hidden_files", "showHiddenFiles": .bool(showHidden)]
        try? await socket.send(text: msg.text)
    }

    private enum SocketEvent: Sendable {
        case tree([FileNode])
        case change(String)
    }

    private nonisolated static func decode(_ text: String) async -> SocketEvent? {
        guard let json = JSONValue.parse(text) else { return nil }
        switch json["type"]?.string {
        case "file_tree_sync":
            return .tree(FileNode.sorted((json["files"]?.array ?? []).compactMap(FileNode.init)))
        case "file_change":
            return json["path"]?.string.map { .change(FileNode.slashed($0)) }
        default:
            return nil
        }
    }

    private func apply(_ event: SocketEvent) {
        switch event {
        case .tree(let tree):
            if tree != files { files = tree }
            filesLoaded = true
            filesError = nil
        case .change(let path):
            fileVersions[path, default: 0] += 1
        }
    }
}

extension WorkspaceModel: FileSource {
    var hasNoFolder: Bool { workspaceMissing || workspaceId == nil }

    /// Opens a workspace HTML page in the computer's Biny browser (the
    /// Browser tab), served from the workspace's folder so its relative
    /// scripts, styles and images load as on the desktop.
    func openPageInBrowser(_ path: String) async throws {
        guard let api = self.api, let workspaceId else { throw APIError(status: 0, message: "No workspace") }
        let url = try await api.startStaticPreview(workspaceId: workspaceId, entryFile: path)
        browser.open(url)
    }

    func fileContent(_ path: String) async throws -> FileContent {
        guard let api, let workspaceId else { throw APIError(status: 0, message: String(localized: "No workspace.")) }
        return try await api.fileContent(workspaceId: workspaceId, path: path)
    }

    func fileBytes(_ path: String) async throws -> Data {
        guard let api, let workspaceId else { throw APIError(status: 0, message: String(localized: "No workspace.")) }
        return try await api.fileBytes(workspaceId: workspaceId, path: path, version: cacheVersion(of: path))
    }

    /// The file's size and modification time from the tree, which name its
    /// bytes. Nil once the Mac said it changed since the tree came (the tree
    /// may not have caught up) or when it didn't say: then it is fetched.
    func cacheVersion(of path: String) -> String? {
        guard fileVersions[path] == nil, let node = FileNode.find(path, in: files), !node.isDirectory,
              let size = node.size, let modified = node.modifiedAt else { return nil }
        return "\(size)@\(modified.timeIntervalSince1970)"
    }

    func version(of path: String) -> Int? { fileVersions[path] }
}
