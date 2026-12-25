import XCTest
@testable import Biny

/// Telegram-style replies ride in `metadata.replyTo` with the same field
/// names the Mac uses (shared/lib/messageReply.ts).
final class ReplyToTests: XCTestCase {
    private func message(_ id: String, role: MessageRole, metadata: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([])]),
            "metadata": metadata,
        ]))!
    }

    func testStoredReplyIsReadFromMetadata() {
        let m = message("t1--u2", role: .user, metadata: [
            "replyTo": ["messageId": "t1--a1", "threadId": "t1", "role": "assistant", "excerpt": "Pick option B."],
        ])
        XCTAssertEqual(m.metadata.replyTo, ReplyTo(messageId: "t1--a1", threadId: "t1", role: .assistant, excerpt: "Pick option B."))
        XCTAssertNil(message("t1--u3", role: .user).metadata.replyTo)
        XCTAssertNil(message("t1--u4", role: .user, metadata: ["replyTo": ["excerpt": "no id"]]).metadata.replyTo)
    }

    func testReplyRoundTripsThroughJSON() {
        let r = ReplyTo(messageId: "t1--u1", threadId: "t1", role: .user, excerpt: "my own words")
        XCTAssertEqual(ReplyTo(r.json), r)
        XCTAssertEqual(r.json["role"]?.string, "user")
    }

    func testReplyingTakesOneLineAndCapsIt() {
        let a = message("t1--a1", role: .assistant)
        let r = ReplyTo(replyingTo: a, text: "First line\n\n  second   line ")!
        XCTAssertEqual(r.excerpt, "First line second line")
        XCTAssertEqual(r.role, .assistant)
        XCTAssertEqual(r.threadId, "t1")

        let long = ReplyTo(replyingTo: a, text: String(repeating: "x", count: 1000))!
        XCTAssertEqual(long.excerpt.count, ReplyTo.excerptMax)
        XCTAssertTrue(long.excerpt.hasSuffix("…"))
    }

    func testAnOptimisticBubbleCannotBeRepliedTo() {
        let bubble = ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "hi", files: [])
        XCTAssertNil(ReplyTo(replyingTo: bubble, text: "hi"))
    }

    func testOptimisticBubbleShowsItsQuoteAtOnce() {
        let r = ReplyTo(messageId: "t1--a1", threadId: "t1", role: .assistant, excerpt: "Pick option B.")
        let bubble = ChatMessage(optimisticId: "optimistic-2", threadId: "t1", text: "Go with that", files: [], replyTo: r)
        XCTAssertEqual(bubble.metadata.replyTo, r)
    }
}
