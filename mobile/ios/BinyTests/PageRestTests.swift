import MarkdownUI
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A table comes in without its selection and is given it once the page has
/// been still (PM-435).
@MainActor
final class PageRestTests: XCTestCase {
    private static var apps: [AppModel] = []
    private var window: UIWindow?

    override func tearDown() {
        window?.isHidden = true
        window = nil
        super.tearDown()
    }

    func testOneAtATimeAndNoneThatIsGone() {
        let rest = PageRest()
        var asked = 0
        rest.asked = { asked += 1 }
        let first = PageRest.Wait(), last = PageRest.Wait()
        var gone: PageRest.Wait? = PageRest.Wait()
        rest.add(first)
        rest.add(first)
        rest.add(gone!)
        rest.add(last)
        XCTAssertEqual(asked, 3)
        gone = nil
        XCTAssertTrue(rest.next())
        XCTAssertTrue(first.over)
        XCTAssertFalse(last.over)
        XCTAssertTrue(rest.next())
        XCTAssertTrue(last.over)
        XCTAssertTrue(rest.isEmpty)
        XCTAssertFalse(rest.next())
        rest.add(first)
        XCTAssertTrue(rest.isEmpty, "one that is over waits again")
    }

    /// What is on the screen first, and no row ahead of it before its time.
    func testOnlyWhatIsShown() {
        let rest = PageRest(), ahead = PageRest.Wait(), seen = PageRest.Wait()
        rest.add(ahead, in: "ahead")
        rest.add(seen, in: "seen")
        XCTAssertTrue(rest.next { $0 == AnyHashable("seen") })
        XCTAssertTrue(seen.over)
        XCTAssertFalse(rest.next { $0 == AnyHashable("seen") })
        XCTAssertFalse(ahead.over)
        XCTAssertFalse(rest.isEmpty)
        XCTAssertTrue(rest.next { $0 == AnyHashable("ahead") })
        XCTAssertTrue(ahead.over)
    }

    private static let list = "- one **bold** and `code`\n- two is long enough to go on to a second line of its own\n  1. inner"

    /// A list, as the table.
    func testAListIsAsSelectableAsBefore() throws {
        let text = MarkdownText(text: Self.list)
        let always = try show(text)
        let selectable = classes(always), looks = picture(always)
        let rest = PageRest()
        let view = try show(text.environment(\.pageRest, rest.row("row")))
        XCTAssertFalse(rest.isEmpty)
        XCTAssertNotEqual(classes(view), selectable, "selectable while the page may still move")
        XCTAssertLessThanOrEqual(off(picture(view), looks), 16)
        XCTAssertTrue(rest.next())
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        XCTAssertTrue(rest.isEmpty)
        XCTAssertEqual(classes(view), selectable)
        XCTAssertLessThanOrEqual(off(picture(view), looks), 2)
    }

    private static let table = "| Step | Result |\n| --- | --- |\n| build | **passed** |\n| upload | `waiting` |"

    private func show(_ view: some View) throws -> UIView {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window?.isHidden = true
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: view.frame(width: 340).fixedSize(horizontal: false, vertical: true))
        host.view.backgroundColor = .white
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        self.window = window
        return host.view
    }

    private func classes(_ view: UIView) -> [String] {
        ([String(describing: type(of: view))] + view.interactions.map { String(describing: type(of: $0)) } + view.subviews.flatMap(classes))
            // The host's own, named by what it shows.
            .filter { !$0.contains("HostingView") }.sorted()
    }

    private func picture(_ view: UIView) -> [UInt8] {
        let image = UIGraphicsImageRenderer(size: view.bounds.size).image { _ in view.drawHierarchy(in: view.bounds, afterScreenUpdates: true) }
        guard let cg = image.cgImage else { return [] }
        var out = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        CGContext(data: &out, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?
            .draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        return out
    }

    /// The most any part of a pixel is off; 255 for pictures of two sizes.
    private func off(_ a: [UInt8], _ b: [UInt8]) -> Int {
        guard !a.isEmpty, a.count == b.count else { return 255 }
        return zip(a, b).lazy.map { abs(Int($0) - Int($1)) }.max() ?? 255
    }

    /// What it is given is the selection the text round it has, and nothing
    /// of the table moves for it.
    func testTheTableIsAsSelectableAsBefore() throws {
        let text = MarkdownText(text: Self.table)
        let always = try show(text)
        let selectable = classes(always), looks = picture(always)
        let rest = PageRest()
        let view = try show(text.environment(\.pageRest, rest.row("row")))
        XCTAssertFalse(rest.isEmpty)
        XCTAssertNotEqual(classes(view), selectable, "selectable while the page may still move")
        // Selectable text is smoothed a little differently: some fifty pixels
        // are off by 12 of 255 at most. Letters that moved are off by far more.
        XCTAssertLessThanOrEqual(off(picture(view), looks), 16)
        XCTAssertTrue(rest.next())
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        XCTAssertTrue(rest.isEmpty)
        XCTAssertEqual(classes(view), selectable)
        XCTAssertLessThanOrEqual(off(picture(view), looks), 2)
    }

    /// Your own message, as the table: its words wait, the bubble stands.
    func testYourOwnWordsAreAsSelectableAsBefore() throws {
        for text in ["How did the run go? Look at `sync.log` too.", "Plain words of my own, long enough to go on to a second line",
                     "Run this:\n```\nmake all\n```\nand tell me"] {
            let row = try own(text)
            let always = try show(row)
            let selectable = classes(always), looks = picture(always)
            let rest = PageRest()
            let view = try show(row.environment(\.pageRest, rest.row("row")))
            XCTAssertFalse(rest.isEmpty)
            XCTAssertNotEqual(classes(view), selectable, "selectable while the page may still move")
            XCTAssertLessThanOrEqual(off(picture(view), looks), 16, String(text.prefix(12)))
            XCTAssertTrue(rest.next())
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
            XCTAssertTrue(rest.isEmpty)
            XCTAssertEqual(classes(view), selectable)
            XCTAssertLessThanOrEqual(off(picture(view), looks), 2)
        }
    }

    /// Pages of words in one paragraph break their lines a word apart once
    /// selectable: they do not wait, so nothing moves under the reader.
    func testAPasteOfYourOwnDoesNotWait() throws {
        for times in [400, 4000] {
            let rest = PageRest()
            _ = try show(try own(String(repeating: "a long paste of words ", count: times)).environment(\.pageRest, rest.row("row")))
            XCTAssertTrue(rest.isEmpty)
        }
        for (block, pages) in [(String(repeating: "a long line of words ", count: 400), true), (String(repeating: "- a line of a long list\n", count: 400), false)] {
            XCTAssertEqual(try XCTUnwrap(PlainProse.read(block, typeSize: .large)).pages, pages)
        }
    }

    private func own(_ text: String) throws -> some View {
        let app = AppModel()
        Self.apps.append(app)
        let model = app.threadModel(for: "own-words")
        let message = try XCTUnwrap(ChatMessage(["id": "own", "threadId": "own-words", "createdAt": "2026-12-20T10:00:00.000Z",
                                                 "message": ["role": "user", "parts": .array([["type": "text", "text": .string(text)]])]]))
        return MessageRow(message: message, isLast: false, generating: false)
            .environment(\.sendRippleLeaves, true).environment(app).environment(model).environment(model.workspace).environment(model.flight)
    }

    /// A block with a link in it is not selectable, and waits for nothing.
    func testATableWithALinkDoesNotWait() throws {
        let rest = PageRest()
        _ = try show(MarkdownText(text: "| a | b |\n| --- | --- |\n| [x](mailto:hi@biny.online) | c |").environment(\.pageRest, rest.row("row")))
        XCTAssertTrue(rest.isEmpty)
    }

    private func open() async throws -> ChatCollectionViewController {
        let app = AppModel()
        Self.apps.append(app)
        let model = app.threadModel(for: "page-rest")
        let thread = try XCTUnwrap(ChatThread(["id": "page-rest", "title": "Rest", "createdAt": "2026-12-20T10:00:00.000Z",
                                               "updatedAt": "2026-12-20T10:00:00.000Z", "isGenerating": false]))
        model.devSeed(thread: thread, messages: try (0..<40).map { i in
            try XCTUnwrap(ChatMessage([
                "id": .string("m\(i)"), "threadId": "page-rest", "createdAt": "2026-12-20T10:00:00.000Z",
                "message": ["role": .string(i % 2 == 0 ? "user" : "assistant"),
                            "parts": .array([["type": "text", "text": .string(i % 2 == 0 ? "How did run \(i) go?" : "Run \(i):\n\n" + Self.table)]])],
            ]))
        }, generating: false)
        ReadMarks.markSeen(model)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(app))
        window.makeKeyAndVisible()
        self.window = window
        window.layoutIfNeeded()
        func list(in view: UIView) -> ChatListCollectionView? {
            (view as? ChatListCollectionView) ?? view.subviews.lazy.compactMap(list).first
        }
        let cv = try XCTUnwrap(list(in: window))
        var next: UIResponder? = cv
        while let r = next, !(r is ChatCollectionViewController) { next = r.next }
        return try XCTUnwrap(next as? ChatCollectionViewController)
    }

    private func wait(for what: String, _ done: () -> Bool) async throws {
        for _ in 0..<150 where !done() { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(done(), what)
    }

    private func waits(_ vc: ChatCollectionViewController) -> Bool { vc.ahead.restIsWaiting }

    /// In a chat: none is waiting any more on the screen a moment after the
    /// page stopped, and one that moves keeps them waiting.
    func testAPageAtRestLeavesNoTableWaiting() async throws {
        let vc = try await open()
        try await wait(for: "still waiting after the chat opened") { !waits(vc) && !vc.ahead.rows.isEmpty }
        let cv = vc.collectionView!
        var waited = false, waiting = false
        for _ in 0..<40 {
            cv.setContentOffset(CGPoint(x: 0, y: max(-cv.adjustedContentInset.top, cv.contentOffset.y - 90)), animated: false)
            cv.layoutIfNeeded()
            let moved = CACurrentMediaTime()
            try await Task.sleep(for: .milliseconds(16))
            // A busy Mac may leave the page still for as long as a rest.
            guard CACurrentMediaTime() - moved < RowsAhead.still * 0.8 else { waiting = false; continue }
            if waiting { XCTAssertTrue(waits(vc), "a table was made again under a moving page") }
            waiting = waits(vc)
            waited = waited || waiting
        }
        XCTAssertTrue(waited, "no table came in without its selection")
        try await wait(for: "still waiting after the page stopped") { !waits(vc) }
    }
}
