// A prose block of a reply as text we lay out ourselves (ProseLayout), for
// the one being written: MarkdownUI builds a view tree and measures it again
// for every few characters, which for a list is several frames' worth of the
// main thread. This reads the same parser's tree and says what MarkdownUI
// would have drawn, with Biny's theme (MarkdownBlocks.swift): the two must
// stay together, for the block changes over to MarkdownUI's own drawing the
// moment it is written, in place.
//
// What it does not know (pictures, math in a line, tables, tasks, code in a
// list, HTML) it says so with nil, and the block streams the old way. So does
// one with a site's icon that PlainProse will not draw once it is written:
// MarkdownUI's first frame has no icons, and the words after one would go to
// its place and back.

import cmark_gfm
import cmark_gfm_extensions
import SwiftUI
import UIKit

@MainActor
struct ProseDoc {
    enum Marker: Equatable {
        /// A bullet, by the list's level from 1: disc, circle, square.
        case bullet(Int)
        case number(Int)
    }

    struct Mark: Equatable {
        var kind: Marker
        /// Where the marker's column starts, and how wide it is.
        var x: CGFloat
        var width: CGFloat
    }

    /// One paragraph or heading.
    struct Leaf {
        var text: NSAttributedString
        var inset: CGFloat
        /// Room above it: outside a quote it is the first of, and its own
        /// (a heading's).
        var gap: CGFloat
        var pad: CGFloat
        var marks: [Mark]
        /// Where it starts in the block, in UTF-16 units of what is shown.
        var start: Int
    }

    /// The bar beside a quote: from its first leaf to its last.
    struct Quote: Equatable { var x: CGFloat; var first: Int; var last: Int }

    private(set) var leaves: [Leaf] = []
    private(set) var quotes: [Quote] = []
    private(set) var units = 0
    /// Everything it shows, the leaves run together.
    private(set) var string = ""
    private(set) var links = false
    /// Whose icons are in it.
    private(set) var sites: Set<String> = []

    /// `markdown` as MarkdownUI is handed it (MarkdownCache.rewritten), its
    /// body `size` points; nil when it has something this does not draw.
    static func make(_ markdown: String, size: CGFloat, metrics: ProseMetrics) -> ProseDoc? {
        // Told without parsing: a picture, or math, that is not an icon.
        if markdown.contains("!["), markdown.replacingOccurrences(of: "![](favicon://", with: "").contains("![") { return nil }
        cmark_gfm_core_extensions_ensure_registered()
        guard let parser = cmark_parser_new(CMARK_OPT_DEFAULT) else { return nil }
        defer { cmark_parser_free(parser) }
        for name in ["autolink", "strikethrough", "tagfilter", "tasklist", "table"] {
            if let ext = cmark_find_syntax_extension(name) { cmark_parser_attach_syntax_extension(parser, ext) }
        }
        cmark_parser_feed(parser, markdown, markdown.utf8.count)
        guard let root = cmark_parser_finish(parser) else { return nil }
        defer { cmark_node_free(root) }
        var b = Builder(size: size, metrics: metrics)
        guard b.sequence(root, at: Place()) else { return nil }
        // A marker with nothing after it yet waits for its text.
        guard b.waiting.isEmpty || !b.doc.leaves.isEmpty else { return nil }
        guard b.doc.units > 0 else { return nil }
        guard b.doc.sites.isEmpty || !b.theirs else { return nil }
        return b.doc
    }

    // MARK: blocks

    private struct Place {
        var x: CGFloat = 0
        var level = 0
        var tight = false
        var dim = false
    }

    @MainActor
    private struct Builder {
        let size: CGFloat
        let metrics: ProseMetrics
        var doc = ProseDoc()
        /// Markers of items whose text has not come up yet.
        var waiting: [Mark] = []
        /// What goes above the next leaf.
        var gap: CGFloat = 0
        /// An item with no text was passed: only the last may be one.
        var empty = false
        /// Has something PlainProse leaves to MarkdownUI.
        var theirs = false

        /// The blocks inside `parent`, one under the other: MarkdownUI's
        /// BlockSequence, whose room between two is the larger of what they
        /// ask for, 0 in a tight list, and SwiftUI's own 16 when neither
        /// asks.
        mutating func sequence(_ parent: UnsafeMutablePointer<cmark_node>, at place: Place) -> Bool {
            var child = cmark_node_first_child(parent), first = true
            while let node = child {
                if let next = cmark_node_next(node), cmark_node_get_type(node) == CMARK_NODE_LIST, cmark_node_get_type(next) == CMARK_NODE_LIST { theirs = true }
                if !first {
                    gap += [margin(node), place.tight ? 0 : nil].compactMap(\.self).max() ?? 16
                }
                guard block(node, at: place) else { return false }
                first = false
                child = cmark_node_next(node)
            }
            return true
        }

        /// The room a block asks for above it: a list's items do, and what
        /// holds a list hands that on.
        private func margin(_ node: UnsafeMutablePointer<cmark_node>) -> CGFloat? {
            if cmark_node_get_type(node) == CMARK_NODE_ITEM { return round(0.25 * size) }
            var child = cmark_node_first_child(node)
            guard [CMARK_NODE_LIST, CMARK_NODE_BLOCK_QUOTE].contains(cmark_node_get_type(node)) else { return nil }
            while let c = child {
                if let m = margin(c) { return m }
                child = cmark_node_next(c)
            }
            return nil
        }

        private mutating func block(_ node: UnsafeMutablePointer<cmark_node>, at place: Place) -> Bool {
            if empty { return false }
            switch cmark_node_get_type(node) {
            case CMARK_NODE_PARAGRAPH:
                return leaf(node, em: 1, heading: false, pad: 0, at: place)
            case CMARK_NODE_HEADING:
                // An item that opens with a heading lines its marker up with
                // it in ways not worth copying.
                guard waiting.isEmpty else { return false }
                let level = Int(cmark_node_get_heading_level(node))
                let (em, pad): (CGFloat, CGFloat) = switch level { case 1: (1.35, 4); case 2: (1.2, 2); case 3: (1.05, 0); default: (1, 0) }
                return leaf(node, em: em, heading: true, pad: pad, at: place)
            case CMARK_NODE_BLOCK_QUOTE:
                guard waiting.isEmpty else { return false }
                theirs = true
                var inner = place
                inner.x += 12
                inner.dim = true
                let first = doc.leaves.count
                guard sequence(node, at: inner) else { return false }
                guard doc.leaves.count > first else { return false }
                doc.quotes.append(Quote(x: place.x, first: first, last: doc.leaves.count - 1))
                return true
            case CMARK_NODE_LIST:
                return list(node, at: place)
            default:
                return false
            }
        }

        private mutating func list(_ node: UnsafeMutablePointer<cmark_node>, at place: Place) -> Bool {
            var inner = place
            inner.level += 1
            inner.tight = cmark_node_get_list_tight(node) != 0
            let numbered = cmark_node_get_list_type(node) == CMARK_ORDERED_LIST
            let start = Int(cmark_node_get_list_start(node))
            var count = 0
            var each = cmark_node_first_child(node)
            while let item = each { count += 1; each = cmark_node_next(item) }
            guard count > 0 else { return false }
            // Every number stands in a column as wide as the widest.
            let column = numbered
                ? (start..<(start + count)).suffix(1).reduce(metrics.column) { max($0, metrics.width(ofNumber: $1)) }
                : metrics.column
            inner.x += column + metrics.space
            var i = 0
            each = cmark_node_first_child(node)
            while let item = each {
                guard String(cString: cmark_node_get_type_string(item)) == "item" else { return false }
                if empty { return false }
                if i > 0 { gap += round(0.25 * size) }
                waiting.append(Mark(kind: numbered ? .number(start + i) : .bullet(inner.level), x: place.x, width: column))
                if let first = cmark_node_first_child(item) {
                    guard [CMARK_NODE_PARAGRAPH, CMARK_NODE_LIST].contains(cmark_node_get_type(first)) else { return false }
                    if cmark_node_get_type(first) == CMARK_NODE_LIST { theirs = true }
                    guard sequence(item, at: inner) else { return false }
                } else {
                    empty = true
                }
                i += 1
                each = cmark_node_next(item)
            }
            return true
        }

        private mutating func leaf(_ node: UnsafeMutablePointer<cmark_node>, em: CGFloat, heading: Bool, pad: CGFloat, at place: Place) -> Bool {
            var run = Run(size: size, em: em, heading: heading, dim: place.dim)
            var child = cmark_node_first_child(node), count = 0
            while let c = child {
                guard run.top(c) else { return false }
                count += 1
                child = cmark_node_next(c)
            }
            // Past this MarkdownInlineImages cuts the paragraph up.
            guard count <= MarkdownInlineImages.maxInlineNodes, run.out.length > 0 else { return false }
            doc.leaves.append(Leaf(text: run.out, inset: place.x, gap: gap, pad: pad, marks: waiting, start: doc.units))
            doc.units += run.out.length
            doc.string += run.out.string
            doc.links = doc.links || run.links
            doc.sites.formUnion(run.sites)
            if run.theirs || run.sites.count > LinkedText.maxGlyphs { theirs = true }
            waiting = []
            gap = 0
            return true
        }
    }

    // MARK: words

    /// A paragraph's words with their look: MarkdownUI's TextInlineRenderer
    /// and AttributedStringInlineRenderer, with Biny's text styles.
    @MainActor
    private struct Run {
        let size: CGFloat
        let em: CGFloat
        let heading: Bool
        let dim: Bool
        let out = NSMutableAttributedString()
        var links = false
        var sites: [String] = []
        /// As the block's.
        var theirs = false
        private var skipSpace = false

        struct Look { var bold = false; var italic = false; var struck = false; var link: URL? }

        init(size: CGFloat, em: CGFloat, heading: Bool, dim: Bool) {
            self.size = size
            self.em = em
            self.heading = heading
            self.dim = dim
        }

        mutating func top(_ node: UnsafeMutablePointer<cmark_node>) -> Bool {
            // MarkdownUI starts over the "skip the space after <br>" rule
            // for each span; so does this.
            let type = cmark_node_get_type(node)
            if type != CMARK_NODE_TEXT, type != CMARK_NODE_SOFTBREAK, type != CMARK_NODE_HTML_INLINE {
                let held = skipSpace
                skipSpace = false
                defer { skipSpace = held }
                return add(node, Look(bold: heading))
            }
            return add(node, Look(bold: heading))
        }

        private mutating func add(_ node: UnsafeMutablePointer<cmark_node>, _ look: Look) -> Bool {
            var look = look
            switch cmark_node_get_type(node) {
            case CMARK_NODE_TEXT:
                text(literal(node), look)
                return true
            case CMARK_NODE_SOFTBREAK:
                if skipSpace { skipSpace = false } else { put(" ", look) }
                return true
            case CMARK_NODE_LINEBREAK:
                put("\n", look)
                return true
            case CMARK_NODE_CODE:
                if let link = look.link, !CodeURL.isMade(link) { theirs = true }
                put(literal(node), look, code: true)
                return true
            case CMARK_NODE_IMAGE:
                // Before the link, never in it.
                guard look.link == nil, let raw = cmark_node_get_url(node), let url = URL(string: String(cString: raw)),
                      url.scheme == "favicon", let site = url.host else { return false }
                sites.append(site)
                out.append(NSAttributedString(string: "\u{FFFC}", attributes: ProseLook.icon(
                    site, ProseLook.attributes(size: size, em: em, heading: heading, dim: dim, bold: false, italic: false, struck: false, code: false, link: nil))))
                return true
            case CMARK_NODE_HTML_INLINE:
                let html = literal(node)
                if html.range(of: #"</?br\b[^>]*>"#, options: [.regularExpression, .caseInsensitive]) != nil {
                    put("\n", look)
                    skipSpace = true
                } else {
                    theirs = true
                    text(html, look)
                }
                return true
            case CMARK_NODE_EMPH:
                look.italic = true
                if look.link != nil { theirs = true }
            case CMARK_NODE_STRONG:
                look.bold = true
                if look.link != nil { theirs = true }
            case CMARK_NODE_LINK:
                guard let raw = cmark_node_get_url(node), let url = URL(string: String(cString: raw)) else { break }
                look.link = url
                links = true
            default:
                guard String(cString: cmark_node_get_type_string(node)) == "strikethrough" else { return false }
                look.struck = true
                if look.link != nil { theirs = true }
            }
            var child = cmark_node_first_child(node)
            while let c = child {
                guard add(c, look) else { return false }
                child = cmark_node_next(c)
            }
            return true
        }

        private func literal(_ node: UnsafeMutablePointer<cmark_node>) -> String {
            cmark_node_get_literal(node).map { String(cString: $0) } ?? ""
        }

        private mutating func text(_ s: String, _ look: Look) {
            var s = s
            if skipSpace {
                skipSpace = false
                s = String(s.drop(while: \.isWhitespace))
            }
            put(s, look)
        }

        private func put(_ s: String, _ look: Look, code: Bool = false) {
            guard !s.isEmpty else { return }
            out.append(NSAttributedString(string: s, attributes: ProseLook.attributes(
                size: size, em: em, heading: heading, dim: dim, bold: look.bold, italic: look.italic, struck: look.struck, code: code, link: look.link)))
        }
    }
}

/// The attributes of each kind of run, made once: a paragraph asks for the
/// same three or four on every arrival.
@MainActor
enum ProseLook {
    /// An inline code span's fill. Not `.backgroundColor`: ProseLayout draws
    /// it where SwiftUI does.
    static let fill = NSAttributedString.Key("biny.prose.fill")
    /// Where a tap on it goes. Not `.link`, which TextKit would colour.
    static let link = NSAttributedString.Key("biny.prose.link")
    /// Whose icon stands here. ProseView draws it: one that comes later is
    /// drawn into its room, and nothing is laid out again.
    static let site = NSAttributedString.Key("biny.prose.site")

    /// The room of every icon. One for all: text with it is equal to itself
    /// parsed again.
    private static let room: NSTextAttachment = {
        let a = NSTextAttachment(image: Favicons.blank)
        a.bounds = CGRect(origin: .zero, size: Favicons.size)
        return a
    }()

    static func icon(_ site: String, _ look: [NSAttributedString.Key: Any]) -> [NSAttributedString.Key: Any] {
        look.merging([.attachment: room, Self.site: site]) { $1 }
    }

    private struct Key: Hashable { var size, em: CGFloat; var bits: Int }
    private static var made: [Key: [NSAttributedString.Key: Any]] = [:]
    private static let codeFill = UIColor(Theme.Surface.inlineCode)
    private static let accent = UIColor(Theme.accent)
    private static let ink = UIColor(Theme.Text.primary)
    private static let codeUnderline = UIColor(Theme.Text.secondary.opacity(0.5))

    static func attributes(size: CGFloat, em: CGFloat, heading: Bool, dim: Bool, bold: Bool, italic: Bool, struck: Bool, code: Bool, link: URL?) -> [NSAttributedString.Key: Any] {
        let address = code && link.map(CodeURL.isMade) == true
        var bits = 0
        for (i, on) in [heading, dim, bold, italic, struck, code, link != nil, address].enumerated() where on { bits |= 1 << i }
        let key = Key(size: size, em: em, bits: bits)
        var a: [NSAttributedString.Key: Any]
        if let hit = made[key] {
            a = hit
        } else {
            let p = NSMutableParagraphStyle()
            // SwiftUI's own way to break lines: the last word of a paragraph
            // does not stand alone, Korean breaks between words.
            p.lineBreakStrategy = .standard
            p.lineSpacing = heading ? 0 : 3
            p.alignment = .left
            a = [.paragraphStyle: p, .font: font(size: round(size * em * (code ? 0.9 : 1)), bold: bold, italic: italic, code: code),
                 .foregroundColor: link != nil && !address ? accent : address ? ink : dim ? UIColor.secondaryLabel : UIColor.label]
            if struck { a[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if code { a[fill] = codeFill }
            if address {
                a[.underlineStyle] = NSUnderlineStyle.single.rawValue
                a[.underlineColor] = codeUnderline
            }
            made[key] = a
        }
        if let link { a[Self.link] = link }
        return a
    }

    private static func font(size: CGFloat, bold: Bool, italic: Bool, code: Bool) -> UIFont {
        let weight: UIFont.Weight = bold ? .semibold : .regular
        let base = code ? UIFont.monospacedSystemFont(ofSize: size, weight: weight) : UIFont.systemFont(ofSize: size, weight: weight)
        guard italic, let d = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) else { return base }
        return UIFont(descriptor: d, size: size)
    }
}

/// Where SwiftUI's Label, which MarkdownUI's list items are, puts a marker
/// and the text beside it: asked of SwiftUI once for each text size, so a
/// new iOS that moves them moves ours too.
@MainActor
struct ProseMetrics {
    let size: CGFloat
    /// The markers' column, before a wide number makes it wider.
    let column: CGFloat
    /// From the column to the text.
    let space: CGFloat
    /// The bullet, and a number's first line, from the top of the text.
    let bullet: CGRect
    let numberTop: CGFloat

    func width(ofNumber n: Int) -> CGFloat {
        let w = ("\(n)." as NSString).size(withAttributes: [.font: Self.digits(size)]).width
        return (w * 3).rounded(.up) / 3
    }

    static func digits(_ size: CGFloat) -> UIFont { .monospacedDigitSystemFont(ofSize: size, weight: .regular) }

    private static var made: [String: ProseMetrics] = [:]

    static func of(_ size: CGFloat, _ typeSize: DynamicTypeSize) -> ProseMetrics {
        let key = "\(size) \(typeSize)"
        if let hit = made[key] { return hit }
        let column = round(1.5 * size)
        let box = Box()
        let dot = Label { Text(verbatim: "中x").font(.system(size: size)).background(Probe { box.text = $0 }) } icon: {
            Image(systemName: "circle.fill").font(.system(size: round(size / 3))).background(Probe { box.mark = $0 })
                .frame(minWidth: column, alignment: .trailing).background(Probe { box.column = $0 })
        }
        let number = Label { Text(verbatim: "中x").font(.system(size: size)).background(Probe { box.numberText = $0 }) } icon: {
            Text(verbatim: "1.").monospacedDigit().font(.system(size: size)).background(Probe { box.number = $0 })
                .frame(minWidth: column, alignment: .trailing)
        }
        let r = ImageRenderer(content: VStack(alignment: .leading, spacing: 0) { dot; number }
            .labelStyle(.titleAndIcon).environment(\.dynamicTypeSize, typeSize).fixedSize())
        r.scale = 3
        _ = r.cgImage
        let m = ProseMetrics(size: size, column: box.column.width, space: box.text.minX - box.column.maxX,
                             bullet: box.mark.offsetBy(dx: -box.column.minX, dy: -box.text.minY), numberTop: box.number.minY - box.numberText.minY)
        made[key] = m
        return m
    }

    @MainActor private final class Box { var text = CGRect.zero, mark = CGRect.zero, column = CGRect.zero, number = CGRect.zero, numberText = CGRect.zero }

    private struct Probe: View {
        let found: (CGRect) -> Void
        var body: some View {
            GeometryReader { g in
                let _ = found(g.frame(in: .global))
                Color.clear
            }
        }
    }
}
