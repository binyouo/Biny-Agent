import XCTest
@testable import Biny

/// A quote in an agent's chat goes as a markdown blockquote on top of the
/// message (the desktop sends the same), and is read back from that text.
@MainActor
final class HerdrQuoteTests: XCTestCase {
    private func item(_ id: String, _ kind: HerdrChatItem.Kind, _ text: String) -> HerdrChatItem {
        HerdrChatItem(["id": .string(id), "kind": .string(kind.rawValue), "text": .string(text)])!
    }

    func testComposeWritesABlockquoteThenTheMessage() {
        XCTAssertEqual(HerdrQuote.compose("only an iOS 15 slice", message: "Why?"), "> only an iOS 15 slice\n\nWhy?")
        // Each line quoted, an empty one as a bare ">", the edges trimmed.
        XCTAssertEqual(HerdrQuote.compose("\n first\n\nsecond  \n", message: "  ok \n"), "> first\n>\n> second\n\nok")
        XCTAssertEqual(HerdrQuote.compose("just this", message: ""), "> just this")
    }

    func testSplitReadsItBack() {
        let sent = HerdrQuote.compose("first\n\nsecond", message: "Why?\n> not a quote")
        let s = HerdrQuote.split(sent)
        XCTAssertEqual(s?.quote, "first\n\nsecond")
        XCTAssertEqual(s?.rest, "Why?\n> not a quote")
        // ">" with no space, CRLF, a quote alone.
        XCTAssertEqual(HerdrQuote.split(">a\r\n>b\r\n\r\nc")?.quote, "a\nb")
        XCTAssertEqual(HerdrQuote.split("> alone")?.rest, "")
        // Not a quote: text first, or an empty one.
        XCTAssertNil(HerdrQuote.split("Hi\n> later"))
        XCTAssertNil(HerdrQuote.split(">\n>\n\nHi"))
    }

    func testQuoteFindsItsSourceFromTheTextAlone() {
        let items = [
            item("a1", .assistant, "The vendored **SQLite** framework only has an iOS 15 slice, so the linker skips it."),
            item("u1", .user, "Thanks."),
            item("a2", .assistant, "Rebuilt, and `project.yml` points at it."),
            item("u2", .user, "> only has an iOS 15 slice, so the linker\n\nWhy?"),
            item("u3", .user, "> project.yml points at it\n\nGood."),
            item("u4", .user, "> something nobody wrote\n\nHm?"),
            item("u5", .user, "No quote here."),
            // Quoting a message that comes later is no source.
            item("u6", .user, "> later words\n\nx"),
            item("a3", .assistant, "later words"),
        ]
        let cites = HerdrQuote.cites(in: items, paneID: "p1")
        XCTAssertEqual(Set(cites.keys), ["u2", "u3", "u4", "u6"])
        // Markdown read as shown: the bold is plain text, the context its paragraph.
        XCTAssertEqual(cites["u2"]?.first?.messageId, "a1")
        XCTAssertEqual(cites["u2"]?.first?.prefix, "The vendored SQLite framework ")
        XCTAssertEqual(cites["u2"]?.first?.suffix, " skips it.")
        XCTAssertEqual(cites["u2"]?.first?.threadId, "p1")
        XCTAssertEqual(cites["u3"]?.first?.messageId, "a2")
        XCTAssertEqual(cites["u4"]?.first?.messageId, "", "no source: a plain card, no jump")
        XCTAssertEqual(cites["u4"]?.first?.text, "something nobody wrote")
        XCTAssertEqual(cites["u6"]?.first?.messageId, "")
        // The latest earlier answer holding it wins.
        let twice = [item("a1", .assistant, "We run it again."), item("a2", .assistant, "Then run it again."), item("u1", .user, "> run it again\n\nok")]
        XCTAssertEqual(HerdrQuote.cites(in: twice, paneID: "p1")["u1"]?.first?.messageId, "a2")
    }

    /// Several quotes (X: @9Xiaorun80689): consecutive blockquotes in the
    /// order added, as the desktop sends them; read back a card each.
    func testSeveralQuotes() {
        XCTAssertEqual(HerdrQuote.compose(["first point", "second\npoint"], message: " what about both? "),
                       "> first point\n\n> second\n> point\n\nwhat about both?")
        XCTAssertEqual(HerdrQuote.compose(["a", "b"], message: ""), "> a\n\n> b")
        XCTAssertEqual(HerdrQuote.compose(["a"], message: "x"), HerdrQuote.compose("a", message: "x"))
        let s = HerdrQuote.splitAll("> first point\n\n> second\n> point\n\nwhat about both?\n\n> not a quote")
        XCTAssertEqual(s?.quotes, ["first point", "second\npoint"])
        XCTAssertEqual(s?.rest, "what about both?\n\n> not a quote")
        XCTAssertEqual(HerdrQuote.splitAll("> a\n\n> b")?.rest, "")
        XCTAssertNil(HerdrQuote.splitAll("Hi\n\n> later"))

        let items = [
            item("a1", .assistant, "The vendored SQLite framework only has an iOS 15 slice.\n\nRebuilt, and the linker is happy."),
            item("u1", .user, HerdrQuote.compose(["only has an iOS 15 slice", "the linker is happy"], message: "Both?")),
        ]
        let cites = HerdrQuote.cites(in: items, paneID: "p1")["u1"]
        XCTAssertEqual(cites?.map(\.messageId), ["a1", "a1"])
        XCTAssertEqual(cites?.map(\.text), ["only has an iOS 15 slice", "the linker is happy"])

        var quotes: [AgentQuote] = []
        let one = AgentQuote(cite: Cite(messageId: "a1", threadId: "p1", text: "x"), text: "x")
        let two = AgentQuote(cite: Cite(messageId: "a1", threadId: "p1", text: "y"), text: "y")
        HerdrQuote.add(one, to: &quotes)
        HerdrQuote.add(two, to: &quotes)
        HerdrQuote.add(one, to: &quotes)
        XCTAssertEqual(quotes.map(\.text), ["x", "y"], "a second Quote adds a card; the same passage once")
    }

    /// What the composer sends reads back as the cite it showed.
    func testRoundTrip() {
        let answer = item("a1", .assistant, "Ship it. Then test, and ship it again.")
        let shown = HerdrQuote.shown(answer.text!)
        let picked = Cite(quoting: "ship it", in: shown, selected: (shown as NSString).range(of: "ship it", options: .backwards), messageId: "a1", threadId: "p1")!
        let sent = item("u1", .user, HerdrQuote.compose(picked.text, message: "Both?"))
        let back = HerdrQuote.cites(in: [answer, sent], paneID: "p1")["u1"]?.first
        XCTAssertEqual(back?.messageId, "a1")
        XCTAssertEqual(back?.text, "ship it")
        XCTAssertTrue(back.map { CiteMark.marks($0, inMarkdown: answer.text!) || ProcessInfo.processInfo.operatingSystemVersion.majorVersion < 18 } ?? false)
    }
}

/// A passage picked in an agent's Files (AgentFileQuote, FileQuoteSheet):
/// the lines it covers, and what the pane's composer gets for each action.
@MainActor
final class AgentFileQuoteTests: XCTestCase {
    private let notes = "# Release notes\n\nRun the hard labor skill before shipping a build.\n\nKeep the changelog short.\n"

    private func range(_ s: String) -> NSRange { (notes as NSString).range(of: s) }

    func testLines() {
        XCTAssertTrue(AgentFileQuote.lines(of: range("Run the hard labor"), in: notes) == (3, 3))
        XCTAssertTrue(AgentFileQuote.lines(of: range("Keep the changelog short.\n"), in: notes) == (5, 5), "a trailing line break is not the next line")
        XCTAssertTrue(AgentFileQuote.lines(of: range("build.\n\nKeep"), in: notes) == (3, 5))
        XCTAssertTrue(AgentFileQuote.lines(of: range("# Release"), in: notes) == (1, 1))
    }

    func testQuoteReadsAsTheDesktopSendsIt() {
        let q = AgentFileQuote(kind: .quote, path: "NOTES.md", start: 3, end: 3, text: "Run the hard labor skill before shipping a build.")
        let quote = q.agentQuote(paneID: "p3")
        XCTAssertEqual(quote.cite.threadId, "p3")
        XCTAssertEqual(quote.cite.messageId, "", "a file's passage has no message to jump to")
        XCTAssertEqual(HerdrQuote.compose(quote.text, message: "Why before shipping?"),
                       "> Run the hard labor skill before shipping a build.\n>\n> — NOTES.md:3\n\nWhy before shipping?")
    }

    func testReferenceTile() {
        let one = AgentFileQuote(kind: .reference, path: "docs/NOTES.md", start: 5, end: 5, text: "Keep the changelog short.")
        XCTAssertEqual(one.place, "docs/NOTES.md:5")
        XCTAssertEqual(one.tileName, "NOTES.md L5")
        let span = AgentFileQuote(kind: .reference, path: "SKILL.md", start: 158, end: 160, text: "…")
        XCTAssertEqual(span.place, "SKILL.md:158-160")
        XCTAssertEqual(span.tileName, "SKILL.md L158-160")
    }

    /// Add to Chat in the Files list: "@path " as the desktop dock's
    /// Mention in chat puts it in the Herdr composer.
    func testMention() {
        XCTAssertEqual(AgentFileQuote.mention(path: "src", isDirectory: true).path, "src/")
        XCTAssertEqual(AgentFileQuote.mention(path: "README.md", isDirectory: false).path, "README.md")
        XCTAssertEqual(AgentFileQuote.mentioning("README.md", after: ""), "@README.md ")
        XCTAssertEqual(AgentFileQuote.mentioning("README.md", after: "look at"), "look at @README.md ")
        XCTAssertEqual(AgentFileQuote.mentioning("src/", after: "look at "), "look at @src/ ")
        XCTAssertEqual(AgentFileQuote.mentioning("My Notes.md", after: "a\n"), "a\n@\"My Notes.md\" ")
    }
}
