import XCTest
@testable import Biny

/// The chat, read from the agent's session file, has it at work on its next
/// step with no call waiting: the "Waiting for you" card stays away whatever
/// the screen says (agy "Generating…" with the message above its input box
/// read as a choice, X: @Orz_C). As the desktop's herdr.ChatBusy.
final class AgentChatBusyTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_796_653_200)

    private func item(_ kind: String, ago: TimeInterval?, tool done: Bool? = nil) -> HerdrChatItem {
        var j: [String: JSONValue] = ["id": .string(UUID().uuidString), "kind": .string(kind)]
        if let ago { j["time"] = .string(ISO8601DateFormatter().string(from: now.addingTimeInterval(-ago))) }
        if let done { j["tool"] = .object(["id": .string("t1"), "name": .string("Bash"), "done": .bool(done)]) }
        return HerdrChatItem(.object(j))!
    }

    func testAtWork() {
        let user = item("user", ago: 5)
        XCTAssertTrue(HerdrChatItem.busy([user], now: now))
        XCTAssertTrue(HerdrChatItem.busy([user, item("thinking", ago: 1)], now: now))
        XCTAssertTrue(HerdrChatItem.busy([user, item("tool", ago: 1, tool: true)], now: now))
    }

    func testMayAsk() {
        let user = item("user", ago: 5)
        // "Run this command? 1. Yes…": the call is written before it waits.
        XCTAssertFalse(HerdrChatItem.busy([user, item("tool", ago: 1, tool: false)], now: now))
        XCTAssertFalse(HerdrChatItem.busy([user, item("assistant", ago: 1)], now: now))
        XCTAssertFalse(HerdrChatItem.busy([user, item("notice", ago: 1)], now: now))
        XCTAssertFalse(HerdrChatItem.busy([item("user", ago: 11 * 60)], now: now))
        XCTAssertFalse(HerdrChatItem.busy([item("user", ago: nil)], now: now))
        XCTAssertFalse(HerdrChatItem.busy([], now: now))
    }
}
