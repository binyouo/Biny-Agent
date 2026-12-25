import XCTest
@testable import Biny

/// /new in a bot's chat, and the past chats in its menu (BotNewChat).
final class BotNewChatTests: XCTestCase {
    func testCommand() {
        XCTAssertEqual(BotNewChat.command("/new"), "")
        XCTAssertEqual(BotNewChat.command("  /New \n"), "")
        XCTAssertEqual(BotNewChat.command("/new plan the trip"), "plan the trip")
        XCTAssertEqual(BotNewChat.command("/new\nplan"), "plan")
        for other in ["", "new", "/news", "/new-page", "say /new", "/ne"] {
            XCTAssertNil(BotNewChat.command(other), other)
        }
    }

    private func thread(_ id: String, bot: String?, title: String, at: String) -> ChatThread {
        var j: [String: JSONValue] = ["id": .string(id), "title": .string(title), "updatedAt": .string(at)]
        if let bot { j["metadata"] = .object(["botDm": .object(["botId": .string(bot)])]) }
        return ChatThread(.object(j))!
    }

    func testPastChatsAreTheBotsOwnWithoutTheCurrentOne() {
        let mia = BotProfile(.object(["id": .string("mia"), "slug": .string("mia"), "name": .string("Mia"), "enabled": .bool(true),
                                      "dmThreadId": .string("now")]))!
        let threads = [
            thread("old", bot: "mia", title: "Mia · Trip", at: "2026-12-20T10:00:00.000Z"),
            thread("now", bot: "mia", title: "Mia", at: "2026-12-23T10:00:00.000Z"),
            thread("newer", bot: "mia", title: "Books", at: "2026-12-22T10:00:00.000Z"),
            thread("leo", bot: "leo", title: "Leo", at: "2026-12-22T10:00:00.000Z"),
            thread("mine", bot: nil, title: "Mia", at: "2026-12-22T10:00:00.000Z"),
        ]
        XCTAssertEqual(BotNewChat.past(mia, in: threads).map(\.id), ["newer", "old"])
        XCTAssertEqual(BotNewChat.title("Mia · Trip", of: mia), "Trip")
        XCTAssertEqual(BotNewChat.title("Books", of: mia), "Books")
    }
}
