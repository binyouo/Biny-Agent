// A card's text is Markdown (X: @JonahFu: "opening a card doesn't render
// markdown"): written by hand, an issue synced in, an agent's last reply.
// The card's page draws it with the chat's MarkdownText, its source behind
// a pencil; a row in a column keeps to a quiet line with the syntax taken
// out, as the Mac's tiles and Android's do.

import SwiftUI

enum BoardText {
    /// The rules, in order, the same as the Mac's bdPlain and Android's
    /// BoardText.plain.
    private static let rules: [(NSRegularExpression, String)] = [
        (#"<!--[\s\S]*?-->"#, ""),                                  // an issue template's comments
        (#"(?m)^[ \t]*(```|~~~).*$"#, ""),                          // fence lines; the code stays
        (#"!\[([^\]]*)\]\([^)]*\)"#, ""),                           // images
        (#"\[([^\]]+)\]\([^)]*\)"#, "$1"),                          // links: their text
        (#"(?i)</?(details|summary|img|br|p|div|span|sub|sup|kbd|b|i|em|strong|a|picture|source|video|hr)\b[^>]*>"#, " "),
        (#"(?m)^[ \t]*([-*_][ \t]*){3,}$"#, ""),                    // rules
        (#"(?m)^[ \t]*#{1,6}[ \t]+"#, ""),                          // headings
        (#"(?m)^[ \t]*(>[ \t]?)+"#, ""),                            // quotes
        (#"(?m)^[ \t]*([-*+]|\d+[.)])[ \t]+(\[[ xX]\][ \t]+)?"#, ""), // list markers, task boxes
        (#"\*\*([^*\n]+)\*\*"#, "$1"),
        (#"__([^_\n]+)__"#, "$1"),
        (#"~~([^~\n]+)~~"#, "$1"),
        (#"\*([^*\s][^*\n]*)\*"#, "$1"),
        (#"`+"#, ""),
    ].map { (try! NSRegularExpression(pattern: $0.0), $0.1) }

    private final class Box { let value: String; init(_ v: String) { value = v } }
    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>()
        c.countLimit = 500
        return c
    }()

    /// A card's Markdown as one plain line for a row: no `**`, `#` or
    /// fences, a link its text. Rows redraw often, so it is kept.
    static func plain(_ markdown: String) -> String {
        let key = markdown as NSString
        if let hit = cache.object(forKey: key) { return hit.value }
        // A row shows a few lines; the head is enough.
        var s = String(markdown.prefix(4000))
        for (re, template) in rules {
            s = re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: template)
        }
        let value = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        cache.setObject(Box(value), forKey: key)
        return value
    }
}

/// The card's text on its page: drawn as the chat draws a reply, with a
/// pencil that turns it into its source; the source turns back once the
/// field lets go of the focus. A card with no text opens on the field.
struct BoardCardText: View {
    @Binding var text: String
    @Binding var editing: Bool
    @FocusState private var focused: Bool

    var body: some View {
        if editing {
            TextField("What to do", text: $text, axis: .vertical)
                .lineLimit(3...14)
                .focused($focused)
                .accessibilityIdentifier("boardCardSource")
                .onChange(of: focused) { _, now in
                    if !now, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { editing = false }
                }
        } else {
            MarkdownText(text: text.trimmingCharacters(in: .whitespacesAndNewlines))
                .equatable()
                .padding(.trailing, 30)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .topTrailing) {
                    Button {
                        editing = true
                        Task { @MainActor in focused = true }
                    } label: {
                        Image(systemName: "pencil")
                            .font(.body)
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(width: 30, height: 30, alignment: .topTrailing)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text("Edit"))
                    .accessibilityIdentifier("boardCardEdit")
                }
        }
    }
}
