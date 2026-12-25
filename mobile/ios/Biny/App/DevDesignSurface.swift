#if DEBUG
import SwiftUI

/// The chat page with no pairing (BINY_DEV_SCREEN=design): a fixed
/// conversation that is mid-turn, to look over the turn's capsules and
/// the queue. BINY_DEV_QUEUED="a|b": messages already waiting;
/// BINY_DEV_DESIGN_IDLE=1: the reply has ended. BINY_DEV_DESIGN_CITE=1:
/// idle, and the last turn quotes a passage of an earlier answer (a cite).
/// BINY_DEV_DESIGN_FOLD=1: idle, and the last turn has two activity
/// segments with thinking, for the turn's fold-all button (TurnFold).
/// BINY_DEV_DESIGN_LAND=1: idle, and the last reply is unread: a line,
/// nineteen folded tool calls and thinking, then a long answer, which the
/// page opens at (ChatView.landOnAnswer; Been's blank page).
/// BINY_DEV_DESIGN_PERSONAL=1: drawn as Biny's own conversation, whose
/// composer is the pill (+, the field, send) rather than the tools card.
struct DevDesignSurface: View {
    @AppEnvironment private var app
    @State private var model: ThreadModel?

    var body: some View {
        NavigationStack {
            if let model {
                ChatView(model: model)
                    .environment(\.personalChat, ProcessInfo.processInfo.environment["BINY_DEV_DESIGN_PERSONAL"] != nil)
            }
        }
        .onAppear {
            guard model == nil else { return }
            let m = ThreadModel(threadId: "design", app: app)
            let env = ProcessInfo.processInfo.environment
            let cite = env["BINY_DEV_DESIGN_CITE"] != nil
            let fold = env["BINY_DEV_DESIGN_FOLD"] != nil
            let land = env["BINY_DEV_DESIGN_LAND"] != nil
            let generating = env["BINY_DEV_DESIGN_IDLE"] == nil && !cite && !fold && !land
            // BINY_DEV_DESIGN_LONG=N: N earlier exchanges before it, so the
            // lazy stack and its history page are in play.
            let long = Int(env["BINY_DEV_DESIGN_LONG"] ?? "") ?? 0
            let rows = Self.filler(long) + Self.messages(generating: generating) + (cite ? Self.citeTurn : []) + (fold ? Self.foldTurn : []) + (land ? Self.landTurn : [])
            m.devSeed(thread: ChatThread(Self.thread)!, messages: rows.compactMap(ChatMessage.init), generating: generating)
            for q in (ProcessInfo.processInfo.environment["BINY_DEV_QUEUED"] ?? "").split(separator: "|") {
                m.enqueue(text: String(q), files: [])
            }
            // BINY_DEV_DESIGN_TURN=1: a send plays a reply instead of failing.
            m.devTurn = env["BINY_DEV_DESIGN_TURN"] != nil
            if land { app.landOnAnswerThreadId = "design" }
            model = m
            // BINY_DEV_DESIGN_STREAM=1: the running reply keeps streaming
            // words for a minute, as real message_delta events, 50 a second.
            // BINY_DEV_DESIGN_THINK=1: the running reply thinks and calls
            // tools the way DeepSeek streams them: thinking in uneven
            // bursts of a few characters, a tool call, more thinking.
            if generating, env["BINY_DEV_DESIGN_THINK"] != nil {
                Task { @MainActor in await Self.playThinking(m) }
            }
            if generating, env["BINY_DEV_DESIGN_STREAM"] != nil {
                DevMainThreadMeter.start()
                // BINY_DEV_DESIGN_TYPE=1: someone types from 20 s to 40 s in.
                if env["BINY_DEV_DESIGN_TYPE"] != nil {
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(20))
                        print("MAINBUSY typing starts")
                        for _ in 0..<200 {
                            StreamPacer.noteTyping()
                            try? await Task.sleep(for: .milliseconds(100))
                        }
                        print("MAINBUSY typing stops")
                    }
                }
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(2))
                    for n in 1...3000 {
                        let delta: JSONValue = ["type": "text_append", "seq": .number(Double(n)), "partIndex": 3, "text": .string(n % 12 == 0 ? "\n\n" : " word")]
                        m.handle(.local("message_delta", ["messageId": "a1", "threadId": "design", "deltas": [delta]]))
                        try? await Task.sleep(for: .milliseconds(20))
                    }
                }
            }
        }
    }

    private static let thinking = [
        "Searching apparently only covers current data? Let me look at the chats logs directory ~/.config/biny/chats to see the private chat logs. That might be the richest source for reflections and events, and the diary directory too.",
        "There's a diary directory. Let me look. That might be the richest source for reflections and events. Also a \"personal\" directory, which may hold notes from earlier in the year, so list both before reading anything in full.",
        "Only 419KB of log with this person. Let me grep for personal things: family, health, feelings, thoughts, the words that come up when someone is tired or happy, and read the days around them rather than the whole file.",
        "Interesting — this same request has been sent in multiple threads and apparently a letter was already written in a different run. It would be reasonable to write independently but with the same memories, so the two letters agree on the facts.",
    ]

    /// Plays thinking and tool calls into a1 as message_delta events.
    @MainActor private static func playThinking(_ m: ThreadModel) async {
        try? await Task.sleep(for: .seconds(2))
        var seq = 0.0
        var index = 0
        var rng = SystemRandomNumberGenerator()
        func send(_ deltas: [JSONValue]) {
            let stamped: [JSONValue] = deltas.map { d in
                seq += 1
                var o = d.object ?? [:]
                o["seq"] = .number(seq)
                return .object(o)
            }
            m.handle(.local("message_delta", ["messageId": "a1", "threadId": "design", "deltas": .array(stamped)]))
        }
        for round in 0..<40 {
            let text = thinking[round % thinking.count]
            send([["type": "part_add", "part": ["type": "reasoning", "text": "", "state": "streaming"]]])
            let r = index
            index += 1
            var rest = Substring(text)
            while !rest.isEmpty {
                let n = Int.random(in: 2...9, using: &rng)
                send([["type": "text_append", "partIndex": .number(Double(r)), "text": .string(String(rest.prefix(n)))]])
                rest = rest.dropFirst(n)
                try? await Task.sleep(for: .milliseconds(Int.random(in: 15...90, using: &rng)))
            }
            send([["type": "text_done", "partIndex": .number(Double(r))]])
            let call = "dt\(round)"
            send([["type": "part_add", "part": ["type": "tool-Bash", "toolCallId": .string(call), "state": "input-available",
                                                 "input": ["command": "ls ~/.config/biny/chats | head", "description": "List private chat logs"]]]])
            index += 1
            try? await Task.sleep(for: .milliseconds(500))
            send([["type": "tool_output_set", "toolCallId": .string(call), "state": "output-available", "output": "ok"]])
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    private static let thread: JSONValue = [
        "id": "design", "title": "Fix the iOS archive on CI", "isGenerating": true,
    ]

    private static func iso(_ secondsAgo: Double) -> JSONValue {
        .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(-secondsAgo)))
    }

    /// A turn that quotes "iOS deployment target to 17.0" out of a0.
    private static var citeTurn: [JSONValue] {
        let passage = "iOS deployment target to 17.0"
        let a0 = "Three commits touched it. The one that matters raised the iOS deployment target to 17.0 and moved archiving to the macOS 15 runner. The other two only renamed jobs."
        let cite = Cite(quoting: passage, in: a0, messageId: "a0", threadId: "design")!
        let reply = ReplyTo(messageId: "a0", threadId: "design", role: .assistant, excerpt: passage)
        return [
            ["id": "u2", "threadId": "design", "createdAt": iso(40), "metadata": ["replyTo": reply.json, "cite": cite.json],
             "message": ["role": "user", "parts": [["type": "text", "text": "Is that why the archive fails?"]]]],
            ["id": "a2", "threadId": "design", "createdAt": iso(30), "message": ["role": "assistant", "parts": [
                ["type": "text", "text": "Yes. The vendored SQLite framework had no slice for 17.0, so the linker skipped it."],
            ]]],
        ]
    }

    /// Thinking and a Read, the finding; then, in a second reply, a Bash,
    /// an Edit and more thinking, then the answer: two activity segments
    /// across the turn's two replies.
    private static var foldTurn: [JSONValue] {
        [
            ["id": "u3", "threadId": "design", "createdAt": iso(30), "message": ["role": "user", "parts": [
                ["type": "text", "text": "Fix the flaky cache test."],
            ]]],
            ["id": "a3", "threadId": "design", "createdAt": iso(20), "message": ["role": "assistant", "parts": [
                ["type": "reasoning", "text": "The user wants the flaky test fixed; read the test first.", "state": "done"],
                ["type": "tool-Read", "toolCallId": "fr", "state": "output-available",
                 "input": ["file_path": "internal/cache/cache_test.go"], "output": "package cache"],
                ["type": "text", "text": "The test races the janitor. Running it under -race:"],
            ]]],
            // The turn goes on in a second reply: the fold covers both.
            ["id": "a3b", "threadId": "design", "createdAt": iso(15), "message": ["role": "assistant", "parts": [
                ["type": "tool-Bash", "toolCallId": "fb", "state": "output-available",
                 "input": ["command": "go test -race -run TestCache ./internal/cache"], "output": "ok  internal/cache 0.41s"],
                ["type": "tool-Edit", "toolCallId": "fe", "state": "output-available",
                 "input": ["file_path": "internal/cache/cache.go", "old_string": "return c.m[k]", "new_string": "c.mu.Lock()\ndefer c.mu.Unlock()\nreturn c.m[k]"],
                 "output": "ok"],
                ["type": "reasoning", "text": "The retry hid a race on the cache; the lock belongs in Get.", "state": "done"],
                ["type": "text", "text": "Fixed: Get now takes the lock, and the test passes 200 runs in a row."],
            ]]],
        ]
    }

    /// Been's reply: a line, then nineteen tool calls with thinking among
    /// them (one folded segment), then an answer several screens long.
    private static var landTurn: [JSONValue] {
        var parts: [JSONValue] = [["type": "text", "text": "Let me look up this year's figures, then read section 9."]]
        for i in 0..<19 {
            if i % 4 == 3 {
                parts.append(["type": "reasoning", "text": .string("Checking source \(i) against the earlier figure."), "state": "done"])
            }
            parts.append(["type": "tool-WebSearch", "toolCallId": .string("lw\(i)"), "state": "output-available",
                          "input": ["query": .string("municipal bond defaults 2026 query \(i)")], "output": "…"])
        }
        let answer = (0..<14).map { i in
            "## Section \(i)\n\n" + String(repeating: "Paragraph \(i) weighs the public figures against what the article claims, and says which of them still hold. ", count: 4)
        }.joined(separator: "\n\n")
        parts.append(["type": "text", "text": .string("LANDING START. " + answer + "\n\nLANDING END.")])
        return [
            ["id": "u4", "threadId": "design", "createdAt": iso(30), "message": ["role": "user", "parts": [
                ["type": "text", "text": "Are defaults speeding up lately?"],
            ]]],
            ["id": "a4", "threadId": "design", "createdAt": iso(20), "message": ["role": "assistant", "parts": .array(parts)]],
        ]
    }

    private static func filler(_ count: Int) -> [JSONValue] {
        (0..<count).flatMap { i -> [JSONValue] in
            let at = Double(4000 + (count - i) * 60)
            return [
                ["id": .string("fu\(i)"), "threadId": "design", "createdAt": iso(at), "message": ["role": "user", "parts": [
                    ["type": "text", "text": .string("Earlier question \(i): what does the release script do with build numbers?")],
                ]]],
                ["id": .string("fa\(i)"), "threadId": "design", "createdAt": iso(at - 20), "message": ["role": "assistant", "parts": [
                    ["type": "text", "text": .string(String(repeating: "It reads the last build number from App Store Connect and adds one, so two uploads of the same version never collide. ", count: 1 + i % 4))],
                ]]],
            ]
        }
    }

    private static func messages(generating: Bool) -> [JSONValue] {
        let running: JSONValue = generating ? "input-available" : "output-available"
        return [
            ["id": "p0", "threadId": "design", "createdAt": iso(1800), "message": ["role": "user", "parts": [
                ["type": "text", "text": "Why is the TestFlight build from Friday missing in App Store Connect?"],
            ]]],
            ["id": "p1", "threadId": "design", "createdAt": iso(1780), "message": ["role": "assistant", "parts": [
                ["type": "tool-Bash", "toolCallId": "pb", "state": "output-available",
                 "input": ["command": "asc builds list --limit 5"], "output": "…"],
                ["type": "text", "text": "It was processed, then **expired automatically** because a newer build with the same version replaced it on Saturday. Nothing is wrong with the upload itself.\n\nIf you need testers to stay on Friday's build, give the next upload a new version number instead of only a new build number."],
            ]]],
            ["id": "u0", "threadId": "design", "createdAt": iso(900), "message": ["role": "user", "parts": [
                ["type": "text", "text": "What changed in the release workflow last week?"],
            ]]],
            ["id": "a0", "threadId": "design", "createdAt": iso(880), "message": ["role": "assistant", "parts": [
                ["type": "tool-Bash", "toolCallId": "b0", "state": "output-available",
                 "input": ["command": "git log --since=1.week -- .github/workflows/release.yml"], "output": "3 commits"],
                ["type": "text", "text": "Three commits touched it. The one that matters raised the **iOS deployment target to 17.0** and moved archiving to the macOS 15 runner. The other two only renamed jobs."],
            ]]],
            ["id": "u1", "threadId": "design", "createdAt": iso(84), "message": ["role": "user", "parts": [
                ["type": "text", "text": "The archive has failed on CI since then. Find out why, fix it, and run the unit tests."],
            ]]],
            ProcessInfo.processInfo.environment["BINY_DEV_DESIGN_THINK"] != nil
            ? ["id": "a1", "threadId": "design", "createdAt": iso(80), "message": ["role": "assistant", "parts": []]]
            : ["id": "a1", "threadId": "design", "createdAt": iso(80), "message": ["role": "assistant", "parts": [
                ["type": "tool-Bash", "toolCallId": "b1", "state": "output-available",
                 "input": ["command": "gh run view --log-failed | tail -40"], "output": "ld: framework 'SQLite' not found for architecture arm64"],
                ["type": "tool-Read", "toolCallId": "r1", "state": "output-available",
                 "input": ["file_path": "ios-native/project.yml"], "output": "…"],
                ["type": "tool-Edit", "toolCallId": "e1", "state": "output-available",
                 "input": ["file_path": "ios-native/project.yml", "old_string": "FRAMEWORK_SEARCH_PATHS: Carthage/Build", "new_string": "FRAMEWORK_SEARCH_PATHS: Vendor/SQLite"],
                 "output": "ok"],
                ["type": "text", "text": "The vendored SQLite framework still ships only an iOS 15 slice, so the linker skips it once the target is 17. I rebuilt it for distribution and pointed the search path at the new build. Running both test suites now."],
                ["type": "tool-Task", "toolCallId": "t1", "state": running,
                 "input": ["description": "Run BinyTests", "subagent_type": "general-purpose", "prompt": "Run the unit tests and report failures."]],
                ["type": "tool-Task", "toolCallId": "t2", "state": running,
                 "input": ["description": "Run BinyUITests", "subagent_type": "general-purpose", "prompt": "Run the UI tests and report failures."]],
            ]]],
        ]
    }
}
#endif

#if DEBUG
/// Prints, once a second, how long the main run loop was busy and its
/// longest busy stretch: the time a keystroke would wait.
enum DevMainThreadMeter {
    nonisolated(unsafe) static var busySince: CFAbsoluteTime = 0
    nonisolated(unsafe) static var busy: Double = 0
    nonisolated(unsafe) static var longest: Double = 0
    nonisolated(unsafe) static var windowStart: CFAbsoluteTime = 0
    nonisolated(unsafe) static var started = false
    static func start() {
        guard !started else { return }
        started = true
        windowStart = CFAbsoluteTimeGetCurrent()
        busySince = windowStart
        let obs = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { _, act in
            let now = CFAbsoluteTimeGetCurrent()
            if act == .afterWaiting { busySince = now; return }
            let d = now - busySince
            busy += d; longest = max(longest, d)
            if now - windowStart >= 1 {
                print(String(format: "MAINBUSY %.0fms/s longest %.0fms", busy * 1000 / (now - windowStart), longest * 1000))
                busy = 0; longest = 0; windowStart = now
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), obs, .commonModes)
    }
}
#endif
