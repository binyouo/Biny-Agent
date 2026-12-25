import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The messenger layout a bot room and a bot DM draw in (BotIMStream): who
/// wrote each bubble, which bubbles group, and where a time goes.
@MainActor
final class BotIMStreamTests: XCTestCase {
    /// A message `second` seconds past 15:00 on 2026-12-21 (or past `hour`),
    /// in the reader's own timezone so the day boundaries the layout reads
    /// hold.
    private func message(
        _ id: String,
        _ second: Double,
        role: String = "assistant",
        botId: String? = nil,
        botName: String? = nil,
        text: String = "hello",
        day: Int = 21,
        hour: Int = 15,
        parts: [JSONValue]? = nil,
        extra: [String: JSONValue] = [:]
    ) -> ChatMessage {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone.current
        var comps = DateComponents()
        comps.year = 2026
        comps.month = 12
        comps.day = day
        comps.hour = hour
        comps.minute = 0
        comps.second = Int(second)
        let at = cal.date(from: comps)!
        var meta: [String: JSONValue] = [:]
        if let botId { meta["botAuthor"] = ["botId": .string(botId), "slug": .string(botId), "name": .string(botName ?? botId)] }
        meta.merge(extra) { _, new in new }
        let payload: [String: JSONValue] = [
            "id": .string(id),
            "threadId": .string("th_room"),
            "message": [
                "role": .string(role),
                "parts": .array(parts ?? [["type": "text", "text": .string(text)]]),
            ],
            "metadata": .object(meta),
            "createdAt": .string(ISO8601DateFormatter().string(from: at)),
        ]
        return ChatMessage(.object(payload))!
    }

    private func text(_ s: String) -> [String: JSONValue] { ["type": "text", "text": .string(s)] }

    /// One of the JSON fixtures below, parsed.
    private func json(_ text: String) -> JSONValue { JSONValue.parse(text)! }

    /// The main conversation is Biny's DM, drawn as this transcript, which
    /// never draws tool output — where `biny herdr new|send|card` print the
    /// chat's line. Each reply carries its chats as cards: words and cards,
    /// or the cards alone; the user's own message never makes one
    /// (yetone, 12-22: hc:t1fx and hc:t1fy showed no card).
    func testHerdrChatsReachTheDMAsCards() {
        func bash(_ id: String, _ stdout: String) -> JSONValue {
            ["type": "tool-Bash", "toolCallId": .string(id), "state": "output-available",
             "input": ["command": "biny herdr …"],
             "output": ["stdout": .string(stdout), "stderr": "", "exitCode": 0]]
        }
        let user = message("u1", 0, role: "user", text: "这个是不是不应该显示？ ✅ Herdr chat started: hc:u0 [claude] in \"biny\"")
        let started = message("b1", 10, parts: [
            bash("c1", "The agent is working on it there.\n✅ Herdr chat started: hc:t1fx [claude] in \"biny\"\n"),
            .object(text("我已开 chat 去修了。")),
        ])
        let sentAndShown = message("b2", 20, parts: [
            bash("c2", "✅ Herdr chat continued: hc:t8n [claude] in \"biny\"\n"),
            bash("c3", "✅ Herdr chat: hc:t1fx [claude] in \"biny\" — 重启注入\n✅ Herdr chat: hc:t1fy [claude] in \"biny\" — 白屏\n"),
            .object(text("补了卡片。")),
        ])
        let toolOnly = message("b3", 30, parts: [bash("c4", "✅ Herdr chat started: hc:t9a [codex] in \"biny\"\n")])
        let plainTool = message("b4", 40, parts: [bash("c5", "ok\n")])
        let rows = BotIMLayout.rows(for: [user, started, sentAndShown, toolOnly, plainTool], kind: .dm)
        XCTAssertEqual(rows.map(\.messageId), ["u1", "b1", "b2", "b3"], "a reply of cards alone keeps its row; one of plain tool calls doesn't")
        XCTAssertEqual(user.imHerdrChats, [])
        XCTAssertEqual(started.imHerdrChats.map(\.paneID), ["hc:t1fx"])
        XCTAssertEqual(started.imHerdrChats.first?.reused, false)
        XCTAssertEqual(sentAndShown.imHerdrChats.map(\.paneID), ["hc:t8n", "hc:t1fx", "hc:t1fy"])
        XCTAssertEqual(sentAndShown.imHerdrChats.map(\.shown), [false, true, true])
        XCTAssertEqual(toolOnly.imHerdrChats.map(\.paneID), ["hc:t9a"])
        XCTAssertFalse(toolOnly.imHasContent, "the card-only reply draws no empty bubble")
    }

    /// Two bots in a room, one after the other, then you: three groups.
    func testGroupsBySenderAndNeverSplitsBetweenBots() {
        let rows = BotIMLayout.rows(for: [
            message("a1", 0, botId: "dev", text: "one"),
            message("a2", 30, botId: "dev", text: "two"),
            message("b1", 40, botId: "pm", text: "three"),
            message("u1", 50, role: "user", text: "four"),
        ], kind: .room)

        XCTAssertEqual(rows.map(\.messageId), ["a1", "a2", "b1", "u1"])
        // The first bubble of the transcript carries its time; no other gap
        // here is five minutes, so no other bubble does.
        XCTAssertNotNil(rows[0].stamp)
        XCTAssertNil(rows[1].stamp)
        XCTAssertNil(rows[2].stamp)
        XCTAssertNil(rows[3].stamp)

        // Two from the same bot: one group, 4pt apart, only its head shows
        // the face and name and only its tail takes the tight corner.
        XCTAssertTrue(rows[0].groupHead)
        XCTAssertFalse(rows[0].groupTail)
        XCTAssertFalse(rows[1].groupHead)
        XCTAssertTrue(rows[1].groupTail)
        XCTAssertEqual(rows[1].gap, BotIMLayout.inGroupGap)

        // Another bot, and then you: new groups, 16pt apart.
        XCTAssertTrue(rows[2].groupHead)
        XCTAssertTrue(rows[2].groupTail)
        XCTAssertEqual(rows[2].gap, BotIMLayout.betweenGroupsGap)
        XCTAssertTrue(rows[3].groupHead)
        XCTAssertEqual(rows[3].gap, BotIMLayout.betweenGroupsGap)
        XCTAssertEqual(rows[3].side, .mine)
        XCTAssertNil(rows[3].author)
        XCTAssertEqual(rows[0].author?.botId, "dev")
    }

    /// A pause of more than five minutes — or a new day — marks the time;
    /// a shorter pause does not.
    func testTimeSeparatorOnlyAfterAPauseOrANewDay() {
        // Four minutes after the first, then five minutes and a second after
        // that one: only the second pause is marked.
        let paused = BotIMLayout.rows(for: [
            message("a", 0, botId: "dev"),
            message("b", 4 * 60, botId: "dev"),
            message("c", 4 * 60 + 5 * 60 + 1, botId: "dev"),
        ], kind: .room)
        XCTAssertNil(paused[1].stamp)
        XCTAssertNotNil(paused[2].stamp)

        // Same sender, still two groups: the pause broke them.
        XCTAssertTrue(paused[1].groupHead)
        XCTAssertEqual(paused[1].gap, BotIMLayout.betweenGroupsGap)
        XCTAssertTrue(paused[2].groupHead)
        XCTAssertEqual(paused[2].gap, BotIMLayout.betweenGroupsGap)

        let midnight = BotIMLayout.rows(for: [
            message("a", 0, botId: "dev", day: 21, hour: 23),
            message("b", 60, botId: "dev", day: 22, hour: 0),
        ], kind: .room)
        XCTAssertNotNil(midnight[0].stamp)
        XCTAssertNotNil(midnight[1].stamp)
        XCTAssertTrue(midnight[1].groupHead)

        // A minute apart, but a new day: the time is marked and the group
        // starts over.
        let acrossMidnight = BotIMLayout.rows(for: [
            message("a", 3570, botId: "dev", day: 21, hour: 23),
            message("b", 30, botId: "dev", day: 22, hour: 0),
        ], kind: .room)
        XCTAssertNotNil(acrossMidnight[1].stamp)
        XCTAssertTrue(acrossMidnight[1].groupHead)
        XCTAssertEqual(acrossMidnight[1].gap, BotIMLayout.betweenGroupsGap)
    }

    /// A turn of only thinking and tool calls says nothing in a messenger:
    /// no row, and it neither breaks a group nor holds a time.
    func testToolOnlyTurnsDrawNoRow() {
        let rows = BotIMLayout.rows(for: [
            message("a1", 0, botId: "dev", text: "working on it"),
            message("t1", 20, botId: "dev", parts: [
                ["type": "reasoning", "text": .string("let me think")],
                ["type": "tool-bash", "state": "done", "toolName": "bash"],
            ]),
            message("a2", 40, botId: "dev", text: "done"),
        ], kind: .room)

        XCTAssertEqual(rows.map(\.messageId), ["a1", "a2"])
        // Still one group, 4pt apart, since the tool turn is not a bubble.
        XCTAssertEqual(rows[1].gap, BotIMLayout.inGroupGap)
        XCTAssertFalse(rows[0].groupTail)
    }

    /// Startup recovery's envelope is the model's, not the user's: in a bot
    /// DM its "[System: The app was restarted…" drew as the user's own
    /// bubble (yetone, 12-22). Marked rows and old unmarked ones both hide;
    /// the user quoting it still draws.
    func testRecoveryEnvelopeDrawsNoBubble() {
        let envelope = "[System: The app was restarted while you were in the middle of a task. Your previous generation was interrupted.\n\nPlease review what you were doing and continue where you left off.]"
        let rows = BotIMLayout.rows(for: [
            message("u1", 0, role: "user", text: "hi"),
            message("r1", 10, role: "user", text: envelope,
                    extra: ["source": "recovery", "automated": true, "isRecoveryInjected": true]),
            message("r2", 20, role: "user", text: "[System: The app was restarted mid-task. 1 interrupted subagent(s) were resumed]"),
            message("q1", 30, role: "user", text: "why did I see [System: The app was restarted mid-task"),
            message("a1", 40, botId: "designer", text: "Hey!"),
        ], kind: .dm)
        XCTAssertEqual(rows.map(\.messageId), ["u1", "q1", "a1"])
    }

    /// A picture and nothing else is a bubble; a room draws it with the face.
    func testImageOnlyMessageDrawsARow() {
        let rows = BotIMLayout.rows(for: [
            message("p1", 0, botId: "dev", parts: [
                ["type": "file", "mediaType": "image/png", "url": "data:image/png;base64,AAAA"],
            ]),
        ], kind: .room)
        XCTAssertEqual(rows.map(\.messageId), ["p1"])
        XCTAssertEqual(rows[0].author?.botId, "dev")
    }

    /// A voice note a bot sent with no words is a bubble of its own, holding
    /// its capsule (Discord: October).
    func testVoiceOnlyMessageDrawsARow() {
        let voice: JSONValue = ["url": "/api/gallery/cache/attachment-v1.m4a", "mediaType": "audio/mp4",
                                "durationMs": 4000]
        let msgs = [
            message("v1", 0, botId: "dev", parts: [], extra: ["voice": voice]),
            message("t1", 5, botId: "dev", parts: [["type": "tool-Bash", "toolCallId": "c1", "state": "output-available"]]),
        ]
        XCTAssertNotNil(msgs[0].metadata.voice)
        let rows = BotIMLayout.rows(for: msgs, kind: .dm)
        XCTAssertEqual(rows.map(\.messageId), ["v1"])
    }

    /// A bot's 1:1 has no faces to say which side a bubble is on: its own
    /// bubbles tighten the right corner instead of the left.
    func testCornersBySideAndKind() {
        let roomOther = BotIMLayout.corners(side: .theirs, kind: .room, groupTail: true)
        XCTAssertEqual(roomOther.bottomLeading, 4)
        XCTAssertEqual(roomOther.bottomTrailing, 14)
        XCTAssertEqual(roomOther.topLeading, 14)
        XCTAssertEqual(roomOther.topTrailing, 14)

        let roomMine = BotIMLayout.corners(side: .mine, kind: .room, groupTail: true)
        XCTAssertEqual(roomMine.bottomTrailing, 4)
        XCTAssertEqual(roomMine.bottomLeading, 14)

        let dmOther = BotIMLayout.corners(side: .theirs, kind: .dm, groupTail: true)
        XCTAssertEqual(dmOther.bottomTrailing, 4)
        XCTAssertEqual(dmOther.bottomLeading, 14)

        // A bubble that continues its group repeats no tail corner.
        let continued = BotIMLayout.corners(side: .theirs, kind: .room, groupTail: false)
        XCTAssertEqual(continued, BotIMLayout.Corners())
    }

    /// A room's members think at once: the capsule and the chips name every
    /// one thinking, members only and each once, from the newest event over
    /// the room as last read, and nobody once the room stops generating.
    func testThinkingBotsAreEveryMemberThinkingNow() {
        let room = BotRoom(json(#"""
        {
          "threadId": "th_room_42",
          "members": [
            {"botId": "biny", "slug": "biny", "name": "Biny", "color": "#6366f1", "role": "member"},
            {"botId": "bot_dev", "slug": "dev", "name": "Dev", "avatar": "🛠️", "color": "#10b981", "role": "member"},
            {"botId": "bot_pm", "slug": "pm", "name": "PM", "role": "member"}
          ],
          "runtime": {"thinkingBotIds": ["bot_dev"]}
        }
        """#))!
        XCTAssertEqual(room.thinkingBotIds, ["bot_dev"])
        XCTAssertNil(BotRoom(json(#"{"threadId": "th_old", "members": []}"#))!.thinkingBotIds)

        let model = BotsModel()
        model.devSeed([], rooms: [room])
        // The room as read.
        XCTAssertEqual(model.thinkingBots(in: "th_room_42").map(\.botId), ["bot_dev"])
        // The newest event wins, a bot no longer a member is dropped, and
        // nobody is named twice.
        model.handleRoomChanged(json(#"{"threadId": "th_room_42", "thinkingBotIds": ["bot_pm", "ghost", "biny", "bot_pm"]}"#))
        XCTAssertEqual(model.thinkingBots(in: "th_room_42").map(\.botId), ["bot_pm", "biny"])
        XCTAssertEqual(model.thinkingBots(in: "th_room_42").last?.name, "Biny")
        // The room stops generating: nobody thinks.
        model.handleThreadGenerating(threadId: "th_room_42", isGenerating: false, data: json(#"{"id": "th_room_42", "isGenerating": false}"#))
        XCTAssertTrue(model.thinkingBots(in: "th_room_42").isEmpty)
        // Not a room: no one.
        XCTAssertTrue(model.thinkingBots(in: "th_dm").isEmpty)
    }

    /// Only a room and a bot's own chat draw as a messenger: not Biny's
    /// conversation, and not an ordinary chat.
    func testImKindCoversRoomsAndBotDMsOnly() {
        let model = BotsModel()
        let bot = BotProfile(json(#"""
        {"id": "writer", "slug": "writer", "name": "Writer", "enabled": true, "dmThreadId": "th_dm"}
        """#))!
        let biny = BotProfile(json(#"{"id": "biny", "slug": "biny", "name": "Biny", "isDefault": true, "dmThreadId": "th_main"}"#))!
        let room = BotRoom(json(#"{"threadId": "th_room", "members": []}"#))!
        model.devSeed([bot, biny], rooms: [room])

        XCTAssertEqual(model.imKind(for: "th_room"), .room)
        XCTAssertEqual(model.imKind(for: "th_dm"), .dm)
        // Biny's own conversation stays a Biny chat.
        XCTAssertNil(model.imKind(for: "th_main"))
        XCTAssertNil(model.imKind(for: "th_plain"))
    }
    /// The bot DM reply @MindfulReturn's screenshot showed as typed: bold
    /// runs against CJK punctuation, a pipe table, lists under bold labels
    /// and a model's stray `</p>` at the end.
    static let stockReply = """
    哥，**10:29 实时**数据（盘中，非收盘）：

    | 股票 | 数量 | 成本价 | 现价 | 今日涨跌 | 市值 | 浮动盈亏 | 今日市值变动 |
    |---|---|---|---|---|---|---|---|
    | 300395 菲利华 | 2,200 | 66.32 | 65.48 | -0.67% | 144,056 | **-1,848（-1.27%）** | -968 |
    | 603986 兆易创新 | 700 | 229.35 | 222.74 | -1.32% | 155,918 | **-4,627（-2.88%）** | -2,093 |
    | 688008 澜起科技 | 1,100 | 151.05 | 146.48 | -0.62% | 161,128 | **-5,027（-3.03%）** | -1,012 |

    **汇总**
    - 持仓市值 **461,102**，成本 **472,604**，浮动亏损 **-11,502（-2.43%）**
    - 现金 **388,945.61**，净值 **850,047.61**
    - 相对本金 100 万：**-14.99%**，距 110 万目标 **249,952.39**

    **今早两笔卖出的实际盈亏**（已实现，含手续费）：
    - 盐湖股份 6700 股 23.81 买 → 23.82 卖：**-124.47**（基本平进平出，手续费吃掉）
    - 合计已实现 **-5,057.28**

    **看盘一句**：三只芯片/材料票全在阴跌，留着子弹等 10:32 的确认轮看会不会换到更强的票。

    </p>
    """

    /// A bot's Markdown reply draws as Markdown in its bubble, and the
    /// stray `</p>` is HTML the Markdown drops; plain words with a mention
    /// keep the inline accent path (X: @MindfulReturn).
    func testBotMarkdownReplyReadsAsMarkdown() {
        XCTAssertTrue(BotIMLayout.readsAsMarkdown(Self.stockReply))
        XCTAssertTrue(BotIMLayout.readsAsMarkdown("| a | b |\n|---|---|\n| 1 | 2 |"))
        XCTAssertTrue(BotIMLayout.readsAsMarkdown("- one\n- two"))
        XCTAssertTrue(BotIMLayout.readsAsMarkdown("好的，明天见\n\n</p>"))
        XCTAssertFalse(BotIMLayout.readsAsMarkdown("@Biny 这张图是不是太宽"))
        XCTAssertFalse(BotIMLayout.readsAsMarkdown("a<b 1 < 2 > 0, 3-4 天"))

        // The reply reaches the bubble whole, its "</p>" included: the
        // Markdown renderer (InlineHTML) is what drops it.
        let m = message("b1", 0, text: Self.stockReply)
        XCTAssertTrue(m.imText.hasSuffix("</p>"))
        let rewritten = InlineHTML.rewrite("</p>")
        XCTAssertEqual(rewritten.trimmingCharacters(in: .whitespacesAndNewlines), "")
        let rows = BotIMLayout.rows(for: [m], kind: .dm)
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows.first?.side, .theirs)
    }

    /// Screenshots of that reply in a bot DM bubble, light and dark, for the
    /// eye: /tmp/bot-im-md/bot-dm-markdown-{light,dark}.png on the host the
    /// simulator runs on.
    func testBotMarkdownReplyShots() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/bot-im-md"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let msgs = [
            message("u1", 0, role: "user", text: "现在怎么样"),
            message("b1", 20, text: Self.stockReply),
        ]
        let rows = BotIMLayout.rows(for: msgs, kind: .dm)
        XCTAssertEqual(rows.count, 2)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 430, height: 1100)
            window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
                ForEach(Array(zip(rows, msgs)), id: \.0.messageId) { row, m in
                    BotIMRow(info: row, message: m)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(1.0))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/bot-dm-markdown-\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }

    /// A bubble is as wide as the main conversation's: 40pt clear beside a
    /// reply, 48 beside your own, and a room's face comes off the bubble, not
    /// off the edge (X: @zzzjjyxx; it was 72% of the column).
    func testBubbleIsAsWideAsTheMainConversations() {
        let column: CGFloat = 402 - 32
        XCTAssertEqual(BotIMLayout.maxBubble(column: column, side: .theirs, face: false), 330)
        XCTAssertEqual(BotIMLayout.maxBubble(column: column, side: .mine, face: false), 322)
        XCTAssertEqual(BotIMLayout.maxBubble(column: column, side: .theirs, face: true), 298)
        XCTAssertEqual(BotIMLayout.maxBubble(column: 20, side: .theirs, face: true), 0)
        XCTAssertNil(BotIMLayout.maxBubble(column: 0, side: .theirs, face: false))
    }

    /// The same words in the main conversation, a bot DM and a bot room, for
    /// the eye: /tmp/bot-im-md/bot-im-width-{light,dark}.png on the
    /// simulator's host. The bubbles end on one line.
    func testBubbleWidthShots() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/bot-im-md"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let words = "明天上午十点前把周报发给我就行，重点写这周上线的两个功能和还没解决的问题，其他的可以简单带过，不用太长。"
        let dm = [message("u1", 0, role: "user", text: words), message("b1", 20, text: words)]
        let room = [message("b2", 0, botId: "designer", botName: "Designer", text: words),
                    message("b3", 20, botId: "designer", botName: "Designer", text: words)]
        let dmRows = BotIMLayout.rows(for: dm, kind: .dm)
        let roomRows = BotIMLayout.rows(for: room, kind: .room)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 402, height: 780)
            window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
                Text(words).font(.system(size: 14)).lineSpacing(4).modifier(PersonalBubble())
                    .padding(.horizontal, Theme.Spacing.gutter)
                ForEach(Array(zip(dmRows, dm)), id: \.0.messageId) { row, m in BotIMRow(info: row, message: m) }
                ForEach(Array(zip(roomRows, room)), id: \.0.messageId) { row, m in BotIMRow(info: row, message: m) }
                Spacer(minLength: 0)
            }
            .padding(.top, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(1.0))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/bot-im-width-\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }

    /// With Chat water on, a finger's wake bends the words of a bot's plain
    /// bubble as it does the main conversation's (X: @zzzjjyxx); the same
    /// bubble in a row the water does not pass stays still. For the eye:
    /// /tmp/bot-im-md/bot-im-wake-{0,1,2}.png on the simulator's host.
    func testAWakeBendsAPlainBotBubble() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/bot-im-md"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        // Off unless someone turns it on in Settings → Appearance.
        let was = EffectsPrefs.shared.chatWater
        EffectsPrefs.shared.chatWater = true
        defer { EffectsPrefs.shared.chatWater = was }
        let words = "明天上午十点前把周报发给我就行，重点写这周上线的两个功能和还没解决的问题，其他的可以简单带过，不用太长。"
        let messages = (0..<6).map { message("b\($0)", Double($0) * 20, text: words) }
        let rows = BotIMLayout.rows(for: messages, kind: .dm)
        func moved(leaves: Bool) -> Bool {
            let ripples = TouchRipples()
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = .light
            window.frame = CGRect(x: 0, y: 0, width: 402, height: 780)
            window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
                ForEach(Array(zip(rows, messages)), id: \.0.messageId) { row, m in BotIMRow(info: row, message: m) }
                Spacer(minLength: 0)
            }
            .padding(.top, 60)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page)
            .environment(\.sendRippleLeaves, leaves)
            .environment(\.touchRipples, ripples))
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            func shot() -> UIImage {
                UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            }
            RunLoop.main.run(until: Date().addingTimeInterval(1.0))
            ripples.cover(window.bounds.size)
            let still = shot()
            if leaves { try? still.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/bot-im-wake-0.png")) }
            ripples.devStroke(across: window.bounds)
            var bent = false
            for i in 1...2 {
                RunLoop.main.run(until: Date().addingTimeInterval(0.35))
                XCTAssertNotNil(ripples.state.heights, "the finger left no wake")
                let now = shot()
                if leaves { try? now.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/bot-im-wake-\(i).png")) }
                bent = bent || now.pngData() != still.pngData()
            }
            return bent
        }
        XCTAssertFalse(moved(leaves: false), "the page moved without the water")
        XCTAssertTrue(moved(leaves: true), "the wake passed the bubble by")
    }

    /// A reply in a bot DM carries the message it answers at the top of its
    /// bubble, and a bubble with emoji on it shows them under it:
    /// /tmp/bot-im-md/bot-dm-actions-{light,dark}.png on the simulator's host.
    func testReplyQuoteAndReactionsShots() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/bot-im-md"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let msgs = [
            message("b1", 0, botId: "designer", botName: "Designer", text: "Hey! It's past 1am — can't sleep? 😪\n\n",
                    extra: ["reactions": [["emoji": "❤️", "reactedAt": "2026-12-21T15:00:10Z"]]]),
            message("u1", 30, role: "user", text: "keep going",
                    extra: ["replyTo": ["messageId": "b1", "threadId": "th_room", "role": "assistant", "excerpt": "Hey! It's past 1am — can't sleep? 😪"]]),
        ]
        XCTAssertEqual(msgs[1].metadata.replyTo?.messageId, "b1")
        XCTAssertEqual(msgs[0].metadata.reactions.map(\.emoji), ["❤️"])
        XCTAssertEqual(msgs[0].imText, "Hey! It's past 1am — can't sleep? 😪")
        let rows = BotIMLayout.rows(for: msgs, kind: .dm)
        XCTAssertEqual(rows.count, 2)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 430, height: 400)
            window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
                ForEach(Array(zip(rows, msgs)), id: \.0.messageId) { row, m in
                    BotIMRow(info: row, message: m)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.Personal.page))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(1.0))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/bot-dm-actions-\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }
}
