import UIKit

/// The pieces of a draft drawn as one thing, as on the desktop
/// (desktop-native/internal/app/cmp_marks.go; Discord: lxcontract, ɴᴇᴋᴏ): a
/// web link, a link icon in the place of its "https://" and a line under the
/// rest; and, on a quiet badge, the command a message starts with, a picked
/// skill and a picked mention.
///
/// The draft keeps every character: only how it is shown changes.
enum ComposerMarks {
    /// A piece of the draft, in UTF-16. A link's scheme with its "://" is
    /// start..<host; the others have no such part (host == start).
    struct Mark: Equatable {
        let start: Int
        let host: Int
        let end: Int
        var isLink: Bool { host > start }
        /// The part drawn as text.
        var words: NSRange { NSRange(location: host, length: end - host) }
    }

    /// Drafts longer than this are shown as they are typed.
    static let longest = 20_000
    private static let most = 40

    /// The web links of a draft. One in the middle of a word, in a code block
    /// or in a Markdown link's parentheses is left as it was typed, and so is
    /// one whose host is still being typed.
    static func links(in text: String) -> [Mark] {
        guard text.contains("://") else { return [] }
        var out: [Mark] = []
        for m in WebLinks.matches(in: text) {
            let st = m.range.lowerBound
            guard fences(in: text[..<st]).isMultiple(of: 2), wholeHost(m.host) else { continue }
            if st > text.startIndex {
                let prev = text[text.index(before: st)]
                if prev.isASCII, !prev.isWhitespace, prev != "(" || text[..<st].hasSuffix("](") { continue }
            }
            guard let slashes = text.range(of: "://", range: m.range) else { continue }
            let r = NSRange(m.range, in: text)
            out.append(Mark(start: r.location, host: NSRange(slashes, in: text).upperBound, end: r.upperBound))
            if out.count == most { break }
        }
        return out
    }

    static func fences(in text: some StringProtocol) -> Int {
        text.contains("```") ? text.components(separatedBy: "```").count - 1 : 0
    }

    private static func wholeHost(_ host: String) -> Bool {
        if host == "localhost" { return true }
        guard let dot = host.lastIndex(of: ".") else { return false }
        let last = host[host.index(after: dot)...]
        return last.count >= 2 || (!last.isEmpty && last.allSatisfy(\.isNumber))
    }

    /// The command an agent's message starts with and the names of its mention
    /// list: only ones the agent has, so a path or a price stays text.
    static func agentPieces(_ text: String, commands: [AgentCommand], sigil: Character?, mentions: [AgentCommand]) -> [Mark] {
        var out: [Mark] = []
        if text.hasPrefix("/") {
            let end = text.firstIndex(where: \.isWhitespace) ?? text.endIndex
            let name = text[..<end].dropFirst()
            if !name.isEmpty, commands.contains(where: { $0.name == name }) { out.append(badge(text.startIndex..<end, in: text)) }
        }
        guard let sigil, !mentions.isEmpty else { return out }
        var from = text.startIndex
        while let at = text[from...].firstIndex(of: sigil) {
            let after = text.index(after: at)
            from = text[after...].firstIndex { !($0.isASCII && ($0.isLetter || $0.isNumber || "_:.-".contains($0))) } ?? text.endIndex
            guard at == text.startIndex || text[text.index(before: at)].isWhitespace else { continue }
            // A sentence's own full stop or colon is none of the name's.
            var end = from
            while end > after, ".:".contains(text[text.index(before: end)]) { end = text.index(before: end) }
            if mentions.contains(where: { AgentCommand.mentionText($0.name, sigil: sigil) == text[at..<end] }) {
                out.append(badge(at..<end, in: text))
            }
        }
        return out
    }

    /// Biny's own composer: the picked `@label` references and `<skill>` tokens.
    static func chatPieces(_ text: String, tokens: [ComposerReferenceToken], skills: Set<String>) -> [Mark] {
        var out: [Mark] = []
        if !tokens.isEmpty {
            let labels = tokens.map(\.label).sorted { $0.count > $1.count }
            var from = text.startIndex
            while let at = text[from...].firstIndex(of: "@") {
                from = text.index(after: at)
                guard let end = labels.lazy.compactMap({ ComposerReferences.end(of: $0, at: at, in: text) }).first else { continue }
                out.append(badge(at..<end, in: text))
                from = end
            }
        }
        if !skills.isEmpty {
            var from = text.startIndex
            while let open = text[from...].firstIndex(of: "<") {
                from = text.index(after: open)
                guard let close = text[from...].firstIndex(where: { $0 == ">" || $0 == "<" || $0.isNewline }), text[close] == ">" else { continue }
                if skills.contains(String(text[from..<close])) { out.append(badge(open..<text.index(after: close), in: text)) }
            }
        }
        return out
    }

    private static func badge(_ range: Range<String.Index>, in text: String) -> Mark {
        let r = NSRange(range, in: text)
        return Mark(start: r.location, host: r.location, end: r.upperBound)
    }

    /// Every mark of `text`: its links and `pieces`, in order.
    static func all(in text: String, pieces: [Mark]) -> [Mark] {
        (links(in: text).filter { l in !pieces.contains { $0.start < l.end && l.start < $0.end } } + pieces).sorted { $0.start < $1.start }
    }
}

/// Shows a text view's marks: gives the layout each paragraph as it is drawn
/// (the text itself is never touched, so undo, input methods and copying know
/// nothing of it), and draws the icons, lines and badges.
@MainActor
final class ComposerMarksPainter {
    /// Which part of the text is a badge.
    var pieces: (String) -> [ComposerMarks.Mark] = { _ in [] }

    private unowned let view: UITextView
    private let source = ComposerMarksSource()
    private let badges = CAShapeLayer()
    private let lines = CAShapeLayer()
    private var icons: [UIImageView] = []
    private var slashes: [UILabel] = []
    private var fences = 0
    private var lastCaret = 0

    init(_ view: UITextView) {
        self.view = view
        for layer in [badges, lines] {
            layer.actions = ["path": NSNull(), "fillColor": NSNull(), "position": NSNull(), "bounds": NSNull()]
            view.layer.insertSublayer(layer, at: 0)
        }
        source.find = { [weak self] text in MainActor.assumeIsolated { self?.find(text) ?? [] } }
        (view.textLayoutManager?.textContentManager as? NSTextContentStorage)?.delegate = source
    }

    private func find(_ text: String) -> [ComposerMarks.Mark] {
        guard text.utf16.count <= ComposerMarks.longest else { return [] }
        return ComposerMarks.all(in: text, pieces: pieces(text))
    }

    /// The marks changed with no edit to their own paragraph (the agent's
    /// commands arrived, a code block was closed above a link): every
    /// paragraph is laid out again.
    func refresh() {
        guard view.markedTextRange == nil, let storage = view.textStorage as NSTextStorage? else { return }
        let text = storage.string
        let nowFences = ComposerMarks.fences(in: text)
        guard source.reread(text) || nowFences != fences else { return }
        fences = nowFences
        storage.beginEditing()
        storage.edited(.editedAttributes, range: NSRange(location: 0, length: storage.length), changeInLength: 0)
        storage.endEditing()
        view.setNeedsLayout()
    }

    /// A caret has no place under an icon: one that lands there goes on to the
    /// side it was heading for.
    func caretMoved() {
        let r = view.selectedRange
        defer { lastCaret = view.selectedRange.location }
        guard r.length == 0, view.markedTextRange == nil,
              let m = source.marks.first(where: { $0.isLink && $0.start < r.location && r.location < $0.host }) else { return }
        view.selectedRange = NSRange(location: lastCaret == m.host ? m.start : m.host, length: 0)
    }

    /// The caret beside an icon is as tall as beside any other character.
    func caret(_ rect: CGRect, at position: UITextPosition) -> CGRect {
        guard let font = view.font, rect.height < font.lineHeight * 0.9, !source.marks.isEmpty else { return rect }
        let at = view.offset(from: view.beginningOfDocument, to: position)
        guard let m = source.marks.first(where: { $0.isLink && $0.start <= at && at <= $0.host }), let words = frames(of: m.words).first else { return rect }
        return CGRect(x: rect.minX, y: words.minY + view.textContainerInset.top, width: rect.width, height: words.height)
    }

    func draw() {
        let marks = source.marks
        guard !marks.isEmpty else {
            badges.path = nil
            lines.path = nil
            icons.forEach { $0.isHidden = true }
            slashes.forEach { $0.isHidden = true }
            return
        }
        let ink = (view.textColor ?? .label).resolvedColor(with: view.traitCollection)
        let inset = view.textContainerInset
        let fill = CGMutablePath(), under = CGMutablePath()
        let text = view.textStorage.mutableString
        var used = 0, cut = 0
        for m in marks {
            for f in frames(of: m.words) {
                let f = f.offsetBy(dx: inset.left, dy: inset.top)
                guard f.width > 0 else { continue }
                if m.isLink {
                    under.addRect(CGRect(x: f.minX, y: f.maxY - 1.5, width: f.width, height: 1))
                } else {
                    fill.addRoundedRect(in: f.insetBy(dx: -3, dy: 0.5), cornerWidth: 5, cornerHeight: 5)
                }
            }
            if !m.isLink, m.start < text.length, text.character(at: m.start) == ComposerMarksSource.tokenStart, let font = view.font,
               let at = segments(of: NSRange(location: m.start, length: 1)).first {
                if cut == slashes.count {
                    let slash = UILabel()
                    slash.text = "/"
                    slash.isAccessibilityElement = false
                    view.addSubview(slash)
                    slashes.append(slash)
                }
                let slash = slashes[cut]
                cut += 1
                slash.isHidden = false
                slash.font = font
                slash.textColor = ink
                slash.sizeToFit()
                slash.frame.origin = CGPoint(x: at.frame.minX + inset.left, y: at.frame.minY + at.baseline - font.ascender + inset.top)
            }
            guard m.isLink, let room = frames(of: NSRange(location: m.start, length: m.host - m.start)).first,
                  let words = frames(of: m.words).first else { continue }
            if used == icons.count {
                let icon = UIImageView()
                icon.contentMode = .center
                icon.isUserInteractionEnabled = false
                view.addSubview(icon)
                icons.append(icon)
            }
            let icon = icons[used]
            used += 1
            icon.isHidden = false
            icon.image = UIImage(systemName: "link", withConfiguration: UIImage.SymbolConfiguration(pointSize: (view.font?.pointSize ?? 17) * 0.68, weight: .medium))
            icon.tintColor = ink.withAlphaComponent(0.6)
            icon.frame = CGRect(x: room.minX + inset.left, y: words.minY + inset.top, width: room.width, height: words.height)
        }
        for i in used..<icons.count { icons[i].isHidden = true }
        for i in cut..<slashes.count { slashes[i].isHidden = true }
        badges.path = fill
        badges.fillColor = ink.withAlphaComponent(0.08).cgColor
        lines.path = under
        lines.fillColor = ink.withAlphaComponent(0.35).cgColor
    }

    /// Where a range of the text is, a frame for each line it is on.
    private func frames(of range: NSRange) -> [CGRect] { segments(of: range).map(\.frame) }

    private func segments(of range: NSRange) -> [(frame: CGRect, baseline: CGFloat)] {
        guard let layout = view.textLayoutManager, let content = layout.textContentManager,
              let start = content.location(content.documentRange.location, offsetBy: range.location),
              let end = content.location(start, offsetBy: range.length),
              let textRange = NSTextRange(location: start, end: end) else { return [] }
        layout.ensureLayout(for: textRange)
        var out: [(frame: CGRect, baseline: CGFloat)] = []
        layout.enumerateTextSegments(in: textRange, type: .standard, options: [.rangeNotRequired]) { _, frame, baseline, _ in
            out.append((frame, baseline))
            return true
        }
        return out
    }
}

/// The text as it is shown, a paragraph at a time. Asked by the text layout,
/// on the main thread.
private final class ComposerMarksSource: NSObject, NSTextContentStorageDelegate {
    static let tokenStart = unichar(0x3C) // "<"

    var find: (String) -> [ComposerMarks.Mark] = { _ in [] }
    private(set) var marks: [ComposerMarks.Mark] = []
    private var text = ""

    /// Finds the marks of `now` again; true when they are not the ones shown.
    func reread(_ now: String) -> Bool {
        let was = marks
        let edited = now != text
        text = now
        marks = find(now)
        return !edited && marks != was
    }

    func textContentStorage(_ storage: NSTextContentStorage, textParagraphWith range: NSRange) -> NSTextParagraph? {
        guard let all = storage.textStorage else { return nil }
        if all.string != text { _ = reread(all.string) }
        let mine = marks.filter { $0.start >= range.location && $0.end <= range.upperBound }
        guard !mine.isEmpty else { return nil }
        let out = NSMutableAttributedString(attributedString: all.attributedSubstring(from: range))
        for m in mine {
            let at = m.start - range.location
            if m.isLink {
                let scheme = NSRange(location: at, length: m.host - m.start)
                var look = out.attributes(at: at, effectiveRange: nil)
                if let font = look[.font] as? UIFont {
                    // Room for the icon, about an em: spaces no line breaks after.
                    // The system font spaces small sizes wider: the rest is kerned off.
                    let one = font.pointSize * 1.15 / CGFloat(scheme.length)
                    let width = { (f: UIFont) in ("\u{00A0}" as NSString).size(withAttributes: [.font: f]).width }
                    let space = width(font)
                    if space > 0 {
                        let small = font.withSize(font.pointSize * one / space)
                        look[.font] = small
                        look[.kern] = one - width(small)
                    }
                }
                out.replaceCharacters(in: scheme, with: NSAttributedString(string: String(repeating: "\u{00A0}", count: scheme.length), attributes: look))
            } else if (out.string as NSString).character(at: at) == Self.tokenStart {
                // A skill's own token, "<pdf>", reads "/pdf", as it was picked.
                // The slash is drawn over its room (draw): a line breaks after a
                // real one, and left "/" at its end and "pdf" on the next.
                var look = out.attributes(at: at, effectiveRange: nil)
                if let font = look[.font] as? UIFont {
                    let width = { (s: String) in (s as NSString).size(withAttributes: [.font: font]).width }
                    look[.kern] = width("/") - width("\u{00A0}")
                }
                out.replaceCharacters(in: NSRange(location: at, length: 1), with: NSAttributedString(string: "\u{00A0}", attributes: look))
                out.replaceCharacters(in: NSRange(location: m.end - 1 - range.location, length: 1), with: "\u{200B}")
            }
        }
        return NSTextParagraph(attributedString: out)
    }
}
