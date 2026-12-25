import XCTest
@testable import Biny

/// postmortem/364: per-message UI identity is the send identity
/// (`sendKey`), never the raw id. The id changes when the server's row
/// takes the sent bubble's place; a row keyed by it is built again, and
/// whatever it held (an appear animation, measured height, a scroll
/// anchor) starts over. On the desktop that replayed the sent bubble's
/// float-in, regressing again and again.
final class RowKeysTests: XCTestCase {
    private func message(_ id: String, role: MessageRole = .user, metadata: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([["type": "text", "text": "hello"]])]),
            "metadata": metadata,
        ]))!
    }

    func testTheEchoKeepsTheSentRowsKey() {
        var ledger = ThreadLedger()
        var list = [message("t1--u0"), message("t1--a0", role: .assistant)]
        ledger.merge(ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "hello", files: []), into: &list)
        let sent = RowKeys.keyed(list).map(\.id)
        XCTAssertEqual(sent.last, "optimistic-1")

        ledger.merge(message("t1--u1", metadata: ["optimisticId": "optimistic-1"]), into: &list)
        XCTAssertEqual(list.map(\.id), ["t1--u0", "t1--a0", "t1--u1"])
        XCTAssertEqual(RowKeys.keyed(list).map(\.id), sent, "the server's row is the same row")
        // A later fetch carries the optimisticId the server kept.
        let fetched = [message("t1--u0"), message("t1--a0", role: .assistant), message("t1--u1", metadata: ["optimisticId": "optimistic-1"])]
        XCTAssertEqual(RowKeys.keyed(fetched).map(\.id), sent)
    }

    func testScrollTargetsMapToRowKeys() {
        let list = [message("t1--u0"), message("t1--u1", metadata: ["optimisticId": "optimistic-1"])]
        XCTAssertEqual(RowKeys.key(of: "t1--u1", in: list), "optimistic-1")
        XCTAssertEqual(RowKeys.key(of: "t1--u0", in: list), "t1--u0")
        XCTAssertEqual(RowKeys.key(of: "gone", in: list), "gone")
    }

    func testKeysNeverRepeat() {
        let list = [
            message("optimistic-1"),
            message("t1--u1", metadata: ["optimisticId": "optimistic-1"]),
            message("t1--u2", metadata: ["optimisticId": "t1--u3"]),
            message("t1--u3"),
        ]
        let keys = RowKeys.keyed(list).map(\.id)
        XCTAssertEqual(keys, ["optimistic-1", "t1--u1", "t1--u3", "t1--u3#3"])
        XCTAssertEqual(Set(keys).count, keys.count)
    }

    /// The chat list never goes back to id-keyed rows.
    func testChatListRowsAreKeyedBySend() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny/Chat/ChatView.swift")
        let src = try String(contentsOf: url, encoding: .utf8)
        XCTAssertFalse(src.contains("ForEach(model.messages"), "chat rows must come from RowKeys.keyed (postmortem/364)")
        XCTAssertFalse(src.contains(".id(m.id)"), "a chat row's identity is its send key, not its id (postmortem/364)")
    }
}
