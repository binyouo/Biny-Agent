// The terminal's cursor on a pane's screen, as desktop draws it (herdr
// terminal.ts withCursor / cursorFrom): the pane's herdr says where it is
// (`read.cursor`, and the screen push's `cursor`), the cell there is marked,
// and ANSIText paints that cell as a block. Reflow keeps the mark with its
// cell, so the cursor stays on its character when the screen is laid out
// again at the phone's width.

import Foundation

nonisolated struct TerminalCursor: Equatable, Sendable {
    /// Rows from the top of the screen, columns in cells, both from 0.
    var row: Int
    var col: Int

    /// The cursor a read or a push carries, when the program shows it;
    /// nil when it is hidden or the pane's herdr doesn't say.
    static func from(_ v: JSONValue?) -> TerminalCursor? {
        guard let v, let r = v["row"]?.double, let c = v["col"]?.double, r >= 0, c >= 0 else { return nil }
        if v["visible"]?.bool == false { return nil }
        return TerminalCursor(row: Int(r), col: Int(c))
    }

    /// The OSC body that marks the next cell as the cursor's.
    static let markBody = "biny-cursor"
    static let mark = "\u{1B}]" + markBody + "\u{07}"
    /// The cell the cursor sits on where there is no character: a figure
    /// space, one cell wide like a space, but one no reflow trims off the end
    /// of a line (as it does spaces and TerminalReflow.painted) or breaks at.
    static let blank: Character = "\u{2007}"

    /// `raw` (the screen, rows from its top) with this cell marked as the
    /// cursor's, blank rows and cells added to reach it.
    func marking(_ raw: String) -> String {
        var lines = raw.components(separatedBy: "\n")
        while lines.count <= row { lines.append("") }
        let it = Array(lines[row])
        var used = 0
        var k = 0
        while k < it.count {
            let c = it[k]
            if c == "\u{1B}" {
                // Past the escape, whatever it is.
                var j = k + 1
                if j < it.count, it[j] == "[" {
                    j += 1
                    while j < it.count, !(it[j].asciiValue.map { (0x40...0x7E).contains($0) } ?? false) { j += 1 }
                    j += 1
                } else if j < it.count, it[j] == "]" {
                    while j < it.count, it[j] != "\u{07}", !(it[j] == "\u{1B}" && j + 1 < it.count && it[j + 1] == "\\") { j += 1 }
                    j += j < it.count && it[j] == "\u{1B}" ? 2 : 1
                } else {
                    j += 1
                }
                k = min(j, it.count)
                continue
            }
            if c == "\r" { k += 1; continue }
            let w = TerminalCells.width(of: c)
            // On the cell, or on the second half of a wide one.
            if used + w > col {
                let cell = c == " " ? Self.blank : c
                lines[row] = String(it[..<k]) + Self.mark + String(cell) + String(it[(k + 1)...])
                return lines.joined(separator: "\n")
            }
            used += w
            k += 1
        }
        // Past the end of what the row has: blanks up to it, in no color.
        let reset = lines[row].contains("\u{1B}[") ? "\u{1B}[0m" : ""
        lines[row] += reset + String(repeating: " ", count: max(0, col - used)) + Self.mark + String(Self.blank)
        return lines.joined(separator: "\n")
    }
}
