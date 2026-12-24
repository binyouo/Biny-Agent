import XCTest
@testable import Biny

/// Code in a message you typed reads as code in its bubble (Discord: humorce).
@MainActor
final class UserCodeTests: XCTestCase {
    func testFenceAndInlineCode() {
        let runs = UserCode.runs("```\nhello world!\n```\n`hello world!`\nWhat is these?")
        XCTAssertEqual(runs, [
            .init(text: "hello world!", code: true),
            .init(text: "\n", code: false),
            .init(text: "hello world!", code: true),
            .init(text: "\nWhat is these?", code: false),
        ])
    }

    func testPlainTextIsOneRun() {
        XCTAssertEqual(UserCode.runs("no code here"), [.init(text: "no code here", code: false)])
        // A lone backtick stays as typed.
        XCTAssertEqual(UserCode.runs("the (`) key"), [.init(text: "the (`) key", code: false)])
    }

    func testFenceKeepsItsLinesAndLanguageLineGoes() {
        let runs = UserCode.runs("run:\n```sh\nls -la\ncd ~/a\n```\ndone")
        XCTAssertEqual(runs, [
            .init(text: "run:\n", code: false),
            .init(text: "ls -la\ncd ~/a", code: true),
            .init(text: "\ndone", code: false),
        ])
    }

    func testUnclosedFenceIsCodeToTheEnd() {
        XCTAssertEqual(UserCode.runs("```\nhalf"), [.init(text: "half", code: true)])
    }

    func testFenceIsABlockOfItsOwn() {
        XCTAssertEqual(UserCode.parts("```\nline 0\nline 1\nline 2\n```"), [.fence("line 0\nline 1\nline 2")])
        XCTAssertEqual(UserCode.parts("run:\n```sh\nls\n```\n`x` done"), [.text("run:"), .fence("ls"), .text("`x` done")])
        XCTAssertEqual(UserCode.parts("no fence, `x`"), [.text("no fence, `x`")])
        XCTAssertEqual(UserCode.parts("```\nhalf"), [.fence("half")])
    }

    func testWindowsLineEnds() {
        let typed = "Sent from Windows:\r\n```\r\nGET /api/threads/<id>\r\nDELETE /api/messages/<id>\r\n```\r\n`x` done"
        XCTAssertEqual(UserCode.parts(typed), [.text("Sent from Windows:"), .fence("GET /api/threads/<id>\nDELETE /api/messages/<id>"), .text("`x` done")])
        XCTAssertEqual(UserCode.runs("a\r\n`b`\rc"), [.init(text: "a\n", code: false), .init(text: "b", code: true), .init(text: "\nc", code: false)])
    }

    func testNoLinkInsideCode() {
        let a = MentionTextLinks.linked("open `https://biny.online` or https://biny.online/docs")
        let links = a.runs.compactMap { $0.link?.absoluteString }
        XCTAssertEqual(links, ["https://biny.online/docs"])
        XCTAssertEqual(String(a.characters), "open https://biny.online or https://biny.online/docs")
    }
}
