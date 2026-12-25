import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The list an agent's conversation is on (AgentChatList). What it is for:
/// with rows to show, some are on screen, in every frame, whatever happens
/// to the room it has ("手机在这种状态下，消息列表还是会消失").
@MainActor
final class AgentChatListTests: XCTestCase {
    @MainActor @Observable
    final class Stage {
        var content = AgentListContent()
        /// The composer's band and the keyboard, as the page measures them.
        var bottom: CGFloat = 120
        var width: CGFloat = 390
        var height: CGFloat = 800
        var sendSeq = 0
        @ObservationIgnored let handle = AgentListHandle()
        @ObservationIgnored var follows: [Bool] = []
        @ObservationIgnored var atBottoms: [Bool] = []
        @ObservationIgnored var rail: [String: CGFloat] = [:]
        @ObservationIgnored let app = AppModel()
        @ObservationIgnored let flight = SendFlight()
        @ObservationIgnored let arrivals = HerdrArrivals()
        @ObservationIgnored let grip = TurnRailGrip()
        @ObservationIgnored let water = TouchRipples()
    }

    private struct Page: View {
        let stage: Stage
        @Environment(\.openURL) private var openURL

        var body: some View {
            AgentChatList(
                handle: stage.handle,
                content: stage.content,
                env: AgentRowEnvironment(
                    app: stage.app, lightbox: nil, flight: stage.flight, arrivals: stage.arrivals,
                    paneID: stage.content.paneID, computer: nil, openURL: openURL, openOnComputer: nil,
                    runs: CommandRuns(), cites: [:], turnUsers: [:], quote: { _ in },
                    rewind: nil, edit: nil, retry: nil, branch: nil, branching: false,
                    jumper: CiteJumper(isListed: { _ in false }, jump: { _ in }),
                    openSubagent: { _ in }, sendPrompt: { _ in }),
                sendSeq: stage.sendSeq,
                ripple: SendRipple(),
                touchRipples: stage.water,
                stillWater: true,
                railGrip: stage.grip,
                railHeld: false,
                showsIndicator: true,
                onLoadEarlier: {},
                onFollowChanged: { stage.follows.append($0) },
                onAtBottomChanged: { stage.atBottoms.append($0) },
                onDragBegan: {},
                onViewportChanged: { _ in },
                onRailReport: { stage.rail[$0] = $1 })
                .onChange(of: stage.bottom, initial: true) {
                    stage.handle.safeArea = EdgeInsets(top: 60, leading: 0, bottom: stage.bottom, trailing: 0)
                }
                .frame(width: stage.width, height: stage.height)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .ignoresSafeArea()
        }
    }

    private static func item(_ i: Int, _ prefix: String = "m") -> HerdrChatItem {
        let user = i % 9 == 0
        let text = i % 13 == 5
            ? (1...30).map { "\($0). Step `\($0)` of row \(i), with enough words after it to wrap onto a second line of the page." }.joined(separator: "\n")
            : "Row \(i): " + String(repeating: "words of a reply ", count: 1 + (i * 7) % 23)
        return HerdrChatItem(.object(["id": .string("\(prefix)\(i)"), "kind": .string(user ? "user" : "assistant"), "text": .string(text)]))!
    }

    private static func content(_ range: Range<Int>, older: Range<Int>? = nil, pane: String = "p") -> AgentListContent {
        var c = AgentListContent()
        c.paneID = pane
        c.older = (older ?? 0..<0).map { AgentChatGroup(items: [item($0)]) }
        c.live = range.map { AgentChatGroup(items: [item($0)]) }
        return c
    }

    private var windows: [UIWindow] = []
    override func tearDown() async throws {
        windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
        windows = []
    }

    private func settle(_ s: Double = 0.1) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func host(_ content: AgentListContent) throws -> (Stage, AgentChatListController, UIWindow) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let stage = Stage()
        stage.content = content
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Page(stage: stage))
        window.makeKeyAndVisible()
        windows.append(window)
        window.layoutIfNeeded()
        settle(0.4)
        return (stage, try XCTUnwrap(stage.handle.list), window)
    }

    /// Rows drawn in the reading area: a cell there, with something in it.
    private func shown(_ list: AgentChatListController) -> [String] {
        let cv = list.collectionView!
        let inset = cv.adjustedContentInset
        let area = CGRect(x: 0, y: cv.contentOffset.y + inset.top, width: cv.bounds.width, height: cv.bounds.height - inset.top - inset.bottom)
        return cv.indexPathsForVisibleItems.sorted().compactMap { ip in
            guard let cell = cv.cellForItem(at: ip), cell.frame.intersects(area), cell.frame.height > 4,
                  !cell.contentView.subviews.isEmpty else { return nil }
            return list.ids[ip.item]
        }
    }

    private func endGap(_ list: AgentChatListController) -> CGFloat {
        let cv = list.collectionView!
        return cv.contentSize.height + cv.adjustedContentInset.bottom - cv.bounds.height - cv.contentOffset.y
    }

    private func y(_ id: String, _ list: AgentChatListController) -> CGFloat? {
        let cv = list.collectionView!
        guard let i = list.ids.firstIndex(of: id), let cell = cv.cellForItem(at: IndexPath(item: i, section: 0)) else { return nil }
        return cell.frame.minY - cv.contentOffset.y
    }

    // MARK: Rows

    func testAnIDMetTwiceIsOneRow() {
        var c = Self.content(3..<6, older: 0..<4)
        c.sending = [Self.item(5), HerdrChatItem(sending: "next", id: "s")]
        c.hasOlder = true
        c.failure = ScreenFailure(message: "no", errorID: nil)
        XCTAssertEqual(c.rows().map(\.id), [AgentRowPayload.loadEarlierID, "m0", "m1", "m2", "m3", "m4", "m5", "s", AgentRowPayload.failureID])
    }

    func testRowsPutInAboveAreTold() {
        let more = AgentRowPayload.loadEarlierID
        XCTAssertTrue(AgentChatListController.grewAbove(old: [more, "c", "d"], new: [more, "a", "b", "c", "d"]))
        XCTAssertFalse(AgentChatListController.grewAbove(old: [more, "c", "d"], new: ["c", "d", "e"]))
        XCTAssertFalse(AgentChatListController.grewAbove(old: ["c"], new: []))
    }

    // MARK: Never blank

    func testOpensAtTheEnd() throws {
        let (_, list, _) = try host(Self.content(0..<300))
        XCTAssertEqual(shown(list).last, "m299")
        XCTAssertLessThan(abs(endGap(list)), 1)
        XCTAssertTrue(list.follow)
        XCTAssertTrue(list.atBottom)
    }

    /// The rows at the end are made and no others (postmortem/420).
    func testOpeningMakesTheRowsShownAndNoOthers() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let stage = Stage()
        stage.content = Self.content(0..<300)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Page(stage: stage))
        window.makeKeyAndVisible()
        windows.append(window)
        window.layoutIfNeeded()
        let list = try XCTUnwrap(stage.handle.list)
        XCTAssertEqual(shown(list).last, "m299")
        XCTAssertLessThan(abs(endGap(list)), 1)
        XCTAssertLessThanOrEqual(list.boxes.count, list.collectionView.visibleCells.count + 1)
    }

    /// The keyboard up and down, in one step and frame by frame as it moves,
    /// at the end of a long chat and part way up it, while the agent writes.
    func testRowsStayOnScreenAsTheKeyboardMoves() throws {
        let (stage, list, window) = try host(Self.content(0..<300))
        var next = 300
        func check(_ at: String) {
            window.layoutIfNeeded()
            XCTAssertFalse(shown(list).isEmpty, "blank: \(at)")
        }
        for round in 0..<8 {
            let steps: [CGFloat] = round % 2 == 0 ? [456] : [180, 260, 350, 420, 456]
            for bottom in steps {
                stage.bottom = bottom
                settle(0.016)
                check("round \(round) keyboard up at \(bottom)")
            }
            if round % 3 == 1 {
                stage.content.live.append(AgentChatGroup(items: [Self.item(next)]))
                next += 1
                settle(0.03)
                check("round \(round) a reply with the keyboard up")
            }
            settle(0.2)
            if round < 4 {
                XCTAssertTrue(list.follow, "round \(round): the keyboard ended the following")
                // A reply glides in.
                for _ in 0..<20 where abs(endGap(list)) >= 1 { settle(0.05) }
                XCTAssertLessThan(abs(endGap(list)), 1, "round \(round): the end left the keyboard's top")
                XCTAssertEqual(shown(list).last, list.ids.last)
            }
            for bottom in steps.reversed().dropFirst() + [120] {
                stage.bottom = bottom
                settle(0.016)
                check("round \(round) keyboard down at \(bottom)")
            }
            if round == 3 {
                XCTAssertTrue(stage.handle.scroll(to: "m120", fraction: 0.3, animated: false))
                settle(0.1)
                check("part way up")
            }
        }
        XCTAssertFalse(list.follow)
    }

    /// A message sent, and the agent goes straight to a tool: the sent row
    /// gives way to the transcript's, the calls come one by one into one
    /// row that grows, folds and is closed by the answer. The page was blank
    /// here until the conversation was opened again (Discord: tuantuantrader).
    func testRowsStayOnScreenAsASentMessageIsAnsweredWithTools() throws {
        func item(_ id: String, _ kind: String, _ more: [String: JSONValue]) -> HerdrChatItem {
            HerdrChatItem(.object(["id": .string(id), "kind": .string(kind)].merging(more) { _, b in b }))!
        }
        func tool(_ id: String, done: Bool, lines: Int = 0) -> HerdrChatItem {
            var t: [String: JSONValue] = ["id": .string("t-" + id), "name": "Bash", "done": .bool(done), "input": ["command": "swift test"]]
            if lines > 0 { t["result"] = .string((1...lines).map { "line \($0) of the output" }.joined(separator: "\n")) }
            return item(id, "tool", ["tool": .object(t)])
        }
        // From the end, with the keyboard up as after sending, and from
        // part way up, where the send takes the reader back down.
        for (name, up) in [("at the end", false), ("reading further up", true)] {
            let (stage, list, window) = try host(Self.content(0..<200))
            let base = (0..<200).map { Self.item($0) }
            stage.bottom = 456
            settle(0.3)
            if up {
                XCTAssertTrue(stage.handle.scroll(to: "m60", fraction: 0.3, animated: false))
                settle(0.1)
            }
            func check(_ at: String) {
                // Every frame for a while, not only once it has settled.
                for frame in 0..<8 {
                    window.layoutIfNeeded()
                    XCTAssertFalse(shown(list).isEmpty, "\(name): blank, \(at), frame \(frame)")
                    settle(0.016)
                }
            }
            for turn in 0..<4 {
                let sent = "s\(turn)", calls = (0..<6).map { "c\(turn)-\($0)" }
                var said = stage.content.live.flatMap(\.items)
                if turn == 0 { XCTAssertEqual(said, base) }
                stage.content.sending = [item("out-" + sent, "user", ["text": "Run the tests again"])]
                stage.sendSeq += 1
                stage.handle.scrollToEnd() // as the conversation does (AgentPaneView.followToEnd)
                check("turn \(turn) sent")
                // The transcript has it, and the first call at once.
                said.append(item(sent, "user", ["text": "Run the tests again"]))
                let before = said
                stage.content.sending = []
                stage.content.live = AgentChatGroup.grouping(before + [tool(calls[0], done: false)])
                check("turn \(turn) the first call")
                for n in 1..<calls.count {
                    let run = calls[..<n].map { tool($0, done: true, lines: 40) } + [tool(calls[n], done: false)]
                    stage.content.live = AgentChatGroup.grouping(before + run)
                    if n == 3 { stage.bottom = turn % 2 == 0 ? 120 : 456 }
                    check("turn \(turn) call \(n + 1)")
                }
                let run = calls.map { tool($0, done: true, lines: 40) }
                stage.content.live = AgentChatGroup.grouping(before + run + [item("a\(turn)", "assistant", ["text": "All green."])])
                check("turn \(turn) answered")
            }
            settle(1.2)
            XCTAssertEqual(shown(list).last, "a3", "\(name): the answer is not on the screen")
            XCTAssertLessThan(abs(endGap(list)), 1, name)
        }
    }

    /// While reading further up, neither the keyboard nor a reply moves the page.
    func testTheReadersPlaceHoldsUnderTheKeyboardAndReplies() throws {
        let (stage, list, window) = try host(Self.content(0..<200))
        XCTAssertTrue(stage.handle.scroll(to: "m90", fraction: 0.2, animated: false))
        settle(0.3)
        let before = try XCTUnwrap(y("m90", list))
        for (i, bottom) in [CGFloat(456), 120, 456].enumerated() {
            stage.bottom = bottom
            stage.content.live.append(AgentChatGroup(items: [Self.item(200 + i)]))
            settle(0.15)
            window.layoutIfNeeded()
            XCTAssertEqual(try XCTUnwrap(y("m90", list)), before, accuracy: 1)
        }
        XCTAssertFalse(list.follow)
    }

    /// The whole conversation read again as a few rows (an agent compacting),
    /// then long again, with the keyboard up.
    func testRowsStayOnScreenAsTheConversationIsReplaced() throws {
        let (stage, list, window) = try host(Self.content(0..<300))
        stage.bottom = 456
        settle(0.1)
        for (i, range) in [290..<300, 299..<301, 200..<320, 0..<320, 318..<322, 400..<460].enumerated() {
            stage.content = Self.content(range)
            settle(0.016)
            window.layoutIfNeeded()
            XCTAssertFalse(shown(list).isEmpty, "blank after replacement \(i)")
            XCTAssertTrue(list.follow, "replacement \(i) ended the following")
            settle(0.3)
            XCTAssertEqual(shown(list).last, "m\(range.upperBound - 1)", "not at the end after replacement \(i)")
        }
        // Gone, and back: nothing to draw, then drawn at once.
        stage.content = Self.content(0..<0)
        settle(0.1)
        XCTAssertTrue(list.ids.isEmpty)
        stage.content = Self.content(0..<80)
        settle(0.05)
        window.layoutIfNeeded()
        XCTAssertEqual(shown(list).last, "m79")
        XCTAssertLessThan(abs(endGap(list)), 1)
    }

    /// The same, with the reader part way up the conversation that shrank.
    func testShrinkingUnderAReaderFurtherUpLeavesRows() throws {
        let (stage, list, window) = try host(Self.content(0..<300))
        XCTAssertTrue(stage.handle.scroll(to: "m250", fraction: 0, animated: false))
        settle(0.2)
        stage.content = Self.content(0..<4)
        settle(0.05)
        window.layoutIfNeeded()
        XCTAssertFalse(shown(list).isEmpty)
        settle(0.3)
        XCTAssertFalse(shown(list).isEmpty)
    }

    /// An iPhone Duo folded and opened, and turned on its side.
    func testRowsStayOnScreenAsTheWidthChanges() throws {
        let (stage, list, window) = try host(Self.content(0..<300))
        for reader in ["end", "m140"] {
            if reader != "end" {
                XCTAssertTrue(stage.handle.scroll(to: reader, fraction: 0, animated: false))
                settle(0.2)
            }
            for size in [CGSize(width: 740, height: 700), CGSize(width: 390, height: 800), CGSize(width: 320, height: 420), CGSize(width: 390, height: 800)] {
                stage.width = size.width
                stage.height = size.height
                settle(0.03)
                window.layoutIfNeeded()
                XCTAssertFalse(shown(list).isEmpty, "\(reader): blank at \(size)")
                settle(0.7)
                if reader == "end" {
                    XCTAssertTrue(list.follow, "\(size) ended the following")
                    XCTAssertLessThan(abs(endGap(list)), 1, "\(reader): off the end at \(size)")
                } else {
                    XCTAssertTrue(shown(list).contains(reader), "\(reader) lost at \(size): \(shown(list))")
                }
            }
        }
    }

    /// Thrown to where no row is, as no known path leaves it: the same
    /// layout pass brings it back, following the end or not.
    func testAPageThrownPastItsRowsComesBack() throws {
        let (stage, list, _) = try host(Self.content(0..<300))
        let cv = list.collectionView!
        for up in [false, true] {
            if up {
                XCTAssertTrue(stage.handle.scroll(to: "m200", fraction: 0, animated: false))
                settle(0.1)
            }
            cv.contentOffset.y = cv.contentSize.height + 4000
            cv.layoutIfNeeded()
            XCTAssertFalse(shown(list).isEmpty, "blank, further up: \(up)")
            settle(0.3)
            XCTAssertEqual(shown(list).last, "m299")
            cv.contentOffset.y = -4000
            cv.layoutIfNeeded()
            XCTAssertFalse(shown(list).isEmpty, "blank over the top, further up: \(up)")
            settle(0.1)
        }
    }

    /// A drag can end without its end being told. The page still minds its
    /// ends after one: what is left of the conversation is on screen.
    func testADragWhoseEndWasNeverToldLeavesRows() throws {
        let (stage, list, _) = try host(Self.content(0..<300))
        let cv = list.collectionView!
        list.scrollViewWillBeginDragging(cv)
        XCTAssertFalse(list.follow)
        stage.content = Self.content(0..<6)
        settle(0.3)
        XCTAssertFalse(shown(list).isEmpty, "blank after the conversation shrank")
        cv.contentOffset.y = cv.contentSize.height + 4000
        cv.layoutIfNeeded()
        XCTAssertFalse(shown(list).isEmpty, "blank past the end")
    }

    /// A card opened, scrolled past and come back to is still open: its cell
    /// is another one by then.
    func testAnOpenedCardStaysOpenInAnotherCell() throws {
        struct Card: View {
            @KeptFold("tool") var open = false
            let opens: Bool
            let read: (Bool) -> Void
            var body: some View {
                let _ = read(open)
                Color.clear.onAppear { if opens { open = true } }
            }
        }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let folds = RowFolds()
        func draw(_ row: String, opens: Bool = false) -> Bool? {
            var last: Bool?
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: Card(opens: opens) { last = $0 }
                .environment(\.rowFolds, folds).environment(\.rowFoldKey, row))
            window.makeKeyAndVisible()
            windows.append(window)
            settle(0.2)
            return last
        }
        XCTAssertEqual(draw("a", opens: true), true)
        XCTAssertEqual(draw("a"), true)
        XCTAssertEqual(draw("b"), false)
    }

    // MARK: Places

    func testEarlierRowsLandAboveTheReader() throws {
        var c = Self.content(100..<160)
        c.hasOlder = true
        let (stage, list, window) = try host(c)
        XCTAssertTrue(stage.handle.scroll(to: "m104", fraction: 0.2, animated: false))
        settle(0.2)
        let before = try XCTUnwrap(y("m104", list))
        stage.content.loadingOlder = true
        settle(0.05)
        stage.content = Self.content(100..<160, older: 50..<100)
        for _ in 0..<12 {
            settle(0.016)
            window.layoutIfNeeded()
            XCTAssertEqual(try XCTUnwrap(y("m104", list)), before, accuracy: 1)
        }
    }

    /// Down through long replies nothing has measured yet: each row met on
    /// the way takes its real height without the page moving back under the
    /// finger, and the end is reached.
    func testScrollingDownPastUnmeasuredRowsNeverGoesBack() throws {
        let (stage, list, _) = try host(Self.content(0..<300))
        XCTAssertTrue(stage.handle.scroll(to: "m30", fraction: 0, animated: false))
        settle(0.2)
        let cv = list.collectionView!
        XCTAssertLessThan(cv.contentSize.height, 200_000)
        for step in 0..<60 {
            let top = try XCTUnwrap(shown(list).first)
            let before = try XCTUnwrap(y(top, list))
            cv.contentOffset.y += 160
            cv.layoutIfNeeded()
            settle(0.016)
            XCTAssertFalse(shown(list).isEmpty, "blank at step \(step)")
            if let after = y(top, list) { XCTAssertEqual(after, before - 160, accuracy: 1, "step \(step): \(top)") }
        }
        XCTAssertFalse(list.follow)
    }

    func testAReplyIsFollowedToItsEnd() throws {
        let (stage, list, _) = try host(Self.content(0..<120))
        for i in 120..<126 {
            stage.content.live.append(AgentChatGroup(items: [Self.item(i)]))
            settle(0.05)
            XCTAssertFalse(shown(list).isEmpty)
        }
        settle(1.2)
        XCTAssertLessThan(abs(endGap(list)), 1)
        XCTAssertEqual(shown(list).last, "m125")
        XCTAssertTrue(list.atBottom)
    }

    func testToTheEndFromFarUp() throws {
        let (stage, list, _) = try host(Self.content(0..<300))
        XCTAssertTrue(stage.handle.scroll(to: "m5", fraction: 0, animated: false))
        settle(0.2)
        XCTAssertFalse(list.atBottom)
        XCTAssertEqual(stage.follows.last, false)
        stage.handle.scrollToEnd()
        settle(1.2)
        XCTAssertLessThan(abs(endGap(list)), 1)
        XCTAssertEqual(shown(list).last, "m299")
        XCTAssertEqual(stage.follows.last, true)
        XCTAssertEqual(stage.atBottoms.last, true)
    }

    func testARailJumpLandsOnItsRow() throws {
        let (stage, list, _) = try host(Self.content(0..<300))
        for (id, animated) in [("m18", true), ("m27", true), ("m270", true), ("m9", false)] {
            XCTAssertTrue(stage.handle.scroll(to: id, fraction: 0, animated: animated))
            settle(1)
            XCTAssertEqual(try XCTUnwrap(y(id, list)), list.collectionView.adjustedContentInset.top, accuracy: 1.5, id)
            XCTAssertEqual(try XCTUnwrap(stage.rail[id]), 0, accuracy: 1.5, id)
        }
        XCTAssertFalse(stage.handle.scroll(to: "gone", fraction: 0, animated: true))
    }

    /// Another conversation in the same page starts at its own end.
    func testAnotherPaneStartsAtItsEnd() throws {
        let (stage, list, _) = try host(Self.content(0..<200))
        XCTAssertTrue(stage.handle.scroll(to: "m20", fraction: 0, animated: false))
        settle(0.1)
        stage.content = Self.content(500..<580, pane: "q")
        settle(0.4)
        XCTAssertEqual(shown(list).last, "m579")
        XCTAssertTrue(list.follow)
    }

    func testAShortConversationSitsAtTheTop() throws {
        let (_, list, _) = try host(Self.content(1..<3))
        XCTAssertEqual(try XCTUnwrap(y("m1", list)), list.collectionView.adjustedContentInset.top + 12, accuracy: 1)
    }

    // MARK: Rows built ahead (RowsAhead)

    private func waiting(_ list: AgentChatListController) -> [BuiltRow] {
        list.ahead.rows.values.filter { $0.content.superview === list.ahead.room }
    }

    private func waitingIDs(_ list: AgentChatListController) -> Set<String> {
        Set(waiting(list).compactMap { $0.item as? String })
    }

    private func scroll(_ list: AgentChatListController, by dy: CGFloat) {
        let cv = list.collectionView!
        cv.setContentOffset(CGPoint(x: 0, y: max(-cv.adjustedContentInset.top, cv.contentOffset.y + dy)), animated: false)
        cv.layoutIfNeeded()
    }

    /// No cell on screen without its row, whichever way it got it.
    private func expectNoBareCells(_ list: AgentChatListController, _ what: String, line: UInt = #line) {
        XCTAssertFalse(shown(list).isEmpty, "blank: \(what)", line: line)
        for cell in list.collectionView.visibleCells {
            XCTAssertFalse(cell.contentView.subviews.isEmpty && cell.subviews.count < 2, "a bare cell: \(what)", line: line)
            if let row = RowsAhead.row(in: cell) {
                XCTAssertTrue(row.content.isDescendant(of: cell), "\(row.item) is blank: \(what)", line: line)
            }
        }
    }

    /// The screen above a conversation just opened waits built, and the
    /// cells that scroll in show those very rows, as high as laid out.
    func testTheNextScreenWaitsAndIsShownAsItIs() throws {
        let (_, list, _) = try host(Self.content(0..<200))
        settle(2)
        let cv = list.collectionView!
        let ready = waiting(list)
        XCTAssertGreaterThan(ready.count, 1)
        let heights = Dictionary(uniqueKeysWithValues: ready.map { ($0.item, $0.height) })
        scroll(list, by: -cv.bounds.height * 0.8)
        var found = 0
        for cell in cv.visibleCells {
            guard let row = RowsAhead.row(in: cell), let height = heights[row.item] else { continue }
            XCTAssertTrue(ready.contains { $0 === row }, "\(row.item) was built again")
            XCTAssertEqual(cell.bounds.height, height, accuracy: 1)
            found += 1
        }
        XCTAssertGreaterThan(found, 1)
        expectNoBareCells(list, "scrolled up")
    }

    /// Up and down again, with rests in which rows are built and without.
    func testNoCellIsBareWithRowsWaiting() throws {
        let (_, list, _) = try host(Self.content(0..<200))
        settle(1)
        let height = list.collectionView.bounds.height
        for (step, dy) in [-0.8, -0.8, 0.5, -1.7, 0.9, 0.9, -0.4, -3, 2.5, 6].enumerated() {
            scroll(list, by: height * dy)
            expectNoBareCells(list, "step \(step)")
            settle(step % 3 == 0 ? 0.02 : 0.6)
            expectNoBareCells(list, "step \(step), at rest")
        }
        XCTAssertLessThan(list.ahead.rows.count, 45, "of 200 rows")
    }

    /// Steps kept open for their opener, a thought under way and the reply
    /// being written are built as they are seen.
    func testWhatIsStillWrittenIsNotBuiltAhead() throws {
        var content = Self.content(0..<60)
        content.working = true
        content.live.append(AgentChatGroup(items: [Self.item(60)]))
        let (stage, list, _) = try host(content)
        settle(1.5)
        // Followed: nothing at all.
        XCTAssertTrue(waiting(list).isEmpty)
        // Read further up, scrolling down: all but the last.
        XCTAssertTrue(stage.handle.scroll(to: "m52", fraction: 0, animated: false))
        settle(0.2)
        scroll(list, by: 30)
        settle(1.5)
        XCTAssertFalse(waitingIDs(list).contains("m60"))
        XCTAssertNil(list.ahead.rows["m60"])
        stage.content.working = false
        settle(1.5)
        expectNoBareCells(list, "the reply ended")
    }

    func testAnotherPaneAndAMemoryWarningLetGoOfThem() throws {
        let (stage, list, _) = try host(Self.content(0..<200))
        settle(1.5)
        XCTAssertFalse(waiting(list).isEmpty)
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: UIApplication.shared)
        XCTAssertTrue(list.ahead.rows.isEmpty)
        XCTAssertTrue(list.ahead.room.subviews.isEmpty)
        expectNoBareCells(list, "a memory warning")
        scroll(list, by: -300)
        settle(1.5)
        XCTAssertFalse(waiting(list).isEmpty)
        // The same ids in another conversation: none of the first one's rows.
        let old = waiting(list)
        stage.content = Self.content(0..<190, pane: "q")
        settle(0.1)
        XCTAssertTrue(old.allSatisfy { row in !list.ahead.rows.values.contains { $0 === row } })
        settle(1.5)
        // A shorter conversation than the last: UIKit's own way back from
        // beyond the end must not carry it off (postmortem/420).
        XCTAssertEqual(shown(list).last, "m189")
        XCTAssertTrue(list.follow)
        expectNoBareCells(list, "another pane")
    }

    /// Rows wait at the width of the page they were laid out for.
    func testRowsWaitAtThePagesWidth() throws {
        let (stage, list, _) = try host(Self.content(0..<200))
        settle(1.5)
        XCTAssertFalse(waiting(list).isEmpty)
        stage.width = 340
        settle(2)
        let rows = waiting(list)
        XCTAssertFalse(rows.isEmpty)
        for row in rows { XCTAssertEqual(row.content.bounds.width, list.collectionView.bounds.width, accuracy: 0.5) }
        expectNoBareCells(list, "narrower")
    }

    /// Another turn changes what every row reads, not what it says: the
    /// waiting rows are handed it. One whose text changed is built again.
    func testAWaitingRowIsKeptWhileItSaysTheSame() throws {
        let (stage, list, _) = try host(Self.content(0..<200))
        settle(1.5)
        let before = Dictionary(uniqueKeysWithValues: waiting(list).compactMap { row in (row.item as? String).map { ($0, row) } })
        XCTAssertGreaterThan(before.count, 1)
        let changed = try XCTUnwrap(before.keys.sorted().first)
        let i = try XCTUnwrap(stage.content.live.firstIndex { $0.id == changed })
        stage.content.live[i] = AgentChatGroup(items: [HerdrChatItem(.object(["id": .string(changed), "kind": "assistant", "text": "Changed"]))!])
        stage.content.live.append(AgentChatGroup(items: [Self.item(200)]))
        settle(2)
        let after = Dictionary(uniqueKeysWithValues: waiting(list).compactMap { row in (row.item as? String).map { ($0, row) } })
        for (id, row) in after where id != changed && before[id] != nil {
            XCTAssertTrue(before[id] === row, "\(id) was built again")
        }
        XCTAssertFalse(after[changed].map { $0 === before[changed] } ?? false)
        XCTAssertTrue(stage.handle.scroll(to: changed, fraction: 0, animated: false))
        settle(0.3)
        let index = try XCTUnwrap(list.ids.firstIndex(of: changed))
        let cell = try XCTUnwrap(list.collectionView.cellForItem(at: IndexPath(item: index, section: 0)))
        XCTAssertLessThan(cell.bounds.height, 60)
        expectNoBareCells(list, "a changed row")
    }

    /// Whatever takes a row out of a cell on screen, the cell gets it back.
    func testABareCellIsGivenItsRowBack() throws {
        let (_, list, _) = try host(Self.content(0..<200))
        settle(1.5)
        scroll(list, by: -list.collectionView.bounds.height * 0.8)
        let cell = try XCTUnwrap(list.collectionView.visibleCells.first { RowsAhead.row(in: $0) != nil })
        let row = try XCTUnwrap(RowsAhead.row(in: cell))
        list.ahead.room.addSubview(row.content)
        XCTAssertFalse(row.content.isDescendant(of: cell))
        XCTAssertTrue(RowsAhead.takeBack(cell))
        XCTAssertTrue(row.content.isDescendant(of: cell))
        XCTAssertFalse(RowsAhead.takeBack(cell))
    }

    // MARK: Rows built a slice at a time (RowSlices)

    private static let longReply = (1...10).map { n in
        n % 5 == 0 ? "```swift\nlet step = \(n)\nprint(step)\n```"
            : "Paragraph \(n), with enough words in it to run over the end of the line and on to a second one of the page."
    }.joined(separator: "\n\n")

    /// Every fourth row a reply of ten blocks, the others a line.
    private static func longContent() -> AgentListContent {
        var c = AgentListContent()
        c.paneID = "p"
        c.live = (0..<80).map { i in
            let text = i % 4 == 0 ? longReply : "Row \(i)"
            return AgentChatGroup(items: [HerdrChatItem(.object(["id": .string("m\(i)"), "kind": "assistant", "text": .string(text)]))!])
        }
        return c
    }

    /// How high a long reply is in a cell that built it by itself.
    private func longHeight() throws -> CGFloat {
        let (stage, list, window) = try host(Self.longContent())
        XCTAssertTrue(stage.handle.scroll(to: "m40", fraction: 0, animated: false))
        settle(0.05)
        let index = try XCTUnwrap(list.ids.firstIndex(of: "m40"))
        let height = try XCTUnwrap(list.collectionView.cellForItem(at: IndexPath(item: index, section: 0))).bounds.height
        window.isHidden = true
        return height
    }

    /// A page that moves has the long reply it comes to built a block at a
    /// time, and shows it all, as high as a cell would have made it.
    func testALongReplyIsBuiltABlockAtATimeWhileThePageMoves() throws {
        let height = try longHeight()
        XCTAssertGreaterThan(height, 400)
        let (_, list, _) = try host(Self.longContent())
        var cut: Set<String> = []
        var met: Set<String> = []
        // Off the end first: a page that close to it is taken back there.
        scroll(list, by: -300)
        XCTAssertFalse(list.follow)
        let from = list.collectionView.contentOffset.y
        for _ in 0..<700 {
            scroll(list, by: -4)
            settle(0.004)
            cut.formUnion(waiting(list).filter { !$0.isWhole }.compactMap { $0.item as? String })
            XCTAssertLessThan(waiting(list).filter { !$0.isWhole }.count, 2, "one at a time")
            for cell in list.collectionView.visibleCells {
                guard let row = RowsAhead.row(in: cell), let id = row.item as? String, cut.contains(id) else { continue }
                XCTAssertTrue(row.isWhole, "\(id) is shown cut short")
                XCTAssertEqual(cell.bounds.height, height, accuracy: 1, id)
                met.insert(id)
            }
        }
        XCTAssertLessThan(list.collectionView.contentOffset.y, from - 1500)
        XCTAssertGreaterThan(cut.count, 1)
        XCTAssertGreaterThan(met.count, 1)
        expectNoBareCells(list, "after a long scroll")
    }

    /// The page gets to a reply before all of it is there: the rest of it
    /// is built at once.
    func testAReplyReachedEarlyIsShownWhole() throws {
        let height = try longHeight()
        let (_, list, _) = try host(Self.longContent())
        var found = 0
        for _ in 0..<60 where found < 3 {
            for _ in 0..<40 where !waiting(list).contains(where: { !$0.isWhole }) {
                scroll(list, by: -10)
                settle(0.004)
            }
            guard let row = waiting(list).first(where: { !$0.isWhole }), let id = row.item as? String else { continue }
            let index = try XCTUnwrap(list.ids.firstIndex(of: id))
            while list.collectionView.cellForItem(at: IndexPath(item: index, section: 0)) == nil,
                  list.collectionView.contentOffset.y > 0 { scroll(list, by: -200) }
            let cell = try XCTUnwrap(list.collectionView.cellForItem(at: IndexPath(item: index, section: 0)))
            XCTAssertTrue(RowsAhead.row(in: cell) === row, "\(id) was built again")
            XCTAssertTrue(row.isWhole)
            XCTAssertEqual(cell.bounds.height, height, accuracy: 1, id)
            expectNoBareCells(list, "\(id) met early")
            found += 1
        }
        XCTAssertEqual(found, 3)
    }

    /// Nobody waits with half a reply: a page at rest has them whole.
    func testAPageAtRestHasItsRowsWhole() throws {
        let height = try longHeight()
        let (_, list, _) = try host(Self.longContent())
        for _ in 0..<30 { scroll(list, by: -8); settle(0.004) }
        settle(3)
        XCTAssertFalse(waiting(list).isEmpty)
        XCTAssertTrue(waiting(list).allSatisfy(\.isWhole))
        // And as high as they will be: how far ahead the page has rows goes
        // by it.
        let long = waiting(list).filter { ($0.item as? String).flatMap { Int($0.dropFirst()) }.map { $0 % 4 == 0 } ?? false }
        XCTAssertFalse(long.isEmpty)
        for row in long { XCTAssertEqual(row.height, height, accuracy: 1, "\(row.item)") }
    }

    func testSlicesGrowABlockAtATime() {
        let blocks = MarkdownCache.blocks(Self.longReply, streaming: false)
        XCTAssertEqual(blocks.count, 10)
        let slices = RowSlices()
        XCTAssertTrue(slices.head(blocks).isEmpty)
        for n in 1...10 {
            XCTAssertFalse(slices.isWhole)
            slices.grow()
            XCTAssertEqual(slices.head(blocks).map(\.id), blocks.prefix(n).map(\.id))
        }
        XCTAssertTrue(slices.isWhole)
    }

    func testAReplyReachedEarlyHasAllItsSlices() {
        let blocks = MarkdownCache.blocks(Self.longReply, streaming: false)
        let slices = RowSlices()
        XCTAssertTrue(slices.head(blocks).isEmpty)
        slices.finish()
        XCTAssertEqual(slices.head(blocks).count, 10)
        XCTAssertTrue(slices.isWhole)
        // One of a single block is whole from the start.
        let short = RowSlices()
        XCTAssertEqual(short.head(Array(blocks.prefix(1))).count, 1)
        XCTAssertTrue(short.isWhole)
    }
}
