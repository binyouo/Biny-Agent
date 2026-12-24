import XCTest
@testable import Biny

/// Reading Biny's replies out (VoiceOut.swift): how text is cut into
/// pieces, and the reader's states against a fake Mac voice and a fake
/// speaker (the simulator has no audio to listen to).
@MainActor
final class VoiceOutTests: XCTestCase {
    // MARK: Text

    func testMarkdownIsSpokenWithoutMarkup() {
        let md = """
        # 今天的安排
        - **九点** 和 [妈妈](https://example.com/a) 打电话
        - 看 `README.md`
        > 记得带伞

        ```swift
        let x = 1
        ```
        详情见 https://biny.online/docs 。
        | a | b |
        |---|---|
        """
        let s = SpeechText.spoken(md)
        XCTAssertFalse(s.contains("#"))
        XCTAssertFalse(s.contains("*"))
        XCTAssertFalse(s.contains("http"))
        XCTAssertFalse(s.contains("let x"), "code is not read out")
        XCTAssertFalse(s.contains("---"))
        XCTAssertTrue(s.contains("九点 和 妈妈 打电话"))
        XCTAssertTrue(s.contains("看 README.md"))
        XCTAssertTrue(s.contains("记得带伞"))
    }

    func testChineseIsCutAtSentenceEnds() {
        XCTAssertEqual(SpeechText.chunks("好的。明天九点提醒你！真的吗？！“是的。”"),
                       ["好的。", "明天九点提醒你！", "真的吗？！", "“是的。”"])
    }

    func testANewLineEndsAPiece() {
        XCTAssertEqual(SpeechText.chunks("第一行\n第二行"), ["第一行", "第二行"])
    }

    func testAFullStopInsideANumberDoesNotEndTheSentence() {
        XCTAssertEqual(SpeechText.chunks("Pi is 3.14 roughly. Version v1.2 shipped."),
                       ["Pi is 3.14 roughly.", "Version v1.2 shipped."])
    }

    func testALongChineseSentenceIsCutAtACommaWithinTheLimit() {
        let s = "我已经把明天上午的会议改到了十点半，并且通知了所有参会的人，他们都回复说没有问题，会准时到。"
        let pieces = SpeechText.chunks(s)
        XCTAssertGreaterThan(pieces.count, 1)
        for p in pieces { XCTAssertLessThanOrEqual(p.count, SpeechText.maxHan, p) }
        XCTAssertEqual(pieces.joined(), s, "nothing is lost or reordered")
        XCTAssertTrue(pieces.first!.hasSuffix("，"), "cut after a comma, not mid-word")
    }

    func testALongEnglishSentenceKeepsToItsLimit() {
        let s = Array(repeating: "word", count: 60).joined(separator: " ") + "."
        let pieces = SpeechText.chunks(s)
        XCTAssertGreaterThan(pieces.count, 1)
        for p in pieces { XCTAssertLessThanOrEqual(p.count, SpeechText.maxLatin) }
    }

    func testPunctuationAloneRidesWithTheSentenceBefore() {
        XCTAssertEqual(SpeechText.chunks("等一下。\n……"), ["等一下。……"])
        XCTAssertEqual(SpeechText.chunks("……"), [])
    }

    func testThePhoneVoiceIsChineseUnlessPlainlyEnglish() {
        XCTAssertEqual(SpeechText.language(of: "好的"), "zh-CN")
        XCTAssertEqual(SpeechText.language(of: "OK, 我知道了"), "zh-CN")
        XCTAssertEqual(SpeechText.language(of: "Sounds good."), "en-US")
    }

    // MARK: The reader

    func testTheMacReadsEveryPieceInOrder() async {
        let (voice, sink) = make()
        let mac = FakeMac()
        XCTAssertTrue(voice.speak(id: "m1", text: "一。二。三。", source: mac))
        XCTAssertEqual(voice.phase(of: "m1"), .loading)
        XCTAssertEqual(voice.phase(of: "m2"), .idle)
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "play:一。", "play:二。", "play:三。", "end"])
        XCTAssertNil(voice.activeId)
        XCTAssertEqual(voice.phase, .idle)
    }

    func testSpeakingStartsWithTheFirstSoundNotTheWholeReply() async {
        let (voice, sink) = make()
        sink.holdPlayback = true
        voice.speak(id: "m1", text: "一。二。", source: FakeMac())
        await until { sink.log.contains("play:一。") }
        XCTAssertEqual(voice.phase, .speaking)
        XCTAssertFalse(sink.log.contains("play:二。"))
    }

    func testTappingTheSpeakerAgainStops() async {
        let (voice, sink) = make()
        sink.holdPlayback = true
        voice.toggle(id: "m1", text: "一。二。", source: FakeMac())
        await until { sink.log.contains("play:一。") }
        voice.toggle(id: "m1", text: "一。二。", source: FakeMac())
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertNil(voice.activeId)
        sink.holdPlayback = false
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(sink.log, ["begin", "play:一。", "halt", "end"], "the rest is never played")
    }

    func testAnotherSpeakerStopsTheFirstAndReadsItsOwn() async {
        let (voice, sink) = make()
        sink.holdPlayback = true
        voice.toggle(id: "m1", text: "一。二。", source: FakeMac())
        await until { sink.log.contains("play:一。") }
        sink.holdPlayback = false
        voice.toggle(id: "m2", text: "三。", source: FakeMac())
        XCTAssertEqual(voice.activeId, "m2")
        await finished(voice)
        XCTAssertFalse(sink.log.contains("play:二。"))
        XCTAssertEqual(Array(sink.log.suffix(2)), ["play:三。", "end"])
    }

    func testNoMacVoiceFallsBackToThePhonesForTheWholeReply() async {
        let (voice, sink) = make()
        let mac = FakeMac(failing: true)
        voice.speak(id: "m1", text: "一。二。", source: mac)
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "say:一。", "say:二。", "end"])
        XCTAssertNotNil(voice.macQuietUntil)
        // While it is known to be down, the next reply doesn't wait on it.
        // (Let the cancelled lookahead fetches land before counting.)
        try? await Task.sleep(for: .milliseconds(100))
        let before = await mac.calls
        voice.speak(id: "m2", text: "三。", source: mac)
        await finished(voice)
        let after = await mac.calls
        XCTAssertEqual(before, after)
        XCTAssertEqual(Array(sink.log.suffix(2)), ["say:三。", "end"])
    }

    func testThePhonesVoiceSettingNeverWaitsOnTheMac() async {
        let (voice, sink) = make()
        voice.phoneFirst = { true }
        let mac = FakeMac()
        voice.speak(id: "m1", text: "一。二。", source: mac)
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "say:一。", "say:二。", "end"])
        let calls = await mac.calls
        XCTAssertEqual(calls, 0)
    }

    func testAMacFailingMidwayHandsTheRestToThePhone() async {
        let (voice, sink) = make()
        voice.speak(id: "m1", text: "一。二。三。", source: FakeMac(failOn: ["二。"]))
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "play:一。", "say:二。", "say:三。", "end"])
    }

    func testASlowMacIsNotWaitedOnForever() async {
        let (voice, sink) = make()
        voice.pieceTimeout = .milliseconds(50)
        voice.speak(id: "m1", text: "一。", source: FakeMac(delay: .seconds(5)))
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "say:一。", "end"])
    }

    func testAClipThatWontPlayIsSaidInstead() async {
        let (voice, sink) = make()
        sink.unplayable = true
        voice.speak(id: "m1", text: "一。", source: FakeMac())
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "say:一。", "end"])
    }

    func testNothingStartsWhileTheMicrophoneIsOpen() {
        let (voice, sink) = make()
        voice.micBusy = { true }
        XCTAssertFalse(voice.speak(id: "m1", text: "一。", source: FakeMac()))
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertEqual(sink.log, [])
    }

    func testNothingToSayStartsNothing() {
        let (voice, sink) = make()
        XCTAssertFalse(voice.speak(id: "m1", text: "```\ncode\n```", source: FakeMac()))
        XCTAssertEqual(sink.log, [])
    }

    func testStopWhenIdleTouchesNothing() {
        let (voice, sink) = make()
        voice.stop()
        XCTAssertEqual(sink.log, [])
    }

    // MARK: Voice in, voice out

    func testASpokenMessagesReplyIsReadWhenTheTurnEnds() async {
        let (voice, sink) = make()
        let before = [msg("a0", .assistant, "早。"), msg("u1", .user, "明天几点开会")]
        voice.expectReply(thread: "t", messages: before)
        // The turn hasn't produced anything yet: keep waiting.
        XCTAssertNil(voice.turnEnded(thread: "t", messages: before, source: FakeMac()))
        XCTAssertTrue(voice.isAwaitingReply(thread: "t"))
        let after = before + [msg("a1", .assistant, "十点。"), msg("a2", .assistant, "在三楼。")]
        XCTAssertEqual(voice.turnEnded(thread: "t", messages: after, source: FakeMac()), "a2")
        XCTAssertFalse(voice.isAwaitingReply(thread: "t"))
        await finished(voice)
        XCTAssertEqual(sink.log, ["begin", "play:十点。", "play:在三楼。", "end"], "her earlier words are not read again")
    }

    func testATypedMessageIsNotReadOut() {
        let (voice, sink) = make()
        voice.expectReply(thread: "t", messages: [])
        voice.forgetReply(thread: "t")
        XCTAssertNil(voice.turnEnded(thread: "t", messages: [msg("a1", .assistant, "好。")], source: FakeMac()))
        XCTAssertEqual(sink.log, [])
    }

    func testTheSettingOffLeavesOnlyTheSpeaker() {
        let (voice, sink) = make()
        voice.autoRead = { false }
        voice.expectReply(thread: "t", messages: [])
        XCTAssertNil(voice.turnEnded(thread: "t", messages: [msg("a1", .assistant, "好。")], source: FakeMac()))
        XCTAssertFalse(voice.isAwaitingReply(thread: "t"), "the wait is over either way")
        XCTAssertEqual(sink.log, [])
    }

    func testReadingAloudIsOffUntilTurnedOn() {
        let defaults = UserDefaults(suiteName: "VoiceOutTests.autoRead")!
        defaults.removePersistentDomain(forName: "VoiceOutTests.autoRead")
        XCTAssertFalse(VoiceOut.autoReadSetting(in: defaults), "never set: off")
        defaults.set(true, forKey: VoiceOut.autoReadKey)
        XCTAssertTrue(VoiceOut.autoReadSetting(in: defaults))
        defaults.set(false, forKey: VoiceOut.autoReadKey)
        XCTAssertFalse(VoiceOut.autoReadSetting(in: defaults))
        defaults.removePersistentDomain(forName: "VoiceOutTests.autoRead")
    }

    func testTheSpeakerReadsWithTheSettingOff() async {
        let (voice, sink) = make()
        voice.autoRead = { false }
        XCTAssertTrue(voice.speak(id: "m1", text: "好。", source: FakeMac()))
        await until { sink.log.contains("end") }
        XCTAssertEqual(sink.log, ["begin", "play:好。", "end"])
    }

    func testAReplyLongAfterIsNotReadOut() {
        let (voice, sink) = make()
        var clock = Date()
        voice.now = { clock }
        voice.expectReply(thread: "t", messages: [])
        clock += VoiceOut.replyWindow + 1
        XCTAssertNil(voice.turnEnded(thread: "t", messages: [msg("a1", .assistant, "好。")], source: FakeMac()))
        XCTAssertEqual(sink.log, [])
    }

    func testOnlyTheWaitingThreadIsRead() {
        let (voice, _) = make()
        voice.expectReply(thread: "t", messages: [])
        XCTAssertNil(voice.turnEnded(thread: "other", messages: [msg("a1", .assistant, "好。")], source: FakeMac()))
        XCTAssertTrue(voice.isAwaitingReply(thread: "t"))
    }

    func testHiddenAndEmptyRepliesAreNotRead() {
        let repeatMsg = ChatMessage(.parse(#"{"id":"a2","threadId":"t","message":{"role":"assistant","parts":[{"type":"text","text":"十点。"}]},"metadata":{"personalDuplicateOf":"a1"}}"#)!)!
        let replies = VoiceOut.replies(in: [msg("a1", .assistant, "十点。"), repeatMsg, msg("a3", .assistant, "")], after: [])
        XCTAssertEqual(replies.map(\.id), ["a1"])
    }

    func testLeavingStopsTheReadingAndTheWait() async {
        let (voice, sink) = make()
        sink.holdPlayback = true
        voice.expectReply(thread: "t", messages: [])
        voice.speak(id: "m1", text: "一。", source: FakeMac())
        await until { sink.log.contains("play:一。") }
        voice.leave(thread: "t")
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertFalse(voice.isAwaitingReply(thread: "t"))
        XCTAssertEqual(Array(sink.log.suffix(2)), ["halt", "end"])
    }

    // MARK: Helpers

    private func make() -> (VoiceOut, FakeSink) {
        let sink = FakeSink()
        let voice = VoiceOut(sink: sink)
        voice.micBusy = { false }
        voice.autoRead = { true }
        voice.phoneFirst = { false }
        return (voice, sink)
    }

    private func msg(_ id: String, _ role: MessageRole, _ text: String) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id), "threadId": .string("t"),
            "message": .object(["role": .string(role.rawValue), "parts": .array([.object(["type": .string("text"), "text": .string(text)])])]),
        ]))!
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition(), "timed out")
    }

    private func finished(_ voice: VoiceOut) async {
        await until { voice.phase == .idle && voice.activeId == nil }
    }
}

private actor FakeMac: VoiceSource {
    private let failing: Bool
    private let failOn: Set<String>
    private let delay: Duration?
    private(set) var calls = 0

    init(failing: Bool = false, failOn: Set<String> = [], delay: Duration? = nil) {
        self.failing = failing
        self.failOn = failOn
        self.delay = delay
    }

    func audio(for text: String) async throws -> Data {
        calls += 1
        if let delay { try await Task.sleep(for: delay) }
        if failing || failOn.contains(text) { throw URLError(.cannotConnectToHost) }
        return Data(text.utf8)
    }
}

@MainActor
private final class FakeSink: VoiceSink {
    var log: [String] = []
    /// A clip plays until halted.
    var holdPlayback = false
    var unplayable = false
    private var held: CheckedContinuation<Void, Never>?

    func begin() -> Bool {
        log.append("begin")
        return true
    }

    func play(_ audio: Data) async -> Bool {
        guard !unplayable else { return false }
        log.append("play:" + String(decoding: audio, as: UTF8.self))
        if holdPlayback { await withCheckedContinuation { held = $0 } }
        return true
    }

    func say(_ text: String) async { log.append("say:" + text) }

    func halt() {
        log.append("halt")
        held?.resume()
        held = nil
    }

    func end() { log.append("end") }
}
