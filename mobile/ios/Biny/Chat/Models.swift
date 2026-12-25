// Wire models for threads and messages. Parts are decoded tolerantly from
// AI SDK v5 UIMessage JSON; unknown part types survive as `.other`.

import Foundation

struct ChatThread: Identifiable, Sendable, Equatable {
    /// The server only auto-names threads whose title is exactly this
    /// sentinel (see scheduleThreadTitleGeneration in electron/server.ts),
    /// so the phone must create threads with it verbatim.
    static let untitled = "New Chat"

    let id: String
    var title: String
    /// What to show for a thread that has not been named yet.
    var displayTitle: String { Self.displayTitle(title) }
    static func displayTitle(_ title: String) -> String {
        let t = title.trimmingCharacters(in: .whitespaces)
        return t.isEmpty || t == untitled ? String(localized: "New chat") : t
    }
    var model: String?
    /// The chat's own thinking level, as the Mac composer last set it.
    var reasoningEffort: String?
    /// The chat's own Fast (priority tier) choice; nil: the model's default.
    var fastMode: Bool?
    var isGenerating: Bool
    var isFavorited: Bool
    /// Project this thread lives in (a workspace id); nil or a session
    /// workspace means "no project".
    var workspaceId: String?
    /// Desktop sidebar pin slot 1…3, nil when not pinned.
    var sidebarPinSlot: Int?
    /// Explicit artifact workspace (desktop "enable artifacts" toggle).
    var artifactWorkspaceId: String?
    var enableArtifacts: Bool
    /// Explicit skill selection for the thread; empty means "let the Mac pick".
    var skillIds: [String]
    var activePath: [String]
    var createdAt: Date
    var updatedAt: Date
    /// The row as the server sent it, without the fields that say nothing
    /// (`JSONValue.saying`): every reader takes a missing one the same way.
    var raw: JSONValue
    /// A chat Biny started for a background task (a dispatched run, a
    /// herdr follow-up): `metadata.personalRun` on the server. The list
    /// keeps these off the main page, one row away.
    /// Read once from `raw`: the list asks for every chat on each render.
    private(set) var isBackgroundRun: Bool
    /// No conversation of the person's, so in no list, search or count: the
    /// hidden thread a bot room's member thinks in (`metadata.botLane`,
    /// "Room lane · …"), or a team channel. `AppModel.threads` never holds
    /// one (postmortem/450).
    private(set) var isHidden: Bool
    /// The bot this is (or was) the 1:1 chat of (metadata.botDm).
    private(set) var botDmId: String?
    /// The desktop GTD sidebar's status (`metadata.gtdStatus`): inbox,
    /// todo, in_progress, done or archived. Inbox when unset.
    private(set) var gtdStatus: String
    /// Archived on the computer: off Chats and Projects, under Archived.
    var isArchived: Bool { gtdStatus == "archived" }
    /// Thread labels it carries (`metadata.labelIds`).
    private(set) var labelIds: [String]
    /// Pinned among the favorites (the GTD sidebar's top), and its order there.
    private(set) var isFavoritePinned: Bool
    private(set) var favoritePinnedOrder: Double
    /// Renamed by the person, not named by Biny (`metadata.titleByUser`).
    private(set) var titleByUser: Bool
    /// Last read on any device (`metadata.readAt`): a reply that ended
    /// before it is not new here either.
    private(set) var readAt: Date?
    /// Sidebar thread group (`metadata.threadGroup = {id, name}`).
    private(set) var threadGroup: ThreadGroup?
    /// Persisted parent Lead thread (`metadata.leadParentId`), used to nest
    /// Lead child threads under their main conversation and cascade done/archived.
    private(set) var leadParentId: String?

    /// The row's switches that are off when they are missing. Not
    /// `fastMode`: its false is the person's choice, its null is none.
    static let flags: Set<String> = ["isGenerating", "isFavorited", "isFavoritePinned", "isIncognito", "enableArtifacts"]

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string else { return nil }
        self.id = id
        title = json["title"]?.string ?? ""
        model = json["model"]?.string
        reasoningEffort = json["reasoningEffort"]?.string
        fastMode = json["fastMode"]?.bool
        isGenerating = json["isGenerating"]?.bool ?? false
        isFavorited = json["isFavorited"]?.bool ?? false
        workspaceId = json["workspaceId"]?.string
        sidebarPinSlot = json["sidebarPinSlot"]?.int
        artifactWorkspaceId = json["artifactWorkspaceId"]?.string
        enableArtifacts = json["enableArtifacts"]?.bool ?? false
        skillIds = json["skillIds"]?.array?.compactMap(\.string) ?? []
        activePath = json["metadata"]?["activePath"]?.array?.compactMap(\.string) ?? []
        createdAt = Date.fromISO(json["createdAt"]?.string) ?? Date()
        updatedAt = Date.fromISO(json["updatedAt"]?.string) ?? createdAt
        raw = json.saying(flags: Self.flags)
        isBackgroundRun = !(json["metadata"]?["personalRun"]?.isNull ?? true)
        isHidden = !(json["metadata"]?["botLane"]?.isNull ?? true) || json["metadata"]?["teamChannel"]?.truthy == true
        botDmId = json["metadata"]?["botDm"]?["botId"]?.string
        let status = json["metadata"]?["gtdStatus"]?.string ?? ""
        gtdStatus = status.isEmpty ? "inbox" : status
        labelIds = json["metadata"]?["labelIds"]?.array?.compactMap(\.string) ?? []
        isFavoritePinned = json["isFavoritePinned"]?.bool ?? false
        favoritePinnedOrder = json["favoritePinnedOrder"]?.double ?? 0
        titleByUser = json["metadata"]?["titleByUser"]?.bool ?? false
        readAt = json["metadata"]?["readAt"]?.double.map { Date(timeIntervalSince1970: $0 / 1000) }
        if let g = json["metadata"]?["threadGroup"]?.object,
           let gid = g["id"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !gid.isEmpty,
           let gname = g["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !gname.isEmpty {
            threadGroup = ThreadGroup(id: gid, name: gname)
        } else {
            threadGroup = nil
        }
        if let lp = json["metadata"]?["leadParentId"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
           !lp.isEmpty, lp != id {
            leadParentId = lp
        } else {
            leadParentId = nil
        }
    }

    mutating func apply(_ json: JSONValue) {
        guard let next = ChatThread(json) else { return }
        self = next
    }
}

/// The chat list as the server sent it, in its order, with the ETag it had:
/// what the next fetch asks with, and what a difference applies to
/// (server-go/internal/threadshttp/listdelta.go). The list on screen is
/// edited as events come in and can't stand in for it.
struct ThreadListing: Sendable {
    let etag: String?
    let threads: [ChatThread]
    /// The difference it was made with from the list before it, when that
    /// was small, for the disk copy to add (`ThreadCache.save`).
    let change: JSONValue?
    /// Rows of the largest difference worth keeping as `change`.
    private static let smallChange = 32

    init(etag: String?, threads: [ChatThread], change: JSONValue? = nil) {
        self.etag = etag
        self.threads = threads
        self.change = change
    }

    /// With no ETag when a row is not a chat: a difference counts rows.
    init(_ json: JSONValue?, etag: String?) {
        let rows = json?.array
        threads = (rows ?? []).compactMap(ChatThread.init)
        self.etag = threads.count == rows?.count ? etag : nil
        change = nil
    }

    /// This list with the server's difference applied: its rows at `gone`
    /// dropped, each of `rows` put at its index. Nil when `delta` is not a
    /// difference from this list.
    func with(_ delta: JSONValue, etag: String?) -> ThreadListing? {
        guard let base = delta["base"]?.string, base == self.etag,
              let count = delta["count"]?.int, count >= 0 else { return nil }
        let gone = delta["gone"]?.array ?? []
        let rows = delta["rows"]?.array ?? []
        var out: [ChatThread] = []
        out.reserveCapacity(threads.count + rows.count)
        var g = 0
        var r = 0
        func put() -> Bool {
            while r < rows.count, rows[r][0]?.int == out.count {
                guard let t = rows[r][1].flatMap(ChatThread.init) else { return false }
                out.append(t)
                r += 1
            }
            return true
        }
        for i in threads.indices {
            guard put() else { return nil }
            if g < gone.count, gone[g].int == i { g += 1 } else { out.append(threads[i]) }
        }
        guard put(), g == gone.count, r == rows.count, out.count == count else { return nil }
        return ThreadListing(etag: etag, threads: out, change: rows.count <= Self.smallChange ? delta : nil)
    }
}

/// A collapsible sidebar group shared by threads carrying the same ID.
struct ThreadGroup: Identifiable, Sendable, Equatable, Hashable {
    let id: String
    var name: String
}

/// A thread label from GET /api/thread-labels (the desktop GTD sidebar's
/// Labels section).
struct ThreadLabel: Identifiable, Sendable, Equatable {
    let id: String
    var name: String
    var color: String
    var sortOrder: Int

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string else { return nil }
        self.id = id
        name = json["name"]?.string ?? ""
        color = json["color"]?.string ?? ""
        sortOrder = json["sortOrder"]?.int ?? 0
    }
}

/// A workspace row from GET /api/workspaces. Projects are the root
/// workspaces; worktrees hang off a parent and fold into it in the list.
struct Workspace: Identifiable, Sendable, Equatable {
    let id: String
    var name: String
    var path: String
    var isTemporary: Bool
    var isSession: Bool
    var isWorktree: Bool
    var parentWorkspaceId: String?
    var threadCount: Int
    /// The folders the project spans besides its own (`path` stays the
    /// working directory). The server sends them JSON-encoded in a string.
    var folders: [String]
    /// Set for a project on another host (SSH): its folders are typed, not
    /// walked on the computer.
    var remoteHostId: String?

    /// Mirrors src/lib/workspaceDisplay.ts: session workspaces and names
    /// that are really paths show as the folder's basename.
    var displayName: String {
        if isSession || name.contains("/") || name.contains("\\") {
            let base = (path.isEmpty ? name : path).split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? name
            return base.isEmpty ? name : base
        }
        return name
    }

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string else { return nil }
        self.id = id
        name = json["name"]?.string ?? ""
        path = json["path"]?.string ?? ""
        isTemporary = json["isTemporary"]?.bool ?? false
        isSession = json["isSession"]?.bool ?? false
        isWorktree = json["isWorktree"]?.bool ?? false
        parentWorkspaceId = json["parentWorkspaceId"]?.string
        threadCount = json["threadCount"]?.int ?? 0
        folders = Self.folders(json["additionalPaths"])
        remoteHostId = json["remoteHostId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// `additionalPaths` as a list: a JSON-encoded string (or, should a
    /// server ever send it so, an array), repeats and blanks dropped.
    static func folders(_ raw: JSONValue?) -> [String] {
        let list: [JSONValue]
        if let text = raw?.string, let parsed = JSONValue.parse(text)?.array {
            list = parsed
        } else if let array = raw?.array {
            list = array
        } else {
            return []
        }
        var out: [String] = []
        for case let .string(p) in list where !p.isEmpty && !out.contains(p) { out.append(p) }
        return out
    }
}

enum MessageRole: String, Sendable { case user, assistant, system }

struct StreamingOutput: Sendable, Equatable {
    var stdout = ""
    var stderr = ""
}

/// One UIMessage part.
struct Part: Sendable, Equatable, Identifiable {
    enum Kind: Sendable, Equatable {
        case text, reasoning, file, stepStart, tool, other(String)
    }

    var id: String { toolCallId ?? "\(index)" }
    var index: Int = 0
    var kind: Kind
    var text: String = ""
    var state: String?
    // file
    var mediaType: String?
    var url: String?
    var filename: String?
    // tool
    var toolName: String?
    var toolCallId: String?
    var input: JSONValue = .null
    var output: JSONValue = .null
    var errorText: String?
    var streamingOutput: StreamingOutput?
    /// Server-stamped thinking time for a reasoning part, in seconds.
    var reasoningDuration: Double?
    var raw: JSONValue

    init(_ json: JSONValue, index: Int = 0) {
        self.index = index
        raw = json
        let type = json["type"]?.string ?? ""
        switch type {
        case "text": kind = .text
        case "reasoning": kind = .reasoning
        case "file": kind = .file
        case "step-start": kind = .stepStart
        case "dynamic-tool":
            kind = .tool
            toolName = json["toolName"]?.string ?? "tool"
        default:
            if type.hasPrefix("tool-") {
                kind = .tool
                toolName = String(type.dropFirst(5))
            } else {
                kind = .other(type)
            }
        }
        text = json["text"]?.string ?? ""
        state = json["state"]?.string
        mediaType = json["mediaType"]?.string
        url = json["url"]?.string
        filename = json["filename"]?.string
        toolCallId = json["toolCallId"]?.string
        input = json["input"] ?? json["rawInput"] ?? .null
        // The model-only "[biny compacted …]" markers never reach the screen.
        output = ToolOutputMarkers.strip(json["output"] ?? .null)
        errorText = json["errorText"]?.string
        if let ms = json["reasoningDurationMs"]?.double { reasoningDuration = ms / 1000 }
        if let so = json["streamingOutput"] {
            streamingOutput = StreamingOutput(stdout: so["stdout"]?.string ?? "", stderr: so["stderr"]?.string ?? "")
        }
    }

    /// Set by the row that renders the part; parts don't carry their thread.
    var threadIdHint: String?

    func withThread(_ id: String) -> Part { var p = self; p.threadIdHint = id; return p }

    var isTool: Bool { if case .tool = kind { return true }; return false }

    /// AttemptCompletion's `result` is the turn's final answer, shown as text.
    var isCompletion: Bool { isTool && toolName == "AttemptCompletion" }
    var completionResult: String? {
        guard isCompletion else { return nil }
        let r = input["result"]?.string ?? output["result"]?.string
        return (r?.isEmpty ?? true) ? nil : r
    }
    var isDone: Bool { state == "done" || state == nil }
}

/// The message a user message answers (Telegram-style reply), as the Mac
/// stores it in `metadata.replyTo` (shared/lib/messageReply.ts). The excerpt is
/// a snapshot: the original may since have been compacted away.
struct ReplyTo: Sendable, Equatable {
    var messageId: String
    var threadId: String
    var role: MessageRole
    var excerpt: String
    /// A quoted passage (Quote on a selection): sent beside the reply as
    /// `metadata.cite`, never inside `replyTo`, so older clients still read
    /// a plain reply.
    var cite: Cite?

    /// Characters of the original kept (the Mac trims to the same length).
    static let excerptMax = 280

    init(messageId: String, threadId: String, role: MessageRole, excerpt: String) {
        self.messageId = messageId
        self.threadId = threadId
        self.role = role
        self.excerpt = excerpt
    }

    init?(_ json: JSONValue?) {
        guard let j = json, let id = j["messageId"]?.string, !id.isEmpty else { return nil }
        messageId = id
        threadId = j["threadId"]?.string ?? ""
        role = j["role"]?.string == "user" ? .user : .assistant
        excerpt = j["excerpt"]?.string ?? ""
    }

    /// Replying to `message`, whose visible text is `text`; nil for a bubble
    /// the Mac has not stored yet (its id is about to change).
    init?(replyingTo message: ChatMessage, text: String) {
        guard !message.isOptimistic, message.role != .system else { return nil }
        let oneLine = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        self.init(messageId: message.id, threadId: message.threadId, role: message.role,
                  excerpt: oneLine.count > Self.excerptMax ? String(oneLine.prefix(Self.excerptMax - 1)) + "…" : oneLine)
    }

    var json: JSONValue {
        ["messageId": .string(messageId), "threadId": .string(threadId), "role": .string(role.rawValue), "excerpt": .string(excerpt)]
    }
}

struct MessageMetadata: Sendable, Equatable {
    var slotId: String?
    var depth: Int?
    var versionIndex: Int?
    var versionCount: Int?
    var optimisticId: String?
    var turnEndReason: String?
    var reasoningDuration: Double?
    /// The server folded earlier turns into a summary: this row marks the
    /// fold, and the summary row itself is context for the model only.
    var isCompactionIndicator: Bool
    var isCompactionSummary: Bool
    var compactedMessageCount: Int?
    var originalTokens: Int?
    var compactedTokens: Int?
    var compactionSummary: String?
    var replyTo: ReplyTo?
    /// `metadata.cite`: the passage a reply quotes, with a little context.
    var cite: Cite?
    /// Emoji the user put on this message, in the order first added.
    var reactions: [MessageReaction]
    var raw: JSONValue

    /// The skills picked with `/` in the desktop composer
    /// (`metadata.slashSelectedSkills`): their `<name>` tokens in the text
    /// show as skill chips, as desktop's segmentUserText does.
    var slashSelectedSkills: Set<String> {
        Set(raw["slashSelectedSkills"]?.array?.compactMap { $0["name"]?.string }.filter { !$0.isEmpty } ?? [])
    }

    init(_ json: JSONValue?) {
        let j = json ?? .object([:])
        raw = j
        slotId = j["slotId"]?.string
        depth = j["depth"]?.int
        versionIndex = j["versionIndex"]?.int
        versionCount = j["versionCount"]?.int
        optimisticId = j["optimisticId"]?.string
        turnEndReason = j["turnEndReason"]?.string
        reasoningDuration = j["reasoningDuration"]?.double
        isCompactionIndicator = j["isCompactionIndicator"]?.bool ?? false
        isCompactionSummary = j["isCompactionSummary"]?.bool ?? false
        compactedMessageCount = j["compactedMessageCount"]?.int
        originalTokens = j["originalTokens"]?.int
        compactedTokens = j["compactedTokens"]?.int
        compactionSummary = j["compactionSummary"]?.string
        replyTo = ReplyTo(j["replyTo"])
        cite = Cite(j["cite"])
        if let c = cite, replyTo?.messageId == c.messageId { replyTo?.cite = c }
        reactions = MessageReaction.list(j["reactions"])
    }

    mutating func merge(_ json: JSONValue) {
        self = MessageMetadata(raw.merging(json))
    }
}

struct ChatMessage: Identifiable, Sendable, Equatable {
    let id: String
    let threadId: String
    var role: MessageRole
    var parts: [Part]
    var metadata: MessageMetadata
    var createdAt: Date
    var isOptimistic: Bool { id.hasPrefix("optimistic-") }

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string else { return nil }
        self.id = id
        threadId = json["threadId"]?.string ?? ""
        let m = json["message"] ?? .object([:])
        role = MessageRole(rawValue: m["role"]?.string ?? "assistant") ?? .assistant
        parts = (m["parts"]?.array ?? []).enumerated().map { Part($1, index: $0) }
        metadata = MessageMetadata(json["metadata"])
        createdAt = Date.fromISO(json["createdAt"]?.string) ?? Date.fromISO(json["timestamp"]?.string) ?? Date()
    }

    init(optimisticId: String, threadId: String, text: String, files: [(mediaType: String, dataURL: String, filename: String)], replyTo: ReplyTo? = nil, voice: VoiceNote? = nil) {
        id = optimisticId
        self.threadId = threadId
        role = .user
        var ps: [Part] = []
        for f in files {
            ps.append(Part(.object(["type": "file", "mediaType": .string(f.mediaType), "url": .string(f.dataURL), "filename": .string(f.filename)]), index: ps.count))
        }
        ps.append(Part(.object(["type": "text", "text": .string(text)]), index: ps.count))
        parts = ps
        var meta: [String: JSONValue] = [:]
        if let replyTo { meta["replyTo"] = replyTo.json }
        if let cite = replyTo?.cite { meta["cite"] = cite.json }
        if let voice { meta["voice"] = voice.json }
        metadata = MessageMetadata(.object(meta))
        createdAt = Date()
    }

    /// Concatenated visible text (for copy / share / previews).
    var plainText: String {
        let texts = parts.compactMap { $0.kind == .text ? $0.text : $0.completionResult }
        // The Christmas marker is the stocking, never words.
        return (role == .assistant ? texts.map { Christmas.words($0) } : texts).joined(separator: "\n\n")
    }

    var slotId: String { metadata.slotId ?? id }

    mutating func reindexParts() {
        for i in parts.indices { parts[i].index = i }
    }
}

struct ModelInfo: Identifiable, Sendable, Hashable {
    let providerId: String
    let providerName: String
    let modelId: String
    let name: String
    let reasoning: Bool
    let vision: Bool
    let reasoningLevels: [String]
    /// It has a Fast mode: a priority service tier, or an ACP agent's own
    /// Fast switch (the desktop composer's cmpSupportsFast).
    let fast: Bool
    /// Fast is on when the chat never chose (defaultServiceTier priority).
    let fastByDefault: Bool
    var id: String { "\(providerId):\(modelId)" }

    init?(_ json: JSONValue) {
        guard let p = json["providerId"]?.string, let m = json["id"]?.string else { return nil }
        providerId = p
        modelId = m
        providerName = json["providerName"]?.string ?? p
        name = ModelInfo.displayName(json["name"]?.string, id: m)
        let caps = json["capabilities"]
        reasoning = caps?["reasoning"]?.bool ?? false
        vision = caps?["vision"]?.bool ?? false
        reasoningLevels = caps?["reasoningLevels"]?.array?.compactMap(\.string) ?? []
        let tiers = caps?["serviceTiers"]?.array?.compactMap(\.string) ?? []
        fast = tiers.contains("priority") || (json["providerType"]?.string == "acp" && caps?["acpFastMode"]?.bool == true)
        fastByDefault = caps?["defaultServiceTier"]?.string == "priority"
    }

    /// The name a picker shows for a model: `name` as the server lists it, or
    /// the model `id` in place of a blank one or of a name that is only the
    /// " · <source>" half — a Magpie routing group with no name of its own
    /// reached Biny as " · routing group", three groups as three identical
    /// rows (X: @Orz_C). A group shows its own id ("fast" of group/fast)
    /// before "· routing group". Mirrors electron/model-display-name.ts.
    static func displayName(_ name: String?, id: String) -> String {
        let n = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if n.isEmpty { return id }
        guard n.hasPrefix("·") else { return n }
        let source = n.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines)
        if source.isEmpty { return id }
        var base = id
        if source.caseInsensitiveCompare("routing group") == .orderedSame,
           let slash = id.lastIndex(of: "/"), id.index(after: slash) < id.endIndex {
            base = String(id[id.index(after: slash)...])
        }
        return "\(base) · \(source)"
    }
}
