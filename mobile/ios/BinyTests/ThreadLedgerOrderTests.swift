import XCTest
@testable import Biny

/// A message the list held goes back where it stood, not at the end. A
/// fetch that lacked the user's message appended it below the reply
/// streaming to it; that reply, no longer last, read as the end of the
/// answer before it, its thinking as answer text, with the question under
/// it (X: @JonahFu, after a compaction). Mirrors shared/lib/threadStateLedger.test.ts.
final class ThreadLedgerOrderTests: XCTestCase {
    private func message(_ id: String, role: MessageRole = .user, metadata: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([["type": "text", "text": "hello"]])]),
            "metadata": metadata,
        ]))!
    }

    func testLiveWrittenMessageStaysBeforeTheRowsThatFollowedIt() {
        var ledger = ThreadLedger()
        let requestedAt = Date(timeIntervalSinceNow: -1)
        ledger.markLiveWrite("u2")
        let prev = [message("u1"), message("a1", role: .assistant), message("u2"), message("c1", role: .assistant), message("a2", role: .assistant)]
        let snapshot = [message("u1"), message("a1", role: .assistant), message("c1", role: .assistant), message("a2", role: .assistant)]
        let r = ledger.reconcile(prev: prev, snapshot: snapshot, requestedAt: requestedAt)
        XCTAssertEqual(r.dropped, [])
        XCTAssertEqual(r.messages.map(\.id), ["u1", "a1", "u2", "c1", "a2"])
    }

    func testUnclaimedOptimisticStaysInPlace() {
        var ledger = ThreadLedger()
        let prev = [message("a1", role: .assistant), message("optimistic-7", metadata: ["optimisticId": "optimistic-7"]), message("a2", role: .assistant)]
        let snapshot = [message("a1", role: .assistant), message("a2", role: .assistant)]
        let r = ledger.reconcile(prev: prev, snapshot: snapshot, requestedAt: Date())
        XCTAssertEqual(r.messages.map(\.id), ["a1", "optimistic-7", "a2"])
    }

    func testHeldMessageThatWasLastStaysLast() {
        var ledger = ThreadLedger()
        let prev = [message("a1", role: .assistant), message("optimistic-8", metadata: ["optimisticId": "optimistic-8"])]
        let snapshot = [message("a1", role: .assistant), message("a1b", role: .assistant)]
        let r = ledger.reconcile(prev: prev, snapshot: snapshot, requestedAt: Date())
        XCTAssertEqual(r.messages.map(\.id), ["a1", "a1b", "optimistic-8"])
    }
}
