// Quoting in an agent's chat. The agent takes only text, so a quote goes
// as a markdown blockquote on top of the message ("> …" lines, a blank
// line, then what was typed), the same as the desktop sends. The chat
// reads it back from that text alone: a quote whose passage is in an
// earlier agent message shows as that message's cite card, and the card
// jumps there; any other shows as a card with no source.
//
// The composer holds several quotes, as the desktop's does (X:
// @9Xiaorun80689): each Quote adds a card under the last, each with its
// own ×; they go out as consecutive blockquotes in the order added, and a
// message that opens with several shows a card for each.

import SwiftUI

/// The passage a message being written quotes, over the composer.
struct AgentQuote: Equatable, Identifiable {
    var cite: Cite
    /// The same passage of the same message is one card.
    var id: String { cite.messageId + "\u{0}" + text }
    /// The whole passage, as it goes in the blockquote (the cite keeps at
    /// most `Cite.textMax`).
    var text: String
}

enum HerdrQuote {
    /// The message sent: the passage as a blockquote, a blank line, then
    /// what was typed.
    static func compose(_ quote: String, message: String) -> String {
        compose([quote], message: message)
    }

    /// The message sent with several passages: each its own blockquote, in
    /// order, a blank line apart, then what was typed (the desktop's
    /// hdcCitesSend).
    static func compose(_ quotes: [String], message: String) -> String {
        let blocks = quotes.map(block).filter { !$0.isEmpty }
        let m = message.trimmingCharacters(in: .whitespacesAndNewlines)
        return (blocks + (m.isEmpty ? [] : [m])).joined(separator: "\n\n")
    }

    private static func block(_ quote: String) -> String {
        let lines = quote.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: .newlines)
        let block = lines.map { l in
            let t = l.trimmingCharacters(in: .whitespaces)
            return t.isEmpty ? ">" : "> " + t
        }.joined(separator: "\n")
        return quote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : block
    }

    /// A message that opens with blockquotes (a blank line apart): each
    /// passage, and the rest.
    static func splitAll(_ text: String) -> (quotes: [String], rest: String)? {
        var quotes: [String] = []
        var rest = text
        while let s = split(rest) {
            quotes.append(s.quote)
            rest = s.rest
        }
        return quotes.isEmpty ? nil : (quotes, rest)
    }

    /// q under the composer's other quotes, unless the same passage of the
    /// same message is there already.
    static func add(_ q: AgentQuote, to quotes: inout [AgentQuote]) {
        guard !quotes.contains(where: { $0.id == q.id }) else { return }
        quotes.append(q)
    }

    /// The quotes a message opens with, back over the composer: each with
    /// its source among the messages before it.
    @MainActor static func agentQuotes(_ quotes: [String], in earlier: ArraySlice<HerdrChatItem>, paneID: String) -> [AgentQuote] {
        quotes.map { AgentQuote(cite: cite(quote: $0, in: earlier, paneID: paneID), text: $0) }
    }

    /// A message that opens with a blockquote: its passage, and the rest.
    static func split(_ text: String) -> (quote: String, rest: String)? {
        var lines = text.trimmingCharacters(in: .newlines).replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")[...]
        var quoted: [String] = []
        while let l = lines.first, l.hasPrefix(">") {
            var s = l.dropFirst()
            if s.hasPrefix(" ") { s = s.dropFirst() }
            quoted.append(String(s))
            lines = lines.dropFirst()
        }
        let quote = quoted.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !quote.isEmpty else { return nil }
        return (quote, lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// Strips common Markdown syntax for "Copy as Plain Text" (mirrors desktop markdownToPlain).
    static func plainText(_ markdown: String) -> String {
        var s = markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "")
        s = s.replacingOccurrences(of: "```[A-Za-z0-9_+.-]*\\n?", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "```", with: "")
        s = s.replacingOccurrences(of: "`([^`]+)`", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "!\\[[^\\]]*\\]\\([^)]*\\)", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\[([^\\]]+)\\]\\(([^)]+)\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^>\\s?", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^#{1,6}\\s*", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "[*_]{1,3}([^*_]+)[*_]{1,3}", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^-\\s+", with: "• ", options: .regularExpression)
        s = s.replacingOccurrences(of: "(?m)^(\\d+)\\.\\s+", with: "$1) ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Whether plainText leaves anything of it. Asked by every turn on the
    /// page, so not by working it out: a letter with nothing before it but
    /// the marks of a heading, a list or a quote always stays.
    static func hasPlainText(_ markdown: String) -> Bool {
        let first = markdown.unicodeScalars.first { !"#>*_- \n".unicodeScalars.contains($0) }
        guard let first else { return !plainText(markdown).isEmpty }
        return CharacterSet.letters.contains(first) || !plainText(markdown).isEmpty
    }

    /// Whole-message Reply excerpt for the composer's cite card (as Biny's Reply does).
    static func replyQuote(id: String, text: String, paneID: String) -> AgentQuote? {
        let plain = plainText(text)
        let compact = Cite.flat(plain)
        guard !compact.isEmpty else { return nil }
        let excerpt = compact.count > Cite.textMax ? String(compact.prefix(Cite.textMax - 1)) + "…" : compact
        return AgentQuote(cite: Cite(messageId: id, threadId: paneID, text: excerpt), text: excerpt)
    }

    /// The citable body of an assistant reply or user message (stripping board context and leading cites).
    static func citableText(_ item: HerdrChatItem) -> String? {
        guard let raw = item.text, !raw.isEmpty else { return nil }
        switch item.kind {
        case .assistant: return raw
        case .user:
            guard !item.queued else { return nil }
            let (said, _) = BoardContext.split(AgentQueuedStack.display(raw))
            let body = splitAll(said)?.rest ?? said
            return body.isEmpty ? nil : body
        default: return nil
        }
    }

    /// The cite of each message that quotes, by its id: from the latest
    /// earlier agent or user message holding the whole passage, with its context
    /// there; with no such message, a cite with no source (no jump).
    @MainActor static func cites(in items: [HerdrChatItem], paneID: String) -> [String: [Cite]] {
        var out: [String: [Cite]] = [:]
        var sourceCount = 0
        var lastSourceId = ""
        var lastSourceHash = 0
        for (i, item) in items.enumerated() {
            if item.kind == .user, let text = item.text, mayStartWithQuote(text), let qs = splitAll(text)?.quotes {
                out[item.id] = qs.map { q in
                    let key = "\(paneID)\0\(item.id)\0\(q)\0\(sourceCount)\0\(lastSourceId)\0\(lastSourceHash)" as NSString
                    if let hit = citeCache.object(forKey: key) { return hit.cite }
                    let resolved = cite(quote: q, in: items[..<i], paneID: paneID)
                    citeCache.setObject(CiteBox(resolved), forKey: key)
                    return resolved
                }
            }
            if let body = citableText(item) {
                sourceCount += 1
                lastSourceId = item.id
                lastSourceHash = body.hashValue
            }
        }
        return out
    }

    private static func mayStartWithQuote(_ text: String) -> Bool {
        for c in text {
            if c.isNewline { continue }
            return c == ">"
        }
        return false
    }

    private final class CiteBox { let cite: Cite; init(_ c: Cite) { cite = c } }
    nonisolated(unsafe) private static let citeCache: NSCache<NSString, CiteBox> = {
        let c = NSCache<NSString, CiteBox>()
        c.countLimit = 512
        return c
    }()

    @MainActor static func cite(quote: String, in earlier: ArraySlice<HerdrChatItem>, paneID: String) -> Cite {
        let want = Cite.flat(quote)
        for item in earlier.reversed() {
            guard let text = citableText(item) else { continue }
            let entry = Self.shownEntry(text)
            guard entry.flat.contains(want) else { continue }
            if let c = Cite(quoting: quote, in: entry.shown, messageId: item.id, threadId: paneID) { return c }
        }
        return Cite(messageId: "", threadId: paneID, text: quote.count > Cite.textMax ? String(quote.prefix(Cite.textMax - 1)) + "…" : quote)
    }

    /// An agent message as the reader saw it (and selected from it), cached
    /// together with its whitespace-flattened form so repeated cite lookups
    /// never re-flatten the same message.
    private final class ShownEntry {
        let shown: String
        let flat: String
        init(_ s: String) {
            shown = s
            flat = Cite.flat(s)
        }
    }
    nonisolated(unsafe) private static let shownCache: NSCache<NSString, ShownEntry> = {
        let c = NSCache<NSString, ShownEntry>()
        c.countLimit = 512
        return c
    }()

    @MainActor private static func shownEntry(_ markdown: String) -> ShownEntry {
        let key = markdown as NSString
        if let hit = shownCache.object(forKey: key) { return hit }
        let entry = ShownEntry(SelectableText.styled(markdown).string)
        shownCache.setObject(entry, forKey: key)
        return entry
    }

    @MainActor static func shown(_ markdown: String) -> String {
        shownEntry(markdown).shown
    }
}

/// A passage picked in the pane's Files preview (FileQuoteSheet), on its
/// way to the pane's composer, as the desktop's dock sends it: Quote goes
/// over the composer and on top of the message as a blockquote ending with
/// where it is from; Add as Reference is a `path:line` file tile, sent in
/// front of the message like the composer's other files (the agent works
/// in that folder and reads the lines itself).
struct AgentFileQuote: Equatable {
    /// mention: the Files list's Add to Chat, "@path " where the caret
    /// would end, as the desktop dock's Mention in chat.
    enum Kind: Equatable { case quote, reference, mention }
    let token = UUID()
    var kind: Kind
    /// The file, relative to the pane's folder.
    var path: String
    /// 1-based, inclusive.
    var start: Int
    var end: Int
    var text: String

    /// Add to Chat from the Files list: a file, or a folder ("src/").
    static func mention(path: String, isDirectory: Bool) -> AgentFileQuote {
        AgentFileQuote(kind: .mention, path: isDirectory && !path.hasSuffix("/") ? path + "/" : path, start: 0, end: 0, text: "")
    }

    /// The desktop's outMention: "@path " after what is typed, quoted when
    /// the path has a space, so it stays one path.
    static func mentioning(_ path: String, after text: String) -> String {
        let p = path.contains(" ") || path.contains("\t") ? "\"" + path + "\"" : path
        var m = "@" + p + " "
        if !text.isEmpty, !text.hasSuffix(" "), !text.hasSuffix("\n") { m = " " + m }
        return text + m
    }

    /// "NOTES.md:3", "NOTES.md:3-5".
    var place: String { start > 0 ? path + ":" + (end > start ? "\(start)-\(end)" : "\(start)") : path }
    /// A reference tile's name: "NOTES.md L5", "SKILL.md L158-160".
    var tileName: String {
        let n = (path as NSString).lastPathComponent
        return start > 0 ? n + " L" + (end > start ? "\(start)-\(end)" : "\(start)") : n
    }

    /// The quote over the composer. Its text ends with where it is from,
    /// so the message reads "> passage", ">", "> — NOTES.md:3", then what
    /// was typed: the desktop's hdQuoteSend.
    func agentQuote(paneID: String) -> AgentQuote {
        let passage = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let shown = passage.count > Cite.textMax ? String(passage.prefix(Cite.textMax - 1)) + "…" : passage
        return AgentQuote(cite: Cite(messageId: "", threadId: paneID, text: shown), text: passage + "\n\n— " + place)
    }

    /// The lines a selection (UTF-16, in `text`) covers: 1-based, a
    /// trailing line break not counted as the next line.
    static func lines(of range: NSRange, in text: String) -> (start: Int, end: Int) {
        let ns = text as NSString
        let loc = min(max(range.location, 0), ns.length)
        var endLoc = min(loc + max(range.length, 0), ns.length)
        while endLoc > loc, ns.character(at: endLoc - 1) == 10 { endLoc -= 1 }
        func line(_ at: Int) -> Int {
            var n = 1
            var i = 0
            while i < at { if ns.character(at: i) == 10 { n += 1 }; i += 1 }
            return n
        }
        let start = line(loc)
        return (start, endLoc > loc ? line(endLoc - 1) : start)
    }
}

/// A cite's jump in an agent's chat: the cite, and a token so the same
/// card tapped twice jumps again.
struct AgentCiteJump: Equatable {
    let cite: Cite
    let token = UUID()
}

extension EnvironmentValues {
    /// Quote a passage of an agent message (from Select Text).
    @Entry var herdrQuote: ((AgentQuote) -> Void)? = nil
    /// The cites of each message in the chat that quotes, by its id, in
    /// the order its quotes open it.
    @Entry var herdrCites: [String: [Cite]] = [:]
    /// Quote a passage of a file in the pane's folder, or add it as a
    /// reference (the Files sheet's preview); nil where there is no pane
    /// composer, and the preview offers neither.
    @Entry var herdrFileQuote: ((AgentFileQuote) -> Void)? = nil
}
