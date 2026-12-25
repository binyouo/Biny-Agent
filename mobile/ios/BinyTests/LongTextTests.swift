import SwiftUI
import XCTest
@testable import Biny

/// A message of tens of thousands of characters shows its head in the chat
/// and all of it, in pieces, in a sheet (Discord: Taichi94).
final class LongTextTests: XCTestCase {
    func testShortTextIsWhole() {
        XCTAssertNil(LongText.head("short"))
        XCTAssertNil(LongText.head(String(repeating: "长", count: LongText.cap / 3)))
    }

    func testHeadEndsAtAParagraphWithinTheCap() {
        let para = String(repeating: "今天的定时汇报，市场平稳。", count: 20)
        let text = Array(repeating: para, count: 200).joined(separator: "\n\n")
        guard let head = LongText.head(text) else { return XCTFail("not cut") }
        XCTAssertLessThanOrEqual(head.utf8.count, LongText.cap)
        XCTAssertGreaterThan(head.utf8.count, LongText.cap / 2)
        XCTAssertTrue(text.hasPrefix(head))
        XCTAssertTrue(head.hasSuffix("。"))
    }

    func testHeadOfOneLongLineCutsAtACharacter() {
        let text = "a" + String(repeating: "长", count: 20_000)
        guard let head = LongText.head(text) else { return XCTFail("not cut") }
        XCTAssertLessThanOrEqual(head.utf8.count, LongText.cap)
        XCTAssertTrue(text.hasPrefix(head))
    }

    func testPiecesKeepTheTextAndTheirFences() {
        var parts: [String] = []
        for i in 0..<60 {
            parts.append("## 第 \(i) 节\n\n" + String(repeating: "正文内容。", count: 40))
            if i % 10 == 3 {
                parts.append("```go\n" + Array(repeating: "fmt.Println(\"x\")", count: 900).joined(separator: "\n") + "\n```")
            }
            if i % 17 == 5 { parts.append("~~~~\n" + String(repeating: "宽", count: 5_000) + "\n~~~~") }
        }
        let text = parts.joined(separator: "\n\n")
        let pieces = LongText.pieces(text)
        XCTAssertGreaterThanOrEqual(pieces.count, text.utf8.count / (5 * LongText.piece))
        for p in pieces {
            XCTAssertLessThanOrEqual(p.utf8.count, 5 * LongText.piece + 64, String(p.prefix(40)))
            var open: Substring? = nil
            for line in p.split(separator: "\n", omittingEmptySubsequences: false) {
                guard let m = LongText.fenceMark(line) else { continue }
                if let o = open { if m.first == o.first, m.count >= o.count { open = nil } } else { open = m }
            }
            XCTAssertNil(open, "an unclosed fence in \(p.prefix(40))")
        }
        let prose = { (s: String) in s.split(separator: "\n").filter { LongText.fenceMark($0) == nil }.joined() }
        XCTAssertEqual(prose(pieces.joined(separator: "\n")), prose(text))
    }

    // MARK: - Laid out

    private static func longReply() -> String {
        var b = ""
        var i = 0
        while b.utf8.count < 120_000 {
            i += 1
            b += "## 第 \(i) 节\n\n今天的定时汇报：市场整体平稳，**重点**关注三件事。这里是一段比较长的正文，用来把消息撑到超过聊天里显示的上限。\n\n- 第一条\n- 第二条\n\n"
        }
        return b
    }

    @MainActor
    private func show<V: View>(_ view: V, _ name: String) throws -> TimeInterval {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let start = Date()
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        let took = Date().timeIntervalSince(start)
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        if let dir = ProcessInfo.processInfo.environment["LONGTEXT_SHOTS"] {
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try img.pngData()?.write(to: URL(fileURLWithPath: dir + "/" + name + ".png"))
        }
        window.isHidden = true
        return took
    }

    /// A 120 KB reply in a chat row: its head and the note, quickly.
    @MainActor
    func testALongReplyShowsItsHead() throws {
        let took = try show(ScrollView { MarkdownText(text: Self.longReply()).padding(16) }.defaultScrollAnchor(.bottom), "row")
        XCTAssertLessThan(took, 6, "laying out the row took \(took)s")
    }

    /// The sheet with all of it.
    @MainActor
    func testTheSheetShowsAllOfIt() throws {
        let took = try show(LongTextSheet(text: Self.longReply()), "sheet")
        XCTAssertLessThan(took, 3, "laying out the sheet took \(took)s")
    }

    // A long reply goes on in rows of its own in the chat list, each within
    // the cap, together all of it, every fence closed (Discord: Been).
    func testRowsKeepTheTextWithinTheCap() throws {
        XCTAssertNil(LongText.rows("short"))
        var parts: [String] = []
        for i in 0..<80 {
            parts.append("## 第 \(i) 节\n\n" + String(repeating: "正文内容。", count: 60))
            if i % 20 == 3 {
                parts.append("```go\n" + Array(repeating: "fmt.Println(\"x\")", count: 900).joined(separator: "\n") + "\n```")
            }
        }
        let text = parts.joined(separator: "\n\n")
        let rows = try XCTUnwrap(LongText.rows(text))
        XCTAssertGreaterThan(rows.count, 2)
        for r in rows {
            XCTAssertLessThanOrEqual(r.utf8.count, LongText.cap)
            XCTAssertEqual(r.components(separatedBy: "```").count % 2, 1, "an open fence")
        }
        let strip = { (s: String) in s.replacingOccurrences(of: "```go", with: "").replacingOccurrences(of: "```", with: "").filter { !$0.isWhitespace } }
        XCTAssertEqual(strip(rows.joined(separator: "\n\n")), strip(text))
        // The first row starts the reply (a fence it cuts is closed after).
        XCTAssertTrue(text.hasPrefix(String(rows[0].prefix(2_000))))
    }

    private static func reply(_ parts: String) -> ChatMessage {
        ChatMessage(.parse(#"{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":\#(parts)}}"#)!)!
    }

    private static func json(_ s: String) -> String {
        String(data: try! JSONEncoder().encode(s), encoding: .utf8)!
    }

    // The words a finished reply ends with: the list goes on with them; not
    // when a tool call comes after them, nor for a short reply.
    func testLongTailIsTheReplysLastWords() {
        let long = Array(repeating: String(repeating: "很长的回复。", count: 50), count: 60).joined(separator: "\n\n")
        let tool = #"{"type":"tool-Read","toolCallId":"c1","state":"output-available","input":{"file_path":"a"}}"#
        let ends = Self.reply("[\(tool),{\"type\":\"text\",\"text\":\(Self.json(long)),\"state\":\"done\"}]")
        XCTAssertEqual(MessageRow.longTail(ends, personal: false), long)
        let then = Self.reply("[{\"type\":\"text\",\"text\":\(Self.json(long)),\"state\":\"done\"},\(tool)]")
        XCTAssertNil(MessageRow.longTail(then, personal: false))
        let short = Self.reply(#"[{"type":"text","text":"hi","state":"done"}]"#)
        XCTAssertNil(MessageRow.longTail(short, personal: false))
    }

    // Its row shows only the first of them when the list goes on with it.
    @MainActor
    func testTheReplysRowShowsItsFirstRow() throws {
        let text = Self.longReply()
        let rows = try XCTUnwrap(LongText.rows(text))
        let took = try show(MarkdownText(text: text).environment(\.longReplyRows, text), "first row")
        XCTAssertLessThan(took, 3, "laying out the first row took \(took)s")
        XCTAssertLessThanOrEqual(rows[0].utf8.count, LongText.cap)
    }
}
