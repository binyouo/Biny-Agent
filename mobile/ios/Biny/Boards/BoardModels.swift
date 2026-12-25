// Boards (docs/board.md): a kanban of coding tasks whose cards run in herdr
// chats on the Mac. The Mac's Biny starts cards, moves them as their chats
// work and stop, and sets `needsYou`; the phone only shows and edits.

import Foundation

enum BoardColumn: String, CaseIterable, Identifiable, Sendable {
    case todo, doing, review, done

    var id: String { rawValue }

    var title: String {
        switch self {
        case .todo: String(localized: "To do", comment: "Board column: not started")
        case .doing: String(localized: "In progress", comment: "Board column: its chat works or waits on you")
        case .review: String(localized: "Review", comment: "Board column: its chat stopped, the person checks the result")
        case .done: String(localized: "Done", comment: "Board column: accepted")
        }
    }

    var systemImage: String {
        switch self {
        case .todo: "circle"
        case .doing: "circle.dotted.circle"
        case .review: "eye"
        case .done: "checkmark.circle"
        }
    }
}

struct BoardCounts: Hashable, Sendable {
    var todo = 0, doing = 0, review = 0, done = 0, needsYou = 0

    init(_ j: JSONValue?) {
        todo = j?["todo"]?.int ?? 0
        doing = j?["doing"]?.int ?? 0
        review = j?["review"]?.int ?? 0
        done = j?["done"]?.int ?? 0
        needsYou = j?["needsYou"]?.int ?? 0
    }

    subscript(_ c: BoardColumn) -> Int {
        switch c {
        case .todo: todo
        case .doing: doing
        case .review: review
        case .done: done
        }
    }
}

struct Board: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    /// Where its cards' chats open: a herdr workspace (id, label or
    /// folder) or a folder. Either may be absent.
    var workspace: String?
    var cwd: String?
    /// claude, codex or pi; nil = the user's coding agent setting.
    var agent: String?
    /// The model its cards start on (`--model`); nil = the agent's own default.
    var model: String?
    /// How many cards it keeps in progress by itself; 0 = only by hand.
    var parallel: Int
    /// The personal agent follows every chat the board starts.
    var follow: Bool
    /// The project folder whose `.biny/boards.json` keeps the board (shared
    /// through git); nil = kept only in Biny's own boards.json.
    var projectDir: String?
    var counts: BoardCounts
    // Board issue sync (X: @JonahFu)
    /// Its repo's issues come in as cards, and cards reaching Done close
    /// them; nil = off (or a Mac whose Biny predates it).
    var issues: BoardIssueSync?
    /// The GitHub or Gitea repo of its folder, whose issues it can sync;
    /// nil when it has none, so there is nothing to turn on.
    var issueRemote: IssueRemote?
    /// Why the last sync failed (the CLI missing or logged out), while it does.
    var issuesError: String?
    // Board project sync (X: @JonahFu)
    /// The GitHub Project or Gitea project board it syncs with; nil = none.
    var projectSync: BoardProjectSync?
    /// Why the last project sync failed, with the command that fixes it.
    var projectSyncError: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        name = j["name"]?.string ?? ""
        workspace = j["workspace"]?.string.trimmedNonEmpty
        cwd = j["cwd"]?.string.trimmedNonEmpty
        agent = j["agent"]?.string.trimmedNonEmpty
        model = j["model"]?.string.trimmedNonEmpty
        parallel = j["parallel"]?.int ?? 0
        follow = j["follow"]?.bool ?? false
        projectDir = j["projectDir"]?.string.trimmedNonEmpty
        counts = BoardCounts(j["counts"])
        issues = BoardIssueSync(j["issues"])
        issueRemote = IssueRemote(j["issueRemote"])
        issuesError = j["issuesError"]?.string.trimmedNonEmpty
        projectSync = BoardProjectSync(j["projectSync"])
        projectSyncError = j["projectSyncError"]?.string.trimmedNonEmpty
    }

    /// A project is reached through the folder's remote, so the control
    /// shows only with one (or while a link made elsewhere is on).
    var canSyncProject: Bool { issueRemote != nil || projectSync != nil }

    /// "Add to Project": a linked board's card that isn't in it yet.
    func canAddToProject(_ card: BoardCard) -> Bool { projectSync != nil && card.item == nil }

    /// Why its syncs failed, issues first: one quiet line each.
    var syncErrors: [String] {
        [issuesError, projectSyncError].compactMap { $0 }.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }
}

// Board issue sync (X: @JonahFu)
/// A repo on GitHub or a Gitea, as the Mac's `gh`, `gt` or `tea` reach it.
struct IssueRemote: Hashable, Sendable {
    /// github or gitea.
    var provider: String
    var host: String
    /// owner/name.
    var repo: String

    init?(_ j: JSONValue?) {
        guard let j, let repo = j["repo"]?.string.trimmedNonEmpty else { return nil }
        self.repo = repo
        provider = j["provider"]?.string ?? "github"
        host = j["host"]?.string ?? ""
    }
}

/// A board's issue sync: which repo, which label it takes, and whether a
/// card reaching Done closes its issue.
struct BoardIssueSync: Hashable, Sendable {
    var remote: IssueRemote
    /// Only issues with this label come in; nil = every open issue.
    var label: String?
    /// A card reaching Done closes its issue (the default).
    var close: Bool
    /// Issues whose cards were deleted: never taken again.
    var skip: [Int]

    init?(_ j: JSONValue?) {
        guard let j, let remote = IssueRemote(j) else { return nil }
        self.remote = remote
        label = j["label"]?.string.trimmedNonEmpty
        close = j["close"]?.bool ?? true
        skip = (j["skip"]?.array ?? []).compactMap(\.int)
    }

    /// What a board's settings send as `issues` when saved (nil: nothing
    /// changed): false turns it off; true, or the label and close that
    /// differ, turn it on or change it.
    static func patch(was: BoardIssueSync?, on: Bool, label: String, close: Bool) -> JSONValue? {
        guard on else { return was == nil ? nil : .bool(false) }
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        var o: [String: JSONValue] = [:]
        if label != (was?.label ?? "") { o["label"] = .string(label) }
        if close != (was?.close ?? true) { o["close"] = .bool(close) }
        if was == nil { return o.isEmpty ? .bool(true) : .object(o) }
        return o.isEmpty ? nil : .object(o)
    }
}

/// The issue a card stands for.
struct CardIssue: Hashable, Sendable {
    var remote: IssueRemote
    var number: Int
    var url: URL?
    /// What the card was last synced from.
    var sig: String?
    var closed: Bool

    init?(_ j: JSONValue?) {
        guard let j, let remote = IssueRemote(j), let number = j["number"]?.int else { return nil }
        self.remote = remote
        self.number = number
        url = j["url"]?.string.trimmedNonEmpty.flatMap(URL.init(string:))
        sig = j["sig"]?.string.trimmedNonEmpty
        closed = j["closed"]?.bool ?? false
    }

    /// "#123".
    var tag: String { "#\(number)" }
}

// Board project sync (X: @JonahFu)
/// The project a board syncs with: a GitHub Project (v2) of `owner`, or a
/// Gitea project board of `owner` or of `repo`.
struct BoardProjectSync: Hashable, Sendable {
    /// github or gitea.
    var provider: String
    var host: String
    var owner: String
    var number: Int
    /// owner/name, for a Gitea repo's project.
    var repo: String?
    var title: String?

    init?(_ j: JSONValue?) {
        guard let j, let owner = j["owner"]?.string.trimmedNonEmpty, let number = j["number"]?.int else { return nil }
        self.owner = owner
        self.number = number
        provider = j["provider"]?.string ?? "github"
        host = j["host"]?.string ?? ""
        repo = j["repo"]?.string.trimmedNonEmpty
        title = j["title"]?.string.trimmedNonEmpty
    }

    /// What a board's settings send as `projectSync` when saved (nil:
    /// nothing changed): false unlinks, the picked project links it.
    static func patch(was: BoardProjectSync?, picked: BoardProject?) -> JSONValue? {
        guard let picked else { return was == nil ? nil : .bool(false) }
        if let was, picked.isLinked(was) { return nil }
        return picked.link
    }
}

/// A project the board's owner has, as the Mac lists it.
struct BoardProject: Identifiable, Hashable, Sendable {
    var owner: String
    /// owner/name, for a Gitea repo's project.
    var repo: String?
    var number: Int
    var title: String
    var url: URL?
    var closed: Bool

    init?(_ j: JSONValue) {
        guard let owner = j["owner"]?.string.trimmedNonEmpty, let number = j["number"]?.int else { return nil }
        self.owner = owner
        self.number = number
        repo = j["repo"]?.string.trimmedNonEmpty
        title = j["title"]?.string.trimmedNonEmpty ?? ""
        url = j["url"]?.string.trimmedNonEmpty.flatMap(URL.init(string:))
        closed = j["closed"]?.bool ?? false
    }

    /// The one a board is linked to, as its settings show it.
    init(_ s: BoardProjectSync) {
        owner = s.owner
        repo = s.repo
        number = s.number
        title = s.title ?? ""
        closed = false
    }

    var id: String { ref }

    /// "owner/5", or "owner/repo/5" for a repo's.
    var ref: String { "\(repo ?? owner)/\(number)" }

    /// Its title, else its ref.
    var name: String { title.isEmpty ? ref : title }

    /// The `projectSync` that links a board to it.
    var link: JSONValue {
        var o: [String: JSONValue] = ["owner": .string(owner), "number": .number(Double(number))]
        if let repo { o["repo"] = .string(repo) }
        if !title.isEmpty { o["title"] = .string(title) }
        return .object(o)
    }

    func isLinked(_ s: BoardProjectSync?) -> Bool {
        guard let s else { return false }
        return s.owner == owner && s.number == number && s.repo == repo
    }
}

/// A card's item in its board's project.
struct CardItem: Hashable, Sendable {
    var id: String
    /// The status both sides last agreed on.
    var status: String?
    /// When the card last moved here.
    var movedAt: String?
    var sig: String?

    init?(_ j: JSONValue?) {
        guard let j, let id = j["id"]?.string.trimmedNonEmpty else { return nil }
        self.id = id
        status = j["status"]?.string.trimmedNonEmpty
        movedAt = j["movedAt"]?.string.trimmedNonEmpty
        sig = j["sig"]?.string.trimmedNonEmpty
    }
}

struct BoardChat: Hashable, Sendable {
    var paneId: String
    var workspace: String?
    var agent: String?
    /// herdr's live status of the pane (working, blocked, done, idle,
    /// unknown), or gone once the pane no longer exists.
    var status: String
    /// The pane's current turn title, when known.
    var title: String?

    init?(_ j: JSONValue?) {
        guard let j, let pane = j["paneId"]?.string else { return nil }
        paneId = pane
        workspace = j["workspace"]?.string.trimmedNonEmpty
        agent = j["agent"]?.string.trimmedNonEmpty
        status = j["status"]?.string ?? "unknown"
        title = j["title"]?.string.trimmedNonEmpty
    }
}

/// A file on a card (docs/board.md, Attachments). It lives on the
/// computer the server runs on; the phone only shows it, fetched through
/// the backend: a thumbnail for an image, the file itself to open.
struct BoardAttachment: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    /// Where it is on the server's computer (what the card's chat opens).
    var path: String
    var isImage: Bool
    var bytes: Int
    var mime: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        name = j["name"]?.string ?? ""
        path = j["path"]?.string ?? ""
        isImage = j["kind"]?.string == "image"
        bytes = j["bytes"]?.int ?? 0
        mime = j["mime"]?.string.trimmedNonEmpty
    }

    /// "1.2 MB".
    var size: String { ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file) }
}

struct BoardCard: Identifiable, Hashable, Sendable {
    var id: String
    var boardId: String
    var title: String
    var body: String
    var column: BoardColumn
    var order: Int
    var workspace: String?
    var cwd: String?
    var agent: String?
    var model: String?
    /// The thinking level its agent starts on; nil = the agent's or model's own.
    var reasoningEffort: String?
    var chat: BoardChat?
    var needsYou: Bool
    var lastReply: String?
    var error: String?
    /// Oldest first; empty from a Mac whose Biny predates them.
    var attachments: [BoardAttachment]
    /// The GitHub or Gitea issue it came from or made (Board issue sync, X: @JonahFu).
    var issue: CardIssue?
    /// Its item in the board's project (Board project sync, X: @JonahFu).
    var item: CardItem?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        boardId = j["boardId"]?.string ?? ""
        title = j["title"]?.string ?? ""
        body = j["body"]?.string ?? ""
        column = j["column"]?.string.flatMap(BoardColumn.init(rawValue:)) ?? .todo
        order = j["order"]?.int ?? 0
        workspace = j["workspace"]?.string.trimmedNonEmpty
        cwd = j["cwd"]?.string.trimmedNonEmpty
        agent = j["agent"]?.string.trimmedNonEmpty
        model = j["model"]?.string.trimmedNonEmpty
        reasoningEffort = j["reasoningEffort"]?.string.trimmedNonEmpty
        chat = BoardChat(j["chat"])
        needsYou = j["needsYou"]?.bool ?? false
        lastReply = j["lastReply"]?.string.trimmedNonEmpty
        error = j["error"]?.string.trimmedNonEmpty
        attachments = (j["attachments"]?.array ?? []).compactMap(BoardAttachment.init)
        issue = CardIssue(j["issue"])
        item = CardItem(j["item"])
    }

    /// What its chat is doing, as the card shows it.
    var chatState: BoardChatState {
        guard let chat else { return .none }
        if chat.status == "gone" { return .closed }
        if needsYou || chat.status == "blocked" { return .waiting }
        switch chat.status {
        case "working": return .working
        case "done", "idle": return .stopped
        default: return .none
        }
    }
}

enum BoardChatState: Sendable {
    case none, working, waiting, stopped, closed

    var label: String? {
        switch self {
        case .none: nil
        case .working: String(localized: "Working")
        case .waiting: String(localized: "Waits on you", comment: "A board card's chat waits on a prompt")
        case .stopped: String(localized: "Stopped")
        case .closed: String(localized: "Chat closed", comment: "A board card's herdr chat no longer exists")
        }
    }
}

extension Optional where Wrapped == String {
    /// Nil for nil and for "" (the Mac sends null, a form sends "").
    var trimmedNonEmpty: String? {
        guard let s = self?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }
}

/// Model validation and inheritance for boards and cards (matching
/// `server-go/internal/board/board.go`'s `modelOf` and `CardModel`).
enum BoardModelRules {
    /// Matches server `modelMax = 100`.
    static let maxLength = 100

    /// Whether `raw` is a single model identifier accepted by the board API
    /// (trimmed non-empty, <= 100 UTF-16 units, no leading `-`, no whitespace/controls).
    static func validModel(_ raw: String) -> Bool {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return !s.isEmpty && s.utf16.count <= maxLength && !s.hasPrefix("-") && !s.unicodeScalars.contains {
            CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
        }
    }

    /// Which agent's models to fetch for a card (`""` = computer's default coding agent).
    static func effectiveAgent(card: String?, board: String?) -> String {
        card.trimmedNonEmpty ?? board.trimmedNonEmpty ?? ""
    }

    /// Whether a card uses the board's agent (so leaving model blank inherits `board.model`).
    static func inheritsBoard(cardAgent: String?, boardAgent: String?) -> Bool {
        guard let ca = cardAgent.trimmedNonEmpty else { return true }
        return ca == boardAgent.trimmedNonEmpty
    }

    /// The model a card inherits when its own model is unset: the board's
    /// model while the card runs the board's agent, else nil.
    static func inheritedModel(cardAgent: String?, board: Board?) -> String? {
        guard let board, inheritsBoard(cardAgent: cardAgent, boardAgent: board.agent) else { return nil }
        return board.model
    }

    /// Summary shown on the form's Model row.
    static func displayName(model: String, inheritedModel: String?, inheritLabel: String, catalog: AgentLaunch?) -> String {
        if let m = Optional(model).trimmedNonEmpty {
            return catalog?.name(of: m) ?? m
        }
        if let inh = inheritedModel.trimmedNonEmpty {
            return "\(inheritLabel) · \(catalog?.name(of: inh) ?? inh)"
        }
        return inheritLabel
    }

    /// Title of the default (unset) row inside the model picker.
    static func defaultRowLabel(inheritedModel: String?, inheritLabel: String, catalog: AgentLaunch?) -> String {
        if let inh = inheritedModel.trimmedNonEmpty {
            return "\(inheritLabel) · \(catalog?.name(of: inh) ?? inh)"
        }
        if let cur = catalog?.current?.model?.trimmingCharacters(in: .whitespacesAndNewlines), !cur.isEmpty {
            return "\(inheritLabel) · \(catalog?.name(of: cur) ?? cur)"
        }
        return inheritLabel
    }
}

/// What the Mac's Biny adds under a card's task when it starts the card's
/// chat or sends it more work: which board and column the chat is on, the
/// cards beside it and the `biny board` commands. The agent reads it; the
/// person sees their own words, the rest folded under the bubble.
enum BoardContext {
    static let marker = "\n\n---\n[Board context]"

    /// The text before the marker, and what follows it (nil when there's none).
    static func split(_ text: String) -> (text: String, context: String?) {
        guard let r = text.range(of: marker) else { return (text, nil) }
        let context = text[r.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return (String(text[..<r.lowerBound]), context.isEmpty ? nil : context)
    }
}

/// A chat started from a card: the card and its board.
struct PaneBoard: Hashable, Sendable {
    let card: BoardCard
    let board: Board
}

/// What Sync from Agents did (`POST /api/boards/:id/gather`, X: @Orz_C).
struct BoardGather: Sendable {
    let board: Board?
    /// Cards new on the board.
    let added: Int
    /// The cards handed to the chat that words them.
    let cards: [String]
    /// That chat.
    let paneId: String?
    /// Why that chat couldn't be sent; the cards still came.
    let error: String?
}

/// The Mac's answer when a board call fails: `{ error: { code, message } }`.
struct BoardError: Error, LocalizedError, Sendable {
    let status: Int
    let code: String?
    let message: String
    var errorDescription: String? { message }

    /// A Mac on an older Biny has no boards at all.
    var unsupported: Bool { status == 404 && code == nil }
}

/// The REST calls of docs/board.md.
struct BoardAPI: Sendable {
    let backend: any Backend

    private func call(_ method: String, _ path: String, _ body: JSONValue? = nil) async throws -> JSONValue {
        let r = try await backend.request(method, path, headers: body == nil ? [:] : ["content-type": "application/json"], body: body?.encoded())
        let json = r.json
        guard r.isOK else {
            let err = json?["error"]
            let message = err?["message"]?.string ?? err?.string ?? "HTTP \(r.status)"
            throw BoardError(status: r.status, code: err?["code"]?.string, message: message)
        }
        return json ?? .object([:])
    }

    private static func id(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? s }

    func boards() async throws -> [Board] {
        let j = try await call("GET", "/api/boards")
        guard let list = j["boards"]?.array else { throw BoardError(status: 404, code: nil, message: "no boards") }
        return list.compactMap(Board.init)
    }

    func board(_ id: String) async throws -> (Board, [BoardCard]) {
        let j = try await call("GET", "/api/boards/\(Self.id(id))")
        guard let board = j["board"].flatMap(Board.init) else { throw BoardError(status: 404, code: "not_found", message: String(localized: "This board is gone.")) }
        return (board, (j["cards"]?.array ?? []).compactMap(BoardCard.init))
    }

    func createBoard(_ fields: JSONValue) async throws -> Board {
        let j = try await call("POST", "/api/boards", fields)
        guard let b = j["board"].flatMap(Board.init) else { throw BoardError(status: 500, code: nil, message: "no board") }
        return b
    }

    func updateBoard(_ id: String, _ fields: JSONValue) async throws -> Board? {
        try await call("PATCH", "/api/boards/\(Self.id(id))", fields)["board"].flatMap(Board.init)
    }

    func deleteBoard(_ id: String) async throws {
        _ = try await call("DELETE", "/api/boards/\(Self.id(id))")
    }

    /// The new card, and why it couldn't start when it was added into In progress.
    func addCard(board: String, _ fields: JSONValue) async throws -> (BoardCard?, String?) {
        let j = try await call("POST", "/api/boards/\(Self.id(board))/cards", fields)
        return (j["card"].flatMap(BoardCard.init), Self.message(j["error"]))
    }

    /// The card as the Mac left it, and why it couldn't start, when it
    /// was moved into In progress and didn't.
    func updateCard(_ id: String, _ fields: JSONValue) async throws -> (BoardCard?, String?) {
        let j = try await call("PATCH", "/api/boards/cards/\(Self.id(id))", fields)
        return (j["card"].flatMap(BoardCard.init), Self.message(j["error"]))
    }

    /// Where a card's file is fetched: the file, or a JPEG of an image whose
    /// long side is at most `thumb` (256, 512 or 1024).
    static func attachmentPath(card: String, _ attachment: String, thumb: Int? = nil) -> String {
        "/api/boards/cards/\(id(card))/attachments/\(id(attachment))" + (thumb.map { "?thumb=\($0)" } ?? "")
    }

    func deleteCard(_ id: String) async throws {
        _ = try await call("DELETE", "/api/boards/cards/\(Self.id(id))")
    }

    /// Starts it now. An error beside the card: it couldn't start and is back in To do.
    func run(_ id: String) async throws -> (BoardCard?, String?) {
        let j = try await call("POST", "/api/boards/cards/\(Self.id(id))/run", .object([:]))
        return (j["card"].flatMap(BoardCard.init), Self.message(j["error"]))
    }

    /// Sends its chat a follow-up; the card goes back to In progress.
    func send(_ id: String, text: String) async throws -> (BoardCard?, String?) {
        let j = try await call("POST", "/api/boards/cards/\(Self.id(id))/send", ["text": .string(text)])
        return (j["card"].flatMap(BoardCard.init), Self.message(j["error"]))
    }

    // Board issue sync (X: @JonahFu)
    /// Syncs the board's issues now (a refresh): the board as it is after,
    /// with `issuesError` when the CLI failed.
    func syncIssues(board: String) async throws -> Board? {
        try await call("POST", "/api/boards/\(Self.id(board))/issues/sync", .object([:]))["board"].flatMap(Board.init)
    }

    /// Opens an issue for the card in its board's repo: the card, now with its `issue`.
    func createIssue(card: String) async throws -> BoardCard? {
        try await call("POST", "/api/boards/cards/\(Self.id(card))/issue", .object([:]))["card"].flatMap(BoardCard.init)
    }

    // Board project sync (X: @JonahFu)
    /// The models `agent` (empty = the computer's default coding agent) can
    /// start on here (`GET /api/herdr/models?agent=`).
    func models(agent: String) async throws -> AgentLaunch {
        var c = URLComponents()
        c.path = "/api/herdr/models"
        c.queryItems = [URLQueryItem(name: "agent", value: agent)]
        let j = try await call("GET", c.string ?? "/api/herdr/models")
        return AgentLaunch(j)
    }

    /// The projects of the board's repo owner it can sync with.
    func projects(board: String) async throws -> [BoardProject] {
        try await call("GET", "/api/boards/\(Self.id(board))/projects")["projects"]?.array?.compactMap(BoardProject.init) ?? []
    }

    /// Syncs the board with its project now: the board as it is after,
    /// with `projectSyncError` when that failed.
    func syncProject(board: String) async throws -> Board? {
        try await call("POST", "/api/boards/\(Self.id(board))/project/sync", .object([:]))["board"].flatMap(Board.init)
    }

    // Sync from Agents (X: @Orz_C)
    /// Every agent chat no card holds becomes a card on the board, and a
    /// chat is sent to word them: the board after, and why that chat
    /// couldn't be sent (the cards still came).
    func gather(board: String) async throws -> BoardGather {
        let j = try await call("POST", "/api/boards/\(Self.id(board))/gather", .object([:]))
        return BoardGather(board: j["board"].flatMap(Board.init),
                           added: j["added"]?.int ?? 0,
                           cards: j["cards"]?.array?.compactMap(\.string) ?? [],
                           paneId: j["paneId"]?.string,
                           error: Self.message(j["error"]))
    }

    /// Puts the card in its board's project: the card, now with its `item`.
    func addToProject(card: String) async throws -> BoardCard? {
        try await call("POST", "/api/boards/cards/\(Self.id(card))/item", .object([:]))["card"].flatMap(BoardCard.init)
    }

    /// The card whose chat is this pane, and its board; nil when the pane
    /// isn't a card's, or the Mac's Biny predates the lookup.
    func byPane(_ pane: String) async throws -> PaneBoard? {
        let j: JSONValue
        do {
            j = try await call("GET", "/api/boards/by-pane/\(Self.id(pane))")
        } catch let e as BoardError where e.status == 404 {
            return nil
        }
        guard let card = j["card"].flatMap(BoardCard.init), let board = j["board"].flatMap(Board.init) else { return nil }
        return PaneBoard(card: card, board: board)
    }

    private static func message(_ e: JSONValue?) -> String? {
        guard let e, !e.isNull else { return nil }
        return e["message"]?.string ?? e.string ?? e["code"]?.string
    }
}
