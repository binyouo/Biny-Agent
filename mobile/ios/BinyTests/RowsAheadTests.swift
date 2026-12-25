import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Rows of the next screen are built while the page is still and shown as
/// they are (RowsAhead), so that a long reply is not built in the frame it
/// scrolls in.
@MainActor
final class RowsAheadTests: XCTestCase {
    /// ThreadModel holds its AppModel unowned (ChatReturnPlaceTests).
    private static var apps: [AppModel] = []
    private var window: UIWindow?

    override func tearDown() {
        window?.isHidden = true
        window = nil
        super.tearDown()
    }

    private func message(_ i: Int, _ text: String? = nil) throws -> ChatMessage {
        let body = String(repeating: "A reply long enough to wrap over a few lines. ", count: 2 + i % 5)
        return try XCTUnwrap(ChatMessage([
            "id": .string("m\(i)"), "threadId": "rows-ahead", "createdAt": "2026-12-20T10:00:00.000Z",
            "message": ["role": .string(i % 2 == 0 ? "user" : "assistant"),
                        "parts": .array([["type": "text", "text": .string(text ?? "\(i) " + body)]])],
        ]))
    }

    private func seed(_ model: ThreadModel, count: Int = 200, generating: Bool = false, changed: [Int: String] = [:]) throws {
        let thread = try XCTUnwrap(ChatThread(["id": "rows-ahead", "title": "Rows", "createdAt": "2026-12-20T10:00:00.000Z",
                                               "updatedAt": "2026-12-20T10:00:00.000Z", "isGenerating": .bool(generating)]))
        model.devSeed(thread: thread, messages: try (0..<count).map { try message($0, changed[$0]) }, generating: generating)
    }

    private func open(count: Int = 200, generating: Bool = false, changed: [Int: String] = [:], wait: Double = 2.5) async throws -> (ThreadModel, ChatCollectionViewController, ChatListCollectionView) {
        let app = AppModel()
        Self.apps.append(app)
        let model = app.threadModel(for: "rows-ahead")
        try seed(model, count: count, generating: generating, changed: changed)
        // Read before: an unread reply opens at its start, not at the end.
        ReadMarks.markSeen(model)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(app))
        window.makeKeyAndVisible()
        self.window = window
        window.layoutIfNeeded()
        if wait > 0 { try await Task.sleep(for: .seconds(wait)) }
        let cv = try XCTUnwrap(Self.list(in: window))
        var next: UIResponder? = cv
        while let r = next, !(r is ChatCollectionViewController) { next = r.next }
        return (model, try XCTUnwrap(next as? ChatCollectionViewController), cv)
    }

    private static func list(in view: UIView) -> ChatListCollectionView? {
        if let cv = view as? ChatListCollectionView { return cv }
        for sub in view.subviews { if let found = list(in: sub) { return found } }
        return nil
    }

    private func waiting(_ vc: ChatCollectionViewController) -> [BuiltRow] {
        vc.ahead.rows.values.filter { $0.content.superview === vc.ahead.room }
    }

    private func row(_ cell: UICollectionViewCell) -> BuiltRow? {
        (cell.contentConfiguration as? BuiltRowConfiguration)?.row
    }

    private func scroll(_ cv: UICollectionView, by dy: CGFloat) {
        cv.setContentOffset(CGPoint(x: 0, y: max(-cv.adjustedContentInset.top, cv.contentOffset.y + dy)), animated: false)
        cv.layoutIfNeeded()
    }

    private func endGap(_ cv: UICollectionView) -> CGFloat {
        max(-cv.adjustedContentInset.top, cv.contentSize.height + cv.adjustedContentInset.bottom - cv.bounds.height) - cv.contentOffset.y
    }

    /// Opening a chat makes the rows at its end and no others: the first
    /// page of its oldest ones used to be made too, and scrolled away from
    /// (postmortem/420).
    func testOpeningMakesTheRowsShownAndNoOthers() async throws {
        let (_, vc, cv) = try await open(wait: 0)
        XCTAssertEqual(cv.indexPathsForVisibleItems.map(\.item).max(), 199)
        XCTAssertLessThan(abs(endGap(cv)), 1)
        XCTAssertGreaterThan(cv.visibleCells.count, 1)
        // A row just out of sight may be made: its height was not known.
        XCTAssertLessThanOrEqual(vc.cellBoxes.count, cv.visibleCells.count + 1)
    }

    /// Rows far shorter than the layout takes them for: the page is full
    /// and at its end all the same, in the first frame.
    func testAChatOfOneWordRowsOpensFullAndAtItsEnd() async throws {
        let words = Dictionary(uniqueKeysWithValues: (0..<60).map { ($0, "ok") })
        let (_, _, cv) = try await open(count: 60, changed: words, wait: 0)
        XCTAssertLessThan(abs(endGap(cv)), 1)
        let top = try XCTUnwrap(cv.visibleCells.map(\.frame.minY).min())
        XCTAssertLessThan(top, cv.contentOffset.y + cv.adjustedContentInset.top + 1)
    }

    /// Its rows take their real heights once the page is up, and UIKit
    /// moves the page as they do: still at its end, and it follows what
    /// comes. It used to take that for the reader scrolling up.
    func testAChatJustOpenedStaysAtItsEndAndFollows() async throws {
        for changed in [[:], Dictionary(uniqueKeysWithValues: (0..<200).map { ($0, "ok") })] {
            let (model, vc, cv) = try await open(changed: changed, wait: 1.2)
            XCTAssertTrue(vc.follow)
            XCTAssertLessThan(abs(endGap(cv)), 1)
            model.handle(try XCTUnwrap(ThreadEvent(.object(["type": .string("message_added"), "data": .object([
                "id": .string("new"), "message": .object(["role": .string("assistant"), "parts": .array([.object([
                    "type": .string("text"), "text": .string("ok then"), "state": .string("done")])])])])]))))
            try await Task.sleep(for: .seconds(1))
            XCTAssertEqual(cv.indexPathsForVisibleItems.map(\.item).max(), 200)
            XCTAssertTrue(vc.follow)
            XCTAssertLessThan(abs(endGap(cv)), 1)
            window?.isHidden = true
            window?.rootViewController = nil
        }
    }

    /// The same, opened from the list as a reader does: the first chat of a
    /// launch stopped following in the middle of being put at its end, and
    /// stood 249 pt short of it, with the ↓ showing (postmortem/420).
    func testAChatOpenedFromTheListIsAtItsEndAndFollows() async throws {
        let kept = UserDefaults.standard.object(forKey: "home.personal")
        defer { UserDefaults.standard.set(kept, forKey: "home.personal") }
        for home in [true, false] {
            UserDefaults.standard.set(home, forKey: "home.personal")
            let app = AppModel()
            Self.apps.append(app)
            let thread = try XCTUnwrap(ChatThread(["id": "rows-ahead", "title": "Rows", "createdAt": "2026-12-20T10:00:00.000Z",
                                                   "updatedAt": "2026-12-20T10:00:00.000Z"]))
            app.devSeedThreads([thread], workspaces: [], labels: [])
            let model = app.threadModel(for: "rows-ahead")
            var said: [Int: String] = [:]
            for i in 0..<20 { said[i] = i % 2 == 0 ? "Question \(i): why does the archive fail on CI?" : Self.answer(i) }
            try seed(model, count: 20, changed: said)
            ReadMarks.markSeen(model)
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
            window.makeKeyAndVisible()
            self.window = window
            window.layoutIfNeeded()
            try await Task.sleep(for: .seconds(1.2))
            app.requestedThreadId = "rows-ahead"
            var opened: (ChatCollectionViewController, ChatListCollectionView)?
            for _ in 0..<100 where opened == nil {
                try await Task.sleep(for: .milliseconds(100))
                opened = Self.chats(in: window).first { $0.1.numberOfSections > 0 && $0.1.numberOfItems(inSection: 0) >= 20 }
            }
            let (vc, cv) = try XCTUnwrap(opened, "no chat opened, home \(home)")
            // At rest: at its end for half a second on end, on a busy Mac too.
            var gaps: [Int] = []
            for _ in 0..<50 where gaps.count < 10 || gaps.suffix(5).contains(where: { $0 != 0 }) {
                try await Task.sleep(for: .milliseconds(100))
                gaps.append(Int(endGap(cv).rounded()))
            }
            XCTAssertTrue(vc.follow, "home \(home): \(gaps)")
            XCTAssertLessThan(abs(endGap(cv)), 1, "home \(home): \(gaps)")
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    /// An unread answer opens at its start. A short one leaves the page at
    /// its very end, which then follows what comes; a long one stays put.
    func testAnUnreadAnswerIsFollowedFromOnlyIfItEndsOnScreen() async throws {
        let kept = UserDefaults.standard.object(forKey: "chat.seenReplies")
        defer { UserDefaults.standard.set(kept, forKey: "chat.seenReplies") }
        for (said, follows) in [("All green now.", true), ((0..<12).map(Self.answer).joined(separator: "\n\n"), false)] {
            let app = AppModel()
            Self.apps.append(app)
            let model = app.threadModel(for: "rows-ahead")
            // Read up to the answer before the last one.
            try seed(model, count: 38)
            ReadMarks.markSeen(model)
            try seed(model, count: 40, changed: [39: said])
            XCTAssertTrue(ReadMarks.hasUnreadReply(model))
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(app))
            window.makeKeyAndVisible()
            self.window = window
            window.layoutIfNeeded()
            try await Task.sleep(for: .seconds(2))
            let (vc, cv) = try XCTUnwrap(Self.chats(in: window).first)
            let gap = endGap(cv), y = cv.contentOffset.y
            XCTAssertEqual(vc.follow, follows, "gap \(gap)")
            if follows { XCTAssertLessThan(abs(gap), 1) } else { XCTAssertGreaterThan(gap, 200) }
            model.handle(try XCTUnwrap(ThreadEvent(.object(["type": .string("message_added"), "data": .object([
                "id": .string("new"), "message": .object(["role": .string("assistant"), "parts": .array([.object([
                    "type": .string("text"), "text": .string("And the archive is up."), "state": .string("done")])])])])]))))
            try await Task.sleep(for: .seconds(1))
            if follows {
                XCTAssertLessThan(abs(endGap(cv)), 1, "the next message is out of sight")
            } else {
                XCTAssertEqual(cv.contentOffset.y, y, accuracy: 1, "the page left the answer being read")
            }
            window.isHidden = true
            window.rootViewController = nil
        }
    }

    private static func answer(_ i: Int) -> String {
        """
        Answer \(i). The archive fails because `vendor/Frameworks` only has the old slice, so the linker picks the wrong one.

        1. **Rebuild** for every slice.
        2. **Check deps** with `otool -L`.

        ```swift
        let url = URL(fileURLWithPath: "/tmp/build-\(i)")
        ```

        After that the build on CI should pass again.
        """
    }

    private static func chats(in view: UIView) -> [(ChatCollectionViewController, ChatListCollectionView)] {
        var found = view.subviews.flatMap { chats(in: $0) }
        if let cv = view as? ChatListCollectionView {
            var next: UIResponder? = cv
            while let r = next, !(r is ChatCollectionViewController) { next = r.next }
            if let vc = next as? ChatCollectionViewController { found.append((vc, cv)) }
        }
        return found
    }

    /// Fewer rows than a page: from the top.
    func testAShortChatSitsAtTheTop() async throws {
        let (_, _, cv) = try await open(count: 3, changed: [0: "ok", 1: "ok", 2: "ok"], wait: 0)
        XCTAssertEqual(cv.visibleCells.count, 3)
        XCTAssertEqual(cv.contentOffset.y, -cv.adjustedContentInset.top, accuracy: 1)
    }

    /// The screen above a chat just opened waits built, and the cells that
    /// scroll in show those very rows, as high as they were laid out.
    func testTheNextScreenWaitsAndIsShownAsItIs() async throws {
        let (_, vc, cv) = try await open()
        let ready = waiting(vc)
        XCTAssertGreaterThan(ready.count, 1)
        XCTAssertGreaterThan(vc.ahead.rows.values.reduce(0) { $0 + $1.height }, cv.bounds.height * 1.5)
        let heights = Dictionary(uniqueKeysWithValues: ready.map { ($0.item, $0.height) })
        scroll(cv, by: -cv.bounds.height * 0.8)
        var shown = 0
        for cell in cv.visibleCells {
            guard let row = row(cell), let height = heights[row.item] else { continue }
            XCTAssertTrue(ready.contains { $0 === row }, "\(row.item) was built again")
            XCTAssertTrue(row.content.isDescendant(of: cell))
            XCTAssertEqual(cell.bounds.height, height, accuracy: 1)
            shown += 1
        }
        XCTAssertGreaterThan(shown, 1)
    }

    /// Turned round, the page has the rows below built, and those above go.
    func testRowsAreOnTheSideThePageGoesTo() async throws {
        let (_, vc, cv) = try await open()
        for _ in 0..<6 { scroll(cv, by: -cv.bounds.height * 0.8) }
        scroll(cv, by: 60)
        try await Task.sleep(for: .seconds(1.5))
        let bottom = try XCTUnwrap(cv.indexPathsForVisibleItems.map(\.item).max())
        let index = Dictionary(uniqueKeysWithValues: vc.appliedItems.enumerated().map { (AnyHashable($1), $0) })
        let ready = waiting(vc).compactMap { index[$0.item] }
        XCTAssertGreaterThan(ready.count, 1)
        XCTAssertGreaterThan(try XCTUnwrap(ready.min()), bottom)
    }

    private static let longReply = (1...10).map { n in
        n % 5 == 0 ? "```swift\nlet step = \(n)\nprint(step)\n```"
            : "Paragraph \(n), with enough words in it to run over the end of the line and on to a second one of the page."
    }.joined(separator: "\n\n")

    /// Every fourth message a reply of ten blocks, the others a line.
    private static let longReplies = Dictionary(uniqueKeysWithValues: (0..<80).map { ($0, $0 % 4 == 1 ? longReply : "Row \($0)") })

    /// Whether a cell shows one of the long replies, by what its box holds.
    private func isLong(_ row: BuiltRow) -> Bool {
        (row.box as? CellPayloadBox)?.payload.message.parts.contains { $0.text == Self.longReply } ?? false
    }

    private func id(_ row: BuiltRow) -> String {
        (row.box as? CellPayloadBox)?.payload.message.id ?? "-"
    }

    /// A page that moves has the long reply it comes to built a block at a
    /// time (RowSlices), and shows all of it, as high as a cell makes it.
    func testALongReplyIsBuiltABlockAtATimeWhileThePageMoves() async throws {
        let (_, vc, cv) = try await open(count: 80, changed: Self.longReplies, wait: 1.2)
        // Off the end first: a page that close to it is taken back there.
        scroll(cv, by: -300)
        let from = cv.contentOffset.y
        // By the reply's id; the row itself, for what the cell shows is that
        // very row and not one built again.
        var cut: [String: BuiltRow] = [:]
        var met: [String: CGFloat] = [:]
        var again: Set<String> = []
        for _ in 0..<2000 where met.count < 3 {
            scroll(cv, by: -4)
            try await Task.sleep(for: .milliseconds(4))
            let partial = waiting(vc).filter { !$0.isWhole }
            XCTAssertLessThan(partial.count, 2, "one at a time")
            for row in partial { cut[id(row)] = row }
            for cell in cv.visibleCells {
                guard let row = row(cell), let ahead = cut[id(row)] else { continue }
                XCTAssertTrue(row.isWhole, "shown cut short")
                if row !== ahead { again.insert(id(row)) }
                // A short one is cut too: what is under it comes last.
                if isLong(row) { met[id(row)] = cell.bounds.height }
            }
        }
        let seen = "cut \(cut.keys.sorted()) met \(met.keys.sorted()) again \(again.sorted()) moved \(from - cv.contentOffset.y)"
        XCTAssertGreaterThan(met.count, 2, seen)
        XCTAssertTrue(again.isEmpty, seen)
        // The same reply in a cell that built it by itself.
        vc.ahead.letGoAll()
        cv.setContentOffset(CGPoint(x: 0, y: cv.contentSize.height / 2), animated: false)
        cv.layoutIfNeeded()
        let own = try XCTUnwrap(cv.visibleCells.first { row($0).map { isLong($0) && $0.slices == nil } ?? false })
        XCTAssertGreaterThan(own.bounds.height, 400)
        for height in met.values { XCTAssertEqual(height, own.bounds.height, accuracy: 1) }
    }

    /// The page gets to a reply before all of it is there: the rest of it
    /// is built at once.
    func testAReplyReachedEarlyIsShownWhole() async throws {
        let (_, vc, cv) = try await open(count: 80, changed: Self.longReplies, wait: 1.2)
        scroll(cv, by: -300)
        var found = 0
        for _ in 0..<60 where found < 3 {
            for _ in 0..<40 where !waiting(vc).contains(where: { !$0.isWhole && isLong($0) }) {
                scroll(cv, by: -10)
                try await Task.sleep(for: .milliseconds(4))
            }
            guard let early = waiting(vc).first(where: { !$0.isWhole && isLong($0) }) else { continue }
            func cell() -> UICollectionViewCell? { cv.visibleCells.first { row($0) === early } }
            for _ in 0..<20 where cell() == nil && !early.spent { scroll(cv, by: -200) }
            let shown = try XCTUnwrap(cell(), "built again")
            XCTAssertTrue(early.isWhole)
            XCTAssertGreaterThan(shown.bounds.height, 400)
            XCTAssertEqual(shown.bounds.height, early.height, accuracy: 1)
            found += 1
        }
        XCTAssertEqual(found, 3)
    }

    /// What builds the rows asks the page which are on the screen, and does
    /// not keep it for that.
    func testAPageThatIsLeftIsLetGo() async throws {
        weak var page: ChatCollectionViewController?
        weak var list: ChatListCollectionView?
        func visit() async throws {
            let (_, vc, cv) = try await open(count: 40, wait: 1.5)
            XCTAssertFalse(vc.ahead.rows.isEmpty)
            page = vc
            list = cv
        }
        try await visit()
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        for _ in 0..<50 where page != nil || list != nil { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertNil(page)
        XCTAssertNil(list)
    }

    /// The buttons under a reply are a slice of their own, after all of its
    /// blocks, and there at once in a row its cell builds by itself.
    func testWhatIsUnderAReplyIsItsLastSlice() throws {
        // In a window, as rows built ahead are: out of one a hosting view
        // does not hear that what it read has changed.
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.isHidden = false
        self.window = window
        func under(_ slices: RowSlices?) -> UIHostingController<some View> {
            let host = UIHostingController(rootView: BuiltLast { Color.red.frame(width: 40, height: 40) }.environment(\.rowSlices, slices))
            host.safeAreaRegions = []
            host.view.frame = CGRect(x: 0, y: 0, width: 300, height: 1000)
            window.addSubview(host.view)
            return host
        }
        func height(_ host: UIHostingController<some View>) -> CGFloat {
            // As RowsAhead draws a row that has grown.
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            return host.sizeThatFits(in: CGSize(width: 300, height: 1000)).height
        }
        XCTAssertEqual(height(under(nil)), 40)

        let blocks = MarkdownSplitter.split("# One\n\nTwo\n\n- Three")
        XCTAssertEqual(blocks.count, 3)
        let slices = RowSlices(), host = under(slices)
        XCTAssertEqual(slices.head(blocks).count, 0)
        XCTAssertEqual(height(host), 0)
        for n in 1...3 {
            slices.grow()
            XCTAssertEqual(slices.head(blocks).count, n)
            XCTAssertEqual(height(host), 0, "after \(n)")
            XCTAssertFalse(slices.isWhole, "after \(n)")
        }
        slices.grow()
        XCTAssertTrue(slices.isWhole)
        XCTAssertEqual(height(host), 40)

        // A reply of one block is there from the first, what is under it not.
        let short = RowSlices(), shortHost = under(short)
        XCTAssertEqual(short.head(Array(blocks.prefix(1))).count, 1)
        XCTAssertEqual(height(shortHost), 0)
        XCTAssertFalse(short.isWhole)
        short.grow()
        XCTAssertTrue(short.isWhole)
        XCTAssertEqual(height(shortHost), 40)

        // The page got there first.
        let early = RowSlices(), earlyHost = under(early)
        XCTAssertEqual(early.head(blocks).count, 0)
        XCTAssertEqual(height(earlyHost), 0)
        early.finish()
        XCTAssertTrue(early.isWhole)
        XCTAssertEqual(early.head(blocks).count, 3)
        XCTAssertEqual(height(earlyHost), 40)

        // Nothing under it: whole with its last block.
        let bare = RowSlices()
        _ = bare.head(blocks)
        for _ in 1...3 { bare.grow() }
        XCTAssertTrue(bare.isWhole)
    }

    /// A row goes with the cell it was in: a scroll through the whole chat
    /// holds on to a few screens of it at most.
    func testALongScrollLeavesNoRowsBehind() async throws {
        let (_, vc, cv) = try await open()
        var most = 0
        while cv.contentOffset.y > -cv.adjustedContentInset.top + 1 {
            scroll(cv, by: -cv.bounds.height * 0.5)
            most = max(most, vc.ahead.rows.count)
        }
        XCTAssertLessThan(most, 45, "of 200 rows")
        XCTAssertFalse(cv.visibleCells.isEmpty)
        for cell in cv.visibleCells {
            if let row = row(cell) { XCTAssertTrue(row.content.isDescendant(of: cell), "\(row.item) is blank") }
        }
    }

    func testAMemoryWarningLetsGoOfThemAll() async throws {
        let (_, vc, cv) = try await open()
        XCTAssertFalse(waiting(vc).isEmpty)
        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: UIApplication.shared)
        XCTAssertTrue(vc.ahead.rows.isEmpty)
        XCTAssertTrue(vc.ahead.room.subviews.isEmpty)
        for cell in cv.visibleCells {
            if let row = row(cell) { XCTAssertTrue(row.content.isDescendant(of: cell), "\(row.item) is blank") }
        }
    }

    /// The page follows a reply being written: no work beside it. Once it
    /// is done the rows are built.
    func testNothingIsBuiltWhileAReplyIsFollowed() async throws {
        let (model, vc, _) = try await open(generating: true)
        XCTAssertTrue(vc.ahead.room.subviews.isEmpty)
        try seed(model, generating: false)
        try await Task.sleep(for: .seconds(2))
        XCTAssertFalse(vc.ahead.room.subviews.isEmpty)
    }

    /// The list takes the nearest row for a cell it makes ahead, and the
    /// page wants that one back: the rows behind it are not built again.
    func testTheRowsBehindOneTakenStay() async throws {
        let (_, vc, _) = try await open()
        let before = waiting(vc)
        XCTAssertGreaterThan(before.count, 2)
        func index(_ row: BuiltRow) -> Int { vc.appliedItems.firstIndex { AnyHashable($0) == row.item } ?? -1 }
        let nearest = try XCTUnwrap(before.max { index($0) < index($1) })
        nearest.content.removeFromSuperview()
        vc.ahead.wake(after: 0)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(nearest.content.superview === vc.ahead.room)
        for row in before { XCTAssertTrue(vc.ahead.rows[row.item] === row, "row \(index(row)) was built again") }
    }

    /// A row that changed while it waited is not shown as it was.
    func testARowChangedWhileItWaitsIsBuiltAgain() async throws {
        let (model, vc, cv) = try await open()
        let top = try XCTUnwrap(cv.indexPathsForVisibleItems.map(\.item).min())
        guard case .message(let key) = vc.appliedItems[top - 1] else { return XCTFail("a message above") }
        let old = try XCTUnwrap(vc.ahead.rows[ChatListItem.message(key)])
        let i = try XCTUnwrap(Int(key.drop { !$0.isNumber }))
        try seed(model, changed: [i: "Changed"])
        let height = old.height
        try await Task.sleep(for: .milliseconds(100))
        scroll(cv, by: -cv.bounds.height * 0.3)
        try await Task.sleep(for: .milliseconds(100))
        let cell = try XCTUnwrap(cv.cellForItem(at: IndexPath(item: top - 1, section: 0)))
        let now = try XCTUnwrap(row(cell))
        XCTAssertEqual((now.box as? CellPayloadBox)?.payload.message.plainText, "Changed")
        XCTAssertTrue(now.content.isDescendant(of: cell))
        XCTAssertLessThan(cell.bounds.height, height - 20)
    }

    @Observable final class Tall {
        var height: CGFloat = 120
    }

    private struct TallRow: View {
        let tall: Tall
        var body: some View { Color.red.frame(height: tall.height).modifier(CellTopAnchored()) }
    }

    /// A picture or a widget loads while its row waits, or a fold closes
    /// once it is shown: its cell is as high as it is by then.
    func testACellIsAsHighAsItsRowHasBecome() async throws {
        let (_, vc, cv) = try await open()
        // All of them, on a busy machine too.
        var there = -1
        for _ in 0..<40 where waiting(vc).count != there || waiting(vc).contains(where: { !$0.isReady }) {
            there = waiting(vc).count
            try await Task.sleep(for: .milliseconds(250))
        }
        XCTAssertGreaterThan(there, 1)
        // The farthest: the list may have a cell for the nearest already.
        let i = try XCTUnwrap(vc.appliedItems.firstIndex { vc.ahead.rows[$0]?.content.superview === vc.ahead.room })
        let old = try XCTUnwrap(vc.ahead.rows[vc.appliedItems[i]])
        let tall = Tall()
        let content = UIHostingConfiguration { TallRow(tall: tall) }.margins(.all, 0).makeContentView()
        vc.ahead.add(BuiltRow(item: old.item, box: old.box, content: content), width: old.content.bounds.width)
        XCTAssertEqual(content.bounds.height, 120, accuracy: 1)
        tall.height = 260
        try await Task.sleep(for: .milliseconds(200))
        while cv.cellForItem(at: IndexPath(item: i, section: 0)) == nil, cv.contentOffset.y > 0 { scroll(cv, by: -40) }
        let cell = try XCTUnwrap(cv.cellForItem(at: IndexPath(item: i, section: 0)))
        XCTAssertTrue(content.isDescendant(of: cell))
        XCTAssertEqual(cell.bounds.height, 260, accuracy: 1)
        // Not in the very frame it scrolled in: UIKit misses that one, in
        // cells of any kind.
        try await Task.sleep(for: .milliseconds(100))
        for height in [90, 310] as [CGFloat] {
            tall.height = height
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual(cell.bounds.height, height, accuracy: 1)
            XCTAssertEqual(content.bounds.height, height, accuracy: 1)
        }
    }

    /// Two cells for one row: the one asked last has it, the other is given
    /// it back when it is shown again.
    func testACellTakesItsRowBack() {
        let content = UIHostingConfiguration { Text("row") }.makeContentView()
        let row = BuiltRow(item: ChatListItem.message("a"), box: NSObject(), content: content)
        let a = UICollectionViewCell(frame: CGRect(x: 0, y: 0, width: 300, height: 50))
        let b = UICollectionViewCell(frame: a.frame)
        a.contentConfiguration = BuiltRowConfiguration(row: row)
        b.contentConfiguration = BuiltRowConfiguration(row: row)
        XCTAssertTrue(content.isDescendant(of: b))
        a.contentConfiguration = a.contentConfiguration
        XCTAssertTrue(content.isDescendant(of: a))
        XCTAssertFalse(content.isDescendant(of: b))
    }
}
