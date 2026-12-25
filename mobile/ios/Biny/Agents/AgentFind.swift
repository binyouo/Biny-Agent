// Find in an agent's chat, after the desktop's (hdc_find.go): the bar
// takes the composer's place at the foot of the chat, counts the matches in
// what was said and what the agent answered, marks every one in the text
// and the current one stronger, and the chevrons step through them,
// scrolling each into view. Past the first loaded match it reads further
// back, a page at a time.

import SwiftUI

/// A match: the item (and so its row), the paragraph it is in as the row
/// shows it, and which of that paragraph's matches it is.
struct AgentFindHit: Equatable {
    var item: String
    var line: String
    var occ: Int
    /// How far down the item's text the match is (0...1), so a reply taller
    /// than the screen scrolls the match, not its middle, into view.
    var depth: Double
}

/// Set on the transcript while the bar is open; on the current match's row
/// it carries that match, and how many times the current match changed
/// (`pop`, last at `popAt`): its mark pops once each time.
struct AgentFindMark: Equatable {
    var query: String
    var current: AgentFindHit?
    var pop = 0
    var popAt = Date.distantPast
}

extension EnvironmentValues {
    @Entry var agentFindMark: AgentFindMark? = nil
}

enum AgentFind {
    /// The text as find compares it: a curly quote as the straight one
    /// typed for it, so "don't" finds a reply's "don’t" (T3Code #29802).
    /// One UTF-16 unit for one, so ranges stay put.
    static func fold(_ s: String) -> String {
        guard s.unicodeScalars.contains(where: { quotes[$0] != nil }) else { return s }
        var out = String.UnicodeScalarView()
        for u in s.unicodeScalars { out.append(quotes[u] ?? u) }
        return String(out)
    }

    private static let quotes: [Unicode.Scalar: Unicode.Scalar] = [
        "\u{2018}": "'", "\u{2019}": "'", "\u{201A}": "'", "\u{201B}": "'", "\u{2032}": "'",
        "\u{201C}": "\"", "\u{201D}": "\"", "\u{201E}": "\"", "\u{201F}": "\"", "\u{2033}": "\"",
    ]

    /// Where `query` is in `text` (UTF-16), ignoring case, accents and quote style.
    static func ranges(of query: String, in text: String) -> [NSRange] {
        let q = fold(query)
        guard !q.isEmpty, !text.isEmpty else { return [] }
        let t = fold(text) as NSString
        var out: [NSRange] = []
        var from = 0
        while from < t.length {
            let r = t.range(of: q, options: [.caseInsensitive, .diacriticInsensitive], range: NSRange(location: from, length: t.length - from))
            guard r.location != NSNotFound, r.length > 0 else { break }
            out.append(r)
            from = r.location + r.length
        }
        return out
    }

    /// Whether a paragraph as drawn is the line a match was counted in: the
    /// same words, give or take a list marker or the spaces around.
    static func isLine(_ line: String, _ paragraph: String) -> Bool {
        let a = line.trimmingCharacters(in: .whitespaces), b = paragraph.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty, !b.isEmpty else { return false }
        return a == b || a.hasSuffix(b) || b.hasSuffix(a)
    }

    /// The text of an item the bar searches: what its bubble or reply
    /// shows, a paragraph a line; nothing for steps, notices and the like.
    @MainActor static func shown(_ item: HerdrChatItem, cites: [String: [Cite]]) -> String? {
        guard let text = item.text, !text.isEmpty else { return nil }
        switch item.kind {
        case .user:
            // Board context folds away under the bubble: not searched.
            let text = BoardContext.split(AgentQueuedStack.display(text)).text
            // A quote on top shows as its card; the bubble is the rest.
            return cites[item.id] == nil ? text : HerdrQuote.splitAll(text)?.rest ?? text
        case .assistant:
            return SelectableText.styled(text).string
        default:
            return nil
        }
    }

    /// Every match in the items, oldest first. `shown` is the cache of each
    /// item's text as shown.
    @MainActor static func hits(_ query: String, in items: some Sequence<HerdrChatItem>, cites: [String: [Cite]], cache: ShownCache) -> [AgentFindHit] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        var out: [AgentFindHit] = []
        for item in items {
            guard let shown = cache.shown(item, cites: cites) else { continue }
            let total = max(1, (shown as NSString).length)
            var at = 0
            for line in shown.components(separatedBy: "\n") {
                for (k, r) in ranges(of: q, in: line).enumerated() {
                    out.append(AgentFindHit(item: item.id, line: line, occ: k, depth: Double(at + r.location) / Double(total)))
                }
                at += (line as NSString).length + 1
            }
        }
        return out
    }

    /// Each item's text as shown, read once per text: parsing every reply's
    /// markdown again on each letter typed would be most of the work.
    @MainActor final class ShownCache {
        private var map: [String: (text: String, cited: Bool, shown: String?)] = [:]

        func shown(_ item: HerdrChatItem, cites: [String: [Cite]]) -> String? {
            let text = item.text ?? "", cited = cites[item.id] != nil
            if let c = map[item.id], c.text == text, c.cited == cited { return c.shown }
            let s = AgentFind.shown(item, cites: cites)
            map[item.id] = (text, cited, s)
            return s
        }
    }

    /// The marks, as the desktop's (ux12_find.go): every match a clear
    /// yellow, the current one orange, bright in a dark theme so each shows
    /// at a glance (X: @JonahFu) and softer in a light one; the text on
    /// them is dark in both.
    static let all = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0xFACC15) : UIColor(hex: 0xFEF08A) })
    static let current = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: 0xFB923C) : UIColor(hex: 0xFDBA74) })
    static let ink = UIColor(hex: 0x1C1917)

    /// How long the current match's pop takes, and how long after the
    /// match changed a paragraph built only then (scrolled into view) may
    /// still start it.
    static let popDuration = 0.23
    static let popLate = 0.4

    /// The current mark's size at `phase` of its pop: up 8% in the first
    /// 80ms, back over the rest, both on a strong ease-out (quint, near
    /// cubic-bezier(.23, 1, .32, 1)). Whole numbers are at rest.
    static func popScale(_ phase: Double) -> CGFloat {
        let t = phase - phase.rounded(.down)
        guard t > 0 else { return 1 }
        let up = 80.0 / 230.0
        func out(_ x: Double) -> Double { 1 - pow(1 - min(max(x, 0), 1), 5) }
        let k = t < up ? out(t / up) : 1 - out((t - up) / (1 - up))
        return 1 + 0.08 * k
    }
}

/// Draws a rounded block behind each match of a text, the current one in
/// the stronger colour, then the text over it, dark on the marks. The
/// current block, its words with it, grows by `popScale(pop)`.
@available(iOS 18.0, *)
struct AgentFindRenderer: TextRenderer {
    var ranges: [NSRange]
    var current: Int?
    var pop: Double = 0

    var animatableData: Double {
        get { pop }
        set { pop = newValue }
    }

    /// Room for the current mark to grow past the text's bounds.
    var displayPadding: EdgeInsets { EdgeInsets(top: 4, leading: 6, bottom: 4, trailing: 6) }

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        let origin = layout.first?.first?.characterIndices.min()
        // Each glyph (a run's element is a one-glyph slice) with the match
        // it is in, -1 for none, and each match's block a line.
        var blocks: [(CGRect, Int)] = []
        var glyphs: [(Text.Layout.RunSlice, Int)] = []
        for line in layout {
            var rect: CGRect?, owner = -1
            func flush() {
                if let r = rect, owner >= 0 { blocks.append((r, owner)) }
                rect = nil
                owner = -1
            }
            for run in line {
                for g in run {
                    var at = -1
                    if let origin, let c = g.characterIndices.first {
                        let o = origin.distance(to: c)
                        at = ranges.firstIndex { NSLocationInRange(o, $0) } ?? -1
                    }
                    if at != owner { flush() }
                    if at >= 0 {
                        let b = g.typographicBounds.rect
                        rect = rect.map { $0.union(b) } ?? b
                        owner = at
                    }
                    glyphs.append((g, at))
                }
            }
            flush()
        }
        var inked = ctx
        let ink = Self.ink
        inked.addFilter(.colorMatrix(ink))
        let scale = AgentFind.popScale(pop)
        let shape = RoundedRectangle(cornerRadius: 3, style: .continuous)
        func mark(_ r: CGRect) -> CGRect { r.insetBy(dx: -1.5, dy: -1) }
        for (r, i) in blocks where r.width > 0 && i != current {
            ctx.fill(shape.path(in: mark(r)), with: .color(AgentFind.all))
        }
        for (g, o) in glyphs where o != current {
            if o >= 0 { inked.draw(g) } else { ctx.draw(g) }
        }
        // The current match last, over its neighbours while it is bigger,
        // each of its blocks (one a line) grown about its middle.
        for (r, i) in blocks where r.width > 0 && i == current {
            var c = ctx
            if scale != 1 {
                c.translateBy(x: r.midX, y: r.midY)
                c.scaleBy(x: scale, y: scale)
                c.translateBy(x: -r.midX, y: -r.midY)
            }
            c.fill(shape.path(in: mark(r)), with: .color(AgentFind.current))
            c.addFilter(.colorMatrix(ink))
            for (g, o) in glyphs where o == i && r.contains(CGPoint(x: g.typographicBounds.rect.midX, y: g.typographicBounds.rect.midY)) {
                c.draw(g)
            }
        }
    }

    /// The marks' text: every colour drawn as the ink, its coverage kept.
    private static let ink: ColorMatrix = {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        AgentFind.ink.getRed(&r, green: &g, blue: &b, alpha: &a)
        var m = ColorMatrix()
        m.r1 = 0; m.r2 = 0; m.r3 = 0; m.r4 = 0; m.r5 = Float(r)
        m.g1 = 0; m.g2 = 0; m.g3 = 0; m.g4 = 0; m.g5 = Float(g)
        m.b1 = 0; m.b2 = 0; m.b3 = 0; m.b4 = 0; m.b5 = Float(b)
        return m
    }()
}

/// The bar at the foot of the chat while finding.
struct AgentFindBar: View {
    @Binding var query: String
    /// The current match and how many there are; nil index: none.
    let index: Int?
    let count: Int
    /// Earlier messages not loaded yet, which going up reads.
    let hasOlder: Bool
    let loadingOlder: Bool
    let focusRequest: Int
    let step: (Int) -> Void
    let close: () -> Void
    @FocusState private var focused: Bool

    private var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.tertiary)
                TextField("Find in Chat", text: $query)
                    .focused($focused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    // Return walks back through the chat, the way it is read
                    // from its end; the field keeps the keyboard.
                    .onSubmit {
                        step(-1)
                        focused = true
                    }
                    .accessibilityIdentifier("agentFindField")
                if searching {
                    Group {
                        if loadingOlder {
                            ProgressView().controlSize(.mini)
                        } else if let index, count > 0 {
                            Text(verbatim: "\(index + 1)/\(count)")
                        } else {
                            Text("No matches")
                        }
                    }
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(count == 0 && !loadingOlder ? Theme.Text.destructive : Theme.Text.secondary)
                    .lineLimit(1)
                    .fixedSize()
                    .accessibilityIdentifier("agentFindCount")
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .floatingChrome(Capsule(), interactive: false)
            HStack(spacing: 0) {
                stepButton("chevron.up", label: "Previous Match", by: -1, enabled: searching && (count > 0 || hasOlder))
                    .keyboardShortcut("g", modifiers: [.command, .shift])
                stepButton("chevron.down", label: "Next Match", by: 1, enabled: searching && count > 0)
                    .keyboardShortcut("g", modifiers: .command)
            }
            .frame(height: 44)
            .floatingChrome(Capsule(), interactive: false)
            Button {
                Haptics.selection()
                close()
            } label: {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .floatingChrome(Circle())
            .keyboardShortcut(.cancelAction)
            .accessibilityLabel("Done")
            .accessibilityIdentifier("agentFindDone")
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, 8)
        .onAppear { focused = true }
        .onChange(of: focusRequest) { focused = true }
    }

    private func stepButton(_ symbol: String, label: LocalizedStringKey, by d: Int, enabled: Bool) -> some View {
        Button {
            Haptics.selection()
            step(d)
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(enabled ? Theme.Text.primary : Theme.Text.tertiary)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .disabled(!enabled)
        .accessibilityLabel(label)
    }
}
