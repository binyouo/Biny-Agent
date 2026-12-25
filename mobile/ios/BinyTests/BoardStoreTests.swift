import XCTest
@testable import Biny

/// Boards (docs/board.md): what a card shows of its chat, an older Mac
/// read as "no boards", and a move shown at once and taken back when the
/// Mac refuses it.
@MainActor
final class BoardStoreTests: XCTestCase {
    /// Answers each path from `routes`; anything else is an old Mac's 404.
    private final class Scripted: Backend, @unchecked Sendable {
        var routes: [String: (Int, JSONValue)] = [:]
        /// The next this many calls get no answer (no link yet, a relay hiccup).
        var unreachable = 0
        private(set) var calls: [String] = []
        /// Each call's JSON body, by "METHOD path" (the last one sent).
        private(set) var bodies: [String: JSONValue] = [:]
        var displayName: String { "test" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            calls.append("\(method) \(path)")
            if unreachable > 0 {
                unreachable -= 1
                throw URLError(.timedOut)
            }
            if let body, let j = JSONValue.parse(body) { bodies["\(method) \(path)"] = j }
            guard let route = routes["\(method) \(path)"] else {
                return HTTPResponse(status: 404, headers: [:], body: Data("Cannot \(method) \(path)".utf8))
            }
            return HTTPResponse(status: route.0, headers: ["content-type": "application/json"], body: route.1.encoded())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw URLError(.unsupportedURL)
        }
        func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
        func shutdown() async {}
    }

    private static func card(_ id: String, _ column: String, status: String? = nil, needsYou: Bool = false) -> JSONValue {
        var c: [String: JSONValue] = ["id": .string(id), "boardId": "b1", "title": .string(id), "body": "", "column": .string(column), "needsYou": .bool(needsYou)]
        if let status { c["chat"] = ["paneId": "p1", "workspaceId": "w1", "workspace": "biny", "agent": "claude", "status": .string(status)] }
        return .object(c)
    }

    private static let board: JSONValue = ["id": "b1", "name": "Biny", "parallel": 0, "follow": false,
                                           "counts": ["todo": 2, "doing": 0, "review": 0, "done": 0, "needsYou": 0]]

    func testChatState() {
        func state(_ status: String?, needsYou: Bool = false) -> BoardChatState? {
            BoardCard(Self.card("c", "doing", status: status, needsYou: needsYou))?.chatState
        }
        XCTAssertEqual(state(nil), BoardChatState.none)
        XCTAssertEqual(state("working"), .working)
        XCTAssertEqual(state("blocked"), .waiting)
        XCTAssertEqual(state("working", needsYou: true), .waiting)
        XCTAssertEqual(state("done"), .stopped)
        XCTAssertEqual(state("idle"), .stopped)
        XCTAssertEqual(state("gone"), .closed)
    }

    /// A board kept in its project names the folder; one from an older
    /// Mac, or kept in Biny's own file, has none.
    func testBoardProjectDirDecode() throws {
        guard case .object(var b) = Self.board else { return XCTFail() }
        XCTAssertNil(Board(.object(b))?.projectDir)
        b["projectDir"] = ""
        XCTAssertNil(Board(.object(b))?.projectDir)
        b["projectDir"] = "/Users/me/biny"
        XCTAssertEqual(try XCTUnwrap(Board(.object(b))).projectDir, "/Users/me/biny")
    }

    /// A card's files decode with their kind and size; a Mac whose Biny
    /// predates them sends none, which is an empty list.
    func testAttachmentsDecode() throws {
        guard case .object(var c) = Self.card("c", "todo") else { return XCTFail() }
        XCTAssertEqual(BoardCard(.object(c))?.attachments, [])
        c["attachments"] = [
            ["id": "a_1", "name": "shot.png", "path": "/u/boards/b1/attachments/c/shot.png", "kind": "image", "bytes": 1_234_567, "mime": "image/png", "addedAt": "2026-11-29T09:00:00.000Z"],
            ["id": "a_2", "name": "spec.pdf", "path": "/u/boards/b1/attachments/c/spec.pdf", "kind": "file", "bytes": 2048, "addedAt": "2026-11-29T09:01:00.000Z"],
            ["name": "no id"],
        ]
        let card = try XCTUnwrap(BoardCard(.object(c)))
        XCTAssertEqual(card.attachments.map(\.id), ["a_1", "a_2"])
        let shot = card.attachments[0], spec = card.attachments[1]
        XCTAssertTrue(shot.isImage)
        XCTAssertEqual(shot.name, "shot.png")
        XCTAssertEqual(shot.path, "/u/boards/b1/attachments/c/shot.png")
        XCTAssertEqual(shot.bytes, 1_234_567)
        XCTAssertEqual(shot.mime, "image/png")
        XCTAssertFalse(spec.isImage)
        XCTAssertNil(spec.mime)
        XCTAssertEqual(spec.size, ByteCountFormatter.string(fromByteCount: 2048, countStyle: .file))
        XCTAssertEqual(BoardAPI.attachmentPath(card: "c_1", "a_1", thumb: 512), "/api/boards/cards/c_1/attachments/a_1?thumb=512")
        XCTAssertEqual(BoardAPI.attachmentPath(card: "c_1", "a_1"), "/api/boards/cards/c_1/attachments/a_1")
    }

    /// What Biny adds under a card's task splits off at the marker, and a
    /// message without it stays whole.
    func testBoardContextSplit() {
        let task = "Fix the archive.\n\n---\nA rule the person typed stays."
        let context = " Added by Biny; the task is everything above the line.\nYou are the chat of card c4 \"Fix\" on the board \"Biny\" (b1), in the column In progress (doing)."
        let split = BoardContext.split(task + "\n\n---\n[Board context]" + context)
        XCTAssertEqual(split.text, task)
        XCTAssertEqual(split.context, context.trimmingCharacters(in: .whitespaces))
        XCTAssertTrue(split.context?.contains("(b1)") == true)
        // A follow-up from `biny board send`: the note, then one line.
        let send = BoardContext.split("Also run the UI tests.\n\n---\n[Board context] Card c4 \"Fix\" is back In progress.")
        XCTAssertEqual(send.text, "Also run the UI tests.")
        XCTAssertEqual(send.context, "Card c4 \"Fix\" is back In progress.")
        // No marker, or the words without its blank line and rule: untouched.
        for plain in ["Just a message", "Talk about [Board context] here", "a\n---\n[Board context] b", ""] {
            XCTAssertEqual(BoardContext.split(plain).text, plain)
            XCTAssertNil(BoardContext.split(plain).context)
        }
    }

    func testByPane() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards/by-pane/p1"] = (200, ["card": Self.card("c1", "doing", status: "working"), "board": Self.board])
        mac.routes["GET /api/boards/by-pane/p9"] = (200, ["card": .null, "board": .null])
        let api = BinyAPI(backend: mac)
        let store = BoardStore()
        await store.lookUp(pane: "p1", api: api)
        XCTAssertEqual(store.panes["p1"]?.board.name, "Biny")
        XCTAssertEqual(store.panes["p1"]?.card.column, .doing)
        await store.lookUp(pane: "p9", api: api)
        XCTAssertNil(store.panes["p9"])
        // An older Mac has no lookup (404): no board, no error.
        let old = try await BoardAPI(backend: Scripted()).byPane("p1")
        XCTAssertNil(old)
    }

    func testOldMacHasNoBoards() async {
        let store = BoardStore()
        await store.refreshList(api: BinyAPI(backend: Scripted()))
        XCTAssertEqual(store.available, false)
    }

    // MARK: Whether the Mac has boards (X: @JonahFu)

    private func memory() -> UserDefaults {
        let name = "BoardStoreTests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    /// A fetch that gets no answer, or a server error, says nothing: the
    /// Mac's last answer stands, this launch and the next.
    func testFailedFetchKeepsTheLastAnswer() async {
        let mem = memory()
        let mac = Scripted()
        let api = BinyAPI(backend: mac)
        let store = BoardStore(memory: mem)
        store.show(computer: nil, pairing: "mac1")
        XCTAssertNil(store.available)
        mac.unreachable = 1
        let first = await store.refreshList(api: api)
        XCTAssertEqual(first, .unreachable)
        XCTAssertNil(store.available)
        let got1 = await store.refreshList(api: nil)
        XCTAssertEqual(got1, .unreachable)

        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        let got2 = await store.refreshList(api: api)
        XCTAssertEqual(got2, .boards)
        XCTAssertEqual(store.available, true)
        XCTAssertEqual(store.knownCount, 1)

        // The next launch: shown at once, before the Mac answers, and kept
        // through a relay's 502 and a timeout.
        let next = BoardStore(memory: mem)
        next.show(computer: nil, pairing: "mac1")
        XCTAssertEqual(next.available, true)
        XCTAssertEqual(next.knownCount, 1)
        mac.routes["GET /api/boards"] = (502, ["error": "Bad Gateway"])
        let got3 = await next.refreshList(api: api)
        XCTAssertEqual(got3, .unreachable)
        mac.unreachable = 1
        let got4 = await next.refreshList(api: api)
        XCTAssertEqual(got4, .unreachable)
        XCTAssertEqual(next.available, true)
        XCTAssertEqual(next.knownCount, 1)
    }

    /// Only the Mac's own 404 hides boards, and that is kept too, until a
    /// newer Biny answers with them.
    func testOldMacIsRememberedUntilItHasBoards() async {
        let mem = memory()
        let mac = Scripted()
        let api = BinyAPI(backend: mac)
        let store = BoardStore(memory: mem)
        store.show(computer: nil, pairing: "mac1")
        let got5 = await store.refreshList(api: api)
        XCTAssertEqual(got5, .unsupported)
        XCTAssertEqual(store.available, false)
        let next = BoardStore(memory: mem)
        next.show(computer: nil, pairing: "mac1")
        XCTAssertEqual(next.available, false)
        // Another pairing knows nothing of it.
        next.show(computer: nil, pairing: "mac2")
        XCTAssertNil(next.available)
        next.show(computer: nil, pairing: "mac1")
        mac.routes["GET /api/boards"] = (200, ["boards": []])
        let got6 = await next.refreshList(api: api)
        XCTAssertEqual(got6, .boards)
        XCTAssertEqual(next.available, true)
        XCTAssertEqual(next.knownCount, 0)
    }

    /// The probe asks again while there is no answer, and stops at one,
    /// either way.
    func testProbeAsksUntilTheMacAnswers() async {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        mac.unreachable = 2
        let store = BoardStore(memory: memory())
        store.show(computer: nil, pairing: "mac1")
        var asked = 0
        await store.probe(retries: Array(repeating: .milliseconds(5), count: 5)) {
            asked += 1
            return BinyAPI(backend: mac)
        }
        XCTAssertEqual(asked, 3)
        XCTAssertEqual(mac.calls.count, 3)
        XCTAssertEqual(store.available, true)

        let old = Scripted()
        let other = BoardStore(memory: memory())
        await other.probe(retries: Array(repeating: .milliseconds(5), count: 5)) { BinyAPI(backend: old) }
        XCTAssertEqual(old.calls.count, 1)
        XCTAssertEqual(other.available, false)

        // No link at all: every ask, then it gives up.
        let gone = BoardStore(memory: memory())
        var tries = 0
        await gone.probe(retries: [.milliseconds(5), .milliseconds(5)]) { tries += 1; return nil }
        XCTAssertEqual(tries, 3)
        XCTAssertNil(gone.available)
    }

    /// Another computer's boards replace the list; its own answers are kept
    /// under its own pairing.
    func testShowAnotherComputer() async {
        let mem = memory()
        let here = Scripted()
        here.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        let store = BoardStore(memory: mem)
        store.show(computer: nil, pairing: "mac1")
        await store.refreshList(api: BinyAPI(backend: here))
        XCTAssertEqual(store.boards.count, 1)
        store.show(computer: "mini", pairing: "mini")
        XCTAssertEqual(store.computer, "mini")
        XCTAssertTrue(store.boards.isEmpty)
        XCTAssertFalse(store.listLoaded)
        XCTAssertNil(store.available)
        // The same computer again changes nothing.
        store.show(computer: nil, pairing: "mac1")
        await store.refreshList(api: BinyAPI(backend: here))
        store.show(computer: nil, pairing: "mac1")
        XCTAssertEqual(store.boards.count, 1)
        XCTAssertEqual(store.available, true)
    }

    /// `board_changed` from a Mac not yet heard from asks for the list (it
    /// has boards); one from another computer than the one shown doesn't.
    func testBoardChangedAsksBeforeAnyAnswer() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        let store = BoardStore(memory: memory())
        store.show(computer: "mini", pairing: "mini")
        store.changed(boardId: "b1", api: BinyAPI(backend: mac))
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertTrue(mac.calls.isEmpty)
        store.changed(boardId: "b1", api: BinyAPI(backend: mac), computer: "mini")
        for _ in 0..<40 where store.available == nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(store.available, true)
        XCTAssertEqual(mac.calls, ["GET /api/boards"])
    }

    func testListAndOpen() async {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": Self.board, "cards": [Self.card("c1", "todo"), Self.card("c2", "todo")]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        XCTAssertEqual(store.available, true)
        XCTAssertEqual(store.boards.map(\.name), ["Biny"])
        await store.open("b1", api: api)
        XCTAssertEqual(store.cards(in: .todo).map(\.id), ["c1", "c2"])
    }

    func testMoveIsShownAtOnceAndUndoneOnRefusal() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": Self.board, "cards": [Self.card("c1", "todo"), Self.card("c2", "todo")]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)

        // The Mac started it: the card comes back in progress, working.
        mac.routes["PATCH /api/boards/cards/c2"] = (200, ["card": Self.card("c2", "doing", status: "working")])
        let why = try await store.move("c2", to: .doing, api: api)
        XCTAssertNil(why)
        XCTAssertEqual(store.card("c2")?.column, .doing)
        XCTAssertEqual(store.card("c2")?.chatState, .working)

        // It couldn't start: back in To do, and why.
        mac.routes["PATCH /api/boards/cards/c1"] = (200, ["card": Self.card("c1", "todo"), "error": "herdr isn’t running"])
        let refused = try await store.move("c1", to: .doing, api: api)
        XCTAssertEqual(refused, "herdr isn’t running")
        XCTAssertEqual(store.card("c1")?.column, .todo)

        // A failed call: the card goes back where it was.
        mac.routes["PATCH /api/boards/cards/c2"] = (400, ["error": ["code": "bad_request", "message": "column is todo, doing, review or done"]])
        do {
            _ = try await store.move("c2", to: .review, api: api)
            XCTFail("the move didn't fail")
        } catch let e as BoardError {
            XCTAssertEqual(e.code, "bad_request")
            XCTAssertFalse(e.unsupported)
        }
        XCTAssertEqual(store.card("c2")?.column, .doing)
    }

    func testMoveToAPlaceInTheColumn() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": Self.board, "cards": [Self.card("c1", "todo"), Self.card("c2", "todo"), Self.card("c3", "review")]])
        mac.routes["PATCH /api/boards/cards/c3"] = (200, ["card": Self.card("c3", "todo")])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        // The answer is the card alone; where it went is the phone's.
        _ = try await store.move("c3", to: .todo, index: 1, api: api)
        XCTAssertEqual(store.cards(in: .todo).map(\.id), ["c1", "c3", "c2"])
    }

    // MARK: Board issue sync (X: @JonahFu)

    private static let remote: JSONValue = ["provider": "github", "host": "github.com", "repo": "me/app"]

    /// A board with a repo has `issueRemote`; one that syncs has `issues`
    /// (close on unless false) and, while the CLI fails, `issuesError`. An
    /// older Mac sends none of them.
    func testIssueFieldsDecode() throws {
        guard case .object(var b) = Self.board else { return XCTFail() }
        let old = try XCTUnwrap(Board(.object(b)))
        XCTAssertNil(old.issues)
        XCTAssertNil(old.issueRemote)
        XCTAssertNil(old.issuesError)

        b["issueRemote"] = Self.remote
        b["issues"] = ["provider": "gitea", "host": "git.example.com", "repo": "me/app", "label": "biny", "close": false, "skip": [3, 7]]
        b["issuesError"] = "`gh` is not logged in to github.com: run `gh auth login --hostname github.com`"
        let board = try XCTUnwrap(Board(.object(b)))
        XCTAssertEqual(board.issueRemote?.repo, "me/app")
        XCTAssertEqual(board.issueRemote?.provider, "github")
        XCTAssertEqual(board.issues?.remote.provider, "gitea")
        XCTAssertEqual(board.issues?.remote.host, "git.example.com")
        XCTAssertEqual(board.issues?.label, "biny")
        XCTAssertEqual(board.issues?.close, false)
        XCTAssertEqual(board.issues?.skip, [3, 7])
        XCTAssertTrue(board.issuesError?.hasPrefix("`gh` is not logged in") == true)

        // close absent = on; a label of "" = every issue; no repo = no sync.
        b["issues"] = ["provider": "github", "host": "github.com", "repo": "me/app", "label": ""]
        b["issuesError"] = .null
        let plain = try XCTUnwrap(Board(.object(b)))
        XCTAssertEqual(plain.issues?.close, true)
        XCTAssertNil(plain.issues?.label)
        XCTAssertNil(plain.issuesError)
        b["issues"] = ["provider": "github"]
        b["issueRemote"] = "nonsense"
        let broken = try XCTUnwrap(Board(.object(b)))
        XCTAssertNil(broken.issues)
        XCTAssertNil(broken.issueRemote)

        guard case .object(var c) = Self.card("c", "todo") else { return XCTFail() }
        XCTAssertNil(BoardCard(.object(c))?.issue)
        c["issue"] = ["provider": "github", "host": "github.com", "repo": "me/app", "number": 123, "url": "https://github.com/me/app/issues/123", "sig": "abc", "closed": true]
        let issue = try XCTUnwrap(BoardCard(.object(c))?.issue)
        XCTAssertEqual(issue.number, 123)
        XCTAssertEqual(issue.tag, "#123")
        XCTAssertEqual(issue.url?.absoluteString, "https://github.com/me/app/issues/123")
        XCTAssertEqual(issue.sig, "abc")
        XCTAssertTrue(issue.closed)
        c["issue"] = ["provider": "github", "host": "github.com", "repo": "me/app", "number": 5, "url": "https://github.com/me/app/issues/5", "sig": "x"]
        XCTAssertEqual(BoardCard(.object(c))?.issue?.closed, false)
        // No number: not an issue.
        c["issue"] = ["provider": "github", "repo": "me/app"]
        XCTAssertNil(BoardCard(.object(c))?.issue)
    }

    /// What the settings send as `issues`: true to turn it on, false to turn
    /// it off, `{label}` / `{close}` for what changed, and nothing when
    /// nothing did.
    func testIssuePatchBodies() throws {
        typealias S = BoardIssueSync
        // Off, staying off.
        XCTAssertNil(S.patch(was: nil, on: false, label: "", close: true))
        // On with the defaults; on with a label and closing off.
        XCTAssertEqual(S.patch(was: nil, on: true, label: "", close: true), .bool(true))
        XCTAssertEqual(S.patch(was: nil, on: true, label: " biny ", close: false), ["label": "biny", "close": false])

        let on = try XCTUnwrap(S(["provider": "github", "host": "github.com", "repo": "me/app", "label": "biny"]))
        XCTAssertNil(S.patch(was: on, on: true, label: "biny", close: true))
        XCTAssertEqual(S.patch(was: on, on: false, label: "biny", close: true), .bool(false))
        XCTAssertEqual(S.patch(was: on, on: true, label: "bug", close: true), ["label": "bug"])
        XCTAssertEqual(S.patch(was: on, on: true, label: "", close: true), ["label": ""])
        XCTAssertEqual(S.patch(was: on, on: true, label: "biny", close: false), ["close": false])
    }

    /// The settings' PATCH reaches the Mac as is, and the board it answers
    /// is the one shown.
    func testUpdateBoardSendsIssues() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": []])
        var synced = b
        synced["issues"] = ["provider": "github", "host": "github.com", "repo": "me/app", "label": "biny"]
        mac.routes["PATCH /api/boards/b1"] = (200, ["board": .object(synced)])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        try await store.updateBoard("b1", ["issues": ["label": "biny"]], api: api)
        XCTAssertEqual(mac.bodies["PATCH /api/boards/b1"], ["issues": ["label": "biny"]])
        XCTAssertEqual(store.board?.issues?.label, "biny")
        XCTAssertEqual(store.boards.first?.issues?.label, "biny")

        // No remote: the Mac's message is the error.
        mac.routes["PATCH /api/boards/b1"] = (400, ["error": ["code": "no_remote", "message": "the board's folder has no GitHub or Gitea remote"]])
        do {
            try await store.updateBoard("b1", ["issues": true], api: api)
            XCTFail("no error")
        } catch let e as BoardError {
            XCTAssertEqual(e.code, "no_remote")
            XCTAssertEqual(e.localizedDescription, "the board's folder has no GitHub or Gitea remote")
        }
    }

    /// A refresh syncs a board that syncs issues, and only such a board;
    /// its error comes back on the board.
    func testRefreshSyncsIssues() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": []])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        await store.syncIssues("b1", api: api)
        XCTAssertFalse(mac.calls.contains("POST /api/boards/b1/issues/sync"), "a board that doesn't sync issues isn't synced")

        b["issues"] = ["provider": "github", "host": "github.com", "repo": "me/app"]
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        var failed = b
        failed["issuesError"] = "GitHub CLI `gh` is not installed: get it from https://cli.github.com, then run `gh auth login`"
        mac.routes["POST /api/boards/b1/issues/sync"] = (200, ["board": .object(failed)])
        await store.refreshList(api: api)
        await store.syncIssues("b1", api: api)
        XCTAssertTrue(mac.calls.contains("POST /api/boards/b1/issues/sync"))
        XCTAssertEqual(store.board?.issuesError, failed["issuesError"]?.string)
        XCTAssertNotNil(store.boards.first?.issuesError)

        // A Mac that refuses (an older one, a sync just turned off): nothing changes.
        mac.routes["POST /api/boards/b1/issues/sync"] = nil
        await store.syncIssues("b1", api: api)
        XCTAssertNotNil(store.board?.issuesError)
    }

    /// Create Issue: the card comes back with its `#123`, or the CLI's
    /// message is the error.
    func testCreateIssue() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": [Self.card("c1", "todo"), Self.card("c2", "todo")]])
        guard case .object(var c) = Self.card("c1", "todo") else { return XCTFail() }
        c["issue"] = ["provider": "github", "host": "github.com", "repo": "me/app", "number": 42, "url": "https://github.com/me/app/issues/42", "sig": "s"]
        mac.routes["POST /api/boards/cards/c1/issue"] = (200, ["card": .object(c)])
        mac.routes["POST /api/boards/cards/c2/issue"] = (400, ["error": ["code": "issue_failed", "message": "`gh` is not logged in to github.com: run `gh auth login --hostname github.com`"]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        try await store.createIssue("c1", api: api)
        XCTAssertEqual(store.card("c1")?.issue?.tag, "#42")
        XCTAssertEqual(store.cards(in: .todo).map(\.id), ["c1", "c2"])
        do {
            try await store.createIssue("c2", api: api)
            XCTFail("no error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "`gh` is not logged in to github.com: run `gh auth login --hostname github.com`")
        }
        XCTAssertNil(store.card("c2")?.issue)
    }

    // MARK: Board project sync (X: @JonahFu)

    /// A linked board has `projectSync` and, while a sync fails,
    /// `projectSyncError`; a card in the project has its `item`. An older
    /// Mac sends none of them.
    func testProjectFieldsDecode() throws {
        guard case .object(var b) = Self.board else { return XCTFail() }
        let old = try XCTUnwrap(Board(.object(b)))
        XCTAssertNil(old.projectSync)
        XCTAssertNil(old.projectSyncError)
        XCTAssertEqual(old.syncErrors, [])

        b["projectSync"] = ["provider": "gitea", "host": "git.example.com", "owner": "me", "number": 3, "repo": "me/app", "title": "Roadmap",
                            "field": "Stage", "map": ["doing": "Building"], "skip": ["PVTI_1"]]
        b["projectSyncError"] = "`gh` may not use GitHub Projects yet: run `gh auth refresh -s project`"
        b["issuesError"] = "`gh` is not logged in to github.com: run `gh auth login --hostname github.com`"
        let board = try XCTUnwrap(Board(.object(b)))
        let link = try XCTUnwrap(board.projectSync)
        XCTAssertEqual(link.provider, "gitea")
        XCTAssertEqual(link.host, "git.example.com")
        XCTAssertEqual(link.owner, "me")
        XCTAssertEqual(link.number, 3)
        XCTAssertEqual(link.repo, "me/app")
        XCTAssertEqual(link.title, "Roadmap")
        XCTAssertEqual(board.projectSyncError, "`gh` may not use GitHub Projects yet: run `gh auth refresh -s project`")
        // Both errors show, issues first.
        XCTAssertEqual(board.syncErrors.count, 2)
        XCTAssertTrue(board.syncErrors[1].contains("gh auth refresh -s project"))
        // What the settings row shows: the title, else owner/number.
        XCTAssertEqual(BoardProject(link).name, "Roadmap")
        b["projectSync"] = ["provider": "github", "host": "github.com", "owner": "acme", "number": 5]
        XCTAssertEqual(Board(.object(b))?.projectSync.map { BoardProject($0) }?.name, "acme/5")
        // No owner or number: not a link.
        b["projectSync"] = ["provider": "github", "owner": "acme"]
        XCTAssertNil(Board(.object(b))?.projectSync)
        b["projectSync"] = false
        XCTAssertNil(Board(.object(b))?.projectSync)

        guard case .object(var c) = Self.card("c", "todo") else { return XCTFail() }
        XCTAssertNil(BoardCard(.object(c))?.item)
        c["item"] = ["id": "PVTI_lADO", "status": "In Progress", "movedAt": "2026-12-11T05:00:00.000Z", "sig": "s1"]
        let item = try XCTUnwrap(BoardCard(.object(c))?.item)
        XCTAssertEqual(item.id, "PVTI_lADO")
        XCTAssertEqual(item.status, "In Progress")
        XCTAssertEqual(item.movedAt, "2026-12-11T05:00:00.000Z")
        XCTAssertEqual(item.sig, "s1")
        c["item"] = ["id": "7"]
        XCTAssertNil(BoardCard(.object(c))?.item?.status)
        c["item"] = ["status": "Done"]
        XCTAssertNil(BoardCard(.object(c))?.item)
    }

    /// The list of projects decodes, an entry without a number is dropped,
    /// and the Mac's message (the missing scope) is the error.
    func testProjectsList() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards/b1/projects"] = (200, ["projects": [
            ["owner": "acme", "number": 5, "title": "Roadmap", "url": "https://github.com/orgs/acme/projects/5"],
            ["owner": "me", "repo": "me/app", "number": 2, "title": "", "closed": true],
            ["owner": "acme", "title": "no number"],
        ]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        let list = try await store.projects("b1", api: api)
        XCTAssertEqual(list.map(\.ref), ["acme/5", "me/app/2"])
        XCTAssertEqual(list[0].name, "Roadmap")
        XCTAssertEqual(list[0].url?.absoluteString, "https://github.com/orgs/acme/projects/5")
        XCTAssertEqual(list[1].name, "me/app/2")
        XCTAssertTrue(list[1].closed)

        mac.routes["GET /api/boards/b1/projects"] = (400, ["error": ["code": "project_failed", "message": "`gh` may not use GitHub Projects yet: run `gh auth refresh -s project`"]])
        do {
            _ = try await store.projects("b1", api: api)
            XCTFail("no error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "`gh` may not use GitHub Projects yet: run `gh auth refresh -s project`")
        }
    }

    /// What the settings send as `projectSync`: the picked project's
    /// `{owner, number, repo?, title}` to link, false to unlink, nothing
    /// when the pick is the one linked.
    func testProjectPatchBodies() throws {
        typealias S = BoardProjectSync
        let roadmap = try XCTUnwrap(BoardProject(["owner": "acme", "number": 5, "title": "Roadmap", "url": "https://github.com/orgs/acme/projects/5"]))
        let gitea = try XCTUnwrap(BoardProject(["owner": "me", "repo": "me/app", "number": 2, "title": "Sprint"]))
        XCTAssertNil(S.patch(was: nil, picked: nil))
        XCTAssertEqual(S.patch(was: nil, picked: roadmap), ["owner": "acme", "number": 5, "title": "Roadmap"])
        XCTAssertEqual(S.patch(was: nil, picked: gitea), ["owner": "me", "repo": "me/app", "number": 2, "title": "Sprint"])

        let linked = try XCTUnwrap(S(["provider": "github", "host": "github.com", "owner": "acme", "number": 5, "title": "Roadmap", "map": ["done": "Shipped"]]))
        XCTAssertNil(S.patch(was: linked, picked: roadmap))
        // The settings start from the link itself: unchanged, nothing sent.
        XCTAssertNil(S.patch(was: linked, picked: BoardProject(linked)))
        XCTAssertEqual(S.patch(was: linked, picked: nil), .bool(false))
        XCTAssertEqual(S.patch(was: linked, picked: gitea), gitea.link)
        // A repo's project #5 is another project than the owner's #5.
        let repo5 = try XCTUnwrap(BoardProject(["owner": "acme", "repo": "acme/app", "number": 5, "title": "App"]))
        XCTAssertNotNil(S.patch(was: linked, picked: repo5))
    }

    /// The PATCH that links and the one that unlinks reach the Mac as is,
    /// and the board it answers is the one shown.
    func testUpdateBoardSendsProjectSync() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": []])
        var linked = b
        linked["projectSync"] = ["provider": "github", "host": "github.com", "owner": "acme", "number": 5, "title": "Roadmap"]
        mac.routes["PATCH /api/boards/b1"] = (200, ["board": .object(linked)])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        let roadmap = try XCTUnwrap(BoardProject(["owner": "acme", "number": 5, "title": "Roadmap"]))
        let link = try XCTUnwrap(BoardProjectSync.patch(was: store.board?.projectSync, picked: roadmap))
        try await store.updateBoard("b1", ["projectSync": link], api: api)
        XCTAssertEqual(mac.bodies["PATCH /api/boards/b1"], ["projectSync": ["owner": "acme", "number": 5, "title": "Roadmap"]])
        XCTAssertEqual(store.board?.projectSync?.number, 5)
        XCTAssertEqual(store.boards.first?.projectSync?.title, "Roadmap")

        mac.routes["PATCH /api/boards/b1"] = (200, ["board": .object(b)])
        let off = try XCTUnwrap(BoardProjectSync.patch(was: store.board?.projectSync, picked: nil))
        try await store.updateBoard("b1", ["projectSync": off], api: api)
        XCTAssertEqual(mac.bodies["PATCH /api/boards/b1"], ["projectSync": false])
        XCTAssertNil(store.board?.projectSync)
    }

    /// The control shows only with a remote (or a link made elsewhere);
    /// "Add to Project" only on a linked board, for a card not in it.
    func testProjectGating() throws {
        guard case .object(var b) = Self.board else { return XCTFail() }
        let plain = try XCTUnwrap(Board(.object(b)))
        XCTAssertFalse(plain.canSyncProject)
        b["issueRemote"] = Self.remote
        let remote = try XCTUnwrap(Board(.object(b)))
        XCTAssertTrue(remote.canSyncProject)
        b["issueRemote"] = nil
        b["projectSync"] = ["provider": "github", "host": "github.com", "owner": "acme", "number": 5]
        let linked = try XCTUnwrap(Board(.object(b)))
        XCTAssertTrue(linked.canSyncProject)

        guard case .object(var c) = Self.card("c", "todo") else { return XCTFail() }
        let loose = try XCTUnwrap(BoardCard(.object(c)))
        c["item"] = ["id": "PVTI_1", "status": "Todo"]
        let inside = try XCTUnwrap(BoardCard(.object(c)))
        XCTAssertTrue(linked.canAddToProject(loose))
        XCTAssertFalse(linked.canAddToProject(inside))
        XCTAssertFalse(remote.canAddToProject(loose))
        XCTAssertFalse(plain.canAddToProject(loose))
    }

    /// A refresh syncs a linked board's project, and only a linked one; its
    /// error comes back on the board.
    func testRefreshSyncsProject() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": []])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        await store.syncProject("b1", api: api)
        XCTAssertFalse(mac.calls.contains("POST /api/boards/b1/project/sync"), "a board with no project isn't synced")

        b["projectSync"] = ["provider": "github", "host": "github.com", "owner": "acme", "number": 5]
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        var failed = b
        failed["projectSyncError"] = "`gh` may not use GitHub Projects yet: run `gh auth refresh -s project`"
        mac.routes["POST /api/boards/b1/project/sync"] = (200, ["board": .object(failed)])
        await store.refreshList(api: api)
        await store.syncProject("b1", api: api)
        XCTAssertTrue(mac.calls.contains("POST /api/boards/b1/project/sync"))
        XCTAssertEqual(store.board?.projectSyncError, failed["projectSyncError"]?.string)
        XCTAssertEqual(store.boards.first?.syncErrors, [failed["projectSyncError"]?.string ?? ""])

        // A Mac that refuses: nothing changes.
        mac.routes["POST /api/boards/b1/project/sync"] = nil
        await store.syncProject("b1", api: api)
        XCTAssertNotNil(store.board?.projectSyncError)
    }

    /// Add to Project: the card comes back with its item; a 409 (already in
    /// it, or being added) is no error; a 400 is the Mac's message.
    func testAddToProject() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["issueRemote"] = Self.remote
        b["projectSync"] = ["provider": "gitea", "host": "git.example.com", "owner": "me", "repo": "me/app", "number": 2]
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": [Self.card("c1", "todo"), Self.card("c2", "todo"), Self.card("c3", "todo")]])
        guard case .object(var c) = Self.card("c1", "todo") else { return XCTFail() }
        c["item"] = ["id": "PVTI_9", "status": "Todo"]
        mac.routes["POST /api/boards/cards/c1/item"] = (200, ["card": .object(c)])
        mac.routes["POST /api/boards/cards/c2/item"] = (409, ["error": ["code": "exists", "message": "c2 is already in the project"]])
        let gitea = "a Gitea project takes issues only: open an issue for the card first"
        mac.routes["POST /api/boards/cards/c3/item"] = (400, ["error": ["code": "bad_request", "message": .string(gitea)]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        try await store.addToProject("c1", api: api)
        XCTAssertEqual(store.card("c1")?.item?.id, "PVTI_9")
        XCTAssertEqual(store.cards(in: .todo).map(\.id), ["c1", "c2", "c3"])
        try await store.addToProject("c2", api: api)
        do {
            try await store.addToProject("c3", api: api)
            XCTFail("no error")
        } catch {
            XCTAssertEqual(error.localizedDescription, gitea)
        }
        XCTAssertNil(store.card("c3")?.item)
    }

    // MARK: Sync from Agents (X: @Orz_C)

    /// Sync from Agents posts `{}` to the board's gather, takes the board it
    /// sends back and fetches the cards again; the Mac's `error` (no chat
    /// could be sent) comes back, a 502 is its message, and an older Mac
    /// without the call is told to update.
    func testGather() async throws {
        let mac = Scripted()
        mac.routes["GET /api/boards"] = (200, ["boards": [Self.board]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": Self.board, "cards": [Self.card("c1", "todo")]])
        let store = BoardStore()
        let api = BinyAPI(backend: mac)
        await store.refreshList(api: api)
        await store.open("b1", api: api)

        guard case .object(var after) = Self.board else { return XCTFail() }
        after["counts"] = ["todo": 1, "doing": 1, "review": 0, "done": 0, "needsYou": 0]
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(after), "cards": [Self.card("c1", "todo"), Self.card("c2", "doing", status: "working")]])
        mac.routes["POST /api/boards/b1/gather"] = (200, ["board": .object(after), "added": 1, "cards": ["c2"], "paneId": "p9"])
        let why = try await store.gather("b1", api: api)
        XCTAssertNil(why)
        XCTAssertEqual(mac.bodies["POST /api/boards/b1/gather"], .object([:]))
        XCTAssertEqual(store.board?.counts[.doing], 1)
        XCTAssertEqual(store.boards.first?.counts[.doing], 1)
        // The cards come with the fetch after the edit.
        for _ in 0..<50 where store.card("c2") == nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(store.cards(in: .doing).map(\.id), ["c2"])

        let nowhere = "Say where it runs: set the board’s workspace or folder."
        mac.routes["POST /api/boards/b1/gather"] = (200, ["board": .object(after), "added": 0, "cards": ["c2"], "error": .string(nowhere)])
        let decoded = try await BoardAPI(backend: mac).gather(board: "b1")
        XCTAssertEqual(decoded.added, 0)
        XCTAssertEqual(decoded.cards, ["c2"])
        XCTAssertNil(decoded.paneId)
        let refused = try await store.gather("b1", api: api)
        XCTAssertEqual(refused, nowhere)

        mac.routes["POST /api/boards/b1/gather"] = (502, ["error": ["code": "herdr_unavailable", "message": "herdr is not running"]])
        do {
            try await store.gather("b1", api: api)
            XCTFail("no error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "herdr is not running")
        }

        mac.routes["POST /api/boards/b1/gather"] = nil
        do {
            try await store.gather("b1", api: api)
            XCTFail("no error")
        } catch {
            XCTAssertEqual(error.localizedDescription, String(localized: "Update Biny on your computer to do this from here."))
        }
    }

    // MARK: Model selection

    func testBoardAndCardModelDecode() throws {
        guard case .object(var b) = Self.board else { return XCTFail() }
        XCTAssertNil(Board(.object(b))?.model)
        b["model"] = "   "
        XCTAssertNil(Board(.object(b))?.model)
        b["model"] = "  opus  "
        XCTAssertEqual(try XCTUnwrap(Board(.object(b))).model, "opus")

        guard case .object(var c) = Self.card("c1", "todo") else { return XCTFail() }
        XCTAssertNil(BoardCard(.object(c))?.model)
        c["model"] = ""
        XCTAssertNil(BoardCard(.object(c))?.model)
        c["model"] = "gpt-5.5"
        XCTAssertEqual(try XCTUnwrap(BoardCard(.object(c))).model, "gpt-5.5")
    }

    func testBoardModelRules() throws {
        XCTAssertTrue(BoardModelRules.validModel("opus"))
        XCTAssertTrue(BoardModelRules.validModel("  openai/gpt-5.5  "))
        XCTAssertFalse(BoardModelRules.validModel(""))
        XCTAssertFalse(BoardModelRules.validModel("   "))
        XCTAssertFalse(BoardModelRules.validModel("-flag"))
        XCTAssertFalse(BoardModelRules.validModel("opus --dangerously"))
        XCTAssertFalse(BoardModelRules.validModel(String(repeating: "a", count: 101)))

        XCTAssertEqual(BoardModelRules.effectiveAgent(card: "", board: "codex"), "codex")
        XCTAssertEqual(BoardModelRules.effectiveAgent(card: "claude", board: "codex"), "claude")
        XCTAssertEqual(BoardModelRules.effectiveAgent(card: nil, board: nil), "")

        guard case .object(var bObj) = Self.board else { return XCTFail() }
        bObj["agent"] = "claude"
        bObj["model"] = "opus"
        let board = try XCTUnwrap(Board(.object(bObj)))
        XCTAssertTrue(BoardModelRules.inheritsBoard(cardAgent: "", boardAgent: board.agent))
        XCTAssertTrue(BoardModelRules.inheritsBoard(cardAgent: "claude", boardAgent: board.agent))
        XCTAssertFalse(BoardModelRules.inheritsBoard(cardAgent: "codex", boardAgent: board.agent))
        XCTAssertEqual(BoardModelRules.inheritedModel(cardAgent: "", board: board), "opus")
        XCTAssertEqual(BoardModelRules.inheritedModel(cardAgent: "claude", board: board), "opus")
        XCTAssertNil(BoardModelRules.inheritedModel(cardAgent: "codex", board: board))

        let catalog = AgentLaunch(
            models: [AgentLaunchModel(id: "opus", label: "Opus"), AgentLaunchModel(id: "sonnet", label: "Sonnet")],
            current: AgentLaunch.Current(model: "sonnet")
        )
        XCTAssertEqual(BoardModelRules.displayName(model: "opus", inheritedModel: "sonnet", inheritLabel: "Board’s", catalog: catalog), "Opus")
        XCTAssertEqual(BoardModelRules.displayName(model: "", inheritedModel: "opus", inheritLabel: "Board’s", catalog: catalog), "Board’s · Opus")
        XCTAssertEqual(BoardModelRules.displayName(model: "", inheritedModel: nil, inheritLabel: "Default", catalog: catalog), "Default")
        XCTAssertEqual(BoardModelRules.defaultRowLabel(inheritedModel: "opus", inheritLabel: "Board’s", catalog: catalog), "Board’s · Opus")
        XCTAssertEqual(BoardModelRules.defaultRowLabel(inheritedModel: nil, inheritLabel: "Default", catalog: catalog), "Default · Sonnet")
    }

    func testBoardModelRoundTripAndLoadModels() async throws {
        let mac = Scripted()
        guard case .object(var b) = Self.board else { return XCTFail() }
        b["agent"] = "codex"
        b["model"] = "gpt-5.5"
        mac.routes["GET /api/boards"] = (200, ["boards": [.object(b)]])
        mac.routes["GET /api/boards/b1"] = (200, ["board": .object(b), "cards": []])
        mac.routes["GET /api/herdr/models?agent=codex"] = (200, [
            "models": [["id": "gpt-5.5", "label": "GPT-5.5"], ["id": "gpt-5.5-mini", "label": "GPT-5.5 Mini"]],
            "current": ["model": "gpt-5.5"],
        ])
        mac.routes["GET /api/herdr/models?agent="] = (200, [
            "models": [["id": "opus", "label": "Opus"]],
            "loading": true,
        ])

        guard case .object(var createdCard) = Self.card("c1", "todo") else { return XCTFail() }
        createdCard["model"] = "gpt-5.5-mini"
        mac.routes["POST /api/boards/b1/cards"] = (200, ["card": .object(createdCard)])
        guard case .object(var clearedCard) = Self.card("c1", "todo") else { return XCTFail() }
        clearedCard["model"] = nil
        mac.routes["PATCH /api/boards/cards/c1"] = (200, ["card": .object(clearedCard)])

        let store = BoardStore(memory: memory())
        let api = BinyAPI(backend: mac)
        store.show(computer: nil, pairing: "mac1")
        await store.refreshList(api: api)
        await store.open("b1", api: api)
        XCTAssertEqual(store.board?.model, "gpt-5.5")

        // Cached per agent.
        let codex = await store.loadModels(agent: "codex", api: api)
        XCTAssertEqual(codex?.models.map(\.id), ["gpt-5.5", "gpt-5.5-mini"])
        _ = await store.loadModels(agent: "codex", api: api)
        XCTAssertEqual(mac.calls.filter { $0 == "GET /api/herdr/models?agent=codex" }.count, 1)

        // Loading responses are returned but not cached.
        let loading = await store.loadModels(agent: "", api: api)
        XCTAssertEqual(loading?.loading, true)
        XCTAssertNil(store.models[""])

        // Card add & edit round-trip `model`.
        try await store.addCard(["title": "Task", "model": "gpt-5.5-mini"], api: api)
        XCTAssertEqual(mac.bodies["POST /api/boards/b1/cards"]?["model"]?.string, "gpt-5.5-mini")
        XCTAssertEqual(store.card("c1")?.model, "gpt-5.5-mini")

        try await store.updateCard("c1", ["model": ""], api: api)
        XCTAssertEqual(mac.bodies["PATCH /api/boards/cards/c1"]?["model"]?.string, "")
        XCTAssertNil(store.card("c1")?.model)

        // Switching computer clears the model cache.
        store.show(computer: "peer2", pairing: "mac2")
        XCTAssertTrue(store.models.isEmpty)
    }
}
