import SwiftUI
import XCTest
@testable import Biny

/// Links, commands and mentions drawn as one piece in the composers (Discord:
/// lxcontract, ɴᴇᴋᴏ), as in the desktop's cmp_marks_test.go.
@MainActor
final class ComposerMarksTests: XCTestCase {
    private func cut(_ text: String, _ marks: [ComposerMarks.Mark]) -> [String] {
        marks.map { (text as NSString).substring(with: NSRange(location: $0.start, length: $0.end - $0.start)) }
    }

    private func links(_ text: String) -> [String] { cut(text, ComposerMarks.links(in: text)) }

    func testLinks() {
        XCTAssertEqual(links("看下 https://github.com/a/b。"), ["https://github.com/a/b"])
        XCTAssertEqual(links("(http://localhost:3000/x)"), ["http://localhost:3000/x"])
        XCTAssertEqual(links("😀 https://a.dev, https://b.dev/c."), ["https://a.dev", "https://b.dev/c"])
        XCTAssertEqual(ComposerMarks.links(in: "x https://a.dev").first, .init(start: 2, host: 10, end: 15))
        for typed in ["https://", "https://exam", "https://example.c", "[docs](https://example.com)", "```\ncurl https://example.com\n```"] {
            XCTAssertEqual(links(typed), [], typed)
        }
        XCTAssertEqual(links("```\nx\n``` https://example.com").count, 1)
    }

    func testAnAgentsCommandAndMentionsAreOnlyOnesItHas() {
        let commands = [AgentCommand("compact", ""), AgentCommand("git:commit", "")]
        let names = [AgentCommand("pdf", "")]
        func pieces(_ t: String, _ sigil: Character? = "$") -> [String] {
            cut(t, ComposerMarks.agentPieces(t, commands: commands, sigil: sigil, mentions: names))
        }
        XCTAssertEqual(pieces("/compact"), ["/compact"])
        XCTAssertEqual(pieces("/git:commit now"), ["/git:commit"])
        XCTAssertEqual(pieces("/usr/bin is a path"), [])
        XCTAssertEqual(pieces("run /compact"), [])
        XCTAssertEqual(pieces("use $pdf. It costs $5"), ["$pdf"])
        XCTAssertEqual(pieces("a$pdf $pdfs"), [])
        XCTAssertEqual(pieces("ask @agent-pdf: now", "@"), ["@agent-pdf"])
        XCTAssertEqual(pieces("ask @pdf", nil), [])
    }

    func testAChatsPicksAreItsReferencesAndSkills() {
        let tokens = ["foo", "foo bar"].map { ComposerReferenceToken(label: $0, uri: "biny://thread/\($0.count)", kind: "thread") }
        let t = "<pdf> read @foo bar and @foo, not @food or <div>"
        XCTAssertEqual(cut(t, ComposerMarks.chatPieces(t, tokens: tokens, skills: ["pdf"])), ["@foo bar", "@foo", "<pdf>"])
    }

    /// The text view as it is on screen: the draft whole, its scheme shown as
    /// the icon's room, the caret beside it as tall as anywhere.
    private func field(_ text: String, width: CGFloat = 300, dark: Bool = false) -> (UIWindow, PastingTextView) {
        let frame = CGRect(x: 0, y: 0, width: width + 32, height: 160)
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map(UIWindow.init(windowScene:)) ?? UIWindow(frame: frame)
        window.frame = frame
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        window.backgroundColor = .systemBackground
        let view = PastingTextView(frame: CGRect(x: 16, y: 16, width: width, height: 128))
        view.font = .preferredFont(forTextStyle: .body)
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.backgroundColor = .clear
        let root = UIViewController()
        window.rootViewController = root
        root.view.addSubview(view)
        window.isHidden = false
        view.marks.pieces = {
            ComposerMarks.agentPieces($0, commands: [AgentCommand("compact", "")], sigil: "$", mentions: [AgentCommand("pdf", "")])
                + ComposerMarks.chatPieces($0, tokens: [], skills: ["xlsx"])
        }
        view.text = text
        view.marks.refresh()
        view.layoutIfNeeded()
        return (window, view)
    }

    private func x(_ view: UITextView, _ at: Int) -> CGFloat {
        view.caretRect(for: view.position(from: view.beginningOfDocument, offset: at)!).minX
    }

    func testTheSchemeTakesTheIconsRoomAndTheDraftIsWhole() throws {
        let (window, view) = field("see https://a.dev/x now")
        defer { window.isHidden = true }
        XCTAssertNotNil(view.textLayoutManager)
        XCTAssertEqual(view.text, "see https://a.dev/x now")
        let em = view.font!.pointSize
        let room = x(view, 12) - x(view, 4)
        XCTAssertEqual(room, em * 1.15, accuracy: 2)
        let line = view.caretRect(for: view.beginningOfDocument).height
        for at in [4, 12, 13, 19] {
            XCTAssertEqual(view.caretRect(for: view.position(from: view.beginningOfDocument, offset: at)!).height, line, accuracy: 3, "at \(at)")
        }
        // Undone to raw text once the scheme is broken.
        view.selectedRange = NSRange(location: 12, length: 0)
        view.deleteBackward()
        view.layoutIfNeeded()
        XCTAssertEqual(view.text, "see https:/a.dev/x now")
        XCTAssertGreaterThan(x(view, 11) - x(view, 4), em * 2)
    }

    func testTheIconStaysWithItsHost() {
        for width in stride(from: CGFloat(90), through: 200, by: 11) {
            let (window, view) = field("look at this https://example.com/a", width: width)
            defer { window.isHidden = true }
            let a = view.caretRect(for: view.position(from: view.beginningOfDocument, offset: 14)!)
            let b = view.caretRect(for: view.position(from: view.beginningOfDocument, offset: 22)!)
            XCTAssertEqual(a.midY, b.midY, accuracy: 4, "width \(width)")
        }
    }

    func testCaretPassesTheIcon() {
        let (window, view) = field("see https://a.dev/x now")
        defer { window.isHidden = true }
        view.selectedRange = NSRange(location: 12, length: 0)
        view.marks.caretMoved()
        view.selectedRange = NSRange(location: 11, length: 0)
        view.marks.caretMoved()
        XCTAssertEqual(view.selectedRange.location, 4)
        view.selectedRange = NSRange(location: 5, length: 0)
        view.marks.caretMoved()
        XCTAssertEqual(view.selectedRange.location, 12)
    }

    func testCommandsThatArriveLaterAreMarked() {
        let (window, view) = field("```\nhttps://a.dev/x")
        defer { window.isHidden = true }
        let raw = x(view, 12) - x(view, 4)
        view.text = "```\n```\nhttps://a.dev/x"
        view.marks.refresh()
        view.layoutIfNeeded()
        XCTAssertLessThan(x(view, 16) - x(view, 8), raw)
    }

    /// A command keeps to one line: "/" stayed behind at the end of the last.
    func testATokenIsNotCutAfterItsSlash() {
        for width in stride(from: CGFloat(60), through: 160, by: 4) {
            let (window, view) = field("first then <xlsx> it", width: width)
            defer { window.isHidden = true }
            let y = { (at: Int) in view.caretRect(for: view.position(from: view.beginningOfDocument, offset: at)!).midY }
            XCTAssertEqual(y(11), y(15), accuracy: 1, "\(width) wide")
        }
    }

    /// The looks, for a person: set DESIGN_SHOTS_DIR.
    func testShots() throws {
        guard let dir = ProcessInfo.processInfo.environment["DESIGN_SHOTS_DIR"] else { throw XCTSkip("no DESIGN_SHOTS_DIR") }
        for dark in [false, true] {
            let (window, view) = field("/compact 看下 https://github.com/yetone/alma/pull/576?tab=files 再用 $pdf 和 <xlsx> 整理，然后 https://a.dev。", dark: dark)
            // Clear of the status bar, whose edge blurs what is under it.
            window.frame.size.height = 260
            view.frame.origin.y = 110
            view.becomeFirstResponder()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try XCTUnwrap(image.pngData()).write(to: URL(fileURLWithPath: dir).appendingPathComponent("marks-\(dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }
}
