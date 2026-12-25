#if DEBUG
import SwiftUI

/// Boards with no pairing (BINY_DEV_SCREEN=board): the real boards page
/// over the agents list, against a stand-in Mac that keeps boards in memory
/// and plays the Mac's part: a card moved into In progress gets a chat that
/// works for a few seconds (BINY_DEV_BOARD_SETTLE, seconds), then stops and
/// moves to Review with its last words, broadcasting `board_changed` over
/// /ws/threads as the real one does. herdr is DevHerdrSurface's fixture.
/// BINY_DEV_BOARD_EMPTY=1: the Mac has no boards yet.
/// BINY_DEV_BOARD_OLD=1: the Mac's Biny predates boards (404).
/// BINY_DEV_BOARD_HOME=1: starts on the agents list instead of the board;
/// with BINY_DEV_BOARD_REAL=1 the test opens it from the list's menu.
/// BINY_DEV_BOARD_PANE=<pane>: starts on that chat; p1's ask carries the
/// board context Biny adds to a card's task.
struct DevBoardSurface: View {
    @AppEnvironment private var app
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var path: [String] = []
    @State private var started = false
    /// BINY_DEV_BOARD_REAL=1: the board inside the app's own ThreadsView
    /// (its split view, or DuoHome under BINY_DEV_DUO), opened as the
    /// agents menu opens it.
    @State private var real = false

    private var detail: some View {
        NavigationStack(path: Binding { Array(path.dropFirst()) } set: { path = Array(path.prefix(1)) + $0 }) {
            Group {
                if let first = path.first { AgentRoute.page(for: first) }
            }
            .navigationDestination(for: String.self) { AgentRoute.page(for: $0) }
        }
    }

    var body: some View {
        Group {
            if real {
                ThreadsView()
            } else if OrientationLock.isDuo {
                // As ThreadsView lays the Duo out (BINY_DEV_DUO): UIKit's
                // containers, the page in the detail column.
                DuoHome(list: AgentsHomeView(), detail: detail, open: !path.isEmpty, deep: path.count > 1,
                        onPop: { path = [] }, onState: { _ in })
                    .ignoresSafeArea()
            } else if sizeClass == .regular {
                // As ThreadsView lays an iPad out: the agents list beside the page.
                NavigationSplitView {
                    AgentsHomeView()
                } detail: {
                    detail
                }
            } else {
                NavigationStack(path: $path) {
                    AgentsHomeView()
                        .navigationDestination(for: String.self) { AgentRoute.page(for: $0) }
                }
            }
        }
        .onChange(of: app.requestedThreadId) { _, id in
            guard !real, let id else { return }
            let push = app.requestedPush
            app.requestedThreadId = nil
            app.requestedPush = false
            if sizeClass == .regular, !push { path = [id] } else if path.last != id { path.append(id) }
        }
        .onAppear {
            guard !started else { return }
            started = true
            let env = ProcessInfo.processInfo.environment
            UserDefaults.standard.removeObject(forKey: MacScope.active("boards.open"))
            UserDefaults.standard.removeObject(forKey: "boards.column")
            let backend = FakeBoardBackend(
                empty: env["BINY_DEV_BOARD_EMPTY"] == "1",
                old: env["BINY_DEV_BOARD_OLD"] == "1",
                settle: Double(env["BINY_DEV_BOARD_SETTLE"] ?? "") ?? 4
            )
            app.useBackendForTesting(backend)
            app.devUseAgents(AgentsModel(backend: backend), snapshot: nil)
            app.devListen(backend)
            if env["BINY_DEV_BOARD_REAL"] == "1" {
                real = true
                // BINY_DEV_BOARD_HOME=chats: the chat list with nothing open.
                if env["BINY_DEV_BOARD_HOME"] == "chats" { return }
                // BINY_DEV_BOARD_PANE=p1: that chat, in the app's own layout
                // (on a Duo, beside the rail with its tabs).
                if let pane = env["BINY_DEV_BOARD_PANE"] {
                    Task {
                        try? await Task.sleep(for: .seconds(1))
                        app.requestedThreadId = AgentRoute.pane(pane)
                    }
                    return
                }
                if env["BINY_DEV_BOARD_HOME"] == "1" {
                    Task {
                        try? await Task.sleep(for: .seconds(1))
                        app.requestedThreadId = AgentRoute.home
                    }
                    return
                }
                Task {
                    try? await Task.sleep(for: .seconds(1))
                    app.requestedThreadId = AgentRoute.boards
                }
            } else if env["BINY_DEV_BOARD_HOME"] != "1" { path = [AgentRoute.boards] }
            // BINY_DEV_BOARD_PANE=p1: opens that card's chat instead.
            if !real, let pane = env["BINY_DEV_BOARD_PANE"] { path = [AgentRoute.pane(pane)] }
        }
    }
}

/// The stand-in Mac: boards in memory, herdr from the fixture.
final class FakeBoardBackend: Backend, @unchecked Sendable {
    private let herdr = FakeHerdrBackend(reachable: true)
    private let old: Bool
    private let settle: Double
    private let lock = NSLock()
    private var boards: [[String: JSONValue]] = []
    private var cards: [[String: JSONValue]] = []
    private var sockets: [AsyncStream<SocketMessage>.Continuation] = []
    private var nextID = 100

    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    init(empty: Bool, old: Bool, settle: Double) {
        self.old = old
        self.settle = settle
        guard !empty else { return }
        boards = [
            ["id": "b_biny", "name": "Biny", "workspace": "biny", "parallel": 1, "follow": true],
            ["id": "b_site", "name": "Website", "cwd": "/Users/me/website", "parallel": 0, "follow": false],
        ]
        func card(_ id: String, _ col: String, _ title: String, _ body: String = "", chat: (String, String, String)? = nil,
                  reply: String? = nil, error: String? = nil, board: String = "b_biny") -> [String: JSONValue] {
            var c: [String: JSONValue] = ["id": .string(id), "boardId": .string(board), "title": .string(title), "body": .string(body), "column": .string(col)]
            if let chat {
                c["chat"] = ["paneId": .string(chat.0), "workspaceId": "w1", "workspace": "biny", "agent": "claude", "status": .string(chat.1), "title": .string(chat.2)]
            }
            if let reply { c["lastReply"] = .string(reply) }
            if let error { c["error"] = .string(error) }
            return c
        }
        cards = [
            card("c1", "todo", "Add a dark variant of the app icon", "The tinted and dark appearances use the light artwork. Make a dark one in Icon Composer."),
            card("c2", "todo", "Speed up thread search on big histories", error: "herdr isn’t running on this Mac"),
            card("c3", "todo", "Japanese strings for the boards page"),
            card("c4", "doing", "Fix the iOS archive", "Archiving fails since the SQLite bump.", chat: ("p1", "blocked", "Rebuild the vendored SQLite")),
            card("c5", "doing", "Deflake the menu test", chat: ("p4", "working", "Find why the menu test flakes")),
            // Markdown, as a synced issue and an agent write it (X: @JonahFu).
            card("c6", "review", "Group the settings by use",
                 "## Why\n\nSettings is **one long list**; people [scroll past](https://biny.online/docs) what they need.\n\n- [ ] General\n- [ ] Chats and Agents\n\n```swift\nSection(\"General\") { … }\n```",
                 chat: ("p3", "done", "Group the settings by use"),
                 reply: "Settings are now grouped into **General**, **Chats** and **Agents**.\n\n1. The build passes\n2. The UI tests are green; screenshots are in the PR"),
            card("c7", "done", "Release notes for 0.4.670", chat: ("p6", "idle", "Draft notes for 0.4.670")),
            card("c8", "done", "Ship relay 1.4", chat: ("p2", "gone", "")),
            card("c9", "todo", "Rewrite the hero copy", board: "b_site"),
        ]
        // Files on the first card: two pictures and a PDF, served below.
        cards[0]["attachments"] = .array(DevBoardFiles.all.map { f in
            ["id": .string(f.id), "name": .string(f.name), "path": .string("/Users/me/Library/Application Support/biny/boards/b_biny/attachments/c1/\(f.name)"),
             "kind": .string(f.mime.hasPrefix("image/") ? "image" : "file"), "bytes": .number(Double(f.data.count)), "mime": .string(f.mime),
             "addedAt": "2026-11-29T09:00:00.000Z"]
        })
    }

    // MARK: Views of the state, as the Mac answers

    private func view(_ c: [String: JSONValue]) -> JSONValue {
        var c = c
        let status = c["chat"]?["status"]?.string
        c["needsYou"] = .bool(c["column"]?.string == "doing" && status == "blocked")
        return .object(c)
    }

    private func boardView(_ b: [String: JSONValue]) -> JSONValue {
        var b = b
        let mine = cards.filter { $0["boardId"] == b["id"] }
        var counts: [String: JSONValue] = [:]
        for col in BoardColumn.allCases { counts[col.rawValue] = .number(Double(mine.filter { $0["column"]?.string == col.rawValue }.count)) }
        counts["needsYou"] = .number(Double(mine.filter { view($0)["needsYou"]?.bool == true }.count))
        b["counts"] = .object(counts)
        return .object(b)
    }

    private func ordered(_ board: String) -> [[String: JSONValue]] {
        BoardColumn.allCases.flatMap { col in cards.filter { $0["boardId"]?.string == board && $0["column"]?.string == col.rawValue } }
    }

    private func error(_ status: Int, _ code: String, _ message: String) -> HTTPResponse {
        let j: JSONValue = ["error": ["code": .string(code), "message": .string(message)]]
        return HTTPResponse(status: status, headers: ["content-type": "application/json"], body: j.encoded())
    }

    // MARK: The Mac's rules

    /// Starts a card: a chat that works, then stops and lands in Review.
    private func start(_ i: Int) {
        let id = cards[i]["id"]?.string ?? ""
        let pane = "p4"
        cards[i]["column"] = "doing"
        cards[i]["error"] = nil
        cards[i]["chat"] = ["paneId": .string(pane), "workspaceId": "w1", "workspace": "biny", "agent": "claude", "status": "working",
                            "title": .string(cards[i]["title"]?.string ?? "")]
        let settle = settle
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(settle))
            self?.stopped(id)
        }
    }

    private func stopped(_ id: String) {
        let changed: String? = lock.withLock {
            guard let i = cards.firstIndex(where: { $0["id"]?.string == id }), cards[i]["column"]?.string == "doing",
                  cards[i]["chat"]?["status"]?.string == "working" else { return nil }
            cards[i]["column"] = "review"
            if case .object(var chat)? = cards[i]["chat"] { chat["status"] = "done"; cards[i]["chat"] = .object(chat) }
            cards[i]["lastReply"] = "Done. The change is on a branch and the tests pass; the PR description lists what to check."
            return cards[i]["boardId"]?.string
        }
        if let changed { broadcast(changed) }
    }

    private func broadcast(_ board: String?) {
        let data: JSONValue = board.map { .object(["boardId": .string($0)]) } ?? .object([:])
        let event: JSONValue = ["type": "board_changed", "data": data]
        let text = String(decoding: event.encoded(), as: UTF8.self)
        for s in lock.withLock({ sockets }) { s.yield(.text(text)) }
    }

    // MARK: Backend

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        // BINY_DEV_LEGION=1: a squad as well.
        if path.hasPrefix("/api/herdr") || (path.hasPrefix("/api/legion/") && DevLegionFixture.enabled) {
            return try await herdr.request(method, path, headers: headers, body: body)
        }
        let ok = { (j: JSONValue) in HTTPResponse(status: 200, headers: ["content-type": "application/json"], body: j.encoded()) }
        switch path.split(separator: "?").first.map(String.init) ?? path {
        case "/api/settings": return ok([:])
        case "/api/models": return ok(["data": []])
        case "/api/threads", "/api/workspaces", "/api/thread-labels": return ok([])
        default: break
        }
        guard path.hasPrefix("/api/boards"), !old else { return HTTPResponse(status: 404, headers: [:], body: Data("Cannot \(method) \(path)".utf8)) }
        try? await Task.sleep(for: .milliseconds(120))
        // GET /api/boards/cards/:c/attachments/:a[?thumb=…]: the file (a
        // thumbnail is the file itself here; the phone shrinks it).
        let route = path.split(separator: "?").first.map(String.init) ?? path
        if method == "GET", route.contains("/attachments/"), let a = route.split(separator: "/").last {
            guard let f = DevBoardFiles.all.first(where: { $0.id == a }) else { return error(404, "not_found", "No file \(a)") }
            return HTTPResponse(status: 200, headers: ["content-type": f.mime], body: f.data)
        }
        let input = body.flatMap { JSONValue.parse($0) } ?? [:]
        let parts = path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }.dropFirst(2) // api, boards
        let p = Array(parts)
        var id = ""
        let shape: String
        switch p.count {
        case 0: shape = ""
        case 1: id = p[0]; shape = ":b"
        case 2 where p[0] == "cards": id = p[1]; shape = "cards/:c"
        case 2 where p[0] == "by-pane": id = p[1]; shape = "by-pane/:p"
        case 2: id = p[0]; shape = ":b/" + p[1]
        case 3 where p[0] == "cards": id = p[1]; shape = "cards/:c/" + p[2]
        default: shape = "?"
        }
        var changed: String??
        let response: HTTPResponse = lock.withLock {
            switch "\(method) \(shape)" {
            case "GET ":
                return ok(["boards": .array(boards.map(boardView))])
            case "POST ":
                nextID += 1
                var b: [String: JSONValue] = ["id": .string("b_\(nextID)"), "name": input["name"] ?? "Board", "parallel": input["parallel"] ?? 5, "follow": input["follow"] ?? false]
                for k in ["workspace", "cwd", "agent"] { if let v = input[k]?.string, !v.isEmpty { b[k] = .string(v) } }
                if input["project"]?.bool == true { b["projectDir"] = b["cwd"] ?? b["workspace"] }
                boards.append(b)
                changed = .some(nil)
                return ok(["board": boardView(b)])
            case "GET by-pane/:p":
                // The card whose chat is that pane, and its board; nulls for any other pane.
                guard let c = cards.first(where: { $0["chat"]?["paneId"]?.string == id }),
                      let b = boards.first(where: { $0["id"] == c["boardId"] }) else { return ok(["card": .null, "board": .null]) }
                return ok(["card": view(c), "board": boardView(b)])
            case "GET cards/:c":
                guard let c = cards.first(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No card \(id)") }
                return ok(["card": view(c)])
            case "PATCH cards/:c":
                guard let i = cards.firstIndex(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No card \(id)") }
                for k in ["title", "body"] { if let v = input[k] { cards[i][k] = v } }
                for k in ["workspace", "cwd", "agent"] { if let v = input[k] { cards[i][k] = v.string?.isEmpty == false ? v : nil } }
                cards[i]["error"] = nil
                if let col = input["column"]?.string, col != cards[i]["column"]?.string {
                    var c = cards.remove(at: i)
                    c["column"] = .string(col)
                    let same = cards.indices.filter { cards[$0]["boardId"] == c["boardId"] && cards[$0]["column"]?.string == col }
                    let at = input["index"]?.int.flatMap { same.indices.contains($0) ? same[$0] : nil } ?? ((same.last ?? cards.endIndex - 1) + 1)
                    cards.insert(c, at: min(at, cards.endIndex))
                    let j = cards.firstIndex { $0["id"]?.string == id }!
                    if col == "doing", cards[j]["chat"]?["status"]?.string != "working" { start(j) }
                    changed = .some(cards[j]["boardId"]?.string)
                    return ok(["card": view(cards[j])])
                } else if let index = input["index"]?.int {
                    let c = cards.remove(at: i)
                    let same = cards.indices.filter { cards[$0]["boardId"] == c["boardId"] && cards[$0]["column"] == c["column"] }
                    cards.insert(c, at: same.indices.contains(index) ? same[index] : (same.last.map { $0 + 1 } ?? cards.endIndex))
                }
                changed = .some(cards.first { $0["id"]?.string == id }?["boardId"]?.string)
                return ok(["card": view(cards.first { $0["id"]?.string == id }!)])
            case "DELETE cards/:c":
                changed = .some(cards.first { $0["id"]?.string == id }?["boardId"]?.string)
                cards.removeAll { $0["id"]?.string == id }
                return ok(["ok": true])
            case "POST cards/:c/run":
                guard let i = cards.firstIndex(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No card \(id)") }
                if cards[i]["title"]?.string?.contains("[fail]") == true {
                    cards[i]["error"] = "herdr isn’t running on this Mac"
                    return ok(["card": view(cards[i]), "error": "herdr isn’t running on this Mac"])
                }
                start(i)
                changed = .some(cards[i]["boardId"]?.string)
                return ok(["card": view(cards[i])])
            case "POST cards/:c/send":
                guard let i = cards.firstIndex(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No card \(id)") }
                start(i)
                changed = .some(cards[i]["boardId"]?.string)
                return ok(["card": view(cards[i])])
            case "GET :b":
                guard let b = boards.first(where: { $0["id"]?.string == id || $0["name"]?.string == id }) else { return error(404, "not_found", "No board \(id)") }
                return ok(["board": boardView(b), "cards": .array(ordered(b["id"]?.string ?? "").map(view))])
            case "PATCH :b":
                guard let i = boards.firstIndex(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No board \(id)") }
                for k in ["name", "parallel", "follow"] { if let v = input[k] { boards[i][k] = v } }
                for k in ["workspace", "cwd", "agent"] { if let v = input[k] { boards[i][k] = v.string?.isEmpty == false ? v : nil } }
                if let p = input["project"]?.bool { boards[i]["projectDir"] = p ? (boards[i]["cwd"] ?? boards[i]["workspace"]) : nil }
                changed = .some(id)
                return ok(["board": boardView(boards[i])])
            case "DELETE :b":
                boards.removeAll { $0["id"]?.string == id }
                cards.removeAll { $0["boardId"]?.string == id }
                changed = .some(nil)
                return ok(["ok": true])
            case "POST :b/cards":
                guard boards.contains(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No board \(id)") }
                nextID += 1
                var c: [String: JSONValue] = ["id": .string("c\(nextID)"), "boardId": .string(id), "title": input["title"] ?? "", "body": input["body"] ?? "",
                                              "column": input["column"] ?? "todo"]
                for k in ["workspace", "cwd", "agent"] { if let v = input[k]?.string, !v.isEmpty { c[k] = .string(v) } }
                let col = c["column"]?.string ?? "todo"
                let same = cards.indices.filter { cards[$0]["boardId"]?.string == id && cards[$0]["column"]?.string == col }
                cards.insert(c, at: same.last.map { $0 + 1 } ?? cards.endIndex)
                changed = .some(id)
                return ok(["card": view(c)])
            case "POST :b/gather":
                // Sync from Agents (X: @Orz_C): the fixture's agent chats no
                // card holds become cards, working or waiting ones in In progress.
                guard let b = boards.first(where: { $0["id"]?.string == id }) else { return error(404, "not_found", "No board \(id)") }
                let chats: [(pane: String, status: String, agent: String, workspace: String, title: String)] = [
                    ("p5", "working", "codex", "magpie", "Index the docs for search"),
                    ("p8", "idle", "claude", "website", "Rewrite the hero"),
                ]
                let held = Set(cards.compactMap { $0["chat"]?["paneId"]?.string })
                var added = 0
                for chat in chats where !held.contains(chat.pane) {
                    nextID += 1
                    let col = chat.status == "working" || chat.status == "blocked" ? "doing" : "review"
                    cards.append(["id": .string("c\(nextID)"), "boardId": .string(id), "title": .string(chat.title), "body": "", "column": .string(col),
                                  "tracked": true, "chat": ["paneId": .string(chat.pane), "workspaceId": "w2", "workspace": .string(chat.workspace),
                                                           "agent": .string(chat.agent), "status": .string(chat.status), "title": .string(chat.title)]])
                    added += 1
                }
                let tracked = cards.filter { $0["boardId"]?.string == id && $0["tracked"]?.bool == true }.compactMap { $0["id"] }
                if added > 0 { changed = .some(id) }
                return ok(["board": boardView(b), "added": .number(Double(added)), "cards": .array(tracked), "paneId": "p10"])
            default:
                return error(404, "not_found", "No route \(method) \(path)")
            }
        }
        if let changed { broadcast(changed) }
        return response
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket {
        guard path.hasPrefix("/ws/threads") else { return try await herdr.socket(path: path) }
        let s = BoardSocket()
        lock.withLock { sockets.append(s.cont) }
        return s
    }

    func shutdown() async {}
}

/// The fixture's card files, drawn once.
enum DevBoardFiles {
    struct File: Sendable {
        let id: String
        let name: String
        let mime: String
        let data: Data
    }

    static let all: [File] = [
        File(id: "a_icon", name: "icon-light.png", mime: "image/png", data: icon()),
        File(id: "a_home", name: "home-screen-dark.png", mime: "image/png", data: homeScreen()),
        File(id: "a_spec", name: "Icon Composer notes.pdf", mime: "application/pdf", data: pdf()),
    ]

    /// The light app icon on a 1024 canvas.
    private static func icon() -> Data {
        let size = CGSize(width: 1024, height: 1024)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            let cg = ctx.cgContext
            UIColor(red: 0.94, green: 0.95, blue: 0.97, alpha: 1).setFill()
            cg.fill(CGRect(origin: .zero, size: size))
            let rect = CGRect(x: 112, y: 112, width: 800, height: 800)
            cg.saveGState()
            UIBezierPath(roundedRect: rect, cornerRadius: 180).addClip()
            let colors = [UIColor(red: 0.42, green: 0.55, blue: 1, alpha: 1).cgColor, UIColor(red: 0.62, green: 0.36, blue: 0.98, alpha: 1).cgColor]
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1]) {
                cg.drawLinearGradient(g, start: CGPoint(x: rect.minX, y: rect.minY), end: CGPoint(x: rect.maxX, y: rect.maxY), options: [])
            }
            cg.restoreGState()
            let config = UIImage.SymbolConfiguration(pointSize: 420, weight: .semibold)
            if let glyph = UIImage(systemName: "sparkles", withConfiguration: config)?.withTintColor(.white, renderingMode: .alwaysOriginal) {
                glyph.draw(in: CGRect(x: rect.midX - glyph.size.width / 2, y: rect.midY - glyph.size.height / 2, width: glyph.size.width, height: glyph.size.height))
            }
        }
    }

    /// A dark Home Screen with the icon among others.
    private static func homeScreen() -> Data {
        let size = CGSize(width: 1179, height: 2556)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            let cg = ctx.cgContext
            let colors = [UIColor(red: 0.08, green: 0.09, blue: 0.16, alpha: 1).cgColor, UIColor(red: 0.18, green: 0.10, blue: 0.26, alpha: 1).cgColor]
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1]) {
                cg.drawLinearGradient(g, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
            }
            let tints: [UIColor] = [.systemGray, .systemGreen, .systemBlue, .systemOrange, .systemPink, .systemTeal, .systemIndigo, .systemYellow]
            for i in 0..<20 {
                let col = i % 4, row = i / 4
                let rect = CGRect(x: 96 + CGFloat(col) * 262, y: 260 + CGFloat(row) * 300, width: 200, height: 200)
                (i == 5 ? UIColor(red: 0.30, green: 0.32, blue: 0.40, alpha: 1) : tints[i % tints.count].withAlphaComponent(0.55)).setFill()
                UIBezierPath(roundedRect: rect, cornerRadius: 46).fill()
                if i == 5 {
                    let config = UIImage.SymbolConfiguration(pointSize: 96, weight: .semibold)
                    if let glyph = UIImage(systemName: "sparkles", withConfiguration: config)?.withTintColor(UIColor(red: 0.62, green: 0.56, blue: 1, alpha: 1), renderingMode: .alwaysOriginal) {
                        glyph.draw(at: CGPoint(x: rect.midX - glyph.size.width / 2, y: rect.midY - glyph.size.height / 2))
                    }
                }
            }
            UIColor.white.withAlphaComponent(0.16).setFill()
            UIBezierPath(roundedRect: CGRect(x: 64, y: 2230, width: 1051, height: 250), cornerRadius: 80).fill()
        }
    }

    /// One page of notes.
    private static func pdf() -> Data {
        let page = CGRect(x: 0, y: 0, width: 612, height: 792)
        return UIGraphicsPDFRenderer(bounds: page).pdfData { ctx in
            ctx.beginPage()
            let title: [NSAttributedString.Key: Any] = [.font: UIFont.boldSystemFont(ofSize: 24)]
            let body: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 13)]
            NSString(string: "Dark and tinted icons").draw(at: CGPoint(x: 56, y: 64), withAttributes: title)
            NSString(string: "Open AppIcon.icon in Icon Composer, add a Dark appearance, and give the glyph layer a lighter fill. Keep the background layer transparent so the system draws the dark backdrop; check the tinted mode on a Home Screen with a wallpaper.")
                .draw(in: CGRect(x: 56, y: 110, width: 500, height: 200), withAttributes: body)
        }
    }
}

/// /ws/threads: quiet until the board changes.
private final class BoardSocket: BackendSocket, @unchecked Sendable {
    let messages: AsyncStream<SocketMessage>
    let cont: AsyncStream<SocketMessage>.Continuation

    init() { (messages, cont) = AsyncStream.makeStream() }

    func send(text: String) async throws {}
    func close() async { cont.finish() }
}
#endif
