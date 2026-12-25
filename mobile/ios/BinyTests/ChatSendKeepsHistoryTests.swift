import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// yetone 2026-11-06, personal chat: "每次提交完消息就会全不见了". After a
/// send the whole conversation went blank until the reply arrived. The rows
/// were all there (in the model and on the Mac): the lazy stack's start
/// slid with the tail, it re-estimated its length by thousands of points,
/// and the pin to the bottom landed where it had realized no row.
@MainActor
final class ChatSendKeepsHistoryTests: XCTestCase {
    private final class FakeBackend: Backend, @unchecked Sendable {
        let body: Data
        init(body: Data) { self.body = body }
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            if method == "GET", path.hasPrefix("/api/threads/") { return HTTPResponse(status: 200, headers: [:], body: self.body) }
            return HTTPResponse(status: 404, headers: [:], body: Data(#"{"error":"nope"}"#.utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    /// Its own thread per test: a failed send's text waits in the outbox,
    /// and the next model of the same thread would restore it.
    private var tid = ""

    override func setUp() {
        super.setUp()
        tid = "send-keeps-history-\(UUID().uuidString.prefix(8))"
    }

    /// The incident's shape: hundreds of rows, and after the last user
    /// message a run of long assistant rows (routine reports), so the send
    /// moves the tail by many rows at once.
    private func threadJSON(count: Int = 509, run: Int = 8, tallEvery: Int? = nil) throws -> Data {
        let words = String(repeating: "上午你在这件事上耗了不少时间，下午的会议改到了三点。", count: 12)
        var messages: [[String: Any]] = []
        for i in 0..<count {
            let role = i >= count - run ? "assistant" : (i % 2 == 0 ? "user" : "assistant")
            var text = role == "user" ? "第 \(i) 条" : "\(i) " + words
            // The second shape: short replies, with now and then one many
            // screens long (a routine report) further up.
            if let tallEvery {
                text = role == "user" ? "第 \(i) 条" : (i % tallEvery == 1 && i < count - run ? "\(i) " + String(repeating: words, count: 8) : "\(i) 好的，记下了。")
            }
            messages.append(["id": "\(tid)--m\(i)", "threadId": tid, "message": ["id": "m\(i)", "role": role, "parts": [["type": "text", "text": text]]]])
        }
        let thread: [String: Any] = ["id": tid, "title": "Biny", "model": "p:m", "isGenerating": false, "isFavorited": false, "isIncognito": false,
                                     "createdAt": "2026-11-03T18:31:49.267Z", "updatedAt": "2026-11-06T05:07:01.502Z",
                                     "metadata": ["activePath": messages.map { $0["id"]! }], "messages": messages]
        return try JSONSerialization.data(withJSONObject: thread)
    }

    private func loadedModel(_ app: AppModel, tallEvery: Int? = nil, run: Int = 8) async throws -> ThreadModel {
        app.useBackendForTesting(FakeBackend(body: try threadJSON(run: run, tallEvery: tallEvery)))
        let model = app.threadModel(for: tid)
        for _ in 0..<100 where !model.loaded { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(model.loaded)
        XCTAssertEqual(model.messages.count, 509)
        return model
    }

    /// A send never takes a row away, and one that fails keeps them all
    /// (its own bubble stays for Retry).
    func testFailedSendKeepsEveryRow() async throws {
        let app = AppModel()
        let model = try await loadedModel(app)
        let before = model.messages.map(\.id)
        await model.send(text: "你好", files: [])
        XCTAssertNotNil(model.lastError, "no socket: the send fails")
        XCTAssertGreaterThanOrEqual(model.messages.count, before.count + 1)
        XCTAssertEqual(Array(model.messages.map(\.id).prefix(before.count)), before)
        XCTAssertEqual(model.messages.last?.role, .user)
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertGreaterThanOrEqual(model.messages.count, before.count + 1)
    }

    /// The page shows rows right after a send, before any reply event.
    func testPersonalChatShowsRowsAfterSend() async throws {
        try await showsRowsAfterSend(tallEvery: nil, run: 8)
    }

    /// yetone 2026-11-06, again after the fix above: "我提交消息还是会所有的
    /// 消息都消失，往上滑动一下它才出现". Short replies after the last user
    /// message, taller rows further up: the send moved the short ones into
    /// the lazy stack, which estimated them at the tall rows' average,
    /// grew by thousands of points and drew no row where the page sat
    /// (the real thread: content 29005 → 36292, blank until the reply).
    func testPersonalChatShowsRowsAfterSendPastTallRows() async throws {
        try await showsRowsAfterSend(tallEvery: 6, run: 3)
    }

    /// Agent chats hold the sent exchange at the top, then release the hold
    /// cleanly once the turn finishes — without ever blanking the list.
    func testAgentChatShowsRowsAcrossSendAndTurnEnd() async throws {
        let app = AppModel()
        let model = try await loadedModel(app, tallEvery: 6, run: 3)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChatView(model: model)
        }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(800))

        let cv = try XCTUnwrap(Self.findCollectionView(in: window))
        XCTAssertGreaterThan(cv.visibleCells.count, 0)
        XCTAssertGreaterThan(ink(window), 0.02)

        await model.send(text: "check status", files: [])
        for wait in [50, 300, 600] {
            try await Task.sleep(for: .milliseconds(wait))
            XCTAssertGreaterThan(cv.visibleCells.count, 0, "no visible cells \(wait)ms after agent send")
            XCTAssertGreaterThan(ink(window), 0.02, "blank page \(wait)ms after agent send")
        }
    }

    /// Regression test (Discord: Ian, Been, QC): the chat collection view's
    /// bottom adjustedContentInset must include the bottom composer band so
    /// scrolling to the bottom keeps the last message above the composer
    /// instead of hiding it behind the composer pill.
    func testLastMessageClearsBottomComposerWhenScrolledToBottom() async throws {
        let app = AppModel()
        let model = try await loadedModel(app, tallEvery: nil, run: 4)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChatView(model: model)
        }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(900))

        let cv = try XCTUnwrap(Self.findCollectionView(in: window))
        // Bottom inset must account for both the home indicator and the composer band (> 90pt on iPhone).
        XCTAssertGreaterThan(
            cv.adjustedContentInset.bottom, 80,
            "adjustedContentInset.bottom=\(cv.adjustedContentInset.bottom) must include composer bottomBand height"
        )
        let lastSection = cv.numberOfSections - 1
        let lastItem = cv.numberOfItems(inSection: lastSection) - 1
        let lastIP = IndexPath(item: lastItem, section: lastSection)
        let attrs = try XCTUnwrap(cv.layoutAttributesForItem(at: lastIP))
        let maxOffsetY = max(-cv.adjustedContentInset.top, cv.contentSize.height + cv.adjustedContentInset.bottom - cv.bounds.height)
        cv.setContentOffset(CGPoint(x: 0, y: maxOffsetY), animated: false)
        cv.layoutIfNeeded()
        // At max scroll offset, the last item's bottom edge in window coordinates must sit
        // above the bottom composer band (window.bounds.maxY - cv.adjustedContentInset.bottom).
        let lastBottomInWindow = cv.convert(CGPoint(x: 0, y: attrs.frame.maxY), to: window).y
        let composerTopInWindow = window.bounds.maxY - cv.adjustedContentInset.bottom
        XCTAssertLessThanOrEqual(
            lastBottomInWindow, composerTopInWindow + 1,
            "last message bottom (\(lastBottomInWindow)) overlaps composer top (\(composerTopInWindow)); bottomInset=\(cv.adjustedContentInset.bottom)"
        )
    }

    /// Discord: Taichi94, a thread of 2000+ messages: rows drew over each
    /// other (the body over the 已运行/已思考 steps). Scrolling reuses cells
    /// for other rows; each must take the height of the row it now shows,
    /// never the one it showed before.
    func testReusedCellsTakeTheirOwnRowsHeight() async throws {
        let app = AppModel()
        let model = try await loadedModel(app, tallEvery: 6, run: 3)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChatView(model: model).toolbar(.hidden, for: .navigationBar)
        }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .seconds(2))
        let cv = try XCTUnwrap(Self.findCollectionView(in: window))
        var checked = 0
        for _ in 0..<24 {
            cv.setContentOffset(CGPoint(x: 0, y: max(-cv.adjustedContentInset.top, cv.contentOffset.y - cv.bounds.height * 1.5)), animated: false)
            cv.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(250))
            cv.layoutIfNeeded()
            let cells = cv.visibleCells.sorted { $0.frame.minY < $1.frame.minY }
            for (a, b) in zip(cells, cells.dropFirst()) {
                XCTAssertLessThanOrEqual(a.frame.maxY, b.frame.minY + 1, "rows overlap at y=\(b.frame.minY)")
            }
            for cell in cells where cell.bounds.width > 0 {
                let fit = cell.contentView.systemLayoutSizeFitting(
                    CGSize(width: cell.bounds.width, height: UIView.layoutFittingCompressedSize.height),
                    withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel
                ).height
                XCTAssertEqual(cell.frame.height, fit, accuracy: 2, "a cell at y=\(cell.frame.minY) is \(cell.frame.height) tall, its row \(fit)")
                checked += 1
            }
            if cv.contentOffset.y <= -cv.adjustedContentInset.top + 1 { break }
        }
        print("REUSE checked=\(checked)")
        XCTAssertGreaterThan(checked, 20)
    }

    private func showsRowsAfterSend(tallEvery: Int?, run: Int) async throws {
        let app = AppModel()
        let model = try await loadedModel(app, tallEvery: tallEvery, run: run)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            ChatView(model: model).environment(\.personalChat, true).toolbar(.hidden, for: .navigationBar)
        }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .seconds(2))
        let cv = try XCTUnwrap(Self.findCollectionView(in: window))
        let before = ink(window)
        print("SENDKEEPS before ink=\(before) cells=\(cv.visibleCells.count)")
        XCTAssertGreaterThan(cv.visibleCells.count, 0)
        XCTAssertGreaterThan(before, 0.02, "the loaded page shows rows")

        await model.send(text: "你好", files: [])
        // Must never blank at any point — neither immediately nor after settling.
        for wait in [50, 300, 1200] {
            try await Task.sleep(for: .milliseconds(wait))
            let now = ink(window)
            print("SENDKEEPS +\(wait)ms ink=\(now) cells=\(cv.visibleCells.count) messages=\(model.messages.count)")
            XCTAssertGreaterThan(cv.visibleCells.count, 0, "no visible cells \(wait)ms after the send")
            XCTAssertGreaterThan(now, 0.02, "blank page \(wait)ms after the send")
        }
    }

    private static func findCollectionView(in root: UIView) -> ChatListCollectionView? {
        if let cv = root as? ChatListCollectionView { return cv }
        for sub in root.subviews {
            if let found = findCollectionView(in: sub) { return found }
        }
        return nil
    }

    /// Share of the reading area (between the top tenth and 70% down) that
    /// differs from the page's background: about 0 on a blank page.
    private func ink(_ window: UIWindow) -> Double {
        let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        guard let cg = img.cgImage, let data = cg.dataProvider?.data, let p = CFDataGetBytePtr(data) else { return 0 }
        let bpr = cg.bytesPerRow, bpp = cg.bitsPerPixel / 8, w = cg.width, bottom = cg.height * 7 / 10
        let edge = bpr * (cg.height / 2) + bpp * 2
        var diff = 0, total = 0
        for y in stride(from: cg.height / 10, to: bottom, by: 4) {
            for x in stride(from: 0, to: w, by: 4) {
                let o = bpr * y + bpp * x
                total += 1
                if (0..<3).reduce(0, { $0 + abs(Int(p[o + $1]) - Int(p[edge + $1])) }) > 30 { diff += 1 }
            }
        }
        return Double(diff) / Double(max(total, 1))
    }

    /// Regression test (Discord: hutao): iPad landscape centers the readable
    /// message column symmetrically within the detail pane (after sidebar safe
    /// area), matching the composer's `.readableColumn()`, and clamps transient
    /// side insets that exceed container width.
    func testIPadLandscapeSectionHorizontalInsetsCenterWithinDetailPane() {
        // iPad Pro 13" landscape (1376pt) with 350pt sidebar overlay:
        // usable detail pane = 1026pt, readable = 780pt -> 123pt on each side of column.
        let open = ChatCollectionViewController.sectionHorizontalInsets(
            totalWidth: 1376,
            side: ChatView.SideInsets(leading: 350, trailing: 0)
        )
        XCTAssertEqual(open.leading, 473, accuracy: 0.5)
        XCTAssertEqual(open.trailing, 123, accuracy: 0.5)
        XCTAssertEqual(1376 - open.leading - open.trailing, Theme.Spacing.readable, accuracy: 0.5)

        // Sidebar hidden (1376pt full width): 298pt on each side.
        let hidden = ChatCollectionViewController.sectionHorizontalInsets(
            totalWidth: 1376,
            side: ChatView.SideInsets(leading: 0, trailing: 0)
        )
        XCTAssertEqual(hidden.leading, 298, accuracy: 0.5)
        XCTAssertEqual(hidden.trailing, 298, accuracy: 0.5)

        // Transient narrow width smaller than stale side inset never overflows.
        let clamped = ChatCollectionViewController.sectionHorizontalInsets(
            totalWidth: 300,
            side: ChatView.SideInsets(leading: 350, trailing: 40)
        )
        XCTAssertEqual(clamped.leading, 300, accuracy: 0.5)
        XCTAssertEqual(clamped.trailing, 0, accuracy: 0.5)
    }

    /// Regression test (Discord: Kano): PastingTextView's placeholder stays
    /// vertically centered in the text view frame even when the host frame is
    /// taller than one line of text (e.g. `.small` Dynamic Type in a 36pt/48pt capsule).
    func testComposerPlaceholderIsVerticallyCentered() {
        let tv = PastingTextView(frame: CGRect(x: 0, y: 0, width: 260, height: 36))
        tv.placeholder.text = "按住 说话"
        tv.text = ""
        tv.updatePlaceholder()
        tv.setNeedsLayout()
        tv.layoutIfNeeded()
        XCTAssertFalse(tv.placeholder.isHidden)
        XCTAssertGreaterThan(tv.placeholder.frame.height, 0)
        XCTAssertEqual(
            tv.placeholder.frame.midY,
            tv.bounds.midY,
            accuracy: 1.0,
            "placeholder midY (\(tv.placeholder.frame.midY)) must match text view midY (\(tv.bounds.midY))"
        )
    }
}
