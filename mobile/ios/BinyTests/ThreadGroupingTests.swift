import XCTest
import Observation
@testable import Biny

/// A star pins a thread to the top of its own project; "No project" stays newest first.
final class ThreadGroupingTests: XCTestCase {
    private func thread(_ id: String, day: Int, ws: String?, fav: Bool = false) -> ChatThread {
        var json: [String: JSONValue] = [
            "id": .string(id),
            "updatedAt": .string(String(format: "2026-01-%02dT00:00:00Z", day)),
            "isFavorited": .bool(fav),
        ]
        if let ws { json["workspaceId"] = .string(ws) }
        return ChatThread(.object(json))!
    }

    func testFavoritesLeadTheirProjectOnly() {
        let ws = Workspace(.object(["id": "p", "name": "Proj"]))!
        let threads = [
            thread("a", day: 5, ws: "p"),
            thread("b", day: 1, ws: "p", fav: true),
            thread("c", day: 4, ws: "p"),
            thread("d", day: 3, ws: "p", fav: true),
            thread("x", day: 2, ws: nil, fav: true),
            thread("y", day: 6, ws: nil),
        ]
        let groups = ThreadGrouping.groups(threads: threads, workspaces: [ws])
        XCTAssertEqual(groups.map(\.id), ["p", ThreadGrouping.uncategorized])
        XCTAssertEqual(groups[0].threads.map(\.id), ["d", "b", "a", "c"])
        XCTAssertEqual(groups[1].threads.map(\.id), ["y", "x"])
    }

    /// Project chats default to recent activity even when a saved drag order exists;
    /// manual mode applies the Mac's dragged order (Discord: zyd147_79408, 不想睡觉).
    func testMacDraggedOrderWithinAProject() {
        let ws = Workspace(.object(["id": "p", "name": "Proj"]))!
        let threads = [
            thread("a", day: 5, ws: "p"),
            thread("b", day: 4, ws: "p"),
            thread("c", day: 3, ws: "p"),
            thread("n", day: 9, ws: "p"),
        ]
        let recent = ThreadGrouping.groups(threads: threads, workspaces: [ws], threadOrder: ["p": ["c", "a", "b"]])
        XCTAssertEqual(recent[0].threads.map(\.id), ["n", "a", "b", "c"])

        let manual = ThreadGrouping.groups(threads: threads, workspaces: [ws], threadOrder: ["p": ["c", "a", "b"]], threadSort: .manual)
        XCTAssertEqual(manual[0].threads.map(\.id), ["n", "c", "a", "b"])

        let parsedDefault = AppSettings(.object(["ui": .object(["projectThreadOrder": .object(["p": .array([.string("c")])])])]))
        XCTAssertEqual(parsedDefault.projectThreadOrder, ["p": ["c"]])
        XCTAssertEqual(parsedDefault.projectThreadSort, .recent)

        let parsedManual = AppSettings(.object(["ui": .object(["projectThreadSort": .string("manual")])]))
        XCTAssertEqual(parsedManual.projectThreadSort, .manual)
    }

    /// X (@iamforu_): Projects and GTD sort by Pinned (favorites first)
    /// or Recent (newest first, favorites or not).
    func testPinnedAndRecentSorts() {
        let ws = Workspace(.object(["id": "p", "name": "Proj"]))!
        let threads = [
            thread("a", day: 5, ws: "p"),
            thread("b", day: 1, ws: "p", fav: true),
            thread("c", day: 4, ws: "p"),
            thread("x", day: 2, ws: nil, fav: true),
            thread("y", day: 6, ws: nil),
        ]
        let pinned = ThreadGrouping.groups(threads: threads, workspaces: [ws], sort: .pinned)
        XCTAssertEqual(pinned[0].threads.map(\.id), ["b", "a", "c"])
        XCTAssertEqual(pinned[1].threads.map(\.id), ["x", "y"])
        let recent = ThreadGrouping.groups(threads: threads, workspaces: [ws], sort: .recent)
        XCTAssertEqual(recent[0].threads.map(\.id), ["a", "c", "b"])
        XCTAssertEqual(recent[1].threads.map(\.id), ["y", "x"])

        let inbox = ThreadGrouping.gtdSections(threads: threads, labels: [], sort: .recent)
            .first { $0.id == "status-inbox" }?.threads.map(\.id)
        XCTAssertEqual(inbox, ["y", "a", "c", "x", "b"])
        let inboxPinned = ThreadGrouping.gtdSections(threads: threads, labels: [], sort: .pinned)
            .first { $0.id == "status-inbox" }?.threads.map(\.id)
        XCTAssertEqual(inboxPinned, ["x", "b", "y", "a", "c"])

        XCTAssertEqual(ChatListSort.projects(raw: nil, mac: .recent), .pinned)
        XCTAssertEqual(ChatListSort.projects(raw: "recent", mac: .recent), .recent)
        XCTAssertEqual(ChatListSort.projects(raw: "recent", mac: .manual), .manual)
        XCTAssertEqual(ChatListSort.gtd(raw: nil), .recent)
        XCTAssertEqual(ChatListSort.gtd(raw: "pinned"), .pinned)
    }

    func testLeadChildNotificationSettingsDefaultOn() {
        let unset = AppSettings(.object(["ui": .object([:])]))
        XCTAssertTrue(unset.muteLeadChildNotifications)
        XCTAssertTrue(unset.notifyLeadChildNeedsYou)
        let off = AppSettings(.object(["ui": .object([
            "muteLeadChildNotifications": .bool(false),
            "notifyLeadChildNeedsYou": .bool(false),
        ])]))
        XCTAssertFalse(off.muteLeadChildNotifications)
        XCTAssertFalse(off.notifyLeadChildNeedsYou)
    }

    @MainActor
    func testLiveEventsPromoteUpdatedThread() {
        let app = AppModel()
        app.seedThreadsForTesting([
            thread("a", day: 5, ws: "p"),
            thread("b", day: 4, ws: "p"),
            thread("c", day: 3, ws: "p"),
        ])
        // Reset sync must not bump c.
        app.handleForTesting(ThreadEvent(.object([
            "type": .string("thread_generating"),
            "timestamp": .string("2026-01-06T00:00:00Z"),
            "data": .object(["id": .string("c"), "isGenerating": .bool(true), "reason": .string("reset")]),
        ]))!)
        XCTAssertEqual(app.threads.map(\.id), ["a", "b", "c"])

        // Live generation start promotes c to top.
        app.handleForTesting(ThreadEvent(.object([
            "type": .string("thread_generating"),
            "timestamp": .string("2026-01-07T00:00:00Z"),
            "data": .object(["id": .string("c"), "isGenerating": .bool(true)]),
        ]))!)
        XCTAssertEqual(app.threads.map(\.id), ["c", "a", "b"])

        // Message update promotes b to top; subagent messages do not.
        app.handleForTesting(ThreadEvent(.object([
            "type": .string("message_added"),
            "timestamp": .string("2026-01-08T00:00:00Z"),
            "data": .object(["threadId": .string("b"), "parentToolCallId": .string("tc1"), "updatedAt": .string("2026-01-08T00:00:00Z")]),
        ]))!)
        XCTAssertEqual(app.threads.map(\.id), ["c", "a", "b"])

        app.handleForTesting(ThreadEvent(.object([
            "type": .string("message_added"),
            "timestamp": .string("2026-01-09T00:00:00Z"),
            "data": .object(["threadId": .string("b"), "updatedAt": .string("2026-01-09T00:00:00Z")]),
        ]))!)
        XCTAssertEqual(app.threads.map(\.id), ["b", "c", "a"])
    }

    /// A reply's message updates, with the chat already on top, leave the
    /// list alone: each write re-ran every view reading it (postmortem 372).
    @MainActor
    func testMessageUpdatesInPlaceAreHeldBack() {
        let app = AppModel()
        app.seedThreadsForTesting([thread("a", day: 5, ws: "p"), thread("b", day: 4, ws: "p")])
        func update(_ id: String, _ at: String, type: String = "message_updated") {
            app.handleForTesting(ThreadEvent(.object([
                "type": .string(type),
                "timestamp": .string(at),
                "data": .object(["threadId": .string(id), "updatedAt": .string(at)]),
            ]))!)
        }
        let start = app.threads[0].updatedAt
        final class Flag: @unchecked Sendable { var on = false }
        let wrote = Flag()
        withObservationTracking { _ = app.threads } onChange: { wrote.on = true }
        for s in 1...9 { update("a", "2026-01-05T00:00:0\(s)Z") }
        XCTAssertFalse(wrote.on)
        XCTAssertEqual(app.threads[0].updatedAt, start)
        XCTAssertEqual(app.latestActivity(app.threads[0]), Date.fromISO("2026-01-05T00:00:09Z"))

        // A chat that moves up is written at once.
        update("b", "2026-01-05T00:00:10Z")
        XCTAssertTrue(wrote.on)
        XCTAssertEqual(app.threads.map(\.id), ["b", "a"])
        // The held-back time is not lost: the end of the turn writes it.
        update("a", "2026-01-05T00:00:11Z", type: "generation_completed")
        XCTAssertEqual(app.threads.map(\.id), ["a", "b"])
        XCTAssertEqual(app.threads[0].updatedAt, Date.fromISO("2026-01-05T00:00:11Z"))
    }
    func testPendingFavoriteStateDecides() {
        let threads = [thread("a", day: 2, ws: "p"), thread("b", day: 1, ws: "p")]
        XCTAssertEqual(ThreadGrouping.projectOrdered(threads, isFavorited: { $0.id == "b" }).map(\.id), ["b", "a"])
    }

    func testGroupsFoldToTheFirstFive() {
        let threads = (1...8).map { thread("t\($0)", day: 10 - $0, ws: "p") }
        let folded = ThreadGrouping.folded(threads, revealed: false, openId: nil)
        XCTAssertEqual(folded.shown.map(\.id), ["t1", "t2", "t3", "t4", "t5"])
        XCTAssertEqual(folded.hidden, 3)

        let open = ThreadGrouping.folded(threads, revealed: false, openId: "t7")
        XCTAssertEqual(open.shown.map(\.id), ["t1", "t2", "t3", "t4", "t5", "t7"])
        XCTAssertEqual(open.hidden, 2)

        let all = ThreadGrouping.folded(threads, revealed: true, openId: nil)
        XCTAssertEqual(all.shown.count, 8)
        XCTAssertEqual(all.hidden, 3)

        let short = ThreadGrouping.folded(Array(threads.prefix(5)), revealed: false, openId: nil)
        XCTAssertEqual(short.shown.count, 5)
        XCTAssertNil(short.hidden)
    }

    private func gtd(_ id: String, day: Int, status: String? = nil, labels: [String] = [], fav: Bool = false,
                     pinned: Double? = nil) -> ChatThread {
        var meta: [String: JSONValue] = [:]
        if let status { meta["gtdStatus"] = .string(status) }
        if !labels.isEmpty { meta["labelIds"] = .array(labels.map { .string($0) }) }
        var json: [String: JSONValue] = [
            "id": .string(id),
            "updatedAt": .string(String(format: "2026-01-%02dT00:00:00Z", day)),
            "isFavorited": .bool(fav),
            "metadata": .object(meta),
        ]
        if let pinned { json["isFavoritePinned"] = .bool(true); json["favoritePinnedOrder"] = .number(pinned) }
        return ChatThread(.object(json))!
    }

    /// As the desktop GTD sidebar: Favorites (pinned by order, then newest),
    /// non-empty statuses in their order (unset = Inbox), then every label.
    func testGTDSectionsMirrorTheDesktopSidebar() {
        let threads = [
            gtd("a", day: 1),
            gtd("b", day: 5, status: "done", labels: ["l1"]),
            gtd("c", day: 3, status: "todo", fav: true),
            gtd("d", day: 2, status: "todo", labels: ["l1", "gone"], fav: true, pinned: 1),
            gtd("e", day: 4, fav: true, pinned: 2),
        ]
        let labels = [ThreadLabel(.object(["id": "l2", "name": "Two", "color": "#00ff00", "sortOrder": 2]))!,
                      ThreadLabel(.object(["id": "l1", "name": "One", "color": "#ff0000", "sortOrder": 1]))!]
        let s = ThreadGrouping.gtdSections(threads: threads, labels: labels)
        XCTAssertEqual(s.map(\.id), ["favorites", "status-inbox", "status-todo", "status-done", "label-l1", "label-l2"])
        XCTAssertEqual(s[0].threads.map(\.id), ["e", "d", "c"])
        XCTAssertEqual(s[1].threads.map(\.id), ["e", "a"])
        XCTAssertEqual(s[2].threads.map(\.id), ["c", "d"])
        XCTAssertEqual(s[4].threads.map(\.id), ["b", "d"])
        XCTAssertTrue(s[5].threads.isEmpty)
        XCTAssertEqual(ThreadsView.labelColor("#ff0000") != nil, true)
    }

    /// A project's chat filters narrow together and survive a round trip in
    /// the desktop's bits (Discord: Been).
    func testProjectChatFilter() {
        let renamed = ChatThread(.object(["id": "r", "metadata": .object(["titleByUser": .bool(true)])]))!
        let plain = thread("p", day: 1, ws: "p")
        XCTAssertTrue(renamed.titleByUser)
        XCTAssertFalse(plain.titleByUser)
        let f: ProjectChatFilter = [.unrenamed, .unread]
        XCTAssertFalse(f.matches(renamed, waiting: false, unread: true))
        XCTAssertFalse(f.matches(plain, waiting: false, unread: false))
        XCTAssertTrue(f.matches(plain, waiting: false, unread: true))
        XCTAssertFalse(ProjectChatFilter.waiting.matches(plain, waiting: false, unread: true))
        XCTAssertTrue(ProjectChatFilter.waiting.matches(plain, waiting: true, unread: false))
        let raw = ProjectChatFilter.encode(["a": f, "b": []])
        XCTAssertEqual(ProjectChatFilter.decode(raw), ["a": f])
        XCTAssertEqual(ProjectChatFilter.decode(#"{"x":2,"y":0}"#), ["x": .waiting])
        XCTAssertEqual(ProjectChatFilter.encode([:]), "")
    }

    /// A card shown in full stays so when you come back from a chat within
    /// a minute; later it folds back (Discord: Been).
    func testRevealHold() {
        let t0 = Date(timeIntervalSince1970: 1_000)
        XCTAssertTrue(ThreadGrouping.keepsRevealed(coveredAt: nil, now: t0))
        XCTAssertTrue(ThreadGrouping.keepsRevealed(coveredAt: t0, now: t0.addingTimeInterval(45)))
        XCTAssertFalse(ThreadGrouping.keepsRevealed(coveredAt: t0, now: t0.addingTimeInterval(61)))
    }

    func testLeadNestingAndLiveInProgressGTD() {
        func makeThread(_ id: String, day: Int, status: String? = nil, generating: Bool = false, leadParentId: String? = nil) -> ChatThread {
            var meta: [String: JSONValue] = [:]
            if let status { meta["gtdStatus"] = .string(status) }
            if let leadParentId { meta["leadParentId"] = .string(leadParentId) }
            let json: [String: JSONValue] = [
                "id": .string(id),
                "updatedAt": .string(String(format: "2026-01-%02dT00:00:00Z", day)),
                "isGenerating": .bool(generating),
                "metadata": .object(meta),
            ]
            return ChatThread(.object(json))!
        }

        let threads = [
            makeThread("run", day: 6, generating: true),
            makeThread("k1", day: 5, leadParentId: "lead"),
            makeThread("kTodo", day: 4, status: "todo", leadParentId: "lead"),
            makeThread("lead", day: 3),
            makeThread("idle", day: 1),
        ]
        let sections = ThreadGrouping.gtdSections(threads: threads, labels: [], activeLeadIds: ["lead"])
        XCTAssertEqual(sections.map(\.id), ["status-inbox", "status-todo", "status-in_progress"])
        XCTAssertEqual(sections[0].threads.map(\.id), ["idle"])
        XCTAssertEqual(sections[1].threads.map(\.id), ["kTodo"])
        let inProgNested = ThreadGrouping.nested(sections[2].threads)
        XCTAssertEqual(inProgNested.map { "\($0.thread.id):\($0.depth)" }, ["run:0", "lead:0", "k1:1"])
    }

    func testActiveSubagentKeepsInboxThreadInProgressAndRespectsPersistedStatus() {
        func makeThread(_ id: String, day: Int, status: String? = nil, leadParentId: String? = nil) -> ChatThread {
            var meta: [String: JSONValue] = [:]
            if let status { meta["gtdStatus"] = .string(status) }
            if let leadParentId { meta["leadParentId"] = .string(leadParentId) }
            return ChatThread(.object([
                "id": .string(id),
                "updatedAt": .string(String(format: "2026-01-%02dT00:00:00Z", day)),
                "isGenerating": .bool(false),
                "metadata": .object(meta),
            ]))!
        }

        let threads = [
            makeThread("sub", day: 5),
            makeThread("subDone", day: 4, status: "done"),
            makeThread("kidOfSub", day: 3, leadParentId: "sub"),
            makeThread("idle", day: 1),
        ]
        let sections = ThreadGrouping.gtdSections(threads: threads, labels: [], subagentWorkingIds: ["sub", "subDone"])
        XCTAssertEqual(sections.map(\.id), ["status-inbox", "status-in_progress", "status-done"])
        XCTAssertEqual(sections[0].threads.map(\.id), ["idle"])
        XCTAssertEqual(sections[1].threads.map(\.id), ["sub", "kidOfSub"])
        XCTAssertEqual(sections[2].threads.map(\.id), ["subDone"])
    }

    func testFoldLeads() {
        func make(_ id: String, day: Int, parent: String? = nil) -> ChatThread {
            var meta: [String: JSONValue] = [:]
            if let parent { meta["leadParentId"] = .string(parent) }
            return ChatThread(.object([
                "id": .string(id),
                "updatedAt": .string(String(format: "2026-01-%02dT00:00:00Z", day)),
                "metadata": .object(meta),
            ]))!
        }
        let nested = ThreadGrouping.nested([
            make("lead", day: 9), make("k1", day: 8, parent: "lead"), make("sub", day: 7, parent: "k1"),
            make("k2", day: 6, parent: "lead"), make("other", day: 5),
        ])
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: nested.map { ($0.thread.id, $0.kids) }),
                       ["lead": 2, "k1": 1, "sub": 0, "k2": 0, "other": 0])
        func ids(_ folded: (String) -> Bool, open: String? = nil) -> [String] {
            ThreadGrouping.foldLeads(nested, isFolded: folded, openId: open).map(\.thread.id)
        }
        XCTAssertEqual(ids { _ in true }, ["lead", "other"])
        XCTAssertEqual(ids { _ in false }, ["lead", "k1", "sub", "k2", "other"])
        XCTAssertEqual(ids { $0 == "k1" }, ["lead", "k1", "k2", "other"])
        // The open chat and the Leads above it stay in sight.
        XCTAssertEqual(ids({ _ in true }, open: "sub"), ["lead", "k1", "sub", "other"])
        XCTAssertEqual(ids({ _ in true }, open: "k2"), ["lead", "k2", "other"])
    }
}
