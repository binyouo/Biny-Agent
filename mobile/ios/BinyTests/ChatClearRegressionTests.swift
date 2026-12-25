import XCTest
@testable import Biny

/// Regression tests for Biny chat message-list clear & blank-detection bugs:
/// 1. First load must reconcile against live/optimistic rows (never `prev: nil`).
/// 2. Out-of-order concurrent fetches must be dropped by monotonic ticket seq.
/// 3. Empty `slotId` must never truncate the message list.
/// 4. `ScrollMemo` must isolate generations across rebuilds and track stable
///    `sendKey` (`r.id`) across optimistic→server replacement.
@MainActor
final class ChatClearRegressionTests: XCTestCase {
    private func msg(_ id: String, role: MessageRole = .assistant, text: String = "hi", meta: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([["type": "text", "text": .string(text)]])]),
            "metadata": meta,
        ]))!
    }

    func testFirstLoadKeepsLiveAndOptimisticMessages() {
        var ledger = ThreadLedger()
        let t0 = Date(timeIntervalSince1970: 1_000)
        let ticket = ledger.beginFetch(at: t0)
        let opt = msg("optimistic-1", role: .user, text: "hello")
        let streamed = msg("a2", role: .assistant, text: "streaming reply")
        ledger.markLiveWrite("a2", at: t0.addingTimeInterval(1))

        let applied = ledger.applyFetch(
            ticket: ticket,
            prev: [opt, streamed],
            snapshot: [msg("u1", role: .user), msg("a1")],
            snapshotPath: ["u1", "a1"],
            livePath: ["a2"]
        )
        XCTAssertEqual(applied?.messages.map(\.id), ["u1", "a1", "optimistic-1", "a2"])
        XCTAssertEqual(applied?.activePath, ["u1", "a1", "a2"])
    }

    func testOutOfOrderFetchIsDropped() {
        var ledger = ThreadLedger()
        let t0 = Date(timeIntervalSince1970: 1_000)
        let older = ledger.beginFetch(at: t0)
        let newer = ledger.beginFetch(at: t0.addingTimeInterval(1))

        let n = ledger.applyFetch(
            ticket: newer,
            prev: [],
            snapshot: [msg("u1", role: .user), msg("a1"), msg("u2", role: .user), msg("a2")],
            snapshotPath: ["u1", "a1", "u2", "a2"],
            livePath: []
        )
        XCTAssertEqual(n?.messages.map(\.id), ["u1", "a1", "u2", "a2"])

        let stale = ledger.applyFetch(
            ticket: older,
            prev: n?.messages ?? [],
            snapshot: [msg("u1", role: .user)],
            snapshotPath: ["u1"],
            livePath: n?.activePath ?? []
        )
        XCTAssertNil(stale, "an older fetch landing after a newer one must not clobber messages")
    }

    func testEmptySlotIdDoesNotTruncateMessageList() {
        var ledger = ThreadLedger()
        var list = [
            msg("u1", role: .user, meta: .object(["slotId": .string("")])),
            msg("a1", role: .assistant, meta: .object(["slotId": .string("")])),
        ]
        ledger.merge(msg("u2", role: .user, meta: .object(["slotId": .string("")])), into: &list)
        XCTAssertEqual(list.map(\.id), ["u1", "a1", "u2"])
    }

    func testWithHeldPrefixStopsWherePathDiverged() {
        var ledger = ThreadLedger()
        let t0 = Date(timeIntervalSince1970: 1_000)
        let held = [msg("u3", role: .user), msg("a4"), msg("u5", role: .user)]
        let newPath = ["u1", "a2", "u3", "a4b", "u5", "a6"]
        let w = ledger.withHeldPrefix(
            held: held,
            window: [msg("u5", role: .user), msg("a6")],
            offset: 4,
            serverPath: newPath,
            requestedAt: t0
        )
        XCTAssertEqual(w.snapshot.map(\.id), ["u5", "a6"])
        XCTAssertEqual(w.earlier, 4)

        // When matching the path, held rows before the window stay.
        let samePath = ["u1", "a2", "u3", "a4", "u5", "a6"]
        let kept = ledger.withHeldPrefix(
            held: held,
            window: [msg("u5", role: .user), msg("a6")],
            offset: 4,
            serverPath: samePath,
            requestedAt: t0
        )
        XCTAssertEqual(kept.snapshot.map(\.id), ["u3", "a4", "u5", "a6"])
        XCTAssertEqual(kept.earlier, 2)
    }

    func testScrollMemoGenerationIsolationAndSendKeyTracking() {
        let memo = ScrollMemo()
        // Optimistic bubble appears under its sendKey ("optimistic-7"), then
        // server echoes it with real id ("m-99", optimisticId: "optimistic-7").
        // Because RowKeys keeps the key "optimistic-7", leaving clears it cleanly.
        let opt = msg("optimistic-7", role: .user)
        let echoed = msg("m-99", role: .user, meta: .object(["optimisticId": .string("optimistic-7")]))
        XCTAssertEqual(opt.sendKey, echoed.sendKey)

        XCTAssertFalse(memo.row(opt.sendKey, shown: true, generation: 0))
        XCTAssertEqual(memo.shown, ["optimistic-7"])
        XCTAssertTrue(memo.row(echoed.sendKey, shown: false, generation: 0), "removing the last shown row must empty shown and signal blank check")
        XCTAssertTrue(memo.shown.isEmpty)

        // After a ScrollView rebuild bumps generation to 1, late `.onDisappear`
        // callbacks from generation 0 must not remove generation 1's visible rows.
        memo.resetShown(generation: 1)
        memo.row("row-1", shown: true, generation: 1)
        XCTAssertFalse(memo.row("row-1", shown: false, generation: 0), "stale generation teardown must be ignored")
        XCTAssertEqual(memo.shown, ["row-1"])
    }
}
