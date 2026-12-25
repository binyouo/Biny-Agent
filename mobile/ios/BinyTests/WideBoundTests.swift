import MarkdownUI
import SwiftUI
import XCTest
@testable import Biny

/// WideBound sends a block straight to its sideways ScrollView when it says
/// the block is wider than any window, so it must never say a block is
/// wider than it is drawn.
@MainActor
final class WideBoundTests: XCTestCase {
    private func idealWidth(_ markdown: String) -> CGFloat {
        let host = UIHostingController(rootView:
            Markdown(markdown)
                .markdownTheme(.biny(.large))
                .environment(\.dynamicTypeSize, .large)
                .fixedSize()
        )
        return host.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)).width
    }

    private let tables = [
        """
        | Step | Host | Time | Result |
        | --- | --- | ---: | --- |
        | build 3 | mac2 | 41.3 s | **ok** |
        | unit tests | mac1 | 3 m 12 s | 2 failed, `ThreadCacheTests` |
        | upload | HQ | 58 s | `VALID` |
        """,
        """
        | a | b |
        | --- | --- |
        | 1 | 2 |
        """,
        """
        | Name | Notes |
        | :--- | ---: |
        | WWWWWWWWWWWWWWWW | `MMMMMMMMMMMMMMMMMMMMMMMM` and _mmmmmmmmmmmm_ ~~iiii~~ |
        | 指标 | [详情](https://example.com) $x^2$ |
        """,
        """
        | k | v |
        | --- | --- |
        | short | x | an extra cell that is never drawn, long enough to be wider than the table |
        """,
    ]

    func testTableBoundIsNeverWiderThanTheTable() {
        for md in tables {
            let bound = WideBound.table(md, typeSize: .large)
            XCTAssertGreaterThan(bound, 0)
            XCTAssertLessThanOrEqual(bound, idealWidth(md), md)
        }
    }

    func testCodeBoundIsNeverWiderThanTheBlock() {
        let blocks = [
            "let value = items.filter { $0.id != \"3-1\" }.map(\\.name).joined(separator: \", \") // step 1",
            "fn main() {\n\tprintln!(\"中文 and tabs\");\n}",
            "x",
        ]
        for code in blocks {
            let bound = WideBound.code(code, typeSize: .large)
            let drawn = UIHostingController(rootView:
                HighlightedCode(code: code, language: "", streaming: true).padding(12).fixedSize()
            ).sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)).width
            XCTAssertLessThanOrEqual(bound, drawn, code)
        }
    }

    func testEscapedTableIsNotMeasured() {
        XCTAssertEqual(WideBound.table("| a | b |\n| - | - |\n| x \\| WWWWWWWWWWWWWWWWWWWWWWWWWWWW | y |", typeSize: .large), 0)
    }

    func testFixtureBlocksAreWiderThanAPhone() {
        XCTAssertGreaterThan(WideBound.table(tables[0], typeSize: .large), 402)
        XCTAssertLessThan(WideBound.table(tables[1], typeSize: .large), 402)
    }
}
