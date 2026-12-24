import MarkdownUI
import os
import SwiftUI
import UIKit

/// Web links in chat, the way the desktop shows them: the site's favicon in
/// front of the link, sitting in the line like a glyph. Typed text gets its
/// links found and made tappable; markdown gets a favicon before each link.
enum WebLinks {
    enum Part: Equatable {
        case text(String)
        case link(URL, host: String)
    }

    // An http(s) address inside plain text. It stops at whitespace, at
    // brackets and quotes, and at CJK punctuation, since a URL typed into
    // Chinese or Japanese text runs straight into the next word.
    private static let urlInText = try! NSRegularExpression(
        pattern: #"https?://[^\s<>"'`，。！？；：、（）【】《》「」『』“”‘’]+"#,
        options: [.caseInsensitive]
    )

    /// The hostname a link belongs to, without `www.`.
    static func host(of url: URL) -> String? {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// The links in `text` with the punctuation that ends the sentence, or a
    /// closing bracket the link didn't open, left out.
    static func matches(in text: String) -> [(range: Range<String.Index>, url: URL, host: String)] {
        let ns = text as NSString
        return urlInText.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            var s = ns.substring(with: m.range)
            while let last = s.last {
                if ".,;:!?*_~".contains(last) {
                    s.removeLast()
                } else if last == ")", s.filter({ $0 == "(" }).count < s.filter({ $0 == ")" }).count {
                    s.removeLast()
                } else if last == "]", !s.contains("[") {
                    s.removeLast()
                } else {
                    break
                }
            }
            guard let start = Range(m.range, in: text)?.lowerBound,
                  let url = URL(string: s), let host = host(of: url) else { return nil }
            return (start..<text.index(start, offsetBy: s.count), url, host)
        }
    }

    /// Plain text cut into its words and its links.
    static func split(_ text: String) -> [Part] {
        var out: [Part] = []
        var cursor = text.startIndex
        for m in matches(in: text) {
            if m.range.lowerBound > cursor { out.append(.text(String(text[cursor..<m.range.lowerBound]))) }
            out.append(.link(m.url, host: m.host))
            cursor = m.range.upperBound
        }
        if cursor < text.endIndex { out.append(.text(String(text[cursor...]))) }
        return out
    }

    private static let indexPageRe = try! NSRegularExpression(pattern: #"^index\.[a-z]+$"#, options: [.caseInsensitive])
    private static let refDefRe = try! NSRegularExpression(pattern: #"^\s*\[[^\]]+\]:\s*$"#)

    /// A short readable label for a bare URL: `host/path`, with the middle of
    /// a long path folded into `…` so the last segment survives. The desktop's
    /// describeUrl.
    static func describe(_ url: URL) -> String {
        guard let host = host(of: url) else { return url.absoluteString }
        let segments = url.path.split(separator: "/").map(String.init).filter {
            indexPageRe.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) == nil
        }
        guard let last = segments.last else { return host }
        let maxLabel = 48, maxTail = 28
        let full = ([host] + segments).joined(separator: "/")
        if full.count <= maxLabel { return full }
        let tail = last.count > maxTail ? String(last.prefix(maxTail - 1)) + "…" : last
        if segments.count == 1 { return "\(host)/\(tail)" }
        let head = segments[0]
        let withHead = segments.count == 2 ? "\(host)/\(head)/\(tail)" : "\(host)/\(head)/…/\(tail)"
        return withHead.count <= maxLabel ? withHead : "\(host)/…/\(tail)"
    }

    /// Markdown with a favicon image put in front of every web link: written
    /// links, `<autolinks>`, and bare URLs (made `<autolinks>` so they still
    /// link with the image right before them). Code spans are left alone.
    static func decorate(_ markdown: String) -> String {
        guard markdown.contains("http") else { return markdown }
        var out = ""
        for piece in codeSpans.splitKeepingMatches(markdown) {
            if piece.isMatch { out += piece.text; continue }
            out += decorateProse(piece.text)
        }
        return out
    }

    private static let codeSpans = try! NSRegularExpression(pattern: #"(`+)[\s\S]*?\1"#)
    // An image (kept as is), a written link, an <autolink>, or a bare URL.
    private static let prose = try! NSRegularExpression(
        pattern: #"!\[[^\]]*\]\([^)]*\)|\[[^\[\]]*\]\((https?://[^)\s]+)(?:\s+"[^"]*")?\)|<(https?://[^>\s]+)>|https?://[^\s<>"'`，。！？；：、（）【】《》「」『』“”‘’]+"#,
        options: [.caseInsensitive]
    )

    static func mark(_ host: String) -> String { "![](favicon://\(host))" }

    /// A block still being written, without the link it ends in the middle
    /// of: shown as it comes, `[Biny](https://alm` would be all there and
    /// then fold into one word, and a bare address get its icon in front of
    /// letters already out. `host`: the one an address at the very end has
    /// so far, which may go on.
    static func unfinished(_ text: String) -> (text: String, host: String?) {
        let ns = text as NSString
        let end = NSRange(location: max(0, ns.length - 1500), length: min(1500, ns.length))
        if let m = openLink.firstMatch(in: text, range: end) {
            let before = ns.substring(to: m.range.location)
            // Not in code, nor `\[`.
            if before.utf8.count(where: { $0 == UInt8(ascii: "`") }).isMultiple(of: 2), !before.hasSuffix("\\") {
                let whole = m.range(at: 2).location != NSNotFound, marks = m.range(at: whole ? 2 : 1)
                guard marks.location != NSNotFound, marks.length > 0 else { return (before, nil) }
                let mark = ns.substring(with: marks)
                // The marks before it may close what is bold already.
                if before.components(separatedBy: mark).count.isMultiple(of: 2) {
                    return whole ? (text, nil) : (before + mark, nil)
                }
                return (before, nil)
            }
        }
        if let m = openHost.firstMatch(in: text, range: end), let url = URL(string: ns.substring(with: m.range)) {
            return (text, host(of: url))
        }
        return (text, nil)
    }

    // At the end: a written link (or picture) up to anywhere before its last
    // bracket; one all there whose bold is not closed yet; the bold one may
    // open in; an `<autolink>`; an address without a host yet.
    private static let openLink: NSRegularExpression = {
        let pattern = #"(?:([*_~]{0,3})!?\[[^\[\]\n]{0,80}(?:\](?:\(\#(address)(?:\([^\s()]*|\s+(?:"[^"\n]*"?)?)?)?)?"#
            + #"|([*_~]{1,3})\[[^\[\]\n]{0,80}\]\(\#(address)(?:\s+"[^"\n]*")?\)(?!\2)[*_~]{0,2}"#
            + #"|(?<!\S)[*_~]{1,3}|<(?:h(?:t(?:t(?:ps?(?::[^\s<>]*)?)?)?)?)?|(?<![A-Za-z0-9])h(?:t(?:t(?:ps?(?::/{0,2})?)?)?)?)$"#
        return try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }()
    /// Where a written link goes, a pair of brackets in it or not.
    private static let address = #"(?:[^\s()]|\([^\s()]*\))*"#
    private static let openHost = try! NSRegularExpression(pattern: #"https?://[^\s/<>()\[\]]+$"#, options: [.caseInsensitive])

    private static func decorateProse(_ text: String) -> String {
        let ns = text as NSString
        var out = ""
        var cursor = 0
        for m in prose.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            cursor = m.range.location + m.range.length
            let whole = ns.substring(with: m.range)
            if whole.hasPrefix("!") {
                out += whole
            } else if m.range(at: 2).location != NSNotFound, m.range.location > 0,
                      ns.substring(with: NSRange(location: m.range.location - 1, length: 1)) == "(" {
                // <…> as a link's destination, the text before it split off
                // as code (CodeURL.linkCode's [`my.local:8788`](<http://…>)):
                // a mark here would be written into the destination.
                out += whole
            } else if m.range(at: 1).location != NSNotFound || m.range(at: 2).location != NSNotFound {
                let group = m.range(at: 1).location != NSNotFound ? m.range(at: 1) : m.range(at: 2)
                if let url = URL(string: ns.substring(with: group)), let host = host(of: url) {
                    out += mark(host)
                }
                out += whole
            } else {
                // A bare URL. One inside a link's destination, an attribute or
                // a reference definition isn't text to decorate.
                let before = m.range.location > 0 ? ns.substring(with: NSRange(location: m.range.location - 1, length: 1)) : ""
                let lineStart = String(ns.substring(to: m.range.location).split(separator: "\n", omittingEmptySubsequences: false).last ?? "")
                guard !"(<\"'=".contains(before), refDefRe.firstMatch(in: lineStart, range: NSRange(lineStart.startIndex..., in: lineStart)) == nil,
                      let found = matches(in: whole).first, found.range.lowerBound == whole.startIndex else {
                    out += whole
                    continue
                }
                out += mark(found.host) + "<" + String(whole[found.range]) + ">" + String(whole[found.range.upperBound...])
            }
        }
        out += ns.substring(from: cursor)
        return out
    }
}

private extension NSRegularExpression {
    func splitKeepingMatches(_ text: String) -> [(text: String, isMatch: Bool)] {
        let ns = text as NSString
        var out: [(String, Bool)] = []
        var cursor = 0
        for m in matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            if m.range.location > cursor { out.append((ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor)), false)) }
            out.append((ns.substring(with: m.range), true))
            cursor = m.range.location + m.range.length
        }
        if cursor < ns.length { out.append((ns.substring(from: cursor), false)) }
        return out
    }
}

/// Favicons, fetched once per host and drawn bare at cap height, corners
/// softened. A dark mark on a clear ground (GitHub's) would vanish on a dark
/// bubble, so that kind alone is drawn in a mid grey that reads on both.
final class Favicons: Sendable {
    static let shared = Favicons()

    private let state = OSAllocatedUnfairLock<[String: UIImage]>(initialState: [:])
    private let inflight = OSAllocatedUnfairLock<[String: Task<UIImage, Never>]>(initialState: [:])

    /// The glyph, if it has been fetched already.
    func cached(_ host: String) -> UIImage? { state.withLock { $0[host] } }

    func glyph(for host: String) async -> UIImage {
        if let done = cached(host) { return done }
        #if DEBUG
        // Tests' own: no such name can exist, and theirs come by `put`.
        if host.hasSuffix(".invalid") { return Self.blank }
        #endif
        let task = inflight.withLock { tasks in
            if let task = tasks[host] { return task }
            let task = Task { await Self.fetch(host) }
            tasks[host] = task
            return task
        }
        let image = await task.value
        state.withLock { $0[host] = image }
        inflight.withLock { $0[host] = nil }
        return image
    }

    private static func fetch(_ host: String) async -> UIImage {
        let domain = host.addingPercentEncoding(withAllowedCharacters: .urlHostAllowed) ?? host
        for source in ["https://www.google.com/s2/favicons?domain=\(domain)&sz=64", "https://\(domain)/favicon.ico"] {
            guard let url = URL(string: source),
                  let (data, response) = try? await URLSession.shared.data(from: url),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let icon = UIImage(data: data) else { continue }
            return draw(icon)
        }
        return draw(nil)
    }

    /// A body line's cap height. Text stands an inline image on the baseline
    /// and takes no offset for one inside markdown, so a plate this tall is
    /// what centres on the text beside it, letters and CJK alike.
    static let side: CGFloat = 13
    private static let gap: CGFloat = 4
    static let size = CGSize(width: side + gap, height: side)

    /// Stands where an icon will, until it is here: the words after it are
    /// in their place from the start.
    static let blank = UIGraphicsImageRenderer(size: size).image { _ in }

    #if DEBUG
    /// For tests: an icon without the network, or none again.
    func put(_ icon: UIImage?, for host: String) { state.withLock { $0[host] = icon.map(Self.draw) } }
    #endif

    private static func draw(_ icon: UIImage?) -> UIImage {
        let plate = CGRect(x: 0, y: 0, width: side, height: side)
        let mark = icon.map { isDarkGlyph($0) ? $0.withTintColor(.systemGray, renderingMode: .alwaysOriginal) : $0 }
        return UIGraphicsImageRenderer(size: size).image { _ in
            if let mark {
                UIBezierPath(roundedRect: plate, cornerRadius: 3).addClip()
                mark.draw(in: plate)
            } else if let globe = UIImage(systemName: "globe")?.withTintColor(.systemGray, renderingMode: .alwaysOriginal) {
                let scale = side / max(globe.size.width, globe.size.height)
                let size = globe.size.applying(.init(scaleX: scale, y: scale))
                globe.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
            }
        }
    }

    /// A colourless, dark mark with see-through ground: the kind that needs
    /// recolouring to show on a dark bubble.
    private static func isDarkGlyph(_ icon: UIImage) -> Bool {
        let n = 16
        var px = [UInt8](repeating: 0, count: n * n * 4)
        guard let cg = icon.cgImage,
              let ctx = CGContext(data: &px, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: n, height: n))
        var clear = 0, inked = 0, light = 0.0, tint = 0.0
        for i in stride(from: 0, to: px.count, by: 4) {
            let a = Double(px[i + 3]) / 255
            if a < 0.1 { clear += 1; continue }
            let r = Double(px[i]) / 255 / a, g = Double(px[i + 1]) / 255 / a, b = Double(px[i + 2]) / 255 / a
            inked += 1
            light += 0.299 * r + 0.587 * g + 0.114 * b
            tint += max(r, g, b) - min(r, g, b)
        }
        guard inked > 0, clear > n * n / 5 else { return false }
        return light / Double(inked) < 0.3 && tint / Double(inked) < 0.15
    }
}

/// Markdown's inline images, with `favicon://host` drawn from Favicons.
struct BinyInlineImageProvider: InlineImageProvider {
    var fontSize: CGFloat = 17

    func image(with url: URL, label: String) async throws -> Image {
        if let latex = MathImages.latex(from: url) {
            if let image = await MathImages.renderAsync(latex, size: fontSize, display: false) { return Image(uiImage: image) }
            return Image(systemName: "function")
        }
        if url.scheme == "favicon", let host = url.host {
            return Image(uiImage: await Favicons.shared.glyph(for: host))
        }
        return try await DefaultInlineImageProvider().image(with: url, label: label)
    }
}

/// Typed text with its links made tappable, each behind its site's favicon.
struct LinkedText: View {
    let text: String
    @State private var glyphs: [String: UIImage] = [:]

    /// Links that get a favicon before them; past this they are plain
    /// underlined links. Each glyph is one more level of nested `Text`
    /// interpolation, and SwiftUI resolves that nesting recursively: a
    /// prompt with hundreds of links overflowed the main thread's stack.
    static let maxGlyphs = 24

    var body: some View {
        let pieces = UserCode.parts(text)
        if pieces.contains(where: { if case .fence = $0 { true } else { false } }) {
            // Each ``` fence a block of its own, as in the chat's bubbles.
            VStack(alignment: .leading, spacing: 8) {
                ForEach(pieces.indices, id: \.self) { i in
                    switch pieces[i] {
                    case .text(let t): LinkedText(text: t)
                    case .fence(let code): UserCodeBlock(code: code)
                    }
                }
            }
        } else {
            words
        }
    }

    private var words: some View {
        let parts = WebLinks.split(text)
        return Self.compose(parts, glyph: { glyphs[$0] ?? Favicons.shared.cached($0) })
            .task(id: text) {
                for case .link(_, host: let host) in parts.prefix(Self.maxGlyphs * 2) where glyphs[host] == nil {
                    glyphs[host] = await Favicons.shared.glyph(for: host)
                }
            }
    }

    /// The parts as one `Text`: words and links gathered into flat
    /// attributed runs, so the nesting depth is bounded by the glyphs
    /// (at most `maxGlyphs`), not by how many parts the text has.
    static func compose(_ parts: [WebLinks.Part], glyph: (String) -> UIImage?) -> Text {
        var line = Text(verbatim: "")
        var run = AttributedString()
        var glyphed = 0
        for part in parts {
            switch part {
            case .text(let words):
                // Code in it reads as code (UserCode.swift).
                run += UserCode.attributed(words, fill: Theme.Surface.inlineCode)
            case .link(let url, let host):
                var label = AttributedString(WebLinks.describe(url))
                label.link = url
                label.underlineStyle = .single
                if glyphed < maxGlyphs, let g = glyph(host) {
                    glyphed += 1
                    line = Text("\(line)\(Text(run))\(Image(uiImage: g))")
                    run = label
                } else {
                    run += label
                }
            }
        }
        return Text("\(line)\(Text(run))")
    }
}
