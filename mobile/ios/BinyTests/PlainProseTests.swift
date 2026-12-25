import MarkdownUI
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Paragraphs, headings and lists of text are drawn without MarkdownUI
/// (PM-453), and look the same.
@MainActor
final class PlainProseTests: XCTestCase {
    private static let blocks: [(String, String)] = [
        ("paragraph", "The write path takes the lock **twice**, so `reader` waits for the *first one* to finish ~~now~~ before it can move on to the next row of the table."),
        ("breaks", "One line\nand the next of the same paragraph\\\nthen a line of its own  \nand another."),
        ("chinese", "这次改动把**写入路径**里的锁拆成两把，`ThreadCache` 不再等第一个读者结束，**注意：**后面的字也要对齐。"),
        ("heading1", "# A heading with `code` and *slant* that is long enough to take two lines"),
        ("heading2", "## What changed"),
        ("heading3", "### 改了什么 `Row.swift`"),
        ("heading4", "#### Small\nand its text straight under it"),
        ("bullets", "- one\n- two **bold** and `code`\n- three is long enough to go on to a second line, which starts under the first word of it\n- four"),
        ("numbers", "1. first\n2. second is long enough to go on to a second line, which starts under the first word of it\n3. third"),
        ("late", "98. first\n99. second\n100. third\n101. fourth"),
        ("nested", "- one\n  - inner circle\n    - inner square, long enough to go on to a second line under its own first word\n      - and one deeper\n  - inner again\n- two\n  1. a number\n  2. another\n- three"),
        ("lead", "It does three things:\n- reads\n- writes\n- waits"),
        ("headed", "## Steps\n1. build\n2. test"),
        ("loose", "1. **Build**\n\n   With the flags as they are.\n\n2. **Test**\n\n   - on mac2\n   - on mac1\n\n   Then once more."),
        ("chineseitems", "- 第一条，**加粗**和 `code`\n- 第二条长到要换行才放得下，换行以后要从第一个字的下面开始，不能跑到圆点下面去\n- English with 中文 in it"),
        ("chinesenumbers", "1. 编译\n2. 测试 `mac2`\n3. English\n10. 发布，这一条也长到要换行才放得下，换行以后从第一个字的下面开始"),
        ("codefirst", "- `code` first\n- 🎉 a face first\n- **bold** first"),
        ("codenumbers", "1. `code`\n2. 🎉 a face"),
        ("html", "a<b>b</b> and<br>a line of its own"),
        ("strong", "**All of it is bold, over two lines of text so that the second line is there as well**"),
        ("links", "- [mail](mailto:hi@biny.online)\n- **[chat](biny://thread/1)** about it"),
        ("addresses", "Open `localhost:3000` or `https://biny.online/a`, then see `Row.swift`."),
        ("sites", "See [the notes](https://biny.online/docs/ledger) and https://biny.online/a, or <https://www.example.com>, before `Row.swift`; they say what the third of them is for."),
        ("sitelist", "1. Writes coalesce per frame, not per event.\n2. The set is checked before the merge, see [the ledger notes](https://biny.online/docs/ledger).\n3. Reads go through `applyCacheMetadata()` and never to the row\n4. [first of it](https://example.com) and ~~[struck](https://biny.online)~~"),
        ("siteheading", "## [What changed](https://biny.online/changes) in `Row.swift`"),
        ("sitebold", "**[All of it](https://biny.online)** is bold, 然后是中文 [链接](https://example.com)。"),
        ("sitemade", "Open `https://biny.online/made`, which is https://biny.online/made as well."),
        ("escapes", "- a \\* b and x < y & z\n- a_b_c `a|b`\n- 1\\. not a list"),
    ]

    private final class Height { var value: CGFloat = 0 }

    private func shot(_ block: String, size: DynamicTypeSize, plain: PlainProse?, dark: Bool) -> UIImage {
        let height = Height()
        let view = SwiftUI.Group {
            if let plain {
                PlainProseView(prose: plain)
            } else {
                Markdown(MarkdownCache.content(block, store: false)).markdownTheme(.biny(size))
                    .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: size.markdownBody))
            }
        }
        .frame(width: 361, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height.value = $0 }
        // A marker half way up its line is often between two pixels, where
        // the last digit of a sum decides which one it gets: a hair lower,
        // both go the same way.
        .padding(.top, 0.01)
        .frame(maxHeight: .infinity, alignment: .top)
        .environment(\.dynamicTypeSize, size)
        .environment(\.colorScheme, dark ? .dark : .light)
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        host.overrideUserInterfaceStyle = dark ? .dark : .light
        host.view.backgroundColor = dark ? .black : .white
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map(UIWindow.init(windowScene:)) ?? UIWindow()
        // Shown before it is measured: MarkdownUI's margins and markers come
        // from what its rows report once laid out.
        window.frame = CGRect(x: 0, y: 0, width: 361, height: 900)
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(block.contains("http") ? 0.3 : 0.05))
        let fit = CGSize(width: 361, height: (height.value * 3).rounded() / 3)
        window.frame.size = CGSize(width: 361, height: fit.height + 20)
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        defer { window.isHidden = true }
        return UIGraphicsImageRenderer(size: fit).image { _ in host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true) }
    }

    private func bytes(_ image: UIImage) -> (px: [UInt8], width: Int, height: Int) {
        guard let cg = image.cgImage else { return ([], 0, 0) }
        var out = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        let ctx = CGContext(data: &out, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        ctx?.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        return (out, cg.width, cg.height)
    }

    /// How many pixels are not the same, by more than a rounding error.
    private func difference(_ a: UIImage, _ b: UIImage) -> Int {
        let x = bytes(a).px, y = bytes(b).px
        guard x.count == y.count else { return .max }
        return stride(from: 0, to: x.count, by: 4).reduce(0) { n, i in
            n + ((0..<3).contains { abs(Int(x[i + $0]) - Int(y[i + $0])) > 3 } ? 1 : 0)
        }
    }

    /// The icons, so both have them from the start.
    private func icons() {
        let came = expectation(description: "icons")
        Task.detached {
            for site in ["biny.online", "example.com"] { _ = await Favicons.shared.glyph(for: site) }
            came.fulfill()
        }
        wait(for: [came], timeout: 60)
    }

    private func same(_ size: DynamicTypeSize, dark: Bool = false) throws {
        icons()
        for (name, block) in Self.blocks {
            guard let prose = PlainProse.read(block, typeSize: size) else {
                XCTFail("\(name) is text: \(MarkdownCache.content(block, store: false).renderMarkdown())")
                continue
            }
            let library = shot(block, size: size, plain: nil, dark: dark), plain = shot(block, size: size, plain: prose, dark: dark)
            XCTAssertEqual(library.size, plain.size, "\(name) at \(size)")
            let off = difference(library, plain)
            XCTAssertEqual(off, 0, "\(name) at \(size): pixels that differ")
            if off != 0 {
                print("PROSEINK \(name) \(size) library \(ink(library)) plain \(ink(plain))")
                for (image, kind) in [(library, "library"), (plain, "plain")] {
                    let shot = XCTAttachment(image: image)
                    shot.name = "\(name)-\(size)-\(kind)"
                    shot.lifetime = .keepAlways
                    add(shot)
                }
            }
        }
    }

    /// Where there is ink, in pixels: the marker's column, then the rest,
    /// as bands from the top.
    private func ink(_ image: UIImage) -> String {
        let (px, w, h) = bytes(image)
        guard w > 0 else { return "-" }
        let back = Array(px[(w * 4 - 4)..<(w * 4 - 1)])
        func isInk(_ x: Int, _ y: Int) -> Bool { (0..<3).contains { abs(Int(px[(y * w + x) * 4 + $0]) - Int(back[$0])) > 60 } }
        let columns = (0..<w).filter { x in (0..<h).contains { isInk(x, $0) } }
        var bands: [String] = [], from: Int?
        for y in 0...h {
            let on = y < h && (0..<w).contains { isInk($0, y) }
            if on, from == nil { from = y } else if !on, let f = from { bands.append("\(f)-\(y - 1)"); from = nil }
        }
        // The first gap of 5 points or more: where the marker ends.
        var end = columns.first ?? 0
        for x in columns { if x - end > 15 { break }; end = x }
        let next = columns.first { $0 > end } ?? 0
        let first = (columns.first ?? 0)...max(end, columns.first ?? 0)
        let rows = (0..<h).filter { y in first.contains { isInk($0, y) } }
        return "\(w)x\(h) marker x \(first.lowerBound)-\(end) y \(rows.first ?? 0).. text x \(next) bands \(bands.prefix(6).joined(separator: " "))"
    }

    func testTextLooksAsMarkdownUIDrawsIt() throws { try same(.large) }
    func testAndInTheDark() throws { try same(.large, dark: true) }
    func testAndAtOtherTextSizes() throws { for size in [DynamicTypeSize.xSmall, .medium, .xLarge, .accessibility1] { try same(size) } }

    func testMoreThanTextIsLeftToMarkdownUI() {
        for block in ["- [ ] to do\n- [x] done", "> a quote", "- a\n\n  > quoted\n- b", "- a\n  ```\n  code\n  ```\n- b", "---",
                      "![a](https://biny.online/a.png)", "costs $x^2$ of it", "see [`Row.swift`](https://biny.online)", "a `b` [c `d`](https://biny.online) e", "see [all **of** it](https://biny.online)", "see [~~that~~](https://biny.online)", "- a\n- b\n\n1. c\n2. d", "a std::vector<int> b",
                      "- a\n-\n- c", "3.\n4. b", "- - a", "- a\n- b\n\n* c\n* d", "| a |\n| --- |\n| b |", "see [`Row.swift`](biny://thread/1)"] {
            XCTAssertNil(PlainProse.read(block, typeSize: .large), "\(block.debugDescription) as \(MarkdownCache.content(block, store: false).renderMarkdown().debugDescription)")
        }
    }
}
