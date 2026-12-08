@testable import BinyMobile
import XCTest

@MainActor
final class LocalStateTests: XCTestCase {
    private let computer = "test-computer-\(UUID().uuidString)"

    override func tearDown() async throws {
        await MainActor.run { LocalState.forget(computerId: computer) }
    }

    func testHistorySwipeWalksOlderThenNewerAndClearsPastTheNewest() {
        let history = ["first", "second", "third"]
        var cursor = HistoryCursor()
        XCTAssertEqual(cursor.older(current: "", history: history), "third")
        XCTAssertEqual(cursor.older(current: "third", history: history), "second")
        XCTAssertEqual(cursor.older(current: "second", history: history), "first")
        XCTAssertEqual(cursor.older(current: "first", history: history), "first", "stays on the oldest")
        XCTAssertEqual(cursor.newer(current: "first", history: history), "second")
        XCTAssertEqual(cursor.newer(current: "second", history: history), "third")
        XCTAssertEqual(cursor.newer(current: "third", history: history), "", "past the newest the composer is empty again")
        XCTAssertNil(cursor.newer(current: "", history: history), "nothing newer once back at the start")
    }

    func testHistorySwipeLeavesTypedTextAlone() {
        let history = ["first", "second"]
        var cursor = HistoryCursor()
        XCTAssertNil(cursor.older(current: "draft in progress", history: history), "a composer with text does not start browsing")
        XCTAssertEqual(cursor.older(current: "", history: history), "second")
        XCTAssertNil(cursor.newer(current: "second, edited", history: history), "editing the shown entry stops browsing")
        XCTAssertNil(cursor.older(current: "second, edited", history: history))
    }

    func testOutboxKeepsOneRecordPerIdAndForgettingTheComputerClearsIt() {
        let item = OutboxItem(id: "m1", text: "hello", attachments: [], at: .now, attempts: 0)
        LocalState.upsertOutbox(item, computerId: computer, sessionId: "s1")
        var retried = item
        retried.attempts = 1
        LocalState.upsertOutbox(retried, computerId: computer, sessionId: "s1")
        XCTAssertEqual(LocalState.outbox(computerId: computer, sessionId: "s1").map(\.attempts), [1])
        XCTAssertEqual(LocalState.outbox(computerId: computer, sessionId: "s2"), [], "sessions are kept apart")

        let stale = OutboxItem(id: "m0", text: "old", attachments: [], at: Date.now.addingTimeInterval(-8 * 24 * 3600), attempts: 0)
        LocalState.upsertOutbox(stale, computerId: computer, sessionId: "s1")
        XCTAssertEqual(LocalState.outbox(computerId: computer, sessionId: "s1").map(\.id), ["m1"], "items older than a week are dropped")

        LocalState.setDraft("unsent", computerId: computer, sessionId: "s1")
        LocalState.forget(computerId: computer)
        XCTAssertEqual(LocalState.outbox(computerId: computer, sessionId: "s1"), [])
        XCTAssertNil(LocalState.draft(computerId: computer, sessionId: "s1"))
    }

    func testBlankDraftsAreNotKept() {
        LocalState.setDraft("hello", computerId: computer, sessionId: "s1")
        XCTAssertEqual(LocalState.draft(computerId: computer, sessionId: "s1"), "hello")
        LocalState.setDraft("  \n", computerId: computer, sessionId: "s1")
        XCTAssertNil(LocalState.draft(computerId: computer, sessionId: "s1"))
    }

    func testRepliesAreReadWithoutCodeOrMarkup() {
        XCTAssertEqual(VoiceSettings.plain("**Done.** See [the docs](https://example.com).\n```ts\nconst x = 1\n```"), "Done. See the docs.\n（代码略）")
    }
}
