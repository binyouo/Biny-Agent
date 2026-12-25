import SwiftUI

// Cite: Quote on a selection puts that passage on the next turn, as the
// desktop does (desktop-native/internal/app/ct_cite.go).
//
// It rides a reply: metadata.replyTo points at the source message with the
// passage as its excerpt, so clients that know nothing of cites show an
// ordinary reply quote. metadata.cite adds what the card needs: the passage
// as selected and a little of the text either side of it.
//
// The card is an inset block in the bubble: "…context" muted, the passage
// at full contrast on a soft highlight, "context…" muted, two lines at most.
// A tap scrolls to the source and marks the passage in it for a moment
// (the whole row when the passage cannot be found there).

/// `metadata.cite`, field for field the desktop's `msgCite`.
struct Cite: Sendable, Equatable {
    var messageId: String
    var threadId: String
    var text: String
    /// The text before and after the passage in its paragraph, whitespace
    /// collapsed, with "…" where it was cut.
    var prefix: String
    var suffix: String

    /// Characters of context kept either side of the passage.
    static let contextChars = 40
    /// Characters of the passage kept.
    static let textMax = 2000

    init(messageId: String, threadId: String, text: String, prefix: String = "", suffix: String = "") {
        self.messageId = messageId
        self.threadId = threadId
        self.text = text
        self.prefix = prefix
        self.suffix = suffix
    }

    /// Tolerant: nil when absent or not well formed (no id, a blank passage).
    init?(_ json: JSONValue?) {
        guard let j = json,
              let id = j["messageId"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              !id.isEmpty, id.count <= 200,
              let text = j["text"]?.string,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        self.init(messageId: id, threadId: j["threadId"]?.string ?? "", text: text,
                  prefix: j["prefix"]?.string ?? "", suffix: j["suffix"]?.string ?? "")
    }

    var json: JSONValue {
        var o: [String: JSONValue] = ["messageId": .string(messageId), "text": .string(text)]
        if !threadId.isEmpty { o["threadId"] = .string(threadId) }
        if !prefix.isEmpty { o["prefix"] = .string(prefix) }
        if !suffix.isEmpty { o["suffix"] = .string(suffix) }
        return .object(o)
    }

    /// The cite a Quote of `passage`, selected in `shown` (the message's
    /// text as the reader saw it), makes: its context is the text before
    /// it in its first paragraph and after it in its last. `selected` is
    /// where in `shown` (UTF-16) the selection was, so a passage that shows
    /// more than once takes the context of the one the reader picked;
    /// without it, the first. A passage that can't be found again keeps no
    /// context.
    init?(quoting passage: String, in shown: String, selected: NSRange? = nil, messageId: String, threadId: String) {
        let text = passage.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        var pre = "", suf = ""
        if let r = Self.locate(text, in: shown, selected: selected) {
            let before = shown[..<r.lowerBound]
            let after = shown[r.upperBound...]
            let paraStart = before.lastIndex(where: \.isNewline).map { before.index(after: $0) } ?? before.startIndex
            let paraEnd = after.firstIndex(where: \.isNewline) ?? after.endIndex
            pre = Self.prefix(String(before[paraStart...]))
            suf = Self.suffix(String(after[..<paraEnd]))
        }
        let kept = text.count > Self.textMax ? String(text.prefix(Self.textMax - 1)) + "…" : text
        self.init(messageId: messageId, threadId: threadId, text: kept, prefix: pre, suffix: suf)
    }

    /// Where `text` is in `shown`: inside the selection when one is given
    /// (the selection may carry the whitespace `text` was trimmed of), else
    /// its first occurrence.
    static func locate(_ text: String, in shown: String, selected: NSRange?) -> Range<String.Index>? {
        if let selected, let sr = Range(selected, in: shown) {
            if let r = shown.range(of: text, range: sr) { return r }
            // A selection a little off what was trimmed: the occurrence
            // nearest to it.
            var best: Range<String.Index>?
            var from = shown.startIndex
            while let r = shown.range(of: text, range: from..<shown.endIndex) {
                let d = abs(shown.distance(from: sr.lowerBound, to: r.lowerBound))
                if best.map({ abs(shown.distance(from: sr.lowerBound, to: $0.lowerBound)) > d }) ?? true { best = r }
                from = shown.index(after: r.lowerBound)
            }
            if let best { return best }
        }
        return shown.range(of: text)
    }

    /// The passage on one line, as the card shows it.
    var shownText: String { Self.flat(text.trimmingCharacters(in: .whitespacesAndNewlines)) }

    // MARK: Context

    /// `s` on one line, runs of whitespace as one space.
    static func flat(_ s: String) -> String {
        var out = ""
        var space = false
        for c in s {
            if c.isWhitespace {
                if !space { out.append(" ") }
                space = true
            } else {
                space = false
                out.append(c)
            }
        }
        return out
    }

    /// A character a cut must not split: letters and digits of the scripts
    /// that space their words (CJK text breaks anywhere).
    static func isWordChar(_ c: Character) -> Bool {
        guard let u = c.unicodeScalars.first?.value else { return false }
        switch u {
        case 0x1100...0x11FF, 0x2E80...0x2FFF, 0x3040...0x30FF, 0x3130...0x318F, 0x31F0...0x31FF,
             0x3400...0x4DBF, 0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0xFF66...0xFF9F,
             0x20000...0x3FFFF:
            return false
        default:
            return c.isLetter || c.isNumber || c == "_"
        }
    }

    /// The last `n` characters or so of `before`, from a word's start,
    /// led by "…" when cut.
    static func prefix(_ before: String, _ n: Int = contextChars) -> String {
        let r = Array(flat(before))
        if r.count <= n { return String(String(r).drop { $0 == " " }) }
        var cut = r.count - n
        if isWordChar(r[cut - 1]), isWordChar(r[cut]), let space = r[cut...].firstIndex(of: " ") {
            cut = space + 1
        }
        var s = String(String(r[cut...]).drop { $0 == " " })
        if s.isEmpty { s = String(String(r[(r.count - n)...]).drop { $0 == " " }) } // one long word
        return s.isEmpty ? "" : "…" + s
    }

    /// The first `n` characters or so of `after`, to a word's end, ended by
    /// "…" when cut.
    static func suffix(_ after: String, _ n: Int = contextChars) -> String {
        let r = Array(flat(after))
        if r.count <= n { return trimTrailingSpaces(String(r)) }
        var cut = n
        if isWordChar(r[cut - 1]), isWordChar(r[cut]), let space = r[1..<cut].lastIndex(of: " ") {
            cut = space
        }
        var s = trimTrailingSpaces(String(r[..<cut]))
        if s.isEmpty { s = trimTrailingSpaces(String(r[..<n])) } // one long word
        return s.isEmpty ? "" : s + "…"
    }

    private static func trimTrailingSpaces(_ s: String) -> String {
        var s = s
        while s.last == " " { s.removeLast() }
        return s
    }
}

extension MessageMetadata {
    /// The cite a user row shows in its bubble: its own, when the reply it
    /// makes (if any) points at the same message.
    var userCite: Cite? {
        guard let c = cite else { return nil }
        if let r = replyTo, r.messageId != c.messageId { return nil }
        return c
    }
}

/// The cite's words: context muted, the passage at full contrast on a
/// soft highlight.
struct CiteText: View {
    let cite: Cite
    var lineLimit = 2
    @Environment(\.colorScheme) private var scheme

    private var chip: Color { Theme.Personal.ink.opacity(scheme == .dark ? 0.13 : 0.09) }

    var body: some View {
        Group {
            if #available(iOS 18.0, *) {
                // The chip drawn rounded behind the passage's run.
                Text("\(Text(muted(cite.prefix)))\(Text(cite.shownText).foregroundStyle(Theme.Personal.ink).customAttribute(CiteChip()))\(Text(muted(cite.suffix)))")
                    .textRenderer(CiteMarkRenderer(range: nil, color: chip, level: 1))
            } else {
                Text(attributed)
            }
        }
        .font(.footnote)
        .lineLimit(lineLimit)
        .multilineTextAlignment(.leading)
    }

    private func muted(_ s: String) -> AttributedString {
        var a = AttributedString(s)
        a.foregroundColor = Theme.Personal.muted
        return a
    }

    /// iOS 17 has no text renderer: the chip is the run's (square) background.
    private var attributed: AttributedString {
        var out = muted(cite.prefix)
        var p = AttributedString(cite.shownText)
        p.foregroundColor = Theme.Personal.ink
        p.backgroundColor = chip
        out += p
        out += muted(cite.suffix)
        return out
    }
}

/// The inset card a cite makes in the bubble. Tapping it goes to the source
/// while it is in the list; otherwise it is just the quote.
struct CiteCard: View {
    let cite: Cite
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    /// Where a card outside Biny's own chats (an agent's) jumps.
    @Environment(\.citeJumper) private var jumper

    /// A shade darker than the bubble it sits in: a plain fill, not glass.
    static let fill = Theme.dynA(0x000000, 0.055, 0x000000, 0.22)

    var body: some View {
        let listed = !cite.messageId.isEmpty && (thread?.isListed(cite.messageId) ?? jumper?.isListed(cite.messageId) ?? false)
        Button {
            Haptics.selection()
            if let thread { thread.jump(to: cite.messageId, cite: cite) } else { jumper?.jump(cite) }
        } label: {
            CiteText(cite: cite)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Self.fill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(PressableStyle(scale: 0.97, dim: 0.8))
        .disabled(!listed)
        .accessibilityIdentifier("citeCard")
        .accessibilityLabel("Quote: \(cite.shownText)")
        .accessibilityHint(listed ? "Shows the original message" : "")
    }
}

extension View {
    /// Several cites, a card each on top, in order (an agent's message
    /// that opens with several quotes).
    @ViewBuilder
    func citeInset(_ cites: [Cite], hasText: Bool = true) -> some View {
        if cites.count > 1 {
            CiteBubbleStack(spacing: 6) {
                ForEach(Array(cites.enumerated()), id: \.offset) { i, cite in
                    CiteCard(cite: cite)
                        .padding(.horizontal, -7)
                        .padding(.top, i == 0 ? -4 : 0)
                }
                if hasText { self }
            }
        } else {
            citeInset(cites.first, hasText: hasText)
        }
    }

    /// The bubble's content with the cite's card above it, inside the
    /// bubble's padding (nil: unchanged). `hasText` false: the card alone.
    @ViewBuilder
    func citeInset(_ cite: Cite?, hasText: Bool = true) -> some View {
        if let cite {
            CiteBubbleStack(spacing: 6) {
                CiteCard(cite: cite)
                    .padding(.horizontal, -7)
                    .padding(.top, -4)
                if hasText { self }
            }
        } else {
            self
        }
    }
}

/// The bubble's column with a cite on top: as wide as the wider of the
/// card's words and the message (up to what is offered), the card filling
/// it, so a short reply under a long quote doesn't leave a ragged card and
/// a short quote doesn't stretch the bubble across the screen.
struct CiteBubbleStack: Layout {
    var spacing: CGFloat

    private func width(_ proposal: ProposedViewSize, _ subviews: Subviews) -> CGFloat {
        let ideal = subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return min(ideal, proposal.width ?? ideal)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = width(proposal, subviews)
        let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: w, height: nil)).height }
        return CGSize(width: w, height: heights.reduce(0, +) + spacing * CGFloat(max(0, subviews.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for v in subviews {
            let p = ProposedViewSize(width: bounds.width, height: nil)
            let h = v.sizeThatFits(p).height
            v.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: p)
            y += h + spacing
        }
    }
}

// MARK: - The mark in the source

/// The passage of a cite, marked in its source message for a moment after
/// the card was tapped (the desktop's ctMarkMD). `on` fades it in and out.
struct CiteMark: Equatable {
    var cite: Cite
    var on: Bool
}

extension EnvironmentValues {
    /// Set on the row a cite jumped to while its passage is marked.
    @Entry var citeMark: CiteMark? = nil
    /// Where a cite card jumps when no ThreadModel is around: an agent's
    /// chat, whose cites are read back from the text it was sent.
    @Entry var citeJumper: CiteJumper? = nil
}

/// Whether a cite's source is in the list, and the jump to it.
struct CiteJumper {
    var isListed: (String) -> Bool
    var jump: (Cite) -> Void
}

extension CiteMark {
    /// The mark's run after a jump, as the desktop's: on a frame later (so
    /// it fades in), held to be read, faded out, gone. `current` false (a
    /// newer jump) leaves the rest to that one.
    @MainActor static func play(_ cite: Cite, current: () -> Bool, show: (CiteMark?) -> Void) async {
        show(CiteMark(cite: cite, on: false))
        try? await Task.sleep(for: .milliseconds(16))
        guard current() else { return }
        show(CiteMark(cite: cite, on: true))
        try? await Task.sleep(for: .milliseconds(160 + 900))
        guard current() else { return }
        show(CiteMark(cite: cite, on: false))
        try? await Task.sleep(for: .milliseconds(300))
        if current() { show(nil) }
    }

    /// Whether the passage can be marked in a message of this markdown
    /// (iOS 18's text renderer draws the mark): else the row lights up.
    @MainActor static func marks(_ cite: Cite, inMarkdown text: String) -> Bool {
        guard #available(iOS 18.0, *) else { return false }
        return cite.isMarkable(in: SelectableText.styled(text).string)
    }
}

extension Cite {
    /// The passage's lines, as the paragraphs it spans read.
    var markLines: [String] {
        text.components(separatedBy: "\n").compactMap { l in
            var f = Self.flat(l).trimmingCharacters(in: .whitespaces)
            if f.hasSuffix("…") { f.removeLast() }
            f = f.trimmingCharacters(in: .whitespaces)
            return f.isEmpty ? nil : f
        }
    }

    /// Where (UTF-16) in `paragraph` the passage is: the first of its lines
    /// found there, at the place its context says when the line shows more
    /// than once (the text before it, else the text after it).
    func markRange(in paragraph: String) -> NSRange? {
        var flat: [Character] = [], starts: [Int] = [], ends: [Int] = []
        var u = 0, space = false
        for c in paragraph {
            let n = c.utf16.count
            if c.isWhitespace {
                if space { ends[ends.count - 1] = u + n } else { flat.append(" "); starts.append(u); ends.append(u + n) }
                space = true
            } else {
                space = false
                flat.append(c); starts.append(u); ends.append(u + n)
            }
            u += n
        }
        let pre = Array(Self.flat(prefix.hasPrefix("…") ? String(prefix.dropFirst()) : prefix))
        let suf = Array(Self.flat(suffix.hasSuffix("…") ? String(suffix.dropLast()) : suffix))
        for line in markLines {
            let l = Array(line)
            guard !l.isEmpty, l.count <= flat.count else { continue }
            var at: Int?
            for i in 0...(flat.count - l.count) where flat[i] == l[0] && flat[i..<(i + l.count)].elementsEqual(l) {
                if at == nil { at = i }
                if !pre.isEmpty {
                    if i >= pre.count, flat[(i - pre.count)..<i].elementsEqual(pre) { at = i; break }
                } else if !suf.isEmpty {
                    let e = i + l.count
                    if e + suf.count <= flat.count, flat[e..<(e + suf.count)].elementsEqual(suf) { at = i; break }
                }
            }
            if let at { return NSRange(location: starts[at], length: ends[at + l.count - 1] - starts[at]) }
        }
        return nil
    }

    /// Whether the passage can be marked in a message whose text reads
    /// `shown` (a paragraph a line); else the jump lights the whole row.
    func isMarkable(in shown: String) -> Bool {
        shown.split(whereSeparator: \.isNewline).contains { markRange(in: String($0)) != nil }
    }
}

/// The run of a card's passage, which its chip goes behind.
@available(iOS 18.0, *)
struct CiteChip: TextAttribute {}

/// Draws a soft rounded block behind the marked characters of a text, a
/// line at a time, then the text over it. `level` (animatable) fades it.
@available(iOS 18.0, *)
struct CiteMarkRenderer: TextRenderer {
    /// UTF-16 offsets of the characters to mark; nil: the runs carrying
    /// `CiteChip`.
    var range: NSRange?
    var color: Color
    var level: Double
    var radius: CGFloat = 4

    var animatableData: Double {
        get { level }
        set { level = newValue }
    }

    var displayPadding: EdgeInsets { EdgeInsets(top: 2, leading: 3, bottom: 2, trailing: 3) }

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        if level > 0.001 {
            let origin = layout.first?.first?.characterIndices.min()
            var rects: [CGRect] = []
            for line in layout {
                var rect: CGRect?
                for run in line {
                    let chip = range == nil && run[CiteChip.self] != nil
                    for i in run.indices {
                        let g = run[i]
                        var on = chip
                        if let range, let origin, let c = g.characterIndices.first {
                            on = NSLocationInRange(origin.distance(to: c), range)
                        }
                        if on {
                            let b = g.typographicBounds.rect
                            rect = rect.map { $0.union(b) } ?? b
                        } else if let r = rect {
                            rects.append(r)
                            rect = nil
                        }
                    }
                }
                if let r = rect { rects.append(r) }
            }
            let fill = GraphicsContext.Shading.color(color.opacity(level))
            for r in rects where r.width > 0 {
                ctx.fill(RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: r.insetBy(dx: -2, dy: -1)), with: fill)
            }
        }
        for line in layout { ctx.draw(line) }
    }
}

/// Marks the passage of the row's cite mark (if any) in this text, whose
/// characters are `text()`: in fast, held, out fast; a fade only, so
/// Reduce Motion keeps it.
struct CiteMarkable: ViewModifier {
    let text: () -> String
    @Environment(\.citeMark) private var mark
    /// An agent chat's find bar is open: its matches are marked too.
    @Environment(\.agentFindMark) private var find
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The current match's pop, as a count: each whole step is one pop
    /// (AgentFind.popScale).
    @State private var popPhase: Double = 0

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *), let mark, let range = mark.cite.markRange(in: text()) {
            content
                .textRenderer(CiteMarkRenderer(range: range, color: Theme.accent.opacity(scheme == .dark ? 0.32 : 0.22), level: mark.on ? 1 : 0))
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: mark.on ? 0.16 : 0.28), value: mark.on)
                .accessibilityIdentifier("citeMark")
        } else if #available(iOS 18.0, *), let find, case let shown = text(), case let ranges = AgentFind.ranges(of: find.query, in: shown), !ranges.isEmpty {
            let current = find.current.flatMap { AgentFind.isLine($0.line, shown) ? min($0.occ, ranges.count - 1) : nil }
            content
                .textRenderer(AgentFindRenderer(ranges: ranges, current: current, pop: popPhase))
                .accessibilityIdentifier(current == nil ? "findMark" : "findMarkCurrent")
                // Find moved onto this paragraph's match: it pops once. Built
                // only now (scrolled into view for it), it pops if the move
                // was a moment ago.
                .onChange(of: find.pop) { if current != nil { pop() } }
                .onAppear { if current != nil, Date().timeIntervalSince(find.popAt) < AgentFind.popLate { pop() } }
        } else {
            content
        }
    }
}

private extension CiteMarkable {
    /// One pop of the current match's mark; with Reduce Motion it stays
    /// still, marked.
    func pop() {
        guard !reduceMotion else { return }
        withAnimation(.linear(duration: AgentFind.popDuration)) { popPhase = popPhase.rounded(.down) + 1 }
    }
}

extension View {
    /// This text marks a cite's passage while its row is the jump's target.
    func citeMarkable(_ text: @escaping () -> String) -> some View { modifier(CiteMarkable(text: text)) }
}
