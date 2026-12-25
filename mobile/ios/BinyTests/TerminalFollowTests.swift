import XCTest
@testable import Biny

/// A terminal's page follows new output only while the reader is at its
/// end; a reader scrolled up stays on what they read (X: @Orz_C), and only
/// their own scroll leaves the end — never a layout such as the keyboard
/// going down (X: @Orz_C: the screen stood still after the keyboard went).
final class TerminalFollowTests: XCTestCase {
    func testEdges() {
        XCTAssertEqual(TerminalFollow.edge(offset: 0, visible: 700, content: 600), .fits)
        XCTAssertEqual(TerminalFollow.edge(offset: 0, visible: 700, content: 1000), .top)
        XCTAssertEqual(TerminalFollow.edge(offset: 150, visible: 700, content: 1000), .middle)
        XCTAssertEqual(TerminalFollow.edge(offset: 298, visible: 700, content: 1000), .bottom)
    }

    func testOnlyTheReadersScrollLeavesTheEnd() {
        XCTAssertEqual(TerminalFollow.act(edge: .middle, reading: true, following: true), .leave)
        XCTAssertEqual(TerminalFollow.act(edge: .top, reading: true, following: true), .leaveAndRead)
        XCTAssertEqual(TerminalFollow.act(edge: .top, reading: true, following: false), .leaveAndRead, "more history at the top of what was read")
        XCTAssertEqual(TerminalFollow.act(edge: .middle, reading: true, following: false), .none)
    }

    /// The keyboard going down gives the pane its rows back: the taller
    /// screen comes in at the page's top. That is no reader at the top:
    /// no history covers the live screen; the page goes back to its end.
    func testALayoutAwayFromTheEndScrollsBackWhileFollowing() {
        XCTAssertEqual(TerminalFollow.act(edge: .top, reading: false, following: true), .toEnd)
        XCTAssertEqual(TerminalFollow.act(edge: .middle, reading: false, following: true), .toEnd)
        XCTAssertEqual(TerminalFollow.act(edge: .top, reading: false, following: false), .none, "history landing above a reader")
        XCTAssertEqual(TerminalFollow.act(edge: .middle, reading: false, following: false), .none)
    }

    func testBackAtTheEndFollowsAgain() {
        XCTAssertEqual(TerminalFollow.act(edge: .bottom, reading: true, following: false), .resume)
        XCTAssertEqual(TerminalFollow.act(edge: .bottom, reading: false, following: false), .resume)
        XCTAssertEqual(TerminalFollow.act(edge: .fits, reading: false, following: false), .resume)
        XCTAssertEqual(TerminalFollow.act(edge: .bottom, reading: true, following: true), .none)
    }

    /// Scrolled up, the screen on the page holds still while the agent
    /// prints; back at the end it is live again.
    @MainActor
    func testALeftScreenHoldsStillUntilResumed() {
        let feed = AgentScreenFeed()
        feed.apply("out 1\nout 2", cursor: nil)
        XCTAssertTrue(feed.following)
        feed.leave()
        XCTAssertFalse(feed.following)
        feed.apply("out 2\nout 3", cursor: nil)
        XCTAssertEqual(feed.shownText, "out 1\nout 2", "the reader's page doesn't slide under them")
        let drawn = feed.styled(paneColumns: 80, phoneColumns: nil, font: .monospacedSystemFont(ofSize: 12, weight: .regular), scheme: TerminalScheme.resolved(dark: true)).map { String($0.characters) }
        XCTAssertTrue(drawn.first?.hasPrefix("out 1") == true, "drawn: \(drawn)")
        feed.resume()
        XCTAssertTrue(feed.following)
        XCTAssertEqual(feed.shownText, "out 2\nout 3")
    }
}
