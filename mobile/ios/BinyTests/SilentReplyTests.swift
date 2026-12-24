import XCTest
@testable import Biny

/// A reply of just "（无输出）" draws nothing, in any conversation; the same
/// cases as shared/lib/noOutputReply.test.ts, desktop-native and Android.
final class SilentReplyTests: XCTestCase {
    private func cases() throws -> JSONValue {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/lib/noOutputReply.cases.json")
        return try XCTUnwrap(JSONValue.parse(String(contentsOf: url, encoding: .utf8)))
    }

    func testSharedTextCases() throws {
        guard case .array(let texts)? = try cases()["text"] else { return XCTFail("no text cases") }
        XCTAssertGreaterThanOrEqual(texts.count, 20)
        for c in texts {
            let t = c["text"]?.string ?? ""
            XCTAssertEqual(ChatMessage.isWholeNoOutputSentinel(t), c["whole"]?.bool, "whole: \(t)")
            XCTAssertEqual(ChatMessage.couldBecomeNoOutputSentinel(t), c["prefix"]?.bool, "prefix: \(t)")
            XCTAssertEqual(ChatMessage.isNoOutputSentinel(t), c["any"]?.bool, "any: \(t)")
        }
    }

    func testSharedMessageCases() throws {
        guard case .array(let messages)? = try cases()["messages"] else { return XCTFail("no message cases") }
        XCTAssertGreaterThanOrEqual(messages.count, 8)
        for c in messages {
            let name = c["name"]?.string ?? "?"
            let json: JSONValue = .object([
                "id": "m", "threadId": "t", "createdAt": "2026-11-28T07:00:00.000Z",
                "message": .object(["id": "m", "role": c["role"] ?? .null, "parts": c["parts"] ?? .array([])]),
                "metadata": c["metadata"] ?? .object([:]),
            ])
            let m = try XCTUnwrap(ChatMessage(json), name)
            XCTAssertEqual(m.isSilentReply, c["silent"]?.bool, name)
            XCTAssertEqual(m.isSilentReply(streaming: true), c["silentStreaming"]?.bool, "\(name) (streaming)")
        }
    }
}
