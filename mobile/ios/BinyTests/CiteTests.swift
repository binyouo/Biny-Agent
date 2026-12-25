import XCTest
@testable import Biny

/// A cite (Quote on a selection) rides beside a reply as `metadata.cite`,
/// field for field the desktop's (desktop-native/internal/app/ct_cite.go).
@MainActor
final class CiteTests: XCTestCase {
    private func message(_ id: String, role: MessageRole = .user, metadata: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([])]),
            "metadata": metadata,
        ]))!
    }

    func testStoredCiteIsReadAndJoinsItsReply() {
        let m = message("u2", metadata: [
            "replyTo": ["messageId": "a0", "threadId": "t1", "role": "assistant", "excerpt": "target to 17.0"],
            "cite": ["messageId": "a0", "threadId": "t1", "text": "target to 17.0", "prefix": "…raised the iOS deployment ", "suffix": " and moved…"],
        ])
        let c = Cite(messageId: "a0", threadId: "t1", text: "target to 17.0", prefix: "…raised the iOS deployment ", suffix: " and moved…")
        XCTAssertEqual(m.metadata.cite, c)
        XCTAssertEqual(m.metadata.userCite, c)
        XCTAssertEqual(m.metadata.replyTo?.cite, c, "editing the message keeps its cite")
        XCTAssertEqual(Cite(c.json), c)
    }

    func testMissingOrMalformedCiteIsNil() {
        XCTAssertNil(message("u1").metadata.cite)
        XCTAssertNil(message("u1", metadata: ["cite": "nope"]).metadata.cite)
        XCTAssertNil(message("u1", metadata: ["cite": ["text": "no id"]]).metadata.cite)
        XCTAssertNil(message("u1", metadata: ["cite": ["messageId": "a0", "text": "  \n "]]).metadata.cite)
        XCTAssertNil(message("u1", metadata: ["cite": ["messageId": .string(String(repeating: "x", count: 201)), "text": "t"]]).metadata.cite)
        // Prefix and suffix are optional.
        XCTAssertEqual(message("u1", metadata: ["cite": ["messageId": "a0", "text": "t"]]).metadata.cite?.prefix, "")
    }

    func testCiteOfAnotherMessageThanTheReplyIsNotShown() {
        let m = message("u2", metadata: [
            "replyTo": ["messageId": "a1", "role": "assistant", "excerpt": "x"],
            "cite": ["messageId": "a0", "text": "x"],
        ])
        XCTAssertNil(m.metadata.userCite)
        XCTAssertNil(m.metadata.replyTo?.cite)
    }

    func testSentCiteRidesBesideTheReply() {
        var r = ReplyTo(messageId: "a0", threadId: "t1", role: .assistant, excerpt: "B")
        r.cite = Cite(messageId: "a0", threadId: "t1", text: "B", prefix: "Pick ", suffix: ".")
        XCTAssertNil(r.json["cite"], "older clients read a plain reply")
        let bubble = ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "ok", files: [], replyTo: r)
        XCTAssertEqual(bubble.metadata.raw["cite"]?["text"]?.string, "B")
        XCTAssertEqual(bubble.metadata.userCite, r.cite)
    }

    /// The desktop's TestCtContextTrim cases.
    func testContextTrim() {
        let cases: [(String, String, String, String, String)] = [
            ("short", "Run ", " now.", "Run", "now."),
            ("none", "", "", "", ""),
            ("words", "The quick brown fox jumps over the lazy dog and keeps running ",
             " because the farmer opened the gate wide this morning",
             "…over the lazy dog and keeps running ", " because the farmer opened the gate wide…"),
            ("space", "one\n\ntwo   ", "\tthree", "one two", "three"),
            ("cjk", String(repeating: "险", count: 10) + String(repeating: "令", count: 40), "", "…" + String(repeating: "令", count: 40), ""),
        ]
        for (name, before, after, pre, suf) in cases {
            var p = Cite.prefix(before), s = Cite.suffix(after)
            if name == "short" || name == "space" {
                p = p.trimmingCharacters(in: .whitespaces)
                s = s.trimmingCharacters(in: .whitespaces)
            }
            XCTAssertEqual(p, pre, name)
            XCTAssertEqual(s, suf, name)
        }
        let long = String(repeating: "a", count: 200) + " "
        let p = Cite.prefix(long)
        XCTAssertLessThanOrEqual(p.count, Cite.contextChars + 1)
        XCTAssertTrue(p.hasPrefix("…a"))
        XCTAssertTrue(Cite.suffix(" " + long).hasSuffix("a…"))
    }

    func testQuotingFindsTheContextInItsParagraph() {
        let shown = "Heading\nThree commits touched it. The one that matters raised the iOS deployment target to 17.0 and moved archiving to the macOS 15 runner. The other two only renamed jobs.\nNext"
        let c = Cite(quoting: " deployment target to 17.0\n", in: shown, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(c.text, "deployment target to 17.0")
        XCTAssertEqual(c.prefix, "…it. The one that matters raised the iOS ")
        XCTAssertEqual(c.suffix, " and moved archiving to the macOS 15…")

        // Not found again: no context, still a cite.
        let lost = Cite(quoting: "elsewhere", in: shown, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(lost.prefix + lost.suffix, "")
        XCTAssertNil(Cite(quoting: "  ", in: shown, messageId: "a0", threadId: "t1"))
        // A whole short paragraph: no context, no ellipses.
        let whole = Cite(quoting: "Next", in: shown, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(whole.prefix + whole.suffix, "")
    }

    /// A passage that shows more than once takes its context from the
    /// occurrence the reader selected, not the first.
    func testQuotingTakesTheSelectedOccurrence() {
        let shown = "ship it. Then test, and ship it again."
        let second = (shown as NSString).range(of: "ship it", options: .backwards)
        let c = Cite(quoting: "ship it", in: shown, selected: second, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(c.prefix, "ship it. Then test, and ")
        XCTAssertEqual(c.suffix, " again.")
        // The selection still holds the whitespace the passage was trimmed of.
        let wide = NSRange(location: second.location - 1, length: second.length + 2)
        XCTAssertEqual(Cite(quoting: " ship it ", in: shown, selected: wide, messageId: "a0", threadId: "t1")?.suffix, " again.")
        // No selection: the first.
        XCTAssertEqual(Cite(quoting: "ship it", in: shown, messageId: "a0", threadId: "t1")?.prefix, "")
        // A stale range (off the text): the first, no crash.
        let off = NSRange(location: 500, length: 3)
        XCTAssertEqual(Cite(quoting: "ship it", in: shown, selected: off, messageId: "a0", threadId: "t1")?.prefix, "")
    }

    /// The jump marks the passage itself in its source, at the occurrence
    /// its context names, in UTF-16 offsets of the text as rendered.
    func testMarkRangeFindsThePassageItsContextNames() {
        let shown = "ship it. Then test, and ship it again."
        let second = (shown as NSString).range(of: "ship it", options: .backwards)
        let c = Cite(quoting: "ship it", in: shown, selected: second, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(c.markRange(in: shown), second)
        let first = Cite(quoting: "ship it", in: shown, messageId: "a0", threadId: "t1")!
        XCTAssertEqual(first.markRange(in: shown), NSRange(location: 0, length: 7))

        // Whitespace in the paragraph is read as the cite flattened it;
        // offsets are UTF-16, past an emoji.
        let para = "🚀 raised the iOS\ndeployment  target to 17.0 and moved"
        let cite = Cite(messageId: "a0", threadId: "t1", text: "iOS deployment target to 17.0", prefix: "…raised the ")
        let r = cite.markRange(in: para)!
        XCTAssertEqual((para as NSString).substring(with: r), "iOS\ndeployment  target to 17.0")

        // A passage over two paragraphs marks its line in each.
        let two = Cite(messageId: "a0", threadId: "t1", text: "the end.\nNext begins")
        XCTAssertEqual(two.markRange(in: "This is the end."), NSRange(location: 8, length: 8))
        XCTAssertEqual(two.markRange(in: "Next begins here."), NSRange(location: 0, length: 11))

        // Not there: nil, and the jump lights the row instead.
        XCTAssertNil(cite.markRange(in: "something else"))
        XCTAssertFalse(cite.isMarkable(in: "something else\nentirely"))
        XCTAssertTrue(cite.isMarkable(in: "intro\n" + para.replacingOccurrences(of: "\n", with: " ")))
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?

    /// The thread's Quote makes a reply with the cite on it.
    func testBeginQuoteMakesACite() {
        let a0 = message("a0", role: .assistant)
        let shown = "Pick option B. It is cheaper."
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)
        model.beginQuote(a0, text: "option B", shown: shown)
        XCTAssertEqual(model.replying?.excerpt, "option B")
        XCTAssertEqual(model.replying?.cite?.prefix, "Pick ")
        XCTAssertEqual(model.replying?.cite?.suffix, ". It is cheaper.")

        // Quoted where it was selected.
        let twice = "B is fine. Pick B today."
        model.beginQuote(a0, text: "B", shown: twice, at: (twice as NSString).range(of: "B", options: .backwards))
        XCTAssertEqual(model.replying?.cite?.prefix, "B is fine. Pick ")
    }

    /// Tapping a card asks for a jump that carries the cite, so the source
    /// marks the passage.
    func testCardJumpCarriesTheCite() {
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)
        let c = Cite(messageId: "a0", threadId: "t1", text: "x")
        model.jump(to: "a0", cite: c)
        XCTAssertNil(model.jumpRequest, "not listed: no jump")
        model.devSeed(thread: ChatThread(["id": "t1", "title": "t"])!, messages: [message("a0", role: .assistant)], generating: false)
        model.jump(to: "a0", cite: c)
        XCTAssertEqual(model.jumpRequest?.cite, c)
        model.jump(to: "a0")
        XCTAssertNil(model.jumpRequest?.cite, "a reply's jump lights the row")
    }
}
