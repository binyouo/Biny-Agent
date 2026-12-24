// A pane's screen laid out again at the phone's width. Lines the Mac's pane
// wrapped (the terminal's own soft wrap, or a TUI wrapping its paragraphs)
// are joined back into paragraphs, then wrapped at the phone's columns,
// keeping each paragraph's hanging indent, colors and styles.

import Foundation

nonisolated enum TerminalReflow {
    private enum Token {
        case escape(String)
        case char(Character, width: Int)
    }

    /// A space drawn on a background, such as the empty part of a meter or
    /// the padding of a highlighted tab: it shows, so it is never a place to
    /// break or a gap to close.
    private static let painted: Character = "\u{00A0}"

    /// What a meter is drawn with.
    private static let barCells: Set<Character> = ["█", "▉", "▊", "▋", "▌", "▍", "▎", "▏", "░", "▒", "▓", painted]

    /// Box edges and rules: such lines are drawn, not written, so they are
    /// never joined to their neighbours.
    private static let boxLeading: Set<Character> = ["│", "┃", "║", "╭", "╮", "╰", "╯", "├", "┤", "┌", "┐", "└", "┘", "─", "━", "═", "▐", "▌", "█", painted]
    private static let boxTrailing: Set<Character> = ["│", "┃", "║", "╮", "╯", "┐", "┘", "┤", "─", "━", "═"]

    private struct Line {
        var tokens: [Token]

        init(_ tokens: [Token]) { self.tokens = tokens }

        init(parsing raw: Substring) {
            var tokens: [Token] = []
            var it = Array(raw)
            if it.last == "\r" { it.removeLast() }
            var i = 0
            while i < it.count {
                let c = it[i]
                if c == "\u{1B}" {
                    var j = i + 1
                    if j < it.count, it[j] == "[" {
                        j += 1
                        while j < it.count, !(it[j].asciiValue.map { (0x40...0x7E).contains($0) } ?? false) { j += 1 }
                        j += 1
                    } else if j < it.count, it[j] == "]" {
                        while j < it.count, it[j] != "\u{07}", !(it[j] == "\u{1B}" && j + 1 < it.count && it[j + 1] == "\\") { j += 1 }
                        j += it.indices.contains(j) && it[j] == "\u{1B}" ? 2 : 1
                    } else {
                        j += 1
                    }
                    j = min(j, it.count)
                    tokens.append(.escape(String(it[i..<j])))
                    i = j
                    continue
                }
                if c != "\r" { tokens.append(.char(c, width: TerminalCells.width(of: c))) }
                i += 1
            }
            self.tokens = tokens
        }

        var chars: [(Character, Int)] {
            tokens.compactMap { if case .char(let c, let w) = $0 { (c, w) } else { nil } }
        }

        var text: String { tokens.map { if case .escape(let e) = $0 { e } else if case .char(let c, _) = $0 { String(c) } else { "" } }.joined() }

        /// Cells up to the last character that isn't a space.
        var width: Int {
            let cs = chars
            guard let last = cs.lastIndex(where: { $0.0 != " " && $0.0 != TerminalReflow.painted }) else { return 0 }
            return cs[...last].reduce(0) { $0 + $1.1 }
        }

        var isBlank: Bool { chars.allSatisfy { $0.0 == " " } }

        var indent: Int { chars.prefix { $0.0 == " " }.count }

        var isBoxy: Bool {
            let cs = chars.map(\.0).filter { $0 != " " }
            guard let first = cs.first, let last = cs.last else { return false }
            return TerminalReflow.boxLeading.contains(first) || TerminalReflow.boxTrailing.contains(last)
        }

        /// Where the text starts after a list marker (`⏺ `, `- `, `1. `,
        /// `⎿  `), so wrapped lines line up under it.
        var textStart: Int {
            let cs = chars.map(\.0)
            let start = indent
            var end = start
            while end < cs.count, cs[end] != " " { end += 1 }
            let marker = String(cs[start..<end])
            guard end < cs.count, !marker.isEmpty,
                  marker.wholeMatch(of: /\d{1,3}[.)]|[^\p{L}\p{N}]{1,2}/) != nil else { return start }
            var text = end
            while text < cs.count, cs[text] == " " { text += 1 }
            return text < cs.count ? text : start
        }

        /// The cells the first word takes: what didn't fit on the line above
        /// if this one is its continuation. A wide (CJK) character is a word
        /// by itself.
        var firstWord: (width: Int, wide: Bool) {
            let cs = chars.drop { $0.0 == " " }
            guard let first = cs.first else { return (0, false) }
            if first.1 == 2 { return (2, true) }
            return (cs.prefix { $0.0 != " " && $0.1 == 1 }.reduce(0) { $0 + $1.1 }, false)
        }

        var endsWide: Bool { chars.last { $0.0 != " " }?.1 == 2 }

        func trimmingTrailingSpaces() -> Line {
            var t = tokens
            // Drop trailing spaces, keeping escapes that follow them.
            var kept: [Token] = []
            while let last = t.last {
                if case .char(let c, _) = last, c == " " || c == TerminalReflow.painted { t.removeLast(); continue }
                if case .escape = last { kept.insert(last, at: 0); t.removeLast(); continue }
                break
            }
            return Line(t + kept)
        }

        func droppingIndent(_ n: Int) -> [Token] {
            var left = n
            return tokens.filter { tok in
                if left > 0, case .char(" ", _) = tok { left -= 1; return false }
                return true
            }
        }
    }

    /// `raw` as the pane drew it at `paneColumns`, laid out at `width`.
    static func reflow(_ raw: String, paneColumns: Int, to width: Int) -> String {
        guard width >= 8 else { return raw }
        let rows = paintingSpaces(raw).split(separator: "\n", omittingEmptySubsequences: false).map(Line.init(parsing:))
        // A TUI often wraps a little short of the pane's edge: the widest
        // written line says where.
        let written = rows.filter { !$0.isBoxy }.map(\.width).max() ?? paneColumns
        let wrapAt = max(1, min(paneColumns, written >= paneColumns * 3 / 5 ? written : paneColumns))
        let slack = 3

        var out: [String] = []
        var i = 0
        while i < rows.count {
            var line = rows[i]
            if line.isBoxy {
                out.append(contentsOf: wrap(fitBox(line, to: width), hang: 0, width: width))
                i += 1
                continue
            }
            var hang = line.textStart
            var row = line
            while i + 1 < rows.count {
                let next = rows[i + 1]
                guard !next.isBlank, !next.isBoxy else { break }
                let rowWidth = row.width
                // The terminal's own wrap: the row filled the pane, and the
                // rest went on the next row from its first column.
                let soft = rowWidth >= paneColumns && next.indent == 0
                if soft {
                    hang = 0
                } else {
                    // A TUI's wrap: what follows lines up under the text, is
                    // no new list item, and its first word didn't fit.
                    guard next.indent == hang, next.textStart == next.indent else { break }
                    let word = next.firstWord
                    let need = (word.wide || row.endsWide ? 0 : 1) + word.width
                    guard rowWidth + need > wrapAt - slack else { break }
                }
                var tokens = soft ? line.tokens : line.trimmingTrailingSpaces().tokens
                if !soft, !(next.firstWord.wide || row.endsWide) { tokens.append(.char(" ", width: 1)) }
                tokens += next.droppingIndent(soft ? 0 : hang)
                line = Line(tokens)
                row = next
                i += 1
            }
            out.append(contentsOf: wrap(line.trimmingTrailingSpaces(), hang: min(hang, width / 3), width: width))
            i += 1
        }
        return out.joined(separator: "\n")
    }

    /// `raw` with each space drawn on a background (or in reverse video)
    /// made `painted`, the style carried from line to line.
    static func paintingSpaces(_ raw: String) -> String {
        guard raw.contains("\u{1B}[") else { return raw }
        var bg = false
        var reverse = false
        func apply(_ params: Substring) {
            let ps = params.split(separator: ";", omittingEmptySubsequences: false)
            var k = 0
            while k < ps.count {
                // `48:5:102` carries its color in one parameter, `48;5;102` in the next ones.
                let colon = ps[k].contains(":")
                let code = Int(ps[k].split(separator: ":").first ?? "") ?? 0
                let skip = !colon && k + 1 < ps.count ? (ps[k + 1] == "5" ? 2 : 4) : 0
                switch code {
                case 0: bg = false; reverse = false
                case 7: reverse = true
                case 27: reverse = false
                case 40...47, 100...107: bg = true
                case 49: bg = false
                case 48: bg = true; k += skip
                case 38, 58: k += skip
                default: break
                }
                k += 1
            }
        }
        let cs = Array(raw)
        var out = ""
        out.reserveCapacity(raw.utf8.count)
        var i = 0
        while i < cs.count {
            let c = cs[i]
            if c == "\u{1B}", i + 1 < cs.count, cs[i + 1] == "[" {
                var j = i + 2
                while j < cs.count, !(cs[j].asciiValue.map { (0x40...0x7E).contains($0) } ?? false) { j += 1 }
                if j < cs.count, cs[j] == "m" { apply(Substring(String(cs[(i + 2)..<j]))) }
                j = min(j + 1, cs.count)
                out.append(contentsOf: cs[i..<j])
                i = j
                continue
            }
            out.append(c == " " && (bg || reverse) ? painted : c)
            i += 1
        }
        return out
    }

    /// A meter wider than the phone: shrunk to fit, keeping evenly spaced
    /// cells so it stays as full as it was.
    private static func shrinkingBars(_ line: Line, to width: Int) -> Line {
        var excess = line.width - width
        guard excess > 0 else { return line }
        var runs: [[Int]] = []
        var run: [Int] = []
        for (k, tok) in line.tokens.enumerated() {
            guard case .char(let c, _) = tok else { continue }
            if barCells.contains(c) { run.append(k) } else {
                if run.count >= 10 { runs.append(run) }
                run = []
            }
        }
        if run.count >= 10 { runs.append(run) }
        var drop = Set<Int>()
        for run in runs.sorted(by: { $0.count > $1.count }) where excess > 0 {
            let keep = max(8, run.count - excess)
            guard keep < run.count else { continue }
            let kept = Set((0..<keep).map { run[$0 * run.count / keep] })
            drop.formUnion(run.filter { !kept.contains($0) })
            excess -= run.count - keep
        }
        guard !drop.isEmpty else { return line }
        return Line(line.tokens.enumerated().filter { !drop.contains($0.offset) }.map(\.element))
    }

    /// A boxed line made to fit: rules shortened and the padding before
    /// the right edge taken in.
    private static func fitBox(_ line: Line, to width: Int) -> Line {
        var fitted = Line(parsing: Substring(line.text.fittingRules(to: width))).trimmingTrailingSpaces()
        var excess = fitted.width - width
        guard excess > 0, let edge = fitted.tokens.lastIndex(where: { if case .char(let c, _) = $0 { boxTrailing.contains(c) } else { false } }) else {
            return fitted
        }
        var k = edge - 1
        var gap: [Int] = []
        while k >= 0 {
            if case .char(" ", _) = fitted.tokens[k] { gap.append(k) } else if case .char = fitted.tokens[k] { break }
            k -= 1
        }
        for idx in gap.dropLast().prefix(excess) {
            fitted.tokens.remove(at: idx)
            excess -= 1
        }
        return fitted
    }

    /// A line too wide for the phone with wide gaps in it, such as a prompt
    /// with a part pushed to the right edge: the widest gaps close to two
    /// spaces, as far as it takes to fit.
    private static func closingGaps(_ line: Line, to width: Int) -> Line {
        var excess = line.width - width
        guard excess > 0 else { return line }
        let lead = line.tokens.firstIndex { if case .char(" ", _) = $0 { false } else if case .char = $0 { true } else { false } } ?? 0
        var gaps: [[Int]] = []
        var run: [Int] = []
        for (k, tok) in line.tokens.enumerated() where k >= lead {
            guard case .char(let c, _) = tok else { continue }
            if c == " " { run.append(k) } else {
                if run.count >= 4 { gaps.append(run) }
                run = []
            }
        }
        guard !gaps.isEmpty else { return line }
        var drop = Set<Int>()
        for gap in gaps.sorted(by: { $0.count > $1.count }) where excess > 0 {
            let cut = min(excess, gap.count - 2)
            drop.formUnion(gap.prefix(cut))
            excess -= cut
        }
        return Line(line.tokens.enumerated().filter { !drop.contains($0.offset) }.map(\.element))
    }

    /// One logical line broken into rows of at most `width` cells, at
    /// spaces where it can and around wide characters, each continuation
    /// indented by `hang`.
    private static func wrap(_ line: Line, hang: Int, width: Int) -> [String] {
        let line = closingGaps(shrinkingBars(line, to: width), to: width)
        guard line.width > width else { return [line.text] }
        var rows: [String] = []
        var current: [Token] = []
        var used = 0
        // Where the next row could start: the token index, and whether the
        // token before it is a space to drop.
        var breakAt: (index: Int, space: Bool)?
        let pad = [Token](repeating: .char(" ", width: 1), count: hang)

        func emit(upTo index: Int, dropSpace: Bool) {
            let head = Line(Array(current[..<(dropSpace ? index - 1 : index)])).trimmingTrailingSpaces()
            rows.append(head.text)
            // Escapes on the row just written still apply to the next one,
            // as the parser carries style across lines.
            current = pad + current[index...].drop { if case .char(" ", _) = $0 { true } else { false } }
            used = Line(current).chars.reduce(0) { $0 + $1.1 }
            breakAt = nil
        }

        for tok in line.tokens {
            guard case .char(let c, let w) = tok else {
                current.append(tok)
                continue
            }
            if used + w > width, used > hang {
                if c == " " { emit(upTo: current.count, dropSpace: false); continue }
                // Break at the last space unless that leaves the row mostly
                // empty; a word longer than that is cut where it is.
                if let b = breakAt, b.index > hang, Line(Array(current[..<b.index])).width * 2 >= width { emit(upTo: b.index, dropSpace: b.space) } else { emit(upTo: current.count, dropSpace: false) }
            }
            if w == 2, used > hang { breakAt = (current.count, false) }
            current.append(tok)
            used += w
            if c == " " { breakAt = (current.count, true) } else if w == 2 { breakAt = (current.count, false) }
        }
        let tail = Line(current).trimmingTrailingSpaces()
        if !tail.isBlank || rows.isEmpty { rows.append(tail.text) }
        return rows
    }
}
