import MarkdownUI
import SwiftUI

/// A paragraph, a heading or a list of text, read once and drawn straight
/// from it (PM-453), as PlainTable is for tables.
///
/// MarkdownUI lays a list out twice over: each item is a label with a stack
/// of its own inside, every stack keeps the margins its rows report back, and
/// a numbered list its widest number, and each of those is a second pass. Its
/// paragraphs read their style from five places and look for pictures in a
/// task of their own. A list of eight lines took as long as a frame lasts,
/// each time one scrolled in. Here it is one layout with a Text a line.
/// Anything with more than text in it (a picture, a formula, a quote, a
/// check box, HTML, code of several lines) is MarkdownUI's as before.
final class PlainProse {
    enum Marker: Equatable {
        case disc, circle, square
        case number(Int)
    }

    /// The icon of a site, then the words up to the next one.
    struct Piece {
        var site: String?
        var words: AttributedString
    }

    struct Row {
        /// One, without a site, unless it has links to the web.
        let pieces: [Piece]
        /// 1–6 for a heading.
        var heading = 0
        var marker: Marker?
        /// The lists it is in, outermost first.
        var lists: [Int] = []
        /// From the row above.
        var top: CGFloat = 0
        /// How tall the capitals of its biggest letters are.
        var capitals: CGFloat = 0
    }

    let rows: [Row]
    /// The size of its text, as MarkdownUI rounds it.
    let size: CGFloat
    /// The size of a list's dots, as MarkdownUI rounds it.
    var dotSize: CGFloat { (size / 3).rounded() }
    /// Whose icons are in it.
    let sites: [String]
    /// Has a line of pages of words, selectable from the start (SelectionWait).
    let pages: Bool

    private init(rows: [Row], size: CGFloat, pages: Bool) {
        self.rows = rows
        self.size = size
        self.pages = pages
        sites = Array(Set(rows.flatMap { $0.pieces.compactMap(\.site) }))
    }

    /// The first Markdown Foundation reads takes it as long as a frame lasts,
    /// and so does the first with a picture, as a site's icon is; the next a
    /// hundredth of that. Read before a page has any.
    nonisolated static func warmUp() {
        Task.detached(priority: .utility) {
            _ = try? AttributedString(markdown: "**a** `b` ![](favicon://biny.online)[c](https://biny.online)", options: .init(interpretedSyntax: .full))
        }
    }

    private final class Read { let prose: PlainProse?; init(_ p: PlainProse?) { prose = p } }

    @MainActor private static let cache: NSCache<NSString, Read> = {
        let c = NSCache<NSString, Read>()
        c.countLimit = 1000
        return c
    }()

    /// Nil for a block MarkdownUI is to draw. `block`: a prose block of a
    /// reply that is no longer being written.
    @MainActor static func read(_ block: String, typeSize: DynamicTypeSize) -> PlainProse? {
        let key = "\(typeSize)\n\(block)" as NSString
        if let hit = cache.object(forKey: key) { return hit.prose }
        // As MarkdownUI writes it back: its links, pictures and formulas
        // already in Markdown's own words. Code of several lines it writes
        // back as words, straight under those of an item.
        let prose = block.contains("```") || block.contains("~~~") ? nil : make(MarkdownCache.content(block).renderMarkdown(), size: typeSize.markdownBody)
        cache.setObject(Read(prose), forKey: key)
        return prose
    }

    /// Whether an item has nothing in it: Foundation leaves it out altogether.
    private static func hasEmptyItem(_ markdown: String) -> Bool {
        markdown.utf8.split(separator: UInt8(ascii: "\n")).contains { line in
            // Its marker and no more: "-", "2.", "- *".
            guard let last = line.last(where: { $0 != 32 && $0 != 9 }), "-*+.)".utf8.contains(last) else { return false }
            return line.split(whereSeparator: { $0 == 32 || $0 == 9 }).allSatisfy { word in
                if word.count == 1 { return "-*+".utf8.contains(word.first!) }
                return word.count <= 10 && ".)".utf8.contains(word.last!) && word.dropLast().allSatisfy { (48...57).contains($0) }
            }
        }
    }

    /// "[ ] " or "[x] ": a check box to MarkdownUI, words to Foundation.
    private static func isCheckBox(_ text: AttributedString) -> Bool {
        let head = Array(text.characters.prefix(4))
        return head.count >= 3 && head[0] == "[" && " xX".contains(head[1]) && head[2] == "]" && (head.count == 3 || head[3].isWhitespace)
    }

    /// Whether a link has code, bold, italic or struck through words in it,
    /// all of which Foundation forgets; but for the addresses Biny made links
    /// from code, known by their words.
    static func hasMarkInLink(_ markdown: String) -> Bool {
        let s = Array(markdown.utf8), tick = UInt8(ascii: "`"), open = UInt8(ascii: "["), close = UInt8(ascii: "]")
        func isEscaped(_ i: Int) -> Bool {
            var n = 0
            while i - n - 1 >= 0, s[i - n - 1] == UInt8(ascii: "\\") { n += 1 }
            return n % 2 == 1
        }
        for i in s.indices.dropLast() where s[i] == close && s[i + 1] == UInt8(ascii: "(") {
            var depth = 1, marked = false, j = i - 1
            while j >= 0 {
                if s[j] == tick || s[j] == UInt8(ascii: "*") || s[j] == UInt8(ascii: "~"), !isEscaped(j) { marked = true }
                if s[j] == close, !isEscaped(j) { depth += 1 }
                if s[j] == open, !isEscaped(j) { depth -= 1 }
                if depth == 0 { break }
                j -= 1
            }
            guard marked else { continue }
            // With an icon before it, it is a link the writer made.
            guard j == 0 || j > 0 && s[j - 1] != UInt8(ascii: ")"), i - j > 3, s[j + 1] == tick, s[i - 1] == tick else { return true }
            let words = String(decoding: s[(j + 2)..<(i - 1)], as: UTF8.self)
            let address = String(decoding: s[(i + 2)...].prefix { $0 != UInt8(ascii: ")") }, as: UTF8.self)
            guard words == address || "http://" + words == address, let url = URL(string: address), CodeURL.isMade(url) else { return true }
        }
        return false
    }

    /// The text cut at its icons. Nil for more of them than a Text can nest
    /// (see LinkedText.maxGlyphs), or for icons alone.
    private static func cut(_ text: AttributedString) -> [Piece]? {
        var out = [Piece(words: AttributedString())]
        for (image, range) in text.runs[\.imageURL] {
            guard let image else { out[out.count - 1].words += AttributedString(text[range]); continue }
            // MarkdownUI leaves out a picture in bold or struck through text.
            guard text[range].inlinePresentationIntent == nil else { continue }
            out.append(Piece(site: image.host, words: AttributedString()))
        }
        guard out.count <= LinkedText.maxGlyphs + 1, out.contains(where: { !$0.words.characters.isEmpty }) else { return nil }
        if out.count > 1, out[0].words.characters.isEmpty { out.removeFirst() }
        return out
    }

    @MainActor static func make(_ markdown: String, size: CGFloat) -> PlainProse? {
        guard !hasEmptyItem(markdown),
              let whole = try? AttributedString(markdown: markdown, options: .init(interpretedSyntax: .full)) else { return nil }
        let marksInLinks = hasMarkInLink(markdown)
        var rows: [Row] = [], items: Set<Int> = []
        for (intent, range) in whole.runs[\.presentationIntent] {
            // Innermost first: the text's own block, then what it is in.
            guard let parts = intent?.components, let own = parts.first else { return nil }
            var heading = 0
            switch own.kind {
            case .paragraph: break
            case .header(let level): heading = level
            default: return nil
            }
            var lists: [Int] = [], marker: Marker?
            // [listItem, list] pairs, from the innermost.
            let around = Array(parts.dropFirst())
            guard around.count.isMultiple(of: 2) else { return nil }
            for i in stride(from: 0, to: around.count, by: 2) {
                guard case .listItem(let ordinal) = around[i].kind else { return nil }
                let ordered: Bool
                switch around[i + 1].kind {
                case .orderedList: ordered = true
                case .unorderedList: ordered = false
                default: return nil
                }
                lists.insert(around[i + 1].identity, at: 0)
                let isNew = items.insert(around[i].identity).inserted
                if i == 0 {
                    if isNew {
                        let depth = around.count / 2
                        marker = ordered ? .number(ordinal) : depth == 1 ? .disc : depth == 2 ? .circle : .square
                    }
                } else if isNew {
                    // A list that opens an item, with no words before it.
                    return nil
                }
            }
            guard heading == 0 || lists.isEmpty else { return nil }
            var text = AttributedString(whole[range])
            if marker != nil, isCheckBox(text) { return nil }
            let look = PlainLook(size: size * Self.scale(heading), strong: heading > 0)
            guard look.style(&text, marksInLinks: marksInLinks, breaks: true, icons: true), let pieces = cut(text) else { return nil }
            // MarkdownUI's own spaces: a list's rows as Theme.biny's
            // `listItem`, else the system's between two views.
            let top: CGFloat = rows.isEmpty ? 0 : marker != nil ? (round(size) * 0.25).rounded() : 16
            // All of it in code, it has the smaller letters only.
            let isCode = marker != nil && text.runs.allSatisfy { $0.backgroundColor != nil }
            let capitals = UIFont.systemFont(ofSize: round(size * (isCode ? 0.9 : 1))).capHeight
            rows.append(Row(pieces: pieces, heading: heading, marker: marker, lists: lists, top: top, capitals: capitals))
        }
        let pages = markdown.utf8.count >= SelectionWait.pages && rows.contains { row in
            row.pieces.contains { $0.words.unicodeScalars.count >= SelectionWait.pages }
        }
        return rows.isEmpty ? nil : PlainProse(rows: rows, size: round(size), pages: pages)
    }

    /// Theme.biny's headings.
    private static func scale(_ heading: Int) -> CGFloat {
        switch heading {
        case 1: 1.35
        case 2: 1.2
        case 3: 1.05
        default: 1
        }
    }
}

struct PlainProseView: View {
    let prose: PlainProse
    @Environment(\.citeMark) private var cite
    @Environment(\.agentFindMark) private var find
    @Environment(\.displayScale) private var scale
    /// How many icons came after it was first drawn.
    @State private var came = 0

    var body: some View {
        if prose.sites.isEmpty {
            page
        } else {
            page.task {
                for site in prose.sites where Favicons.shared.cached(site) == nil {
                    _ = await Favicons.shared.glyph(for: site)
                    came += 1
                }
            }
        }
    }

    private var page: some View {
        SwiftUI.Group {
            if prose.rows.count == 1, prose.rows[0].marker == nil {
                line(prose.rows[0])
            } else {
                PlainProseLayout(prose: prose, scale: scale) {
                    ForEach(prose.rows.indices, id: \.self) { i in
                        if let marker = prose.rows[i].marker { bullet(marker) }
                        line(prose.rows[i])
                    }
                }
            }
        }
        .sendRippleLeaf()
    }

    @ViewBuilder private func line(_ row: PlainProse.Row) -> some View {
        if row.heading > 0 {
            words(row)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, row.heading == 1 ? 4 : row.heading == 2 ? 2 : 0)
        } else if cite != nil || find != nil {
            paragraph(row).citeMarkable { row.pieces.map { String($0.words.characters) }.joined() }
        } else {
            paragraph(row)
        }
    }

    private func paragraph(_ row: PlainProse.Row) -> some View {
        words(row).fixedSize(horizontal: false, vertical: true).lineSpacing(3)
    }

    private func words(_ row: PlainProse.Row) -> Text {
        if row.pieces.count == 1, row.pieces[0].site == nil { return Text(row.pieces[0].words) }
        _ = came
        var line = Text(verbatim: ""), run = AttributedString()
        for piece in row.pieces {
            if let site = piece.site {
                // One still to come has its room already.
                line = Text("\(line)\(Text(run))\(Image(uiImage: Favicons.shared.cached(site) ?? Favicons.blank))")
                run = piece.words
            } else {
                run += piece.words
            }
        }
        return Text("\(line)\(Text(run))")
    }

    @ViewBuilder private func bullet(_ marker: PlainProse.Marker) -> some View {
        switch marker {
        case .number(let n): Text("\(n).").monospacedDigit().font(.system(size: prose.size))
        case .disc: dot("circle.fill")
        case .circle: dot("circle")
        case .square: dot("square.fill")
        }
    }

    private func dot(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: prose.dotSize)).accessibilityHidden(true)
    }
}

/// The rows under one another, each list's markers in a column of their own,
/// as wide as its widest. Its views: a row's marker, if it has one, then its
/// text.
struct PlainProseLayout: Layout {
    let prose: PlainProse
    /// Pixels to a point.
    let scale: CGFloat
    /// Between a marker and its text, as in a Label.
    static let gap: CGFloat = 8

    struct Cache {
        /// Where each row's text starts, and its marker's size.
        var starts: [CGFloat] = []
        var markers: [Int: CGSize] = [:]
        /// How far down a marker the line is that a Label puts at the same
        /// height as the text's: see `middle`.
        var middles: [Int: CGFloat] = [:]
    }

    func makeCache(subviews: Subviews) -> Cache {
        let least = (prose.size * 1.5).rounded()
        var cache = Cache(), widths: [Int: CGFloat] = [:], at = 0
        for (r, row) in prose.rows.enumerated() {
            if row.marker != nil, let list = row.lists.last {
                let marker = subviews[at].dimensions(in: .unspecified), size = CGSize(width: marker.width, height: marker.height)
                cache.markers[r] = size
                if case .number = row.marker {
                    cache.middles[r] = marker[VerticalAlignment.firstTextBaseline] - UIFont.systemFont(ofSize: prose.size).capHeight / 2
                } else {
                    // A symbol says how tall the capitals beside it are in
                    // whole pixels.
                    let capitals = (UIFont.systemFont(ofSize: prose.dotSize).capHeight * scale).rounded() / scale
                    cache.middles[r] = marker[VerticalAlignment.firstTextBaseline] - capitals / 2
                }
                widths[list] = max(widths[list] ?? least, size.width)
                at += 1
            }
            at += 1
        }
        cache.starts = prose.rows.map { $0.lists.reduce(0) { $0 + (widths[$1] ?? least) + Self.gap } }
        return cache
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) { cache = makeCache(subviews: subviews) }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        var size = CGSize.zero, at = 0
        for (r, row) in prose.rows.enumerated() {
            if row.marker != nil { at += 1 }
            let text = subviews[at].dimensions(in: room(proposal.width, from: cache.starts[r])), out = out(r, text, cache)
            size.width = max(size.width, cache.starts[r] + text.width)
            size.height += row.top + out.above + text.height + out.below
            at += 1
        }
        // Thirds of a point add up to a hair more than they come to, which
        // is a pixel more once the row is rounded up to one.
        size.height = max(0, size.height - 1 / 4096)
        return size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        var y = bounds.minY, at = 0
        for (r, row) in prose.rows.enumerated() {
            y += row.top
            let start = cache.starts[r], marker = row.marker == nil ? nil : subviews[at]
            if marker != nil { at += 1 }
            let room = room(bounds.width, from: start), text = subviews[at].dimensions(in: room), out = out(r, text, cache)
            y += out.above
            subviews[at].place(at: CGPoint(x: bounds.minX + start, y: y), proposal: room)
            if let marker, let size = cache.markers[r], let half = cache.middles[r] {
                marker.place(at: CGPoint(x: bounds.minX + start - Self.gap - size.width, y: y + middle(r, text) - half), proposal: .unspecified)
            }
            y += text.height + out.below
            at += 1
        }
    }

    /// Where a Label has the middle of its icon: half way up the capitals of
    /// the text's first line.
    private func middle(_ r: Int, _ text: ViewDimensions) -> CGFloat {
        text[VerticalAlignment.firstTextBaseline] - prose.rows[r].capitals / 2
    }

    /// How far a row's marker goes over its text, and under it when nothing
    /// else is in the item: a number beside code, whose letters are smaller.
    private func out(_ r: Int, _ text: ViewDimensions, _ cache: Cache) -> (above: CGFloat, below: CGFloat) {
        guard let size = cache.markers[r], let half = cache.middles[r] else { return (0, 0) }
        let top = middle(r, text) - half, row = prose.rows[r]
        var isAlone = true
        if r + 1 < prose.rows.count {
            let next = prose.rows[r + 1]
            isAlone = next.lists.count < row.lists.count || next.lists.count == row.lists.count && (next.marker != nil || next.lists != row.lists)
        }
        return (max(0, -top), isAlone ? max(0, top + size.height - text.height) : 0)
    }

    private func room(_ width: CGFloat?, from start: CGFloat) -> ProposedViewSize {
        ProposedViewSize(width: width.map { max(0, $0 - start) }, height: nil)
    }
}

/// The look of text read by Foundation: Theme.biny's `code` and `link`, and
/// MarkdownUI's own bold, italic and struck through.
@MainActor struct PlainLook {
    /// Not rounded: MarkdownUI rounds once, at the end.
    let size: CGFloat
    var strong = false

    /// False for more than text. `marksInLinks`: whether a link in it may have
    /// code or bold in its words; `breaks`: whether it may break its lines; `icons`:
    /// whether its links may have their sites' icons before them, which stay
    /// in the text as they are.
    func style(_ text: inout AttributedString, marksInLinks: Bool, breaks: Bool, icons: Bool = false) -> Bool {
        text.presentationIntent = nil
        var isAfterIcon = false
        for run in text.runs {
            if let image = run.imageURL {
                guard icons, image.scheme == "favicon", image.host != nil, run.link == nil,
                      text[run.range].characters.elementsEqual("\u{FFFC}") else { return false }
                isAfterIcon = true
                continue
            }
            defer { isAfterIcon = false }
            var intent = run.inlinePresentationIntent ?? []
            guard intent.isDisjoint(with: [.inlineHTML, .blockHTML]),
                  breaks || intent.isDisjoint(with: [.lineBreak, .softBreak]) else { return false }
            // Foundation forgets what a link's words are marked with. An
            // address Biny made a link from code is known by its words, and
            // has no icon; any other may be a marked one: MarkdownUI's.
            if let url = run.link, !intent.contains(.code) {
                let words = String(text[run.range].characters), address = url.absoluteString
                if !isAfterIcon, CodeURL.isMade(url), words == address || "http://" + words == address {
                    intent.insert(.code)
                } else if marksInLinks {
                    return false
                }
            }
            text[run.range].font = font(intent)
            if intent.contains(.strikethrough) { text[run.range].strikethroughStyle = .single }
            if let url = run.link {
                text[run.range].foregroundColor = Theme.accent
                if intent.contains(.code), CodeURL.isMade(url) {
                    text[run.range].foregroundColor = Theme.Text.primary
                    text[run.range].underlineStyle = Text.LineStyle(pattern: .solid, color: Theme.Text.secondary.opacity(0.5))
                }
            }
            if intent.contains(.code) { text[run.range].backgroundColor = Theme.Surface.inlineCode }
            // Said in full above: read once more it would add to it.
            text[run.range].inlinePresentationIntent = nil
        }
        return true
    }

    func font(_ intent: InlinePresentationIntent) -> Font {
        let code = intent.contains(.code)
        var font = Font.system(size: round(size * (code ? 0.9 : 1)))
        if code { font = font.monospaced() }
        if strong || intent.contains(.stronglyEmphasized) { font = font.weight(.semibold) }
        if intent.contains(.emphasized) { font = font.italic() }
        return font
    }
}
