import MarkdownUI
import SwiftUI
import XCTest
@testable import Biny

/// Inline LaTeX math (`$…$`, `\(…\)`) and link favicons nested inside bold,
/// italic, strikethrough, or links must render on iOS instead of being silently
/// dropped by MarkdownUI's `InlineText` (Discord: xy).
@MainActor
final class MarkdownBoldMathTests: XCTestCase {
    private func mathURLs(in html: String) -> [String] {
        let re = try! NSRegularExpression(pattern: #"<img\s+src="([^"]+)""#)
        let ns = html as NSString
        return re.matches(in: html, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            let raw = ns.substring(with: m.range(at: 1))
            guard let url = URL(string: raw), let tex = MathImages.latex(from: url) else { return nil }
            return tex
        }
    }

    private func assertHoisted(_ markdown: String, file: StaticString = #filePath, line: UInt = #line) -> (content: MarkdownContent, html: String) {
        let content = MarkdownCache.content(markdown, store: false)
        let html = content.renderHTML()
        XCTAssertFalse(
            MarkdownInlineImages.needsHoist(html),
            "Inline image still nested inside formatting/link in HTML:\n\(html)",
            file: file,
            line: line
        )
        return (content, html)
    }

    // MARK: - Reported cases from Discord (xy)

    func testReportedBoldMathExamples() {
        // Bullet 2: multiple inline formulas inside one bold span.
        let bullet2 = "- **白送自由能 $F(T)$ 和热力学熵 $S(T)$**：传统 METTS 拿不到配分函数 $Z$，想画相图里的熵 $S(T)$"
        let (c1, h1) = assertHoisted(bullet2)
        XCTAssertEqual(mathURLs(in: h1), ["F(T)", "S(T)", "Z", "S(T)"])
        XCTAssertTrue(h1.contains("<strong>白送自由能</strong>"), h1)
        XCTAssertTrue(h1.contains("<strong>和热力学熵</strong>"), h1)
        XCTAssertFalse(c1.renderPlainText().contains("**"), c1.renderPlainText())

        // Same bullet without spaces between CJK characters and `$`.
        let bullet2Tight = "- **白送自由能$F(T)$和热力学熵$S(T)$**：传统"
        let (c1Tight, h1Tight) = assertHoisted(bullet2Tight)
        XCTAssertEqual(mathURLs(in: h1Tight), ["F(T)", "S(T)"])
        XCTAssertTrue(h1Tight.contains("<strong>白送自由能</strong>"), h1Tight)
        XCTAssertTrue(h1Tight.contains("<strong>和热力学熵</strong>"), h1Tight)
        XCTAssertFalse(c1Tight.renderPlainText().contains("**"), c1Tight.renderPlainText())
        XCTAssertFalse(c1Tight.renderPlainText().contains("$"), c1Tight.renderPlainText())

        // Heading with bold + inline math.
        let headingBold = "### **2. 但搬到“DMFT 相图”时的核心限制：$H_{\\text{imp}}(T)$ 本身随温度变！**"
        let (c2, h2) = assertHoisted(headingBold)
        XCTAssertTrue(h2.contains("<h3>"), h2)
        XCTAssertEqual(mathURLs(in: h2), [#"H_{\text{imp}}(T)"#])
        XCTAssertTrue(h2.contains("<strong>2. 但搬到“DMFT 相图”时的核心限制：</strong>"), h2)
        XCTAssertTrue(h2.contains("<strong>本身随温度变！</strong>"), h2)
        XCTAssertFalse(c2.renderPlainText().contains("**"), c2.renderPlainText())

        // Plain heading (no bold) with inline math.
        let headingPlain = "### 2. 但搬到“DMFT 相图”时的核心限制：$H_{\\text{imp}}(T)$ 本身随温度变！"
        let (_, h2Plain) = assertHoisted(headingPlain)
        XCTAssertTrue(h2Plain.contains("<h3>"), h2Plain)
        XCTAssertEqual(mathURLs(in: h2Plain), [#"H_{\text{imp}}(T)"#])

        // Bullet 3: CJK comma right before closing `**`, followed immediately by CJK letter.
        let bullet3 = #"- **C-METTS / MBAR 能一线穿多温的前提是：所有温度共享同一个哈密顿量 $H$，**这样同一条轨迹 $e^{-\tau H}|\sigma\rangle$ 在不同时刻 $\tau = \beta_k/2$ 才真的对应各个温度的玻尔兹曼算符。"#
        let (c3, h3) = assertHoisted(bullet3)
        XCTAssertEqual(mathURLs(in: h3), ["H", #"e^{-\tau H}|\sigma\rangle"#, #"\tau = \beta_k/2"#])
        XCTAssertTrue(h3.contains("<strong>C-METTS / MBAR 能一线穿多温的前提是：所有温度共享同一个哈密顿量</strong>"), h3)
        XCTAssertFalse(c3.renderPlainText().contains("**"), c3.renderPlainText())

        // Split-bold variant of bullet 3.
        let bullet3Split = "- **C-METTS / MBAR 能一线穿多温的前提**是：**所有温度共享同一个哈密顿量 $H$，**这样"
        let (c3Split, h3Split) = assertHoisted(bullet3Split)
        XCTAssertEqual(mathURLs(in: h3Split), ["H"])
        XCTAssertTrue(h3Split.contains("<strong>所有温度共享同一个哈密顿量</strong>"), h3Split)
        XCTAssertFalse(c3Split.renderPlainText().contains("**"), c3Split.renderPlainText())
    }

    // MARK: - Bold-only & CJK flanking edge cases

    func testBoldOnlyMathAndCJKFlankingEdges() {
        let cases: [(md: String, expectedMath: [String], expectedBold: [String])] = [
            ("**$F(T)$**", ["F(T)"], []),
            ("**$F(T)$**很重要", ["F(T)"], []),
            ("**$H$，**这样", ["H"], []),
            ("这是**$H$**这样", ["H"], []),
            ("这是**$H$，**这样", ["H"], []),
            ("这是**（$x$）**这样", ["x"], []),
            ("这是**$x$ $y$**这样", ["x", "y"], []),
            ("这是**$x$，$y$**这样", ["x", "y"], ["，"]),
            ("**核心限制：$H_{\\text{imp}}(T)$**本身", [#"H_{\text{imp}}(T)"#], ["核心限制："]),
            ("**白送自由能 $F(T)$ 和热力学熵 $S(T)$**传统", ["F(T)", "S(T)"], ["白送自由能", "和热力学熵"]),
            ("**a $x$**和**b $y$**", ["x", "y"], ["a", "b"]),
            ("**$x$ $y$**这样", ["x", "y"], []),
        ]
        for c in cases {
            let (content, html) = assertHoisted(c.md)
            XCTAssertEqual(mathURLs(in: html), c.expectedMath, c.md)
            for b in c.expectedBold {
                XCTAssertTrue(html.contains("<strong>\(b)</strong>"), "Missing bold '\(b)' in \(html) for \(c.md)")
            }
            XCTAssertFalse(content.renderPlainText().contains("**"), "Literal ** leaked for \(c.md): \(content.renderPlainText())")
        }
    }

    // MARK: - Italic, strikethrough, nested formatting, links, favicons

    func testItalicStrikethroughNestedFormattingAndLinks() {
        let (_, italicHTML) = assertHoisted("*斜体 $x$ 说明*")
        XCTAssertEqual(mathURLs(in: italicHTML), ["x"])
        XCTAssertTrue(italicHTML.contains("<em>斜体</em>"), italicHTML)
        XCTAssertTrue(italicHTML.contains("<em>说明</em>"), italicHTML)

        let (_, boldItalicHTML) = assertHoisted("***粗斜体 $x$ 说明***")
        XCTAssertEqual(mathURLs(in: boldItalicHTML), ["x"])
        XCTAssertTrue(boldItalicHTML.contains("<em><strong>粗斜体</strong></em>"), boldItalicHTML)
        XCTAssertTrue(boldItalicHTML.contains("<em><strong>说明</strong></em>"), boldItalicHTML)

        let (_, strikeHTML) = assertHoisted("~~删除线 $x$ 说明~~")
        XCTAssertEqual(mathURLs(in: strikeHTML), ["x"])
        XCTAssertTrue(strikeHTML.contains("<del>删除线</del>"), strikeHTML)
        XCTAssertTrue(strikeHTML.contains("<del>说明</del>"), strikeHTML)

        let (_, linkHTML) = assertHoisted("[点击 $x$ 查看](https://example.com)")
        XCTAssertEqual(mathURLs(in: linkHTML), ["x"])
        XCTAssertTrue(linkHTML.contains("<a href=\"https://example.com\">点击 </a>"), linkHTML)
        XCTAssertTrue(linkHTML.contains("<a href=\"https://example.com\"> 查看</a>"), linkHTML)

        let (_, boldLinkMathHTML) = assertHoisted("[**$x$**](https://example.com)")
        XCTAssertEqual(mathURLs(in: boldLinkMathHTML), ["x"])

        // Link favicon inside bold link is also hoisted so it renders.
        let (_, boldLinkHTML) = assertHoisted("**[Biny](https://github.com/yetone/alma)**")
        XCTAssertTrue(boldLinkHTML.contains("favicon://github.com"), boldLinkHTML)
        XCTAssertTrue(boldLinkHTML.contains("<strong><a href=\"https://github.com/yetone/alma\">Biny</a></strong>"), boldLinkHTML)

        // Underscore bold and italic with inline math.
        let (_, underBoldHTML) = assertHoisted("__粗体 $x$ 说明__")
        XCTAssertEqual(mathURLs(in: underBoldHTML), ["x"])
        XCTAssertTrue(underBoldHTML.contains("<strong>粗体</strong>"), underBoldHTML)
        XCTAssertTrue(underBoldHTML.contains("<strong>说明</strong>"), underBoldHTML)

        let (_, underItalicHTML) = assertHoisted("_斜体 $x$ 说明_")
        XCTAssertEqual(mathURLs(in: underItalicHTML), ["x"])
        XCTAssertTrue(underItalicHTML.contains("<em>斜体</em>"), underItalicHTML)
        XCTAssertTrue(underItalicHTML.contains("<em>说明</em>"), underItalicHTML)

        // Heading levels 1 & 2 with bold math.
        let (_, h1HTML) = assertHoisted("# **主标题 $E(k)$ 说明**")
        XCTAssertTrue(h1HTML.contains("<h1>"), h1HTML)
        XCTAssertEqual(mathURLs(in: h1HTML), ["E(k)"])
        XCTAssertTrue(h1HTML.contains("<strong>主标题</strong>"), h1HTML)

        let (_, h2HTML) = assertHoisted("## **二级标题 $Z(\\beta)$**")
        XCTAssertTrue(h2HTML.contains("<h2>"), h2HTML)
        XCTAssertEqual(mathURLs(in: h2HTML), [#"Z(\beta)"#])

        // Parenthesized inline math \(...\) inside bold.
        let (_, parenHTML) = assertHoisted("**能量 \\(E = mc^2\\) 守恒**")
        XCTAssertEqual(mathURLs(in: parenHTML), ["E = mc^2"])
        XCTAssertTrue(parenHTML.contains("<strong>能量</strong>"), parenHTML)
        XCTAssertTrue(parenHTML.contains("<strong>守恒</strong>"), parenHTML)
    }

    // MARK: - Block containers (tables, blockquotes, lists, task lists)

    func testTablesBlockquotesAndLists() throws {
        let tableMD = """
        | **列1 $a$** | **$b$** |
        | :--- | ---: |
        | **自由能 $F(T)$ 变化** | *熵 $S(T)$* |
        """
        let (tableContent, tableHTML) = assertHoisted(tableMD)
        XCTAssertTrue(tableHTML.contains("<table>"), tableHTML)
        XCTAssertTrue(tableHTML.contains("<strong>列1</strong>"), tableHTML)
        XCTAssertTrue(tableHTML.contains("<strong>自由能</strong>"), tableHTML)
        XCTAssertTrue(tableHTML.contains("<strong>变化</strong>"), tableHTML)
        XCTAssertTrue(tableHTML.contains("<em>熵</em>"), tableHTML)
        XCTAssertEqual(mathURLs(in: tableHTML), ["a", "b", "F(T)", "S(T)"])

        // Fullscreen table round-trip via renderMarkdown() + MarkdownTableModel.parse
        // (MarkdownUI's `renderHTML()` omits `<th>`/`<td>` align attrs, whereas
        // `renderMarkdown()` preserves alignments and cell boundaries).
        let model = try XCTUnwrap(MarkdownTableModel.parse(tableContent.renderMarkdown()))
        XCTAssertEqual(model.alignments, [.leading, .trailing])
        XCTAssertEqual(model.headers.count, 2)
        XCTAssertEqual(model.rows.count, 1)
        for cell in model.headers + model.rows.flatMap({ $0 }) {
            let cellContent = MarkdownInlineImages.content(MarkdownTableModel.inlineCellMarkdown(cell))
            XCTAssertFalse(MarkdownInlineImages.needsHoist(cellContent.renderHTML()), cell)
        }

        // Table inside a blockquote, with empty cell and escaped pipe.
        let quotedTableMD = """
        > | **表达式 $x$** | 备注 |
        > | :---: | --- |
        > | **a \\| b $y$** |  |
        """
        let (quotedTableContent, quotedTableHTML) = assertHoisted(quotedTableMD)
        XCTAssertTrue(quotedTableHTML.contains("<blockquote>"), quotedTableHTML)
        XCTAssertTrue(quotedTableHTML.contains("<table>"), quotedTableHTML)
        XCTAssertEqual(mathURLs(in: quotedTableHTML), ["x", "y"])
        XCTAssertTrue(quotedTableHTML.contains("<strong>a | b</strong>"), quotedTableHTML)
        let quotedModel = try XCTUnwrap(MarkdownTableModel.parse(quotedTableContent.renderMarkdown().replacingOccurrences(of: "> ", with: "")))
        XCTAssertEqual(quotedModel.alignments, [.center, .leading])
        XCTAssertEqual(quotedModel.rows[0][1], "")

        // Table with inline code containing escaped pipe alongside bold math.
        let codePipeTableMD = """
        | **`a \\| b` $x$** | c |
        | --- | --- |
        | **值 $y$** | d |
        """
        let (_, codePipeTableHTML) = assertHoisted(codePipeTableMD)
        XCTAssertTrue(codePipeTableHTML.contains("<code>a | b</code>"), codePipeTableHTML)
        XCTAssertEqual(mathURLs(in: codePipeTableHTML), ["x", "y"])

        // Table nested inside a list item.
        let listTableMD = """
        - 列表项

          | **列 $x$** | 值 |
          | --- | ---: |
          | **项 $y$** | 1 |
        """
        let (_, listTableHTML) = assertHoisted(listTableMD)
        XCTAssertTrue(listTableHTML.contains("<ul>"), listTableHTML)
        XCTAssertTrue(listTableHTML.contains("<table>"), listTableHTML)
        XCTAssertEqual(mathURLs(in: listTableHTML), ["x", "y"])

        // Header-only table with bold math.
        let headerOnlyTable = """
        | **$H$** | **$S$** |
        | --- | --: |
        """
        let (headerOnlyContent, headerOnlyHTML) = assertHoisted(headerOnlyTable)
        XCTAssertEqual(mathURLs(in: headerOnlyHTML), ["H", "S"])
        let headerOnlyModel = try XCTUnwrap(MarkdownTableModel.parse(headerOnlyContent.renderMarkdown()))
        XCTAssertEqual(headerOnlyModel.alignments, [.leading, .trailing])
        XCTAssertEqual(headerOnlyModel.bodyRowCount, 0)

        let (_, quoteHTML) = assertHoisted("> **引用 $E = mc^2$ 结论**")
        XCTAssertTrue(quoteHTML.contains("<blockquote>"), quoteHTML)
        XCTAssertEqual(mathURLs(in: quoteHTML), ["E = mc^2"])
        XCTAssertTrue(quoteHTML.contains("<strong>引用</strong>"), quoteHTML)

        let (_, orderedHTML) = assertHoisted("3. **第三项 $a_3$**\n4. **第四项 $a_4$**")
        XCTAssertTrue(orderedHTML.contains("<ol start=\"3\">"), orderedHTML)
        XCTAssertEqual(mathURLs(in: orderedHTML), ["a_3", "a_4"])

        let (_, taskHTML) = assertHoisted("- [x] **已完成 $x$**\n- [ ] **未完成 $y$**")
        XCTAssertTrue(taskHTML.contains("checked=\"\""), taskHTML)
        XCTAssertEqual(mathURLs(in: taskHTML), ["x", "y"])
    }

    // MARK: - Negative cases & preservation

    func testInlineCodePricesRawHTMLAndBadgesStayIntact() {
        // Inline code must never be rewritten as math.
        let (_, codeHTML) = assertHoisted("**`$x$`** 和 `\\(y\\)`")
        XCTAssertTrue(mathURLs(in: codeHTML).isEmpty, codeHTML)
        XCTAssertTrue(codeHTML.contains("<code>$x$</code>"), codeHTML)
        XCTAssertTrue(codeHTML.contains("<code>\\(y\\)</code>"), codeHTML)

        // Prices must stay prices.
        let (_, priceHTML) = assertHoisted("**costs $5 and $10** 与 **价格$5和$10**")
        XCTAssertTrue(mathURLs(in: priceHTML).isEmpty, priceHTML)

        // Raw angle brackets (like C++ generics) alongside bold math survive round-trip.
        let (rawContent, rawHTML) = assertHoisted("**类型 std::vector<int> 与 $F(T)$ 相等**")
        XCTAssertEqual(mathURLs(in: rawHTML), ["F(T)"])
        XCTAssertTrue(rawContent.renderPlainText().contains("std::vector<int>"), rawContent.renderPlainText())

        // Standalone clickable image badge is not unnecessarily hoisted.
        let badgeHTML = MarkdownContent("[![b](https://img.shields.io/b.svg)](https://example.com)").renderHTML()
        XCTAssertFalse(MarkdownInlineImages.needsHoist(badgeHTML))

        // Hard line break inside bold math block stays a single <br />.
        let (_, brHTML) = assertHoisted("**第一行 $x$**<br>第二行")
        XCTAssertEqual(mathURLs(in: brHTML), ["x"])
        XCTAssertEqual(brHTML.components(separatedBy: "<br").count, 2, brHTML)
    }

    // MARK: - Real SwiftUI render verification

    func testRendersReportedBoldMathSampleInWindow() async throws {
        let sample = #"""
        ### 1. 为什么扫“固定哈密顿量”的温度相图天然绝配？

        - **白送自由能 $F(T)$ 和热力学熵 $S(T)$**：传统 METTS 拿不到配分函数 $Z$，想画相图里的熵 $S(T)$ 或一阶相变自由能交叉。

        ### **2. 但搬到“DMFT 相图”时的核心限制：$H_{\text{imp}}(T)$ 本身随温度变！**

        - **C-METTS / MBAR 能一线穿多温的前提是：所有温度共享同一个哈密顿量 $H$，**这样同一条轨迹 $e^{-\tau H}|\sigma\rangle$ 在不同时刻 $\tau = \beta_k/2$ 才真的对应各个温度的玻尔兹曼算符。

        | 指标 | 公式 |
        | :--- | ---: |
        | **自由能 $F(T)$** | **$S(T)$** |
        """#

        let dir = ProcessInfo.processInfo.environment["MD_SHOT_DIR"] ?? NSTemporaryDirectory()
        for scheme in [ColorScheme.light, .dark] {
            let window: UIWindow = try await MainActor.run {
                let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
                let window = UIWindow(windowScene: scene)
                window.frame = CGRect(x: 0, y: 0, width: 392, height: 680)
                window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
                window.rootViewController = UIHostingController(
                    rootView: MarkdownText(text: sample)
                        .frame(width: 360, alignment: .leading)
                        .padding(16)
                        .frame(maxHeight: .infinity, alignment: .top)
                        .background(Theme.Personal.page)
                )
                window.makeKeyAndVisible()
                return window
            }
            try await Task.sleep(for: .seconds(2))
            let data: Data = try await MainActor.run {
                let format = UIGraphicsImageRendererFormat()
                format.scale = 2
                let img = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                    window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                window.isHidden = true
                return try XCTUnwrap(img.pngData())
            }
            let suffix = scheme == .dark ? "dark" : "light"
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("xy-bold-math-\(suffix).png"))
            XCTAssertGreaterThan(data.count, 5000)
        }
    }

    // MARK: - Stack-overflow safety for deep inline trees (TestFlight 1.69)

    func testDeepInlineParagraphsHeadingsAndCellsAreBoundedAndRenderSafely() throws {
        // 1. 700-line paragraph with soft breaks: coalesced into 1 inline node.
        let softBreakParagraph = (0..<700).map { "line\($0)" }.joined(separator: "\n")
        XCTAssertTrue(MarkdownInlineImages.mightExceedInlineLimit(softBreakParagraph))
        let softContent = MarkdownCache.content(softBreakParagraph, store: false)
        let softPlain = softContent.renderPlainText()
        XCTAssertTrue(softPlain.contains("line0"))
        XCTAssertTrue(softPlain.contains("line699"))
        XCTAssertFalse(MarkdownInlineImages.exceedsInlineLimit(softContent.renderHTML()))

        // 2. 650 inline code spans in a single paragraph: split into <= maxInlineNodes chunks.
        let codeSpans = (0..<650).map { "`tok\($0)`" }.joined(separator: " ")
        let codeContent = MarkdownCache.content(codeSpans, store: false)
        let codeHTML = codeContent.renderHTML()
        XCTAssertFalse(MarkdownInlineImages.exceedsInlineLimit(codeHTML), "bounded HTML must stay below maxInlineNodes")
        let codePlain = codeContent.renderPlainText()
        XCTAssertTrue(codePlain.contains("tok0"))
        XCTAssertTrue(codePlain.contains("tok649"))

        // 3. 350 links with favicons (700+ inline nodes after WebLinks.decorate): bounded cleanly.
        let links = (0..<350).map { "[l\($0)](https://example.com/\($0))" }.joined(separator: " ")
        let linkContent = MarkdownCache.content(links, store: false)
        XCTAssertFalse(MarkdownInlineImages.exceedsInlineLimit(linkContent.renderHTML()))

        // 4. Giant heading preserves all text while staying bounded.
        let bigHeading = "### " + (0..<400).map { "`h\($0)`" }.joined(separator: " ")
        let headingContent = MarkdownCache.content(bigHeading, store: false)
        XCTAssertFalse(MarkdownInlineImages.exceedsInlineLimit(headingContent.renderHTML()))
        XCTAssertTrue(headingContent.renderPlainText().contains("h399"))

        // 5. Actually lay out and draw in SwiftUI on the main thread (previously overflowed 1 MB stack).
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: VStack {
            Markdown(softContent)
            Markdown(codeContent)
            Markdown(linkContent)
            Markdown(headingContent)
        })
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        _ = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
    }
}
