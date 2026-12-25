import XCTest
@testable import Biny

/// The personal conversation's time stamps: one opens each run of messages
/// that are no more than half an hour apart, whatever the messages are.
/// (yetone, 2026-11-25: a herdr card, its reply and three files sent in a
/// row each showed a time of their own.)
final class PersonalStampTests: XCTestCase {
    private func at(_ id: String, _ minutes: Double, _ role: MessageRole = .assistant,
                    text: String? = "hi", meta: [String: JSONValue] = [:]) -> ChatMessage {
        let iso = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_800_000_000 + minutes * 60))
        let parts: [JSONValue] = text.map { [["type": "text", "text": .string($0)]] } ?? []
        return ChatMessage(.object([
            "id": .string(id), "createdAt": .string(iso), "metadata": .object(meta),
            "message": .object(["role": .string(role.rawValue), "parts": .array(parts)]),
        ]))!
    }

    private func file(_ path: String, _ title: String) -> [String: JSONValue] {
        ["endResources": [["type": "file", "path": .string(path), "title": .string(title)]]]
    }

    func testMessagesInARowShareOneStamp() {
        let m = [at("u", 0, .user), at("a", 1), at("b", 2), at("c", 2.5), at("d", 29)]
        XCTAssertEqual(PersonalStamp.stamped(m), ["u"])
    }

    func testAQuietHalfHourOpensANewStamp() {
        // Each gap is read from the message before, not from the stamp.
        let m = [at("a", 0), at("b", 20), at("c", 40), at("d", 71), at("e", 80), at("f", 200, .user)]
        XCTAssertEqual(PersonalStamp.stamped(m), ["a", "d", "f"])
    }

    /// The screenshot's run: her reply, a herdr chat's report (a card
    /// message), three files it sent, then the user. One stamp, on the first.
    func testCardsAndFilesBetweenRepliesTakeNoStampOfTheirOwn() {
        let herdr: [String: JSONValue] = ["personal": ["type": "message", "kind": "dispatch", "status": "done", "title": "herdr · hunch"]]
        let m = [
            at("reply", 0),
            at("card", 4.5, meta: herdr),
            at("f1", 5, text: nil, meta: file("/Users/me/hunch/01-guess.mp4", "01-guess.mp4")),
            at("f2", 5.1, text: nil, meta: file("/Users/me/hunch/02-scan-menu.mp4", "02-scan-menu.mp4")),
            at("f3", 5.1, text: nil, meta: file("/Users/me/hunch/03-progress.mp4", "03-progress.mp4")),
            at("u", 6, .user),
        ]
        XCTAssertEqual(PersonalStamp.stamped(m), ["reply"])
        // After a quiet hour, a file alone opens the next run.
        XCTAssertEqual(PersonalStamp.stamped(m + [at("f4", 70, text: nil, meta: file("/Users/me/x.pdf", "x.pdf"))]), ["reply", "f4"])
    }

    /// A row that draws nothing never carries a stamp (it showed as a time
    /// with nothing under it), and doesn't move the clock either.
    func testBlankRowsTakeNoStampAndDontMoveTheClock() {
        let m = [
            at("a", 0),
            at("nudge", 40, .user, meta: ["personalNudge": true]),
            at("empty", 45, text: nil),
            at("blank", 50, text: "  \n"),
            at("b", 55),
        ]
        XCTAssertEqual(PersonalStamp.stamped(m), ["a", "b"])
        XCTAssertTrue(m[1].isBlankInPersonalChat)
        XCTAssertTrue(m[2].isBlankInPersonalChat)
        XCTAssertFalse(m[4].isBlankInPersonalChat)
        XCTAssertEqual(PersonalStamp.stamped([ChatMessage]()), [])
    }

    func testEndResourcesReadAsTheDesktopWritesThem() {
        let m = at("f", 0, text: nil, meta: ["endResources": [
            ["type": "file", "path": "/Users/me/hunch/01-guess.mp4", "title": "01-guess.mp4", "description": "01 猜词流程"],
            ["type": "file", "path": "/Users/me/hunch/01-guess.mp4"],
            ["type": "file", "path": "relative/nope.txt"],
            ["type": "file", "path": "/Users/me/shot.png"],
            ["type": "website", "target": "https://biny.online/docs"],
            ["type": "website", "target": "http://localhost:5173"],
        ]])
        let r = m.endResources
        XCTAssertEqual(r.map(\.target), ["/Users/me/hunch/01-guess.mp4", "/Users/me/shot.png", "https://biny.online/docs", "http://localhost:5173"])
        XCTAssertEqual(r[0].name, "01-guess.mp4")
        XCTAssertEqual(r[0].detail, "01 猜词流程")
        XCTAssertEqual(r[0].route, "/api/files-abs-binary?path=/Users/me/hunch/01-guess.mp4")
        XCTAssertFalse(r[0].isImage)
        XCTAssertTrue(r[1].isImage)
        XCTAssertEqual(r[2].webURL?.absoluteString, "https://biny.online/docs")
        XCTAssertNil(r[3].webURL)
        XCTAssertFalse(m.isBlankInPersonalChat)
        // Only a reply hands files over.
        XCTAssertEqual(at("u", 0, .user, meta: file("/a/b.pdf", "b.pdf")).endResources, [])
    }
}
