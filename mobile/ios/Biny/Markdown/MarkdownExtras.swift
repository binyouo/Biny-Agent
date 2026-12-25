// What MarkdownUI (cmark-gfm without the footnote extension) leaves out,
// and what the blank-line block split breaks, brought back for chat:
// footnotes, reference links, GitHub alerts, <details>, the inline HTML
// models write (<kbd>, <sup>, <br>…), and LaTeX. The desktop gets these
// from streamdown; asked to show off its markdown, a model writes all of
// them, and the phone printed most of them as source (X: pancraslu89217).

import MarkdownUI
import SwiftMath
import SwiftUI
import UIKit

// MARK: - Whole-text passes

/// Footnotes: `[^id]` becomes a superscript number and the `[^id]: …`
/// lines move to a list at the end, numbered in order of first mention.
/// A reference with no definition (yet, while streaming) stays as written,
/// the way GitHub leaves it.
enum Footnotes {
    nonisolated(unsafe) private static let definition = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/
    nonisolated(unsafe) private static let reference = /\[\^([^\]\s]+)\](?!:)/

    /// The text with definitions taken out and references numbered, and
    /// the notes as a markdown ordered list ("" when there are none).
    static func extract(_ text: String) -> (text: String, notes: String) {
        guard text.contains("[^") else { return (text, "") }
        var defs: [(id: String, body: String)] = []
        var kept: [Substring] = []
        var inFence = false
        var lastWasDef = false
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if MarkdownSplitter.isFence(line) { inFence.toggle() }
            if !inFence, let m = line.wholeMatch(of: definition) {
                defs.append((String(m.output.1), String(m.output.2)))
                lastWasDef = true
                continue
            }
            // An indented line right under a definition continues it.
            if lastWasDef, !inFence, line.hasPrefix("  "), !line.trimmingCharacters(in: .whitespaces).isEmpty {
                defs[defs.count - 1].body += " " + line.trimmingCharacters(in: .whitespaces)
                continue
            }
            lastWasDef = false
            kept.append(line)
        }
        guard !defs.isEmpty else { return (text, "") }
        let known = Set(defs.map(\.id))
        var order: [String] = []
        var out: [String] = []
        inFence = false
        for line in kept {
            if MarkdownSplitter.isFence(line) { inFence.toggle() }
            guard !inFence, line.contains("[^") else { out.append(String(line)); continue }
            out.append(InlineHTML.outsideCode(String(line)) { seg in
                seg.replacing(reference) { m in
                    let id = String(m.output.1)
                    guard known.contains(id) else { return String(m.output.0) }
                    if !order.contains(id) { order.append(id) }
                    return superscript(order.firstIndex(of: id)! + 1)
                }
            })
        }
        for d in defs where !order.contains(d.id) { order.append(d.id) }
        let bodies = Dictionary(defs.map { ($0.id, $0.body) }, uniquingKeysWith: { a, _ in a })
        let notes = order.enumerated().map { "\($0.offset + 1). \(bodies[$0.element] ?? "")" }.joined(separator: "\n")
        return (out.joined(separator: "\n"), notes)
    }

    static func superscript(_ n: Int) -> String {
        let digits: [Character] = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"]
        return String(String(n).compactMap { $0.wholeNumberValue.map { digits[$0] } })
    }
}

/// `[label]: url` definitions. The text is split at blank lines before
/// cmark sees it, so a definition sits in a block of its own and every
/// `[text][label]` elsewhere printed as brackets: each block that might
/// use one gets the definitions appended (they draw nothing).
enum LinkDefinitions {
    nonisolated(unsafe) private static let line = /^ {0,3}\[[^\]\^\n][^\]\n]*\]:[ \t]*\S+.*$/

    static func isDefinition(_ s: Substring) -> Bool { s.wholeMatch(of: line) != nil }

    static func collect(_ text: String) -> [String] {
        guard text.contains("]:") else { return [] }
        var inFence = false
        var out: [String] = []
        for l in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if MarkdownSplitter.isFence(l) { inFence.toggle(); continue }
            if !inFence, isDefinition(l) { out.append(String(l)) }
        }
        return out
    }
}

// MARK: - Inline rewrites

/// The inline HTML models write, turned into what MarkdownUI can draw:
/// emphasis tags into markdown, <kbd>/<code> into code spans, <sup>/<sub>
/// into Unicode where it has the glyphs, <br> into a line break; tags it has
/// no look for (<mark>, <u>, <abbr>…) keep their text. Inline LaTeX
/// ($…$, \(…\)) becomes an inline image MathImages draws. Code spans are
/// left as written.
enum InlineHTML {
    static func rewrite(_ block: String) -> String {
        guard block.contains("<") || block.contains("$") || block.contains("\\(") else { return block }
        let lines = block.split(separator: "\n", omittingEmptySubsequences: false)
        return lines.enumerated().map { i, line -> String in
            let isTable = line.drop(while: { $0 == " " }).hasPrefix("|")
            return outsideCode(String(line)) { rewriteSegment($0, inTable: isTable, lastLine: i == lines.count - 1) }
        }.joined(separator: "\n")
    }

    /// `transform` applied to the parts of `line` outside `code spans`.
    static func outsideCode(_ line: String, _ transform: (String) -> String) -> String {
        guard line.contains("`") else { return transform(line) }
        return line.split(separator: "`", omittingEmptySubsequences: false).enumerated()
            .map { $0.offset.isMultiple(of: 2) ? transform(String($0.element)) : String($0.element) }
            .joined(separator: "`")
    }

    private static func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: [.caseInsensitive]) }
    private static let comment = re(#"<!--.*?-->"#)
    private static let br = re(#"<br\s*/?>"#)
    private static let brAtEnd = re(#"<br\s*/?>\s*$"#)
    private static let kbd = re(#"<(kbd|code|tt|samp)>(.*?)</\1>"#)
    private static let strong = re(#"<(b|strong)>(.*?)</\1>"#)
    private static let em = re(#"<(i|em|cite|dfn|var)>(.*?)</\1>"#)
    private static let strike = re(#"<(s|del|strike)>(.*?)</\1>"#)
    private static let sup = re(#"<sup>(.*?)</sup>"#)
    private static let sub = re(#"<sub>(.*?)</sub>"#)
    private static let anchor = re(#"<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>"#)
    private static let plainTag = re(#"</?(mark|ins|u|abbr|span|small|big|font|q|time|center|p|div)(\s[^>]*)?>"#)
    private static let mathDouble = re(#"\$\$(.+?)\$\$"#)
    // Pandoc's rule, so prices stay prices: the opening $ is followed by a
    // non-space, the closing one follows a non-space and is not followed by
    // a digit ("$5 and $10" is not math). Use ASCII word chars rather than
    // ICU `\w` so CJK characters directly before `$x$` still open math.
    private static let mathDollar = re(#"(?<![\\$A-Za-z0-9_])\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?![$\d])"#)
    private static let mathParen = re(#"\\\((.+?)\\\)"#)

    private static func rewriteSegment(_ s: String, inTable: Bool, lastLine: Bool) -> String {
        var s = s
        if s.contains("<") {
            s = comment.replace(s) { _ in "" }
            // A backslash before a line end is a hard break; one at the
            // end of the line already has its line end.
            if !inTable { s = brAtEnd.replace(s) { _ in lastLine ? "" : "\\" } }
            s = br.replace(s) { _ in inTable ? " " : "\\\n" }
            s = kbd.replace(s) { "`\($0[2])`" }
            s = strong.replace(s) { "**\($0[2])**" }
            s = em.replace(s) { "*\($0[2])*" }
            s = strike.replace(s) { "~~\($0[2])~~" }
            s = sup.replace(s) { Script.sup($0[1]) }
            s = sub.replace(s) { Script.sub($0[1]) }
            s = anchor.replace(s) { "[\($0[2])](\($0[1]))" }
            s = plainTag.replace(s) { _ in "" }
        }
        if s.contains("$$") { s = mathDouble.replace(s) { MathImages.inlineMarkdown($0[1]) } }
        if s.contains("$") { s = mathDollar.replace(s) { MathImages.inlineMarkdown($0[1]) } }
        if s.contains("\\(") { s = mathParen.replace(s) { TeXProse.isProse($0[1]) ? $0[0] : MathImages.inlineMarkdown($0[1]) } }
        return s
    }
}

/// Prose between \[ and \] or \( and \) is no TeX: the backslashes
/// only escape the brackets, as CommonMark reads them. Models escape
/// brackets around words, as Codex's memory citations do,
/// note=\[Storage and delivery constraints\] (X: @Tomyu_2034). The
/// desktop parser's rule (proseInMath): none of the characters TeX is
/// written with, and a word of four letters or more, or two words of two
/// letters or more one of which has three, or two letters in a row of
/// Han, kana or Hangul. \(x\), \(dx dy\), \(sin x\) stay math.
enum TeXProse {
    static func isProse(_ text: some StringProtocol) -> Bool {
        let s = String(text)
        if s.contains(where: { "\\^_{}=+<>|&$".contains($0) }) { return false }
        var run = 0
        for u in s.unicodeScalars {
            if spaceless(u) {
                run += 1
                if run >= 2 { return true }
            } else {
                run = 0
            }
        }
        var words = 0, three = false
        for field in s.split(whereSeparator: { $0.isWhitespace }) {
            var letters = 0
            for u in trimPunct(field.unicodeScalars) {
                if isLetter(u) {
                    letters += 1
                } else if u != "'" && u != "-" && u != "\u{2019}" {
                    letters = 0 // sin(x), 2x: no word
                    break
                }
            }
            if letters >= 4 { return true }
            if letters >= 2 { words += 1; three = three || letters == 3 }
        }
        return words >= 2 && three
    }

    /// Whether a line beginning \\[ opens display math: not when prose
    /// follows the bracket.
    static func opensBracketMath(_ bare: String) -> Bool {
        guard bare.hasPrefix("\\[") else { return false }
        var body = bare.dropFirst(2)
        if let r = body.range(of: "\\]") { body = body[..<r.lowerBound] }
        return !isProse(body)
    }

    private static func isLetter(_ u: Unicode.Scalar) -> Bool {
        switch u.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
        default: return false
        }
    }

    private static func isPunct(_ u: Unicode.Scalar) -> Bool {
        switch u.properties.generalCategory {
        case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
             .initialPunctuation, .finalPunctuation, .otherPunctuation: return true
        default: return false
        }
    }

    private static func trimPunct(_ s: Substring.UnicodeScalarView) -> Substring.UnicodeScalarView {
        var s = s
        while let f = s.first, isPunct(f) { s.removeFirst() }
        while let l = s.last, isPunct(l) { s.removeLast() }
        return s
    }

    /// Han, kana and Hangul: scripts written without spaces between words.
    private static func spaceless(_ u: Unicode.Scalar) -> Bool {
        guard isLetter(u) else { return false }
        switch u.value {
        case 0x3040...0x30FF, 0x31F0...0x31FF, 0xFF66...0xFF9F, // kana
             0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x323AF, // Han
             0x1100...0x11FF, 0x3130...0x318F, 0xAC00...0xD7AF: // Hangul
            return true
        default:
            return false
        }
    }
}

extension NSRegularExpression {
    /// `s` with every match replaced by `f` of its groups (0 is the whole
    /// match; a group that took no part is "").
    func replace(_ s: String, _ f: ([String]) -> String) -> String {
        let ns = s as NSString
        let matches = matches(in: s, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return s }
        var out = ""
        var cursor = 0
        for m in matches {
            out += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            let groups = (0..<m.numberOfRanges).map { i -> String in
                let r = m.range(at: i)
                return r.location == NSNotFound ? "" : ns.substring(with: r)
            }
            out += f(groups)
            cursor = m.range.location + m.range.length
        }
        out += ns.substring(from: cursor)
        return out
    }
}

/// Superscript and subscript text in Unicode, for <sup>/<sub>. Text with a
/// character Unicode has no small form of is written ^(x) / _(x) instead.
enum Script {
    private static let supMap: [Character: Character] = [
        "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
        "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "n": "ⁿ", "i": "ⁱ", "x": "ˣ", "y": "ʸ",
        "a": "ᵃ", "b": "ᵇ", "c": "ᶜ", "d": "ᵈ", "e": "ᵉ", "k": "ᵏ", "m": "ᵐ", "o": "ᵒ", "t": "ᵗ", "T": "ᵀ",
    ]
    private static let subMap: [Character: Character] = [
        "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
        "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎", "a": "ₐ", "e": "ₑ", "i": "ᵢ", "n": "ₙ", "x": "ₓ",
    ]
    static func sup(_ s: String) -> String { map(s, supMap) ?? "^(\(s))" }
    static func sub(_ s: String) -> String { map(s, subMap) ?? "_(\(s))" }
    private static func map(_ s: String, _ table: [Character: Character]) -> String? {
        var out = ""
        for c in s {
            guard let m = table[c] else { return nil }
            out.append(m)
        }
        return out.isEmpty ? nil : out
    }
}

// MARK: - Math

/// LaTeX drawn by SwiftMath. Inline math travels through MarkdownUI as an
/// inline image (`biny-math:` + the LaTeX, base64url); a template image, so
/// it takes the text colour in light and dark alike.
private actor MathRasterizer {
    static let shared = MathRasterizer()

    func render(latex: String, size: CGFloat, display: Bool) -> UIImage? {
        let trimmed = latex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let math = MTMathImage(
            latex: trimmed,
            fontSize: size,
            textColor: .black,
            labelMode: display ? .display : .text,
            textAlignment: .left
        )
        let (error, image) = math.asImage()
        return error == nil ? image?.withRenderingMode(.alwaysTemplate) : nil
    }
}

@MainActor
enum MathImages {
    private final class Box { let image: UIImage?; init(_ i: UIImage?) { image = i } }
    private static let cache: NSCache<NSString, Box> = { let c = NSCache<NSString, Box>(); c.countLimit = 500; return c }()

    nonisolated static func inlineMarkdown(_ latex: String) -> String {
        let b64 = Data(latex.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return "![math](biny-math:\(b64))"
    }

    nonisolated static func latex(from url: URL) -> String? {
        guard url.scheme == "biny-math" else { return nil }
        var b64 = url.absoluteString.dropFirst("biny-math:".count)
            .replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        return Data(base64Encoded: b64).flatMap { String(data: $0, encoding: .utf8) }
    }

    nonisolated static func cacheKey(_ latex: String, size: CGFloat, display: Bool) -> String {
        "\(display ? "d" : "i")\(size)|\(latex)"
    }

    /// Synchronous cache lookup only (0ms on hit; nil on miss).
    static func cached(_ latex: String, size: CGFloat, display: Bool) -> UIImage?? {
        guard let hit = cache.object(forKey: cacheKey(latex, size: size, display: display) as NSString) else {
            return nil
        }
        return .some(hit.image)
    }

    /// Heuristic for incomplete streaming LaTeX (unbalanced braces, trailing
    /// backslash, or unclosed `\begin{...}` environment) so we avoid futile
    /// rasterization on partial tokens.
    nonisolated static func looksUnclosed(_ latex: String) -> Bool {
        let trimmed = latex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        var depth = 0
        var escaped = false
        for ch in trimmed {
            if escaped {
                escaped = false
                continue
            }
            if ch == "\\" {
                escaped = true
            } else if ch == "{" {
                depth += 1
            } else if ch == "}" {
                depth -= 1
                if depth < 0 { return true }
            }
        }
        if escaped || depth != 0 { return true }
        if trimmed.contains("\\begin{") {
            let begins = trimmed.components(separatedBy: "\\begin{").count - 1
            let ends = trimmed.components(separatedBy: "\\end{").count - 1
            if begins > ends { return true }
        }
        return false
    }

    /// Synchronous rasterizer kept for tests and direct callers.
    static func image(_ latex: String, size: CGFloat, display: Bool) -> UIImage? {
        let key = cacheKey(latex, size: size, display: display) as NSString
        if let hit = cache.object(forKey: key) { return hit.image }
        let math = MTMathImage(latex: latex.trimmingCharacters(in: .whitespacesAndNewlines), fontSize: size, textColor: .black,
                               labelMode: display ? .display : .text, textAlignment: .left)
        let (error, image) = math.asImage()
        let result = error == nil ? image?.withRenderingMode(.alwaysTemplate) : nil
        cache.setObject(Box(result), forKey: key)
        return result
    }

    /// Asynchronous off-MainActor rasterizer with MainActor cache population.
    static func renderAsync(_ latex: String, size: CGFloat, display: Bool) async -> UIImage? {
        let keyStr = cacheKey(latex, size: size, display: display)
        let key = keyStr as NSString
        if let hit = cache.object(forKey: key) { return hit.image }
        let result = await Task.detached(priority: .userInitiated) {
            await MathRasterizer.shared.render(latex: latex, size: size, display: display)
        }.value
        guard !Task.isCancelled else { return result }
        cache.setObject(Box(result), forKey: key)
        return result
    }
}

/// Standalone inline math (a paragraph or table cell containing only math,
/// such as `**$F(T)$**` or `| **$x$** |`), which MarkdownUI routes through
/// `ImageProvider` (`ImageView`/`ImageFlow`) rather than `InlineImageProvider`.
struct MathInlineBlockView: View {
    let latex: String
    var fontSize: CGFloat = 17
    @State private var renderedKey = ""
    @State private var renderedImage: UIImage?

    var body: some View {
        let key = MathImages.cacheKey(latex, size: fontSize, display: false)
        let hit = MathImages.cached(latex, size: fontSize, display: false)
        let image: UIImage? = if let hit { hit } else if renderedKey == key { renderedImage } else { nil }
        Group {
            if let image {
                Image(uiImage: image)
                    .accessibilityLabel(latex)
            } else {
                Text(latex).font(.code).foregroundStyle(.secondary)
            }
        }
        .task(id: key) {
            guard hit == nil, !MathImages.looksUnclosed(latex) else { return }
            let img = await MathImages.renderAsync(latex, size: fontSize, display: false)
            guard !Task.isCancelled else { return }
            renderedKey = key
            renderedImage = img
        }
    }
}

/// A `$$…$$` / `\[…\]` block, centred; scrolls sideways when wider than
/// the column. LaTeX SwiftMath can't parse shows as its source.
struct MathBlockView: View {
    let latex: String
    var streaming = false
    @State private var renderedKey = ""
    @State private var renderedImage: UIImage?

    var body: some View {
        let key = MathImages.cacheKey(latex, size: 19, display: true)
        let hit = MathImages.cached(latex, size: 19, display: true)
        let image: UIImage? = if let hit { hit } else if renderedKey == key { renderedImage } else { nil }
        Group {
            if let image {
                ScrollView(.horizontal, showsIndicators: false) {
                    Image(uiImage: image)
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.vertical, 4)
                }
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .frame(maxWidth: .infinity)
                .accessibilityLabel(latex)
            } else {
                Text(latex).font(.code).foregroundStyle(.secondary).textSelection(.enabled)
            }
        }
        .task(id: "\(streaming ? "s" : "f")|\(key)") {
            guard hit == nil else { return }
            if streaming && MathImages.looksUnclosed(latex) { return }
            let img = await MathImages.renderAsync(latex, size: 19, display: true)
            guard !Task.isCancelled else { return }
            renderedKey = key
            renderedImage = img
        }
    }
}

// MARK: - Blocks

/// GitHub's `> [!NOTE]` callouts.
struct AlertBlockView: View {
    let kind: String
    let text: String
    var streaming = false

    private var style: (title: LocalizedStringKey, icon: String, color: Color) {
        switch kind {
        case "TIP": ("Tip", "lightbulb", .green)
        case "IMPORTANT": ("Important", "exclamationmark.bubble", .purple)
        case "WARNING": ("Warning", "exclamationmark.triangle", .orange)
        case "CAUTION": ("Caution", "exclamationmark.octagon", .red)
        default: ("Note", "info.circle", .blue)
        }
    }

    var body: some View {
        let s = style
        VStack(alignment: .leading, spacing: 6) {
            Label(s.title, systemImage: s.icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(s.color)
            if !text.isEmpty { MarkdownText(text: text, streaming: streaming) }
        }
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Rectangle().fill(s.color).frame(width: 2) }
    }
}

/// `<details><summary>…</summary>…</details>`: closed until tapped.
struct DetailsBlockView: View {
    let summary: String
    let text: String
    var streaming = false
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                open.toggle()
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: open)
                    Text(summary.isEmpty ? String(localized: "Details") : summary)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Theme.Text.primary)
                        .multilineTextAlignment(.leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open, !text.isEmpty {
                MarkdownText(text: text, streaming: streaming)
                    .padding(.leading, 18)
            }
        }
    }
}

/// The footnotes, under a rule, in smaller type.
struct FootnotesView: View {
    let text: String
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let mathSize = round(typeSize.markdownBody * 14 / 17)
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            Markdown(MarkdownCache.content(text))
                .markdownTheme(.binyFootnotes(typeSize))
                .markdownImageProvider(BinyImageProvider(fontSize: mathSize))
                .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: mathSize))
                .modifier(SelectableUnlessLinked(linked: MarkdownCache.hasLink(text)))
        }
    }
}
