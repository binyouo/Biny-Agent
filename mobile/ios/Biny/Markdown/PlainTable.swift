import MarkdownUI
import SwiftUI

/// A table of text, read once and drawn straight from it (PM-435).
///
/// MarkdownUI draws every cell as a paragraph of its own: five style readers,
/// two picture providers, a task that looks for pictures, and an anchor the
/// lines between the rows are measured from. Five rows of four took as long
/// as two frames last, each time a reply with a table scrolled in. Nearly
/// every cell is text, code or a link, and those are a Text each here. A
/// table with anything else in it (a picture, a formula, HTML) is MarkdownUI's
/// as before.
final class PlainTable {
    let alignments: [MarkdownTableModel.ColumnAlignment]
    let rows: [[AttributedString]]

    private init(alignments: [MarkdownTableModel.ColumnAlignment], rows: [[AttributedString]]) {
        self.alignments = alignments
        self.rows = rows
    }

    /// What a table's box needs to know of it.
    final class Read {
        /// Nil for a table MarkdownUI is to draw.
        let table: PlainTable?
        /// See WideBound.table.
        let least: CGFloat
        /// See MarkdownCache.hasLink.
        let linked: Bool

        init(table: PlainTable?, least: CGFloat, linked: Bool) {
            self.table = table
            self.least = least
            self.linked = linked
        }
    }

    @MainActor private static let cache: NSCache<NSString, Read> = {
        let c = NSCache<NSString, Read>()
        c.countLimit = 64
        return c
    }()

    /// `markdown`: as MarkdownUI writes the table back (renderMarkdown), its
    /// links, pictures and formulas already in Markdown's own words.
    @MainActor static func read(_ markdown: String, typeSize: DynamicTypeSize) -> Read {
        let key = "\(typeSize)\n\(markdown)" as NSString
        if let hit = cache.object(forKey: key) { return hit }
        let read = Read(table: make(markdown, typeSize: typeSize), least: WideBound.table(markdown, typeSize: typeSize),
                        linked: MarkdownCache.hasLink(markdown))
        cache.setObject(read, forKey: key)
        return read
    }

    @MainActor private static func make(_ markdown: String, typeSize: DynamicTypeSize) -> PlainTable? {
        guard let model = MarkdownTableModel.parse(markdown) else { return nil }
        let size = typeSize.markdownBody * 15 / 17
        var rows: [[AttributedString]] = []
        for (r, row) in model.allRows.enumerated() {
            let look = PlainLook(size: size, strong: r == 0)
            var cells: [AttributedString] = []
            for cell in row {
                guard let text = text(cell, look: look) else { return nil }
                cells.append(text)
            }
            rows.append(cells)
        }
        return PlainTable(alignments: model.alignments, rows: rows)
    }

    /// A cell's text, as Theme.biny's `tableCell` has it. Nil for a cell with
    /// more than text in it.
    @MainActor private static func text(_ cell: String, look: PlainLook) -> AttributedString? {
        guard cell.contains(where: { "\\*_`[]<>&~!\n".contains($0) }) else {
            var out = AttributedString(cell)
            out.font = look.font([])
            return out
        }
        guard var out = try? AttributedString(markdown: cell, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)),
              look.style(&out, marksInLinks: PlainProse.hasMarkInLink(cell), breaks: false) else { return nil }
        return out
    }
}

extension PlainTable {
    /// A block of a reply that is a table and nothing else.
    final class Block {
        /// As MarkdownUI has it, for the full screen table.
        let content: MarkdownContent
        let read: Read

        init(content: MarkdownContent, read: Read) {
            self.content = content
            self.read = read
        }
    }

    private final class Found { let block: Block?; init(_ b: Block?) { block = b } }

    @MainActor private static let blocks: NSCache<NSString, Found> = {
        let c = NSCache<NSString, Found>()
        c.countLimit = 200
        return c
    }()

    /// Nil for a block that is more than a table, or a table MarkdownUI is to
    /// draw. `block`: one that is no longer being written.
    @MainActor static func block(_ block: String, typeSize: DynamicTypeSize) -> Block? {
        guard isWritten(as: block) else { return nil }
        let key = "\(typeSize)\n\(block)" as NSString
        if let hit = blocks.object(forKey: key) { return hit.block }
        let content = MarkdownCache.content(block), markdown = content.renderMarkdown()
        var found: Block?
        // Anything under it or over it is a line of its own.
        if markdown.split(separator: "\n").allSatisfy({ $0.hasPrefix("|") }) {
            let read = read(markdown, typeSize: typeSize)
            if read.table != nil { found = Block(content: content, read: read) }
        }
        blocks.setObject(Found(found), forKey: key)
        return found
    }

    private static func isWritten(as block: String) -> Bool { block.utf8.first == UInt8(ascii: "|") }

    /// How much of a table is built at a time, in a row built ahead
    /// (RowSlices): as many rows as a block of words takes, and at first
    /// fewer, for the box comes with them.
    struct Slices {
        let count: Int
        private let first: Int, each: Int

        /// Of the text alone: how many rows it has is not worth reading it
        /// for. One for a block that is no table, or whose links and pictures
        /// leave it to MarkdownUI, which draws it whole.
        init(_ block: MarkdownBlock) {
            var lines = 1, bars = 0
            if block.kind == .prose, PlainTable.isWritten(as: block.text), !block.text.contains("](") {
                for u in block.text.utf8 {
                    if u == UInt8(ascii: "\n") { lines += 1 }
                    if u == UInt8(ascii: "|"), lines == 1 { bars += 1 }
                }
            }
            let columns = max(1, bars - 1)
            first = max(1, 8 / columns)
            each = max(1, 12 / columns)
            // Its second line is not a row.
            count = 1 + (max(0, lines - 1 - first) + each - 1) / each
        }

        /// How many rows are there with the first `n` slices.
        func rows(_ n: Int) -> Int { first + (n - 1) * each }
    }
}

struct PlainTableView: View {
    let table: PlainTable
    /// Only the first ones, of a table built a few rows at a time.
    var rows: Int?

    var body: some View {
        let shown = min(rows ?? .max, table.rows.count), columns = table.alignments.count
        PlainTableLayout(columns: columns, rows: shown, alignments: table.alignments) {
            ForEach(0..<shown * columns, id: \.self) { i in Text(table.rows[i / columns][i % columns]) }
            ForEach(0..<max(0, shown - 1), id: \.self) { _ in Theme.Surface.separator }
        }
    }
}

/// Each column as wide as its widest cell, each row as high as its highest;
/// a point round the table and between its columns, and a line between its
/// rows, as wide as the table. A Grid says the same, for half as much again
/// as the words themselves take (PM-461). Its views: the cells, a row after
/// another, then the lines.
struct PlainTableLayout: Layout {
    let columns: Int, rows: Int
    let alignments: [MarkdownTableModel.ColumnAlignment]
    /// Round the words of a cell, and how narrow it may be with it.
    static let padding = CGSize(width: 12, height: 8), least: CGFloat = 72

    struct Cache {
        var words: [CGSize] = []
        var widths: [CGFloat] = []
        var heights: [CGFloat] = []
    }

    func makeCache(subviews: Subviews) -> Cache {
        var cache = Cache(widths: Array(repeating: Self.least, count: columns), heights: Array(repeating: 0, count: rows))
        cache.words.reserveCapacity(columns * rows)
        for i in 0..<min(columns * rows, subviews.count) {
            let size = subviews[i].sizeThatFits(.unspecified)
            cache.words.append(size)
            cache.widths[i % columns] = max(cache.widths[i % columns], size.width + 2 * Self.padding.width)
            cache.heights[i / columns] = max(cache.heights[i / columns], size.height + 2 * Self.padding.height)
        }
        return cache
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) { cache = makeCache(subviews: subviews) }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        CGSize(width: cache.widths.reduce(0, +) + CGFloat(columns + 1), height: cache.heights.reduce(0, +) + CGFloat(rows + 1))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        // Half a pixel goes up or down by the last bit of a sum: added up in
        // this order, here and above, it goes where a Grid has it.
        var y: CGFloat = 0
        for r in 0..<rows {
            var x: CGFloat = 0
            for c in 0..<columns where r * columns + c < cache.words.count {
                let words = cache.words[r * columns + c], cell = max(Self.least, words.width + 2 * Self.padding.width)
                let aside: CGFloat = switch alignments[c] {
                case .leading: 0
                case .center: (cache.widths[c] - cell) / 2
                case .trailing: cache.widths[c] - cell
                }
                let down = (cache.heights[r] - (words.height + 2 * Self.padding.height)) / 2
                subviews[r * columns + c].place(at: CGPoint(x: bounds.minX + 1 + x + aside + Self.padding.width, y: bounds.minY + 1 + y + down + Self.padding.height),
                                                proposal: .unspecified)
                x += cache.widths[c]
                x += 1
            }
            y += cache.heights[r]
            let line = columns * rows + r
            if r < rows - 1, line < subviews.count {
                subviews[line].place(at: CGPoint(x: bounds.minX, y: bounds.minY + 1 + y), proposal: ProposedViewSize(width: bounds.width, height: 1))
            }
            y += 1
        }
    }
}
