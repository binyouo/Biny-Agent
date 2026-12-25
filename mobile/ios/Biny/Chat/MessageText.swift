// What a message really contains once the machine blocks are peeled off. The composer and the server wrap
// the typed text in a few machine blocks — a quoted file range, hidden
// app-shot context, a picked UI element, injected `<system-reminder>`
// notices — and mention objects as `@[label](biny://…)`. Rendered raw
// they read as garbage; this mirrors the desktop's pipeline
// (ChatMessageCard: parseQuoteFromText, stripAppshotBlocks,
// stripElementPickBlocks, splitSystemReminders, segmentUserText).

import Foundation
import os

enum MessageText {
    struct Quote: Equatable {
        let filePath: String
        let startLine: Int
        let endLine: Int
        let content: String
    }

    /// A hidden block shown as a collapsible note.
    struct Note: Equatable, Identifiable {
        enum Kind: Equatable { case reminder, pickedElement }
        let id: Int
        let kind: Kind
        let content: String

        var label: String { kind == .reminder ? String(localized: "System note") : String(localized: "Picked element") }
        var symbol: String { kind == .reminder ? "info.circle" : "scope" }
        /// The collapsed one-liner: what was asked of a picked element,
        /// otherwise the first line.
        var summary: String {
            let lines = content.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
            if kind == .pickedElement, let ask = lines.first(where: { $0.lowercased().hasPrefix("requested change:") }) {
                let v = ask.dropFirst("requested change:".count).trimmingCharacters(in: .whitespaces)
                let unquoted = v.hasPrefix("\"") && v.hasSuffix("\"") && v.count >= 2 ? String(v.dropFirst().dropLast()) : v
                if !unquoted.isEmpty { return unquoted }
            }
            return lines.first(where: { !$0.isEmpty }) ?? label
        }
    }

    /// An annotate-to-edit request: numbered, coloured marks on an image
    /// (or a diagram) with what to change at each.
    struct ImageEdit: Equatable {
        struct Region: Equatable, Identifiable {
            let index: Int
            let colorHex: String
            let label: String
            var id: Int { index }
        }
        let regions: [Region]
        let note: String?
        let isDiagram: Bool
    }

    /// An element picked in the preview, with what to do to it.
    struct PickedElement: Equatable, Identifiable {
        let id: Int
        let label: String
        let source: String?
        let box: String?
        let change: String?
        let thumbnail: String?
    }

    /// A run of the visible text: plain, an inline object mention, or a
    /// skill picked with `/`.
    enum Segment: Equatable {
        case text(String)
        case ref(label: String, uri: String)
        case skill(String)
    }

    struct Parsed: Equatable {
        var quote: Quote?
        var notes: [Note] = []
        var segments: [Segment] = []
        /// Set when the message is an annotate-to-edit request; the typed
        /// text then only restates the card and stays hidden.
        var imageEdit: ImageEdit?
        var pickedElements: [PickedElement] = []
        /// The visible text with mentions flattened to `@label` and skills
        /// to their names.
        var plain: String {
            segments.map {
                switch $0 {
                case .text(let s): s
                case .ref(let label, _): "@" + label
                case .skill(let name): name
                }
            }.joined()
        }
        var isEmpty: Bool { quote == nil && notes.isEmpty && plain.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private final class Box { let parsed: Parsed; init(_ p: Parsed) { parsed = p } }
    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let c = NSCache<NSString, Box>(); c.countLimit = 1000; return c
    }()

    /// `parse`, remembered by text: a user row runs it on every render and
    /// it compiles half a dozen regexes, which on a long thread added up to
    /// a visible stall each time rows scrolled back in.
    /// `skills`: the message's `metadata.slashSelectedSkills` names, whose
    /// `<name>` tokens become `.skill` segments.
    static func parse(_ raw: String, skills: Set<String> = []) -> Parsed {
        let key = (skills.isEmpty ? raw : skills.sorted().joined(separator: "\u{0}") + "\u{1}" + raw) as NSString
        if let hit = cache.object(forKey: key) { return hit.parsed }
        let parsed = parseUncached(raw, skills: skills)
        cache.setObject(Box(parsed), forKey: key)
        return parsed
    }

    private static func parseUncached(_ raw: String, skills: Set<String>) -> Parsed {
        var out = Parsed()
        var text = raw
        if let (q, rest) = takeQuote(text) { out.quote = q; text = rest }
        text = extract(tag: "picked-element", from: text, kind: .pickedElement, into: &out.notes)
        text = strip(tag: "appshot", from: text)
        text = extract(tag: "system-reminder", from: text, kind: .reminder, into: &out.notes)
        // Reminders that carry a machine marker become cards, not notes.
        out.notes.removeAll { note in
            guard note.kind == .reminder else { return false }
            if let edit = imageEdit(in: note.content) { out.imageEdit = edit; return true }
            if let els = pickedElements(in: note.content) { out.pickedElements += els; return true }
            return false
        }
        text = collapseBlankLines(text).trimmingCharacters(in: .whitespacesAndNewlines)
        out.segments = segments(of: text, skills: skills)
        return out
    }

    // MARK: Markers

    /// The JSON on a reminder's first line after `<prefix>:`, if that is what it starts with.
    private static func marker(_ prefix: String, in content: String) -> JSONValue? {
        let t = content.drop(while: { $0.isWhitespace })
        guard t.hasPrefix(prefix + ":") else { return nil }
        let line = t.dropFirst(prefix.count + 1).split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
        return JSONValue.parse(String(line))
    }

    static func imageEdit(in content: String) -> ImageEdit? {
        let (json, diagram): (JSONValue?, Bool) = {
            if let j = marker("biny-image-edit", in: content) { return (j, false) }
            if let j = marker("biny-mermaid-edit", in: content) { return (j, true) }
            return (nil, false)
        }()
        guard let json, let rs = json["r"]?.array else { return nil }
        let regions = rs.compactMap { r -> ImageEdit.Region? in
            guard let i = r["i"]?.int else { return nil }
            return ImageEdit.Region(index: i, colorHex: r["c"]?.string ?? "#ef4444", label: r["l"]?.string ?? "")
        }
        let note = json["n"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ImageEdit(regions: regions, note: (note?.isEmpty ?? true) ? nil : note, isDiagram: diagram)
    }

    static func pickedElements(in content: String) -> [PickedElement]? {
        guard let json = marker("biny-picked-elements", in: content), let els = json["els"]?.array else { return nil }
        return els.enumerated().map { i, e in
            PickedElement(
                id: i,
                label: e["l"]?.string ?? e["t"]?.string ?? "element",
                source: e["src"]?.string,
                box: e["b"]?.string,
                change: e["n"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                thumbnail: e["sh"]?.string
            )
        }
    }

    // MARK: Precompiled regexes (avoid per-call Swift Regex bytecode compilation)

    private static let fullQuoteRe = try! NSRegularExpression(
        pattern: #"^<quote><file_path>([\s\S]*?)</file_path><start_line>(\d+)</start_line><end_line>(\d+)</end_line><content>([\s\S]*?)</content></quote>"#
    )
    private static let legacyQuoteRe = try! NSRegularExpression(
        pattern: #"^<quote><file_path>([\s\S]*?)</file_path><content>([\s\S]*?)</content></quote>"#
    )
    private static let pickedElementRe = try! NSRegularExpression(pattern: #"\s*<picked-element\b[^>]*>([\s\S]*?)</picked-element>\s*"#)
    private static let systemReminderRe = try! NSRegularExpression(pattern: #"\s*<system-reminder\b[^>]*>([\s\S]*?)</system-reminder>\s*"#)
    private static let appshotRe = try! NSRegularExpression(pattern: #"\s*<appshot\b[^>]*>[\s\S]*?</appshot>\s*"#)
    private static let blankLinesRe = try! NSRegularExpression(pattern: #"\n{3,}"#)
    private static let mentionRe = try! NSRegularExpression(pattern: #"@\[([^\]\n]{1,200})\]\((biny://[^\s()]+)\)"#)
    private static let skillTagRe = try! NSRegularExpression(pattern: #"<([^>\n]+)>"#)
    private static let ansiRe = try! NSRegularExpression(
        pattern: #"[\x{1B}\x{9B}][\[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PR-TZcf-ntqry=><~]"#
    )
    private static let toolPlaceholderRe = try! NSRegularExpression(
        pattern: #"^[ \t]*\*?[ \t]*\[Tool:[ \t]*[\w.\- ]+\][ \t]*\*?[ \t]*$"#,
        options: [.anchorsMatchLines]
    )

    // MARK: Pieces

    private static func takeQuote(_ text: String) -> (Quote, String)? {
        guard text.hasPrefix("<quote><file_path>") else { return nil }
        let fullRange = NSRange(text.startIndex..., in: text)
        if let m = fullQuoteRe.firstMatch(in: text, options: [.anchored], range: fullRange),
           let whole = Range(m.range, in: text),
           let fp = Range(m.range(at: 1), in: text),
           let sl = Range(m.range(at: 2), in: text),
           let el = Range(m.range(at: 3), in: text),
           let body = Range(m.range(at: 4), in: text) {
            let q = Quote(filePath: String(text[fp]), startLine: Int(text[sl]) ?? 1, endLine: Int(text[el]) ?? 1, content: String(text[body]))
            return (q, String(text[whole.upperBound...]))
        }
        if let m = legacyQuoteRe.firstMatch(in: text, options: [.anchored], range: fullRange),
           let whole = Range(m.range, in: text),
           let fp = Range(m.range(at: 1), in: text),
           let body = Range(m.range(at: 2), in: text) {
            let q = Quote(filePath: String(text[fp]), startLine: 1, endLine: 1, content: String(text[body]))
            return (q, String(text[whole.upperBound...]))
        }
        return nil
    }

    private static let dynamicTagExtractCache = OSAllocatedUnfairLock(initialState: [String: NSRegularExpression]())
    private static let dynamicTagStripCache = OSAllocatedUnfairLock(initialState: [String: NSRegularExpression]())

    private static func tagExtractRegex(_ tag: String) -> NSRegularExpression {
        switch tag {
        case "picked-element": return pickedElementRe
        case "system-reminder": return systemReminderRe
        default:
            return dynamicTagExtractCache.withLock { cache in
                if let hit = cache[tag] { return hit }
                if cache.count >= 64 { cache.removeAll(keepingCapacity: true) }
                let re = try! NSRegularExpression(pattern: #"\s*<"# + tag + #"\b[^>]*>([\s\S]*?)</"# + tag + #">\s*"#)
                cache[tag] = re
                return re
            }
        }
    }

    /// Cut every `<tag …>…</tag>` block out, keeping its body as a note.
    private static func extract(tag: String, from text: String, kind: Note.Kind, into notes: inout [Note]) -> String {
        guard text.contains("<\(tag)") else { return text }
        let re = tagExtractRegex(tag)
        let matches = re.matches(in: text, range: NSRange(text.startIndex..., in: text))
        guard !matches.isEmpty else { return text }
        var result = ""
        result.reserveCapacity(text.utf8.count)
        var cursor = text.startIndex
        for m in matches {
            guard let whole = Range(m.range, in: text), let inner = Range(m.range(at: 1), in: text) else { continue }
            result += text[cursor..<whole.lowerBound]
            result += "\n"
            let body = stripANSI(String(text[inner])).trimmingCharacters(in: .whitespacesAndNewlines)
            if !body.isEmpty { notes.append(Note(id: notes.count, kind: kind, content: body)) }
            cursor = whole.upperBound
        }
        result += text[cursor...]
        return result
    }

    private static func strip(tag: String, from text: String) -> String {
        guard text.contains("<\(tag)") else { return text }
        let re: NSRegularExpression
        if tag == "appshot" {
            re = appshotRe
        } else {
            re = dynamicTagStripCache.withLock { cache in
                if let hit = cache[tag] { return hit }
                if cache.count >= 64 { cache.removeAll(keepingCapacity: true) }
                let compiled = try! NSRegularExpression(pattern: #"\s*<"# + tag + #"\b[^>]*>[\s\S]*?</"# + tag + #">\s*"#)
                cache[tag] = compiled
                return compiled
            }
        }
        return re.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "\n")
    }

    private static func collapseBlankLines(_ s: String) -> String {
        guard s.contains("\n\n\n") else { return s }
        return blankLinesRe.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "\n\n")
    }

    /// `@[label](biny://kind/id)` mentions and `<skill>` tokens become
    /// chips; everything else is text. A skill token is one the desktop
    /// composer inserted for a `/` pick: only names in `skills` (the
    /// message's `metadata.slashSelectedSkills`) count, so other `<…>`
    /// stays text. Mirrors segmentUserText (src/lib/references/userText.ts).
    static func segments(of text: String, skills: Set<String> = []) -> [Segment] {
        let hasRefs = text.contains("](biny://")
        let hasSkills = !skills.isEmpty && text.contains("<")
        guard hasRefs || hasSkills else { return text.isEmpty ? [] : [.text(text)] }
        let fullRange = NSRange(text.startIndex..., in: text)
        var markers: [(range: Range<String.Index>, seg: Segment)] = []
        if hasRefs {
            for m in mentionRe.matches(in: text, range: fullRange) {
                guard let whole = Range(m.range, in: text),
                      let label = Range(m.range(at: 1), in: text),
                      let uri = Range(m.range(at: 2), in: text) else { continue }
                markers.append((whole, .ref(label: String(text[label]), uri: String(text[uri]))))
            }
        }
        if hasSkills {
            let refs = markers.map(\.range)
            for m in skillTagRe.matches(in: text, range: fullRange) {
                guard let whole = Range(m.range, in: text), let inner = Range(m.range(at: 1), in: text) else { continue }
                let name = String(text[inner])
                guard skills.contains(name) else { continue }
                // A `<…>` inside a mention's uri is part of the mention.
                if refs.contains(where: { whole.lowerBound >= $0.lowerBound && whole.upperBound <= $0.upperBound }) { continue }
                markers.append((whole, .skill(name)))
            }
            markers.sort { $0.range.lowerBound < $1.range.lowerBound }
        }
        var out: [Segment] = []
        var cursor = text.startIndex
        for (range, seg) in markers {
            if range.lowerBound > cursor { out.append(.text(String(text[cursor..<range.lowerBound]))) }
            out.append(seg)
            cursor = range.upperBound
        }
        if cursor < text.endIndex { out.append(.text(String(text[cursor...]))) }
        return out
    }

    /// Terminal colour codes leak into pasted tool output; drop them.
    static func stripANSI(_ s: String) -> String {
        guard s.contains("\u{1B}") || s.contains("\u{9B}") else { return s }
        return ansiRe.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "")
    }

    /// What a reply's text part shows: no narrated tool calls, no Christmas
    /// marker (the row hangs the stocking there).
    static func replyWords(_ text: String) -> String {
        stripToolPlaceholderLines(Christmas.words(text))
    }

    /// Some models narrate a tool call as a literal `*[Tool: bash]*` line
    /// instead of calling it. Real calls render as cards; the narration is noise.
    static func stripToolPlaceholderLines(_ text: String) -> String {
        guard text.contains("[Tool:") else { return text }
        let stripped = toolPlaceholderRe.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
        return collapseBlankLines(stripped)
    }
}
