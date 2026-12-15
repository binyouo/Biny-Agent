@testable import BinyMobile
import XCTest

final class TimelineMergeTests: XCTestCase {
    private func turn(_ id: String, message: String? = nil, reply: String = "") -> TimelineTurn {
        TimelineTurn(id: id, user: "q", userMessageId: message, assistant: reply, reasoning: "", status: "completed", tools: [], steps: [],
                     error: nil, durationMs: nil, model: nil, timestamp: nil, userAttachments: nil, automated: nil,
                     assistantMessageId: nil, notice: nil, userReactions: nil, assistantReactions: nil)
    }

    private func ids(_ turns: [TimelineTurn]?) -> [String]? { turns?.map(\.id) }

    func testLatestPageReplacesFromItsFirstTurnAndKeepsEarlierLoadedTurns() {
        // 本地已向上翻过两轮（a、b），最近一页从 c 开始，c、d 有更新、e 是新的一轮。
        let current = [turn("a"), turn("b"), turn("c"), turn("d", reply: "old")]
        let page = [turn("c"), turn("d", reply: "new"), turn("e")]
        let merged = TimelineMerge.latest(page, onto: current)
        XCTAssertEqual(ids(merged), ["a", "b", "c", "d", "e"])
        XCTAssertEqual(merged?[3].assistant, "new", "the latest page wins for turns it covers")
    }

    func testLatestPageMatchesALiveTurnByItsUserMessageId() {
        // 实时投影的回合 id 与落盘后不同，用户消息 id 相同即同一轮。
        let current = [turn("a"), turn("live-1", message: "m1", reply: "partial")]
        let page = [turn("turn-9", message: "m1", reply: "final"), turn("e")]
        XCTAssertEqual(ids(TimelineMerge.latest(page, onto: current)), ["a", "turn-9", "e"])
    }

    func testLatestPageThatDoesNotOverlapAsksForAFullReplace() {
        XCTAssertNil(TimelineMerge.latest([turn("a")], onto: nil), "first read")
        XCTAssertNil(TimelineMerge.latest([turn("x"), turn("y")], onto: [turn("a"), turn("b")]), "more new turns than one page")
        XCTAssertNil(TimelineMerge.latest([], onto: [turn("a")]), "an empty page has nothing to anchor on")
    }

    func testEarlierPageIsInsertedInFrontWithoutDuplicatingLoadedTurns() {
        let current = [turn("c", reply: "local"), turn("d")]
        let page = [turn("a"), turn("b"), turn("c", reply: "stale")]
        let merged = TimelineMerge.earlier(page, before: current)
        XCTAssertEqual(ids(merged), ["a", "b", "c", "d"])
        XCTAssertEqual(merged[2].assistant, "local", "turns already loaded stay as they are")
    }

    func testPushedTurnReplacesTheSameTurnOrIsAppended() {
        let current = [turn("a"), turn("live-1", message: "m1", reply: "partial")]
        XCTAssertEqual(TimelineMerge.upsert(turn("live-1", message: "m1", reply: "more"), into: current).map(\.assistant), ["", "more"])
        XCTAssertEqual(ids(TimelineMerge.upsert(turn("turn-9", message: "m1"), into: current)), ["a", "turn-9"])
        XCTAssertEqual(ids(TimelineMerge.upsert(turn("b"), into: current)), ["a", "live-1", "b"])
        // 两轮都没有用户消息 id（例如定时触发）时不能因 nil 相等被当成同一轮。
        XCTAssertEqual(ids(TimelineMerge.upsert(turn("auto-2"), into: [turn("auto-1")])), ["auto-1", "auto-2"])
    }
}
