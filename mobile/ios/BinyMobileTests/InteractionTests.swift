@testable import BinyMobile
import UniformTypeIdentifiers
import XCTest

final class InteractionTests: XCTestCase {
    func testQuoteTravelsWithTheTextAndComesBackApart() {
        let sent = MessageQuote.join("first\n\nsecond", "my reply\nline two")
        XCTAssertEqual(sent, "> first\n> \n> second\n\nmy reply\nline two")
        let parts = MessageQuote.split(sent)
        XCTAssertEqual(parts.quote, "first\n\nsecond")
        XCTAssertEqual(parts.body, "my reply\nline two")
    }

    func testTextWithoutALeadingQuoteIsLeftAlone() {
        XCTAssertEqual(MessageQuote.join(nil, "hello"), "hello")
        XCTAssertNil(MessageQuote.split("a > b\n> later").quote)
        XCTAssertEqual(MessageQuote.split("a > b\n> later").body, "a > b\n> later")
        XCTAssertEqual(MessageQuote.split(MessageQuote.join("only", "")).body, "")
    }

    func testVoiceAimPrefersTheButtonsOverSlidingUp() {
        let cancel = CGRect(x: 20, y: 600, width: 160, height: 44)
        let edit = CGRect(x: 190, y: 600, width: 160, height: 44)
        let start = CGPoint(x: 200, y: 700)
        func aim(_ x: CGFloat, _ y: CGFloat) -> VoiceAim { .at(CGPoint(x: x, y: y), from: start, cancel: cancel, edit: edit) }
        XCTAssertEqual(aim(200, 690), .send)
        XCTAssertEqual(aim(250, 620), .edit, "80pt up is past the cancel distance but on the edit button")
        XCTAssertEqual(aim(250, 651), .edit, "a near miss still counts")
        XCTAssertEqual(aim(100, 620), .cancel)
        XCTAssertEqual(aim(250, 560), .cancel, "above the buttons cancels")
    }

    func testRailFollowsTheFingerAndCompressesLongConversations() {
        let height: CGFloat = 600
        XCTAssertEqual(TurnRail.step(count: 5, height: height), 15)
        XCTAssertEqual(TurnRail.index(at: 300, count: 5, height: height), 2)
        XCTAssertEqual(TurnRail.index(at: 0, count: 5, height: height), 0)
        XCTAssertEqual(TurnRail.index(at: 600, count: 5, height: height), 4)
        XCTAssertLessThanOrEqual(TurnRail.step(count: 200, height: height) * 199, height - 160 + 0.001)
        let size = CGSize(width: 400, height: height)
        XCTAssertTrue(TurnRail.grips(CGPoint(x: 390, y: 300), count: 5, size: size))
        XCTAssertFalse(TurnRail.grips(CGPoint(x: 360, y: 300), count: 5, size: size), "content keeps its own touches")
        XCTAssertFalse(TurnRail.grips(CGPoint(x: 390, y: 100), count: 5, size: size))
        XCTAssertFalse(TurnRail.grips(CGPoint(x: 390, y: 300), count: 1, size: size))
    }

    func testToolSummarySaysWhatHappened() throws {
        func tool(_ id: String, _ extra: String) throws -> TimelineTool {
            try JSONDecoder().decode(TimelineTool.self, from: Data(#"{"id":"\#(id)","tool":"T","status":"success"\#(extra)}"#.utf8))
        }
        let edit = try tool("1", #","path":"a.ts","diff":"+x""#)
        let again = try tool("2", #","path":"a.ts","diff":"+y""#)
        let run = try tool("3", #","command":{"command":"ls","stdout":"","stderr":""}"#)
        let read = try tool("4", "")
        XCTAssertEqual(ToolSummary.text([edit, again, run, read]), "改了 1 个文件，运行了 1 条命令，另用了 1 个工具")
        XCTAssertEqual(ToolSummary.text([read]), "使用了 1 个工具")
    }

    func testOnlyRealFilesCanBePasted() {
        XCTAssertEqual(AttachmentLoader.pastedFileType(in: ["com.adobe.pdf", "public.file-url"]), .pdf)
        XCTAssertNil(AttachmentLoader.pastedFileType(in: ["public.utf8-plain-text", "public.url"]))
        XCTAssertNil(AttachmentLoader.pastedFileType(in: ["public.html", "public.rtf"]))
        XCTAssertNil(AttachmentLoader.pastedFileType(in: []))
    }

    func testContextUsageShowsAPercentageOnlyWhenTheLimitIsKnown() {
        let known = SessionContext.Usage(used: 124_000, window: 200_000, estimated: false)
        XCTAssertEqual(known.fraction, 0.62)
        XCTAssertEqual(known.summary, "62% · 12.4万 / 20万")
        let unknown = SessionContext.Usage(used: 900, window: nil, estimated: true)
        XCTAssertNil(unknown.fraction)
        XCTAssertEqual(unknown.summary, "已用 900")
        XCTAssertEqual(SessionContext.Usage(used: 300, window: 200, estimated: true).fraction, 1, "an over-full context fills the ring")
    }

    @MainActor func testShortcutTextWaitsOnThePhoneUntilItIsTaken() {
        let saved = LocalState.shortcuts
        defer { LocalState.shortcuts = saved }
        LocalState.shortcuts = []
        let app = AppModel()
        app.path = [.sessions]
        app.queueShortcut("  \n")
        app.queueShortcut(" 买牛奶 ")
        app.queueShortcut("看构建结果")
        XCTAssertTrue(app.path.isEmpty, "the home page is where it gets sent")
        XCTAssertEqual(AppModel().shortcuts, ["买牛奶", "看构建结果"], "still there after the app was closed")
        XCTAssertEqual(app.takeShortcut(), "买牛奶")
        XCTAssertEqual(LocalState.shortcuts, ["看构建结果"])
    }
}
