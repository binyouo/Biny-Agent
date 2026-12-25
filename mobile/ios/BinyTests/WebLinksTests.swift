import SwiftUI
import XCTest
@testable import Biny

/// Links in chat text: found in typed text, and given a favicon in markdown.
final class WebLinksTests: XCTestCase {
    func testALinkNotAllWrittenYetIsHeldBack() {
        func cut(_ s: String) -> String { WebLinks.unfinished(s).text }
        for tail in ["[", "[Al", "[Biny]", "[1]", "[Biny](https://a.now ", "**[Biny](https://a.now)", "**[Biny](https://a.now)*", "**", "h", "htt", "[Biny](", "[Biny](https://biny.n", "[Biny](https://a.now/Foo_(b", "[Biny](https://a.now/Foo_(b)", "[Biny](https://a.now \"ti", "**[Al",
                     "![shot](https://a.now/x.p", "[`Row.sw", "<", "<htt", "<https://biny.no", "http", "https:", "https://"] {
            XCTAssertEqual(cut("see " + tail), "see ", tail)
        }
        for whole in ["see [1] ", "see [Biny](https://biny.online)", "**[Biny](https://biny.online)**", "a **b**", "2 * 3", "each", "a[0] and b", "`a[", "\\[ x", "see <https://biny.online>", "a < b", "xhttp", "https://biny.online", "[a]\n\nb", "over https, then"] {
            XCTAssertEqual(cut(whole), whole)
        }
        // Marks that close are not the link's.
        XCTAssertEqual(cut("**a**[Al"), "**a**")
        XCTAssertEqual(cut("**a**[Biny](https://biny.online)"), "**a**[Biny](https://biny.online)")
        XCTAssertEqual(cut("**a**，**[Biny](https://biny.online)"), "**a**，")
        // A name that may go on is not asked for yet.
        XCTAssertEqual(WebLinks.unfinished("see https://www.biny.no").host, "biny.no")
        XCTAssertNil(WebLinks.unfinished("see https://biny.online/").host)
        XCTAssertNil(WebLinks.unfinished("see [Biny](https://biny.online)").host)
    }

    func testSplitsTypedTextIntoWordsAndLinks() {
        let url = URL(string: "https://github.com/Guuuu233/claude-tui-boost")!
        XCTAssertEqual(WebLinks.split("https://github.com/Guuuu233/claude-tui-boost 我觉得这个功能"), [
            .link(url, host: "github.com"),
            .text(" 我觉得这个功能"),
        ])
    }

    func testKeepsSentencePunctuationAndCJKTextOutOfTheLink() {
        let a = URL(string: "https://example.com/a")!
        XCTAssertEqual(WebLinks.split("see https://example.com/a."), [.text("see "), .link(a, host: "example.com"), .text(".")])
        XCTAssertEqual(WebLinks.split("看https://example.com/a，然后"), [.text("看"), .link(a, host: "example.com"), .text("，然后")])
        let x = URL(string: "https://example.com/x")!
        XCTAssertEqual(WebLinks.split("(https://example.com/x)"), [.text("("), .link(x, host: "example.com"), .text(")")])
        let wiki = URL(string: "https://en.wikipedia.org/wiki/Foo_(bar)")!
        XCTAssertEqual(WebLinks.split("https://en.wikipedia.org/wiki/Foo_(bar)"), [.link(wiki, host: "en.wikipedia.org")])
        XCTAssertEqual(WebLinks.split("no links here"), [.text("no links here")])
    }

    func testDescribesBareURLsShortly() {
        XCTAssertEqual(WebLinks.describe(URL(string: "https://www.github.com/yetone/alma")!), "github.com/yetone/alma")
        XCTAssertEqual(WebLinks.describe(URL(string: "https://example.com/")!), "example.com")
    }

    func testPutsAFaviconBeforeEveryMarkdownLink() {
        let mark = WebLinks.mark("github.com")
        XCTAssertEqual(WebLinks.decorate("see [biny](https://github.com/yetone/alma) now"), "see \(mark)[biny](https://github.com/yetone/alma) now")
        XCTAssertEqual(WebLinks.decorate("<https://github.com/x>"), "\(mark)<https://github.com/x>")
        XCTAssertEqual(WebLinks.decorate("看https://github.com/x。"), "看\(mark)<https://github.com/x>。")
    }

    func testLeavesCodeImagesAndDestinationsAlone() {
        XCTAssertEqual(WebLinks.decorate("run `curl https://github.com/x`"), "run `curl https://github.com/x`")
        XCTAssertEqual(WebLinks.decorate("![shot](https://github.com/x.png)"), "![shot](https://github.com/x.png)")
        let badge = "[![b](https://img.shields.io/b.svg)](https://github.com/x)"
        XCTAssertEqual(WebLinks.decorate(badge), badge)
        XCTAssertEqual(WebLinks.decorate("[1]: https://github.com/x"), "[1]: https://github.com/x")
        XCTAssertEqual(WebLinks.decorate("plain text"), "plain text")
    }

    /// Draws a bubble with a link to a PNG, to look at by eye.
    @MainActor
    func testRendersABubble() async throws {
        let out = ProcessInfo.processInfo.environment["WEBLINKS_SHOT"] ?? NSTemporaryDirectory() + "weblinks.png"
        _ = await Favicons.shared.glyph(for: "github.com")
        for scheme in [ColorScheme.dark, .light] {
            let view = LinkedText(text: "https://github.com/Guuuu233/claude-tui-boost 我觉得这个功能要彻底做在Magpie内部，见 https://example.com/docs 。")
                .font(.message)
                .foregroundStyle(Theme.Bubble.userText)
                .tint(Theme.Bubble.userText)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Theme.Bubble.user, in: RoundedRectangle(cornerRadius: Theme.Radius.bubble, style: .continuous))
                .frame(width: 340)
                .padding(16)
                .background(Color(uiColor: .systemBackground))
                .environment(\.colorScheme, scheme)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 3
            let png = try XCTUnwrap(renderer.uiImage?.pngData())
            try png.write(to: URL(fileURLWithPath: out.replacingOccurrences(of: ".png", with: "-\(scheme == .dark ? "dark" : "light").png")))
        }
    }

    /// A prompt with hundreds of links renders: the links don't nest one
    /// `Text` per part (that overflowed the stack on iOS 27.0.1).
    @MainActor
    func testManyLinksRender() throws {
        let text = (0..<600).map { "see https://example\($0).com/a/b and" }.joined(separator: " ")
        let parts = WebLinks.split(text)
        XCTAssertEqual(parts.filter { if case .link = $0 { true } else { false } }.count, 600)
        let glyph = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image { _ in }
        let view = LinkedText.compose(parts, glyph: { _ in glyph }).frame(width: 340)
        let renderer = ImageRenderer(content: view)
        XCTAssertNotNil(renderer.uiImage)
    }
}
