// What an agent pane shows on the Mac: its terminal screen with colors,
// and the numbered choices of a prompt waiting for an answer.

import GameController
import SwiftUI

/// Turns terminal output with SGR escapes into styled text. Other escape
/// sequences (cursor moves, OSC titles) are dropped.
enum ANSIText {
    private struct Style: Hashable {
        var fg: Color?
        var bg: Color?
        var bold = false
        var dim = false
        var italic = false
        var underline = false
        var inverse = false
        /// The terminal's cursor is on this cell (see `TerminalCursor`).
        var cursor = false
    }

    /// `kern`, when given, returns the extra advance a character needs so it
    /// takes exactly its terminal cells (see `TerminalCells`).
    /// `scheme`, when given, paints the 16 ANSI colours and the default
    /// foreground and background (the Terminal colour scheme in Settings);
    /// without one they follow the app's own theme.
    static func parse(_ input: String, kern: ((Character) -> CGFloat)? = nil, scheme: TerminalScheme? = nil) -> AttributedString {
        let utf8 = input.utf8
        guard !utf8.isEmpty else { return AttributedString() }
        let hasEscOrCR = utf8.withContiguousStorageIfAvailable { buf -> Bool in
            for b in buf where b == 0x1B || b == 0x0D { return true }
            return false
        } ?? (utf8.contains(0x1B) || utf8.contains(0x0D))
        if !hasEscOrCR {
            return kern.map { cellAligned(input, kern: $0) } ?? AttributedString(input)
        }

        let defaultFg = scheme.map { Color(uiColor: $0.foregroundColor) } ?? Theme.Text.primary
        let defaultBg = scheme.map { Color(uiColor: $0.backgroundColor) } ?? Theme.Surface.background
        let defaultDimFg = scheme.map { Color(uiColor: $0.foregroundColor).opacity(0.6) } ?? Theme.Text.secondary

        // Pass 1: strip escapes into one contiguous String while recording
        // styled Unicode-scalar ranges and deduplicated AttributeContainers.
        // Avoids hundreds of AttributedString allocations & run-table merges
        // (uses `unicodeScalars` rather than iOS 26-only `AttributedString.utf8`).
        var stripped = ""
        stripped.reserveCapacity(utf8.count)
        struct StyledRun { let lo: Int; let hi: Int; let styleId: Int }
        var runs: [StyledRun] = []
        runs.reserveCapacity(64)
        var styleAttrs: [AttributeContainer] = [AttributeContainer()]
        var styleMap: [Style: Int] = [Style(): 0]
        var style = Style()
        var curStyleId = 0
        var codes: [Int] = []
        codes.reserveCapacity(8)

        let end = utf8.endIndex
        let markBytes = Array(TerminalCursor.markBody.utf8)
        var runStart = utf8.startIndex
        var i = utf8.startIndex
        var scalarPos = 0
        /// Past the cursor's mark: the next character is the cursor's cell.
        var cursorNext = false

        @inline(__always) func syncStyleId() {
            if let existing = styleMap[style] {
                curStyleId = existing
                return
            }
            var a = AttributeContainer()
            var fg = style.fg
            var bg = style.bg
            if style.inverse {
                (fg, bg) = (bg ?? defaultBg, fg ?? defaultFg)
            }
            if style.cursor {
                // A block in the text's colour, the character in the
                // screen's, as a terminal draws it.
                (fg, bg) = (defaultBg, defaultFg)
            }
            if let fg { a.foregroundColor = style.dim ? fg.opacity(0.6) : fg }
            else if style.dim { a.foregroundColor = defaultDimFg }
            if let bg { a.backgroundColor = bg }
            if style.bold { a.inlinePresentationIntent = .stronglyEmphasized }
            if style.italic { a.inlinePresentationIntent = (a.inlinePresentationIntent ?? []).union(.emphasized) }
            if style.underline { a.underlineStyle = .single }
            let id = styleAttrs.count
            styleAttrs.append(a)
            styleMap[style] = id
            curStyleId = id
        }

        func flushSlice(_ lo: String.UTF8View.Index, _ hi: String.UTF8View.Index) {
            guard lo < hi else { return }
            let slice = input[lo..<hi]
            stripped.append(contentsOf: slice)
            var sLen = 0
            for b in utf8[lo..<hi] where (b & 0xC0) != 0x80 { sLen += 1 }
            if curStyleId != 0 {
                if let last = runs.last, last.styleId == curStyleId && last.hi == scalarPos {
                    runs[runs.count - 1] = StyledRun(lo: last.lo, hi: scalarPos + sLen, styleId: curStyleId)
                } else {
                    runs.append(StyledRun(lo: scalarPos, hi: scalarPos + sLen, styleId: curStyleId))
                }
            }
            scalarPos += sLen
        }

        while i < end {
            let b = utf8[i]
            if b == 0x1B {
                let nextIdx = utf8.index(after: i)
                if nextIdx < end {
                    let next = utf8[nextIdx]
                    if next == 0x5B { // '[' CSI
                        var j = utf8.index(after: nextIdx)
                        let paramStart = j
                        while j < end && !(0x40...0x7E).contains(utf8[j]) {
                            j = utf8.index(after: j)
                        }
                        flushSlice(runStart, i)
                        if j < end && utf8[j] == 0x6D { // 'm' SGR
                            parseSGRCodes(utf8[paramStart..<j], into: &codes)
                            applyCodes(codes, to: &style, scheme: scheme)
                            syncStyleId()
                        }
                        i = j < end ? utf8.index(after: j) : end
                        runStart = i
                        continue
                    }
                    if next == 0x5D { // ']' OSC
                        flushSlice(runStart, i)
                        var j = utf8.index(after: nextIdx)
                        let bodyStart = j
                        while j < end {
                            let bj = utf8[j]
                            if bj == 0x07 { break }
                            if bj == 0x1B {
                                let j1 = utf8.index(after: j)
                                if j1 < end && utf8[j1] == 0x5C { break }
                            }
                            j = utf8.index(after: j)
                        }
                        if utf8[bodyStart..<j].elementsEqual(markBytes) {
                            cursorNext = true
                        }
                        if j < end {
                            let isBel = utf8[j] == 0x07
                            j = utf8.index(after: j)
                            if !isBel && j < end { j = utf8.index(after: j) }
                        }
                        i = j
                        runStart = i
                        continue
                    }
                    if next == 0x50 || next == 0x5F || next == 0x5E || next == 0x58 { // 'P' DCS, '_' APC, '^' PM, 'X' SOS
                        flushSlice(runStart, i)
                        var j = utf8.index(after: nextIdx)
                        while j < end {
                            let bj = utf8[j]
                            if bj == 0x07 { break }
                            if bj == 0x1B {
                                let j1 = utf8.index(after: j)
                                if j1 < end && utf8[j1] == 0x5C { break }
                            }
                            j = utf8.index(after: j)
                        }
                        if j < end {
                            let isBel = utf8[j] == 0x07
                            j = utf8.index(after: j)
                            if !isBel && j < end { j = utf8.index(after: j) }
                        }
                        i = j
                        runStart = i
                        continue
                    }
                    flushSlice(runStart, i)
                    i = utf8.index(after: nextIdx)
                    runStart = i
                    continue
                }
            }
            if b == 0x0D { // '\r'
                flushSlice(runStart, i)
                i = utf8.index(after: i)
                runStart = i
                continue
            }
            if b == 0x0A { cursorNext = false }
            if cursorNext {
                // The cursor's cell: a run of its own (a wide or combined
                // character takes all its scalars).
                cursorNext = false
                flushSlice(runStart, i)
                let cellStart = i
                let chEnd = input.index(after: i)
                // Stop before an embedded ESC or LF if somehow combined.
                var k = utf8.index(after: i)
                while k < chEnd && utf8[k] != 0x1B && utf8[k] != 0x0A {
                    k = utf8.index(after: k)
                }
                let prevStyleId = curStyleId
                style.cursor = true
                syncStyleId()
                flushSlice(cellStart, k)
                style.cursor = false
                curStyleId = prevStyleId
                i = k
                runStart = i
                continue
            }
            i = utf8.index(after: i)
        }
        flushSlice(runStart, end)

        // Pass 2: build one AttributedString and paint style runs in place.
        var out = kern.map { cellAligned(stripped, kern: $0) } ?? AttributedString(stripped)
        if !runs.isEmpty {
            var curIdx = out.unicodeScalars.startIndex
            var curScalar = 0
            if kern != nil {
                for r in runs {
                    let sIdx = out.unicodeScalars.index(curIdx, offsetBy: r.lo - curScalar)
                    let eIdx = out.unicodeScalars.index(sIdx, offsetBy: r.hi - r.lo)
                    out[sIdx..<eIdx].mergeAttributes(styleAttrs[r.styleId], mergePolicy: .keepNew)
                    curIdx = eIdx
                    curScalar = r.hi
                }
            } else {
                for r in runs {
                    let sIdx = out.unicodeScalars.index(curIdx, offsetBy: r.lo - curScalar)
                    let eIdx = out.unicodeScalars.index(sIdx, offsetBy: r.hi - r.lo)
                    out[sIdx..<eIdx].setAttributes(styleAttrs[r.styleId])
                    curIdx = eIdx
                    curScalar = r.hi
                }
            }
        }
        return out
    }

    private static func parseSGRCodes(_ slice: Substring.UTF8View, into codes: inout [Int]) {
        codes.removeAll(keepingCapacity: true)
        if slice.isEmpty {
            codes.append(0)
            return
        }
        // Fast path: no ':' subparameters (99% of terminal output).
        if !slice.contains(0x3A) {
            var val = 0
            var valid = true
            for b in slice {
                if b == 0x3B { // ';'
                    codes.append(valid ? val : 0)
                    val = 0
                    valid = true
                } else if b >= 0x30 && b <= 0x39 {
                    if valid { val = val &* 10 &+ Int(b - 0x30) }
                } else {
                    valid = false
                }
            }
            codes.append(valid ? val : 0)
            return
        }
        let text = String(decoding: slice, as: UTF8.self)
        for part in text.split(separator: ";", omittingEmptySubsequences: false) {
            if part.contains(":") {
                let sub = part.split(separator: ":", omittingEmptySubsequences: false).map { Int($0) ?? 0 }
                let c0 = sub[0]
                if (c0 == 38 || c0 == 48), sub.count >= 2 {
                    if sub[1] == 5, sub.count >= 3 {
                        codes.append(contentsOf: [c0, 5, sub[2]])
                    } else if sub[1] == 2, sub.count >= 6 {
                        codes.append(contentsOf: [c0, 2, sub[3], sub[4], sub[5]])
                    } else if sub[1] == 2, sub.count == 5 {
                        codes.append(contentsOf: [c0, 2, sub[2], sub[3], sub[4]])
                    }
                } else if c0 == 4, sub.count >= 2 {
                    codes.append(sub[1] == 0 ? 24 : 4)
                } else {
                    codes.append(c0)
                }
            } else {
                codes.append(Int(part) ?? 0)
            }
        }
    }

    /// The text without any escape sequences (direct scalar pass — avoids
    /// constructing a full SwiftUI AttributedString just to discard styles).
    static func strip(_ input: String) -> String {
        guard input.contains("\u{1B}") || input.contains("\r") else { return input }
        var out = String.UnicodeScalarView()
        out.reserveCapacity(input.unicodeScalars.count)
        let scalars = Array(input.unicodeScalars)
        var i = 0
        while i < scalars.count {
            let c = scalars[i]
            if c == "\u{1B}", i + 1 < scalars.count {
                let next = scalars[i + 1]
                if next == "[" {
                    var j = i + 2
                    while j < scalars.count, !(0x40...0x7E).contains(scalars[j].value) { j += 1 }
                    i = j + 1
                    continue
                }
                if next == "]" || next == "P" || next == "_" || next == "^" || next == "X" {
                    var j = i + 2
                    while j < scalars.count, scalars[j] != "\u{07}", !(scalars[j] == "\u{1B}" && j + 1 < scalars.count && scalars[j + 1] == "\\") { j += 1 }
                    i = j < scalars.count && scalars[j] == "\u{07}" ? j + 1 : j + 2
                    continue
                }
                i += 2
                continue
            }
            if c == "\r" { i += 1; continue }
            out.append(c)
            i += 1
        }
        return String(out)
    }

    /// A run split so each character that is wider or narrower in the font
    /// than its cells carries the kerning that makes up the difference.
    private static func cellAligned(_ run: String, kern: (Character) -> CGFloat) -> AttributedString {
        let utf8 = run.utf8
        let allASCII = utf8.withContiguousStorageIfAvailable { buf -> Bool in
            for b in buf where b >= 0x80 { return false }
            return true
        } ?? utf8.allSatisfy { $0 < 0x80 }
        var out = AttributedString(run)
        if allASCII { return out }
        var i = run.startIndex
        var curOut = out.unicodeScalars.startIndex
        var curScalar = 0
        var scalarOff = 0
        while i < run.endIndex {
            let next = run.index(after: i)
            var sLen = 0
            for b in utf8[i..<next] where (b & 0xC0) != 0x80 { sLen += 1 }
            if utf8[i] >= 0x80 {
                let k = kern(run[i])
                if abs(k) >= 0.01 {
                    let sIdx = out.unicodeScalars.index(curOut, offsetBy: scalarOff - curScalar)
                    let eIdx = out.unicodeScalars.index(sIdx, offsetBy: sLen)
                    out[sIdx..<eIdx].swiftUI.kern = k
                    curOut = eIdx
                    curScalar = scalarOff + sLen
                }
            }
            scalarOff += sLen
            i = next
        }
        return out
    }

    private static func applyCodes(_ codes: [Int], to s: inout Style, scheme: TerminalScheme?) {
        var k = 0
        while k < codes.count {
            let c = codes[k]
            switch c {
            case 0: s = Style()
            case 1: s.bold = true
            case 2: s.dim = true
            case 3: s.italic = true
            case 4: s.underline = true
            case 7: s.inverse = true
            case 22: s.bold = false; s.dim = false
            case 23: s.italic = false
            case 24: s.underline = false
            case 27: s.inverse = false
            case 30...37: s.fg = basic(c - 30, bright: false, scheme)
            case 90...97: s.fg = basic(c - 90, bright: true, scheme)
            case 39: s.fg = nil
            case 40...47: s.bg = basic(c - 40, bright: false, scheme)
            case 100...107: s.bg = basic(c - 100, bright: true, scheme)
            case 49: s.bg = nil
            case 38, 48:
                var color: Color?
                if k + 2 < codes.count, codes[k + 1] == 5 {
                    color = indexed(codes[k + 2], scheme)
                    k += 2
                } else if k + 4 < codes.count, codes[k + 1] == 2 {
                    color = Color(red: Double(codes[k + 2]) / 255, green: Double(codes[k + 3]) / 255, blue: Double(codes[k + 4]) / 255)
                    k += 4
                }
                if c == 38 { s.fg = color } else { s.bg = color }
            default: break
            }
            k += 1
        }
    }

    private static let palette: [(Double, Double, Double)] = [
        (0.0, 0.0, 0.0), (0.80, 0.24, 0.24), (0.30, 0.69, 0.31), (0.80, 0.65, 0.20),
        (0.25, 0.47, 0.85), (0.69, 0.35, 0.78), (0.24, 0.66, 0.73), (0.80, 0.80, 0.80),
    ]
    private static let brightPalette: [(Double, Double, Double)] = [
        (0.45, 0.45, 0.45), (0.95, 0.40, 0.40), (0.45, 0.85, 0.45), (0.95, 0.85, 0.40),
        (0.45, 0.65, 0.98), (0.85, 0.50, 0.92), (0.40, 0.85, 0.90), (1.0, 1.0, 1.0),
    ]

    private static func basic(_ n: Int, bright: Bool, _ scheme: TerminalScheme?) -> Color {
        if let scheme { return Color(uiColor: scheme.uiColor(scheme.ansi[n + (bright ? 8 : 0)])) }
        // Black and white follow the appearance, so text stays readable in both.
        if n == 7 && !bright { return Theme.Text.primary }
        if n == 0 && !bright { return Theme.Text.secondary }
        let (r, g, b) = (bright ? brightPalette : palette)[n]
        return Color(red: r, green: g, blue: b)
    }

    private static func indexed(_ n: Int, _ scheme: TerminalScheme?) -> Color {
        switch n {
        case 0..<8: return basic(n, bright: false, scheme)
        case 8..<16: return basic(n - 8, bright: true, scheme)
        case 16..<232:
            let v = n - 16
            let steps = [0.0, 95, 135, 175, 215, 255].map { $0 / 255 }
            return Color(red: steps[v / 36], green: steps[(v / 6) % 6], blue: steps[v % 6])
        case 232..<256:
            return Color(white: Double(8 + (n - 232) * 10) / 255)
        default: return Theme.Text.primary
        }
    }
}

extension String {
    func trimmingTrailingBlankLines() -> String {
        var lines = components(separatedBy: "\n")
        while let last = lines.last, ANSIText.strip(last).trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        return lines.joined(separator: "\n")
    }

    /// Shortens runs of rule characters (───) so no line is wider than
    /// `columns`. A separator drawn across the Mac's pane would otherwise
    /// wrap onto a second line on the phone.
    func fittingRules(to columns: Int) -> String {
        components(separatedBy: "\n").map { line in
            var excess = ANSIText.strip(line).count - columns
            guard excess > 0 else { return line }
            var out = line
            for run in out.matches(of: /[─━═]{4,}/).reversed() where excess > 0 {
                let cut = min(excess, run.output.count - 1)
                out.replaceSubrange(run.range, with: String(repeating: run.output.first!, count: run.output.count - cut))
                excess -= cut
            }
            return out
        }.joined(separator: "\n")
    }
}

/// Terminal output laid out at the phone's width: long lines wrap instead
/// of scrolling sideways, and it reflows on rotation and pinch-to-zoom. The
/// pane on the Mac keeps its own width, so a TUI's own layout can't change.
struct TerminalText: View {
    let raw: String
    var fontSize: CGFloat = 12
    @State private var width: CGFloat = 0

    @MainActor
    private final class ParseCache {
        var lastRaw = ""
        var lastCols = -1
        var parsed = AttributedString()
        func resolve(raw: String, cols: Int) -> AttributedString {
            if raw == lastRaw && cols == lastCols { return parsed }
            let out = ANSIText.parse(cols > 0 ? raw.fittingRules(to: cols) : raw)
            lastRaw = raw
            lastCols = cols
            parsed = out
            return out
        }
    }
    @State private var parseCache = ParseCache()

    var body: some View {
        let cols = width > 0 ? columns : 0
        Text(parseCache.resolve(raw: raw, cols: cols))
            .font(.terminalFace(size: fontSize))
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    private var columns: Int {
        let advance = ("0" as NSString).size(withAttributes: [.font: TerminalFont.current.uiFont(size: fontSize)]).width
        return max(1, Int(width / max(advance, 1)))
    }
}

/// The choices a blocked agent offers on screen, such as Claude Code's
/// permission prompt:
///
///     Do you want to proceed?
///     ❯ 1. Yes
///       2. Yes, and don't ask again for this command
///       3. No, and tell Claude what to do differently (esc)
struct PendingPrompt: Equatable, Sendable {
    struct Option: Equatable, Sendable, Identifiable {
        var number: String
        var label: String
        var selected: Bool
        /// Ticked or not in a multiple-choice question (`[✔]` / `[ ]`); nil for a plain choice.
        var checked: Bool? = nil
        /// What the choice means, from the agent's transcript (an
        /// AskUserQuestion option's `description`).
        var detail: String? = nil
        /// What answers it in place of its number: groups of keys, a pause
        /// between them (agy's approval panel, `agyApprovalOptions`).
        var keys: [[String]]? = nil
        var id: String { number }
    }

    /// What the question is about, from the panel above it: the tool, what
    /// it does and the command, so "Do you want to proceed?" isn't asked blind.
    struct Context: Equatable, Sendable {
        /// "Bash command · from the fork agent".
        var title: String
        /// "Clone plugins repo and fetch PR heads".
        var detail: [String] = []
        var command: String?
        /// "Dangerous rm operation not ruled out …".
        var notes: [String] = []
        /// The panel runs past the top of the screen, so its title and the
        /// start of its command aren't on it (a command taller than the pane).
        var clipped = false
        /// What the screen shows above the question, as it shows it, when it
        /// reads as none of the above. The user still sees what they answer.
        var raw: String? = nil
        /// The command is the transcript's (`aligned(with:)`), not the screen's.
        var fromCall = false
    }

    var question: String?
    var options: [Option]
    var context: Context?
    /// The short tag over the question (an AskUserQuestion's `header`).
    var header: String?
    /// A multiple-choice question's closing row (`Submit`, or `Next` before
    /// another question): its label, and its row, after the options it follows.
    var submit: (label: String, row: Int)?
    /// The row the cursor is on. Rows run the options, with `submit` among them.
    var cursor: Int?
    /// The choices carry no numbers on screen (Claude Code's own dialogs,
    /// such as trusting a new folder): theirs are made up, so they go by
    /// the cursor and Enter, and the numbers aren't shown.
    var bare = false
    /// The keys under the dialog say Esc dismisses it.
    var cancel = false
    /// The keys line under the choices ("Esc to cancel · Tab to amend").
    var hints: String?
    /// One question of a few (Claude Code's AskUserQuestion): the row over
    /// it, "←  ☒ DB  ☐ Tests  ✔ Submit  →", each step and whether it is
    /// answered. Left and right go from one to the next.
    struct Tab: Equatable, Sendable {
        var label: String
        var done: Bool
    }
    var tabs: [Tab] = []
    /// Which of `tabs` is up: the question's header, or Submit on the
    /// screen that reviews the answers.
    var tab: Int?
    /// Built from the transcript's question alone (`fromCall`), the screen
    /// not read or not making sense: no cursor, and which row is which is
    /// Claude Code's numbering.
    var fromCall = false
    /// Space ticks a box and Enter answers the question from any row, as
    /// the keys under it say ("space Toggle · enter Submit", agy's multiple
    /// choice). Enter on a box there skipped the question with nothing
    /// ticked (Discord: BigXiaXia). desktop-native's PendingPrompt.SpaceToggles.
    var spaceToggles = false
    /// The key that ticks the box under the cursor.
    var toggleKey: String { spaceToggles ? "space" : "enter" }
    /// No Submit row: Enter answers the multiple choice as it is.
    var submitsByEnter: Bool { submit == nil && spaceToggles }

    static func == (a: Self, b: Self) -> Bool {
        a.question == b.question && a.options == b.options && a.cursor == b.cursor && a.context == b.context && a.header == b.header && a.bare == b.bare && a.cancel == b.cancel
            && a.hints == b.hints && a.fromCall == b.fromCall && a.spaceToggles == b.spaceToggles
            && a.tabs == b.tabs && a.tab == b.tab
            && a.submit?.label == b.submit?.label && a.submit?.row == b.submit?.row
    }

    /// The same question with the same options, each ticked as before;
    /// only the cursor may differ.
    func isSameQuestion(as other: Self) -> Bool {
        question == other.question && submit?.label == other.submit?.label && submit?.row == other.submit?.row
            && options.map { [$0.number, $0.label, $0.checked.map(String.init) ?? "-"] }
            == other.options.map { [$0.number, $0.label, $0.checked.map(String.init) ?? "-"] }
    }

    /// Whether it asks about the same thing as `other`: background agents
    /// ask in turn the same question with the same choices ("Do you want
    /// to proceed?" Yes / No), often each starting the same (`cd` into
    /// one worktree), one maybe the start of another. Commands are compared
    /// without spaces, whole; one found inside the other only where the
    /// two were read differently: the screen's end of one taller than it,
    /// or the screen's against the transcript's (`aligned(with:)`).
    /// Without a command on both, the panel's words as shown.
    func isSameSubject(as other: Self) -> Bool {
        if let ca = context, let cb = other.context, let a = ca.command.map(Self.unspaced), let b = cb.command.map(Self.unspaced),
           !a.isEmpty, !b.isEmpty {
            let endOnly = { (c: Context) in c.clipped && !c.fromCall }
            if endOnly(ca) || endOnly(cb) || ca.fromCall != cb.fromCall {
                let trim = { (s: String) -> String in
                    if s.hasSuffix("…") { return String(s.dropLast()) }
                    if s.hasSuffix("...") { return String(s.dropLast(3)) }
                    return s
                }
                let ta = trim(a), tb = trim(b)
                return !ta.isEmpty && !tb.isEmpty && (ta.contains(tb) || tb.contains(ta))
            }
            return a == b
        }
        if let a = context?.raw, let b = other.context?.raw { return Self.unspaced(a) == Self.unspaced(b) }
        return true
    }

    /// The same question about the same thing: one answer per ask.
    func isSameAsk(as other: Self) -> Bool { isSameQuestion(as: other) && isSameSubject(as: other) }

    func row(ofOption i: Int) -> Int {
        if let submit, i >= submit.row { i + 1 } else { i }
    }

    /// Rows from the cursor down to `row`, negative when above.
    func steps(to row: Int) -> Int? { cursor.map { row - $0 } }

    /// Whether the option takes the user's own words: Claude Code's "Type
    /// something" row, which in a multiple-choice question shows what was
    /// typed in place of its label, so there it is the last box.
    func isFreeText(_ i: Int) -> Bool {
        let option = options[i]
        if option.label.hasPrefix("Type something") { return true }
        return submit != nil && option.checked != nil && i == options.lastIndex { $0.checked != nil }
    }

    /// The prompt in the agent's own words. The screen is drawn for a
    /// terminal, and a panel beside the choices (a question's preview, a
    /// diff) runs into the rows read off it, so labels and the panel above
    /// come out garbled. The tool call waiting for the answer, in the
    /// transcript, holds the question, its choices and what they mean word
    /// for word. The screen still says which question is up, where the
    /// cursor is and what is ticked.
    func aligned(with calls: [HerdrToolCall]) -> PendingPrompt {
        var out = self
        for call in calls.reversed() where Part.questionToolNames.contains(call.name) {
            guard let questions = call.input["questions"]?.array else { continue }
            // Of a few questions, the one whose choices are on screen.
            var best: (score: Int, question: JSONValue)?
            for q in questions {
                let labels = (q["options"]?.array ?? []).map { $0["label"]?.string ?? $0.string ?? "" }
                guard !labels.isEmpty, labels.count <= options.count else { continue }
                let score = zip(labels, options).filter { Self.sameStart($0, $1.label) }.count
                if score >= max(1, (labels.count + 1) / 2), score > (best?.score ?? 0) { best = (score, q) }
            }
            guard let best else { continue }
            let choices = best.question["options"]?.array ?? []
            for (i, choice) in choices.enumerated() {
                if let label = choice["label"]?.string ?? choice.string { out.options[i].label = label }
                out.options[i].detail = choice["description"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            }
            // Claude Code's own rows after them ("Type something", "Chat
            // about this"): the column the panel beside them starts at goes.
            for i in choices.count..<options.count { out.options[i].label = Self.ownColumn(options[i].label) }
            if let question = best.question["question"]?.string { out.question = question }
            out.header = best.question["header"]?.string
            if let header = out.header, let i = out.tabs.firstIndex(where: { $0.label == header }) { out.tab = i }
            // What the screen showed above it was the panel, not a command.
            out.context = nil
            return out
        }
        // A permission's own choices aren't in the transcript: what a panel
        // beside them left on their rows, past a wide gap, goes.
        for i in out.options.indices { out.options[i].label = Self.ownColumn(out.options[i].label) }
        out.question = out.question.map(Self.ownColumn)
        // A command waiting for permission: the call has it whole. Compared
        // without spaces, since the screen wraps it; a command taller than
        // the screen shows only its end, so it is found inside the call's.
        if var context, let rawCmd = context.command {
            let trimmedCmd = rawCmd.hasSuffix("…") ? String(rawCmd.dropLast()) : (rawCmd.hasSuffix("...") ? String(rawCmd.dropLast(3)) : rawCmd)
            let seen = Self.unspaced(trimmedCmd)
            if !seen.isEmpty {
            for call in calls.reversed() where call.name == "Bash" {
                guard let command = call.string("command") else { continue }
                let whole = Self.unspaced(command)
                if context.clipped {
                    let n = min(32, seen.count)
                    guard n >= 8, whole.contains(String(seen.prefix(n))) else { continue }
                } else {
                    let n = min(24, seen.count, whole.count)
                    guard n >= 4, seen.prefix(n) == whole.prefix(n) else { continue }
                }
                context.command = command
                context.fromCall = true
                if context.title.isEmpty { context.title = "Bash command" }
                if let description = call.string("description"), !description.isEmpty { context.detail = [description] }
                out.context = context
                break
            }
            }
        }
        return out
    }

    /// The question the agent waits on, from its transcript alone, for when
    /// the screen can't be read (a phone's link dropping, a read stuck
    /// behind it) or reads as no question: the banner said only "Waiting
    /// for you" while the transcript already held the question and its
    /// choices. Of a few questions, the one `screen` shows, else the first.
    /// Claude Code's own rows follow the choices, numbered as it numbers
    /// them, so a choice goes by its number.
    static func fromCall(_ calls: [HerdrToolCall], screen: String = "") -> PendingPrompt? {
        guard let call = calls.last(where: { Part.questionToolNames.contains($0.name) }),
              let questions = call.input["questions"]?.array, !questions.isEmpty else { return nil }
        // The one lowest on screen: the question up is drawn under what came
        // before, and the others' words may be there too (the message that
        // asked for them). A short one ("用哪个数据库？", seven characters)
        // counts as well: passed over, the next question, quoted higher up,
        // took its place, and the card showed the second of two while the
        // screen asked the first (Discord: tuantuantrader).
        let seen = unspaced(screen)
        var lowest: (at: String.Index, question: JSONValue)?
        for q in questions {
            let words = unspaced(q["question"]?.string ?? "")
            guard words.count >= 2, let r = seen.range(of: String(words.prefix(24)), options: .backwards) else { continue }
            if lowest.map({ r.lowerBound > $0.at }) ?? true { lowest = (r.lowerBound, q) }
        }
        let q = lowest?.question ?? questions[0]
        guard let question = q["question"]?.string, !question.isEmpty else { return nil }
        let multi = q["multiSelect"]?.bool ?? false
        var options = (q["options"]?.array ?? []).enumerated().map { i, choice in
            Option(number: String(i + 1), label: choice["label"]?.string ?? choice.string ?? "", selected: false,
                   checked: multi ? false : nil,
                   detail: choice["description"]?.string.flatMap { $0.isEmpty ? nil : $0 })
        }
        guard !options.isEmpty else { return nil }
        if call.name == "AskUserQuestion", !multi {
            for label in ["Type something.", "Chat about this"] {
                options.append(Option(number: String(options.count + 1), label: label, selected: false))
            }
        }
        var out = PendingPrompt(question: question, options: options)
        out.header = q["header"]?.string
        out.cancel = true
        out.fromCall = true
        return out
    }

    /// Claude Code's row of steps over one of a few questions:
    /// "←  ☐ DB  ☒ Tests  ✔ Submit  →".
    static func tabRow(_ line: String) -> [Tab]? {
        guard line.hasPrefix("←"), line.hasSuffix("→") else { return nil }
        let inner = line.dropFirst().dropLast()
        let tabs = inner.split(separator: /\s{2,}/).compactMap { part -> Tab? in
            let t = part.trimmingCharacters(in: .whitespaces)
            guard let mark = t.first, "☐☒✔✓".contains(mark) else { return nil }
            let label = t.dropFirst().trimmingCharacters(in: .whitespaces)
            return label.isEmpty ? nil : Tab(label: label, done: mark == "☒")
        }
        return tabs.count >= 2 ? tabs : nil
    }

    private static func squeezed(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// `s` without its whitespace.
    /// Without spaces and frame bars: a question wrapped in Claude Code's
    /// box carries a bar on every line.
    private static func unspaced(_ s: String) -> String {
        String(s.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) && !"│┃║".unicodeScalars.contains($0) })
    }

    /// Whether a label read off the screen starts as the transcript's does.
    private static func sameStart(_ word: String, _ seen: String) -> Bool {
        let a = squeezed(word), b = squeezed(seen)
        let n = min(12, a.count, b.count)
        return n > 0 && a.prefix(n) == b.prefix(n)
    }

    /// A row's text before a wide gap, past which the panel beside it starts.
    private static func ownColumn(_ label: String) -> String {
        guard let gap = label.range(of: "   ") else { return label }
        return label[..<gap.lowerBound].trimmingCharacters(in: .whitespaces)
    }

    private static let frame = CharacterSet(charactersIn: "│┃║ ").union(.whitespaces)

    /// The last numbered list (1, 2, …) on screen, and the line above it.
    static func parse(_ screen: String) -> PendingPrompt? {
        // The choices are among the last 40 rows; what they are about may
        // reach the top of the screen (a long command), so the whole screen
        // is kept.
        var whole = blankHcNotes(screen.components(separatedBy: "\n"))
        if let approval = agyApproval(whole) { return approval }
        if let approval = ompApproval(whole) { return approval }
        if let sheet = ompSwitchSheet(whole) { return sheet }
        let off = max(0, whole.count - 40)
        var raw = Array(whole[off...])
        // A panel beside the prompt (Claude Code's diff view) shares its rows:
        // keep only what is left of the divider.
        // Newer versions draw it by its background alone, with no edge.
        if let divider = dividerColumn(raw) ?? panelColumn(raw) {
            whole = whole.map { prefix($0, columns: divider) }
            raw = Array(whole[off...])
        }
        let lines = raw.map { $0.trimmingCharacters(in: frame) }
        // A choice's text may start on the row under its number (agy wraps a
        // long one there): the number alone is a row of it too.
        let pattern = /^([❯›>]\s*)?(\d{1,2})[.)](?:\s+(.+))?$/
        let closing = /^([❯›>]\s*)?(Submit|Next)(\s{3,}.*)?$/
        var best: (start: Int, end: Int, options: [Option], submit: Submit?)?
        var current: [Option] = []
        var submit: Submit?
        var start = 0
        var wrapAt = -1 // the row a choice ends on, while the next may go on with it
        for (i, line) in lines.enumerated() {
            if i == wrapAt + 1, !current.isEmpty, wraps(raw[i], line) {
                current[current.count - 1].label = join(current[current.count - 1].label, line)
                wrapAt = i
                if current.count >= 2 { best = (start, i, current, submit) }
                continue
            }
            if let m = line.wholeMatch(of: closing), !current.isEmpty, current.contains(where: { $0.checked != nil }) {
                submit = Submit(label: String(m.output.2), after: current.count, selected: m.output.1 != nil)
                if current.count >= 2 { best = (start, i, current, submit) }
                continue
            }
            guard let m = line.wholeMatch(of: pattern) else { continue }
            let n = String(m.output.2)
            if n == "1" {
                current = []
                submit = nil
                start = i
            } else if n != String(current.count + 1) {
                current = []
                submit = nil
                continue
            }
            var label = m.output.3.map(String.init) ?? ""
            var checked: Bool?
            if let box = label.prefixMatch(of: #/\[([ xX✓✔☒])\]\s+/#) {
                checked = box.output.1 != " "
                label = String(label[box.range.upperBound...])
            }
            current.append(Option(number: n, label: label, selected: m.output.1 != nil, checked: checked))
            wrapAt = i
            if current.count >= 2 { best = (start, i, current, submit) }
        }
        guard let best else { return parseBare(raw) ?? grokHotkeyPrompt(whole) }
        // A list without numbers under the numbered one is the question; the
        // numbered one is the reply above it (pi's /model under a summary).
        if let bare = parseBareAt(raw), bare.first > best.end { return bare.prompt }
        let question = lines[..<best.start].reversed().first { line in
            !line.isEmpty && !line.allSatisfy { "─━═╭╮╰╯".contains($0) }
        }
        guard isMenu(raw, lines, best.start, best.end, best.options, submit: best.submit != nil, question: question) else { return parseBare(raw) ?? grokHotkeyPrompt(whole) }
        var prompt = PendingPrompt(question: question, options: best.options)
        if let q = lines[..<best.start].lastIndex(where: { $0 == question }) {
            prompt.context = context(whole, above: off + q)
        }
        if let t = lines[..<best.start].lastIndex(where: { Self.tabRow($0) != nil }), let tabs = Self.tabRow(lines[t]) {
            prompt.tabs = tabs
            // Up until the question's header says which (`aligned(with:)`):
            // the first not yet answered, Submit once they all are.
            prompt.tab = tabs.firstIndex { !$0.done }
            // The row is the steps, not what the question is about.
            if var c = prompt.context, let raw = c.raw {
                let rest = raw.components(separatedBy: "\n").filter { Self.tabRow($0.trimmingCharacters(in: frame)) == nil }
                    .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                c.raw = rest.isEmpty ? nil : rest
                prompt.context = c.raw == nil && c.title.isEmpty && c.detail.isEmpty && c.command == nil ? nil : c
            }
            // The last step reviews the answers: its title is the question,
            // the answers what it is about.
            let between = lines[(t + 1)..<best.start]
            if let r = between.firstIndex(of: "Review your answers") {
                prompt.question = "Review your answers"
                let answers = lines[(r + 1)..<best.start].filter { !$0.isEmpty }
                prompt.context = answers.isEmpty ? nil : Context(title: "", raw: answers.joined(separator: "\n"))
                prompt.tab = tabs.count - 1
            }
        }
        if let s = best.submit { prompt.submit = (s.label, s.after) }
        // Esc dismisses it when the keys under it say so: the banner's ×.
        if let h = hintRow(raw) {
            let keys = raw[h].trimmingCharacters(in: frame)
            let bareKeys = keys.contains("(") ? parenRe.stringByReplacingMatches(in: keys, range: NSRange(keys.startIndex..., in: keys), withTemplate: "") : keys
            prompt.cancel = escRe.firstMatch(in: bareKeys, range: NSRange(bareKeys.startIndex..., in: bareKeys)) != nil
            if h > best.start {
                // The keys line right under the choices, not the status row
                // at the bottom (agy's "esc to cancel … Gemini 4 Neon · high").
                let k = keysRow(raw, after: best.end, before: h) ?? h
                let shown = raw[k].trimmingCharacters(in: frame)
                prompt.hints = shown
                prompt.spaceToggles = spaceToggle.firstMatch(in: shown, range: NSRange(shown.startIndex..., in: shown)) != nil
            }
        }
        if best.submit?.selected == true {
            prompt.cursor = best.submit?.after
        } else if let i = best.options.firstIndex(where: \.selected) {
            prompt.cursor = prompt.row(ofOption: i)
        }
        return prompt
    }

    /// Grok Build's right-aligned hotkey confirmation/permission prompt:
    ///
    ///     Do you trust the contents of this directory?
    ///     /path/to/project
    ///     Grok Build may run or modify contents in this directory,
    ///                      posing security risks.
    ///
    ///                  Yes, proceed                 y
    ///                  No, quit                     n
    ///
    /// Mirrors desktop-native's `grokHotkeyPrompt` (internal/herdr/prompt_grok.go).
    private static func grokHotkeyPrompt(_ whole: [String]) -> PendingPrompt? {
        let off = max(0, whole.count - 40)
        let raw = Array(whole[off...])
        let lines = raw.map { $0.trimmingCharacters(in: frame) }
        let optRe = /^\s*(?:([❯›>])\s*)?([A-Za-z][^│┃║\r\n]{1,60}?)\s{4,}([a-z])\s*$/
        let confirmRe = /\b(?i:yes|no|allow|deny|proceed|quit|reject|cancel|approve|trust|accept|skip|always|once)\b/
        struct Row { let idx: Int; let label: String; let key: String; let selected: Bool }
        var best: [Row] = []
        var cur: [Row] = []
        var seen = Set<String>()
        func flush() {
            if cur.count >= 2, cur.contains(where: { $0.key == "y" }), cur.contains(where: { $0.key == "n" }) {
                best = cur
            }
            cur.removeAll()
            seen.removeAll()
        }
        var blanks = 0
        for (i, line) in lines.enumerated() {
            if line.isEmpty {
                if !cur.isEmpty {
                    blanks += 1
                    if blanks > 1 { flush() }
                }
                continue
            }
            if let m = line.wholeMatch(of: optRe) {
                let key = String(m.output.3)
                if seen.insert(key).inserted {
                    blanks = 0
                    cur.append(Row(idx: i, label: String(m.output.2).trimmingCharacters(in: .whitespaces), key: key, selected: m.output.1 != nil))
                    continue
                }
            }
            if !cur.isEmpty { flush() }
            blanks = 0
        }
        flush()
        guard best.count >= 2 else { return nil }
        let start = best[0].idx, end = best[best.count - 1].idx
        if inputBoxBelow(lines, end) { return nil }
        var above: [String] = []
        var k = start - 1
        while k >= 0, start - k <= 12 {
            let t = lines[k]
            if t.isEmpty || isRule(t) || t.allSatisfy({ "─━═╭╮╰╯".contains($0) }) {
                if !above.isEmpty { break }
            } else {
                above.append(t)
            }
            k -= 1
        }
        guard !above.isEmpty else { return nil }
        above.reverse()
        let qIdx = above.firstIndex(where: { $0.contains("?") })
        let confirmCount = best.filter { $0.label.firstMatch(of: confirmRe) != nil }.count
        guard qIdx != nil || confirmCount >= 2 else { return nil }
        let qi = qIdx ?? 0
        let question = above[qi]
        let detail = above.enumerated().compactMap { $0.offset == qi ? nil : $0.element }
        let options = best.enumerated().map { i, o in
            Option(number: "\(i + 1)", label: o.label, selected: o.selected, keys: [[o.key]])
        }
        var prompt = PendingPrompt(question: question, options: options)
        if !detail.isEmpty {
            prompt.context = Context(title: "", detail: detail)
        }
        return prompt
    }

    /// Whether the numbered list on rows `start...end` is a menu waiting on
    /// a key, not a list the agent wrote. A list above the agent's own input
    /// box is the transcript's, whatever else it shows: a dialog takes the
    /// input box's place, and agy's answer that ended in "1. … 2. …" over
    /// its idle input box showed as a question to pick from (X: @Orz_C).
    /// Else it needs what only a menu has: a cursor on a row, boxes to tick
    /// or a Submit row, the keys it takes under it, a question header
    /// ("Question 1/1: …"), or nothing under it at all (it holds the bottom
    /// of the screen, where the input box was). desktop-native's
    /// herdr.isMenu.
    private static func isMenu(_ raw: [String], _ lines: [String], _ start: Int, _ end: Int, _ options: [Option], submit: Bool, question: String?) -> Bool {
        if inputBoxBelow(lines, end) { return false }
        if submit || options.contains(where: { $0.selected || $0.checked != nil }) { return true }
        if let h = hintRow(raw), h > start, !underInputBox(raw, h) { return true }
        if let question, question.prefixMatch(of: /Question \d+\/\d+\b/) != nil { return true }
        return lines[(end + 1)...].allSatisfy { $0.isEmpty || isRule($0) }
    }

    /// A box's top or bottom edge: a rule, or a rounded one.
    private static func isBoxEdge(_ t: String) -> Bool {
        if isRule(t) { return true }
        guard t.count >= 3, let f = t.first, let l = t.last else { return false }
        return "╭╰".contains(f) && "╮╯".contains(l) && t.dropFirst().dropLast().allSatisfy { "─━".contains($0) }
    }

    /// The agent's input box shows below row `end`: a prompt row (`>`, `❯`,
    /// `›`, empty or holding a placeholder or a draft) between two edges,
    /// the bottom one within ten rows. A message sent earlier sits under a
    /// rule too ("────\n> 帮我…"), but its text runs on with no rule closing
    /// it before the next turn's, so only a prompt row with no numbered
    /// option on it counts. desktop-native's herdr.InputBoxBelow.
    static func inputBoxBelow(_ lines: [String], _ end: Int) -> Bool {
        let t = lines.map { $0.trimmingCharacters(in: frame) }
        var i = end + 1
        while i < t.count {
            defer { i += 1 }
            guard isBoxEdge(t[i]) else { continue }
            var j = i + 1
            while j < t.count, t[j].isEmpty { j += 1 }
            guard j < t.count, t[j].wholeMatch(of: /[>❯›](\s.*)?/) != nil, t[j].wholeMatch(of: /([❯›>]\s*)?(\d{1,2})[.)]\s+(.+)/) == nil else { continue }
            var k = j + 1
            while k < t.count, k - i <= 10 {
                if isBoxEdge(t[k]) { return true }
                k += 1
            }
        }
        return false
    }

    /// The screen ends in the agent's input box, its footer under it ("esc
    /// to cancel" while agy works, "? for shortcuts" when it is idle): no
    /// dialog is up then, since one takes the input box's place. herdr calls
    /// idle agy blocked when its last answer ends in a numbered list
    /// (X: @Orz_C). desktop-native's herdr.InputBoxShows.
    static func inputBoxShows(_ screen: String) -> Bool {
        let lines = blankHcNotes(screen.components(separatedBy: "\n"))
        // agy's and omp's approval panels stand over their input boxes.
        if agyApprovalRow(lines) != nil || ompApprovalRow(lines) != nil { return false }
        var h = hintRow(lines)
        if h == nil, let last = lines.lastIndex(where: { !$0.trimmingCharacters(in: frame).isEmpty }),
           lines[last].trimmingCharacters(in: frame).prefixMatch(of: /(\? for shortcuts|Press up to edit queued messages)\b/) != nil {
            h = last
        }
        guard let h else { return false }
        return underInputBox(lines, h)
    }

    private static let parenRe = try! NSRegularExpression(pattern: #"\([^()]*\)"#)
    private static let escRe = try! NSRegularExpression(pattern: #"\besc(ape)?\b"#, options: [.caseInsensitive])

    /// The key hints under a dialog, in Claude Code's words and pi's.
    private static let hint = try! NSRegularExpression(
        pattern: #"(\b(enter|return)\b|⏎|↵)\s*(to\s+)?(select|confirm|continue|submit|choose|toggle)\b|\besc(ape)?\b\s*(to\s+)?(cancel|go back|back|close|dismiss|exit|skip)\b"#,
        options: [.caseInsensitive])

    private static let spaceToggle = try! NSRegularExpression(pattern: #"\bspace\s+(to\s+)?toggle\b"#, options: [.caseInsensitive])

    /// The first keys line between the choices (ending on row `start`) and row `end`.
    static func keysRow(_ lines: [String], after start: Int, before end: Int) -> Int? {
        var i = start + 1
        while i < end && i < lines.count {
            let t = lines[i].trimmingCharacters(in: frame)
            let keys = t.contains("(") ? parenRe.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: "") : t
            if !t.isEmpty, hint.firstMatch(in: keys, range: NSRange(keys.startIndex..., in: keys)) != nil { return i }
            i += 1
        }
        return nil
    }

    /// The last line, among the screen's last few, that gives a dialog's keys.
    static func hintRow(_ lines: [String]) -> Int? {
        var seen = 0
        for i in lines.indices.reversed() where seen < 6 {
            let t = lines[i].trimmingCharacters(in: frame)
            if t.isEmpty { continue }
            seen += 1
            // A hint in brackets belongs to a status line, not to a dialog's
            // keys: "⠋ Thinking... (Enter/Esc to cancel)".
            let keys = t.contains("(") ? parenRe.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: "") : t
            if hint.firstMatch(in: keys, range: NSRange(keys.startIndex..., in: keys)) != nil { return i }
        }
        return nil
    }

    /// The screen ends in a choice waiting for a key, by the hints under
    /// it, and not in the agent's input box: agy says "esc to cancel" under
    /// its input box all through a turn. desktop-native's herdr.ScreenDialog.
    static func screenDialog(_ screen: String) -> Bool {
        let lines = blankHcNotes(screen.components(separatedBy: "\n"))
        if agyApprovalRow(lines) != nil || ompApprovalRow(lines) != nil || ompSwitchSheet(lines) != nil { return true }
        guard let h = hintRow(lines) else { return false }
        // Keys above the input box are the transcript's: a dialog takes its place.
        return !underInputBox(lines, h) && !inputBoxBelow(lines, h)
    }

    /// The screen ends in a choice the banner can answer, one the agent
    /// doesn't report itself blocked on (pi's /model, Claude Code's own
    /// dialogs).
    static func screenAsks(_ plain: String) -> Bool { screenDialog(plain) && parse(plain) != nil }

    private static func isRule(_ t: String) -> Bool { t.count >= 3 && t.allSatisfy { "─━═".contains($0) } }

    /// Whether a row (`raw`, and `line` frame-trimmed) goes on with the
    /// choice above it. agy draws its choices two columns in and wraps a long
    /// one back to the first column, or puts it all under the number when it
    /// doesn't fit beside it (Chinese, X: @blankrezzz). A row level with the
    /// choices, an indented description (Claude Code's), a framed row, the
    /// keys under them or a rule is not the choice's.
    private static func wraps(_ raw: String, _ line: String) -> Bool {
        guard !line.isEmpty, let first = raw.unicodeScalars.first, let last = raw.trimmingCharacters(in: .whitespaces).unicodeScalars.last,
              !frame.contains(first), !"│┃║".unicodeScalars.contains(last) else { return false }
        if line.wholeMatch(of: /^([❯›>]\s*)?(\d{1,2})[.)](?:\s+(.+))?$/) != nil || line.wholeMatch(of: /^([❯›>]\s*)?(Submit|Next)(\s{3,}.*)?$/) != nil { return false }
        if line.allSatisfy({ "─━═╭╮╰╯".contains($0) }) { return false }
        let keys = line.contains("(") ? parenRe.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: "") : line
        return hint.firstMatch(in: keys, range: NSRange(keys.startIndex..., in: keys)) == nil
    }

    /// A choice's label with the row it wraps onto: a space between words,
    /// none between Chinese or Japanese characters.
    private static func join(_ label: String, _ more: String) -> String {
        guard let l = label.last, let m = more.first else { return label + more }
        return TerminalCells.width(of: l) == 2 && TerminalCells.width(of: m) == 2 ? label + more : label + " " + more
    }

    /// The rows of HERDR Core's messages (`<hc>…</hc>`) blanked, the row
    /// count kept. Typed into an agent they stay on its screen, and may
    /// carry another screen's words (a child's last lines, its "Esc to
    /// cancel"): read as this screen's, they made a dialog that isn't there
    /// (X: @Orz_C). One cut off by the screen's end stops at a rule.
    /// desktop-native's herdr.blankHcNotes.
    static func blankHcNotes(_ lines: [String]) -> [String] {
        var out = lines
        var inside = false
        for (i, l) in lines.enumerated() {
            if inside {
                if isRule(l.trimmingCharacters(in: frame)) {
                    inside = false
                    continue
                }
                out[i] = ""
                inside = !l.contains("</hc>")
            } else if let m = l.firstMatch(of: /<hc(\s[^>]*)?>/) {
                out[i] = ""
                inside = !l[m.range.upperBound...].contains("</hc>")
            }
        }
        return out
    }

    /// The hint row `h` is the footer of the agent's input box: a prompt
    /// (> or ❯) between two rules right above it, or on the box's bottom
    /// edge itself ("──── esc to cancel").
    private static func underInputBox(_ lines: [String], _ h: Int) -> Bool {
        var bottom = -1
        if lines[h].trimmingCharacters(in: frame).hasPrefix("───") {
            bottom = h
        } else {
            var seen = 0, i = h - 1
            while i >= 0, seen < 3 {
                let t = lines[i].trimmingCharacters(in: frame)
                if !t.isEmpty {
                    seen += 1
                    if isRule(t) {
                        bottom = i
                        break
                    }
                }
                i -= 1
            }
        }
        // agy draws its background tasks in a panel of their own between the
        // input box and the footer ("● [22:47:17] sleep 40 running"): the box
        // is the next one up (X: @Orz_C).
        var panels = 0
        while bottom >= 0, panels < 3 {
            panels += 1
            var top = -1, i = bottom - 1
            while i >= 0, bottom - i <= 10 {
                if isRule(lines[i].trimmingCharacters(in: frame)) {
                    top = i
                    break
                }
                i -= 1
            }
            guard top >= 0 else { return false }
            var tasks = false
            for j in (top + 1)..<bottom {
                let t = lines[j].trimmingCharacters(in: frame)
                if t.isEmpty { continue }
                // A row of agy's background tasks: "● [22:47:17] sleep 40 running".
                if t.firstMatch(of: /^[●○◉◌•]\s*\[\d{1,2}:\d{2}(:\d{2})?\]\s/) != nil {
                    tasks = true
                    continue
                }
                if tasks { return false }
                return t.hasPrefix(">") || t.hasPrefix("❯") || t.hasPrefix("›")
            }
            guard tasks else { return false }
            bottom = top
        }
        return false
    }

    /// A box's left edge dropped, the indent inside it kept.
    private static func stripFrameLeft(_ s: String) -> String {
        let t = s.drop { $0 == " " }
        if let f = t.first, "│┃║".contains(f) { return String(t.dropFirst()) }
        return s
    }

    /// A choice drawn without numbers (desktop's parseBarePrompt): Claude
    /// Code's own dialogs ("Accessing workspace" for a new folder) and pi's
    /// select lists mark the row under the cursor (`❯ No, exit`) and say
    /// under the list which keys answer (`Enter to confirm · Esc to cancel`).
    static func parseBare(_ raw: [String]) -> PendingPrompt? {
        parseBareAt(raw)?.prompt
    }

    /// The rows of a list without numbers are agy's choices each with a line
    /// under it that says what it does, dim and level with them (its "Quota
    /// limit reached" dialog). Under agy's keys row: an even count, the
    /// cursor on a first one, and every second row a sentence (four words or
    /// more) longer than the choice above it. Mirrors desktop-native's
    /// agyDetailPairs (internal/herdr/prompt_bare.go).
    static func agyDetailPairs(_ labels: [String], cur: Int, hint: String) -> Bool {
        let n = labels.count
        guard hint.hasPrefix("Keyboard:"), n >= 4, n % 2 == 0, cur >= 0, cur % 2 == 0 else { return false }
        func words(_ s: String) -> Int { s.split(whereSeparator: \.isWhitespace).count }
        for k in stride(from: 0, to: n, by: 2) {
            let a = words(labels[k]), b = words(labels[k + 1])
            if b < 4 || b <= a { return false }
        }
        return true
    }

    /// parseBare and the row its list starts on.
    ///
    /// pi's /model list marks the model in use with a ✓ between the cursor
    /// and the name, and wraps a row too long for the pane at the left edge:
    ///
    ///     → ✓ qoder/qmodel_38max (Qwen3.8-Max · Qoder) [magpie]
    ///         auto/gemini-4-neon (Gemini 4 Neon · routing group) [magpie] ·
    ///     default
    ///       ✓ claude-fable-5 [anthropic]
    ///
    /// The names line up past the mark, so a marked row counts as level
    /// with the rest, and a row at the edge right under one is the rest of
    /// it. Mirrors desktop-native's parseBareAt (internal/herdr/prompt_bare.go).
    static func parseBareAt(_ raw: [String]) -> (prompt: PendingPrompt, first: Int)? {
        // Keys under the agent's own input box are no dialog's: agy's "esc
        // to cancel" all through a turn, the message sent last ("> 测试…")
        // over the box like a cursor on a list (X: @Orz_C).
        guard let h = hintRow(raw), !underInputBox(raw, h), !inputBoxBelow(raw, h) else { return nil }
        let bareCursor = /^(\s*)([❯›→▶]|>)\s+(\S.*)$/
        let mark = /^[✓✔]\s+/
        var cur = -1, col = 0
        var i = h - 1
        while i >= 0, h - i <= 24 {
            let line = stripFrameLeft(raw[i])
            if let m = line.wholeMatch(of: bareCursor) {
                cur = i
                var text = Substring(m.output.3)
                if let k = text.prefixMatch(of: mark) { text = text[k.range.upperBound...] }
                col = line.count - text.count
                break
            }
            i -= 1
        }
        guard cur >= 0 else { return nil }
        func lead(_ line: String) -> Int { line.prefix { $0 == " " || $0 == "\t" }.count }
        /// The choice on row i, and whether it is marked in use.
        func row(_ i: Int) -> (label: String, marked: Bool)? {
            var line = stripFrameLeft(raw[i])
            while let l = line.last, " │┃║".contains(l) { line.removeLast() }
            var text: Substring
            if i == cur {
                guard let m = line.wholeMatch(of: bareCursor) else { return nil }
                text = m.output.3
            } else {
                let n = lead(line)
                text = Substring(line.trimmingCharacters(in: .whitespaces))
                if text.isEmpty { return nil }
                if let k = text.prefixMatch(of: mark), n + text[k.range].count == col {
                    return (String(text[k.range.upperBound...]).trimmingCharacters(in: .whitespaces), true)
                }
                if n != col { return nil }
            }
            if let k = text.prefixMatch(of: mark) {
                return (String(text[k.range.upperBound...]).trimmingCharacters(in: .whitespaces), true)
            }
            return (String(text).trimmingCharacters(in: .whitespaces), false)
        }
        func blank(_ i: Int) -> Bool { raw[i].trimmingCharacters(in: frame).isEmpty }
        /// Row i is the rest of the row above it, wrapped to the pane's edge.
        /// Never absorb a box border or divider row (`├────┤`).
        func wrapped(_ i: Int) -> Bool {
            guard col >= 2, i > 0, !blank(i), !blank(i - 1) else { return false }
            let t = raw[i].trimmingCharacters(in: frame)
            if t.isEmpty || t.allSatisfy({ "─━═╭╮╰╯├┤┌┐└┘┬┴┼╌┄┈╍▔▁".contains($0) }) { return false }
            if ompApprovalTopTitle(t, ascii: false) != nil { return false }
            return lead(stripFrameLeft(raw[i])) == 0 && row(i) == nil
        }
        var first = cur, last = cur
        i = cur - 1
        while i >= 0 {
            if !blank(i) {
                if wrapped(i) {
                    var j = i - 1
                    while j > 0, wrapped(j) { j -= 1 }
                    guard row(j) != nil else { break }
                    i = j
                } else if row(i) == nil {
                    break
                }
                first = i
            }
            i -= 1
        }
        i = cur + 1
        while i < h {
            if !blank(i) {
                guard row(i) != nil || wrapped(i) else { break }
                last = i
            }
            i += 1
        }
        var rows: [(i: Int, label: String, marked: Bool)] = []
        for i in first...last {
            if let r = row(i) {
                rows.append((i, r.label, r.marked))
            } else if wrapped(i), !rows.isEmpty {
                rows[rows.count - 1].label += " " + raw[i].trimmingCharacters(in: frame)
            }
        }
        // agy's choices each with what it does under it: the second row of a
        // pair is the first's detail, never a choice of its own.
        var details: [Int: String] = [:]
        if agyDetailPairs(rows.map(\.label), cur: rows.firstIndex { $0.i == cur } ?? -1, hint: raw[h].trimmingCharacters(in: frame)) {
            for k in stride(from: 0, to: rows.count, by: 2) { details[rows[k].i] = rows[k + 1].label }
            rows = rows.enumerated().filter { $0.offset % 2 == 0 }.map(\.element)
        }
        var options: [Option] = []
        var cursor: Int?
        for r in rows where !r.label.isEmpty {
            if r.i == cur { cursor = options.count }
            var o = Option(number: String(options.count + 1), label: r.marked ? r.label + " ✓" : r.label, selected: r.i == cur)
            o.detail = details[r.i]
            options.append(o)
        }
        guard options.count >= 2 else { return nil }
        // The question: the dialog's first sentence under its rule, else the
        // line just above the list; the lines between say what it is about.
        // A titled box top border (`╭─ Title ───╮`) ends the dialog and supplies its title.
        var above: [String] = []
        i = first - 1
        while i >= 0, first - i <= 14 {
            let t = raw[i].trimmingCharacters(in: frame)
            if !t.isEmpty, t.allSatisfy({ "─━═╭╮╰╯├┤┌┐└┘▔▁".contains($0) }) { break }
            if let title = ompApprovalTopTitle(t, ascii: false) {
                if !title.isEmpty { above.insert(title, at: 0) }
                break
            }
            above.insert(t, at: 0)
            i -= 1
        }
        while above.first == "" { above.removeFirst() }
        // agy's title row over a dialog of its own ("Antigravity CLI  quota
        // limit reached") names the program; the question is the row under it.
        if above.count > 1, above[0].prefixMatch(of: /Antigravity CLI\s{2,}\S/) != nil { above.removeFirst() }
        while above.first == "" { above.removeFirst() }
        while above.last == "" { above.removeLast() }
        // A search box over the list (pi's /model: "> " and what was typed)
        // is no part of the question.
        if let l = above.last, l.wholeMatch(of: /[>❯›](\s.*)?/) != nil {
            above.removeLast()
            while above.last == "" { above.removeLast() }
        }
        // A question too long for the pane goes on on the next row: rows
        // join up to one that ends a sentence.
        var question = above.first
        var k = above.isEmpty ? 0 : 1
        while k < above.count, !above[k].isEmpty, let q = question, q.wholeMatch(of: /.*[.?!:;。？！：；…)）]/) == nil {
            question = q + " " + above[k]
            k += 1
        }
        var prompt = PendingPrompt(question: question, options: options)
        prompt.bare = true
        prompt.cursor = cursor
        var detail: [String] = [], para = ""
        for l in above.dropFirst(k) {
            if l.isEmpty {
                if !para.isEmpty { detail.append(para) }
                para = ""
            } else {
                para += para.isEmpty ? l : " " + l
            }
        }
        if !para.isEmpty { detail.append(para) }
        if let title = detail.first { prompt.context = Context(title: title, detail: Array(detail.dropFirst())) }
        let trimmedHint = raw[h].trimmingCharacters(in: frame)
        prompt.cancel = escRe.firstMatch(in: trimmedHint, range: NSRange(trimmedHint.startIndex..., in: trimmedHint)) != nil
        return (prompt, first)
    }

    /// What the question at row `q` is about, from the rows above it, read
    /// by their shape rather than their count: up to the rule that opens the
    /// panel (─ or ╭), or to the top of the screen when the panel is taller
    /// than it (`clipped`). In it, blocks part at blank and dashed (╌) rows,
    /// and a block's rows are either quoted (│) or not. Claude Code's panel:
    ///
    ///     ──────────────────────────────
    ///      Bash command · from the fork agent     title, then detail rows
    ///      Clone plugins repo and fetch PR heads
    ///     ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
    ///      │ cd ~/x && git clone -q https://    the command: the first quoted block
    ///      │ github.com/a/plugins plugins-rr
    ///     ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
    ///      │ Dangerous rm operation not ruled out   notes: whatever follows it
    ///
    ///      Do you want to proceed?
    ///
    /// An older one boxes it (╭) with the command indented. When none of
    /// this fits, `raw` keeps the rows as the screen shows them. Mirrors
    /// desktop-native's promptContext (internal/herdr/prompt_context.go).
    static func context(_ raw: [String], above q: Int) -> Context? {
        var i = q - 1
        while i >= 0 {
            let t = raw[i].trimmingCharacters(in: .whitespaces)
            if !t.isEmpty, t.allSatisfy({ "─━═╭╮".contains($0) }) { break }
            i -= 1
        }
        let clipped = i < 0
        let region = Array(raw[(i + 1)..<q])
        var boxed = !clipped && raw[i].trimmingCharacters(in: .whitespaces).hasPrefix("╭")
        if clipped {
            // A box whose top is off the screen: its rows end in │ too.
            var seen = false
            boxed = !region.isEmpty
            for l in region {
                let t = l.trimmingCharacters(in: .whitespaces)
                if t.isEmpty { continue }
                seen = true
                if !t.hasPrefix("│") || !t.hasSuffix("│") || t.unicodeScalars.count < 2 {
                    boxed = false
                    break
                }
            }
            boxed = boxed && seen
        }
        // Where the panel's rows wrap: a column short of its rules' width
        // (or, with none, the screen's).
        var width = 0
        for l in raw[max(i, 0)..<q] {
            let t = l.trimmingCharacters(in: .whitespaces)
            if !t.isEmpty, t.allSatisfy({ "─━═╭╮╌┄┈╍".contains($0) }) {
                width = max(width, TerminalCells.width(of: trimRight(l)))
            }
        }
        if width == 0 { width = raw.map { TerminalCells.width(of: trimRight($0)) }.max() ?? 0 }
        width -= 1

        struct Row {
            /// The row's words, frame and quote bar gone.
            var text: String
            /// Where its words end on screen, in cells.
            var cells: Int
        }
        struct Block {
            var quoted: Bool
            var indented: Bool
            var rows: [Row]
        }
        var blocks: [Block] = []
        var open = false
        for l in region {
            var line = trimRight(l)
            var edge = width
            var indented = line.hasPrefix("   ")
            if boxed {
                let lead = line.prefix { $0 == " " }.count
                line = String(line.dropFirst(lead))
                if line.hasPrefix("│") { line.removeFirst() }
                if line.hasSuffix("│") {
                    line.removeLast()
                    edge = width - 2
                }
                indented = line.hasPrefix("   ")
                line = String(repeating: " ", count: lead + 1) + trimRight(line)
            }
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty || t.allSatisfy({ "╌┄┈╍".contains($0) }) {
                open = false
                continue
            }
            let quoted = t.hasPrefix("│")
            var text = t
            if quoted {
                // The bar and the one space after it; the rest is the
                // text's own indent (a heredoc's, a script's).
                text.removeFirst()
                if text.hasPrefix(" ") { text.removeFirst() }
            }
            let row = Row(text: text, cells: TerminalCells.width(of: line) + (width - edge))
            if open, let last = blocks.last, last.quoted == quoted {
                blocks[blocks.count - 1].rows.append(row)
            } else {
                blocks.append(Block(quoted: quoted, indented: indented, rows: [row]))
                open = true
            }
        }
        // Joins rows the terminal wrapped and keeps the line breaks the text
        // has: a row ends where the text did when the next row's first word
        // would have fit after it. A word too long for a row is cut at the
        // edge (a path, a run of CJK): it goes back together without a space.
        func unwrap(_ rows: [Row]) -> [String] {
            var out: [String] = []
            for (k, r) in rows.enumerated() {
                if k > 0 {
                    let prev = rows[k - 1]
                    if prev.cells + 1 + firstWordCells(r.text) > width {
                        let full = prev.cells + (r.text.first.map { TerminalCells.width(of: $0) } ?? 0) > width
                        let sep = full && lastWordCells(prev.text) + firstWordCells(r.text) > width - 4 ? "" : " "
                        out[out.count - 1] += sep + r.text
                        continue
                    }
                }
                out.append(r.text)
            }
            return out
        }
        func lines(_ b: Block) -> String { unwrap(b.rows).joined(separator: "\n") }
        func prose(_ b: Block) -> String { b.rows.map { $0.text.trimmingCharacters(in: .whitespaces) }.joined(separator: " ") }
        func rawText() -> Context? {
            guard let text = screenText(region) else { return nil }
            return Context(title: "", clipped: clipped, raw: text)
        }
        guard let first = blocks.first else { return nil }
        var context = Context(title: "", clipped: clipped)
        var rest = blocks[...]
        if !clipped || !first.quoted && !(boxed && first.indented) {
            if first.quoted { return rawText() }
            let head = unwrap(first.rows)
            if clipped {
                // The top of the screen is part of something taller: no title.
                context.detail += head
            } else {
                context.title = head[0]
                context.detail += head.dropFirst()
            }
            rest = blocks.dropFirst()
        }
        if let c = rest.firstIndex(where: \.quoted) {
            context.command = lines(rest[c])
            for b in rest[..<c] { context.detail.append(prose(b)) }
            for b in rest[(c + 1)...] { context.notes.append(prose(b)) }
        } else if boxed, let box = rest.first, box.indented {
            if clipped {
                // The box's top is gone, and with it where the command began.
                context.command = lines(box)
            } else {
                // The box: the command, then what it does.
                context.command = box.rows[0].text
                context.detail += box.rows.dropFirst().map(\.text)
            }
            for b in rest.dropFirst() { context.notes.append(prose(b)) }
        } else {
            return rawText()
        }
        return context
    }

    private static func trimRight(_ s: String) -> String {
        var s = Substring(s)
        while s.last == " " { s.removeLast() }
        return String(s)
    }

    /// How wide `s`'s first word is, up to a space: the unit the terminal's
    /// word wrap moves to the next row (a run of CJK is one too).
    private static func firstWordCells(_ s: String) -> Int {
        s.prefix { !$0.isWhitespace }.reduce(0) { $0 + TerminalCells.width(of: $1) }
    }

    /// How wide `s`'s last word is.
    private static func lastWordCells(_ s: String) -> Int {
        s.reversed().prefix { !$0.isWhitespace }.reduce(0) { $0 + TerminalCells.width(of: $1) }
    }

    /// Rows as the screen shows them, less the indent they share and the
    /// blank rows around them; nil when they are all blank.
    private static func screenText(_ rows: [String]) -> String? {
        let blank: (String) -> Bool = { $0.allSatisfy(\.isWhitespace) }
        guard let lo = rows.firstIndex(where: { !blank($0) }), let hi = rows.lastIndex(where: { !blank($0) }) else { return nil }
        let kept = rows[lo...hi]
        let indent = kept.filter { !blank($0) }.map { $0.prefix { $0 == " " }.count }.min() ?? 0
        return kept.map { l in
            let l = trimRight(l)
            return l.utf8.count >= indent ? String(l.dropFirst(indent)) : ""
        }.joined(separator: "\n")
    }

    private struct Submit {
        var label: String
        /// How many options come before it.
        var after: Int
        var selected: Bool
    }

    private static let bars: Set<Character> = ["│", "┃", "║"]

    /// The display column of a vertical divider that most rows cross, such
    /// as a side panel's edge (Claude Code's /diff panel). The panel draws
    /// its edge down rows left blank too, so a mostly empty screen still
    /// counts them; at least two rows need text on both its left and right,
    /// so a box's edges and internal scroll bar never count.
    static func dividerColumn(_ lines: [String]) -> Int? {
        var hits: [Int: Int] = [:]
        var texted: [Int: Int] = [:]
        var righted: [Int: Int] = [:]
        var rows = 0
        for line in lines where line.contains(where: { !$0.isWhitespace }) {
            rows += 1
            var col = 0
            var text = false
            var pending: [Int] = []
            for ch in line {
                if bars.contains(ch) {
                    if col > 0 {
                        hits[col, default: 0] += 1
                        pending.append(col)
                    }
                    if text { texted[col, default: 0] += 1 }
                } else if !ch.isWhitespace {
                    text = true
                    if !pending.isEmpty {
                        for pc in pending { righted[pc, default: 0] += 1 }
                        pending.removeAll(keepingCapacity: true)
                    }
                }
                col += TerminalCells.width(of: ch)
            }
        }
        let top = hits.filter { (texted[$0.key] ?? 0) >= 2 && (righted[$0.key] ?? 0) >= 2 }
            .max { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) }
        guard rows >= 4, let top, top.value * 2 >= rows else { return nil }
        return top.key
    }

    /// Where a panel beside the main column starts when it is drawn by its
    /// background alone, with no edge for `dividerColumn`: Claude Code's
    /// /diff panel. Its rows start their text at one column, past a gap,
    /// down most of the screen; prose and the main column's own rows don't
    /// line up there.
    static func panelColumn(_ lines: [String]) -> Int? {
        var hits: [Int: Int] = [:]
        var rows = 0
        for line in lines where line.contains(where: { !$0.isWhitespace }) {
            rows += 1
            var col = 0
            var gap = 0
            for ch in line {
                if ch.isWhitespace {
                    gap += 1
                } else {
                    // A word after one space in a line of prose doesn't
                    // count; two spaces, or a row blank up to it, do.
                    if col >= panelMinColumn && (gap >= 2 || gap == col) { hits[col, default: 0] += 1 }
                    gap = 0
                }
                col += TerminalCells.width(of: ch)
            }
        }
        guard let top = hits.max(by: { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) }) else { return nil }
        let second = hits.filter { abs($0.key - top.key) > 1 }.map(\.value).max() ?? 0
        guard top.value >= 6, top.value * 4 >= rows, top.value >= second * 2 else { return nil }
        return top.key
    }

    /// A panel beside the main column starts past this.
    private static let panelMinColumn = 40

    /// The part of `line` drawn left of display column `columns`.
    static func prefix(_ line: String, columns: Int) -> String {
        var col = 0
        var out = ""
        for ch in line {
            col += TerminalCells.width(of: ch)
            if col > columns { break }
            out.append(ch)
        }
        return out
    }
}

/// An error the agent printed in its terminal and nowhere else.
/// Antigravity (agy) keeps a refused turn out of its transcript: the chat
/// would end at the message sent, while the screen says why —
/// `⚠ This service has been disabled… / Error ID: …`.
struct ScreenFailure: Equatable, Sendable {
    var message: String
    var errorID: String?

    private static func isRule(_ s: String) -> Bool {
        s.count >= 3 && s.allSatisfy { "─━═-".contains($0) }
    }

    /// The last warning printed below the last line echoing a message sent
    /// (`> 测试一下`), above the live prompt; nil when the agent said
    /// anything else after it, or no message was sent.
    static func parse(_ screen: String) -> ScreenFailure? {
        let lines = screen.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        // The live prompt: the last `>` line between rules.
        guard let live = lines.lastIndex(where: { $0 == ">" || $0.hasPrefix("> ") }) else { return nil }
        guard let sent = lines[..<live].lastIndex(where: { $0.hasPrefix("> ") && $0.count > 2 }) else { return nil }
        var i = sent + 1
        // The sent message may wrap over several rows.
        while i < live, !lines[i].isEmpty, !lines[i].hasPrefix("⚠"), !isRule(lines[i]) { i += 1 }
        while i < live, lines[i].isEmpty { i += 1 }
        guard i < live, lines[i].hasPrefix("⚠") else { return nil }
        var text: [String] = [String(lines[i].dropFirst()).trimmingCharacters(in: .whitespaces)]
        var errorID: String?
        i += 1
        while i < live, !lines[i].isEmpty, !isRule(lines[i]) {
            if let m = lines[i].firstMatch(of: /^Error ID:\s*(\S+)/) { errorID = String(m.1) } else { text.append(lines[i]) }
            i += 1
        }
        // Past the block only blank rows and the prompt's rule.
        guard lines[i..<live].allSatisfy({ $0.isEmpty || isRule($0) }) else { return nil }
        let message = text.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        guard !message.isEmpty else { return nil }
        return ScreenFailure(message: message, errorID: errorID)
    }
}

extension Font {
    /// The terminal face chosen in Settings, so prompt icons and powerline
    /// glyphs from the Mac draw instead of boxing out.
    static func terminalFace(size: CGFloat) -> Font { Font(TerminalFont.current.uiFont(size: size)) }
}

/// How many cells a character takes in a terminal, and the kerning that
/// makes the phone's font agree. The terminal face is monospaced, but CJK
/// text and emoji fall back to fonts whose glyphs are not two cells wide,
/// which would push the rest of the line (box edges, columns) out of place.
@MainActor
enum TerminalCells {
    /// 2 for East Asian wide characters and emoji, otherwise 1.
    nonisolated static func width(of ch: Character) -> Int {
        guard let first = ch.unicodeScalars.first, !ch.isASCII else { return 1 }
        if ch.unicodeScalars.contains("\u{FE0F}") || first.properties.isEmojiPresentation { return 2 }
        switch first.value {
        case 0x1100...0x115F, 0x2E80...0x303E, 0x3041...0x33FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xA000...0xA4CF,
             0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x20000...0x3FFFD:
            return 2
        default:
            return 1
        }
    }

    nonisolated static func width(of line: String) -> Int { line.reduce(0) { $0 + width(of: $1) } }

    /// Advances at 100 pt, per font, measured once. They scale linearly.
    private static var advances: [String: [Character: CGFloat]] = [:]

    private static func advance(_ ch: Character, in font: UIFont) -> CGFloat {
        if let w = advances[font.fontName]?[ch] { return w * font.pointSize / 100 }
        let w = (String(ch) as NSString).size(withAttributes: [.font: font.withSize(100)]).width
        advances[font.fontName, default: [:]][ch] = w
        return w * font.pointSize / 100
    }

    /// The width of one cell.
    static func cell(_ font: UIFont) -> CGFloat { advance("0", in: font) }

    /// Styled terminal text in which every character spans exactly its cells.
    static func aligned(_ raw: String, font: UIFont, scheme: TerminalScheme? = nil) -> AttributedString {
        let cell = cell(font)
        return ANSIText.parse(raw, kern: { ch in CGFloat(width(of: ch)) * cell - advance(ch, in: font) }, scheme: scheme)
    }
}

/// How the screen fits the pane's columns onto the phone.
enum TerminalWidthMode: String, CaseIterable, Identifiable {
    /// Wrapped again at the phone's width, at a size you pinch: paragraphs
    /// the pane wrapped are joined and wrapped to the phone's columns.
    case reflow
    /// The pane's real width at a size you pinch; scrolls both ways.
    case original
    /// The font shrinks until every column fits the phone's width.
    case fit

    var id: String { rawValue }

    var title: String {
        switch self {
        case .reflow: String(localized: "Wrap to Phone")
        case .original: String(localized: "Original Width")
        case .fit: String(localized: "Shrink to Fit")
        }
    }

    var symbol: String {
        switch self {
        case .reflow: "text.justify.left"
        case .original: "arrow.left.and.right"
        case .fit: "arrow.right.and.line.vertical.and.arrow.left"
        }
    }
}

/// The screen's menu: the text size a step at a time, and how the pane's
/// width fits the phone. In the bar, or in the page's header when the page
/// draws it (X: @Orz_C found no way to size the text: the bar was hidden).
struct AgentScreenMenu: View {
    struct PaneSize: Equatable { var cols: Int; var rows: Int }
    var paneSize: PaneSize?
    @AppStorage("agents.screen.layout") private var widthMode: TerminalWidthMode = .reflow
    @AppStorage(TerminalTextSize.defaultsKey) private var fontSize: Double = Double(TerminalTextSize.standard)

    private var size: CGFloat { TerminalTextSize.clamped(CGFloat(fontSize)) }

    var body: some View {
        Menu {
            // Safari's text size row: smaller, the size, larger.
            ControlGroup {
                Button { step(-1) } label: { Label("Smaller Text", systemImage: "textformat.size.smaller") }
                    .disabled(size <= TerminalTextSize.range.lowerBound)
                Button {} label: { Text("\(Int(size.rounded())) pt") }
                    .disabled(true)
                    .accessibilityLabel(String(localized: "Text Size"))
                    .accessibilityValue("\(Int(size.rounded())) pt")
                Button { step(1) } label: { Label("Larger Text", systemImage: "textformat.size.larger") }
                    .disabled(size >= TerminalTextSize.range.upperBound)
            }
            .controlGroupStyle(.compactMenu)
            // A step at a time, the menu stays to take the next.
            .menuActionDismissBehavior(.disabled)
            Picker("Width", selection: Binding(get: { widthMode }, set: { mode in
                Haptics.selection()
                withAnimation(Motion.snappy) { widthMode = mode }
            })) {
                ForEach(TerminalWidthMode.allCases) { mode in
                    Label(mode.title, systemImage: mode.symbol).tag(mode)
                }
            }
            .pickerStyle(.inline)
            if let paneSize {
                Text("Pane is \(paneSize.cols) × \(paneSize.rows)")
            }
        } label: {
            // Titled, for a rail's overflow menu (AgentPaneView.railBar).
            Label {
                Text("Screen width")
            } icon: {
                Image(systemName: widthMode.symbol)
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .accessibilityLabel("Screen width")
        .accessibilityIdentifier("agentScreenMenu")
        .tint(Theme.Text.primary)
    }

    /// Shrink to Fit takes its size from the width: a step leaves it for
    /// Wrap to Phone, at the size shown in the menu, one step on.
    private func step(_ direction: Int) {
        Haptics.selection()
        let from = size
        withAnimation(Motion.snappy) {
            if widthMode == .fit { widthMode = .reflow }
            fontSize = Double(TerminalTextSize.stepped(from, by: direction))
        }
    }
}

/// Terminal output on a fixed grid: lines never wrap, and every character
/// keeps its column, so boxes and TUIs look as they do on the Mac.
struct TerminalGrid: View {
    /// The screen's lines, each already cell-aligned.
    let lines: [AttributedString]
    let fontSize: CGFloat
    let columns: Int
    /// While typing, a long press is the arrow keys' (AgentScreenView), not a copy's.
    var selectable = true

    var body: some View {
        let font = TerminalFont.current.uiFont(size: fontSize)
        // A Text per line, not one for the screen: a frame usually changes a
        // line or two, and only those are laid out again. One Text for 50
        // lines of a Claude Code screen took ~300 ms to lay out on every
        // frame (pushed every 280 ms), so the phone stopped answering.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(lines.indices, id: \.self) { i in
                Text(lines[i])
                    .font(Font(font))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: true)
                    .background(alignment: .topLeading) { Self.cellBackgrounds(lines[i], cell: TerminalCells.cell(font)) }
            }
        }
        .frame(minWidth: CGFloat(columns) * TerminalCells.cell(font), alignment: .leading)
        .modifier(Selectable(on: selectable))
    }

    private struct Selectable: ViewModifier {
        let on: Bool
        func body(content: Content) -> some View {
            if on { content.textSelection(.enabled) } else { content.textSelection(.disabled) }
        }
    }

    /// A line's cell backgrounds, painted the full height of the row. Text
    /// fills a run's background only behind its glyphs, so a TUI that paints
    /// the whole screen (Grok Build, opencode) showed a seam between rows.
    /// Fast path: skip building a Canvas entirely on lines with no background runs.
    @ViewBuilder
    static func cellBackgrounds(_ line: AttributedString, cell: CGFloat) -> some View {
        let spans = backgroundSpans(line, cell: cell)
        if !spans.isEmpty {
            Canvas { context, size in
                for s in spans {
                    context.fill(Path(CGRect(x: s.x, y: 0, width: s.width, height: size.height)), with: .color(s.color))
                }
            }
            .allowsHitTesting(false)
        }
    }

    private static func backgroundSpans(_ line: AttributedString, cell: CGFloat) -> [(x: CGFloat, width: CGFloat, color: Color)] {
        var hasBg = false
        for run in line.runs where run.backgroundColor != nil {
            hasBg = true
            break
        }
        guard hasBg else { return [] }
        var spans: [(x: CGFloat, width: CGFloat, color: Color)] = []
        var col = 0
        for run in line.runs {
            let cells = TerminalCells.width(of: String(line[run.range].characters))
            if let bg = run.backgroundColor, cells > 0 {
                spans.append((CGFloat(col) * cell, CGFloat(cells) * cell, bg))
            }
            col += cells
        }
        return spans
    }

    /// Splits styled text at its line breaks; an empty line keeps a space so
    /// it still takes a line's height.
    static func lines(_ text: AttributedString) -> [AttributedString] {
        var out: [AttributedString] = []
        var start = text.startIndex
        var i = text.startIndex
        let chars = text.characters
        while i < text.endIndex {
            let next = chars.index(after: i)
            if chars[i] == "\n" {
                out.append(AttributedString(text[start..<i]))
                start = next
            }
            i = next
        }
        out.append(AttributedString(text[start..<text.endIndex]))
        return out.map { $0.characters.isEmpty ? AttributedString(" ") : $0 }
    }
}

/// A pane's screen as the Mac pushes it over /ws/herdr/screen, or, from an
/// Biny that has no such socket, read every second or so.
@MainActor
@Observable
final class AgentScreenFeed {
    private(set) var text = ""
    /// Where the terminal's cursor is, when the program shows it and the
    /// pane's herdr says.
    private(set) var cursor: TerminalCursor?
    /// The pane's size in cells, once known.
    private(set) var cols: Int?
    private(set) var rows: Int?
    /// The widest line, in cells, and how many lines there are.
    private(set) var widest = 0
    private(set) var lineCount = 0

    /// The pane's recent lines, read when the reader scrolls up past the
    /// screen, shown in its place until they scroll back to the bottom.
    private(set) var history: String?
    @ObservationIgnored private var historyLines = 0
    /// The read came back with all the lines asked for: there may be more.
    @ObservationIgnored private var historyFull = false
    @ObservationIgnored private var loadingHistory = false
    /// Bumped by `dropHistory`: a read that set out before it is stale (the
    /// reader is back at the live screen) and must not cover it.
    @ObservationIgnored private var historyEpoch = 0
    /// Bumped each time a read puts more lines above the reader: the
    /// screen's next growth is theirs, and the reader stays on the lines
    /// they were reading (`KeepPlaceAboveHistory`).
    @ObservationIgnored private(set) var historyLanded = 0
    /// The reader's finger is on the glass, or the scroll still moves (a
    /// bounce back from past the top takes the offset back as it goes): a
    /// scroll can't be moved then, so lines read meanwhile wait
    /// (`pendingHistory`) for it to come to rest.
    @ObservationIgnored private var held = false
    @ObservationIgnored private var pendingHistory: (text: String, lines: Int, full: Bool)?
    /// The scroll moves, under the reader's finger or from their fling.
    var scrolling: Bool { held }

    /// The live screen as it was when the reader scrolled up off its end:
    /// shown in its place until they are back at the end or send a key, as
    /// a terminal's scrollback stays put under a reader paging back. The
    /// live screen slides up a line for every line an agent prints, and it
    /// went on sliding under the reader — Antigravity's output moved the
    /// page they were reading (X: @Orz_C).
    private(set) var paused: (text: String, cursor: TerminalCursor?)?
    /// The page shows the live screen and keeps its end in view.
    var following: Bool { paused == nil && history == nil }

    /// The program scrolls itself: a full-screen agent (Claude Code) keeps
    /// no lines above the screen for the phone to read back, and moves its
    /// own transcript on the mouse wheel. A swipe goes to it as wheel turns
    /// then, as a trackpad's would on the Mac.
    var wheel: Bool { Self.wheelGoesToApp(agent: agentName, linesAbove: linesAbove, alt: alt, sgrMouse: sgrMouse) }
    /// What pane.get last said: the agent, and the lines herdr keeps above
    /// the screen (nil: not said, as herdr-core never does).
    private var agentName: String?
    private var linesAbove: Double?
    /// What the screen's reads say: the program has the alternate screen,
    /// and asked for the mouse in SGR reports (herdr-core says both).
    private(set) var alt = false
    private var sgrMouse = false
    /// Agents that draw full-screen and take the wheel. A program that
    /// doesn't ask for the mouse would get the turns as typed text, so it
    /// takes being sure.
    nonisolated static let wheelAgents: Set<String> = ["claude"]

    nonisolated static func scrollsItself(agent: String?, scroll: JSONValue?) -> Bool {
        guard let agent, wheelAgents.contains(agent), let above = scroll?["max_offset_from_bottom"]?.double else { return false }
        return above == 0
    }

    /// Whether a swipe goes to the program as the wheel, as on desktop
    /// (hdtScrollback, wheelTracked): herdr-core reports no lines above the
    /// screen, but says when the alternate screen is up, which has none;
    /// there a program that asked for the mouse takes the wheel too.
    /// Reading history over herdr-core's full-screen Claude Code found
    /// nothing, so the screen did not move (Discord: tangcuyu).
    nonisolated static func wheelGoesToApp(agent: String?, linesAbove: Double?, alt: Bool, sgrMouse: Bool) -> Bool {
        guard let above = linesAbove ?? (alt ? 0 : nil), above == 0 else { return false }
        return sgrMouse || scrollsItself(agent: agent, scroll: ["max_offset_from_bottom": .number(above)])
    }

    /// The alternate screen and the mouse, from a read of the screen.
    private func applyModes(_ read: JSONValue?) {
        let a = read?["alt"]?.bool == true
        let m = read?["mouse"].map { $0["tracking"]?.string != nil && $0["sgr"]?.bool == true } == true
        if a != alt { alt = a }
        if m != sgrMouse { sgrMouse = m }
    }

    /// Turns of the wheel at a cell of the pane, as an xterm SGR report;
    /// up shows what came before.
    nonisolated static func wheelReport(up: Bool, turns: Int, col: Int, row: Int) -> String {
        String(repeating: "\u{1B}[<\(up ? 64 : 65);\(max(1, col));\(max(1, row))M", count: max(0, turns))
    }

    /// Whether the pane's program scrolls itself, asked again every few
    /// seconds while the screen is open: an agent may start, quit or
    /// leave its full screen behind.
    func watchWheel(_ agents: AgentsModel, paneID: String) async {
        while !Task.isCancelled {
            if let res = try? await agents.rpc("pane.get", ["pane_id": .string(paneID)]) {
                let pane = res["pane"]
                let agent = pane?["agent"]?.string ?? agents.snapshot.pane(paneID)?.agent
                let above = pane?["scroll"]?["max_offset_from_bottom"]?.double
                if agent != agentName { agentName = agent }
                if above != linesAbove { linesAbove = above }
            }
            try? await Task.sleep(for: .seconds(4))
        }
    }

    @ObservationIgnored private var wheelSends: Task<Void, Never>?

    /// Sends the turns in the order swiped, a call at a time. They land in
    /// the transcript's part of the screen, its upper third.
    func sendWheel(_ agents: AgentsModel, paneID: String, up: Bool, turns: Int) {
        guard turns > 0 else { return }
        let text = Self.wheelReport(up: up, turns: turns, col: (cols ?? 80) / 2, row: (rows ?? 24) / 3)
        let before = wheelSends
        wheelSends = Task {
            await before?.value
            _ = try? await agents.rpc("pane.send_text", ["pane_id": .string(paneID), "text": .string(text)])
        }
    }

    static let historyFirst = 500
    static let historyMax = 20000
    /// The lines the next read asks for after one of n, 0 at the most.
    static func historyNext(_ n: Int) -> Int {
        if n <= 0 { return historyFirst }
        if n >= historyMax { return 0 }
        return min(n * 4, historyMax)
    }

    /// Reads the lines above the screen; at the top of what it read, reads
    /// again asking for more (500, 2000, 8000, 20000), as desktop does.
    func loadHistory(_ agents: AgentsModel, paneID: String) async {
        guard !loadingHistory, pendingHistory == nil else { return }
        var lines = Self.historyFirst
        if history != nil {
            guard historyFull else { return }
            lines = Self.historyNext(historyLines)
            guard lines > 0 else { return }
        }
        loadingHistory = true
        defer { loadingHistory = false }
        let epoch = historyEpoch
        let shown = lineCount
        func read(_ format: String) async -> String? {
            let res = try? await agents.rpc("pane.read", ["pane_id": .string(paneID), "source": "recent", "format": .string(format), "lines": .number(Double(lines))])
            return res?["read"]?["text"]?.string?.trimmingTrailingBlankLines()
        }
        // In color first; an app's own history (pi's) comes only as text.
        guard var t = await read("ansi") else { return }
        if t.components(separatedBy: "\n").count <= shown {
            guard let plain = await read("text") else { return }
            t = plain
        }
        // Back at the bottom (or a command sent) while the read was out:
        // the live screen stays (Discord: Ian — a screen opened at its top
        // read its history, the scroll to the end landed first, and the
        // history then covered the live screen: nothing typed showed until
        // the screen was opened again).
        guard epoch == historyEpoch else { return }
        let n = t.components(separatedBy: "\n").count
        guard n > shown else { return }
        if let had = history, t.count <= had.count { historyFull = false; return }
        let read = (text: t, lines: lines, full: n >= lines)
        if held { pendingHistory = read } else { land(read) }
    }

    private func land(_ read: (text: String, lines: Int, full: Bool)) {
        historyLanded += 1
        history = read.text
        historyLines = read.lines
        historyFull = read.full
    }

    /// The scroll started moving, or came to rest.
    func hold(_ on: Bool) {
        held = on
        if !on, let read = pendingHistory {
            pendingHistory = nil
            land(read)
        }
    }

    /// Back at the bottom: the live screen again.
    func dropHistory() {
        historyEpoch += 1
        pendingHistory = nil
        if history != nil { history = nil }
        historyLines = 0
        historyFull = false
    }

    /// The reader scrolled up off the end: the screen holds still under them.
    func leave() {
        guard paused == nil, history == nil else { return }
        paused = (text, cursor)
    }

    /// Back at the end, or a key sent: the live screen, followed again.
    func resume() {
        dropHistory()
        if paused != nil { paused = nil }
    }

    /// The text on the page: the history, the screen held for a reader
    /// scrolled up, or the live screen.
    var shownText: String { history ?? paused?.text ?? text }

    private enum FollowEnd { case gone, dropped, unsupported }

    /// Whether the socket has spoken yet; read by its watchdog.
    @MainActor private final class Heard { var value = false }

    /// The size asked of the Mac, nil when nothing is. While the keyboard is
    /// up the pane is as tall as the rows above it, so an agent draws its
    /// lists (omp's /model) where the phone can see them (Orz_C on X). A
    /// full-screen program (OpenCode, Grok Build) is laid out for the phone
    /// as well, at its columns and rows, since wrapping a drawn screen again
    /// can only tear it (X: @abbottcn). The pane gets its own size back when
    /// neither holds, or the phone leaves.
    @ObservationIgnored private var asked: (cols: Int, rows: Int)?
    /// The pane's size before the phone asked: it is never asked to grow.
    @ObservationIgnored private var ownCols: Int?
    @ObservationIgnored private var ownRows: Int?
    /// The screen socket while it is open, to ask on.
    @ObservationIgnored private var live: (any BackendSocket)?

    private static func sizeMessage(_ size: (cols: Int, rows: Int)) -> String {
        let m: JSONValue = ["type": "size", "cols": .number(Double(size.cols)), "rows": .number(Double(size.rows)), "typing": true]
        return m.text
    }

    /// What the pane is asked to be: `keyboardRows` of the screen are above
    /// the keyboard (nil with it away), and `phone` is the grid the screen
    /// has room for when the program's own layout should fit it (nil
    /// otherwise). Never wider or taller than the pane was.
    nonisolated static func wanted(own: (cols: Int, rows: Int), keyboardRows: Int?, phone: (cols: Int, rows: Int)?) -> (cols: Int, rows: Int)? {
        var c = own.cols
        var r = own.rows
        if let phone {
            c = min(c, max(12, phone.cols))
            r = min(r, max(2, phone.rows))
        }
        if let keyboardRows { r = min(r, max(2, keyboardRows)) }
        return c == own.cols && r == own.rows ? nil : (c, r)
    }

    /// Asks the Mac for the size `wanted` gives, or gives the pane its own back.
    func askSize(keyboardRows: Int?, phone: (cols: Int, rows: Int)?) async {
        var want: (cols: Int, rows: Int)?
        if keyboardRows != nil || phone != nil {
            guard let c = ownCols ?? cols, let r = ownRows ?? rows else { return }
            want = Self.wanted(own: (c, r), keyboardRows: keyboardRows, phone: phone)
        }
        if want?.cols == asked?.cols, want?.rows == asked?.rows { return }
        let had = asked
        asked = want
        if let want {
            if had == nil { (ownCols, ownRows) = (cols, rows) }
            try? await live?.send(text: Self.sizeMessage(want))
        } else {
            (ownCols, ownRows) = (nil, nil)
            if had != nil { try? await live?.send(text: #"{"type":"release"}"#) }
        }
    }

    func run(_ agents: AgentsModel, paneID: String) async {
        // Something on screen right away, whichever way the rest arrives.
        await poll(agents, paneID: paneID, size: true)
        var pushRetry = ContinuousClock.now
        var polls = 0
        while !Task.isCancelled {
            if ContinuousClock.now >= pushRetry {
                switch await follow(agents.backend, paneID: paneID) {
                case .gone:
                    return
                case .dropped:
                    try? await Task.sleep(for: .milliseconds(500))
                    continue
                case .unsupported:
                    // An older Biny, or no link right now. Poll, and try
                    // the socket again in a while.
                    pushRetry = .now + .seconds(30)
                }
            }
            polls += 1
            await poll(agents, paneID: paneID, size: polls % 10 == 0)
            try? await Task.sleep(for: .milliseconds(agents.snapshot.pane(paneID)?.agentStatus == .working ? 700 : 1400))
        }
    }

    private func poll(_ agents: AgentsModel, paneID: String, size: Bool) async {
        if size, let res = try? await agents.rpc("pane.layout", ["pane_id": .string(paneID)]),
           let rect = res["layout"]?["panes"]?.array?.first(where: { $0["pane_id"]?.string == paneID })?["rect"] {
            apply(cols: rect["width"]?.double, rows: rect["height"]?.double)
        }
        let res = try? await agents.rpc("pane.read", ["pane_id": .string(paneID), "source": "visible", "format": "ansi", "cursor": true])
        if let raw = res?["read"]?["text"]?.string { apply(raw, cursor: TerminalCursor.from(res?["read"]?["cursor"])) }
        if let read = res?["read"] { applyModes(read) }
    }

    /// Follows the pushed screen until the socket closes.
    private func follow(_ backend: any Backend, paneID: String) async -> FollowEnd {
        var c = URLComponents()
        c.path = "/ws/herdr/screen"
        c.queryItems = [URLQueryItem(name: "pane", value: paneID)]
        guard let s = try? await backend.socket(path: c.string ?? c.path) else { return .unsupported }
        // The Mac sends the screen as soon as the socket opens. A Biny that
        // doesn't know the path may leave it open and silent.
        let heard = Heard()
        let watchdog = Task {
            try? await Task.sleep(for: .seconds(6))
            if !heard.value { await s.close() }
        }
        defer {
            if live === s { live = nil }
            watchdog.cancel()
            Task { await s.close() }
        }
        live = s
        // A socket that dropped gave the size back: ask again.
        if let asked { try? await s.send(text: Self.sizeMessage(asked)) }
        var seq = 0.0
        for await m in s.messages {
            if Task.isCancelled { break }
            guard case .text(let t) = m, let j = JSONValue.parse(t) else { continue }
            switch j["type"]?.string {
            case "screen":
                heard.value = true
                let n = j["seq"]?.double ?? seq + 1
                guard n > seq else { continue }
                seq = n
                apply(cols: j["cols"]?.double, rows: j["rows"]?.double)
                apply(j["read"]?["text"]?.string ?? "", cursor: TerminalCursor.from(j["cursor"] ?? j["read"]?["cursor"]))
                applyModes(j["read"])
            case "closed":
                return .gone
            default:
                break
            }
        }
        return heard.value ? .dropped : .unsupported
    }

    private func apply(cols: Double?, rows: Double?) {
        if let cols, Int(cols) != self.cols { self.cols = Int(cols) }
        if let rows, Int(rows) != self.rows { self.rows = Int(rows) }
    }

    /// The screen as drawn: reflowed to the phone (when `phoneColumns` is
    /// given) and cell-aligned. Built once per frame and size, not on every
    /// redraw of the page: typing in the command field or a pinch redrew it
    /// all for each key, and on a long, wide screen that held up the phone.
    func styled(paneColumns: Int, phoneColumns: Int?, font: UIFont, scheme: TerminalScheme) -> [AttributedString] {
        // The cursor on the live screen only: history has scrolled it out
        // of place.
        let text = history ?? paused.map { p in p.cursor.map { $0.marking(p.text) } ?? p.text }
            ?? cursor.map { $0.marking(self.text) } ?? self.text
        let key = RenderKey(text: text, paneColumns: paneColumns, phoneColumns: phoneColumns, font: font.fontName, size: font.pointSize, scheme: scheme.id)
        if key == renderKey { return rendered }
        let raw = phoneColumns.map { TerminalReflow.reflow(text, paneColumns: paneColumns, to: $0) } ?? text
        rendered = TerminalGrid.lines(TerminalCells.aligned(raw, font: font, scheme: scheme))
        renderKey = key
        return rendered
    }

    private struct RenderKey: Equatable {
        let text: String
        let paneColumns: Int
        let phoneColumns: Int?
        let font: String
        let size: CGFloat
        let scheme: String
    }
    @ObservationIgnored private var renderKey: RenderKey?
    @ObservationIgnored private var rendered: [AttributedString] = []

    func apply(_ raw: String, cursor: TerminalCursor?) {
        // Trimming only the end keeps the rows the cursor counts from.
        let trimmed = raw.trimmingTrailingBlankLines()
        guard trimmed != text || cursor != self.cursor else { return }
        if cursor != self.cursor { self.cursor = cursor }
        if trimmed != text { text = trimmed }
        let lines = ANSIText.strip(trimmed).components(separatedBy: "\n")
        // The cursor may sit on a blank row past the last written one.
        lineCount = max(lines.count, cursor.map { $0.row + 1 } ?? 0)
        widest = max(lines.map(TerminalCells.width(of:)).max() ?? 0, cursor.map { $0.col + 1 } ?? 0)
    }
}

/// What a pane shows, live while on screen. For shells and agents without a
/// transcript.
struct AgentScreenView: View {
    let agents: AgentsModel
    let pane: HerdrPane
    /// Put the cursor in the command field on arrival: set when the user
    /// switched here from the chat to type, not when the pane opens on its
    /// screen and the keyboard would only hide it.
    var focusInput = false
    /// The pane's size in cells, for the screen's menu in the page's header.
    var paneSize: Binding<AgentScreenMenu.PaneSize?> = .constant(nil)
    /// The page stands beside the navigation bar down the window's right
    /// edge (iPhone Duo), as the page's own RailProbe has it: the keyboard
    /// button goes in the bar's column.
    var rail = false
    /// Raised by More's Select Text (Discord: tangcuyu): with the keyboard
    /// up a hold is the arrow keys, so the screen's text opens in a sheet
    /// to select from either way.
    var selectRequest = 0
    @State private var selectingText: String?
    @AppStorage("agents.screen.layout") private var widthMode: TerminalWidthMode = .reflow
    @AppStorage(TerminalTextSize.defaultsKey) private var fontSize: Double = Double(TerminalTextSize.standard)
    /// The Terminal colour scheme from Settings; the Mac's themes it may
    /// follow change behind it, which `schemeTick` hears.
    @AppStorage(TerminalScheme.defaultsKey) private var schemeRaw = "mac"
    @State private var schemeTick = 0
    @Environment(\.colorScheme) private var colorScheme
    @State private var feed = AgentScreenFeed()
    @State private var pinchBase: Double?
    /// The scroll view's axes while a pinch goes on: the ones it began on.
    @State private var pinchAxes: Axis.Set?
    /// A pinch is on: false again when it ends or is cancelled.
    @GestureState private var pinching = false
    @State private var viewport: CGSize = .zero
    /// What the keyboard typed since the last key: the hidden field's text.
    /// It goes into the pane as it is typed, so the agent's own input box
    /// shows it, with the agent's completions, as on the Mac.
    @State private var line = ""
    /// The part of `line` already typed into the pane.
    @State private var mirrored = ""
    /// Keys go one call after another, in the order typed.
    @State private var typing: Task<Void, Never>?
    /// A catch-up of `line` is waiting its turn; more typing joins it.
    @State private var pumpQueued = false
    /// Bumped by every key: a catch-up queued before it is the key's now.
    @State private var epoch = 0
    /// What the input method is composing (pinyin before its characters are
    /// picked). It goes in once picked; meanwhile it shows over the keys.
    @State private var preedit = ""
    /// ⌃ armed on the key strip: the next character typed (or strip key)
    /// goes over as a Ctrl chord.
    @State private var ctrlArmed = false
    /// ⌃ stays held for every key until tapped off (a double tap on it).
    @State private var ctrlLocked = false
    /// The keyboard is up, typing into the pane.
    @State private var keyboardUp = false
    /// A hardware keyboard is attached: it has the strip's keys, so the
    /// strip stays away and the screen keeps the room.
    @State private var hardwareKeyboard = GCKeyboard.coalesced != nil
    /// The phone's own keyboard is on screen (a simulator, or an iPad set
    /// to show it, may report a hardware keyboard and show this one too).
    @State private var softKeyboard = false
    /// The navigation bar stands down the window's right edge (iPhone Duo):
    /// how far its middle is from that edge. The keyboard button stands
    /// there, under the rail's own buttons.
    @State private var railMid: CGFloat?

    private static let inset: CGFloat = 10

    /// Columns the grid spans: the pane's own, or its widest line before
    /// the size is known.
    private var columns: Int { max(feed.cols ?? 0, feed.widest, 1) }

    /// The size chosen, kept in range: a size stored by an older build's
    /// pinch (down to 4 pt) reads as the smallest now allowed.
    private var textSize: CGFloat { TerminalTextSize.clamped(CGFloat(fontSize)) }

    /// The size at which `columns` fill the phone's width, but never one
    /// too small to read (`TerminalTextSize.fitFloor`); past it the screen
    /// pans sideways.
    private var fit: (size: CGFloat, clamped: Bool) {
        let perPoint = TerminalCells.cell(TerminalFont.current.uiFont(size: 100)) / 100
        guard viewport.width > 0 else { return (textSize, false) }
        return TerminalTextSize.fit(columns: columns, width: viewport.width - Self.inset * 2, perPoint: perPoint)
    }
    private var fitSize: CGFloat { fit.size }

    /// The screen is wider than the phone and pans sideways: at the pane's
    /// own width, or fitted down to the smallest readable size.
    private var pansSideways: Bool { widthMode == .original || (widthMode == .fit && fit.clamped) }

    private var scheme: TerminalScheme {
        _ = (schemeRaw, schemeTick)
        return TerminalScheme.resolved(dark: colorScheme == .dark)
    }

    private var shownSize: CGFloat { widthMode == .fit ? fitSize : textSize }

    private var shownPaneSize: AgentScreenMenu.PaneSize? {
        guard let cols = feed.cols, let rows = feed.rows else { return nil }
        return AgentScreenMenu.PaneSize(cols: cols, rows: rows)
    }

    /// The phone's width in cells at the chosen size.
    private var phoneColumns: Int {
        let cell = TerminalCells.cell(TerminalFont.current.uiFont(size: textSize))
        guard viewport.width > 0, cell > 0 else { return columns }
        return max(12, Int((viewport.width - Self.inset * 2) / cell))
    }

    private var screen: some View {
        ScrollViewReader { proxy in
            ScrollView(pinchAxes ?? (pansSideways ? [.horizontal, .vertical] : .vertical)) {
                VStack(alignment: .leading, spacing: 0) {
                    let font = TerminalFont.current.uiFont(size: shownSize)
                    if widthMode == .reflow {
                        TerminalGrid(lines: feed.styled(paneColumns: columns, phoneColumns: phoneColumns, font: font, scheme: scheme), fontSize: shownSize, columns: phoneColumns, selectable: !stripShown)
                    } else {
                        TerminalGrid(lines: feed.styled(paneColumns: columns, phoneColumns: nil, font: font, scheme: scheme), fontSize: shownSize, columns: columns, selectable: !stripShown)
                    }
                    Color.clear.frame(width: 1, height: 1).id("end")
                        .background {
                            AgentScreenIndirectWheel(
                                active: feed.wheel && !arrowing,
                                step: max(1, font.lineHeight * 1.5)
                            ) { up, turns in
                                feed.sendWheel(agents, paneID: pane.id, up: up, turns: turns)
                            }
                            .frame(width: 0, height: 0)
                            .allowsHitTesting(false)
                        }
                }
                .padding(Self.inset)
                .frame(minWidth: viewport.width, alignment: .leading)
            }
            .terminalScrollAnchor()
            // A screen that shrank (a new shell clearing what came before)
            // left the offset where nothing is drawn: the page read blank
            // and would not scroll back (Discord: XYenon).
            .onRestPastEnd { proxy.scrollTo("end", anchor: .bottomLeading) }
            // Reading back up while typing keeps the keyboard. A tap on the
            // screen brings it up or puts it away, as in a terminal app.
            .scrollDismissesKeyboard(.never)
            // A double tap is Tab, as in Termius (Orz_C on X).
            .onTapGesture(count: 2) {
                guard !arrowJustEnded else { return }
                Haptics.selection()
                press(["tab"])
            }
            .onTapGesture {
                guard !arrowJustEnded else { return }
                keyboardUp.toggle()
            }
            // A program that scrolls itself has nothing above its screen to
            // read back: the swipe turns its wheel instead. Sideways still
            // pans a screen kept at the pane's width. A slide after a hold
            // is the arrow keys', and the screen stays put under it.
            .scrollDisabled(arrowing || (feed.wheel && !pansSideways))
            .simultaneousGesture(wheelDrag, including: feed.wheel ? .all : .subviews)
            .simultaneousGesture(arrowDrag, including: stripShown ? .all : .subviews)
            // New lines are followed only by a reader at the end; one
            // scrolled up stays where they are (X: @Orz_C).
            .onChange(of: feed.lineCount) { _, _ in
                if feed.following { proxy.scrollTo("end", anchor: .bottomLeading) }
            }
            .modifier(HistoryOnTop(feed: feed, agents: agents, paneID: pane.id))
            .softScrollEdges()
            // Fill the page whatever the text's width.
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(Color(uiColor: scheme.foregroundColor))
            .background(Color(uiColor: scheme.backgroundColor))
            .tint(Color(uiColor: MirrorTerminalView.selectionColors(for: scheme).background))
            .onReceive(NotificationCenter.default.publisher(for: TerminalScheme.changed)) { _ in schemeTick += 1 }
            .accessibilityIdentifier("agentScreen")
            .gesture(
                MagnifyGesture()
                    .updating($pinching) { _, on, _ in on = true }
                    .onChanged { value in
                        if pinchBase == nil {
                            // Pinching a fitted screen goes back to the pane's
                            // width, starting from the size it had. The scroll
                            // view keeps its axes till the fingers lift: given
                            // the sideways one mid-pinch, it was made anew and
                            // the pinch died at the ~4 pt it fitted to, so a
                            // pinch never changed the size (X: @Orz_C).
                            pinchAxes = pansSideways ? [.horizontal, .vertical] : .vertical
                            let start = TerminalTextSize.pinchStart(mode: widthMode, size: textSize, fitted: fitSize)
                            if start.mode != widthMode { widthMode = start.mode }
                            pinchBase = Double(start.size)
                        }
                        fontSize = Double(TerminalTextSize.pinched(from: CGFloat(pinchBase ?? fontSize), magnification: value.magnification))
                    }
            )
            // Ended or cancelled (onEnded misses a cancel).
            .onChange(of: pinching) { _, on in
                guard !on else { return }
                pinchBase = nil
                pinchAxes = nil
            }
        }
    }

    /// How far the finger has gone in turns already sent.
    @State private var wheelSent: CGFloat = 0
    /// A hold went off while typing: the finger's slide is arrow keys.
    @State private var arrowing = false
    /// Where the finger was at the last arrow sent, from where it held.
    @State private var arrowSent: CGSize = .zero
    @State private var arrowEnded = Date.distantPast
    /// The lift that ends a hold is no tap.
    private var arrowJustEnded: Bool { arrowing || Date.now.timeIntervalSince(arrowEnded) < 0.35 }

    /// While typing: hold until the tick, then slide, and each step of the
    /// finger is an arrow key that way (Termius; Orz_C on X).
    private var arrowDrag: some Gesture {
        LongPressGesture(minimumDuration: 0.45)
            .sequenced(before: DragGesture(minimumDistance: 0))
            .onChanged { value in
                guard case .second(true, let drag) = value else { return }
                if !arrowing {
                    arrowing = true
                    arrowSent = .zero
                    Haptics.impact(.medium)
                }
                guard let t = drag?.translation else { return }
                let step: CGFloat = 22
                var o = arrowSent
                var keys: [String] = []
                while t.width - o.width >= step { keys.append("right"); o.width += step }
                while o.width - t.width >= step { keys.append("left"); o.width -= step }
                while t.height - o.height >= step { keys.append("down"); o.height += step }
                while o.height - t.height >= step { keys.append("up"); o.height -= step }
                arrowSent = o
                guard !keys.isEmpty else { return }
                Haptics.selection()
                press(keys)
            }
            .onEnded { _ in
                if arrowing { arrowEnded = .now }
                arrowing = false
                arrowSent = .zero
            }
    }

    private var wheelDrag: some Gesture {
        DragGesture(minimumDistance: 10)
            .onChanged { v in
                // Two fingers pinching move too: the size's, not the wheel's.
                guard !arrowing, pinchBase == nil else { return }
                guard abs(v.translation.height) >= abs(v.translation.width) || wheelSent != 0 else { return }
                // A turn per line and a half: what a notch moves Claude
                // Code's transcript, so the text keeps up with the finger.
                let step = TerminalFont.current.uiFont(size: shownSize).lineHeight * 1.5
                let turns = Int((v.translation.height - wheelSent) / step)
                guard turns != 0 else { return }
                wheelSent += CGFloat(turns) * step
                // A finger going down pulls in what came before.
                feed.sendWheel(agents, paneID: pane.id, up: turns > 0, turns: abs(turns))
            }
            .onEnded { _ in wheelSent = 0 }
    }

    // In steps: as one chain Xcode 26 gives up type-checking it.
    var body: some View {
        selection(feeding(keyboardWatch(showKeyboardButton(keyStrip(sized)))))
    }

    private var sized: some View {
        // The size comes from a reader, which takes the room it is offered
        // and nothing more. Read off the scroll view, it was a loop: the
        // grid is as wide as the size says, so after a turn from landscape
        // the old width held the scroll view open and the page stayed
        // wider than the phone, cut off on both sides.
        GeometryReader { geo in
            screen.onChange(of: geo.size, initial: true) { _, size in viewport = size }
        }
        .overlay(alignment: .top) {
            // The size while pinching, gone when the fingers lift.
            if pinchBase != nil {
                Text("\(Int(fontSize.rounded())) pt")
                    .font(.footnote.monospacedDigit().weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .contentTransition(.numericText(value: fontSize.rounded()))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .floatingChrome(Capsule(), interactive: false)
                    .padding(.top, 10)
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .animation(Motion.snappy, value: pinchBase == nil)
        .animation(Motion.snappy, value: fontSize.rounded())
        // The page's header carries the menu when it is drawn in the page
        // (AgentPaneView.paneHeader), where this bar is hidden.
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                AgentScreenMenu(paneSize: shownPaneSize)
            }
        }
        .onChange(of: shownPaneSize, initial: true) { _, size in paneSize.wrappedValue = size }
    }

    private func keyStrip(_ page: some View) -> some View {
        page
        // The keys ride on the keyboard and go with it: with it away, the
        // screen runs to the bottom edge and only a button to bring it
        // back floats over the corner.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !preedit.isEmpty || stripShown {
                VStack(alignment: .leading, spacing: 8) {
                    if !preedit.isEmpty {
                        Text(preedit)
                            .font(.body.monospaced())
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                            .truncationMode(.head)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .floatingChrome(Capsule(), interactive: false)
                            .padding(.horizontal, Theme.Spacing.gutter)
                            .accessibilityHidden(true)
                    }
                    if stripShown {
                        AgentKeyStrip(ctrlArmed: $ctrlArmed, ctrlLocked: $ctrlLocked, keyboardUp: $keyboardUp,
                                      onArm: { keyboardUp = true }, onPaste: paste, onText: typeSymbol) { keys in press(keys) }
                            .transition(.opacity)
                    }
                }
                .padding(.bottom, 8)
                .background { if #unavailable(iOS 26) { Rectangle().fill(.bar).ignoresSafeArea() } }
            }
        }
    }

    private func showKeyboardButton(_ page: some View) -> some View {
        page
        .overlay(alignment: .bottomTrailing) {
            // The page knows it stands by the rail; the probe only says
            // where the rail's buttons are. Gated on the probe alone, a
            // reading taken mid-transition (the screen blurs in, scaled,
            // when switched to from the chat) said "no rail" and the button
            // stayed over the terminal's last lines on the phone.
            let mid = rail ? (railMid ?? RailMidProbe.standardMid) : nil
            if !keyboardUp {
                Button {
                    Haptics.selection()
                    keyboardUp = true
                } label: {
                    Image(systemName: "keyboard")
                        .font(.body.weight(.medium))
                        .foregroundStyle(Theme.Text.primary)
                        // On the rail, the size of the rail's own buttons.
                        .frame(width: mid != nil ? 48 : 44, height: mid != nil ? 48 : 44)
                        // Not the touch-tracking glass: it can take a
                        // tap for itself and leave the button unpressed.
                        .floatingChrome(Circle(), interactive: false)
                }
                .buttonStyle(.pressable)
                // Beside the Duo's rail the corner of the safe area is just
                // left of the rail, over the screen's last lines, and the
                // button stood alone there. It goes in the rail's column,
                // under the rail's own buttons.
                .padding(.trailing, mid.map { max(0, $0 - 24) } ?? Theme.Spacing.gutter)
                .padding(.bottom, 8)
                .ignoresSafeArea(.container, edges: mid != nil ? .trailing : [])
                .accessibilityLabel("Show keyboard")
                .transition(.scale(scale: 0.9).combined(with: .opacity))
            }
        }
        .background(RailMidProbe(mid: $railMid, keyboardUp: keyboardUp))
        .animation(Motion.snappy, value: keyboardUp)
        .background {
            PaneKeyField(text: $line, focused: $keyboardUp, ctrlArmed: ctrlArmed || ctrlLocked,
                         onText: mirror, onPreedit: { preedit = $0 }, onKeys: press, onControl: control)
                .frame(width: 1, height: 1)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private func keyboardWatch(_ page: some View) -> some View {
        page
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            // A hardware keyboard leaves only a slim bar, or nothing, on screen.
            softKeyboard = end.height > 120 && end.minY < UIScreen.main.bounds.height
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in softKeyboard = false }
        .onReceive(NotificationCenter.default.publisher(for: .GCKeyboardDidConnect)) { _ in hardwareKeyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: .GCKeyboardDidDisconnect)) { _ in
            hardwareKeyboard = GCKeyboard.coalesced != nil
        }
    }

    private func feeding(_ page: some View) -> some View {
        page
        .task(id: pane.id) { await feed.run(agents, paneID: pane.id) }
        .task(id: pane.id) { await feed.watchWheel(agents, paneID: pane.id) }
        // While typing, the pane is as tall as the rows above the keyboard,
        // so the agent draws its lists (omp's /model) in sight; a full-screen
        // program is drawn at the phone's grid. The pane gets its own size
        // back when neither holds (AgentScreenFeed.askSize).
        .task(id: [rowsAbove ?? -1, feed.cols ?? -1, phoneGrid?.cols ?? -1, phoneGrid?.rows ?? -1]) {
            // The keyboard slides in, a pinch or rotation settles: ask once it has.
            if rowsAbove != nil || phoneGrid != nil { try? await Task.sleep(for: .milliseconds(200)) }
            guard !Task.isCancelled else { return }
            await feed.askSize(keyboardRows: rowsAbove, phone: phoneGrid)
        }
        .task {
            // After the switch's transition: focus asked for mid-transition
            // is dropped.
            guard focusInput else { return }
            try? await Task.sleep(for: .milliseconds(350))
            keyboardUp = true
        }
    }

    private func selection(_ page: some View) -> some View {
        page
        .onChange(of: selectRequest) { _, _ in
            selectingText = ANSIText.strip(feed.shownText).replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        }
        .sheet(isPresented: Binding(get: { selectingText != nil }, set: { if !$0 { selectingText = nil } })) {
            SelectTextSheet(text: selectingText ?? "")
        }
    }

    /// The strip is up with the phone's keyboard; a hardware keyboard has
    /// its keys.
    private var stripShown: Bool { keyboardUp && (!hardwareKeyboard || softKeyboard) }

    /// The grid a full-screen program (one on the alternate screen, such as
    /// OpenCode or Grok Build) is drawn at when wrapping to the phone: its
    /// layout is drawn, not written, so it is laid out again by the program
    /// itself rather than wrapped. Nil for anything else, or another mode.
    private var phoneGrid: (cols: Int, rows: Int)? {
        guard widthMode == .reflow, feed.alt, viewport.height > 0 else { return nil }
        let line = TerminalFont.current.uiFont(size: shownSize).lineHeight
        guard line > 0 else { return nil }
        return (phoneColumns, max(2, Int((viewport.height - Self.inset * 2) / line)))
    }

    /// The screen's rows above the phone's keyboard while it is up; nil with it away.
    private var rowsAbove: Int? {
        guard stripShown, viewport.height > 0 else { return nil }
        let line = TerminalFont.current.uiFont(size: shownSize).lineHeight
        guard line > 0 else { return nil }
        return max(2, Int((viewport.height - Self.inset * 2) / line))
    }

    /// A symbol key on the strip: typed like any character, so Backspace
    /// takes it back the same way.
    private func typeSymbol(_ text: String) {
        if ctrlArmed || ctrlLocked, text.count == 1, let ch = text.first {
            control(ch)
            return
        }
        line += text
        mirror()
    }

    /// A key, from the strip or a hardware keyboard: what was typed before
    /// it goes first. The pane's input is its own from then on (the key
    /// may pick from the agent's list or move its cursor), so the next
    /// typing starts afresh.
    private func press(_ keys: [String]) {
        let from = mirrored, to = line
        epoch += 1
        pumpQueued = false
        mirrored = ""
        line = ""
        // What was sent is answered on the live screen, at its end.
        feed.resume()
        type {
            await retype(from: from, to: to)
            try? await agents.sendKeys(pane, keys)
        }
    }

    /// A character typed while ⌃ was armed.
    private func control(_ ch: Character) {
        if !ctrlLocked { ctrlArmed = false }
        if let key = ControlKey.herdrKey(for: ch) {
            press([key])
        } else {
            line.append(ch)
            mirror()
        }
    }

    /// The phone's clipboard, typed into the pane as it is.
    private func paste(_ text: String) {
        feed.resume()
        let from = mirrored, to = line
        epoch += 1
        pumpQueued = false
        mirrored = ""
        line = ""
        type {
            await retype(from: from, to: to)
            try? await agents.sendText(pane, text)
        }
    }

    /// Runs `work` after everything typed before it has landed.
    private func type(_ work: @escaping @MainActor () async -> Void) {
        let before = typing
        typing = Task {
            await before?.value
            await work()
        }
    }

    /// Brings the pane's input up to `line`. Typing faster than the link
    /// answers joins the one catch-up waiting, which sends the difference
    /// in one call when its turn comes.
    private func mirror() {
        // Typing shows on the live screen, at its end, as in a terminal.
        feed.resume()
        guard !pumpQueued else { return }
        pumpQueued = true
        let queuedAt = epoch
        type {
            // A key came in between: it took what was typed before it.
            guard queuedAt == epoch else { return }
            pumpQueued = false
            let from = mirrored, to = line
            guard from != to else { return }
            mirrored = to
            await retype(from: from, to: to)
        }
    }

    /// Backspaces over what differs from `old`, then types the rest of `new`.
    private func retype(from old: String, to new: String) async {
        let same = zip(old, new).prefix { $0 == $1 }.count
        let erase = old.count - same
        if erase > 0 { try? await agents.sendKeys(pane, Array(repeating: "backspace", count: erase)) }
        let rest = String(new.dropFirst(same))
        if !rest.isEmpty { try? await agents.sendText(pane, rest) }
    }
}

/// The keyboard's way into the pane: a field kept out of sight, so what is
/// typed shows where the agent draws it, on its own screen, and nowhere
/// else. Return, Backspace on nothing and a hardware keyboard's Esc, Tab,
/// arrows and Ctrl chords are keys for the pane. While the input method
/// composes, nothing goes: the composition is handed up to show.
struct PaneKeyField: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    var ctrlArmed = false
    let onText: () -> Void
    let onPreedit: (String) -> Void
    let onKeys: ([String]) -> Void
    let onControl: (Character) -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.returnKeyType = .default
        field.enablesReturnKeyAutomatically = false
        field.textColor = .clear
        field.tintColor = .clear
        field.alpha = 0.02
        // No shortcut bar over an iPad's keyboard: nothing in it edits a pane.
        field.inputAssistantItem.leadingBarButtonGroups = []
        field.inputAssistantItem.trailingBarButtonGroups = []
        field.accessibilityIdentifier = "agentScreen.keys"
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        context.coordinator.attach(field)
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        field.onKeys = onKeys
        context.coordinator.typedText?.update(text)
        if focused != field.isFirstResponder {
            let want = focused
            DispatchQueue.main.async {
                guard want != field.isFirstResponder else { return }
                if want { field.becomeFirstResponder() } else { field.resignFirstResponder() }
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        var onKeys: (([String]) -> Void)?

        override func deleteBackward() {
            if (text ?? "").isEmpty, markedTextRange == nil { onKeys?(["backspace"]) } else { super.deleteBackward() }
        }

        /// The caret stays at the end: a tap or the space bar's trackpad
        /// moving it would edit a part of the line the pane already has.
        override func closestPosition(to point: CGPoint) -> UITextPosition? { endOfDocument }

        override var keyCommands: [UIKeyCommand]? {
            var commands = [
                key(UIKeyCommand.inputEscape, [], "esc"),
                key("\t", [], "tab"),
                key("\t", .shift, "shift+tab"),
                key(UIKeyCommand.inputUpArrow, [], "up"),
                key(UIKeyCommand.inputDownArrow, [], "down"),
                key(UIKeyCommand.inputLeftArrow, [], "left"),
                key(UIKeyCommand.inputRightArrow, [], "right"),
            ]
            for ch in "abcdefghijklmnopqrstuvwxyz[]\\/" {
                if let chord = ControlKey.herdrKey(for: ch) { commands.append(key(String(ch), .control, chord)) }
            }
            return commands
        }

        private func key(_ input: String, _ flags: UIKeyModifierFlags, _ name: String) -> UIKeyCommand {
            let c = UIKeyCommand(title: "", action: #selector(hardwareKey(_:)), input: input,
                                 modifierFlags: flags, propertyList: name)
            c.wantsPriorityOverSystemBehavior = true
            return c
        }

        @objc private func hardwareKey(_ command: UIKeyCommand) {
            guard markedTextRange == nil, let name = command.propertyList as? String else { return }
            onKeys?([name])
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: PaneKeyField
        private(set) var typedText: TypedText?

        init(parent: PaneKeyField) { self.parent = parent }

        func attach(_ field: Field) {
            typedText = TypedText(
                binding: { [weak self] in self?.parent.$text },
                shown: { [weak field] in field.map { $0.text ?? "" } },
                write: { [weak field] text, _ in
                    // Never while composing: that would throw the IME's candidate away.
                    guard let field, field.markedTextRange == nil else { return }
                    field.text = text
                    field.undoManager?.removeAllActions()
                })
        }

        @objc func changed(_ field: UITextField) {
            if let marked = field.markedTextRange {
                parent.onPreedit(field.text(in: marked) ?? "")
                return
            }
            parent.onPreedit("")
            let t = field.text ?? ""
            guard parent.text != t else { return }
            typedText?.type(t)
            parent.onText()
        }

        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            // One keystroke while ⌃ is armed is the chord's (not a paste, and
            // not while the IME is composing).
            if parent.ctrlArmed, field.markedTextRange == nil, string.count == 1, let ch = string.first {
                parent.onControl(ch)
                return false
            }
            return true
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            // Return while composing picks the candidate; it is not Enter.
            guard field.markedTextRange == nil else { return true }
            changed(field)
            parent.onKeys(["enter"])
            return false
        }

        func textFieldDidBeginEditing(_ field: UITextField) {
            if !parent.focused { parent.focused = true }
        }

        func textFieldDidEndEditing(_ field: UITextField) {
            parent.onPreedit("")
            if parent.focused { parent.focused = false }
        }
    }
}

/// Where the navigation bar's buttons stand when the bar stands down the
/// window's right edge (iPhone Duo): their middle, as a distance from the
/// window's right edge. Measured off the buttons themselves: the system
/// sets them left of the middle of the safe area it leaves (48 pt in from
/// the edge of an 84 pt column), so a button centred in that safe area
/// stood off them. Nil while the bar lies along the top. Whether this
/// page stands beside the rail is the page's RailProbe's to say.
private struct RailMidProbe: UIViewRepresentable {
    @Binding var mid: CGFloat?
    /// Measured again each time the keyboard goes up or down: the button
    /// shows as it goes down, so its place is read then, the page settled.
    let keyboardUp: Bool

    /// The system's buttons' middle in an 84 pt column, before the probe
    /// has found them.
    static let standardMid: CGFloat = 48

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        view.report = { value in if mid != value { mid = value } }
        return view
    }

    func updateUIView(_ view: Probe, context: Context) {
        view.report = { value in if mid != value { mid = value } }
        if view.keyboardUp != keyboardUp {
            view.keyboardUp = keyboardUp
            view.check()
            // The keyboard's own animation moves the page under it.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak view] in view?.check() }
        }
    }

    final class Probe: UIView {
        var report: (CGFloat?) -> Void = { _ in }
        var keyboardUp: Bool?

        override func didMoveToWindow() {
            super.didMoveToWindow(); check()
            // The bar sets its buttons out after the page arrives: look again
            // once it has.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.check() }
        }
        override func layoutSubviews() { super.layoutSubviews(); check() }
        override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); check() }

        func check() {
            guard let window else { return }
            var value: CGFloat?
            let insets = window.safeAreaInsets
            let edge = window.bounds.width
            // The rail: a safe area down the right and none on the left.
            // Not this page's frame: mid-transition it is scaled short of
            // the rail, and that reading stuck (RailProbe owns that call).
            if insets.right > 40, insets.left < 1 {
                var mids: [CGFloat] = []
                func walk(_ view: UIView) {
                    guard !view.isHidden, view.alpha > 0.01 else { return }
                    if view is UIControl {
                        let frame = view.convert(view.bounds, to: window)
                        if frame.width >= 20, frame.minX >= edge - insets.right - 1, frame.maxX <= edge + 1 {
                            mids.append(frame.midX)
                            return
                        }
                    }
                    view.subviews.forEach(walk)
                }
                // The rail's buttons stand outside the navigation bar's own
                // views; only the window holds them both.
                walk(window)
                let midX = mids.isEmpty ? edge - insets.right / 2 : mids.sorted()[mids.count / 2]
                value = edge - midX
            }
            DispatchQueue.main.async { [report] in report(value) }
        }
    }
}

/// Keys a terminal agent needs that a phone keyboard lacks.
struct AgentKeyStrip: View {
    /// ⌃ is held for the next key (a strip key here, or a character typed
    /// in the field, which the screen intercepts).
    @Binding var ctrlArmed: Bool
    /// ⌃ held for every key until tapped off: a second tap right after the
    /// first locks it, as on a terminal app's bar.
    @Binding var ctrlLocked: Bool
    /// The keyboard is up; the key at the front puts it away or brings it up.
    @Binding var keyboardUp: Bool
    /// ⌃ was just armed: the screen puts the caret where the next
    /// character will be typed.
    var onArm: () -> Void = {}
    /// The phone's clipboard, from the paste key at the end.
    var onPaste: (String) -> Void = { _ in }
    /// A symbol key: typed as text.
    var onText: (String) -> Void = { _ in }
    let send: ([String]) -> Void

    @State private var lastCtrlTap = Date.distantPast

    /// Symbols a shell needs that the phone keyboard keeps a layer or a long
    /// press away (and smart punctuation may curl).
    private static let symbols = ["~", "/", "|", "-", "_", "`"]

    private static let keys: [(label: String, keys: [String])] = [
        // ` alone: a common tmux prefix, and the phone keyboard hides it
        // behind a long press (and smart punctuation may curl it).
        ("esc", ["esc"]), ("⌃C", ["ctrl+c"]), ("⇧⇥", ["shift+tab"]), ("⇥", ["tab"]),
        ("↑", ["up"]), ("↓", ["down"]), ("←", ["left"]), ("→", ["right"]), ("⏎", ["enter"]), ("⌫", ["backspace"]),
    ]

    /// A key is drawn about 32pt tall, under the 44pt a finger needs, and
    /// a tap a little off it went nowhere (X: "很多按钮有点小了，手指大按不到").
    /// Each key takes touches this far past its capsule: down to 44pt tall,
    /// and across half the 6pt gap to the next key, so no tap between two
    /// keys is lost. Nothing drawn moves.
    static let slopDown: CGFloat = 7
    static let slopAcross: CGFloat = 3

    var body: some View {
        HStack(spacing: 0) {
            // Pinned, outside the keys that scroll: always where the thumb
            // left it.
            Button {
                Haptics.selection()
                keyboardUp.toggle()
            } label: {
                Image(systemName: keyboardUp ? "keyboard.chevron.compact.down" : "keyboard")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(minWidth: 22, minHeight: 18)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .floatingChrome(Capsule())
                    .keyHitSlop()
            }
            .buttonStyle(.pressable)
            .padding(.leading, Theme.Spacing.gutter - Self.slopAcross)
            .accessibilityLabel(keyboardUp ? "Hide keyboard" : "Show keyboard")
            keys
        }
        // The keys' slop reaches past the strip's old edge; the scroll view
        // keeps it (a touch outside a UIScrollView never reaches its keys),
        // and the layout takes back what the strip took before.
        .padding(.vertical, 2 - Self.slopDown)
        // Gone with the page: nothing left to show it is held.
        .onDisappear { ctrlArmed = false; ctrlLocked = false }
    }

    private var keys: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                Button {
                    let now = Date()
                    // The second tap of the double-tap that just locked it.
                    if ctrlLocked, now.timeIntervalSince(lastCtrlTap) < 0.35 { return }
                    Haptics.selection()
                    if ctrlLocked {
                        ctrlLocked = false
                        ctrlArmed = false
                    } else if ctrlArmed {
                        // A quick second tap holds it; a slow one lets go.
                        if now.timeIntervalSince(lastCtrlTap) < 0.35 { ctrlLocked = true } else { ctrlArmed = false }
                    } else {
                        ctrlArmed = true
                        onArm()
                    }
                    lastCtrlTap = now
                } label: {
                    Text("⌃")
                        .font(.footnote.monospaced().weight(.semibold))
                        .foregroundStyle(ctrlArmed || ctrlLocked ? Theme.Palette.primaryForeground : Theme.Text.primary)
                        .frame(minWidth: 22)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        // Not the touch-tracking glass: it takes the
                        // quick second tap of a double-tap for itself, and
                        // ⌃ would never lock.
                        .floatingChrome(Capsule(), tint: ctrlArmed || ctrlLocked ? Theme.accent : nil, interactive: false)
                        // Held: a bar under the glyph, as a caps-lock light.
                        .overlay(alignment: .bottom) {
                            if ctrlLocked {
                                Capsule().fill(Theme.Palette.primaryForeground)
                                    .frame(width: 10, height: 2)
                                    .padding(.bottom, 5)
                            }
                        }
                        .keyHitSlop()
                }
                .buttonStyle(.pressable)
                // In the scroll view a quick second tap may never reach the
                // button; a double-tap is still a double-tap.
                .simultaneousGesture(TapGesture(count: 2).onEnded {
                    guard !ctrlLocked else { return }
                    Haptics.selection()
                    ctrlArmed = true
                    ctrlLocked = true
                    lastCtrlTap = Date()
                })
                .accessibilityLabel("Control")
                .accessibilityValue(ctrlLocked ? "Locked" : ctrlArmed ? "On" : "Off")
                .accessibilityHint("Sends the next key or typed letter with Control held; double-tap to keep it held")
                .accessibilityAddTraits(ctrlArmed || ctrlLocked ? .isSelected : [])
                ForEach(Self.keys, id: \.label) { key in
                    Button {
                        Haptics.impact(.light)
                        let held = ctrlArmed || ctrlLocked
                        let keys = held ? key.keys.map(ControlKey.withCtrl(key:)) : key.keys
                        if !ctrlLocked { ctrlArmed = false }
                        send(keys)
                    } label: {
                        Text(key.label)
                            .font(.footnote.monospaced().weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(minWidth: 22)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .floatingChrome(Capsule())
                            .keyHitSlop()
                    }
                    .buttonStyle(.pressable)
                    .accessibilityLabel(key.label)
                }
                ForEach(Self.symbols, id: \.self) { symbol in
                    Button {
                        Haptics.impact(.light)
                        onText(symbol)
                    } label: {
                        Text(symbol)
                            .font(.footnote.monospaced().weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                            .frame(minWidth: 22)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .floatingChrome(Capsule())
                            .keyHitSlop()
                    }
                    .buttonStyle(.pressable)
                    .accessibilityLabel(symbol == "`" ? String(localized: "Backtick") : symbol)
                }
                // The system's paste button: it reads the clipboard without
                // asking each time.
                PasteButton(payloadType: String.self) { strings in
                    guard let text = strings.first, !text.isEmpty else { return }
                    Task { @MainActor in onPaste(text) }
                }
                .labelStyle(.iconOnly)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .tint(Theme.accent)
                .padding(.horizontal, Self.slopAcross)
            }
            .padding(.trailing, Theme.Spacing.gutter - Self.slopAcross)
        }
        // Clipped: keys scrolled left go under the keyboard key, not over it.
    }
}

private extension View {
    /// The touch area of a key in `AgentKeyStrip`, past what is drawn.
    func keyHitSlop() -> some View {
        padding(.vertical, AgentKeyStrip.slopDown)
            .padding(.horizontal, AgentKeyStrip.slopAcross)
            .contentShape(Rectangle())
    }
}

/// Scrolled to the top of the screen: read the lines above it, then more at
/// the top of those; back at the bottom, the live screen again. The bottom
/// anchor keeps the reader where they were as the lines above arrive.
///
/// Only the reader's own scroll leaves the end. It used to be a latch: one
/// drag anywhere, and from then on any layout that rested the page at its
/// top read history as if the reader had scrolled there — the keyboard
/// going down gives the pane its rows back, the taller screen came in at
/// offset 0, and the history read then covered the live screen. It never
/// moved again (an agent's thinking animation stood still) until Return
/// dropped it (X: @Orz_C). A layout that takes the end out of sight while
/// the page follows scrolls back to it instead.
private struct HistoryOnTop: ViewModifier {
    let feed: AgentScreenFeed
    let agents: AgentsModel
    let paneID: String

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.modifier(FollowTheEnd(feed: feed, agents: agents, paneID: paneID))
        } else {
            content
        }
    }
}

/// `HistoryOnTop` from iOS 18 on, where the scroll's phase and geometry are
/// watched. The page is taken to its end through the `ScrollPosition` the
/// scroll view is bound to (`KeepPlaceAboveHistory`): a proxy's
/// `scrollTo("end")` beside that binding left a screen that never changed
/// height (a full pane sliding up a line at a time) at offset 0, its newest
/// lines below the fold, and the next touch there read history.
@available(iOS 18, *)
private struct FollowTheEnd: ViewModifier {
    let feed: AgentScreenFeed
    let agents: AgentsModel
    let paneID: String
    @State private var position = ScrollPosition()
    /// The reader's finger moves the page, or the fling it threw does.
    @State private var reading = false
    @State private var edge = TerminalFollow.Edge.fits

    private func readHistory() {
        Task { await feed.loadHistory(agents, paneID: paneID) }
    }

    private func toEnd() {
        position.scrollTo(edge: .bottom)
    }

    private func act(_ act: TerminalFollow.Act) {
        switch act {
        case .none:
            break
        case .leave:
            feed.leave()
        case .leaveAndRead:
            feed.leave()
            readHistory()
        case .resume:
            // Also a read still out: it lands on the live screen no more.
            feed.resume()
        case .toEnd:
            // Never scroll from inside a scroll callback (PastEndWatch).
            Task { @MainActor in
                if TerminalFollow.act(edge: edge, reading: reading, following: feed.following) == .toEnd { toEnd() }
            }
        }
    }

    func body(content: Content) -> some View {
        content.modifier(KeepPlaceAboveHistory(feed: feed, position: $position))
            .onScrollPhaseChange { _, phase in
                feed.hold(phase != .idle)
                // A finger on the glass counts from its touch: the first
                // move off the end can come before the phase says so.
                reading = phase == .tracking || phase == .interacting || phase == .decelerating
                // The edge only reports a change: what it asks is asked
                // again now that the reader's hand is known. Already at the
                // top when the drag began, no edge change would come to read.
                if phase == .interacting, edge == .top { act(.leaveAndRead) }
                else if phase != .idle || edge == .bottom || edge == .fits {
                    act(TerminalFollow.act(edge: edge, reading: reading, following: feed.following))
                }
            }
            .onScrollGeometryChange(for: TerminalFollow.Edge.self) { g in
                // `containerSize` is already the height between the bars:
                // taking the insets off it again put the end out of reach,
                // and a reader back at it was never followed again.
                TerminalFollow.edge(offset: g.contentOffset.y + g.contentInsets.top,
                                    visible: g.containerSize.height,
                                    content: g.contentSize.height)
            } action: { _, now in
                edge = now
                act(TerminalFollow.act(edge: now, reading: reading, following: feed.following))
            }
            // Followed again: a key sent, or the reader back at the end. Not
            // under the finger: that reader is there.
            .onChange(of: feed.following) { _, now in
                if now, !feed.scrolling { toEnd() }
            }
    }
}

/// Where a terminal's page stands, and what that asks of it.
enum TerminalFollow {
    enum Edge: Equatable { case top, middle, bottom, fits }

    enum Act: Equatable {
        case none
        /// The reader scrolled up off the end: hold the screen still.
        case leave
        /// …and up to the top: read the lines above it too.
        case leaveAndRead
        /// At the end: the live screen, followed.
        case resume
        /// A layout took the end out of sight while the page follows.
        case toEnd
    }

    /// `offset` from the content's top (below the top bar), `visible` the
    /// height between the bars.
    static func edge(offset y: CGFloat, visible: CGFloat, content: CGFloat) -> Edge {
        if content <= visible + 1 { return .fits }
        if y <= 1 { return .top }
        if y + visible >= content - 4 { return .bottom }
        return .middle
    }

    /// `reading`: the reader's finger or fling moves the page, not a layout.
    static func act(edge: Edge, reading: Bool, following: Bool) -> Act {
        switch edge {
        case .bottom, .fits:
            return following ? .none : .resume
        case .top:
            if reading { return .leaveAndRead }
            return following ? .toEnd : .none
        case .middle:
            if reading { return following ? .leave : .none }
            return following ? .toEnd : .none
        }
    }
}

/// Lines read from above the screen go in above the reader, who stays on
/// the line they were reading. The bottom anchor for size changes was to
/// keep them there, but the read lands while the finger that reached the
/// top is still on the glass, or the scroll still settles from its bounce,
/// and then the offset stayed put: the reader was thrown to the first of
/// the 500 lines, and the next little scroll up, at that top again, read
/// 2000 and threw them to the first of those (X: @Orz_C). The growth the
/// read made is measured and the offset moved down by it; a read that
/// comes back under the finger, or in the bounce, lands once the scroll
/// rests (`AgentScreenFeed.hold`).
@available(iOS 18, *)
private struct KeepPlaceAboveHistory: ViewModifier {
    let feed: AgentScreenFeed
    @Binding var position: ScrollPosition
    /// The read last kept to.
    @State private var kept = 0

    private struct Geometry: Equatable {
        var height: CGFloat
        var y: CGFloat
        var inset: CGFloat
    }

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollGeometryChange(for: Geometry.self) { g in
                Geometry(height: g.contentSize.height, y: g.contentOffset.y, inset: g.contentInsets.top)
            } action: { old, new in
                let landed = feed.historyLanded
                guard landed != kept else { return }
                // The swap's own pass; a live screen that changed under the
                // reader waits for it.
                guard feed.history != nil, new.height > old.height else { return }
                kept = landed
                let y = Self.kept(old: (old.height, old.y), newHeight: new.height)
                guard abs(y - new.y) > 0.5 else { return }
                // Never scroll from inside this callback (PastEndWatch).
                // `scrollTo(y:)` counts from below the top inset (the bar).
                Task { @MainActor in position.scrollTo(y: y + new.inset) }
            }
    }

    /// The offset that keeps the reader as far from the bottom as before
    /// the content grew from `old.height` to `newHeight` above them.
    nonisolated static func kept(old: (height: CGFloat, y: CGFloat), newHeight: CGFloat) -> CGFloat {
        newHeight - (old.height - old.y)
    }
}

/// Accumulates vertical scroll deltas into discrete terminal wheel turns
/// (positive delta pulls earlier lines into view: `up == true`).
struct TerminalWheelAccumulator {
    private(set) var carry: CGFloat = 0

    mutating func reset() { carry = 0 }

    mutating func consume(deltaY: CGFloat, step: CGFloat) -> (up: Bool, turns: Int)? {
        let s = max(1, step)
        carry += deltaY
        let turns = Int(carry / s)
        guard turns != 0 else { return nil }
        carry -= CGFloat(turns) * s
        return (up: turns > 0, turns: abs(turns))
    }
}

/// Attaches an indirect-scroll pan recognizer (trackpad two-finger scroll and
/// mouse scroll wheel on iPad) to the enclosing `UIScrollView`, active only
/// while `feed.wheel` handles scrolling for full-screen terminal programs.
/// Direct touch stays untouched (`allowedTouchTypes = []`).
struct AgentScreenIndirectWheel: UIViewRepresentable {
    let active: Bool
    let step: CGFloat
    let onWheel: (Bool, Int) -> Void

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.isUserInteractionEnabled = false
        v.update(active: active, step: step, onWheel: onWheel)
        return v
    }

    func updateUIView(_ v: Probe, context: Context) {
        v.update(active: active, step: step, onWheel: onWheel)
    }

    static func dismantleUIView(_ v: Probe, coordinator: ()) {
        v.detach()
    }

    @MainActor final class Probe: UIView, UIGestureRecognizerDelegate {
        private var active = false
        private var step: CGFloat = 24
        private var onWheel: ((Bool, Int) -> Void)?
        private var acc = TerminalWheelAccumulator()
        private weak var scrollView: UIScrollView?
        private var recognizer: UIPanGestureRecognizer?

        func update(active: Bool, step: CGFloat, onWheel: @escaping (Bool, Int) -> Void) {
            self.active = active
            self.step = max(1, step)
            self.onWheel = onWheel
            recognizer?.isEnabled = active
            if window != nil, recognizer == nil { attach() }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { attach() } else { detach() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if window != nil, recognizer == nil { attach() }
        }

        private func attach() {
            var cur = superview
            while let v = cur, !(v is UIScrollView) { cur = v.superview }
            guard let sv = cur as? UIScrollView else { return }
            if scrollView === sv, recognizer != nil { return }
            detach()
            let g = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
            g.allowedScrollTypesMask = .all
            g.allowedTouchTypes = []
            g.cancelsTouchesInView = false
            g.isEnabled = active
            g.delegate = self
            sv.addGestureRecognizer(g)
            scrollView = sv
            recognizer = g
        }

        func detach() {
            if let g = recognizer {
                g.view?.removeGestureRecognizer(g)
                recognizer = nil
            }
            scrollView = nil
            acc.reset()
        }

        override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard g === recognizer else { return super.gestureRecognizerShouldBegin(g) }
            guard active, let pan = g as? UIPanGestureRecognizer else { return false }
            let v = pan.velocity(in: pan.view)
            let d = v == .zero ? pan.translation(in: pan.view) : v
            return abs(d.y) >= abs(d.x)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other !== scrollView?.panGestureRecognizer
        }

        @objc private func panned(_ g: UIPanGestureRecognizer) {
            switch g.state {
            case .began:
                acc.reset()
            case .changed:
                let dy = g.translation(in: g.view).y
                g.setTranslation(.zero, in: g.view)
                if let (up, turns) = acc.consume(deltaY: dy, step: step) {
                    onWheel?(up, turns)
                }
            default:
                acc.reset()
            }
        }
    }
}

/// agy (Antigravity) asks for a subagent's call in a panel of its own, a "┃"
/// bar over its input box, the box still up under it:
///
///     ┃ self needs approval for Bash
///     ┃ ──────────────────────────────
///     ┃ ● Bash(touch s5.txt)
///     ┃ ctrl+k approve · alt+j manage
///     ──────────────────────────────────
///     >
///
/// No numbers, no cursor: ctrl+k approves, and a No goes through the
/// subagent's page (alt+j), whose own question is "1. Yes, approve /
/// 2. No, deny". The input box under it read as no question up, so the chat
/// showed the turn finished, and the next message met herdr-core's "is
/// blocked (permission)" (X: @_Orion0o). desktop-native's herdr.agyApproval.
extension PendingPrompt {
    /// The answers, each the keys it takes, a pause between the groups: the
    /// subagent's page has to open before its question takes a number.
    static let agyApprovalOptions: [Option] = [
        Option(number: "1", label: "Yes, approve", selected: false, keys: [["ctrl+k"]]),
        Option(number: "2", label: "No, deny", selected: false, keys: [["alt+j"], ["2"], ["esc"]]),
    ]

    private static func agyBar(_ line: String) -> Bool { line.drop { $0 == " " }.hasPrefix("┃") }

    /// The keys row of agy's approval panel when one stands right over the
    /// input box.
    static func agyApprovalRow(_ lines: [String]) -> Int? {
        for i in lines.indices.reversed().prefix(40) {
            let t = lines[i].trimmingCharacters(in: frame)
            guard agyBar(lines[i]), t.prefixMatch(of: /ctrl\+k approve\b.*\balt\+j manage\b/) != nil else { continue }
            for j in (i + 1)..<lines.count {
                let u = lines[j].trimmingCharacters(in: frame)
                if u.isEmpty { continue }
                return isRule(u) ? i : nil
            }
            return nil
        }
        return nil
    }

    /// The question in agy's approval panel.
    static func agyApproval(_ lines: [String]) -> PendingPrompt? {
        guard let k = agyApprovalRow(lines) else { return nil }
        var top = k
        while top > 0 && agyBar(lines[top - 1]) { top -= 1 }
        var question: String?
        var body: [String] = []
        for i in top..<k {
            let t = lines[i].trimmingCharacters(in: frame)
            if isRule(t) { continue }
            if question != nil {
                body.append(t)
            } else if !t.isEmpty {
                question = t
            }
        }
        while body.first == "" { body.removeFirst() }
        while body.last == "" { body.removeLast() }
        var p = PendingPrompt(question: question ?? "Approve this action?", options: agyApprovalOptions)
        if !body.isEmpty {
            if let m = body.joined(separator: "\n").wholeMatch(of: /[●•]\s*([\w.:-]+)\((.*)\)/.dotMatchesNewlines()) {
                p.context = Context(title: String(m.output.1), command: String(m.output.2))
            } else {
                p.context = Context(title: "", detail: body)
            }
        }
        return p
    }

    /// The keys an option takes in place of its number or a move to its row.
    func keys(of number: String) -> [[String]]? { options.first { $0.number == number }?.keys }
}

/// omp (oh-my-pi) draws tool-approval prompts in a framed box docked above
/// its composer (`Allow tool: bash`, details, choices ending on `Deny`,
/// `├───┤`, key hints, `╰───╯`). Mirrors desktop-native's `ompApproval`.
extension PendingPrompt {
    private static let ompApprovalHintsRe = try! NSRegularExpression(
        pattern: #"(?:\bchoose\b.*\bselect\b|\bdeny and send\b|\bapprove\b.*\bdeny\b|\bapprove\s*·)"#,
        options: [.caseInsensitive])
    private static let ompApprovalSelectRe = try! NSRegularExpression(
        pattern: #"\b(?:choose|select|deny and send)\b"#,
        options: [.caseInsensitive])
    private static let ompApprovalDraftingRe = try! NSRegularExpression(
        pattern: #"\bdeny and send\b"#,
        options: [.caseInsensitive])

    private static func isOmpApprovalBottom(_ t: String) -> (ascii: Bool, ok: Bool) {
        guard t.count >= 6 else { return (false, false) }
        if t.hasPrefix("╰"), t.hasSuffix("╯") {
            return (false, t.dropFirst().dropLast().allSatisfy { $0 == "─" })
        }
        if t.hasPrefix("└"), t.hasSuffix("┘") {
            return (false, t.dropFirst().dropLast().allSatisfy { $0 == "─" })
        }
        if t.hasPrefix("+"), t.hasSuffix("+") {
            return (true, t.dropFirst().dropLast().allSatisfy { $0 == "-" })
        }
        return (false, false)
    }

    private static func isOmpApprovalRule(_ t: String, ascii: Bool) -> Bool {
        guard t.count >= 6 else { return false }
        if ascii {
            return t.hasPrefix("+") && t.hasSuffix("+") && t.dropFirst().dropLast().allSatisfy { $0 == "-" }
        }
        return t.hasPrefix("├") && t.hasSuffix("┤") && t.dropFirst().dropLast().allSatisfy { $0 == "─" }
    }

    private static func ompApprovalInner(_ line: String, ascii: Bool) -> String? {
        let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
        let v: Character = ascii ? "|" : "│"
        guard t.count >= 2, t.first == v, t.last == v else { return nil }
        var s = t.dropFirst().dropLast()
        if s.first == " " { s = s.dropFirst() }
        if s.last == " " { s = s.dropLast() }
        return String(s)
    }

    static func ompApprovalTopTitle(_ line: String, ascii: Bool) -> String? {
        let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count >= 6 else { return nil }
        if ascii {
            guard let m = t.wholeMatch(of: /\+-\s*(.*?)\s*-+\+/) else { return nil }
            return m.output.1.trimmingCharacters(in: .whitespaces)
        }
        guard (t.hasPrefix("╭") && t.hasSuffix("╮")) || (t.hasPrefix("┌") && t.hasSuffix("┐")) else { return nil }
        guard let m = t.wholeMatch(of: /[╭┌]─\s*(.*?)\s*─+[╮┐]/) else { return nil }
        return m.output.1.trimmingCharacters(in: .whitespaces)
    }

    private enum OmpApprovalChoiceKind { case approve, remember, deny }

    private struct OmpApprovalChoice {
        var kind: OmpApprovalChoiceKind
        var label: String
        var selected: Bool
        var checked: Bool?
    }

    private static func parseOmpApprovalChoice(_ inner: String) -> OmpApprovalChoice? {
        var s = Substring(inner)
        while let c = s.last, c == " " || c == "\t" { s = s.dropLast() }
        let line = String(s)
        let selected: Bool
        let rest: String
        if let m = line.wholeMatch(of: /([❯›→▶➤>]|\u{f054})\s+(\S.*)/) {
            selected = true
            rest = m.output.2.trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("  "), line.count > 2,
                  let third = line.dropFirst(2).first, third != " " && third != "\t" {
            selected = false
            rest = line.dropFirst(2).trimmingCharacters(in: .whitespaces)
        } else {
            return nil
        }
        if rest.prefixMatch(of: /Deny(?:\b|…|\.\.\.|$)/) != nil {
            return OmpApprovalChoice(kind: .deny, label: rest, selected: selected, checked: nil)
        }
        if rest.prefixMatch(of: /(?:Always\s+)?Approve(?:\b|…|\.\.\.|$)/) != nil {
            return OmpApprovalChoice(kind: .approve, label: rest, selected: selected, checked: nil)
        }
        if let m = rest.wholeMatch(of: /(?:(☐|\[ \]|\u{f096})|(☑|▣|\[[xX]\]|\u{f14a}))\s+(Rem\S*.*)/) {
            return OmpApprovalChoice(
                kind: .remember,
                label: m.output.3.trimmingCharacters(in: .whitespaces),
                selected: selected,
                checked: m.output.2 != nil)
        }
        return nil
    }

    private static func extractOmpApprovalChoices(_ rawInner: [String]) -> [OmpApprovalChoice]? {
        var k = rawInner.count - 1
        guard k >= 1, let deny = parseOmpApprovalChoice(rawInner[k]), deny.kind == .deny else { return nil }
        var rev: [OmpApprovalChoice] = [deny]
        k -= 1
        guard let c = parseOmpApprovalChoice(rawInner[k]), c.kind == .approve else { return nil }
        var once = c
        if c.label != "Approve" && c.label != "Approve Once" {
            rev.append(c)
            k -= 1
            guard k >= 0, let prev = parseOmpApprovalChoice(rawInner[k]),
                  prev.kind == .approve, prev.label == "Approve" || prev.label == "Approve Once" else { return nil }
            once = prev
        }
        rev.append(once)
        k -= 1
        if once.label == "Approve Once" {
            while k >= 0 {
                guard let g = parseOmpApprovalChoice(rawInner[k]) else { break }
                if g.kind == .remember {
                    rev.append(g)
                    break
                }
                if g.kind == .approve {
                    rev.append(g)
                    k -= 1
                    continue
                }
                break
            }
        }
        let choices = Array(rev.reversed())
        return choices.count >= 2 ? choices : nil
    }

    static func ompApprovalRow(_ lines: [String]) -> Int? {
        parseOmpApproval(lines)?.row
    }

    static func ompApproval(_ lines: [String]) -> PendingPrompt? {
        parseOmpApproval(lines)?.prompt
    }

    private static func parseOmpApproval(_ lines: [String]) -> (prompt: PendingPrompt, row: Int)? {
        var nonBlank = 0
        for bottom in lines.indices.reversed() {
            if nonBlank >= 16 { break }
            let t = lines[bottom].trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { continue }
            nonBlank += 1
            let edge = isOmpApprovalBottom(t)
            guard edge.ok, bottom >= 5 else { continue }
            let ascii = edge.ascii
            let hintIdx = bottom - 1
            guard let hintInner = ompApprovalInner(lines[hintIdx], ascii: ascii) else { continue }
            let hints = hintInner.trimmingCharacters(in: .whitespaces)
            guard ompApprovalHintsRe.firstMatch(in: hints, range: NSRange(hints.startIndex..., in: hints)) != nil else { continue }
            let ruleIdx = bottom - 2
            guard isOmpApprovalRule(lines[ruleIdx].trimmingCharacters(in: .whitespacesAndNewlines), ascii: ascii) else { continue }
            var top = -1
            var title = ""
            var i = ruleIdx - 1
            while i >= 0, ruleIdx - i <= 32 {
                if let tt = ompApprovalTopTitle(lines[i], ascii: ascii) {
                    top = i
                    title = tt
                    break
                }
                guard ompApprovalInner(lines[i], ascii: ascii) != nil else { break }
                i -= 1
            }
            guard top >= 0, ruleIdx - top - 1 >= 2 else { continue }
            let rawInner = ((top + 1)..<ruleIdx).compactMap { ompApprovalInner(lines[$0], ascii: ascii) }
            guard rawInner.count == ruleIdx - top - 1,
                  let choices = extractOmpApprovalChoices(rawInner) else { continue }
            var cursor = -1
            var cursorCount = 0
            for (idx, c) in choices.enumerated() where c.selected {
                cursor = idx
                cursorCount += 1
            }
            guard cursorCount == 1 else { continue }

            let choiceStart = rawInner.count - choices.count
            var detailRaw = Array(rawInner[..<choiceStart])
            if detailRaw.count == 8 {
                let allBar = detailRaw.allSatisfy { $0.hasSuffix("█") || $0.hasSuffix("│") }
                let hasThumb = detailRaw.contains { $0.hasSuffix("█") }
                if allBar && hasThumb {
                    detailRaw = detailRaw.map { String($0.dropLast()) }
                }
            }
            var details = detailRaw.map { line -> String in
                var s = Substring(line)
                while let c = s.last, c == " " || c == "\t" { s = s.dropLast() }
                return String(s)
            }
            while let first = details.first, first.trimmingCharacters(in: .whitespaces).isEmpty { details.removeFirst() }
            while let last = details.last, last.trimmingCharacters(in: .whitespaces).isEmpty { details.removeLast() }

            let strict = ompApprovalSelectRe.firstMatch(in: hints, range: NSRange(hints.startIndex..., in: hints)) == nil
            let draftingDeny = !strict
                && ompApprovalDraftingRe.firstMatch(in: hints, range: NSRange(hints.startIndex..., in: hints)) != nil
                && choices[cursor].kind == .deny
            var options: [Option]
            var finalCursor: Int?
            if strict || draftingDeny {
                let onceLabel = choices.first { $0.label == "Approve" || $0.label == "Approve Once" }?.label ?? "Approve"
                let denyLabel = choices[choices.count - 1].label
                let denyKey = draftingDeny ? "enter" : "esc"
                options = [
                    Option(number: "1", label: onceLabel, selected: false, keys: [["ctrl+q"]]),
                    Option(number: "2", label: denyLabel, selected: false, keys: [[denyKey]]),
                ]
                finalCursor = nil
            } else {
                options = choices.enumerated().map { idx, c in
                    Option(number: String(idx + 1), label: c.label, selected: c.selected, checked: c.checked)
                }
                finalCursor = cursor
            }
            var p = PendingPrompt(question: title.isEmpty ? "Approve this action?" : title, options: options)
            p.cursor = finalCursor
            p.bare = true
            p.cancel = true
            p.hints = hints
            if !details.isEmpty {
                p.context = ompApprovalContext(details)
            }
            return (p, hintIdx)
        }
        return nil
    }

    private static func ompApprovalContext(_ details: [String]) -> Context {
        var cmd: String?
        var cmdCount = 0
        var detail: [String] = []
        var notes: [String] = []
        var canExtract = true
        for d in details {
            if d.hasPrefix("Command: ") {
                let rest = String(d.dropFirst("Command: ".count)).trimmingCharacters(in: .whitespaces)
                if !rest.isEmpty {
                    cmd = rest
                    cmdCount += 1
                    continue
                }
            } else if d.hasPrefix("Reason: ") {
                let rest = String(d.dropFirst("Reason: ".count)).trimmingCharacters(in: .whitespaces)
                if !rest.isEmpty {
                    notes.append(rest)
                    continue
                }
            } else if d.hasPrefix("Origin: ") {
                detail.append(d)
                continue
            }
            canExtract = false
            break
        }
        if canExtract, cmdCount == 1, let cmd {
            return Context(title: "", detail: detail, command: cmd, notes: notes)
        }
        return Context(title: "", raw: details.joined(separator: "\n"))
    }
}

/// omp's /switch (and alt+p) opens a framed sheet at the bottom of the pane,
/// its own list in place of the input box:
///
///     ╭─ Switch Model ──────────────────────────────────────╮
///     │  Session-only switch — role models stay unchanged · … │
///     │  🔍 >                                               │
///     │                                                     │
///     │ ❯ anthropic/claude-haiku-5-5   🧠 37  100k ◫  $0.1/0.5█ │
///     │   ───────────────────────────────────────────────  │ │
///     │   anthropic/claude-opus-5-5 ●  🧠 59    1m ◫   $4/20│ │
///     │                                                     │
///     │   Claude Haiku 5.5 · 100k ctx · 128k out · …        │
///     │ ↑/↓ models · ⏎ use for this session · ⇥ provider · …│
///     ╰─────────────────────────────────────────────────────╯
///
/// Its keys aren't the ones a dialog's hints are read by, its stats read as
/// a field's value and the rule as a row, so the chat showed no list for it
/// (X: @Orz_C). The rule is no row to omp's cursor either: ↑/↓ skip it.
/// desktop-native's herdr.ompSwitchSheet.
extension PendingPrompt {
    /// The list in omp's model sheet when one holds the bottom of the screen.
    static func ompSwitchSheet(_ lines: [String]) -> PendingPrompt? {
        var bottom = lines.count - 1
        while bottom >= 0 && lines[bottom].trimmingCharacters(in: .whitespaces).isEmpty { bottom -= 1 }
        guard bottom >= 4 else { return nil }
        let edge = lines[bottom].trimmingCharacters(in: .whitespaces)
        guard edge.hasPrefix("╰─"), edge.hasSuffix("╯") else { return nil }
        // The keys row over the bottom edge: "↑/↓ models · ⏎ use …".
        guard lines[bottom - 1].trimmingCharacters(in: frame).hasPrefix("↑/↓ ") else { return nil }
        guard let top = (max(0, bottom - 40)..<bottom).last(where: { lines[$0].trimmingCharacters(in: .whitespaces).hasPrefix("╭") }),
              let m = lines[top].wholeMatch(of: /\s*╭─\s*(\S.*?)\s*─+╮\s*/) else { return nil }
        let title = String(m.output.1)
        guard top + 1 < bottom - 1, let search = ((top + 1)..<min(bottom - 1, top + 4)).first(where: {
            lines[$0].trimmingCharacters(in: frame).prefixMatch(of: /(\S{1,4}\s+)?>(\s|$)/) != nil
        }) else { return nil }
        // One blank row between the search and the list.
        var first = search + 1
        if first < bottom - 1 && ompSheetRow(lines[first]).isEmpty { first += 1 }
        var p = PendingPrompt(question: title, options: [])
        p.bare = true
        p.cancel = true
        var i = first
        while i < bottom - 1 {
            var t = ompSheetRow(lines[i])
            i += 1
            if t.isEmpty { break }
            if isRule(t) { continue }
            var selected = false
            if let c = t.wholeMatch(of: /[❯›→▶>]\s+(\S.*)/) {
                t = String(c.output.1)
                selected = true
            }
            let label = ompSheetName(t)
            if label.isEmpty { continue }
            if selected { p.cursor = p.options.count }
            p.options.append(Option(number: String(p.options.count + 1), label: label, selected: selected))
        }
        // "No models match" is no list: a list has a row under the cursor.
        return p.cursor == nil ? nil : p
    }

    /// A row of the sheet without its frame and the scroll bar at its right edge.
    private static func ompSheetRow(_ line: String) -> String {
        var t = Substring(line.trimmingCharacters(in: frame))
        while let c = t.last, "█│ \t".contains(c) { t = t.dropLast() }
        return String(t)
    }

    /// A list row's model, without the stats right of it; the model in use
    /// (its ●) gets the ✓ pi's list has.
    private static func ompSheetName(_ row: String) -> String {
        var t = Substring(row)
        if let gap = t.firstRange(of: /\s{2,}/) {
            t = t[..<gap.lowerBound]
        } else if let dots = t.firstRange(of: "… ") {
            t = t[..<dots.lowerBound] + "…"
        }
        var name = t.trimmingCharacters(in: .whitespaces)
        if name.hasSuffix(" ●") {
            name = name.dropLast(2).trimmingCharacters(in: .whitespaces) + " ✓"
        }
        return name
    }
}
