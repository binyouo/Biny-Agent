// Code in a message you typed. Your bubble is the words as typed, not
// Markdown, but code reads as code there too, as on the desktop: a ```
// fence shows its lines in the code font on a faint wash, without the
// fence lines, and `inline code` its words without the backticks (Discord:
// humorce). Android does the same (UserCode.kt).

import SwiftUI

enum UserCode {
    struct Run: Equatable {
        var text: String
        var code: Bool
    }

    /// A message's words and its ``` fences, in order: a fence is a block
    /// of its own in the bubble, as in a reply, not lines of inline code
    /// (Discord: humorce). The line break on either side of a fence goes
    /// with it.
    enum Part: Equatable {
        case text(String)
        case fence(String)
    }

    /// `text` with Windows line ends as "\n". Swift reads "\r\n" as one
    /// Character, so a split on "\n" never saw them: a fence typed on
    /// Windows took the whole message for its opening line and drew an
    /// empty block (Discord: Taichi94).
    static func lf(_ text: String) -> String {
        guard text.utf8.contains(13) else { return text }
        return text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    }

    static func parts(_ text: String) -> [Part] {
        let text = lf(text)
        guard text.contains("```") || text.contains("~~~") else { return [.text(text)] }
        var out: [Part] = []
        var words: [Substring] = []
        var code: [Substring] = []
        var fence: Substring?
        func flushWords() {
            if !words.isEmpty { out.append(.text(words.joined(separator: "\n"))) }
            words = []
        }
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: { $0 == " " })
            if let marker = fence {
                if trimmed.hasPrefix(marker), trimmed.allSatisfy({ $0 == " " || $0 == "`" || $0 == "~" }) {
                    out.append(.fence(code.joined(separator: "\n")))
                    code = []
                    fence = nil
                } else {
                    code.append(line)
                }
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                flushWords()
                fence = trimmed.prefix(3)
                continue
            }
            words.append(line)
        }
        if fence != nil { out.append(.fence(code.joined(separator: "\n"))) }
        flushWords()
        return out.filter { if case .text(let t) = $0 { !t.isEmpty } else { true } }
    }

    /// `text` as plain and code runs, the fences and backticks taken out.
    static func runs(_ text: String) -> [Run] {
        let text = lf(text)
        guard text.contains("`") || text.contains("~~~") else { return [Run(text: text, code: false)] }
        var out: [Run] = []
        func add(_ s: String, code: Bool) {
            guard !s.isEmpty else { return }
            if let last = out.last, last.code == code { out[out.count - 1].text += s } else { out.append(Run(text: s, code: code)) }
        }
        var fence: Substring?
        var first = true
        var lastCode = false
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop(while: { $0 == " " })
            if let marker = fence {
                if trimmed.hasPrefix(marker), trimmed.allSatisfy({ $0 == " " || $0 == "`" || $0 == "~" }) {
                    fence = nil
                    continue
                }
                if !first { add("\n", code: lastCode) }
                add(String(line), code: true)
                first = false
                lastCode = true
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = trimmed.prefix(3)
                continue
            }
            if !first { add("\n", code: false) }
            first = false
            lastCode = false
            inline(String(line), add)
        }
        return out
    }

    /// One line's `code` spans, a backtick each side, as the desktop's.
    private static func inline(_ line: String, _ add: (String, Bool) -> Void) {
        var rest = Substring(line)
        while let open = rest.firstIndex(of: "`") {
            let after = rest.index(after: open)
            guard let close = rest[after...].firstIndex(of: "`"), close > after else { break }
            add(String(rest[..<open]), false)
            add(String(rest[after..<close]), true)
            rest = rest[rest.index(after: close)...]
        }
        add(String(rest), false)
    }

    /// `text` with its code set in the code font on `fill`.
    static func attributed(_ text: String, fill: Color) -> AttributedString {
        runs(text).reduce(into: AttributedString()) { acc, run in
            var s = AttributedString(run.text)
            if run.code {
                s.font = .code
                s.backgroundColor = fill
            }
            acc += s
        }
    }
}

/// A ``` fence in a message you typed: its lines in the code font on the
/// inline-code wash, one rounded block, hugging its code.
struct UserCodeBlock: View {
    let code: String

    var body: some View {
        Text(verbatim: code)
            .font(.code)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(Theme.Surface.inlineCode, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .citeMarkable { code }
    }
}
