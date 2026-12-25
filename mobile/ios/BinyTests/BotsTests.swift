import XCTest
@testable import Biny

/// Wire-contract decoding and live speaking-bot state tests for multi-bot
/// personal agents, collaborative rooms, goal blackboards, and group chats.
@MainActor
final class BotsTests: XCTestCase {
    private func json(_ s: String) -> JSONValue { JSONValue.parse(s)! }

    /// The list's swipe and context menu and the bot's page ask the same
    /// question before deleting (X: @AXmake110).
    func testDeleteBotConfirmationNamesTheBot() {
        // In whatever language the simulator runs: the name filled in.
        let title = botDeleteTitle("Writer")
        XCTAssertTrue(title.contains("“Writer”"), title)
        XCTAssertFalse(title.contains("%@"), title)
        XCTAssertFalse(botDeleteMessage.isEmpty)
    }

    /// A bot's bound chats (Feishu, WeChat, …) ride on its profile and on
    /// /api/groups/targets; a chat without an id is dropped (X: Ari_Yin_).
    func testDecodesBotChannelBindings() {
        let bot = BotProfile(json(#"""
        {"id": "writer", "slug": "writer", "name": "Writer", "enabled": true,
         "channels": [
           {"platform": "feishu", "chatId": "oc_1", "name": "Design review", "botId": "writer"},
           {"platform": "weixin", "chatId": "wx_yin", "botId": "writer"},
           {"platform": "telegram", "chatId": ""}
         ]}
        """#))
        XCTAssertEqual(bot?.channels.map(\.id), ["feishu:oc_1", "weixin:wx_yin"])
        XCTAssertEqual(bot?.channels.first?.displayName, "Design review")
        XCTAssertEqual(bot?.channels.last?.displayName, "wx_yin")
        XCTAssertEqual(bot?.channels.last?.botId, "writer")

        let plain = BotProfile(json(#"{"id": "biny", "slug": "biny", "name": "Biny", "enabled": true}"#))
        XCTAssertEqual(plain?.channels, [])
    }

    func testDecodesBotProposalWithNestedInputAndTemplateDescription() {
        let proposal = BotProposal(json(#"""
        {
          "id": "bprop_abc",
          "proposedByBotId": "biny",
          "reason": "Dedicated security reviews",
          "status": "pending",
          "input": {
            "name": "SecBot",
            "slug": "sec",
            "avatar": "🛡️",
            "color": "#ef4444",
            "description": "Audits code changes"
          }
        }
        """#))
        XCTAssertEqual(proposal?.id, "bprop_abc")
        XCTAssertEqual(proposal?.name, "SecBot")
        XCTAssertEqual(proposal?.slug, "sec")
        XCTAssertEqual(proposal?.description, "Audits code changes")
        XCTAssertEqual(proposal?.reason, "Dedicated security reviews")
        XCTAssertEqual(proposal?.avatar, "🛡️")

        let tpl = BotTemplate(json(#"""
        {
          "id": "designer",
          "name": "Designer",
          "slug": "designer",
          "avatar": "🎨",
          "color": "#ec4899",
          "description": "Visual craft and UX critiques"
        }
        """#))
        XCTAssertEqual(tpl?.id, "designer")
        XCTAssertEqual(tpl?.summary, "Visual craft and UX critiques")
        XCTAssertEqual(tpl?.slug, "designer")
    }

    func testGroupRoomTitleNamesTheRoomAfterItsBots() {
        XCTAssertEqual(botGroupRoomTitle([]), "")
        XCTAssertEqual(botGroupRoomTitle(["Ada"]), "Ada")
        // In the language the app runs in (a Chinese simulator says 和).
        let zh = Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true
        XCTAssertEqual(botGroupRoomTitle(["Ada", "Bo"]), zh ? "Ada 和 Bo" : "Ada & Bo")
        XCTAssertEqual(botGroupRoomTitle(["Ada", "Bo", "Cy"]), zh ? "Ada、Bo 和 Cy" : "Ada, Bo & Cy")
        XCTAssertEqual(botGroupRoomTitle(["Ada", "Bo", "Cy", "Di", "Ed"]), zh ? "Ada、Bo 和另外 3 位" : "Ada, Bo & 3 more")
    }

    func testDecodesRoomGoalAndRuntimeTurnCounter() {
        let room = BotRoom(json(#"""
        {
          "threadId": "th_room_42",
          "title": "Launch Squad",
          "mode": "roundtable",
          "maxConsecutiveTurns": 6,
          "budgetUsd": 5.0,
          "spentUsd": 1.25,
          "paused": false,
          "members": [
            {"botId": "biny", "slug": "biny", "name": "Biny", "color": "#6366f1", "role": "lead"},
            {"botId": "bot_dev", "slug": "dev", "name": "Dev", "avatar": "🛠️", "color": "#10b981", "role": "member"}
          ],
          "goal": {
            "id": "goal_1",
            "roomThreadId": "th_room_42",
            "title": "Ship v2",
            "objective": "Ship across Desktop, iOS, and Android",
            "acceptanceCriteria": ["All tests green"],
            "decisions": [{"text": "Use native UI", "byBotId": "biny", "at": "2026-12-17T00:00:00Z"}],
            "status": "executing",
            "tasks": [
              {"id": "gtask_1", "goalId": "goal_1", "title": "Implement API", "ownerBotId": "bot_dev", "dependsOn": [], "status": "done", "resultSummary": "Merged"}
            ]
          },
          "runtime": {
            "speakingBotId": "bot_dev",
            "queuedBotIds": ["biny"],
            "consecutiveBotTurns": 4
          }
        }
        """#))
        XCTAssertEqual(room?.threadId, "th_room_42")
        XCTAssertEqual(room?.mode, "roundtable")
        XCTAssertEqual(room?.consecutiveBotTurns, 4)
        XCTAssertEqual(room?.members.count, 2)
        XCTAssertEqual(room?.activeGoal?.title, "Ship v2")
        XCTAssertEqual(room?.activeGoal?.tasks.first?.resultSummary, "Merged")
        XCTAssertEqual(room?.activeGoal?.decisions.first?.text, "Use native UI")
    }

    func testTracksAndClearsSpeakingBotFromThreadGeneratingEvents() {
        let model = BotsModel()
        model.handleThreadGenerating(
            threadId: "th_room_1",
            isGenerating: true,
            data: json(##"{"id":"th_room_1","isGenerating":true,"botAuthor":{"botId":"bot_dev","slug":"dev","name":"Dev","avatar":"🛠️","color":"#10b981"}}"##)
        )
        XCTAssertEqual(model.speakingBot(for: "th_room_1")?.slug, "dev")
        XCTAssertEqual(model.speakingBot(for: "th_room_1")?.name, "Dev")

        model.handleThreadGenerating(
            threadId: "th_room_1",
            isGenerating: false,
            data: json(#"{"id":"th_room_1","isGenerating":false}"#)
        )
        XCTAssertNil(model.speakingBot(for: "th_room_1"))
    }

    // MARK: A bot's own routines and memory

    private func routine(_ s: String) -> Routine { Routine(json(s))! }

    private func obj(_ v: JSONValue) -> [String: JSONValue] {
        if case .object(let o) = v { return o }
        XCTFail("not an object: \(v)")
        return [:]
    }

    /// GET /api/bots/:id/routines hands back plain cron jobs; the bot, and
    /// a bound chat the result goes to, ride in the payload.
    func testDecodesABotRoutineWithItsDelivery() {
        let r = routine(#"""
        {"id": "j1", "name": "Weekly digest", "scheduleType": "cron", "schedule": "0 17 * * 5",
         "executionMode": "isolated", "enabled": true, "runCount": 3,
         "payload": {"botId": "writer", "agentTurn": "Write the digest", "timezone": "Asia/Shanghai",
                     "deliverTo": "oc_1", "deliveryPlatform": "feishu", "model": "openai:gpt-5"}}
        """#)
        XCTAssertEqual(r.botId, "writer")
        XCTAssertEqual(r.deliverTo, "oc_1")
        XCTAssertEqual(r.deliveryPlatform, "feishu")
        XCTAssertEqual(r.prompt, "Write the digest")
        XCTAssertEqual(r.timezone, "Asia/Shanghai")

        // The default bot's routines carry no botId and post in its chat.
        let plain = routine(#"{"id": "j2", "name": "x", "scheduleType": "every", "schedule": "2h", "payload": {"agentTurn": "y", "deliverTo": ""}}"#)
        XCTAssertNil(plain.botId)
        XCTAssertNil(plain.deliverTo)
    }

    /// The 1:1 chat is the default: a "main" job with the bot's id and no
    /// threadId (the server finds the bot's DM when it runs).
    func testNewRoutineForTheBotsChat() {
        var d = BotRoutineDraft(timezone: TimeZone(identifier: "Asia/Tokyo")!)
        d.name = "  Morning brief "
        d.prompt = "Summarise the night"
        d.mode = .daily
        d.hour = 7
        d.minute = 30
        XCTAssertTrue(d.isValid())
        let body = obj(d.createBody(botId: "writer"))
        XCTAssertEqual(body["name"], "Morning brief")
        XCTAssertEqual(body["scheduleType"], "cron")
        XCTAssertEqual(body["schedule"], "30 7 * * *")
        XCTAssertEqual(body["executionMode"], "main")
        let payload = obj(body["payload"]!)
        XCTAssertEqual(payload["botId"], "writer")
        XCTAssertEqual(payload["agentTurn"], "Summarise the night")
        XCTAssertEqual(payload["timezone"], "Asia/Tokyo")
        XCTAssertNil(payload["threadId"])
        XCTAssertNil(payload["deliverTo"])
        XCTAssertNil(payload["model"])
        XCTAssertNil(payload["reasoningEffort"])

        // The default bot is a bot like any other.
        XCTAssertEqual(obj(obj(d.createBody(botId: "biny"))["payload"]!)["botId"], "biny")
    }

    /// One of the bot's channels: isolated, delivered to that chat.
    func testNewRoutineForABoundChannel() {
        var d = BotRoutineDraft()
        d.prompt = "Post the digest\nwith links"
        d.mode = .every
        d.everyCount = 30
        d.everyUnit = .minutes
        d.channel = "feishu:oc_1"
        d.model = "openai:gpt-5"
        d.effort = "high"
        let body = obj(d.createBody(botId: "writer"))
        XCTAssertEqual(body["name"], "Post the digest", "an unnamed routine takes its first line")
        XCTAssertEqual(body["scheduleType"], "every")
        XCTAssertEqual(body["schedule"], "30m")
        XCTAssertEqual(body["executionMode"], "isolated")
        let payload = obj(body["payload"]!)
        XCTAssertEqual(payload["deliverTo"], "oc_1")
        XCTAssertEqual(payload["deliveryPlatform"], "feishu")
        XCTAssertNil(payload["timezone"], "an interval has no time zone")
        XCTAssertEqual(payload["model"], "openai:gpt-5")
        XCTAssertEqual(payload["reasoningEffort"], "high")
    }

    /// Editing reads the job back into the form, and a patch clears what
    /// the form cleared (the server merges payloads).
    func testEditingARoutineRoundTripsAndClears() {
        let r = routine(#"""
        {"id": "j1", "name": "Digest", "scheduleType": "cron", "schedule": "5 18 * * *", "enabled": false,
         "payload": {"botId": "writer", "agentTurn": "Digest", "timezone": "Europe/Paris",
                     "deliverTo": "oc_1", "deliveryPlatform": "feishu", "model": "m:x", "reasoningEffort": "low"}}
        """#)
        var d = BotRoutineDraft(r)
        XCTAssertEqual(d.mode, .daily)
        XCTAssertEqual(d.hour, 18)
        XCTAssertEqual(d.minute, 5)
        XCTAssertEqual(d.timezone, "Europe/Paris")
        XCTAssertEqual(d.channel, "feishu:oc_1")
        XCTAssertEqual(d.model, "m:x")
        XCTAssertEqual(d.effort, "low")

        let same = obj(d.patchBody(botId: "writer", original: r))
        XCTAssertNil(same["enabled"], "saving the form never flips the switch")
        XCTAssertEqual(obj(same["payload"]!)["deliverTo"], "oc_1")

        d.channel = nil
        d.model = ""
        d.effort = ""
        let patch = obj(d.patchBody(botId: "writer", original: r))
        XCTAssertEqual(patch["executionMode"], "main")
        let payload = obj(patch["payload"]!)
        XCTAssertEqual(payload["deliverTo"], "")
        XCTAssertNil(payload["deliveryPlatform"], "a null platform is refused by the server")
        XCTAssertEqual(payload["model"], "")
        XCTAssertEqual(payload["reasoningEffort"], "")
    }

    func testDraftReadsEachScheduleKind() {
        XCTAssertEqual(BotRoutineDraft(routine(#"{"id":"a","scheduleType":"cron","schedule":"0 9 * * 1-5","payload":{}}"#)).mode, .cron)
        let every = BotRoutineDraft(routine(#"{"id":"b","scheduleType":"every","schedule":"2h","payload":{}}"#))
        XCTAssertEqual(every.mode, .every)
        XCTAssertEqual(every.everyCount, 2)
        XCTAssertEqual(every.everyUnit, .hours)
        XCTAssertEqual(every.schedule, "2h")
        let at = BotRoutineDraft(routine(#"{"id":"c","scheduleType":"at","schedule":"2031-03-04T05:06:00.000Z","payload":{}}"#))
        XCTAssertEqual(at.mode, .once)
        XCTAssertEqual(at.schedule, "2031-03-04T05:06:00.000Z")
        XCTAssertTrue(BotRoutineDraft.daily("0 9 * * *")! == (9, 0))
        XCTAssertNil(BotRoutineDraft.daily("*/5 9 * * *"))
        XCTAssertNil(BotRoutineDraft.daily("0 9 * * 1"))
    }

    func testDraftValidity() {
        var d = BotRoutineDraft()
        XCTAssertFalse(d.isValid(), "nothing to do yet")
        d.prompt = "x"
        d.mode = .cron
        d.cron = "0 9 * *"
        XCTAssertFalse(d.isValid())
        d.cron = " 0  9 * * 1-5 "
        XCTAssertTrue(d.isValid())
        XCTAssertEqual(d.schedule, "0 9 * * 1-5")
        d.mode = .once
        d.once = .now.addingTimeInterval(-60)
        XCTAssertFalse(d.isValid(), "a time already past")
    }

    /// The row says when in the routine lists' words, then where it posts.
    func testScheduleSummaries() throws {
        try XCTSkipUnless(Locale.current.language.languageCode?.identifier == "en", "English summaries")
        var d = BotRoutineDraft()
        d.mode = .daily; d.hour = 7; d.minute = 30
        XCTAssertEqual(d.summary, "Daily 07:30")
        d.mode = .every; d.everyCount = 2; d.everyUnit = .hours
        XCTAssertEqual(d.summary, "Every 2 hours")
        d.everyCount = 1; d.everyUnit = .days
        XCTAssertEqual(d.summary, "Every day")
        d.mode = .cron; d.cron = "0 9 * * 1-5"
        XCTAssertEqual(d.summary, "Weekdays 09:00")

        let channels = [BotChannelBinding(json(#"{"platform":"feishu","chatId":"oc_1","name":"Design review"}"#))!]
        let r = routine(#"{"id":"j","name":"x","scheduleType":"cron","schedule":"0 17 * * 5","enabled":true,"payload":{"deliverTo":"oc_1","deliveryPlatform":"feishu"}}"#)
        XCTAssertEqual(BotRoutineLine.line(r, channels: channels), "Fri 17:00 · Design review")
        var off = r
        off.enabled = false
        XCTAssertEqual(BotRoutineLine.line(off, channels: channels), "Fri 17:00 · Design review · Paused")
        let dm = routine(#"{"id":"k","name":"x","scheduleType":"cron","schedule":"0 17 * * 5","enabled":false,"payload":{}}"#)
        XCTAssertEqual(BotRoutineLine.line(dm, channels: channels), "Fri 17:00 · Paused")
    }

    func testDecodesBotMemory() {
        let m = BotMemory(json(#"""
        {"dir": "/u/.config/biny/bots/writer", "memoryPath": "/u/.config/biny/bots/writer/MEMORY.md",
         "memory": "- Yin likes short posts",
         "notes": [{"date": "2026-12-20", "path": "/m/2026-12-20.md", "size": 1234}, {"path": "/m/bad.md"}],
         "people": [{"name": "yin", "path": "/p/yin.md"}, {"name": ""}]}
        """#))
        XCTAssertEqual(m.memory, "- Yin likes short posts")
        XCTAssertEqual(m.notes.map(\.date), ["2026-12-20"])
        XCTAssertEqual(m.notes.first?.size, 1234)
        XCTAssertEqual(m.people.map(\.name), ["yin"])

        // A bot that has written nothing yet.
        let empty = BotMemory(json(#"{"dir": "/d", "memoryPath": "/d/MEMORY.md", "memory": "", "notes": [], "people": []}"#))
        XCTAssertEqual(empty.memory, "")
        XCTAssertTrue(empty.notes.isEmpty)
    }

    func testDecodesMemorySearchHits() {
        let results = json(#"""
        [{"source": "file", "path": "/u/bots/writer/memory/2026-12-20.md", "line": 12, "text": "  Design review moved  "},
         {"source": "memory", "id": "mem_1", "content": "Yin prefers Feishu", "score": 0.83},
         {"source": "file", "path": "/x.md", "line": 1, "text": "   "}]
        """#).array!
        let hits = results.enumerated().compactMap { BotMemoryHit($1, index: $0) }
        XCTAssertEqual(hits.count, 2, "a blank line is no hit")
        XCTAssertEqual(hits[0].source, .file)
        XCTAssertEqual(hits[0].text, "Design review moved")
        XCTAssertEqual(hits[0].place, "2026-12-20.md:12")
        XCTAssertEqual(hits[1].source, .memory)
        XCTAssertEqual(hits[1].id, "mem_1")
        XCTAssertEqual(hits[1].text, "Yin prefers Feishu")
        XCTAssertNil(hits[1].place)
        XCTAssertNotEqual(hits[0].id, hits[1].id)
    }

    /// The dev page model edits in place, so the shot rig needs no Mac.
    func testBotPageModelSortsEnabledFirst() {
        let list = [
            routine(#"{"id":"a","name":"Late","scheduleType":"cron","schedule":"0 22 * * *","enabled":true,"payload":{}}"#),
            routine(#"{"id":"b","name":"Off","scheduleType":"cron","schedule":"0 6 * * *","enabled":false,"payload":{}}"#),
            routine(#"{"id":"c","name":"Early","scheduleType":"cron","schedule":"0 7 * * *","enabled":true,"payload":{}}"#),
        ]
        XCTAssertEqual(BotPageModel.sorted(list).map(\.id), ["c", "a", "b"])
    }

    /// "Text you first" reads the profile's proactive (nil from an older
    /// Mac: no switch), and the check-in routine it brings comes and goes
    /// with it; deleting that routine turns the switch off.
    func testTextYouFirst() async {
        XCTAssertEqual(BotProfile(json(#"{"id": "b1", "name": "Ari", "proactive": true}"#))?.proactive, true)
        XCTAssertNil(BotProfile(json(#"{"id": "b1", "name": "Ari"}"#))?.proactive)
        let checkIn = routine(#"{"id":"k","name":"Check in","scheduleType":"cron","schedule":"30 9,13,17,21 * * *","enabled":true,"payload":{"botId":"b1","botCheckIn":true,"systemEvent":"[System: check-in.]"}}"#)
        XCTAssertTrue(checkIn.botCheckIn)
        // Editing the check-in leaves its prompt to the Mac.
        let patch = obj(BotRoutineDraft(checkIn).patchBody(botId: "b1", original: checkIn))
        XCTAssertNil(obj(patch["payload"] ?? .null)["agentTurn"])
        XCTAssertFalse(routine(#"{"id":"r","name":"x","scheduleType":"cron","schedule":"0 9 * * *","payload":{"botId":"b1"}}"#).botCheckIn)

        let page = BotPageModel(botId: "b1", proactive: false)
        page.devSeed(channels: [])
        XCTAssertEqual(page.proactive, true)
        XCTAssertEqual(page.routines.filter(\.botCheckIn).count, 1)
        await page.setProactive(false, api: nil)
        XCTAssertEqual(page.proactive, false)
        XCTAssertTrue(page.routines.filter(\.botCheckIn).isEmpty)
        await page.setProactive(true, api: nil)
        guard let seeded = page.routines.first(where: \.botCheckIn) else { return XCTFail("no check-in routine") }
        await page.delete(seeded, api: nil)
        XCTAssertEqual(page.proactive, false)
    }
}
