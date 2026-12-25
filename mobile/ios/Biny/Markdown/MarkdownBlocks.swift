// Markdown rendering tuned for streaming: the text is split into top-level
// blocks (paragraphs, fences, lists) and each block is its own view, so a
// delta only re-lays-out the last block instead of the whole message.

import Highlightr
import MarkdownUI
import SwiftUI

struct MarkdownBlock: Identifiable, Equatable {
    enum Kind: Equatable {
        case prose
        case code
        /// `$$…$$` or `\[…\]`; the text is the LaTeX.
        case math
        /// `> [!NOTE]`…; the text is the quote's body.
        case alert(String)
        /// `<details>`; the text is what it folds.
        case details(summary: String)
        /// The footnotes, as a markdown ordered list.
        case footnotes
    }

    let id: Int
    let text: String
    let kind: Kind
    var isCode: Bool { kind == .code }
    /// Of a table built a few rows at a time (RowSlices), how many are there.
    var rows: Int?
}

enum MarkdownSplitter {
    static func isFence(_ line: Substring) -> Bool {
        let t = line.drop(while: { $0 == " " })
        return t.hasPrefix("```") || t.hasPrefix("~~~")
    }

    nonisolated(unsafe) private static let alertHead = /^ {0,3}> ?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(.*)$/.ignoresCase()
    nonisolated(unsafe) private static let listItem = /^ {0,3}([-*+]|\d{1,9}[.)])[ \t]/
    nonisolated(unsafe) private static let summary = /(?is)<summary[^>]*>(.*?)<\/summary>/
    nonisolated(unsafe) private static let detailsTag = /(?i)<\/?details[^>]*>/

    /// Split on blank lines outside fenced code. Fences stay intact even
    /// while the closing ``` has not streamed in yet; so do `$$` math and
    /// `<details>`, which may hold blank lines. A list's indented
    /// continuation after a blank line stays with its list.
    static func split(_ raw: String) -> [MarkdownBlock] {
        // Windows line ends as "\n" first: Swift reads "\r\n" as one
        // Character, so the split below never saw them, and a reply that
        // opened with a fence became one empty code block (Discord: Taichi94).
        let (text, notes) = Footnotes.extract(UserCode.lf(raw))
        let definitions = LinkDefinitions.collect(text)
        var blocks: [MarkdownBlock] = []
        var current: [Substring] = []
        enum Mode { case prose, fence(Substring), math(String), details(Int) }
        var mode = Mode.prose

        func add(_ kind: MarkdownBlock.Kind, _ body: String) {
            blocks.append(MarkdownBlock(id: blocks.count, text: body, kind: kind))
        }
        /// The block's text with the link definitions it may need.
        func linked(_ body: String) -> String {
            guard !definitions.isEmpty, body.contains("]") else { return body }
            return body + "\n\n" + definitions.joined(separator: "\n")
        }
        // The last prose block's text before `linked` appended definitions,
        // so a merged continuation lands above them, inside the list.
        var lastProse = ""
        func flushProse() {
            defer { current = [] }
            let joined = current.joined(separator: "\n").trimmingCharacters(in: .newlines)
            guard !joined.isEmpty else { return }
            let lines = joined.split(separator: "\n", omittingEmptySubsequences: false)
            if lines.allSatisfy({ LinkDefinitions.isDefinition($0) }) { return }
            if let head = lines.first?.wholeMatch(of: alertHead) {
                let inline = head.output.2.trimmingCharacters(in: .whitespaces)
                let rest = lines.dropFirst().map { l -> Substring in
                    let t = l.drop(while: { $0 == " " })
                    guard t.hasPrefix(">") else { return l }
                    let rest = t.dropFirst()
                    return rest.hasPrefix(" ") ? rest.dropFirst() : rest
                }
                let body = ((inline.isEmpty ? [] : [Substring(inline)]) + rest).joined(separator: "\n")
                add(.alert(head.output.1.uppercased()), linked(body))
                return
            }
            // An indented paragraph after a blank line, under a list, is
            // that list item's next paragraph (cmark would read it as an
            // indented code block if it stood alone).
            if let first = lines.first, first.hasPrefix("  ") || first.hasPrefix("\t"),
               let last = blocks.last, last.kind == .prose,
               last.text.split(separator: "\n").contains(where: { $0.firstMatch(of: listItem) != nil }) {
                lastProse += "\n\n" + joined
                blocks[blocks.count - 1] = MarkdownBlock(id: last.id, text: linked(lastProse), kind: .prose)
                return
            }
            lastProse = joined
            add(.prose, linked(joined))
        }
        func flushCode() {
            let joined = current.joined(separator: "\n").trimmingCharacters(in: .newlines)
            current = []
            if !joined.isEmpty { add(.code, joined) }
        }
        func flushMath() {
            var latex = current.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            current = []
            for (open, close) in [("$$", "$$"), ("\\[", "\\]")] where latex.hasPrefix(open) {
                latex.removeFirst(open.count)
                if latex.hasSuffix(close) { latex.removeLast(close.count) }
                break
            }
            add(.math, latex.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        func flushDetails() {
            var joined = current.joined(separator: "\n")
            current = []
            var title = ""
            if let m = joined.firstMatch(of: summary) {
                title = String(m.output.1).trimmingCharacters(in: .whitespacesAndNewlines)
                joined.removeSubrange(m.range)
            }
            joined = joined.replacing(detailsTag, with: "")
            add(.details(summary: InlineHTML.rewrite(title)), linked(joined.trimmingCharacters(in: .whitespacesAndNewlines)))
        }
        func detailsDepth(_ line: Substring) -> Int {
            line.matches(of: detailsTag).reduce(0) { $0 + ($1.output.hasPrefix("</") ? -1 : 1) }
        }

        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: { $0 == " " })
            switch mode {
            case .fence(let marker):
                current.append(line)
                if trimmed.hasPrefix(marker) && trimmed.count >= 3 && trimmed.dropFirst(3).allSatisfy({ $0 == " " || $0 == "`" || $0 == "~" }) && current.count > 1 {
                    mode = .prose
                    flushCode()
                }
                continue
            case .math(let close):
                current.append(line)
                if trimmed.trimmingCharacters(in: .whitespaces).hasSuffix(close) {
                    mode = .prose
                    flushMath()
                }
                continue
            case .details(let depth):
                current.append(line)
                let d = depth + detailsDepth(line)
                if d <= 0 { mode = .prose; flushDetails() } else { mode = .details(d) }
                continue
            case .prose:
                break
            }
            if isFence(line) {
                flushProse()
                mode = .fence(trimmed.prefix(3))
                current.append(line)
                continue
            }
            let bare = trimmed.trimmingCharacters(in: .whitespaces)
            if bare.hasPrefix("$$") || TeXProse.opensBracketMath(bare) {
                let close = bare.hasPrefix("$$") ? "$$" : "\\]"
                flushProse()
                current.append(line)
                if bare.count >= 4, bare.dropFirst(2).hasSuffix(close) { flushMath() } else { mode = .math(close) }
                continue
            }
            if trimmed.lowercased().hasPrefix("<details") {
                flushProse()
                current.append(line)
                let d = detailsDepth(line)
                if d <= 0 { flushDetails() } else { mode = .details(d) }
                continue
            }
            if bare.isEmpty {
                flushProse()
            } else {
                current.append(line)
            }
        }
        switch mode {
        case .prose: flushProse()
        case .fence: flushCode()
        case .math: flushMath()
        case .details: flushDetails()
        }
        if !notes.isEmpty { add(.footnotes, notes) }
        return blocks
    }

    /// Incremental streaming split: freezes finalized top-level blocks (leaving
    /// the last 2 blocks unfrozen so indented list continuations and open fences
    /// stay exact) and only re-splits the small tail when a delta appends to the
    /// same reply without footnotes, link definitions, or CRLF.
    private struct StreamState {
        let prefix: String
        let prefixUTF8Count: Int
        let safeBlocks: [MarkdownBlock]
    }
    nonisolated(unsafe) private static var lastStream: StreamState?

    static func splitStreaming(_ raw: String) -> [MarkdownBlock] {
        guard raw.utf8.count >= 512 else {
            lastStream = nil
            return split(raw)
        }
        if let prev = lastStream,
           raw.utf8.count >= prev.prefixUTF8Count,
           raw.utf8.prefix(prev.prefixUTF8Count).elementsEqual(prev.prefix.utf8) {
            let tailStart = raw.utf8.index(raw.utf8.startIndex, offsetBy: prev.prefixUTF8Count)
            let tail = String(raw[tailStart...])
            if !tail.utf8.contains(0x0D) && !tail.contains("[^") && !tail.contains("]:") {
                let tailBlocks = split(tail)
                let offset = prev.safeBlocks.count
                var merged = prev.safeBlocks
                merged.reserveCapacity(offset + tailBlocks.count)
                for b in tailBlocks {
                    merged.append(MarkdownBlock(id: offset + b.id, text: b.text, kind: b.kind))
                }
                if tailBlocks.count >= 4 {
                    if let cut = findSafeCutIndex(raw, from: tailStart), cut > tailStart {
                        let prefix = String(raw[..<cut])
                        lastStream = StreamState(prefix: prefix, prefixUTF8Count: prefix.utf8.count, safeBlocks: split(prefix))
                    }
                }
                return merged
            }
            lastStream = nil
            return split(raw)
        }
        guard !raw.utf8.contains(0x0D), !raw.contains("[^"), !raw.contains("]:") else {
            lastStream = nil
            return split(raw)
        }
        let full = split(raw)
        if let cut = findSafeCutIndex(raw, from: raw.startIndex), cut > raw.startIndex {
            let prefix = String(raw[..<cut])
            lastStream = StreamState(prefix: prefix, prefixUTF8Count: prefix.utf8.count, safeBlocks: split(prefix))
        } else {
            lastStream = nil
        }
        return full
    }

    private static func findSafeCutIndex(_ text: String, from start: String.Index) -> String.Index? {
        enum Mode { case prose, fence(Substring), math(String), details(Int) }
        var mode = Mode.prose
        var cuts: [String.Index] = []
        var pos = start
        let end = text.endIndex
        while pos < end {
            let nl = text[pos...].firstIndex(of: "\n")
            let lineEnd = nl ?? end
            let line = text[pos..<lineEnd]
            let trimmed = line.drop(while: { $0 == " " })
            switch mode {
            case .fence(let marker):
                if trimmed.hasPrefix(marker) && trimmed.count >= 3 && trimmed.dropFirst(3).allSatisfy({ $0 == " " || $0 == "`" || $0 == "~" }) {
                    mode = .prose
                }
            case .math(let close):
                if trimmed.trimmingCharacters(in: .whitespaces).hasSuffix(close) { mode = .prose }
            case .details(let depth):
                let d = depth + line.matches(of: detailsTag).reduce(0) { $0 + ($1.output.hasPrefix("</") ? -1 : 1) }
                mode = d <= 0 ? .prose : .details(d)
            case .prose:
                let bare = trimmed.trimmingCharacters(in: .whitespaces)
                if isFence(line) {
                    mode = .fence(trimmed.prefix(3))
                } else if bare.hasPrefix("$$") || TeXProse.opensBracketMath(bare) {
                    let close = bare.hasPrefix("$$") ? "$$" : "\\]"
                    if !(bare.count >= 4 && bare.dropFirst(2).hasSuffix(close)) { mode = .math(close) }
                } else if trimmed.lowercased().hasPrefix("<details") {
                    let d = line.matches(of: detailsTag).reduce(0) { $0 + ($1.output.hasPrefix("</") ? -1 : 1) }
                    if d > 0 { mode = .details(d) }
                } else if bare.isEmpty, let nl {
                    let nextStart = text.index(after: nl)
                    if nextStart < end {
                        let ch = text[nextStart]
                        if ch != " " && ch != "\t" && ch != "\n" { cuts.append(nextStart) }
                    }
                }
            }
            pos = nl.map { text.index(after: $0) } ?? end
        }
        return cuts.count >= 3 ? cuts[cuts.count - 3] : nil
    }
}

/// CommonMark refuses to close a `**` run whose inner edge is punctuation
/// and whose outer neighbour is a letter — the shape of most CJK sentences:
/// `**…下注。**这是` renders with literal asterisks. The desktop re-emphasizes
/// the leftovers after parsing (cjkStrongFallback.ts); MarkdownUI gives no
/// hook there, so before parsing the edge punctuation steps outside the
/// markers, which makes the run flank legally. Code spans are left alone.
enum CJKStrong {
    /// Single-pass UTF-8 byte scanner equivalent to `/\*\*([^\n*`]+?)\*\*/` over
    /// even backtick segments. Scans raw ASCII bytes (`0x60`, `0x2A`, `0x0A` never
    /// occur inside multi-byte UTF-8 sequences) to bypass per-character ICU grapheme
    /// segmentation, and returns `text` untouched with zero allocations when no
    /// flanking punctuation needs adjustment.
    static func rescue(_ text: String) -> String {
        let utf8 = text.utf8
        guard utf8.count >= 5 else { return text }
        let end = utf8.endIndex
        var out: String?
        var emitCursor = utf8.startIndex
        var inCode = false
        var segStart = utf8.startIndex
        var i = utf8.startIndex

        while i < end {
            let b = utf8[i]
            if b == 0x60 { // '`'
                inCode.toggle()
                i = utf8.index(after: i)
                if !inCode { segStart = i }
                continue
            }
            if !inCode && b == 0x2A { // '*'
                let n1 = utf8.index(after: i)
                if n1 < end && utf8[n1] == 0x2A {
                    let openStart = i
                    let innerStart = utf8.index(after: n1)
                    var j = innerStart
                    var closed = false
                    while j < end {
                        let bj = utf8[j]
                        if bj == 0x0A || bj == 0x60 { // '\n' or '`'
                            i = j
                            break
                        }
                        if bj == 0x2A { // '*'
                            let j1 = utf8.index(after: j)
                            if j > innerStart && j1 < end && utf8[j1] == 0x2A {
                                closed = true
                                let closeEnd = utf8.index(after: j1)
                                var inner = text[innerStart..<j]
                                if let f = inner.first, let l = inner.last, !f.isWhitespace, !l.isWhitespace {
                                    let before: Character? = openStart > segStart ? text[text.index(before: openStart)] : nil
                                    let after: Character? = (closeEnd < end && utf8[closeEnd] != 0x60) ? text[closeEnd] : nil
                                    var lead = Substring("")
                                    var trail = Substring("")
                                    var movedImage = false
                                    if isPunct(inner.last), isLetter(after) {
                                        var cut = inner.endIndex
                                        var movedPunct = false
                                        while cut > inner.startIndex {
                                            let prev = inner.index(before: cut)
                                            let ch = inner[prev]
                                            guard isPunct(ch) else { break }
                                            if ch == ")", let span = markdownSpanEnding(at: cut, in: inner) {
                                                if movedPunct {
                                                    // Already stepped past trailing punctuation (e.g. `，` after `![math](...)`).
                                                    // Closing `**` sits between `)` and `，`, which is valid right-flanking.
                                                    break
                                                }
                                                if span.isImage {
                                                    // Move the whole `![...](...)` image (plus preceding spaces) outside `**`
                                                    // instead of splitting inside its URL.
                                                    cut = span.start
                                                    while cut > inner.startIndex {
                                                        let sp = inner.index(before: cut)
                                                        if inner[sp] == " " || inner[sp] == "\t" { cut = sp } else { break }
                                                    }
                                                    movedImage = true
                                                }
                                                break
                                            }
                                            cut = prev
                                            movedPunct = true
                                        }
                                        if cut < inner.endIndex {
                                            trail = inner[cut...]
                                            inner = inner[..<cut]
                                        }
                                    }
                                    if !inner.isEmpty, isPunct(inner.first), isLetter(before) {
                                        var cut = inner.startIndex
                                        var movedPunct = false
                                        while cut < inner.endIndex {
                                            let ch = inner[cut]
                                            guard isPunct(ch) else { break }
                                            if (ch == "!" || ch == "["), let span = markdownSpanStarting(at: cut, in: inner) {
                                                if movedPunct {
                                                    break
                                                }
                                                if span.isImage {
                                                    cut = span.end
                                                    while cut < inner.endIndex, inner[cut] == " " || inner[cut] == "\t" {
                                                        cut = inner.index(after: cut)
                                                    }
                                                    movedImage = true
                                                }
                                                break
                                            }
                                            cut = inner.index(after: cut)
                                            movedPunct = true
                                        }
                                        if cut > inner.startIndex {
                                            lead = inner[..<cut]
                                            inner = inner[cut...]
                                        }
                                    }
                                    if (!lead.isEmpty || !trail.isEmpty) {
                                        if !inner.isEmpty,
                                           inner.first?.isWhitespace == false, inner.last?.isWhitespace == false {
                                            if out == nil {
                                                var buf = ""
                                                buf.reserveCapacity(utf8.count)
                                                out = buf
                                            }
                                            out!.append(contentsOf: text[emitCursor..<openStart])
                                            out!.append(contentsOf: lead)
                                            out!.append("**")
                                            out!.append(contentsOf: inner)
                                            out!.append("**")
                                            out!.append(contentsOf: trail)
                                            emitCursor = closeEnd
                                        } else if inner.isEmpty, movedImage {
                                            // Bold span contained only inline image(s) (e.g. `**$H$**这样`):
                                            // drop the non-flanking `**` so the image renders instead of literal `**`.
                                            if out == nil {
                                                var buf = ""
                                                buf.reserveCapacity(utf8.count)
                                                out = buf
                                            }
                                            out!.append(contentsOf: text[emitCursor..<openStart])
                                            out!.append(contentsOf: lead)
                                            out!.append(contentsOf: trail)
                                            emitCursor = closeEnd
                                        }
                                    }
                                }
                                i = closeEnd
                            } else if j == innerStart {
                                i = n1
                            } else {
                                i = j1
                            }
                            break
                        }
                        j = utf8.index(after: j)
                    }
                    if !closed && j >= end { break }
                    continue
                }
            }
            i = utf8.index(after: i)
        }

        guard var result = out else { return text }
        result.append(contentsOf: text[emitCursor...])
        return result
    }

    private static func isPunct(_ c: Character?) -> Bool { c.map { $0.isPunctuation || $0.isSymbol } ?? false }
    private static func isLetter(_ c: Character?) -> Bool { c.map { !$0.isWhitespace && !isPunct($0) } ?? false }

    /// Matches a Markdown inline image `![alt](url)` or link `[label](url)` ending
    /// at `end` inside `s`, respecting balanced parentheses inside the URL.
    private static func markdownSpanEnding(at end: String.Index, in s: Substring) -> (start: String.Index, isImage: Bool)? {
        guard end > s.startIndex else { return nil }
        var p = s.index(before: end)
        guard s[p] == ")" else { return nil }
        var depth = 1
        while p > s.startIndex && depth > 0 {
            p = s.index(before: p)
            let c = s[p]
            if c == "\n" { return nil }
            if c == ")" { depth += 1 } else if c == "(" { depth -= 1 }
        }
        guard depth == 0, p > s.startIndex else { return nil }
        var b = s.index(before: p)
        guard s[b] == "]" else { return nil }
        while b > s.startIndex {
            b = s.index(before: b)
            let c = s[b]
            if c == "\n" || c == "]" { return nil }
            if c == "[" {
                if b > s.startIndex {
                    let before = s.index(before: b)
                    if s[before] == "!" { return (before, true) }
                }
                return (b, false)
            }
        }
        return nil
    }

    /// Matches a Markdown inline image `![alt](url)` or link `[label](url)` starting
    /// at `start` inside `s`, respecting balanced parentheses inside the URL.
    private static func markdownSpanStarting(at start: String.Index, in s: Substring) -> (end: String.Index, isImage: Bool)? {
        guard start < s.endIndex else { return nil }
        let isImage: Bool
        let bracket: String.Index
        if s[start] == "!" {
            let next = s.index(after: start)
            guard next < s.endIndex, s[next] == "[" else { return nil }
            isImage = true
            bracket = next
        } else if s[start] == "[" {
            isImage = false
            bracket = start
        } else {
            return nil
        }
        var p = s.index(after: bracket)
        while p < s.endIndex {
            let c = s[p]
            if c == "\n" || c == "[" { return nil }
            if c == "]" { break }
            p = s.index(after: p)
        }
        guard p < s.endIndex, s[p] == "]" else { return nil }
        let openParen = s.index(after: p)
        guard openParen < s.endIndex, s[openParen] == "(" else { return nil }
        var depth = 1
        var q = s.index(after: openParen)
        while q < s.endIndex && depth > 0 {
            let c = s[q]
            if c == "\n" { return nil }
            if c == "(" { depth += 1 } else if c == ")" { depth -= 1 }
            q = s.index(after: q)
        }
        guard depth == 0 else { return nil }
        return (q, isImage)
    }
}

/// Parsed markdown, kept between renders. A long conversation realizes
/// its rows again every time they scroll back into view, and each row used
/// to split its text, rewrite it (CJK emphasis, link favicons) and run
/// cmark over every block on the main thread before it could draw: on a
/// thread of a few hundred long replies that was most of a frame per row,
/// and scrolling stuttered (biny-releases#148). A cached parse is also the
/// same value on every render, so MarkdownUI's own views compare equal and
/// skip their bodies instead of rebuilding the block tree.
@MainActor
enum MarkdownCache {
    private final class Blocks { let value: [MarkdownBlock]; init(_ v: [MarkdownBlock]) { value = v } }
    private final class Content { let value: MarkdownContent; init(_ v: MarkdownContent) { value = v } }
    private static let blocks: NSCache<NSString, Blocks> = { let c = NSCache<NSString, Blocks>(); c.countLimit = 400; return c }()
    private static let contents: NSCache<NSString, Content> = { let c = NSCache<NSString, Content>(); c.countLimit = 3000; return c }()

    /// The top-level blocks of `text`. A streaming text changes on every
    /// tick, so it is split afresh and never stored.
    static func blocks(_ text: String, streaming: Bool) -> [MarkdownBlock] {
        if streaming { return MarkdownSplitter.splitStreaming(text) }
        let key = text as NSString
        if let hit = blocks.object(forKey: key) { return hit.value }
        let value = MarkdownSplitter.split(text)
        blocks.setObject(Blocks(value), forKey: key)
        return value
    }

    private static let links: NSCache<NSString, NSNumber> = { let c = NSCache<NSString, NSNumber>(); c.countLimit = 3000; return c }()

    /// Whether a prose block has a link in it: a written one, a URL, or code
    /// that is an address (CodeURL).
    static func hasLink(_ block: String) -> Bool {
        let key = block as NSString
        if let hit = links.object(forKey: key) { return hit.boolValue }
        let value = block.contains("://") || block.contains("](") || block.contains("<mailto:")
            || (block.contains("`") && CodeURL.linkCode(block) != block)
        links.setObject(NSNumber(value: value), forKey: key)
        return value
    }

    /// A prose block's text as the parser gets it.
    static func rewritten(_ block: String) -> String {
        WebLinks.decorate(CodeURL.linkCode(CJKStrong.rescue(WinPaths.protect(InlineHTML.rewrite(block)))))
    }

    /// One prose block, rewritten and parsed. `store: false` for the block
    /// still being streamed into, which will not be asked for again.
    static func content(_ block: String, store: Bool = true) -> MarkdownContent {
        let key = block as NSString
        if let hit = contents.object(forKey: key) { return hit.value }
        let value = MarkdownInlineImages.content(rewritten(block))
        if store { contents.setObject(Content(value), forKey: key) }
        return value
    }
}

struct MarkdownText: View, Equatable {
    let text: String
    var streaming = false
    // Settings → Text Size, or the phone's own (Design/TextSize.swift).
    @Environment(\.dynamicTypeSize) private var typeSize
    /// How many characters at the end of the block being written are still
    /// fading in (RevealMarkdown); none is plain.
    var tail: Double = 0
    /// Lets the text out a block and a character at a time (ProseFlow).
    var flow: ProseFlow?
    @Environment(\.longReplyRows) private var continued
    @Environment(\.rowSlices) private var slices

    // The text size comes in by the environment, which redraws it anyway.
    nonisolated static func == (a: Self, b: Self) -> Bool { a.text == b.text && a.streaming == b.streaming && a.tail == b.tail && a.flow === b.flow }

    var body: some View {
        // A reply of tens of thousands of characters shows its head here and
        // the rest in a sheet (LongText.swift).
        if !streaming, let head = LongText.head(text) {
            // Never a MarkdownText straight in a branch of its own body: iOS
            // 17 and 18 count a view's rows from its type alone, and a type
            // that holds itself with no container between recurses until the
            // stack runs out, at launch (TestFlight crashes in
            // _ConditionalContent._viewListCount, Discord: yaoqianxuL). The
            // VStack ends the count.
            VStack(alignment: .leading, spacing: 10) {
                if continued == text, let first = LongText.rows(text)?.first {
                    // The chat list shows the rest in rows after this one.
                    MarkdownText(text: first)
                } else {
                    MarkdownText(text: head)
                    LongTextNote(full: text, shown: head)
                }
            }
        } else {
            blocksView
        }
    }

    private var blocksView: some View {
        VStack(alignment: .leading, spacing: 10) {
            // One view for a row however it shows, so it keeps its state
            // from being written to written.
            ForEach(rows) { row in
                MarkdownBlockRow(block: row.shown, live: !row.written, tail: row.tail, prose: row.prose).equatable()
            }
        }
        .modifier(LoopbackOpensOnComputer())
    }

    private var rows: [ProseFlow.Row] {
        if let flow { return flow.rows }
        let all = MarkdownCache.blocks(text, streaming: streaming)
        // Built ahead of the page, a block at a time (RowsAhead).
        let blocks = slices?.head(all) ?? all
        return blocks.map {
            let live = streaming && $0.id == all.count - 1
            return ProseFlow.Row(block: $0, show: live ? .cut($0.text, tail: tail) : .done, written: !live)
        }
    }
}

/// One block of a reply. Equatable, so while a reply streams only the block
/// being written redraws: every block before it used to run its body and be
/// measured again on each tick (its LiveProse holds a closure, which SwiftUI
/// cannot compare), so a long reply took the whole main thread and typing in
/// the composer lagged behind (Discord: yaoqianxuL).
private struct MarkdownBlockRow: View, Equatable {
    let block: MarkdownBlock
    let live: Bool
    let tail: Double
    /// Drawn by us while it is written (ProseFlow).
    var prose: ProseLive?
    @Environment(\.dynamicTypeSize) private var typeSize

    // A live block follows its own text (ProseLive.version).
    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.prose === b.prose && a.live == b.live && a.tail == b.tail && (a.prose != nil || a.block == b.block)
    }

    var body: some View {
        switch block.kind {
        case .code:
            if !live, CodeBlockView.language(of: block.text) == "mermaid" {
                MermaidBlockView(source: block.text)
            } else {
                CodeBlockView(source: block.text, streaming: live)
            }
        case .math:
            MathBlockView(latex: block.text, streaming: live)
        case .alert(let kind):
            AlertBlockView(kind: kind, text: block.text, streaming: live)
        case .details(let summary):
            DetailsBlockView(summary: summary, text: block.text, streaming: live)
        case .footnotes:
            FootnotesView(text: block.text)
        case .prose:
            // Chat/LiveTranslate.swift: its translation under it or
            // in its place, in the chats that ask for it.
            let linked = MarkdownCache.hasLink(block.text)
            LiveProse(text: block.text, live: live) {
                if let prose {
                    ProseBlockView(live: prose)
                } else {
                    SwiftUI.Group {
                        if !live, tail == 0, let table = PlainTable.block(block.text, typeSize: typeSize) {
                            MarkdownTableBlockView(content: table.content, block: table, rows: block.rows).transition(.identity)
                        } else if !live, tail == 0, let prose = PlainProse.read(block.text, typeSize: typeSize) {
                            if linked {
                                PlainProseView(prose: prose).transition(.identity)
                            } else {
                                PlainProseView(prose: prose).modifier(SelectableOnceStill(waits: !prose.pages)).transition(.identity)
                            }
                        } else {
                            Markdown(MarkdownCache.content(block.text, store: !live))
                                .markdownTheme(.biny(typeSize))
                                .markdownImageProvider(BinyImageProvider(fontSize: typeSize.markdownBody))
                                .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: typeSize.markdownBody))
                                .modifier(StreamTail(tail: tail))
                                .transition(.identity)
                        }
                    }
                    // Per block, not on the stack: selection turns its
                    // host into one backing layer, and a long reply is
                    // taller than a layer can be (16384 px, ~5400 pt at
                    // 3x), so everything past that drew as blank.
                    .modifier(SelectableUnlessLinked(linked: linked))
                }
            }
        }
    }
}

extension MarkdownUI.Theme {
    @MainActor private static var binySized: [DynamicTypeSize: MarkdownUI.Theme] = [:]
    @MainActor private static var binyFullscreenTableSized: [DynamicTypeSize: MarkdownUI.Theme] = [:]
    @MainActor private static var binyTableCellHeaderSized: [DynamicTypeSize: MarkdownUI.Theme] = [:]
    @MainActor private static var binyTableCellBodySized: [DynamicTypeSize: MarkdownUI.Theme] = [:]

    /// A reply's look at this Text Size, its body drawn at
    /// `typeSize.markdownBody`: the size of the user's bubble (Font.body),
    /// up to 28 pt. The only way in, so every Markdown view takes its size
    /// from here; a theme given `markdownBody` as is was scaled again by
    /// MarkdownUI (DynamicTypeSize.markdownThemePoints).
    @MainActor static func biny(_ typeSize: DynamicTypeSize) -> MarkdownUI.Theme {
        if let theme = binySized[typeSize] { return theme }
        let body = typeSize.markdownBody
        let theme = binyTheme(typeSize.markdownThemePoints(body), bodySize: body)
        binySized[typeSize] = theme
        return theme
    }

    @MainActor private static func binyTheme(_ size: CGFloat, bodySize: CGFloat) -> MarkdownUI.Theme {
        let cellMathSize = round(bodySize * 15.0 / 17.0)
        return MarkdownUI.Theme()
        .text { FontSize(size) }
        // In the theme: a `.markdownTextStyle(\.code)` outside
        // `.markdownTheme` is overwritten by the theme's own, so code spans
        // never had their fill and CJK code read as prose.
        .code {
            FontFamilyVariant(.monospaced)
            FontSize(.em(0.9))
            BackgroundColor(Theme.Surface.inlineCode)
            CodeLinkLook()
        }
        // A cite that jumped here marks its passage in the paragraph.
        .paragraph { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).lineSpacing(3).citeMarkable { cfg.content.renderPlainText() }.sendRippleLeaf() }
        // Headings must also wrap vertically without truncating to a single
        // ellipsized line inside ScrollView/LazyVStack (Discord: watsonldac).
        .heading1 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.35)) }.markdownInlineImageProvider(BinyInlineImageProvider(fontSize: round(bodySize * 1.35))).padding(.top, 4).sendRippleLeaf() }
        .heading2 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.2)) }.markdownInlineImageProvider(BinyInlineImageProvider(fontSize: round(bodySize * 1.2))).padding(.top, 2).sendRippleLeaf() }
        .heading3 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.05)) }.markdownInlineImageProvider(BinyInlineImageProvider(fontSize: round(bodySize * 1.05))).sendRippleLeaf() }
        .heading4 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold) }.sendRippleLeaf() }
        .heading5 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold) }.sendRippleLeaf() }
        .heading6 { cfg in cfg.label.fixedSize(horizontal: false, vertical: true).markdownTextStyle { FontWeight(.semibold) }.sendRippleLeaf() }
        .link { ForegroundColor(Theme.accent) }
        .blockquote { cfg in
            cfg.label
                .padding(.leading, 12)
                // The text colour, faint: the separator grey is the grey of
                // the personal page and vanished on it.
                .overlay(alignment: .leading) { Rectangle().fill(Theme.Text.primary.opacity(0.22)).frame(width: 2) }
                .foregroundStyle(.secondary)
        }
        .listItem { cfg in cfg.label.markdownMargin(top: .em(0.25)) }
        .table { cfg in
            MarkdownTableBlockView(content: cfg.content, label: cfg.label)
        }
        .tableCell { cfg in
            cfg.label
                .markdownTextStyle {
                    FontSize(.em(15.0 / 17))
                    if cfg.row == 0 { FontWeight(.semibold) }
                }
                .markdownImageProvider(BinyImageProvider(fontSize: cellMathSize))
                .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: cellMathSize))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minWidth: 72, alignment: .leading)
        }
        .thematicBreak { Divider().padding(.vertical, 6) }
        // Indented code, and fences cmark finds inside lists and quotes,
        // which the splitter does not lift out: the same box as a fence.
        .codeBlock { cfg in
            CodeBlockView(source: "```\(cfg.language ?? "")\n\(cfg.content.hasSuffix("\n") ? String(cfg.content.dropLast()) : cfg.content)\n```")
                .markdownMargin(top: .em(0.4), bottom: .em(0.4))
        }
    }

    @MainActor static func binyFootnotes(_ typeSize: DynamicTypeSize) -> MarkdownUI.Theme {
        biny(typeSize)
        .text { FontSize(typeSize.markdownThemePoints(round(typeSize.markdownBody * 14 / 17))); ForegroundColor(Theme.Text.secondary) }
        .listItem { cfg in cfg.label.markdownMargin(top: .em(0.15)) }
    }

    /// Fallback theme for the fullscreen table viewer when a table cannot be
    /// decomposed into a sticky grid: keeps the table chrome without a nested
    /// expand button.
    @MainActor static func binyFullscreenTable(_ typeSize: DynamicTypeSize) -> MarkdownUI.Theme {
        if let theme = binyFullscreenTableSized[typeSize] { return theme }
        let theme = biny(typeSize)
            .table { cfg in
                cfg.label
                    .markdownTableBorderStyle(.init(.insideHorizontalBorders, color: Theme.Surface.separator))
                    .markdownTableBackgroundStyle(.clear)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous).strokeBorder(Theme.Surface.separator, lineWidth: 1))
            }
        binyFullscreenTableSized[typeSize] = theme
        return theme
    }

    /// Cell theme for the fullscreen sticky-header table grid.
    @MainActor static func binyTableCell(_ typeSize: DynamicTypeSize, isHeader: Bool) -> MarkdownUI.Theme {
        if isHeader, let theme = binyTableCellHeaderSized[typeSize] { return theme }
        if !isHeader, let theme = binyTableCellBodySized[typeSize] { return theme }
        let bodySize = typeSize.markdownThemePoints(round(typeSize.markdownBody * 15.0 / 17.0))
        let theme = MarkdownUI.Theme()
            .text {
                FontSize(bodySize)
                if isHeader { FontWeight(.semibold) }
            }
            .code {
                FontFamilyVariant(.monospaced)
                FontSize(.em(0.9))
                BackgroundColor(Theme.Surface.inlineCode)
                CodeLinkLook()
            }
            .paragraph { cfg in
                cfg.label
                    .fixedSize(horizontal: false, vertical: true)
                    .lineSpacing(2)
            }
            .link { ForegroundColor(Theme.accent) }
        if isHeader {
            binyTableCellHeaderSized[typeSize] = theme
        } else {
            binyTableCellBodySized[typeSize] = theme
        }
        return theme
    }
}

// MARK: - Code

struct CodeBlockView: View {
    let source: String
    var streaming = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var copied = false
    @State private var copiedAt: Date?
    @State private var copyTask: Task<Void, Never>?

    private var parsed: (lang: String, code: String) {
        var lines = source.split(separator: "\n", omittingEmptySubsequences: false)
        guard let first = lines.first else { return ("", "") }
        let lang = first.drop(while: { $0 == "`" || $0 == "~" || $0 == " " }).trimmingCharacters(in: .whitespaces)
        lines.removeFirst()
        if let last = lines.last, last.trimmingCharacters(in: .whitespaces).allSatisfy({ $0 == "`" || $0 == "~" }), !last.isEmpty { lines.removeLast() }
        return (String(lang), lines.joined(separator: "\n"))
    }

    var body: some View {
        let p = parsed
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(p.lang.isEmpty ? "code" : p.lang)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = p.code
                    Haptics.impact(.light)
                    copyTask?.cancel()
                    copiedAt = .now
                    withAnimation(Motion.pop) { copied = true }
                    copyTask = Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        guard !Task.isCancelled else { return }
                        withAnimation(Motion.enter) { copied = false }
                    }
                } label: {
                    HStack(spacing: 4) {
                        if copied {
                            Text("Copied")
                                .font(.caption.weight(.medium))
                                .transition(.opacity.combined(with: .scale(scale: 0.94)))
                        }
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.caption.weight(.semibold))
                            .contentTransition(.symbolEffect(.replace))
                            .frame(width: 18, height: 24)
                    }
                    .foregroundStyle(copied ? Motion.copiedTint(scheme) : Color.secondary)
                    .padding(.horizontal, 5)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressableStyle(scale: 0.92, dim: 0.75))
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            Theme.Surface.codeEdge.frame(height: 0.5)
            Group {
                if Self.wraps(p.code, language: p.lang) {
                    HighlightedCode(code: p.code, language: p.lang, streaming: streaming)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    ScrollsIfWide(least: WideBound.code(p.code, typeSize: typeSize)) {
                        // Its full height: in a horizontal ScrollView the text was
                        // proposed too little and lost its last line to "…".
                        HighlightedCode(code: p.code, language: p.lang, streaming: streaming)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(12)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .copySweep(triggeredAt: copiedAt)
        }
        .background(Theme.Surface.codeBlock)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous).strokeBorder(Theme.Surface.codeEdge, lineWidth: 1))
    }
}

/// Scrolls sideways only when wider than the column. A horizontal
/// ScrollView in a row of a chat's lazy stack could come back blank when
/// the row was laid out again: tables and code blocks showed empty while
/// the paragraphs round them read fine (yetone/alma-releases#953). Most
/// fit the column, and those are drawn as they are.
///
/// `least`, a width the content cannot be drawn narrower than, skips the
/// trial when it is wider than any window: ViewThatFits laid the content
/// out once to find it too wide and again inside the ScrollView, two view
/// trees for one block, ~10 ms of a wide reply's row on its way on screen.
struct ScrollsIfWide<Content: View>: View {
    var least: CGFloat = 0
    @ViewBuilder let content: Content

    var body: some View {
        if least > WideBound.widestWindow {
            ScrollView(.horizontal, showsIndicators: false) { content }
        } else {
            ViewThatFits(in: .horizontal) {
                content
                ScrollView(.horizontal, showsIndicators: false) { content }
            }
        }
    }
}

/// Lower bounds on how wide a block is drawn, from its text alone, for
/// ScrollsIfWide. Each errs narrow: what it cannot be sure of counts as
/// nothing, so a block it calls wider than the window always is.
@MainActor enum WideBound {
    /// The widest window the app has: no column is wider.
    static var widestWindow: CGFloat {
        let w = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).map(\.bounds.width).max() ?? 0
        return w > 0 ? w : .infinity
    }

    private static var advances: [CGFloat: CGFloat] = [:]
    /// One column of the monospaced system font at `size`.
    private static func monoAdvance(_ size: CGFloat) -> CGFloat {
        if let a = advances[size] { return a }
        let a = ("0" as NSString).size(withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: size, weight: .regular)]).width
        advances[size] = a
        return a
    }

    /// A code block: its longest line in printable ASCII columns of the
    /// code font (Font.code, callout monospaced), and the 12 pt padding
    /// either side. Tabs and anything outside ASCII count as nothing.
    static func code(_ code: String, typeSize: DynamicTypeSize) -> CGFloat {
        var longest = 0, columns = 0
        for u in code.utf8 {
            if u == 0x0A { longest = max(longest, columns); columns = 0 }
            else if u >= 0x20 && u < 0x7F { columns += 1 }
        }
        longest = max(longest, columns)
        guard longest > 0 else { return 0 }
        let size = UIFont.preferredFont(forTextStyle: .callout, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))).pointSize
        return CGFloat(longest) * monoAdvance(size) * 0.97 + 24
    }

    /// A table (as Markdown): each column at least its 72 pt cell, or its
    /// widest cell's text and the 12 pt padding either side. A cell with a
    /// link, an image, math or HTML counts as empty; a table with an escape
    /// (`\|` splits no cell) is not measured.
    static func table(_ markdown: String, typeSize: DynamicTypeSize) -> CGFloat {
        guard !markdown.contains("\\") else { return 0 }
        let size = round(typeSize.markdownBody * 15 / 17)
        let body = UIFont.systemFont(ofSize: size)
        let code = UIFont.monospacedSystemFont(ofSize: size * 0.9, weight: .regular)
        var widths: [CGFloat] = []
        var columns: Int?
        for line in markdown.split(separator: "\n") {
            var row = line.trimmingCharacters(in: .whitespaces)
            guard row.hasPrefix("|") else { continue }
            row.removeFirst()
            if row.hasSuffix("|") { row.removeLast() }
            let cells = row.split(separator: "|", omittingEmptySubsequences: false)
            if cells.allSatisfy({ $0.allSatisfy { "-: ".contains($0) } }) { continue }
            // The header row sets the columns; a body row's extra cells are dropped.
            let count = columns ?? cells.count
            columns = count
            for (i, raw) in cells.prefix(count).enumerated() {
                let cell = raw.trimmingCharacters(in: .whitespaces)
                var w: CGFloat = 0
                if !cell.contains(where: { "$<[!&".contains($0) }) {
                    for (j, piece) in cell.split(separator: "`", omittingEmptySubsequences: false).enumerated() {
                        let text = j % 2 == 1 ? String(piece) : String(piece.filter { !"*_~".contains($0) })
                        w += (text as NSString).size(withAttributes: [.font: j % 2 == 1 ? code : body]).width
                    }
                }
                let col = max(72, w.isFinite ? w * 0.95 + 24 : 0)
                if i < widths.count { widths[i] = max(widths[i], col) } else { widths.append(col) }
            }
        }
        return widths.reduce(0, +)
    }
}

extension CodeBlockView {
    /// Text blocks (```text, ```markdown) wrap to the box, as prose does,
    /// and so does any block with a line too long to scroll to. Unwrapped,
    /// a paragraph is one line, and a Text wider than a GPU texture (16384
    /// px, ~5400 pt at 3x; a 350-character CJK paragraph in the code font)
    /// draws nothing: the box kept its height and showed blank (Discord:
    /// Been).
    static func wraps(_ code: String, language: String) -> Bool {
        switch language.lowercased() {
        case "text", "txt", "plain", "plaintext", "markdown", "md", "mdx": return true
        default: break
        }
        var columns = 0
        for u in code.unicodeScalars {
            if u == "\n" { columns = 0; continue }
            // East Asian characters take two columns of a monospaced font.
            columns += u.value >= 0x1100 ? 2 : 1
            if columns > maxColumns { return true }
        }
        return false
    }

    /// ~2300 pt in the code font, well short of a texture's side.
    static let maxColumns = 240
}

struct HighlightedCode: View {
    let code: String
    let language: String
    let streaming: Bool
    @Environment(\.colorScheme) private var scheme
    /// The colours that arrived for `key`, kept in case the shared cache has
    /// let them go by the next render.
    @State private var done: (key: Int, text: AttributedString)?

    var body: some View {
        if streaming || code.utf8.count > 20_000 {
            Self.stack(Self.pieces(code).map { AttributedString($0) })
        } else {
            let dark = scheme == .dark
            let key = Highlighter.key(code, language: language, dark: dark)
            // Highlighting is JavaScript (highlight.js in a JSContext) and
            // took tens of milliseconds per block on the main thread, each
            // time a row scrolled back in. A block the cache does not have
            // shows plain for a frame and takes its colours from a background
            // queue; the glyphs are the same monospaced font either way, so
            // nothing moves when they land.
            let ready = done?.key == key ? done?.text : Highlighter.shared.cached(key)
            Self.stack(Self.pieces(ready ?? AttributedString(code), of: code))
                .task(id: ready == nil ? key : 0) {
                    guard ready == nil else { return }
                    let text = await Highlighter.shared.highlight(code, language: language, dark: dark)
                    if !Task.isCancelled { done = (key, text) }
                }
        }
    }

    /// A long block in several Texts, each well under a GPU texture's
    /// height (16384 px, ~5400 pt at 3x): as one Text, everything past
    /// that drew blank.
    private static func stack(_ pieces: [AttributedString]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(pieces.indices, id: \.self) { i in Text(pieces[i]).font(.code) }
        }
    }

    static let linesPerPiece = 80
    static let charactersPerPiece = 3000

    /// Where `code` breaks into pieces: after every `linesPerPiece`th line,
    /// or the first line end past `charactersPerPiece` (wrapped lines are
    /// tall). UTF-16 offsets of the newlines that end a piece.
    static func cuts(_ code: String) -> [Int] {
        var cuts: [Int] = []
        var lines = 0, since = 0, at = 0
        for u in code.utf16 {
            at += 1; since += 1
            guard u == 10 else { continue }
            lines += 1
            if lines >= linesPerPiece || since >= charactersPerPiece {
                cuts.append(at - 1)
                lines = 0; since = 0
            }
        }
        if let last = cuts.last, last == code.utf16.count - 1 { cuts.removeLast() }
        return cuts
    }

    static func pieces(_ code: String) -> [String] {
        let cuts = cuts(code)
        guard !cuts.isEmpty else { return [code] }
        let ns = code as NSString
        var out: [String] = [], from = 0
        for c in cuts { out.append(ns.substring(with: NSRange(location: from, length: c - from))); from = c + 1 }
        out.append(ns.substring(from: from))
        return out
    }

    /// `text` (the colours for `code`) cut where `code` is.
    static func pieces(_ text: AttributedString, of code: String) -> [AttributedString] {
        let cuts = cuts(code)
        guard !cuts.isEmpty, text.characters.count == code.count else { return [text] }
        let ns = code as NSString
        var out: [AttributedString] = []
        var from = text.startIndex, prev = 0
        for c in cuts {
            // Characters, not UTF-16: the two can differ (emoji, CJK ext).
            let n = (ns.substring(with: NSRange(location: prev, length: c - prev)) as String).count
            let end = text.characters.index(from, offsetBy: n)
            out.append(AttributedString(text[from..<end]))
            from = text.characters.index(after: end)
            prev = c + 1
        }
        out.append(AttributedString(text[from...]))
        return out
    }
}

/// highlight.js in two JSContexts, used only on `queue`: the contexts are
/// made there (evaluating the 1 MB script used to hold up the first frame
/// that showed code) and every run is serialized there. JavaScriptCore on
/// the main thread under SwiftUI's update stack also crashed in its
/// collector while that script loaded (EXC_BAD_ACCESS in
/// JSString::visitChildren, many times on the simulator); off it, the
/// main thread never enters JSC.
final class Highlighter: @unchecked Sendable {
    static let shared = Highlighter()
    private final class Entry { let text: AttributedString; init(_ t: AttributedString) { text = t } }
    private let cache: NSCache<NSNumber, Entry> = { let c = NSCache<NSNumber, Entry>(); c.countLimit = 1000; return c }()
    private static let queueKey = DispatchSpecificKey<Bool>()
    private let queue: DispatchQueue = {
        let q = DispatchQueue(label: "biny.highlighter", qos: .userInitiated)
        q.setSpecific(key: Highlighter.queueKey, value: true)
        return q
    }()
    // Touched only on `queue`.
    private var lightHL: Highlightr?
    private var darkHL: Highlightr?

    private init() {}

    /// The highlight.js language for a file, by its name; "" (plain) when
    /// there is none, since auto-detection is what crashed JSC (see `run`).
    static func language(forPath path: String) -> String {
        let name = (path as NSString).lastPathComponent
        switch name.lowercased() {
        case "dockerfile", "containerfile": return "dockerfile"
        case "makefile", "gnumakefile": return "makefile"
        default: break
        }
        switch (name as NSString).pathExtension.lowercased() {
        case "swift": return "swift"
        case "ts", "tsx", "mts", "cts": return "typescript"
        case "js", "jsx", "mjs", "cjs": return "javascript"
        case "py": return "python"
        case "rb": return "ruby"
        case "go": return "go"
        case "rs": return "rust"
        case "java": return "java"
        case "kt", "kts": return "kotlin"
        case "c", "h": return "c"
        case "cc", "cpp", "cxx", "hpp", "hh": return "cpp"
        case "m", "mm": return "objectivec"
        case "cs": return "csharp"
        case "php": return "php"
        case "sh", "zsh", "bash", "fish": return "bash"
        case "lua": return "lua"
        case "sql": return "sql"
        case "html", "htm", "xml", "svg", "plist", "vue", "svelte": return "xml"
        case "css": return "css"
        case "scss": return "scss"
        case "less": return "less"
        case "json", "jsonc": return "json"
        case "yaml", "yml": return "yaml"
        case "toml", "ini", "cfg": return "ini"
        case "md", "markdown", "mdx": return "markdown"
        case "dart": return "dart"
        case "scala": return "scala"
        case "ex", "exs": return "elixir"
        case "diff", "patch": return "diff"
        default: return ""
        }
    }

    private func engine(dark: Bool) -> Highlightr? {
        if dark {
            if darkHL == nil { darkHL = Highlightr(); darkHL?.setTheme(to: "atom-one-dark") }
            return darkHL
        }
        if lightHL == nil { lightHL = Highlightr(); lightHL?.setTheme(to: "xcode") }
        return lightHL
    }

    static func key(_ code: String, language: String, dark: Bool) -> Int {
        var h = Hasher()
        h.combine(code); h.combine(language); h.combine(dark)
        return h.finalize()
    }

    /// The colours for `key` if they are already known; never highlights.
    func cached(_ key: Int) -> AttributedString? {
        cache.object(forKey: NSNumber(value: key))?.text
    }

    /// The highlighted code, computed on the highlighter's queue without
    /// blocking the caller.
    func highlight(_ code: String, language: String, dark: Bool) async -> AttributedString {
        await withCheckedContinuation { c in
            queue.async { c.resume(returning: self.run(code, language: language, dark: dark)) }
        }
    }

    /// The highlighted code, waiting for the highlighter's queue.
    func attributed(_ code: String, language: String, dark isDark: Bool) -> AttributedString {
        if let c = cached(Self.key(code, language: language, dark: isDark)) { return c }
        if DispatchQueue.getSpecific(key: Self.queueKey) == true { return run(code, language: language, dark: isDark) }
        return queue.sync { run(code, language: language, dark: isDark) }
    }

    private func run(_ code: String, language: String, dark isDark: Bool) -> AttributedString {
        let key = Self.key(code, language: language, dark: isDark)
        if let c = cached(key) { return c }
        // An unlabeled block stays plain. hljs auto-detection runs every
        // grammar it ships, the heaviest JSC load we create, and it reliably
        // crashed JavaScriptCore on the simulator (rope resolution in
        // regExpCreate, then the DFG JIT thread) with a one-line `ls -la`.
        // Plain text has nothing to colour: it stays plain too, without
        // starting the engine for it.
        let lang = language.trimmingCharacters(in: .whitespaces)
        guard !lang.isEmpty, !Self.isPlain(lang) else {
            var plain = AttributedString(code)
            plain.font = .code
            cache.setObject(Entry(plain), forKey: NSNumber(value: key))
            return plain
        }
        // Fast path: pure-Swift O(N) NativeHighlighter (~50x-200x faster than
        // Highlightr's JSCore + WebKit HTML DOM parse, zero JSCore RSS).
        if let fast = NativeHighlighter.highlight(code, language: lang, dark: isDark) {
            cache.setObject(Entry(fast), forKey: NSNumber(value: key))
            return fast
        }
        guard let hl = engine(dark: isDark) else {
            var plain = AttributedString(code)
            plain.font = .code
            cache.setObject(Entry(plain), forKey: NSNumber(value: key))
            return plain
        }
        var ns = hl.highlight(code, as: lang) ?? NSAttributedString(string: code)
        if Self.isMarkdown(lang) { ns = Self.liftQuotes(ns, in: hl, dark: isDark) }
        var result = AttributedString(ns)
        result.font = .code
        cache.setObject(Entry(result), forKey: NSNumber(value: key))
        return result
    }

    private static func isPlain(_ lang: String) -> Bool {
        ["text", "txt", "plain", "plaintext"].contains(lang.lowercased())
    }

    private static func isMarkdown(_ lang: String?) -> Bool {
        guard let l = lang?.lowercased() else { return false }
        return l == "markdown" || l == "md" || l == "mdx"
    }

    nonisolated(unsafe) private static var quoteProbeCache: [Bool: (quote: UIColor, body: UIColor)?] = [:]

    /// Both bundled hljs themes paint `.hljs-quote` in their comment colour
    /// (atom-one-dark: #5c6370 italic on #282c34, ~2.3:1), so a ```markdown
    /// sample made of `> ` lines reads as a faded smudge (Discord report). A
    /// quote in a markdown sample is body text, not a comment: repaint the
    /// theme's quote colour with its base foreground. The colours are probed
    /// once per theme and cached.
    private static func liftQuotes(_ ns: NSAttributedString, in hl: Highlightr, dark: Bool) -> NSAttributedString {
        let pair: (quote: UIColor, body: UIColor)?
        if let cached = quoteProbeCache[dark] {
            pair = cached
        } else {
            func color(of sample: String, as lang: String?) -> UIColor? {
                guard let probe = hl.highlight(sample, as: lang), probe.length > 0 else { return nil }
                return probe.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor
            }
            if let q = color(of: "> q", as: "markdown"), let b = color(of: "x", as: "markdown"), q != b {
                pair = (q, b)
            } else {
                pair = nil
            }
            quoteProbeCache[dark] = pair
        }
        guard let (quote, body) = pair else { return ns }
        let out = NSMutableAttributedString(attributedString: ns)
        out.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: out.length)) { value, range, _ in
            if let c = value as? UIColor, c == quote {
                out.addAttribute(.foregroundColor, value: body, range: range)
            }
        }
        return out
    }
}

/// Markdown images go through the same tunnel-aware loader as attachments,
/// so `![](http://localhost:23001/api/gallery/...)` works from the phone.
/// Standalone inline math (e.g. `**$F(T)$**` or a math-only table cell) is
/// routed by MarkdownUI through `ImageProvider` instead of `InlineImageProvider`,
/// so handle `biny-math:` here too.
struct BinyImageProvider: ImageProvider {
    var fontSize: CGFloat = 17

    func makeImage(url: URL?) -> some View {
        BinyMarkdownImageView(url: url, fontSize: fontSize)
    }
}

private struct BinyMarkdownImageView: View {
    let url: URL?
    let fontSize: CGFloat

    nonisolated init(url: URL?, fontSize: CGFloat) {
        self.url = url
        self.fontSize = fontSize
    }

    var body: some View {
        if let url, let latex = MathImages.latex(from: url) {
            MathInlineBlockView(latex: latex, fontSize: fontSize)
        } else {
            RemoteImage(url: url?.absoluteString ?? "")
        }
    }
}
