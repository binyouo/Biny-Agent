#if DEBUG
import SwiftUI

/// The chat list with no pairing (BINY_DEV_SCREEN=threads): a fixed set of
/// chats. BINY_DEV_THREADS_DESIGN=after: the proposal (Later, undo, the
/// system's bottom search bar). BINY_DEV_THREADS_LATER=<id>: that chat is
/// put off until tomorrow 9:00. BINY_DEV_THREADS_TRASH=1|empty|old: a
/// stand-in Mac behind the list that keeps Recently Deleted (three chats,
/// none, or a Biny too old for it), opened on that page.
/// BINY_DEV_THREADS_OPEN=<id>: that chat open, with a conversation;
/// BINY_DEV_CONTEXT=<percent>: with models and its context that full.
struct DevThreadsSurface: View {
    @AppEnvironment private var app
    @State private var ready = false

    var body: some View {
        Group {
            if ready { ThreadsView() } else { Color.clear }
        }
        .onAppear {
            guard !ready else { return }
            // BINY_DEV_THREADS_PERSONAL=1: Biny's home first, the list pushed over it.
            UserDefaults.standard.set(ProcessInfo.processInfo.environment["BINY_DEV_THREADS_PERSONAL"] == "1", forKey: "home.personal")
            UserDefaults.standard.set(LaunchPage.home.rawValue, forKey: LaunchPage.key)
            // BINY_DEV_THREADS_LAYOUT=projects|gtd: that layout instead of Recents.
            UserDefaults.standard.set(ProcessInfo.processInfo.environment["BINY_DEV_THREADS_LAYOUT"] ?? "recents", forKey: "threads.layout")
            let key = MacScope.active("threads.later")
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_LATER"], let day = Calendar.current.date(byAdding: .day, value: 1, to: .now),
               let morning = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: day) {
                UserDefaults.standard.set("\(id)\t\(Int(morning.timeIntervalSince1970))", forKey: key)
            } else {
                UserDefaults.standard.removeObject(forKey: key)
            }
            // BINY_DEV_THREADS_LONG_META=1: a long project name and a long
            // model name, so the title capsule's meta line runs out of room.
            let longMeta = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_LONG_META"] == "1"
            var workspaces = Self.workspaces
            if longMeta { workspaces[0] = ["id": "w1", "name": "WoW-Macros-Forever", "path": "/Users/me/code/wow", "threadCount": 5] }
            // BINY_DEV_THREADS_MANY=1: eight more projects of four chats
            // each, a Projects page several screens long.
            var threads = Self.threads
            if ProcessInfo.processInfo.environment["BINY_DEV_THREADS_MANY"] == "1" {
                for p in 0..<8 {
                    workspaces.append(["id": .string("m\(p)"), "name": .string("project-\(p)"), "path": .string("/Users/me/code/p\(p)"), "threadCount": 4])
                    for i in 0..<4 {
                        threads.append(["id": .string("m\(p)-\(i)"), "title": .string("Chat \(i) in project \(p)"), "workspaceId": .string("m\(p)"),
                                        "updatedAt": Self.iso(Double(400 + p * 10 + i)), "createdAt": Self.iso(Double(430 + p * 10 + i))])
                    }
                }
            }
            app.devSeedThreads(threads.compactMap(ChatThread.init), workspaces: workspaces.compactMap(Workspace.init),
                               labels: Self.labels.compactMap(ThreadLabel.init))
            if longMeta {
                let m: JSONValue = ["providerId": "openai", "providerName": "OpenAI", "id": "gpt-6.2-astra", "name": "GPT-6.2-Astra · Codex",
                                    "capabilities": ["reasoning": true]]
                app.devSeedModels([m].compactMap(ModelInfo.init), selected: "openai:gpt-6.2-astra", effort: "medium")
            }
            // BINY_DEV_THREADS_SPACES=1: the Mac's sidebar has three
            // workspaces (one still empty); BINY_DEV_THREADS_SPACE=<id> is
            // the one picked.
            UserDefaults.standard.set(ProcessInfo.processInfo.environment["BINY_DEV_THREADS_SPACE"] ?? "", forKey: MacScope.active("threads.space"))
            if ProcessInfo.processInfo.environment["BINY_DEV_THREADS_SPACES"] == "1" {
                app.devSeedSettings(["ui": ["sidebarSpaces": [
                    ["id": "s1", "name": "Work", "projects": ["w1", "m0", "m1"]],
                    ["id": "s2", "name": "Side projects", "projects": ["w2", "m2", "m3", "__uncategorized__"]],
                    ["id": "s3", "name": "Writing", "projects": []],
                ]]])
            }
            // BINY_DEV_THREADS_BOTS=1: Biny and two bots of the user's, in a
            // room, over the chats, both groups as the defaults have them;
            // =keep leaves the folds as the last run left them.
            if let bots = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_BOTS"] {
                if bots != "keep" { UserDefaults.standard.removeObject(forKey: BotsSidebar.key) }
                let seed: [JSONValue] = [
                    ["id": "biny", "slug": "biny", "name": "Biny", "isDefault": true, "enabled": true],
                    ["id": "designer", "slug": "designer", "name": "Designer", "color": "#8b5cf6", "enabled": true, "dmThreadId": "c2"],
                    ["id": "pm", "slug": "pm", "name": "Product Manager", "color": "#f59e0b", "enabled": true],
                    ["id": "old", "slug": "old", "name": "Retired", "enabled": false],
                ]
                let room: JSONValue = ["threadId": "c3", "title": "Designer & Product Manager", "mode": "group", "members": [
                    ["botId": "designer", "slug": "designer", "name": "Designer", "color": "#8b5cf6"],
                    ["botId": "pm", "slug": "pm", "name": "Product Manager", "color": "#f59e0b"],
                ]]
                app.bots.devSeed(seed.compactMap(BotProfile.init), rooms: [room].compactMap(BotRoom.init))
            }
            // BINY_DEV_THREADS_HERDR=1: the Mac runs herdr (the bar's Agents button).
            if ProcessInfo.processInfo.environment["BINY_DEV_THREADS_HERDR"] == "1" {
                app.devUseAgents(AgentsModel(backend: FakeHerdrBackend(reachable: true)), snapshot: nil)
            }
            // BINY_DEV_THREADS_UNSEEN="c4,c6": replies that ended while those were closed.
            let unseen = (ProcessInfo.processInfo.environment["BINY_DEV_THREADS_UNSEEN"] ?? "").split(separator: ",").enumerated()
            app.devSeedUnseen(Dictionary(uniqueKeysWithValues: unseen.map { (String($1), Date().addingTimeInterval(-Double($0 + 1) * 240)) }))
            if let trash = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_TRASH"] {
                app.useBackendForTesting(FakeTrashBackend(entries: trash == "empty" || trash == "old" ? [] : Self.deleted, known: Self.threads, old: trash == "old"))
                Task {
                    try? await Task.sleep(for: .milliseconds(300))
                    app.requestedThreadId = PersonalRoute.trash
                }
            }
            // BINY_DEV_THREADS_FILES=1: a stand-in Mac serving the files a reply sent.
            if DevChatFilesFixture.enabled {
                app.useBackendForTesting(FakeChatFilesBackend())
            }
            // BINY_DEV_THREADS_BROWSER_GUIDE: the last turn needed the browser.
            if DevBrowserGuideFixture.enabled {
                app.useBackendForTesting(FakeBrowserGuideBackend())
            }
            // BINY_DEV_LEAD / BINY_DEV_LEGION: lead links and a legion operation from a stand-in server.
            if DevLeadFixture.enabled || DevLegionFixture.enabled, ProcessInfo.processInfo.environment["BINY_DEV_THREADS_TRASH"] == nil {
                app.useBackendForTesting(FakeLeadBackend())
            }
            if DevLeadFixture.opensNewLead {
                let id = app.newDraftThread()
                app.openThreadModel(id)?.startsLead = true
                Task {
                    try? await Task.sleep(for: .milliseconds(300))
                    app.requestedThreadId = id
                }
            }
            // BINY_DEV_THREADS_OPEN=<id>: that chat open beside the list,
            // a conversation long enough to pass under the composer's band.
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_OPEN"],
               var thread = Self.threads.compactMap(ChatThread.init).first(where: { $0.id == id }) {
                // BINY_DEV_THREADS_TITLE: that chat under another title (a
                // long one); BINY_DEV_THREADS_SUBAGENT=1: it has delegated.
                let env = ProcessInfo.processInfo.environment
                if let title = env["BINY_DEV_THREADS_TITLE"], !title.isEmpty { thread.title = title }
                var rows = Self.conversation(id)
                let task: JSONValue = ["id": "sub", "threadId": .string(id), "createdAt": Self.iso(1),
                    "message": ["role": "assistant", "parts": [
                        ["type": "tool-Task", "toolCallId": "t1", "state": "output-available",
                         "input": ["description": "Run BinyTests", "subagent_type": "general-purpose", "prompt": "Run the unit tests."],
                         "output": "All passed."],
                    ]]]
                if env["BINY_DEV_THREADS_SUBAGENT"] == "1", let task = ChatMessage(task) { rows.append(task) }
                app.threadModel(for: id).devSeed(thread: thread, messages: rows, generating: false)
                // BINY_DEV_THREADS_RETITLE=a|b|…: the open chat takes these
                // titles one by one, 1.5s apart, round and round (a title
                // the Mac names while the chat is open; empty: untitled).
                if let titles = env["BINY_DEV_THREADS_RETITLE"]?.components(separatedBy: "|"), !titles.isEmpty {
                    let model = app.threadModel(for: id)
                    Task { @MainActor in
                        var i = 0
                        while true {
                            try? await Task.sleep(for: .milliseconds(1500))
                            model.applyTitle(titles[i % titles.count])
                            i += 1
                        }
                    }
                }
                // BINY_DEV_CONTEXT=<percent>: models to pick from (Opus,
                // thinking high) and the context that full, for the tools row.
                if let fill = env["BINY_DEV_CONTEXT"].flatMap(Double.init) {
                    var models: [JSONValue] = [
                        ["providerId": "anthropic", "providerName": "Anthropic", "id": "claude-opus-5-5", "name": "Claude Opus 5.5",
                         "capabilities": ["reasoning": true, "vision": true, "reasoningLevels": ["low", "medium", "high", "xhigh", "max"]]],
                        ["providerId": "openai", "providerName": "OpenAI", "id": "gpt-5.5", "name": "GPT-5.5",
                         "capabilities": ["reasoning": true, "vision": true]],
                    ]
                    // BINY_DEV_MODELS_ROUTER=1: a router's (Magpie's) models
                    // too, long names and two of one name, and
                    // BINY_DEV_MODEL=<providerId:id> the one in use (X: @iamforu_).
                    if env["BINY_DEV_MODELS_ROUTER"] == "1" {
                        for (id, name) in [("siliconflow/deepseek-ai/DeepSeek-V3.2-Exp", "deepseek-ai/DeepSeek-V3.2-Exp · SiliconFlow"),
                                           ("openrouter/anthropic/claude-sonnet-4.5", "anthropic/claude-sonnet-4.5"),
                                           ("deepseek/deepseek-v4-flash", "DeepSeek V4 Flash · DeepSeek"),
                                           ("siliconflow/deepseek-v4-flash", "DeepSeek V4 Flash · SiliconFlow (Pro, long context)"),
                                           ("moonshot/kimi-k2.6", "Kimi K2.6"), ("openrouter/kimi-k2.6", "Kimi K2.6"),
                                           ("auto/gemini-4-neon", "Gemini 4 Neon · routing group"),
                                           ("auto/gpt-6.3-astra", "GPT-6.3 Astra · routing group")] {
                            models.append(["providerId": "magpie", "providerName": "Magpie", "id": .string(id), "name": .string(name),
                                           "capabilities": ["reasoning": true, "vision": true]])
                        }
                    }
                    app.devSeedModels(models.compactMap(ModelInfo.init), selected: env["BINY_DEV_MODEL"] ?? "anthropic:claude-opus-5-5", effort: "high")
                    app.threadModel(for: id).contextUsage = ContextUsage(percent: fill, totalTokens: Int(fill * 2000), contextWindow: 200_000)
                }
                // BINY_DEV_THREADS_UNDER=<id>: that chat opened first, and
                // this one pushed over it (a thread link followed).
                let under = env["BINY_DEV_THREADS_UNDER"].flatMap { u in Self.threads.compactMap(ChatThread.init).first { $0.id == u } }
                if let under { app.threadModel(for: under.id).devSeed(thread: under, messages: Self.conversation(under.id), generating: false) }
                Task {
                    try? await Task.sleep(for: .milliseconds(300))
                    if let under {
                        app.requestedThreadId = under.id
                        try? await Task.sleep(for: .milliseconds(1200))
                        app.requestedPush = true
                    }
                    app.requestedThreadId = id
                }
            }
            ready = true
        }
    }

    /// BINY_DEV_THREADS_OPEN's conversation: eight exchanges.
    /// BINY_DEV_THREADS_CODE=text: the last reply ends in a ```text block of
    /// long Chinese paragraphs (a report to paste on), not a shell command.
    private static func conversation(_ threadId: String) -> [ChatMessage] {
        let textFence = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_CODE"] == "text"
        // BINY_DEV_THREADS_CODE=typed: the last exchange is code typed into
        // the message (a fence and inline code) and a reply with a short
        // unlabeled fence (Discord: humorce).
        let typed = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_CODE"] == "typed"
        // BINY_DEV_THREADS_CODE=crlf: the last exchanges carry unlabeled
        // fences with `<id>` in them, typed on Windows (CRLF line ends) and
        // on a Mac (Discord: Taichi94).
        let crlf = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_CODE"] == "crlf"
        // BINY_DEV_THREADS_TALL=<lines>: the last message sent is that many
        // numbered lines (a terminal's output pasted in), one tall bubble;
        // BINY_DEV_THREADS_TALL_REPLY=1: the last reply is that paragraph.
        let tallLines = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_TALL"].flatMap(Int.init) ?? 0
        let tall = (1...max(1, tallLines)).map { "\($0). 每次开机检查启动顺序，没人连 SSH，GPU 没有程序在跑，CPU 也闲" }.joined(separator: "\n")
        let tallReply = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_TALL_REPLY"] == "1"
        let report = (1...6).map { n in "第\(n)段：" + String(repeating: "这次运行脚本时，工具参数在流式接收阶段持续了将近十五分钟，参数里反复出现同一个词，最后连接被中断并由收尾流程标记为错误。", count: n == 3 ? 9 : 2) }
            .joined(separator: "\n\n")
        let rows: [JSONValue] = (0..<8).flatMap { i -> [JSONValue] in
            let at = iso(Double(8 - i) * 5)
            return [
                ["id": .string("u\(i)"), "threadId": .string(threadId), "createdAt": at, "message": ["role": "user", "parts": [
                    ["type": "text", "text": .string(i == 7 && tallLines > 0 && !tallReply ? tall
                        : i == 7 && crlf ? "Sent from Windows:\r\n```\r\nGET /api/threads/<id>\r\nDELETE /api/messages/<id>\r\n```"
                        : i == 6 && crlf ? "Sent from a Mac:\n```\nPOST /api/threads/<id>/messages\n```"
                        : i == 7 && typed ? "```\nhello world!\n```\n`hello world!`\nWhat is these?"
                        : i % 2 == 0 ? "Why did the archive fail on CI this morning?" : "Can you retry it with the cache cleared?")],
                ]]],
                ["id": .string("a\(i)"), "threadId": .string(threadId), "createdAt": at, "message": ["role": "assistant", "parts": [
                    ["type": "text", "text": .string(i == 7 && tallLines > 0 && tallReply ? tall
                        : i == 7 && crlf
                        ? "```\r\nDELETE /api/runs/<id>\r\n```\r\n\r\n| Run | State |\r\n| --- | --- |\r\n| <id> | finished |\r\n\r\nThe reply, CRLF:\r\n\r\n```\r\nPUT /api/threads/<id>\r\n```\r\n\r\nThe reply, LF:\n\n```\nPATCH /api/threads/<id>\n```"
                        : i == 7 && typed
                        ? "Those are Markdown code formatting~\n\nThe triple backticks make a **code block**:\n\n```\nhello world!\n```\n\nThe single backticks make **inline code**, like this: `hello world!`"
                        : String(repeating: "The vendored SQLite framework had no slice for the new deployment target, so the linker skipped it and the archive step stopped there. ", count: 1 + i % 3)
                        + (i == 7 && textFence ? "\n\n下面这段可以直接发给作者：\n\n```text\n\(report)\n```\n" : "")
                        + (i == 7 && !textFence ? "\n\nRebuild it for both slices, with `xcodebuild`:\n\n```sh\nxcodebuild -create-xcframework \\\n  -framework build/ios/SQLite.framework \\\n  -framework build/sim/SQLite.framework \\\n  -output Vendor/SQLite.xcframework\n```\n" : ""))],
                ]]],
            ]
        }
        let files = DevChatFilesFixture.enabled ? [DevChatFilesFixture.reply(threadId: threadId, at: iso(1))] : []
        let guide = DevBrowserGuideFixture.enabled ? DevBrowserGuideFixture.turn(threadId: threadId, at: iso(1)) : []
        return (rows + files + guide).compactMap(ChatMessage.init)
    }

    /// Recently Deleted's fixture: (thread, days since it was deleted).
    private static var deleted: [(JSONValue, Double)] {
        func t(_ id: String, _ title: String, _ ws: String?) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "title": .string(title), "updatedAt": iso(60 * 24 * 40), "createdAt": iso(60 * 24 * 41)]
            if let ws { o["workspaceId"] = .string(ws) }
            return .object(o)
        }
        return [
            (t("d1", "Draft the onboarding email", "w2"), 0.02),
            (t("d2", "Why the relay drops on hotel Wi-Fi", "w1"), 3.4),
            (t("d3", "Gift ideas for Mom", nil), 29.3),
        ]
    }

    private static func iso(_ minutesAgo: Double) -> JSONValue {
        .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60)))
    }

    private static let workspaces: [JSONValue] = [
        ["id": "w1", "name": "biny", "path": "/Users/me/code/biny", "threadCount": 5,
         "additionalPaths": "[\"/Users/me/code/biny-server\",\"/Users/me/code/design-tokens\"]"],
        ["id": "w2", "name": "website", "path": "/Users/me/code/website", "threadCount": 2],
    ]

    private static let labels: [JSONValue] = [
        ["id": "l1", "name": "Work", "color": "#3b82f6", "sortOrder": 0],
        ["id": "l2", "name": "Personal", "color": "#22c55e", "sortOrder": 1],
    ]

    private static var threads: [JSONValue] {
        func t(_ id: String, _ title: String, _ ws: String?, _ ago: Double, generating: Bool = false, fav: Bool = false,
               status: String? = nil, labels: [String] = []) -> JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "title": .string(title), "updatedAt": iso(ago), "createdAt": iso(ago + 30),
                                          "isGenerating": .bool(generating), "isFavorited": .bool(fav)]
            if let ws { o["workspaceId"] = .string(ws) }
            var meta: [String: JSONValue] = [:]
            if let status { meta["gtdStatus"] = .string(status) }
            if !labels.isEmpty { meta["labelIds"] = .array(labels.map { .string($0) }) }
            // BINY_DEV_THREADS_GROUPS=1: two thread groups made on the Mac.
            if ProcessInfo.processInfo.environment["BINY_DEV_THREADS_GROUPS"] == "1",
               let g = ["c2": "Release 1.70", "c6": "Release 1.70", "c4": "Travel", "c9": "Travel"][id] {
                meta["threadGroup"] = ["id": .string(g), "name": .string(g)]
            }
            if !meta.isEmpty { o["metadata"] = .object(meta) }
            return .object(o)
        }
        return [
            t("c1", "Fix the iOS archive on CI", "w1", 1, generating: true, status: "in_progress", labels: ["l1"]),
            t("c2", "Why is Friday's TestFlight build missing", "w1", 18, status: "todo", labels: ["l1"]),
            t("c3", "Landing page hero copy", "w2", 52, fav: true, status: "todo"),
            t("c4", "Weekend trip to Hakone", nil, 95, labels: ["l2"]),
            t("c5", "Settings redesign review", "w1", 160, status: "done"),
            t("c6", "Flaky UI tests on the Mac mini", "w1", 300, status: "in_progress"),
            t("c7", "Pricing table for the docs", "w2", 60 * 26),
            t("c8", "Read aloud voices compared", "w1", 60 * 50, status: "archived"),
            t("c9", "Tax receipts for October", nil, 60 * 74, labels: ["l2"]),
        ]
    }
}

/// Recently Deleted on a stand-in Mac: deleting a chat moves it there, and
/// it comes back out or goes for good as the real routes answer.
final class FakeTrashBackend: Backend, @unchecked Sendable {
    private let old: Bool
    /// The list's chats, to put in Recently Deleted as they were.
    private let known: [JSONValue]
    private let lock = NSLock()
    /// Newest deleted first.
    private var trash: [(thread: JSONValue, deletedAt: Date)]

    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    init(entries: [(JSONValue, Double)], known: [JSONValue], old: Bool) {
        self.old = old
        self.known = known
        trash = entries.map { ($0.0, Date().addingTimeInterval(-$0.1 * 86_400)) }
    }

    private static func ok(_ json: JSONValue? = nil) -> HTTPResponse {
        HTTPResponse(status: json == nil ? 204 : 200, headers: [:], body: json?.encoded() ?? Data())
    }

    private static func error(_ status: Int, _ message: String) -> HTTPResponse {
        HTTPResponse(status: status, headers: [:], body: JSONValue.object(["error": .string(message)]).encoded())
    }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        try await Task.sleep(for: .milliseconds(250))
        let parts = path.split(separator: "?")[0].split(separator: "/").map(String.init)
        let route = parts.joined(separator: "/")
        let id = parts.count > 3 ? parts[3] : (parts.count == 3 ? parts[2] : "")
        return lock.withLock {
            let iso = ISO8601DateFormatter()
            let at = trash.firstIndex { $0.thread["id"]?.string == id }
            if old, route.hasPrefix("api/trash") { return Self.error(404, "Not found") }
            switch (method, route) {
            case ("GET", "api/trash/threads"):
                return Self.ok(.object(["threads": .array(trash.map { e in
                    .object(["id": e.thread["id"] ?? .null, "title": e.thread["title"] ?? .null,
                             "deletedAt": .string(iso.string(from: e.deletedAt)),
                             "expiresAt": .string(iso.string(from: e.deletedAt.addingTimeInterval(DeletedThread.keptFor))),
                             "messageCount": 12])
                })]))
            case ("POST", "api/trash/threads/\(id)/restore"):
                guard let at else { return Self.error(404, "Not in Recently Deleted") }
                return Self.ok(.object(["thread": trash.remove(at: at).thread]))
            case ("DELETE", "api/trash/threads/\(id)"):
                guard let at else { return Self.error(404, "Not in Recently Deleted") }
                trash.remove(at: at)
                return Self.ok()
            case ("DELETE", "api/threads/\(id)"):
                if !old, let t = known.first(where: { $0["id"]?.string == id }) {
                    if let at { trash.remove(at: at) }
                    trash.insert((t, .now), at: 0)
                }
                return Self.ok()
            default:
                return Self.error(404, "Not found")
            }
        }
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }

    func shutdown() async {}
}
#endif
