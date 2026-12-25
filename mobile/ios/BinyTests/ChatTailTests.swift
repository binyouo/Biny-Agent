import XCTest
@testable import Biny

final class ChatTailTests: XCTestCase {
    /// ChatView takes the stamp set once per render and hands it to every
    /// row; this pins what that one walk yields.
    func testStampsOpenTheConversationAndFollowAQuietHalfHour() {
        func at(_ id: String, _ minutes: Int, _ role: MessageRole = .user) -> ChatMessage {
            let iso = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_800_000_000 + Double(minutes) * 60))
            return ChatMessage(.object(["id": .string(id), "createdAt": .string(iso), "message": .object(["role": .string(role.rawValue), "parts": [["type": "text", "text": "hi"]]])]))!
        }
        let m = [at("a", 0), at("b", 5, .assistant), at("c", 40), at("d", 69, .assistant), at("e", 100)]
        XCTAssertEqual(PersonalStamp.stamped(m), ["a", "c", "e"])
        XCTAssertEqual(PersonalStamp.stamped([ChatMessage]()), [])
    }

    /// The personal conversation keeps its newest message on the composer
    /// after a send: no hold, so putting the keyboard away leaves no blank
    /// under it. Agent chats keep the held exchange.
    func testOnlyAgentChatsHoldTheSentExchange() {
        XCTAssertFalse(ChatView.holdsSentExchange(personal: true))
        XCTAssertTrue(ChatView.holdsSentExchange(personal: false))
    }

    /// ChatView must stay backed by the flat UICollectionView list and never
    /// regress to SwiftUI's LazyVStack + eager-tail split.
    func testChatViewUsesFlatCollectionView() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny/Chat/ChatView.swift")
        let src = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(src.contains("ChatCollectionView("))
        XCTAssertFalse(src.contains("LazyVStack("), "ChatView must not regress to SwiftUI LazyVStack")
        XCTAssertFalse(src.contains("rescueBlankRows"), "ChatView must not tear down and recreate the list to hide blank rows")
    }
}
