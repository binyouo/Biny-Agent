// Typed REST surface over a Backend. Read/CRUD only: generation happens on
// the /ws/threads socket (see ThreadSocket).

import Foundation
import os

enum ProjectThreadSort: String, Sendable, Equatable, CaseIterable {
    case recent
    case manual

    init(raw: String?) {
        self = raw == "manual" ? .manual : .recent
    }
}

struct AppSettings: Sendable, Equatable {
    var defaultModel: String?
    var theme: String
    var language: String
    /// The base46 theme the Mac uses per appearance (nil = Biny's stock look).
    var darkTheme: String?
    var lightTheme: String?
    /// The Mac sidebar's project order (workspace ids), as dragged there.
    var projectOrder: [String]
    /// Each project's chats in the order they were dragged to on the Mac
    /// (settings.ui.projectThreadOrder, {projectId: [threadId, …]}).
    var projectThreadOrder: [String: [String]]
    /// How chats inside each project sort: recent activity (default) or manual drag order
    /// (settings.ui.projectThreadSort, "recent" | "manual").
    var projectThreadSort: ProjectThreadSort
    /// Include completed Lead child sessions in Unread lists and badges (default false).
    var showLeadChildrenInUnread: Bool
    /// A Lead's chats start folded under it in the list (settings.ui.foldLeadThreads,
    /// the desktop's switch).
    var foldLeadThreads: Bool
    /// Settings → Notifications "Mute Lead child threads" (settings.ui.muteLeadChildNotifications,
    /// on unless set false): a Lead child's notifications are muted on the phone and the computer.
    var muteLeadChildNotifications: Bool
    /// "Still notify when a child needs me" (settings.ui.notifyLeadChildNeedsYou, on unless set false).
    var notifyLeadChildNeedsYou: Bool
    var favoriteModels: [String]
    /// Settings → Chat "Auto-collapse reasoning": live thinking stays folded until opened.
    var autoCollapseReasoning: Bool
    /// The Mac sidebar's workspaces: named groups of its projects.
    var spaces: [SidebarSpace]
    /// Settings → Chat → Companion persona (chat.companionEnabled, on unless
    /// set false). Off, the main conversation has no face to pat at its top
    /// (Discord: flydreamu2).
    var companion: Bool
    /// Settings → General → Use on the computer (general.binyEnabled and
    /// general.herdrEnabled, each on unless set false; desktop hds_off.go).
    /// Biny can't be off while herdr is off too.
    var binyEnabled: Bool
    var herdrEnabled: Bool
    /// Settings → General → Features to show: the ids unchecked there
    /// (general.hiddenFeatures; Settings/Features.swift).
    var hiddenFeatures: [String]

    init(_ json: JSONValue?) {
        defaultModel = json?["chat"]?["defaultModel"]?.string
        theme = json?["general"]?["theme"]?.string ?? "system"
        language = json?["general"]?["language"]?.string ?? "en"
        darkTheme = json?["themeConfig"]?["darkTheme"]?.string
        lightTheme = json?["themeConfig"]?["lightTheme"]?.string
        projectOrder = json?["ui"]?["projectSidebarOrder"]?.array?.compactMap(\.string) ?? []
        var threadOrder: [String: [String]] = [:]
        for (k, v) in json?["ui"]?["projectThreadOrder"]?.object ?? [:] {
            let ids = v.array?.compactMap(\.string) ?? []
            if !ids.isEmpty { threadOrder[k] = ids }
        }
        projectThreadOrder = threadOrder
        projectThreadSort = ProjectThreadSort(raw: json?["ui"]?["projectThreadSort"]?.string)
        showLeadChildrenInUnread = json?["ui"]?["showLeadChildrenInUnread"]?.bool ?? false
        foldLeadThreads = json?["ui"]?["foldLeadThreads"]?.bool ?? false
        muteLeadChildNotifications = json?["ui"]?["muteLeadChildNotifications"]?.bool ?? true
        notifyLeadChildNeedsYou = json?["ui"]?["notifyLeadChildNeedsYou"]?.bool ?? true
        favoriteModels = json?["favoriteModels"]?.array?.compactMap(\.string) ?? []
        autoCollapseReasoning = json?["chat"]?["autoCollapseReasoning"]?.bool ?? false
        spaces = SidebarSpace.decode(json?["ui"]?["sidebarSpaces"])
        companion = json?["chat"]?["companionEnabled"]?.bool ?? true
        herdrEnabled = json?["general"]?["herdrEnabled"]?.bool ?? true
        binyEnabled = (json?["general"]?["binyEnabled"]?.bool ?? true) || !herdrEnabled
        hiddenFeatures = json?["general"]?["hiddenFeatures"]?.array?.compactMap(\.string) ?? []
    }
}

/// One of the Mac sidebar's workspaces (desktop ux72_spaces.go): a name
/// over a set of projects, kept in settings.ui.sidebarSpaces as
/// [{id, name, projects}]. A project sits in one workspace at most.
struct SidebarSpace: Sendable, Equatable, Identifiable {
    let id: String
    let name: String
    /// Workspace ids, and "__uncategorized__" for chats in no project.
    let projects: [String]

    static func decode(_ json: JSONValue?) -> [SidebarSpace] {
        (json?.array ?? []).compactMap { v in
            guard let id = v["id"]?.string, !id.isEmpty else { return nil }
            return SidebarSpace(id: id, name: v["name"]?.string ?? "",
                                projects: v["projects"]?.array?.compactMap(\.string).filter { !$0.isEmpty } ?? [])
        }
    }
}

struct APIError: Error, LocalizedError, Sendable {
    let status: Int
    let message: String
    var errorDescription: String? { message }
}

final class BinyAPI: Sendable {
    let backend: any Backend
    /// Which paired computer this talks to, so the disk cache keeps each
    /// one's files apart. Nil (tests, dev surfaces): nothing is kept on disk.
    let scope: String?
    let disk: DiskCache?

    init(backend: any Backend, scope: String? = nil, disk: DiskCache? = nil) {
        self.backend = backend
        self.scope = scope
        self.disk = disk ?? (scope == nil ? nil : DiskCache.shared)
    }

    /// GET `path`'s body, from the disk cache when `version` says the bytes
    /// under it can't have changed (nil: always from the computer). Read
    /// once, an attachment no longer comes down the relay again.
    func cachedBody(_ path: String, version: String?) async throws -> Data {
        guard let version, let scope, let disk else { return try check(await backend.get(path)).body }
        let key = DiskCache.key(scope, path, version)
        if let hit = disk.data(for: key) { return hit }
        let body = try check(await backend.get(path)).body
        disk.store(body, for: key)
        return body
    }

    /// Gallery-cache and herdr transcript image files never change under their
    /// name (content SHA-256 hash or write-once message id/index). Any other
    /// path, such as a file on the Mac an agent may write again, is fetched
    /// every time.
    static func isImmutable(_ path: String) -> Bool {
        (path.hasPrefix("/api/gallery/cache/") || path.hasPrefix("/api/herdr/image/")) && !path.contains("?")
    }

    func check(_ r: HTTPResponse) throws -> HTTPResponse {
        guard r.isOK else {
            let msg = r.json?["error"]?.string ?? "HTTP \(r.status)"
            throw APIError(status: r.status, message: msg)
        }
        return r
    }

    func health() async throws -> Bool {
        let r = try await backend.get("/api/health")
        return r.isOK && r.json?["status"]?.string == "ok"
    }

    /// The Mac's own name, for telling paired Macs apart. Nil from a Mac
    /// too old to say.
    func macIdentity() async throws -> MacIdentity {
        MacIdentity(health: try check(await backend.get("/api/health")).json)
    }

    /// The computer's own Biny update (GET /api/update/status): what it
    /// runs, and what its updater has found or downloaded.
    func desktopUpdate() async throws -> DesktopUpdate {
        DesktopUpdate(try check(await backend.get("/api/update/status")).json)
    }

    /// Has the computer's updater look for a new version now (POST
    /// /api/update/check): update-available (its download may start on its
    /// own), update-not-available, update-downloaded, or error with why.
    func checkDesktopUpdate() async throws -> (status: String, message: String?) {
        let json = try check(await backend.post("/api/update/check", json: .object([:]))).json
        return (json?["status"]?.string ?? "error", json?["message"]?.string)
    }

    /// Starts the computer's download. The request answers only when the
    /// download is done, so callers fire it and follow /api/update/status.
    func downloadDesktopUpdate() async throws {
        _ = try check(await backend.post("/api/update/download", json: .object([:])))
    }

    /// Restarts the computer's Biny into the downloaded update. "installing"
    /// when it goes ahead; "not-ready" with nothing downloaded; anything
    /// else (an older Biny) means it asked at the computer instead.
    func installDesktopUpdate() async throws -> String {
        let r = try await backend.post("/api/update/install", json: .object([:]))
        return r.json?["status"]?.string ?? "error"
    }

    func settings() async throws -> AppSettings {
        try await settingsRead.get(self, "/api/settings") { AppSettings($0) }
    }
    private let settingsRead = Revalidated<AppSettings>()

    /// An answer asked for on every return to the app and every reconnect,
    /// kept with its ETag: one that hasn't changed comes back as an empty
    /// 304, not over the network and through the parser again.
    private final class Revalidated<T: Sendable>: Sendable {
        private let held = OSAllocatedUnfairLock<(etag: String, value: T)?>(initialState: nil)

        func get(_ api: BinyAPI, _ path: String, _ decode: (JSONValue?) -> T) async throws -> T {
            let held = held.withLock { $0 }
            let r = try await api.backend.request("GET", path, headers: held.map { ["If-None-Match": $0.etag] } ?? [:], body: nil)
            if r.status == 304, let held { return held.value }
            let value = decode(try api.check(r).json)
            let etag = BinyAPI.etag(r)
            self.held.withLock { $0 = etag.map { (etag: $0, value: value) } }
            return value
        }
    }

    private static func etag(_ r: HTTPResponse) -> String? {
        r.headers.first { $0.key.caseInsensitiveCompare("etag") == .orderedSame }?.value
    }

    func setProjectThreadSort(_ mode: ProjectThreadSort) async throws -> AppSettings {
        let r = try check(await backend.put("/api/settings", json: .object(["ui": .object(["projectThreadSort": .string(mode.rawValue)])])))
        return AppSettings(r.json)
    }

    /// Writes one settings.ui boolean (muteLeadChildNotifications, notifyLeadChildNeedsYou).
    func setUISwitch(_ key: String, _ on: Bool) async throws -> AppSettings {
        let r = try check(await backend.put("/api/settings", json: .object(["ui": .object([key: .bool(on)])])))
        return AppSettings(r.json)
    }

    func setShowLeadChildrenInUnread(_ on: Bool) async throws -> AppSettings {
        let r = try check(await backend.put("/api/settings", json: .object(["ui": .object(["showLeadChildrenInUnread": .bool(on)])])))
        return AppSettings(r.json)
    }

    func models() async throws -> [ModelInfo] {
        try await modelsRead.get(self, "/api/models") { ($0?["data"]?.array ?? []).compactMap(ModelInfo.init) }
    }
    private let modelsRead = Revalidated<[ModelInfo]>()

    /// The whole list is megabytes on a long history, and it is read again
    /// on every reconnect and return to the app: through the relay on a
    /// phone network that was seconds of "Reconnecting". The last list is
    /// kept with its ETag, and a list that hasn't changed comes back as an
    /// empty 304. It is asked for as the desktop sidebar asks
    /// (`fields=list`): without every chat's active path, the list on a
    /// long history went from 270 KB to 70 KB through the relay, read again
    /// in full whenever any chat changed, and the chat being opened waited
    /// behind it on a poor network (Discord: tangcuyu). A chat takes its
    /// path from its own fetch. `delta=1`: when some chats changed, the
    /// server may send only those (`ThreadListing.with`; postmortem/419),
    /// 2 KB instead of 100.
    static let threadListPath = "/api/threads?fields=list&delta=1"
    func threads() async throws -> [ChatThread] {
        var held = listing
        if held == nil, let copy = diskListing.withLock({ $0 }) { held = await copy.value }
        let r = try await backend.request("GET", Self.threadListPath, headers: held?.etag.map { ["If-None-Match": $0] } ?? [:], body: nil)
        if r.status == 304, let held {
            keep(held)
            return held.threads
        }
        let json = try check(r).json
        let etag = Self.etag(r)
        let next: ThreadListing
        if json?.array != nil {
            next = ThreadListing(json, etag: etag)
        } else if let json, let changed = held?.with(json, etag: etag) {
            next = changed
        } else {
            // Not a difference from the list held here: the whole one.
            let whole = try check(await backend.request("GET", Self.threadListPath, headers: [:], body: nil))
            next = ThreadListing(whole.json, etag: Self.etag(whole))
        }
        keep(next)
        return next.threads
    }

    /// The last list the computer sent, for the disk copy.
    var listing: ThreadListing? { threadList.withLock { $0 } }
    private let threadList = OSAllocatedUnfairLock<ThreadListing?>(initialState: nil)

    /// The disk copy being read, for the first fetch of a cold start: it
    /// waits for the few milliseconds that takes and asks for what changed
    /// since, not for all of it.
    func startFrom(_ copy: Task<ThreadListing?, Never>) { diskListing.withLock { $0 = copy } }
    private let diskListing = OSAllocatedUnfairLock<Task<ThreadListing?, Never>?>(initialState: nil)

    private func keep(_ l: ThreadListing) {
        threadList.withLock { $0 = l }
        diskListing.withLock { $0 = nil }
    }

    /// Worktrees are included so threads in them can be folded into their
    /// root project (the desktop sidebar does the same).
    func workspaces() async throws -> [Workspace] {
        let r = try check(await backend.get("/api/workspaces?includeWorktrees=true"))
        return (r.json?.array ?? []).compactMap(Workspace.init)
    }

    /// The GTD sidebar's thread labels, in their order.
    func threadLabels() async throws -> [ThreadLabel] {
        let r = try check(await backend.get("/api/thread-labels"))
        return (r.json?.array ?? []).compactMap(ThreadLabel.init)
    }

    /// One folder on the computer and its subfolders (GET /api/fs/browse).
    /// Nil path starts at the computer's home folder.
    func browseFolders(_ path: String?, showHidden: Bool = false) async throws -> FolderListing {
        let r = try await backend.get("/api/fs/browse" + Self.query([("path", path), ("showHidden", showHidden ? "true" : nil)]))
        // A Mac on an older Biny has no such route.
        if r.status == 404, r.json?["code"]?.string == nil { throw APIError(status: 404, message: String(localized: "Update Biny on your computer to create projects from here.")) }
        guard let listing = FolderListing(try check(r).json) else { throw APIError(status: r.status, message: "Bad folder listing") }
        return listing
    }

    /// A new empty folder `name` inside `parent` on the computer (POST
    /// /api/fs/mkdir); its path comes back.
    func createFolder(in parent: String, name: String) async throws -> String {
        let r = try await backend.post("/api/fs/mkdir", json: .object(["parent": .string(parent), "name": .string(name)]))
        // A Mac on an older Biny has no such route.
        if r.status == 404, r.json?["code"]?.string == nil { throw APIError(status: 404, message: String(localized: "Update Biny on your computer to make folders from here.")) }
        guard let path = try check(r).json?["path"]?.string else { throw APIError(status: r.status, message: "Bad folder payload") }
        return path
    }

    /// Make a folder on the computer a project. A folder that already is
    /// one comes back as that project (the server answers 409 with it).
    func createProject(path: String, name: String) async throws -> Workspace {
        let r = try await backend.post("/api/workspaces", json: .object(["path": .string(path), "name": .string(name)]))
        if r.status == 409, let existing = r.json?["workspace"].flatMap(Workspace.init) { return existing }
        guard let ws = try check(r).json.flatMap(Workspace.init) else { throw APIError(status: r.status, message: "Bad project payload") }
        return ws
    }

    /// The folders a project spans besides its own (PUT
    /// /api/workspaces/:id/additional-paths); the project comes back as
    /// saved, the server having dropped repeats and the project's own
    /// folder. An empty list clears them.
    func setProjectFolders(_ id: String, paths: [String]) async throws -> Workspace {
        let r = try await backend.put("/api/workspaces/\(id)/additional-paths", json: .object(["paths": .array(paths.map(JSONValue.string))]))
        // A Mac on an older Biny has no such route.
        if r.status == 404, r.json?["error"] == nil { throw APIError(status: 404, message: String(localized: "Update Biny on your computer to give a project more folders.")) }
        guard let ws = try check(r).json.flatMap(Workspace.init) else { throw APIError(status: r.status, message: "Bad project payload") }
        return ws
    }

    func thread(_ id: String) async throws -> (ChatThread, [ChatMessage]) {
        let r = try check(await backend.get("/api/threads/\(id)"))
        guard let json = r.json, let t = ChatThread(json) else { throw APIError(status: r.status, message: "Bad thread payload") }
        let messages = (json["messages"]?.array ?? []).compactMap(ChatMessage.init)
        return (t, messages)
    }

    /// One page of a thread's active path: the last `tail` messages, or
    /// (`before` set) the `limit` before that message. `offset` is the path
    /// index of the first message and `total` the path's length; both nil
    /// from a Mac too old to page, which sends the whole thread. A Mac whose
    /// path no longer holds `before` answers 409.
    struct ThreadPage { let thread: ChatThread; let messages: [ChatMessage]; let offset: Int?; let total: Int? }
    func threadPage(_ id: String, tail: Int = 0, before: String? = nil, limit: Int = 200) async throws -> ThreadPage {
        let q = before.map { "before=\($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? $0)&limit=\(limit)" } ?? "tail=\(tail)"
        try await paced(id)
        let r = try check(await backend.get("/api/threads/\(id)?\(q)"))
        guard let json = r.json, let t = ChatThread(json) else { throw APIError(status: r.status, message: "Bad thread payload") }
        let messages = (json["messages"]?.array ?? []).compactMap(ChatMessage.init)
        let num = { (k: String) -> Int? in json[k]?.double.map { Int($0) } }
        return ThreadPage(thread: t, messages: messages, offset: num("messagesOffset"), total: num("messagesTotal"))
    }

    /// How full the model's context window is for this thread (GET
    /// /api/threads/:id/context-usage), as the composer's ring shows it.
    /// nil from a Mac too old to say.
    func contextUsage(_ id: String, model: String) async throws -> ContextUsage? {
        let m = model.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? model
        let r = try await backend.get("/api/threads/\(id)/context-usage?model=\(m)")
        if r.status == 404 { return nil }
        return try check(r).json.flatMap(ContextUsage.init)
    }

    /// Every message the reader sent on the thread's active path, oldest
    /// first (GET /api/threads/:id/turns): the thread is held a page at a
    /// time, and its message rail still marks them all. nil from a Mac too
    /// old to list them.
    func threadTurns(_ id: String) async throws -> [TurnRailMark]? {
        let r = try await backend.get("/api/threads/\(id)/turns")
        if r.status == 404 { return nil }
        let json = try check(r).json
        return (json?["turns"]?.array ?? []).compactMap { t in
            guard let id = t["id"]?.string, !id.isEmpty else { return nil }
            return TurnRailMark(id: id, text: t["text"]?.string ?? "")
        }
    }

    /// Waits its turn to fetch thread `id` (see `FetchPacer`). A cancelled
    /// caller stops waiting and throws.
    private func paced(_ id: String) async throws {
        var warned = false
        while true {
            let (wait, held) = pacer.withLock { p in (p.claim(id, now: Date()), p.throttling(id)) }
            if wait <= 0 { return }
            if held, !warned {
                warned = true
                Log.relay.error("thread \(id) fetched too often; next in \(String(format: "%.1f", wait))s")
            }
            try await Task.sleep(for: .seconds(wait))
        }
    }
    private let pacer = OSAllocatedUnfairLock(initialState: FetchPacer())

    /// Whether the thread is there, without its messages. True: there;
    /// false: the Mac said 404; nil: no answer. One ask per thread at a
    /// time, and an answer holds a while (see `ThreadProbes`).
    func probeThread(_ id: String) async -> Bool? {
        await probes.exists(id) { [self] in
            do {
                _ = try await threadPage(id, tail: 1) // one message: only whether it is there
                return true
            } catch let e as APIError where e.status == 404 {
                return false
            } catch {
                return nil
            }
        }
    }
    private let probes = ThreadProbes()

    func threadExists(_ id: String) async -> Bool { await probeThread(id) == true }

    /// `noProject`: the chat starts outside every project, even when the Mac
    /// has a default project that a chat with no `workspaceId` would join.
    func createThread(title: String, model: String?, reasoningEffort: String? = nil, workspaceId: String? = nil,
                      noProject: Bool = false) async throws -> ChatThread {
        var body: [String: JSONValue] = ["title": .string(title)]
        if let model { body["model"] = .string(model) }
        if let reasoningEffort { body["reasoningEffort"] = .string(reasoningEffort) }
        if let workspaceId { body["workspaceId"] = .string(workspaceId) }
        if noProject && workspaceId == nil { body["noProject"] = .bool(true) }
        let r = try check(await backend.post("/api/threads", json: .object(body)))
        guard let t = r.json.flatMap(ChatThread.init) else { throw APIError(status: r.status, message: "Bad thread payload") }
        return t
    }

    /// A new chat holding this one's messages up to and including
    /// `messageId`, in its project, with its model.
    func branchThread(_ id: String, at messageId: String) async throws -> ChatThread {
        let r = try check(await backend.post("/api/threads/\(id)/branch", json: ["targetMessageId": .string(messageId)]))
        guard let t = r.json.flatMap(ChatThread.init) else { throw APIError(status: r.status, message: "Bad thread payload") }
        return t
    }

    func deleteThread(_ id: String) async throws {
        _ = try check(await backend.delete("/api/threads/\(id)"))
    }

    // MARK: Recently Deleted

    /// The chats in Recently Deleted, newest deleted first; nil from a Mac
    /// whose Biny predates it (it deletes for good).
    func deletedThreads() async throws -> [DeletedThread]? {
        let r = try await backend.get("/api/trash/threads")
        if r.status == 404 { return nil }
        let ok = try check(r)
        guard let list = ok.json?["threads"]?.array else { return nil }
        return list.compactMap(DeletedThread.init)
    }

    /// Back on the list: the chat as the Mac lists it.
    func restoreThread(_ id: String) async throws -> ChatThread {
        let r = try check(await backend.post("/api/trash/threads/\(id)/restore", json: .object([:])))
        guard let t = r.json?["thread"].flatMap(ChatThread.init) else { throw APIError(status: r.status, message: "Bad thread payload") }
        return t
    }

    /// Gone for good, before its 30 days are up.
    func purgeThread(_ id: String) async throws {
        _ = try check(await backend.delete("/api/trash/threads/\(id)"))
    }

    /// Remove one message (the Mac broadcasts `message_deleted`).
    func deleteMessage(_ id: String) async throws {
        _ = try check(await backend.delete("/api/messages/\(id)"))
    }

    struct DedupeRepliesResult: Equatable, Sendable {
        let removed: Int
        let kept: Int
    }

    /// Collapse duplicate assistant replies on a thread's active path.
    /// Pass `messageId` to deduplicate only copies in that assistant message's block.
    func dedupeReplies(_ threadId: String, messageId: String? = nil) async throws -> DedupeRepliesResult {
        var body: [String: JSONValue] = [:]
        if let messageId, !messageId.isEmpty { body["messageId"] = .string(messageId) }
        let r = try check(await backend.post("/api/threads/\(threadId)/dedupe-replies", json: .object(body)))
        let data = r.json?["data"] ?? r.json
        return DedupeRepliesResult(removed: data?["removed"]?.int ?? 0, kept: data?["kept"]?.int ?? 0)
    }

    func updateThread(_ id: String, fields: JSONValue) async throws {
        _ = try check(await backend.put("/api/threads/\(id)", json: fields))
    }

    /// The chat's scheduled send (electron/scheduledSend.ts): replaces the
    /// one set; a time already past sends now.
    func setScheduledSend(_ threadId: String, text: String, at: Date) async throws {
        _ = try check(await backend.put("/api/threads/\(threadId)/scheduled-send",
                                        json: ["text": .string(text), "at": .number((at.timeIntervalSince1970 * 1000).rounded())]))
    }

    func cancelScheduledSend(_ threadId: String) async throws {
        _ = try check(await backend.delete("/api/threads/\(threadId)/scheduled-send"))
    }

    // MARK: Composer pickers

    /// Skills the Mac knows, for the composer's `/` menu (content omitted).
    func skills(workspacePath: String?) async throws -> [SkillInfo] {
        let r = try check(await backend.get("/api/skills" + Self.query([("workspacePath", workspacePath)])))
        return (r.json?["skills"]?.array ?? []).compactMap(SkillInfo.init)
    }

    func prompts() async throws -> [PromptInfo] {
        let r = try check(await backend.get("/api/prompts"))
        return (r.json?.array ?? []).compactMap(PromptInfo.init)
    }

    /// The commands the computer's plugins registered, as the desktop's `/` lists them.
    func pluginCommands() async throws -> [PluginCommandInfo] {
        let r = try check(await backend.get("/api/plugins/commands"))
        return (r.json?.array ?? []).compactMap(PluginCommandInfo.init)
    }

    /// Runs one on the computer and answers when it has ended.
    func runPluginCommand(_ id: String) async throws {
        _ = try check(await backend.post("/api/plugins/execute-command", json: ["commandId": .string(id)]))
    }

    func referenceKinds() async throws -> [ReferenceKindInfo] {
        let r = try check(await backend.get("/api/refs/kinds"))
        return (r.json?["kinds"]?.array ?? []).compactMap(ReferenceKindInfo.init).sorted { $0.order < $1.order }
    }

    /// The same search the desktop `@` picker runs: cross-kind by relevance
    /// with a query, a few per kind when browsing, many when one kind is named.
    func searchReferences(query: String, kinds: [String], threadId: String?, workspaceId: String?, limitPerKind: Int) async throws -> [ReferenceCandidate] {
        let path = "/api/refs/search" + Self.query([
            ("q", query),
            ("kinds", kinds.isEmpty ? nil : kinds.joined(separator: ",")),
            ("threadId", threadId),
            ("workspaceId", workspaceId),
            ("limitPerKind", String(limitPerKind)),
            ("limit", String(limitPerKind * max(kinds.count, 8))),
            ("timeZone", TimeZone.current.identifier),
            // The picker's own words (date names, crystal stages) in the app's language.
            ("lang", Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first),
        ])
        let r = try check(await backend.get(path))
        return (r.json?["results"]?.array ?? []).compactMap(ReferenceCandidate.init)
    }

    /// `/compact`: fold older turns into a summary. Slow (the Mac runs a
    /// model over the history); the socket's context_compacted event is the
    /// reliable finish signal, this answer is the fast path.
    func compactThread(_ id: String, model: String?) async throws -> CompactResult {
        var body: [String: JSONValue] = [:]
        if let model { body["model"] = .string(model) }
        let r = try check(await backend.post("/api/threads/\(id)/compact", json: .object(body)))
        return CompactResult(r.json)
    }

    /// Hold to talk's Polish: what was said, cleaned up by the computer's
    /// tool model (misheard words, punctuation, filler words).
    func polishDictation(_ text: String) async throws -> String {
        let r = try check(await backend.post("/api/dictation/polish", json: ["text": .string(text)]))
        return r.json?["text"]?.string ?? ""
    }

    struct PromptOptimizeResult: Equatable, Sendable {
        let prompt: String
        let model: String?
    }

    /// Rewrites a composer draft prompt via POST /api/prompt/optimize.
    func optimizePrompt(
        _ prompt: String,
        model: String? = nil,
        threadId: String? = nil,
        mode: String = "chat"
    ) async throws -> PromptOptimizeResult {
        var body: [String: JSONValue] = [
            "prompt": .string(prompt),
            "mode": .string(mode),
        ]
        if let model, !model.isEmpty { body["model"] = .string(model) }
        if let threadId, !threadId.isEmpty { body["threadId"] = .string(threadId) }
        let r = try check(await backend.post("/api/prompt/optimize", json: .object(body)))
        return PromptOptimizeResult(
            prompt: r.json?["prompt"]?.string ?? "",
            model: r.json?["model"]?.string
        )
    }

    /// `?a=1&b=2` from pairs, skipping nils; strict percent-encoding so a
    /// query containing `&`, `=` or `+` survives.
    static func query(_ pairs: [(String, String?)]) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let parts = pairs.compactMap { key, value -> String? in
            guard let value else { return nil }
            return key + "=" + (value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")
        }
        return parts.isEmpty ? "" : "?" + parts.joined(separator: "&")
    }

    func switchVersion(messageId: String, direction: String) async throws -> [String] {
        let r = try check(await backend.post("/api/messages/\(messageId)/switch-version", json: ["direction": .string(direction)]))
        return r.json?["activePath"]?.array?.compactMap(\.string) ?? []
    }

    /// Add or remove one emoji reaction. The Mac stores it in the message's
    /// metadata and sends every client the row as message_updated; the row
    /// it returns is the same one.
    func setReaction(messageId: String, emoji: String, add: Bool) async throws -> ChatMessage? {
        let r = try check(await backend.post("/api/messages/\(messageId)/reactions", json: [
            "emoji": .string(emoji),
            "op": .string(add ? "add" : "remove"),
        ]))
        return r.json.flatMap(ChatMessage.init)
    }

    /// Create (accept) or dismiss the skill suggested under message id.
    func answerSkillSuggestion(messageId: String, accept: Bool) async throws {
        _ = try check(await backend.post("/api/skill-suggestions/\(messageId)", json: ["accept": .bool(accept)]))
    }

    /// Extract the task id from a persisted subagent message id (`subagent-<taskId>-<ts>`).
    private static func subagentTaskId(from messageId: String) -> String? {
        let base = messageId.components(separatedBy: "--").last ?? messageId
        guard base.hasPrefix("subagent-") else { return nil }
        let tail = base.dropFirst("subagent-".count)
        guard let lastDash = tail.lastIndex(of: "-") else { return nil }
        let ts = tail[tail.index(after: lastDash)...]
        guard !ts.isEmpty, ts.allSatisfy(\.isNumber) else { return nil }
        let id = String(tail[..<lastDash])
        return id.isEmpty ? nil : id
    }

    /// The transcripts of a thread's subagents, one message per agent, keyed
    /// to the Task call that started it (`parentToolCallId`).
    func subagentMessages(threadId: String) async throws -> [(toolCallId: String, taskId: String?, message: ChatMessage)] {
        let r = try check(await backend.get("/api/threads/\(threadId)/subagent-messages"))
        return (r.json?.array ?? []).compactMap { row in
            guard let call = row["parentToolCallId"]?.string, let m = ChatMessage(row) else { return nil }
            let taskId = row["metadata"]?["subagentTaskId"]?.string ?? Self.subagentTaskId(from: m.id)
            return (call, taskId, m)
        }
    }

    /// The subagents still running on a thread, as they stand right now: the
    /// stored rows lag the stream.
    func liveSubagents(threadId: String) async throws -> [(toolCallId: String, taskId: String?, message: ChatMessage)] {
        let r = try check(await backend.get("/api/threads/\(threadId)/subagents/live"))
        return (r.json?.array ?? []).compactMap { snap in
            guard let call = snap["context"]?["parentToolCallId"]?.string, let msg = snap["message"], let id = msg["id"]?.string,
                  let m = ChatMessage(.object(["id": .string(id), "threadId": .string(threadId), "message": msg])) else { return nil }
            return (call, snap["context"]?["taskId"]?.string, m)
        }
    }

    /// A subagent task's status in the Mac's task registry; nil once the
    /// registry no longer has it (it drops tasks on restart).
    func agentTask(_ id: String) async throws -> SubagentTaskStatus? {
        let r = try await backend.get("/api/agents/tasks/\(id)")
        if r.status == 404 { return nil }
        return SubagentTaskStatus(try check(r).json?["task"])
    }

    /// Run an interrupted subagent again from its saved transcript; its
    /// result lands in the same Task call.
    @discardableResult
    func resumeAgentTask(_ id: String) async throws -> (id: String?, task: SubagentTaskStatus?) {
        let r = try check(await backend.post("/api/agents/tasks/\(id)/resume", json: .object([:])))
        let taskJson = r.json?["task"]
        return (taskJson?["id"]?.string, SubagentTaskStatus(taskJson))
    }

    struct UploadedImage: Sendable {
        /// Gallery-cache URL on the Mac, usable as a message file part.
        let url: String
        /// Where the Mac wrote it, for an edit instruction's source path.
        let filePath: String?
    }

    /// Put image bytes into the Mac's gallery cache (idempotent by hash).
    func uploadImage(_ data: Data, mediaType: String) async throws -> UploadedImage {
        let r = try check(await backend.request("POST", "/api/attachments/image", headers: ["content-type": mediaType], body: data))
        guard let j = r.json, let url = j["url"]?.string else { throw APIError(status: r.status, message: "Bad upload reply") }
        return UploadedImage(url: url, filePath: j["filePath"]?.string)
    }

    /// Store a file with the chat's project on the Mac; the URL a message
    /// names it by.
    func uploadFile(_ data: Data, mediaType: String, filename: String, threadId: String) async throws -> String {
        let name = filename.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "attachment.bin"
        let r = try check(await backend.request("POST", "/api/threads/\(threadId)/attachments",
                                                headers: ["content-type": mediaType, "x-biny-filename": name], body: data))
        guard let url = r.json?["url"]?.string else { throw APIError(status: r.status, message: "Bad upload reply") }
        return url
    }

    /// Upload a recorded voice message (AAC in .m4a). A 404 (`APIError`
    /// with status 404) means the Mac predates voice messages.
    func uploadVoiceNote(_ data: Data, mediaType: String = "audio/mp4") async throws -> (url: String, mediaType: String) {
        let r = try check(await backend.request("POST", "/api/voice-notes",
                                                headers: ["content-type": mediaType, "x-biny-filename": "voice.m4a"],
                                                body: data))
        guard let j = r.json, let url = j["url"]?.string, !url.isEmpty else { throw APIError(status: r.status, message: "Bad upload reply") }
        return (url, j["mediaType"]?.string ?? mediaType)
    }

    /// The bytes of a voice clip the Mac serves (through the relay when remote).
    func voiceNoteData(url: String) async throws -> Data {
        if let path = VoiceNote.backendPath(for: url) {
            return try check(await backend.get(path)).body
        }
        guard let u = URL(string: url), u.scheme == "https" || u.scheme == "http" else { throw APIError(status: 0, message: "Bad URL") }
        let (data, _) = try await URLSession.shared.data(from: u)
        return data
    }

    /// Forgets the kept bytes of an image `url` that would not decode. A 200
    /// that wasn't the picture (a computer answering before it had the image
    /// route, a page in its place) was kept on disk under a name that never
    /// changes, so the image stayed a grey box for good, even after the
    /// computer was updated (Discord: tangcuyu).
    func forgetImage(url: String) {
        guard let disk, let scope, let path = Self.backendImagePath(for: url), Self.isImmutable(path) else { return }
        disk.remove(DiskCache.key(scope, path, ""))
    }

    /// Fetch bytes for an image URL the server handed us. Host-local gallery
    /// URLs are rewritten onto this backend so they resolve through the tunnel.
    func imageData(url: String) async throws -> Data {
        if url.hasPrefix("data:") {
            guard let comma = url.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(url[url.index(after: comma)...])) else { throw APIError(status: 0, message: "Bad data URL") }
            return data
        }
        if let path = Self.backendImagePath(for: url) {
            return try await cachedBody(path, version: Self.isImmutable(path) ? "" : nil)
        }
        guard let u = URL(string: url) else { throw APIError(status: 0, message: "Bad URL") }
        let (data, _) = try await URLSession.shared.data(from: u)
        return data
    }

    /// The backend path an image src is fetched from, or nil for a remote
    /// URL the phone loads itself. Backend routes (`/api/…`, or a localhost
    /// URL to one) pass through. A file on the Mac (an absolute path, a
    /// Windows drive path or a `file://` URL, which agents write for images
    /// they saved: `![](/Users/me/outputs/chart.png)`) goes through
    /// `/api/files-abs-binary`, the route the desktop's own file previews and
    /// connected clients read host files with. The phone can't open the
    /// Mac's paths itself; asked for one as a backend path it got a 404.
    static func backendImagePath(for src: String) -> String? {
        if let file = macFilePath(of: src) {
            let allowed = CharacterSet.urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=#?%"))
            return "/api/files-abs-binary?path=\(file.addingPercentEncoding(withAllowedCharacters: allowed) ?? file)"
        }
        if let path = localPath(of: src) { return path }
        if src.hasPrefix("/") && !src.hasPrefix("//") { return src }
        return nil
    }

    /// The Mac file an image src names: `file:///Users/a/x.png`,
    /// `/Users/a/x.png` or `C:\a\x.png`, percent-decoded (Markdown hands the
    /// src over as a URL, so spaces and CJK names arrive encoded). Nil for
    /// backend routes (`/api/…`) and remote URLs.
    static func macFilePath(of src: String) -> String? {
        func decoded(_ s: String) -> String { s.removingPercentEncoding ?? s }
        func hasDrivePrefix<S: StringProtocol>(_ s: S) -> Bool {
            let u = s.utf8
            guard u.count >= 3 else { return false }
            let b0 = u[u.startIndex]
            let b1 = u[u.index(after: u.startIndex)]
            let b2 = u[u.index(u.startIndex, offsetBy: 2)]
            let isAlpha = (b0 >= 65 && b0 <= 90) || (b0 >= 97 && b0 <= 122)
            return isAlpha && b1 == 58 && (b2 == 47 || b2 == 92)
        }
        if src.lowercased().hasPrefix("file:") {
            var path: String
            var host = ""
            if let u = URL(string: src), u.scheme?.lowercased() == "file" {
                path = u.path(percentEncoded: false)
                host = u.host(percentEncoded: false) ?? ""
            } else {
                path = decoded(String(src.dropFirst(src.lowercased().hasPrefix("file://") ? 7 : 5)))
            }
            if path.isEmpty { return nil }
            // file:///C:/x → C:/x
            if path.hasPrefix("/"), hasDrivePrefix(path.dropFirst()) { path.removeFirst() }
            if !host.isEmpty, host != "localhost" { return "//\(host)\(path)" }
            return path
        }
        if src.hasPrefix("//") { return nil } // protocol-relative remote URL
        if src.hasPrefix("/api/") || src.hasPrefix("/ws/") { return nil }
        if src.hasPrefix("/") { return decoded(src) }
        // `C:\a\x.png` reaches here as `C:%5Ca%5Cx.png`.
        let d = decoded(src)
        if hasDrivePrefix(d) { return d }
        return nil
    }

    /// `http://localhost:23001/api/gallery/cache/x.png` → `/api/gallery/cache/x.png`
    static func localPath(of url: String) -> String? {
        guard let u = URL(string: url), let host = u.host,
              ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host) else { return nil }
        var path = u.path
        if let q = u.query { path += "?\(q)" }
        return path
    }
}

/// A folder on the computer and the folders inside it (GET /api/fs/browse).
struct FolderListing: Sendable, Equatable {
    struct Entry: Sendable, Equatable, Identifiable {
        let name: String
        let path: String
        var id: String { path }
    }
    let path: String
    let parent: String?
    let home: String
    let entries: [Entry]
    let truncated: Bool
    /// A Windows computer's drive list ("This PC", above C:\), not a folder to pick.
    let drives: Bool

    init?(_ json: JSONValue?) {
        guard let json, let path = json["path"]?.string else { return nil }
        self.path = path
        parent = json["parent"]?.string
        home = json["home"]?.string ?? path
        entries = (json["entries"]?.array ?? []).compactMap { e in
            guard let name = e["name"]?.string, let p = e["path"]?.string else { return nil }
            return Entry(name: name, path: p)
        }
        truncated = json["truncated"]?.bool ?? false
        drives = json["drives"]?.bool ?? false
    }
}
