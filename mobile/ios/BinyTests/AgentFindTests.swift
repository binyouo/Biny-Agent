import XCTest
@testable import Biny

/// Find in an agent's chat: what counts as a match, and where.
@MainActor
final class AgentFindTests: XCTestCase {
    private func item(_ id: String, _ kind: HerdrChatItem.Kind, _ text: String) -> HerdrChatItem {
        HerdrChatItem(.object(["id": .string(id), "kind": .string(kind.rawValue), "text": .string(text)]))!
    }

    func testRangesIgnoreCaseAccentsAndQuoteStyle() {
        XCTAssertEqual(AgentFind.ranges(of: "slice", in: "A Slice, then a SLICE."), [NSRange(location: 2, length: 5), NSRange(location: 16, length: 5)])
        XCTAssertEqual(AgentFind.ranges(of: "don't", in: "I don\u{2019}t know").count, 1, "a straight quote finds a curly one")
        XCTAssertEqual(AgentFind.ranges(of: "\u{201C}x\u{201D}", in: "say \"x\"").count, 1, "and the other way round")
        XCTAssertEqual(AgentFind.ranges(of: "cafe", in: "un café").count, 1)
        XCTAssertEqual(AgentFind.ranges(of: "aa", in: "aaaa").count, 2, "matches don't overlap")
        XCTAssertTrue(AgentFind.ranges(of: "", in: "text").isEmpty)
        // UTF-16, as the text renderer counts.
        XCTAssertEqual(AgentFind.ranges(of: "b", in: "😀b"), [NSRange(location: 2, length: 1)])
    }

    func testHitsAreWhatTheRowsShow() {
        let items = [
            item("u1", .user, "Fix the **build**"),
            item("t1", .tool, "build"),
            item("th", .thinking, "the build again"),
            item("a1", .assistant, "The **build** passes.\n\nOne more build, then done."),
            item("u2", .user, "> The build passes.\n\nAnd the tests?"),
        ]
        let cites = HerdrQuote.cites(in: items, paneID: "p")
        let hits = AgentFind.hits("build", in: items, cites: cites, cache: AgentFind.ShownCache())
        // Steps and thinking aren't searched; the quote on u2 is its card.
        XCTAssertEqual(hits.map(\.item), ["u1", "a1", "a1"])
        XCTAssertEqual(hits[1].line, "The build passes.", "a reply's paragraph, as drawn, without its markup")
        XCTAssertEqual(hits[2].line, "One more build, then done.")
        XCTAssertEqual(hits[2].occ, 0)
        XCTAssertLessThan(hits[1].depth, hits[2].depth)
        XCTAssertTrue(AgentFind.hits("  ", in: items, cites: cites, cache: AgentFind.ShownCache()).isEmpty)
    }

    func testParagraphMatchesItsLine() {
        XCTAssertTrue(AgentFind.isLine("One more build.", "One more build.\n"))
        XCTAssertTrue(AgentFind.isLine("• One more build.", "One more build."), "a list item's marker")
        XCTAssertFalse(AgentFind.isLine("One more build.", "Another build."))
    }

    /// The current match pops once (X: @JonahFu): up 8% fast, back to rest,
    /// still at every whole step.
    func testCurrentMatchPopsOnce() {
        XCTAssertEqual(AgentFind.popScale(0), 1)
        XCTAssertEqual(AgentFind.popScale(3), 1, "at rest between pops")
        XCTAssertEqual(AgentFind.popScale(80.0 / 230.0), 1.08, accuracy: 0.001, "the peak, 80ms in")
        XCTAssertGreaterThan(AgentFind.popScale(0.1), 1.04, "it rises fast")
        XCTAssertLessThan(AgentFind.popScale(0.95), 1.001, "and settles")
        let samples = stride(from: 0.0, through: 1.0, by: 0.01).map(AgentFind.popScale)
        XCTAssertLessThanOrEqual(samples.max()!, 1.08 + 1e-9, "never past 8%")
        XCTAssertGreaterThanOrEqual(samples.min()!, 1, "never smaller")
    }

    func testStripsPastedContentTagsFromUserDisplayAndSearch() {
        let wrapped = "<pasted_content id=\"b215\">\nLine one\nLine two\n</pasted_content id=\"b215\">"
        XCTAssertEqual(AgentQueuedStack.display(wrapped), "Line one\nLine two")
        XCTAssertEqual(AgentQueuedStack.display("  plain text  "), "plain text")

        let u = item("u1", .user, wrapped)
        XCTAssertEqual(HerdrQuote.citableText(u), "Line one\nLine two")
        XCTAssertTrue(AgentFind.hits("pasted_content", in: [u], cites: [:], cache: AgentFind.ShownCache()).isEmpty)
        XCTAssertEqual(AgentFind.hits("Line two", in: [u], cites: [:], cache: AgentFind.ShownCache()).map(\.item), ["u1"])
        XCTAssertEqual(AgentRail.marks([u], sending: []).first?.text, "Line one Line two")
    }
}
