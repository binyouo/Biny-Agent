import SwiftUI
import XCTest
import MarkdownUI
@testable import Biny

/// The markdown an assistant writes when asked to show every syntax it
/// knows (X: pancraslu89217). Rendered to PNGs to look at by eye.
final class MarkdownCoverageTests: XCTestCase {
    static let sample = #"""
    粗体、**粗体**、*斜体*、***粗斜体***、~~删除线~~、`行内代码`。

    也可以用 __粗体__ 和 _斜体_。

    [行内链接](https://example.com)、[引用式链接][gfm]、隐式 [gfm][]。

    [gfm]: https://github.github.com/gfm/

    > 这是引用。
    > 引用里可以有**粗体**和`代码`。

    - [x] 已完成的任务
    - [ ] 没完成的任务

        这是缩进代码块
        第二行

    脚注在这句话后面。[^note] 还有一个[^1]。

    [^1]: 脚注内容，能放 `代码` 和 **格式**。
    [^note]: 具名脚注。

    <kbd>Cmd</kbd> + <kbd>K</kbd>

    H<sub>2</sub>O 和 E = mc<sup>2</sup>

    <mark>高亮</mark> 和 <ins>下划线插入</ins>、<u>下划线</u>

    <abbr title="CommonMark">CM</abbr> 是一种规范。

    第三行。<br>第四行靠 <br> 换行。

    <details>
    <summary>点开才看见的折叠内容</summary>

    折叠里面也可以写 **Markdown**。

    </details>

    行内公式 $E = mc^2$，块级公式：

    $$ \int_0^1 x^2 \, dx = \frac{1}{3} $$

    > [!NOTE]
    > 这是 GitHub 风格的注意框。

    > [!TIP]
    > 提示框。

    > [!IMPORTANT]
    > 重要。

    > [!WARNING]
    > 警告。

    > [!CAUTION]
    > 小心。
    """#

    func testFootnotesAreNumberedAndCollected() {
        let (text, notes) = Footnotes.extract("a[^n] b[^1] c[^n] d[^x]\n\n[^1]: one\n[^n]: named\n  more")
        XCTAssertEqual(text.trimmingCharacters(in: .newlines), "a¹ b² c¹ d[^x]")
        XCTAssertEqual(notes, "1. named more\n2. one")
    }

    func testReferenceLinksResolveAcrossBlocks() {
        let blocks = MarkdownSplitter.split("see [doc][d] now\n\n[d]: https://example.com/d")
        XCTAssertEqual(blocks.count, 1)
        XCTAssertEqual(blocks[0].text, "see [doc][d] now\n\n[d]: https://example.com/d")
    }

    func testAlertsDetailsAndMathBecomeTheirOwnBlocks() {
        let blocks = MarkdownSplitter.split("""
        > [!warning]
        > careful

        <details>
        <summary>More</summary>

        inside **bold**

        </details>

        $$
        x^2
        $$

        \\[ y \\]
        """)
        XCTAssertEqual(blocks.map(\.kind), [.alert("WARNING"), .details(summary: "More"), .math, .math])
        XCTAssertEqual(blocks[0].text, "careful")
        XCTAssertEqual(blocks[1].text, "inside **bold**")
        XCTAssertEqual(blocks[2].text, "x^2")
        XCTAssertEqual(blocks[3].text, "y")
    }

    func testAListKeepsItsIndentedParagraph() {
        let blocks = MarkdownSplitter.split("- one\n- two\n\n    still two\n\nafter")
        XCTAssertEqual(blocks.map(\.text), ["- one\n- two\n\n    still two", "after"])
    }

    /// A reply written on Windows: its fence and table are blocks of their own (Discord: Taichi94).
    func testWindowsLineEnds() {
        let blocks = MarkdownSplitter.split("```\r\nDELETE /api/runs/<id>\r\n```\r\n\r\n| Run | State |\r\n| --- | --- |\r\n| <id> | finished |\r\n")
        XCTAssertEqual(blocks.map(\.kind), [.code, .prose])
        XCTAssertEqual(blocks.map(\.text), ["```\nDELETE /api/runs/<id>\n```", "| Run | State |\n| --- | --- |\n| <id> | finished |"])
    }

    func testInlineHTMLAndMath() {
        XCTAssertEqual(InlineHTML.rewrite("<kbd>Cmd</kbd> + <kbd>K</kbd>"), "`Cmd` + `K`")
        XCTAssertEqual(InlineHTML.rewrite("H<sub>2</sub>O, mc<sup>2</sup>, x<sup>long</sup>"), "H₂O, mc², x^(long)")
        XCTAssertEqual(InlineHTML.rewrite("<mark>hi</mark> <u>u</u> <abbr title=\"x\">CM</abbr>"), "hi u CM")
        XCTAssertEqual(InlineHTML.rewrite("a<br>b"), "a\\\nb")
        XCTAssertEqual(InlineHTML.rewrite("| a<br>b |"), "| a b |")
        XCTAssertEqual(InlineHTML.rewrite("costs $5 and $10"), "costs $5 and $10")
        XCTAssertEqual(InlineHTML.rewrite("`<kbd>x</kbd> $y$`"), "`<kbd>x</kbd> $y$`")
        let m = InlineHTML.rewrite("E $E=mc^2$ \\(a_1\\)")
        XCTAssertEqual(m.components(separatedBy: "](biny-math:").count, 3)
        let url = URL(string: String(MathImages.inlineMarkdown("\\frac{1}{3}").dropFirst("![math](".count).dropLast()))!
        XCTAssertEqual(MathImages.latex(from: url), "\\frac{1}{3}")
    }

    /// Escaped brackets around prose are brackets, not TeX: Codex's memory
    /// citations showed as math italic (X: @Tomyu_2034). TeX stays math.
    func testEscapedBracketsAroundProse() {
        for prose in ["Causal probes and preservation requirements", "Storage and delivery constraints",
                      "TODO", "因果探针与保存要求", "メモリの制約", "Причины и требования", "an aside in parens"] {
            XCTAssertTrue(TeXProse.isProse(prose), prose)
        }
        for tex in ["x", "\\alpha", "dx dy", "sin x", "O(n log n)", "x^2 + y^2", " a = b ", "\\text{Storage and delivery}", "速度 = 距离 / 时间"] {
            XCTAssertFalse(TeXProse.isProse(tex), tex)
        }
        let cite = "MEMORY.md:48-51|note=\\[Storage and delivery constraints\\]"
        XCTAssertEqual(MarkdownSplitter.split(cite).map(\.kind), [.prose])
        let line = "\\[Storage and delivery constraints\\]\n\nafter"
        XCTAssertEqual(MarkdownSplitter.split(line).map(\.kind), [.prose, .prose])
        XCTAssertEqual(MarkdownSplitter.split(line)[0].text, "\\[Storage and delivery constraints\\]")
        XCTAssertEqual(MarkdownSplitter.split("\\[x^2 + y^2\\]").map(\.kind), [.math])
        XCTAssertEqual(MarkdownSplitter.split("\\[\nx^2\n\\]").map(\.kind), [.math])
        XCTAssertEqual(InlineHTML.rewrite("see \\(an aside in parens\\) here"), "see \\(an aside in parens\\) here")
        XCTAssertEqual(InlineHTML.rewrite("so \\(x\\) and \\(\\alpha\\)").components(separatedBy: "](biny-math:").count, 3)
    }

    @MainActor
    func testMathDraws() async throws {
        let dir = ProcessInfo.processInfo.environment["MD_SHOT_DIR"] ?? NSTemporaryDirectory()
        let block = try XCTUnwrap(MathImages.image("\\int_0^1 x^2 \\, dx = \\frac{1}{3}", size: 19, display: true))
        try XCTUnwrap(block.pngData()).write(to: URL(fileURLWithPath: dir).appendingPathComponent("md-math.png"))
        let url = try XCTUnwrap(URL(string: String(MathImages.inlineMarkdown("E = mc^2").dropFirst("![math](".count).dropLast())))
        _ = try await BinyInlineImageProvider().image(with: url, label: "math")
        XCTAssertNotNil(MathImages.image("E = mc^2", size: 17, display: false))
        // \underbrace and \Big need SwiftMath 1.8; 1.7.3 showed the source (Discord: xy).
        XCTAssertNotNil(MathImages.image(#"\underbrace{\sum_R \Big[\rho_R(\mathbf{r})\Big]}_{\Delta\rho \text{ (严格局域)}} \;+\; \tilde{\rho}"#,
                                         size: 19, display: true))
    }

    /// cmark's reading of a list with an indented paragraph after a blank
    /// line: a paragraph in the item, not an indented code block.
    func testListContinuationIsAParagraph() {
        let block = MarkdownSplitter.split("- [ ] task\n\n    still the [task]\n\n[task]: https://example.com")[0]
        let html = MarkdownContent(block.text).renderHTML()
        XCTAssertFalse(html.contains("<pre"), html)
        XCTAssertTrue(html.contains("href=\"https://example.com\""), html)
    }

    @MainActor
    /// Hosted in a real window, as in the app: ImageRenderer draws neither
    /// ScrollView contents (code, block math) nor images that load async
    /// (inline math), so it would show those as blanks.
    func testRendersTheSample() async throws {
        let dir = ProcessInfo.processInfo.environment["MD_SHOT_DIR"] ?? NSTemporaryDirectory()
        for (n, b) in MarkdownSplitter.split(Self.sample).enumerated() { print("BLOCK", n, b.kind, b.text.debugDescription) }
        for scheme in [ColorScheme.light, .dark] {
            let window: UIWindow = try await MainActor.run {
                let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
                let window = UIWindow(windowScene: scene)
                window.frame = CGRect(x: 0, y: 0, width: 392, height: 2400)
                window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
                window.rootViewController = UIHostingController(rootView: MarkdownText(text: Self.sample)
                    .frame(width: 360, alignment: .leading)
                    .padding(16)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .background(Theme.Personal.page))
                window.makeKeyAndVisible()
                return window
            }
            try await Task.sleep(for: .seconds(2))
            let data: Data = try await MainActor.run {
                let format = UIGraphicsImageRendererFormat(); format.scale = 2
                let img = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                    window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                window.isHidden = true
                return try XCTUnwrap(img.pngData())
            }
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("md-\(scheme == .dark ? "dark" : "light").png"))
        }
    }
}
