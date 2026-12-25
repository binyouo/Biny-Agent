import Foundation
import MarkdownUI

/// MarkdownUI's `InlineText` only discovers and renders top-level `.image`
/// nodes (`inlines.compactMap(\.imageData)`); any `.image` nested inside
/// `.strong`, `.emphasis`, `.strikethrough`, or a multi-child `.link` falls
/// through to `AttributedStringInlineRenderer`, whose `renderImage` is a no-op.
/// Inline LaTeX (`![math](biny-math:...)`) and link favicons inside bold,
/// italic, strikethrough, or links were therefore silently dropped on iOS
/// (Discord: xy).
///
/// After cmark parses the block, this pass lifts any nested inline image up to
/// the top-level inline list while splitting its enclosing formatting spans
/// around it (`**a $x$ b**` -> `Strong("a")`, `" "`, `InlineImage(x)`, `" "`,
/// `Strong("b")`), using MarkdownUI's public DSL so CommonMark flanking rules
/// can never re-break CJK punctuation.
enum MarkdownInlineImages {
    /// Maximum top-level inline nodes allowed in a single MarkdownUI block.
    /// MarkdownUI's `TextInlineRenderer` chains `result = result + Text(...)`
    /// linearly per `InlineNode`, creating a left-leaning binary `Text` tree
    /// that overflows the 1 MB iOS main-thread stack around ~550 nodes
    /// (TestFlight 1.69 202612111508 / 202612091234). Keeping every block at
    /// or below 120 top-level inlines leaves ~5x stack headroom.
    static let maxInlineNodes = 120

    /// Parse `markdown` into `MarkdownContent`, hoisting inline images out of
    /// enclosing emphasis/strong/strikethrough/link spans and bounding per-block
    /// inline node depth so SwiftUI `Text` resolution can never stack-overflow.
    static func content(_ markdown: String) -> MarkdownContent {
        let parsed = MarkdownContent(markdown)
        let hasImages = markdown.contains("![")
        let maybeDeep = mightExceedInlineLimit(markdown)
        guard hasImages || maybeDeep else { return parsed }
        let html = parsed.renderHTML()
        let hoistNeeded = hasImages && needsHoist(html)
        let depthExceeded = maybeDeep && exceedsInlineLimit(html, markdown: markdown, limit: maxInlineNodes)
        guard hoistNeeded || depthExceeded else { return parsed }

        let sourceParsed: MarkdownContent
        let sourceHTML: String
        if html.contains("<!-- raw HTML omitted -->") {
            // `renderHTML()` omits raw HTML nodes (e.g. `std::vector<int>`),
            // whereas MarkdownUI renders them as literal text. Escape
            // non-autolink `<` outside code so the round-trip preserves them.
            sourceParsed = MarkdownContent(escapeRawHTML(markdown))
            sourceHTML = sourceParsed.renderHTML()
        } else {
            sourceParsed = parsed
            sourceHTML = html
        }

        // MarkdownUI's `UnsafeNode.make(_ tableCell:)` leaves `colspan/rowspan`
        // at 0, so `renderHTML()` omits `<th>`/`<td>` tags, whereas
        // `renderMarkdown()` emits the full canonical GFM pipe table with
        // alignments and cell separators intact.
        let tables = sourceHTML.contains("<table>") ? extractRenderedTables(from: sourceParsed.renderMarkdown()) : []
        guard let blocks = parseHTML(sourceHTML, tables: tables), !blocks.isEmpty else { return parsed }
        let bounded = boundInlineDepth(blocks, limit: maxInlineNodes)
        return buildContent(bounded)
    }

    // MARK: - Fast pre-check

    /// O(N) zero-allocation UTF-8 scan: returns false for normal prose so the
    /// fast path skips `renderHTML()` entirely. To exceed `maxInlineNodes`
    /// top-level inlines in a single block, the source must contain many
    /// inline boundaries (newlines, backticks, emphasis, links, tags, etc.).
    static func mightExceedInlineLimit(_ markdown: String, limit: Int = maxInlineNodes) -> Bool {
        let utf8 = markdown.utf8
        let threshold = max(32, limit / 2)
        guard utf8.count >= threshold * 2 else { return false }
        var hits = 0
        for byte in utf8 {
            switch byte {
            case 0x0A, // '\n'
                 0x60, // '`'
                 0x2A, // '*'
                 0x5F, // '_'
                 0x5B, // '['
                 0x3C, // '<'
                 0x7E, // '~'
                 0x21, // '!'
                 0x5C, // '\\'
                 0x3A, // ':' (autolinks http://, https://)
                 0x40: // '@' (email autolinks)
                hits += 1
                if hits >= threshold { return true }
            default:
                break
            }
        }
        return false
    }

    /// True when any single block (`<p>`, `<h1>`..`<h6>`, `<li>`, table cell)
    /// in `html` would produce more than `limit` top-level `InlineNode`s.
    static func exceedsInlineLimit(_ html: String, markdown: String = "", limit: Int = maxInlineNodes) -> Bool {
        let tokens = tokenize(html)
        var blockStack: [Int] = []
        var inlineDepth = 0
        var hasTable = false

        func bump(_ n: Int) -> Bool {
            guard !blockStack.isEmpty else { return false }
            let next = blockStack[blockStack.count - 1] + n
            blockStack[blockStack.count - 1] = next
            return next > limit
        }

        for tok in tokens {
            switch tok {
            case .openTag(let name, _, let selfClosing):
                switch name {
                case "table":
                    hasTable = true
                case "p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th":
                    blockStack.append(0)
                    inlineDepth = 0
                case "br", "img":
                    if inlineDepth == 0, bump(1) { return true }
                case "code", "em", "strong", "del", "a":
                    if inlineDepth == 0, bump(1) { return true }
                    if !selfClosing { inlineDepth += 1 }
                default:
                    break
                }
            case .closeTag(let name):
                switch name {
                case "p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th":
                    if !blockStack.isEmpty { blockStack.removeLast() }
                    inlineDepth = 0
                case "code", "em", "strong", "del", "a":
                    if inlineDepth > 0 { inlineDepth -= 1 }
                default:
                    break
                }
            case .text(let raw):
                guard inlineDepth == 0, !blockStack.isEmpty else { continue }
                var newlines = 0
                for b in raw.utf8 where b == 0x0A { newlines += 1 }
                if newlines == 0 {
                    if !raw.isEmpty, bump(1) { return true }
                } else {
                    // Each '\n' yields a softBreak plus up to 1 text segment.
                    if bump(1 + newlines * 2) { return true }
                }
            }
        }
        if hasTable, !markdown.isEmpty {
            // MarkdownUI's renderHTML omits <td>/<th> tags; check pipe-delimited cells directly.
            for line in markdown.split(separator: "\n") where line.contains("|") {
                for cell in line.split(separator: "|") {
                    if mightExceedInlineLimit(String(cell), limit: limit) { return true }
                }
            }
        }
        return false
    }

    /// True when `html` (canonical output of `cmark_render_html`) contains an
    /// `<img>` that MarkdownUI's `InlineText` would drop: anything inside
    /// `<strong>`, `<em>`, `<del>`, or inside `<a>` unless it is a standalone
    /// non-glyph linked image (`[![badge](img)](url)`).
    static func needsHoist(_ html: String) -> Bool {
        guard html.contains("<img ") else { return false }
        let tokens = tokenize(html)
        var formatDepth = 0
        var i = 0
        while i < tokens.count {
            switch tokens[i] {
            case .openTag(let name, _, _):
                switch name {
                case "strong", "em", "del":
                    formatDepth += 1
                case "a":
                    if formatDepth > 0 {
                        // Any <img> inside <a> inside formatting will be caught
                        // when we visit the <img> token below.
                    } else if let end = findClosingAnchor(in: tokens, from: i + 1) {
                        let inner = tokens[(i + 1)..<end]
                        if linkNeedsHoist(inner) { return true }
                        i = end + 1
                        continue
                    }
                case "img":
                    if formatDepth > 0 { return true }
                default:
                    break
                }
            case .closeTag(let name):
                if (name == "strong" || name == "em" || name == "del"), formatDepth > 0 {
                    formatDepth -= 1
                }
            case .text:
                break
            }
            i += 1
        }
        return false
    }

    private static func findClosingAnchor(in tokens: [Token], from start: Int) -> Int? {
        var i = start
        while i < tokens.count {
            if case .closeTag("a") = tokens[i] { return i }
            i += 1
        }
        return nil
    }

    private static func linkNeedsHoist(_ inner: ArraySlice<Token>) -> Bool {
        var imgCount = 0
        var hasOther = false
        var hasGlyphImg = false
        for tok in inner {
            switch tok {
            case .openTag("img", let attrs, _):
                imgCount += 1
                let src = decodeEntities(attrs["src"] ?? "")
                if isInlineGlyph(src) { hasGlyphImg = true }
            case .text(let s) where s.isEmpty:
                break
            default:
                hasOther = true
            }
        }
        guard imgCount > 0 else { return false }
        // Keep standalone external image badges `[![b](https://...)](url)` intact.
        return hasGlyphImg || hasOther || imgCount > 1
    }

    private static func isInlineGlyph(_ source: String) -> Bool {
        source.hasPrefix("biny-math:") || source.hasPrefix("favicon:")
    }

    // MARK: - Raw HTML escaping fallback

    static func escapeRawHTML(_ markdown: String) -> String {
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false)
        var inFence = false
        return lines.map { sub -> String in
            let line = String(sub)
            if MarkdownSplitter.isFence(sub) {
                inFence.toggle()
                return line
            }
            guard !inFence, line.contains("<") else { return line }
            return escapeRawHTMLInLine(line)
        }.joined(separator: "\n")
    }

    private static func escapeRawHTMLInLine(_ line: String) -> String {
        var out = ""
        out.reserveCapacity(line.count + 8)
        var i = line.startIndex
        let end = line.endIndex
        while i < end {
            let ch = line[i]
            if ch == "`" {
                var tickEnd = i
                while tickEnd < end, line[tickEnd] == "`" { tickEnd = line.index(after: tickEnd) }
                let ticks = line[i..<tickEnd]
                if let close = findClosingTicks(ticks, in: line, from: tickEnd) {
                    out.append(contentsOf: line[i..<close])
                    i = close
                } else {
                    out.append(contentsOf: ticks)
                    i = tickEnd
                }
                continue
            }
            if ch == "\\" {
                let next = line.index(after: i)
                if next < end {
                    out.append(contentsOf: line[i...next])
                    i = line.index(after: next)
                } else {
                    out.append(ch)
                    i = next
                }
                continue
            }
            if ch == "<" {
                let next = line.index(after: i)
                if next < end, isRawHTMLStart(line[next]) {
                    if let autoEnd = autolinkEnd(in: line, from: i) {
                        out.append(contentsOf: line[i..<autoEnd])
                        i = autoEnd
                        continue
                    }
                    out.append("\\<")
                    i = next
                    continue
                }
            }
            out.append(ch)
            i = line.index(after: i)
        }
        return out
    }

    private static func findClosingTicks(_ ticks: Substring, in line: String, from start: String.Index) -> String.Index? {
        let count = ticks.count
        var i = start
        let end = line.endIndex
        while i < end {
            if line[i] == "`" {
                var j = i
                while j < end, line[j] == "`" { j = line.index(after: j) }
                if line.distance(from: i, to: j) == count { return j }
                i = j
            } else {
                i = line.index(after: i)
            }
        }
        return nil
    }

    private static func isRawHTMLStart(_ ch: Character) -> Bool {
        guard let ascii = ch.asciiValue else { return false }
        return (ascii >= 65 && ascii <= 90) || (ascii >= 97 && ascii <= 122)
            || ch == "/" || ch == "!" || ch == "?"
    }

    private static func autolinkEnd(in line: String, from start: String.Index) -> String.Index? {
        let innerStart = line.index(after: start)
        guard let close = line[innerStart...].firstIndex(of: ">") else { return nil }
        let inner = line[innerStart..<close]
        guard !inner.isEmpty, !inner.contains(where: { $0.isWhitespace || $0 == "<" || $0 == ">" }) else { return nil }
        // URI autolink: scheme (2-32 chars starting with letter) + ':'
        if let colon = inner.firstIndex(of: ":") {
            let scheme = inner[..<colon]
            if scheme.count >= 2, scheme.count <= 32,
               let first = scheme.first?.asciiValue,
               (first >= 65 && first <= 90) || (first >= 97 && first <= 122),
               scheme.allSatisfy({ c in
                   guard let a = c.asciiValue else { return false }
                   return (a >= 65 && a <= 90) || (a >= 97 && a <= 122) || (a >= 48 && a <= 57)
                       || c == "+" || c == "." || c == "-"
               }) {
                return line.index(after: close)
            }
        }
        // Email autolink: local@host
        if let at = inner.firstIndex(of: "@"), at > inner.startIndex {
            let host = inner[inner.index(after: at)...]
            if !host.isEmpty, host.contains("."), !host.hasPrefix("."), !host.hasSuffix(".") {
                return line.index(after: close)
            }
        }
        return nil
    }

    // MARK: - Canonical cmark HTML tokenizer & parser

    private enum Token {
        case openTag(name: String, attrs: [String: String], selfClosing: Bool)
        case closeTag(name: String)
        case text(String)
    }

    private enum Block {
        case paragraph([Inline])
        case heading(level: Int, [Inline])
        case blockquote([Block])
        case bulletedList(isTight: Bool, [[Block]])
        case numberedList(isTight: Bool, start: Int, [[Block]])
        case taskList(isTight: Bool, [(isCompleted: Bool, [Block])])
        case codeBlock(language: String?, content: String)
        case table(alignments: [TextTableColumnAlignment?], header: [[Inline]], rows: [[[Inline]]])
        case thematicBreak
    }

    private enum Inline {
        case text(String)
        case softBreak
        case lineBreak
        case code(String)
        case emphasis([Inline])
        case strong([Inline])
        case strikethrough([Inline])
        case link(destination: String, children: [Inline])
        case image(source: String, alt: String)
    }

    private static func tokenize(_ html: String) -> [Token] {
        var tokens: [Token] = []
        var i = html.startIndex
        let end = html.endIndex
        while i < end {
            if html[i] == "<" {
                if html[i...].hasPrefix("<!--") {
                    if let close = html[i...].range(of: "-->") {
                        i = close.upperBound
                    } else {
                        break
                    }
                    continue
                }
                guard let gt = html[i...].firstIndex(of: ">") else {
                    tokens.append(.text(String(html[i...])))
                    break
                }
                let inside = html[html.index(after: i)..<gt]
                if inside.hasPrefix("/") {
                    let name = inside.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    tokens.append(.closeTag(name: name))
                } else {
                    let selfClosing = inside.hasSuffix("/")
                    let body = selfClosing ? inside.dropLast() : inside
                    let (name, attrs) = parseTagHead(body)
                    tokens.append(.openTag(name: name, attrs: attrs, selfClosing: selfClosing))
                }
                i = html.index(after: gt)
            } else {
                let nextTag = html[i...].firstIndex(of: "<") ?? end
                tokens.append(.text(String(html[i..<nextTag])))
                i = nextTag
            }
        }
        return tokens
    }

    private static func parseTagHead(_ s: Substring) -> (String, [String: String]) {
        var i = s.startIndex
        let end = s.endIndex
        while i < end, s[i].isWhitespace { i = s.index(after: i) }
        let nameStart = i
        while i < end, !s[i].isWhitespace { i = s.index(after: i) }
        let name = s[nameStart..<i].lowercased()
        var attrs: [String: String] = [:]
        while i < end {
            while i < end, s[i].isWhitespace { i = s.index(after: i) }
            guard i < end else { break }
            let keyStart = i
            while i < end, s[i] != "=" && !s[i].isWhitespace { i = s.index(after: i) }
            let key = s[keyStart..<i].lowercased()
            while i < end, s[i].isWhitespace { i = s.index(after: i) }
            guard i < end, s[i] == "=" else {
                if !key.isEmpty { attrs[key] = "" }
                continue
            }
            i = s.index(after: i)
            while i < end, s[i].isWhitespace { i = s.index(after: i) }
            guard i < end else { break }
            if s[i] == "\"" || s[i] == "'" {
                let quote = s[i]
                i = s.index(after: i)
                let valStart = i
                while i < end, s[i] != quote { i = s.index(after: i) }
                attrs[key] = String(s[valStart..<i])
                if i < end { i = s.index(after: i) }
            } else {
                let valStart = i
                while i < end, !s[i].isWhitespace { i = s.index(after: i) }
                attrs[key] = String(s[valStart..<i])
            }
        }
        return (name, attrs)
    }

    private static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        var out = ""
        out.reserveCapacity(s.count)
        var i = s.startIndex
        let end = s.endIndex
        while i < end {
            if s[i] == "&", let semi = s[i...].firstIndex(of: ";") {
                let name = s[s.index(after: i)..<semi]
                if let decoded = decodeEntity(name) {
                    out.append(decoded)
                    i = s.index(after: semi)
                    continue
                }
            }
            out.append(s[i])
            i = s.index(after: i)
        }
        return out
    }

    private static func decodeEntity(_ name: Substring) -> String? {
        switch name {
        case "amp": return "&"
        case "lt": return "<"
        case "gt": return ">"
        case "quot": return "\""
        case "apos": return "'"
        default:
            guard name.hasPrefix("#") else { return nil }
            let body = name.dropFirst()
            let code: UInt32?
            if body.hasPrefix("x") || body.hasPrefix("X") {
                code = UInt32(body.dropFirst(), radix: 16)
            } else {
                code = UInt32(body, radix: 10)
            }
            return code.flatMap(UnicodeScalar.init).map(String.init)
        }
    }

    private static let blockTags: Set<String> = [
        "p", "h1", "h2", "h3", "h4", "h5", "h6",
        "blockquote", "ul", "ol", "pre", "table", "hr",
    ]

    private struct ExtractedTable {
        let alignments: [TextTableColumnAlignment?]
        let header: [[Inline]]
        let rows: [[[Inline]]]
    }

    private struct Parser {
        let tokens: [Token]
        let tables: [ExtractedTable]
        var pos = 0
        var tableIndex = 0
        var hadError = false

        var atEnd: Bool { pos >= tokens.count }

        mutating func parseBlocks(until closingTag: String?) -> [Block] {
            var blocks: [Block] = []
            while !atEnd {
                switch tokens[pos] {
                case .closeTag(let name):
                    if name == closingTag {
                        pos += 1
                        return blocks
                    }
                    pos += 1
                case .text(let s):
                    pos += 1
                    if !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        blocks.append(.paragraph([.text(decodeEntities(s))]))
                    }
                case .openTag(let name, let attrs, let selfClosing):
                    if let block = parseBlock(name: name, attrs: attrs, selfClosing: selfClosing) {
                        blocks.append(block)
                    }
                }
            }
            return blocks
        }

        private mutating func parseBlock(name: String, attrs: [String: String], selfClosing: Bool) -> Block? {
            pos += 1
            switch name {
            case "p":
                let inlines = hoist(parseInlines(until: "p"))
                return .paragraph(inlines)
            case "h1", "h2", "h3", "h4", "h5", "h6":
                let level = Int(name.dropFirst()) ?? 1
                let inlines = hoist(parseInlines(until: name))
                return .heading(level: level, inlines)
            case "blockquote":
                return .blockquote(parseBlocks(until: "blockquote"))
            case "hr":
                if !selfClosing, !atEnd, case .closeTag("hr") = tokens[pos] { pos += 1 }
                return .thematicBreak
            case "pre":
                return parseCodeBlock()
            case "ul":
                return parseUnorderedList()
            case "ol":
                let start = Int(attrs["start"] ?? "") ?? 1
                return parseOrderedList(start: start)
            case "table":
                return parseTable()
            default:
                return nil
            }
        }

        private mutating func parseCodeBlock() -> Block {
            var lang: String?
            var code = ""
            if !atEnd, case .openTag("code", let attrs, _) = tokens[pos] {
                if let cls = attrs["class"], cls.hasPrefix("language-") {
                    lang = decodeEntities(String(cls.dropFirst("language-".count)))
                }
                pos += 1
                codeLoop: while !atEnd {
                    switch tokens[pos] {
                    case .closeTag("code"):
                        pos += 1
                        break codeLoop
                    case .text(let s):
                        code += decodeEntities(s)
                        pos += 1
                    default:
                        pos += 1
                    }
                }
            }
            while !atEnd {
                if case .closeTag("pre") = tokens[pos] { pos += 1; break }
                pos += 1
            }
            return .codeBlock(language: lang, content: code)
        }

        private struct ParsedListItem {
            let isTask: Bool
            let isCompleted: Bool
            let hasExplicitParagraph: Bool
            let children: [Block]
        }

        private mutating func parseUnorderedList() -> Block {
            let items = parseListItems(until: "ul")
            let isTight = !items.contains(where: \.hasExplicitParagraph)
            if items.contains(where: \.isTask) {
                return .taskList(isTight: isTight, items.map { ($0.isCompleted, $0.children) })
            }
            return .bulletedList(isTight: isTight, items.map(\.children))
        }

        private mutating func parseOrderedList(start: Int) -> Block {
            let items = parseListItems(until: "ol")
            let isTight = !items.contains(where: \.hasExplicitParagraph)
            return .numberedList(isTight: isTight, start: start, items.map(\.children))
        }

        private mutating func parseListItems(until closingTag: String) -> [ParsedListItem] {
            var items: [ParsedListItem] = []
            while !atEnd {
                switch tokens[pos] {
                case .closeTag(let name) where name == closingTag:
                    pos += 1
                    return items
                case .openTag("li", _, _):
                    pos += 1
                    items.append(parseListItem())
                default:
                    pos += 1
                }
            }
            return items
        }

        private mutating func parseListItem() -> ParsedListItem {
            var isTask = false
            var isCompleted = false
            var stripLeadingSpace = false
            if !atEnd, case .openTag("input", let attrs, _) = tokens[pos], attrs["type"] == "checkbox" {
                isTask = true
                isCompleted = attrs["checked"] != nil
                pos += 1
                stripLeadingSpace = true
            }

            var blocks: [Block] = []
            var inlineBuf: [Inline] = []
            var hasExplicitParagraph = false

            func flushInlineBuf() {
                // Trim a trailing CR softBreak cmark inserts before a nested block tag.
                while case .softBreak = inlineBuf.last { inlineBuf.removeLast() }
                if !inlineBuf.isEmpty {
                    blocks.append(.paragraph(hoist(inlineBuf)))
                    inlineBuf.removeAll(keepingCapacity: true)
                }
            }

            while !atEnd {
                switch tokens[pos] {
                case .closeTag("li"):
                    pos += 1
                    flushInlineBuf()
                    return ParsedListItem(
                        isTask: isTask,
                        isCompleted: isCompleted,
                        hasExplicitParagraph: hasExplicitParagraph,
                        children: blocks
                    )
                case .openTag(let name, let attrs, let selfClosing) where blockTags.contains(name):
                    stripLeadingSpace = false
                    if name == "p" { hasExplicitParagraph = true }
                    flushInlineBuf()
                    if let block = parseBlock(name: name, attrs: attrs, selfClosing: selfClosing) {
                        blocks.append(block)
                    }
                case .text(var raw):
                    pos += 1
                    if stripLeadingSpace {
                        stripLeadingSpace = false
                        if raw.hasPrefix(" ") { raw.removeFirst() }
                    }
                    // Skip block-separator whitespace right before a block tag or `</li>`.
                    if raw.allSatisfy({ $0 == "\n" || $0 == " " || $0 == "\t" }) {
                        if atEnd || isBlockBoundaryAhead() {
                            if inlineBuf.isEmpty { continue }
                            if raw == "\n" { continue }
                        }
                    }
                    appendDecodedText(raw, to: &inlineBuf)
                default:
                    stripLeadingSpace = false
                    if let inline = parseSingleInline() {
                        inlineBuf.append(inline)
                    }
                }
            }
            flushInlineBuf()
            return ParsedListItem(
                isTask: isTask,
                isCompleted: isCompleted,
                hasExplicitParagraph: hasExplicitParagraph,
                children: blocks
            )
        }

        private func isBlockBoundaryAhead() -> Bool {
            guard pos < tokens.count else { return true }
            switch tokens[pos] {
            case .closeTag("li"): return true
            case .openTag(let name, _, _): return blockTags.contains(name)
            default: return false
            }
        }

        private mutating func parseTable() -> Block? {
            while !atEnd {
                if case .closeTag("table") = tokens[pos] {
                    pos += 1
                    break
                }
                pos += 1
            }
            guard tableIndex < tables.count else {
                hadError = true
                return nil
            }
            let table = tables[tableIndex]
            tableIndex += 1
            return .table(alignments: table.alignments, header: table.header, rows: table.rows)
        }

        private mutating func parseInlines(until closingTag: String) -> [Inline] {
            var out: [Inline] = []
            while !atEnd {
                if case .closeTag(let name) = tokens[pos] {
                    pos += 1
                    if name == closingTag { return out }
                    continue
                }
                if case .text(let raw) = tokens[pos] {
                    pos += 1
                    appendDecodedText(raw, to: &out)
                    continue
                }
                if let inline = parseSingleInline() {
                    out.append(inline)
                }
            }
            return out
        }

        private mutating func parseSingleInline() -> Inline? {
            guard !atEnd else { return nil }
            switch tokens[pos] {
            case .openTag(let name, let attrs, let selfClosing):
                pos += 1
                switch name {
                case "br":
                    if !selfClosing, !atEnd, case .closeTag("br") = tokens[pos] { pos += 1 }
                    // cmark emits `<br />\n`; consume a standalone `\n` token here, and
                    // `appendDecodedText` drops a leading `\n` when more text follows.
                    if !atEnd, case .text("\n") = tokens[pos] { pos += 1 }
                    return .lineBreak
                case "code":
                    var code = ""
                    while !atEnd {
                        switch tokens[pos] {
                        case .closeTag("code"):
                            pos += 1
                            return .code(code)
                        case .text(let raw):
                            code += decodeEntities(raw)
                            pos += 1
                        default:
                            pos += 1
                        }
                    }
                    return .code(code)
                case "em":
                    return .emphasis(parseInlines(until: "em"))
                case "strong":
                    return .strong(parseInlines(until: "strong"))
                case "del":
                    return .strikethrough(parseInlines(until: "del"))
                case "a":
                    let href = decodeEntities(attrs["href"] ?? "")
                    return .link(destination: href, children: parseInlines(until: "a"))
                case "img":
                    if !selfClosing, !atEnd, case .closeTag("img") = tokens[pos] { pos += 1 }
                    let src = decodeEntities(attrs["src"] ?? "")
                    let alt = decodeEntities(attrs["alt"] ?? "")
                    return .image(source: src, alt: alt)
                default:
                    return nil
                }
            case .closeTag, .text:
                pos += 1
                return nil
            }
        }

        private func appendDecodedText(_ raw: String, to out: inout [Inline]) {
            var s = raw
            // cmark emits `<br />\n` for `CMARK_NODE_LINEBREAK`; drop the trailing `\n`
            // paired with an immediately preceding `.lineBreak` so it isn't also a `.softBreak`.
            if case .lineBreak = out.last, s.hasPrefix("\n") {
                s.removeFirst()
            }
            guard !s.isEmpty else { return }
            let decoded = decodeEntities(s)
            let parts = decoded.split(separator: "\n", omittingEmptySubsequences: false)
            for (idx, part) in parts.enumerated() {
                if idx > 0 { out.append(.softBreak) }
                if !part.isEmpty { out.append(.text(String(part))) }
            }
        }
    }

    private static func parseHTML(_ html: String, tables: [ExtractedTable]) -> [Block]? {
        var parser = Parser(tokens: tokenize(html), tables: tables)
        let blocks = parser.parseBlocks(until: nil)
        guard !parser.hadError, parser.tableIndex == tables.count, !blocks.isEmpty else { return nil }
        return blocks
    }

    // MARK: - Canonical rendered table extraction

    /// Extracts every GFM table in document order from `cmark_render_commonmark`
    /// output, respecting fenced code blocks, blockquotes, and list containers,
    /// then parses and hoists each cell independently.
    private static func extractRenderedTables(from renderedMarkdown: String) -> [ExtractedTable] {
        let lines = renderedMarkdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var out: [ExtractedTable] = []
        var fence: (char: Character, count: Int)?
        var inList = false
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let (contPrefix, body) = splitContainerPrefix(line)
            let strippedForContainer = stripLeadingContainers(line)
            if let f = fence {
                let t = body.trimmingCharacters(in: .whitespaces)
                if t.count >= f.count, t.allSatisfy({ $0 == f.char }) {
                    fence = nil
                }
                i += 1
                continue
            }
            if let openFence = parseFenceOpen(strippedForContainer.body) {
                fence = openFence
                i += 1
                continue
            }
            if strippedForContainer.hadListMarker {
                inList = true
            } else if !line.isEmpty, contPrefix.isEmpty {
                inList = false
            }

            let quotes = quoteDepth(of: contPrefix)
            let isIndentedCode = quotes == 0 && !inList && leadingSpaceCount(contPrefix) >= 4
            if !isIndentedCode, i > 0,
               let alignments = parseCmarkDelimiterRow(body),
               let headerStripped = stripTableHeaderPrefix(lines[i - 1], expectedQuotes: quotes) {
                let colCount = alignments.count
                let headerRaw = normalizeCells(MarkdownTableModel.splitRow(headerStripped), count: colCount)
                var bodyRawRows: [[String]] = []
                var j = i + 1
                while j < lines.count {
                    let (rowPrefix, rowBody) = splitContainerPrefix(lines[j])
                    let trimmed = rowBody.trimmingCharacters(in: .whitespaces)
                    guard quoteDepth(of: rowPrefix) == quotes,
                          trimmed.hasPrefix("|"), trimmed.count >= 2 else {
                        break
                    }
                    bodyRawRows.append(normalizeCells(MarkdownTableModel.splitRow(trimmed), count: colCount))
                    j += 1
                }
                let header = headerRaw.map(parseTableCell)
                let rows = bodyRawRows.map { $0.map(parseTableCell) }
                out.append(ExtractedTable(alignments: alignments, header: header, rows: rows))
                i = j
                continue
            }
            i += 1
        }
        return out
    }

    private static func splitContainerPrefix(_ line: String) -> (prefix: Substring, body: Substring) {
        var idx = line.startIndex
        let end = line.endIndex
        while idx < end {
            let c = line[idx]
            if c == " " || c == "\t" || c == ">" {
                idx = line.index(after: idx)
            } else {
                break
            }
        }
        return (line[..<idx], line[idx...])
    }

    private static func stripLeadingContainers(_ line: String) -> (quotes: Int, hadListMarker: Bool, body: Substring) {
        var s = line[...]
        var quotes = 0
        var hadListMarker = false
        while true {
            var progressed = false
            while let c = s.first, c == " " || c == "\t" || c == ">" {
                if c == ">" { quotes += 1 }
                s = s.dropFirst()
                progressed = true
            }
            if let afterList = dropListMarker(s) {
                s = afterList
                hadListMarker = true
                progressed = true
            }
            if !progressed { break }
        }
        return (quotes, hadListMarker, s)
    }

    private static func dropListMarker(_ s: Substring) -> Substring? {
        guard let first = s.first else { return nil }
        if first == "-" || first == "*" || first == "+" {
            let rest = s.dropFirst()
            guard rest.first == " " || rest.first == "\t" else { return nil }
            var after = rest.dropFirst()
            if after.hasPrefix("[x] ") || after.hasPrefix("[X] ") || after.hasPrefix("[ ] ") {
                after = after.dropFirst(4)
            }
            return after
        }
        if first.isASCII, first.isNumber {
            let digits = s.prefix(while: { $0.isASCII && $0.isNumber })
            guard !digits.isEmpty, digits.count <= 9 else { return nil }
            let afterDigits = s.dropFirst(digits.count)
            guard let punct = afterDigits.first, punct == "." || punct == ")" else { return nil }
            let afterPunct = afterDigits.dropFirst()
            guard afterPunct.first == " " || afterPunct.first == "\t" else { return nil }
            return afterPunct.dropFirst()
        }
        return nil
    }

    private static func stripTableHeaderPrefix(_ line: String, expectedQuotes: Int) -> String? {
        let stripped = stripLeadingContainers(line)
        guard stripped.quotes == expectedQuotes else { return nil }
        let trimmed = stripped.body.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("|"), trimmed.hasSuffix("|"), trimmed.count >= 2 else { return nil }
        return trimmed
    }

    private static func quoteDepth(of prefix: Substring) -> Int {
        prefix.reduce(0) { $0 + ($1 == ">" ? 1 : 0) }
    }

    private static func leadingSpaceCount(_ prefix: Substring) -> Int {
        prefix.reduce(0) { $0 + ($1 == "\t" ? 4 : ($1 == " " ? 1 : 0)) }
    }

    private static func parseFenceOpen(_ body: Substring) -> (char: Character, count: Int)? {
        guard let first = body.first, first == "`" || first == "~" else { return nil }
        let count = body.prefix(while: { $0 == first }).count
        guard count >= 3 else { return nil }
        if first == "`", body.dropFirst(count).contains("`") { return nil }
        return (first, count)
    }

    /// Matches the exact delimiter row produced by `cmark_render_commonmark`'s
    /// table extension (`| --- | :-- | :-: | --: |`).
    private static func parseCmarkDelimiterRow(_ body: Substring) -> [TextTableColumnAlignment?]? {
        let trimmed = body.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("|"), trimmed.hasSuffix("|"), trimmed.count >= 7 else { return nil }
        let inner = trimmed.dropFirst().dropLast()
        let parts = inner.split(separator: "|", omittingEmptySubsequences: false)
        guard !parts.isEmpty else { return nil }
        var alignments: [TextTableColumnAlignment?] = []
        alignments.reserveCapacity(parts.count)
        for part in parts {
            switch part {
            case " --- ": alignments.append(nil)
            case " :-- ": alignments.append(.leading)
            case " :-: ": alignments.append(.center)
            case " --: ": alignments.append(.trailing)
            default: return nil
            }
        }
        return alignments
    }

    private static func normalizeCells(_ cells: [String], count: Int) -> [String] {
        if cells.count < count {
            return cells + Array(repeating: "", count: count - cells.count)
        }
        if cells.count > count {
            return Array(cells.prefix(count))
        }
        return cells
    }

    private static func parseTableCell(_ cellMD: String) -> [Inline] {
        let trimmed = cellMD.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return [] }
        let safe = MarkdownTableModel.inlineCellMarkdown(trimmed)
        let parsed = MarkdownContent(safe)
        let html = parsed.renderHTML()
        let sourceHTML = html.contains("<!-- raw HTML omitted -->")
            ? MarkdownContent(escapeRawHTML(safe)).renderHTML()
            : html
        var parser = Parser(tokens: tokenize(sourceHTML), tables: [])
        let blocks = parser.parseBlocks(until: nil)
        guard case .paragraph(let inlines) = blocks.first else {
            return [.text(trimmed)]
        }
        return inlines
    }

    // MARK: - Hoisting pass

    private static func hoist(_ inlines: [Inline]) -> [Inline] {
        var out: [Inline] = []
        out.reserveCapacity(inlines.count)
        for node in inlines {
            switch node {
            case .strong(let children):
                out.append(contentsOf: splitAroundImages(hoist(children), trimBoundarySpace: true) { .strong($0) })
            case .emphasis(let children):
                out.append(contentsOf: splitAroundImages(hoist(children), trimBoundarySpace: true) { .emphasis($0) })
            case .strikethrough(let children):
                out.append(contentsOf: splitAroundImages(hoist(children), trimBoundarySpace: true) { .strikethrough($0) })
            case .link(let dest, let children):
                let hoisted = hoist(children)
                if hoisted.count == 1, case .image(let src, _) = hoisted[0], !isInlineGlyph(src) {
                    out.append(.link(destination: dest, children: hoisted))
                } else {
                    out.append(contentsOf: splitAroundImages(hoisted, trimBoundarySpace: false) { .link(destination: dest, children: $0) })
                }
            default:
                out.append(node)
            }
        }
        return out
    }

    private static func isHoistableAtom(_ node: Inline) -> Bool {
        switch node {
        case .image:
            return true
        case .link(_, let children) where children.count == 1:
            if case .image = children[0] { return true }
            return false
        default:
            return false
        }
    }

    private static func splitAroundImages(
        _ children: [Inline],
        trimBoundarySpace: Bool,
        wrap: ([Inline]) -> Inline
    ) -> [Inline] {
        guard children.contains(where: isHoistableAtom) else {
            return children.isEmpty ? [] : [wrap(children)]
        }
        var out: [Inline] = []
        var buf: [Inline] = []
        var afterImage = false

        func flush(beforeImage: Bool) {
            guard !buf.isEmpty else { return }
            var leading: [Inline] = []
            var trailing: [Inline] = []
            if trimBoundarySpace {
                if afterImage {
                    peelLeadingWhitespace(&buf, into: &leading)
                }
                if beforeImage {
                    peelTrailingWhitespace(&buf, into: &trailing)
                }
            }
            out.append(contentsOf: leading)
            if !buf.isEmpty {
                out.append(wrap(buf))
                buf.removeAll(keepingCapacity: true)
            }
            out.append(contentsOf: trailing)
        }

        for child in children {
            if isHoistableAtom(child) {
                flush(beforeImage: true)
                out.append(child)
                afterImage = true
            } else {
                buf.append(child)
            }
        }
        flush(beforeImage: false)
        return out
    }

    /// Move leading horizontal spaces / softBreaks out of a formatting slice
    /// right after a hoisted image so `renderMarkdown()` round-trips cleanly.
    private static func peelLeadingWhitespace(_ nodes: inout [Inline], into out: inout [Inline]) {
        while let first = nodes.first {
            switch first {
            case .softBreak:
                out.append(.softBreak)
                nodes.removeFirst()
            case .text(let s):
                let cut = s.firstIndex(where: { $0 != " " && $0 != "\t" })
                guard let cut else {
                    out.append(.text(s))
                    nodes.removeFirst()
                    continue
                }
                if cut > s.startIndex {
                    out.append(.text(String(s[..<cut])))
                    nodes[0] = .text(String(s[cut...]))
                }
                return
            default:
                return
            }
        }
    }

    /// Move trailing horizontal spaces / softBreaks out of a formatting slice
    /// right before a hoisted image so `renderMarkdown()` round-trips cleanly.
    private static func peelTrailingWhitespace(_ nodes: inout [Inline], into out: inout [Inline]) {
        var reversed: [Inline] = []
        while let last = nodes.last {
            switch last {
            case .softBreak:
                reversed.append(.softBreak)
                nodes.removeLast()
            case .text(let s):
                let lastNonSpace = s.lastIndex(where: { $0 != " " && $0 != "\t" })
                guard let lastNonSpace else {
                    reversed.append(.text(s))
                    nodes.removeLast()
                    continue
                }
                let cut = s.index(after: lastNonSpace)
                if cut < s.endIndex {
                    reversed.append(.text(String(s[cut...])))
                    nodes[nodes.count - 1] = .text(String(s[..<cut]))
                }
                out.append(contentsOf: reversed.reversed())
                return
            default:
                out.append(contentsOf: reversed.reversed())
                return
            }
        }
        out.append(contentsOf: reversed.reversed())
    }

    // MARK: - Inline depth bounding (prevents SwiftUI Text stack overflow)

    private static func boundInlineDepth(_ blocks: [Block], limit: Int) -> [Block] {
        var out: [Block] = []
        out.reserveCapacity(blocks.count)
        for block in blocks {
            switch block {
            case .paragraph(let inlines):
                if inlines.count <= limit {
                    out.append(.paragraph(inlines))
                } else {
                    let merged = coalesceTextAndSoftBreaks(inlines)
                    if merged.count <= limit {
                        out.append(.paragraph(merged))
                    } else {
                        for chunk in splitInlines(merged, limit: limit) {
                            out.append(.paragraph(chunk))
                        }
                    }
                }
            case .heading(let level, let inlines):
                out.append(.heading(level: level, capInlineCount(inlines, limit: limit)))
            case .blockquote(let children):
                out.append(.blockquote(boundInlineDepth(children, limit: limit)))
            case .bulletedList(let isTight, let items):
                out.append(.bulletedList(isTight: isTight, items.map { boundInlineDepth($0, limit: limit) }))
            case .numberedList(let isTight, let start, let items):
                out.append(.numberedList(isTight: isTight, start: start, items.map { boundInlineDepth($0, limit: limit) }))
            case .taskList(let isTight, let items):
                out.append(.taskList(isTight: isTight, items.map { ($0.isCompleted, boundInlineDepth($0.1, limit: limit)) }))
            case .table(let alignments, let header, let rows):
                let boundedHeader = header.map { capInlineCount($0, limit: limit) }
                let boundedRows = rows.map { row in row.map { capInlineCount($0, limit: limit) } }
                out.append(.table(alignments: alignments, header: boundedHeader, rows: boundedRows))
            case .codeBlock, .thematicBreak:
                out.append(block)
            }
        }
        return out
    }

    /// Collapses adjacent `.text` nodes and `.softBreak`s between `.text` nodes
    /// into single `.text` spans (matching MarkdownUI's default `SoftBreak.Mode.space`),
    /// turning multi-hundred-line plain paragraphs into a single `InlineNode`.
    private static func coalesceTextAndSoftBreaks(_ inlines: [Inline]) -> [Inline] {
        var out: [Inline] = []
        out.reserveCapacity(inlines.count)
        var pendingText: String?

        func flushText() {
            if let t = pendingText {
                out.append(.text(t))
                pendingText = nil
            }
        }

        for node in inlines {
            switch node {
            case .text(let s):
                if var cur = pendingText {
                    cur.append(s)
                    pendingText = cur
                } else {
                    pendingText = s
                }
            case .softBreak:
                if var cur = pendingText {
                    cur.append(" ")
                    pendingText = cur
                } else {
                    pendingText = " "
                }
            default:
                flushText()
                out.append(node)
            }
        }
        flushText()
        return out
    }

    /// Splits an oversized inline list into chunks of at most `limit` nodes,
    /// preferring natural line/soft breaks and keeping inline glyph images
    /// attached to the node that follows them.
    private static func splitInlines(_ inlines: [Inline], limit: Int) -> [[Inline]] {
        guard inlines.count > limit else { return [inlines] }
        var chunks: [[Inline]] = []
        var start = 0
        let count = inlines.count
        while start < count {
            let maxEnd = min(start + limit, count)
            if maxEnd == count {
                chunks.append(Array(inlines[start..<count]))
                break
            }
            var cut = maxEnd
            let minBreak = start + max(1, limit / 2)
            var foundBreak = false
            for idx in stride(from: maxEnd - 1, through: minBreak, by: -1) {
                switch inlines[idx] {
                case .lineBreak, .softBreak:
                    cut = idx
                    foundBreak = true
                default:
                    break
                }
                if foundBreak { break }
            }
            if foundBreak {
                if cut > start {
                    chunks.append(Array(inlines[start..<cut]))
                }
                start = cut + 1
            } else {
                // Avoid stranding an inline favicon/math glyph at the end of a chunk.
                if cut > start + 1, case .image(let src, _) = inlines[cut - 1], isInlineGlyph(src) {
                    cut -= 1
                }
                chunks.append(Array(inlines[start..<cut]))
                start = cut
            }
        }
        return chunks
    }

    /// For single-inline containers (headings, table cells) that cannot split into
    /// multiple blocks: preserves up to `limit - 1` rich nodes and folds the rest
    /// into one trailing plain `.text` node so no characters are lost.
    private static func capInlineCount(_ inlines: [Inline], limit: Int) -> [Inline] {
        guard inlines.count > limit else { return inlines }
        let merged = coalesceTextAndSoftBreaks(inlines)
        guard merged.count > limit else { return merged }
        let keep = max(1, limit - 1)
        var head = Array(merged.prefix(keep))
        let tailText = plainText(of: merged.dropFirst(keep))
        if !tailText.isEmpty {
            head.append(.text(tailText))
        }
        return head
    }

    private static func plainText<S: Sequence>(of inlines: S) -> String where S.Element == Inline {
        var out = ""
        for node in inlines {
            switch node {
            case .text(let s), .code(let s):
                out.append(s)
            case .softBreak:
                out.append(" ")
            case .lineBreak:
                out.append("\n")
            case .emphasis(let children), .strong(let children), .strikethrough(let children), .link(_, let children):
                out.append(plainText(of: children))
            case .image(_, let alt):
                if !alt.isEmpty { out.append(alt) }
            }
        }
        return out
    }

    // MARK: - MarkdownUI DSL reconstruction

    private static func buildContent(_ blocks: [Block]) -> MarkdownContent {
        MarkdownContent {
            for block in blocks {
                buildBlock(block)
            }
        }
    }

    @MarkdownContentBuilder
    private static func buildBlock(_ block: Block) -> MarkdownContent {
        switch block {
        case .paragraph(let inlines):
            Paragraph { buildInlines(inlines) }
        case .heading(let level, let inlines):
            Heading(Heading.Level(rawValue: level) ?? .level1) { buildInlines(inlines) }
        case .blockquote(let children):
            Blockquote { buildContent(children) }
        case .bulletedList(let isTight, let items):
            BulletedList(tight: isTight) {
                for item in items {
                    ListItem { buildContent(item) }
                }
            }
        case .numberedList(let isTight, let start, let items):
            NumberedList(tight: isTight, start: start) {
                for item in items {
                    ListItem { buildContent(item) }
                }
            }
        case .taskList(let isTight, let items):
            TaskList(tight: isTight) {
                for item in items {
                    TaskListItem(isCompleted: item.isCompleted) { buildContent(item.1) }
                }
            }
        case .codeBlock(let language, let content):
            CodeBlock(language: language, content: content)
        case .table(let alignments, let header, let rows):
            TextTable(rows) {
                for col in 0..<header.count {
                    TextTableColumn(
                        alignment: alignments[col],
                        title: { buildInlines(header[col]) },
                        content: { row in buildInlines(row[col]) }
                    )
                }
            }
        case .thematicBreak:
            ThematicBreak()
        }
    }

    @InlineContentBuilder
    private static func buildInlines(_ inlines: [Inline]) -> InlineContent {
        for inline in inlines {
            buildInline(inline)
        }
    }

    @InlineContentBuilder
    private static func buildInline(_ inline: Inline) -> InlineContent {
        switch inline {
        case .text(let s):
            s
        case .softBreak:
            SoftBreak()
        case .lineBreak:
            LineBreak()
        case .code(let s):
            Code(s)
        case .emphasis(let children):
            Emphasis { buildInlines(children) }
        case .strong(let children):
            Strong { buildInlines(children) }
        case .strikethrough(let children):
            Strikethrough { buildInlines(children) }
        case .link(let destination, let children):
            if let url = makeURL(destination) {
                InlineLink(destination: url) { buildInlines(children) }
            } else {
                buildInlines(children)
            }
        case .image(let source, let alt):
            if let url = makeURL(source) {
                if alt.isEmpty {
                    InlineImage(source: url)
                } else {
                    InlineImage(alt, source: url)
                }
            } else if !alt.isEmpty {
                alt
            }
        }
    }

    private static func makeURL(_ raw: String) -> URL? {
        guard !raw.isEmpty else { return nil }
        return URL(string: raw)
            ?? raw.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed).flatMap(URL.init(string:))
    }
}
