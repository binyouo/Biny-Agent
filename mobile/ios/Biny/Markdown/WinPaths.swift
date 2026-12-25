import Foundation

/// A backslash in a Windows path is a separator, not an escape: CommonMark
/// reads C:\Users\me\.config as C:\Users\me.config, the backslash before a
/// punctuation mark taken for an escape, so a path shown in a chat lost a
/// character and copied broken (yetone/alma-releases#959). Before parsing,
/// such a backslash is doubled, so it shows as written. One is in a path
/// when the run of text with no space or quote before it holds a drive
/// (C:\), a share (\\host), or a relative start (.\ ..\ ~\ %NAME%\). Code
/// spans and fences are left alone. Android (WinPaths.kt) and the desktop
/// parser (winpath.go) do the same.
enum WinPaths {
    static func protect(_ text: String) -> String {
        guard text.contains("\\") else { return text }
        var inFence = false
        var changed = false
        let out = text.split(separator: "\n", omittingEmptySubsequences: false).map { sub -> String in
            let line = String(sub)
            if MarkdownSplitter.isFence(sub) { inFence.toggle(); return line }
            guard !inFence, line.contains("\\") else { return line }
            return InlineHTML.outsideCode(line) { seg in
                let r = segment(seg)
                if r != seg { changed = true }
                return r
            }
        }.joined(separator: "\n")
        return changed ? out : text
    }

    private static let bs = UInt8(ascii: "\\")

    private static func segment(_ str: String) -> String {
        let s = Array(str.utf8)
        var out: [UInt8]? = nil
        var i = 0
        while i < s.count {
            guard s[i] == bs, i + 1 < s.count else { out?.append(s[i]); i += 1; continue }
            let c = s[i + 1]
            let extra: Int
            if c == bs {
                extra = uncStart(s, i) ? 2 : 0
            } else {
                extra = isPunct(c) && inPath(s, i) ? 1 : 0
            }
            if extra > 0, out == nil { out = Array(s[0..<i]) }
            if extra > 0 { out?.append(contentsOf: repeatElement(bs, count: extra)) }
            // An escaped backslash is a pair: its second half is no escape.
            let n = c == bs ? 2 : 1
            out?.append(contentsOf: s[i..<i + n])
            i += n
        }
        guard let out else { return str }
        return String(decoding: out, as: UTF8.self)
    }

    private static func isPunct(_ c: UInt8) -> Bool {
        (33...47).contains(c) || (58...64).contains(c) || (91...96).contains(c) || (123...126).contains(c)
    }
    private static func isLetter(_ c: UInt8) -> Bool { (65...90).contains(c) || (97...122).contains(c) }
    private static func isAlnum(_ c: UInt8) -> Bool { isLetter(c) || (48...57).contains(c) }
    private static func stop(_ c: UInt8) -> Bool {
        switch c {
        case 32, 9, 13, 34, 39, 40, 60, 91, 96, 124, 62: return true // space \t \r " ' ( < [ ` | >
        default: return false
        }
    }

    private static func runStart(_ s: [UInt8], _ at: Int) -> Int {
        var i = at
        while i > 0, !stop(s[i - 1]) { i -= 1 }
        return i
    }

    private static func inPath(_ s: [UInt8], _ at: Int) -> Bool {
        let seg = Array(s[runStart(s, at)...at])
        let colon = UInt8(ascii: ":")
        var p = 0
        while p + 2 < seg.count {
            if isLetter(seg[p]), seg[p + 1] == colon, seg[p + 2] == bs, p == 0 || !isAlnum(seg[p - 1]) { return true }
            p += 1
        }
        if seg.count > 2, seg[0] == bs, seg[1] == bs { return true }
        let dot = UInt8(ascii: "."), tilde = UInt8(ascii: "~"), pct = UInt8(ascii: "%")
        if seg.count >= 2, seg[0] == dot || seg[0] == tilde, seg[1] == bs { return true }
        if seg.count >= 3, seg[0] == dot, seg[1] == dot, seg[2] == bs { return true }
        if seg.first == pct, let j = seg.dropFirst().firstIndex(of: pct), j > 1, j + 1 < seg.count, seg[j + 1] == bs { return true }
        return false
    }

    private static func uncStart(_ s: [UInt8], _ at: Int) -> Bool {
        runStart(s, at) == at && at + 2 < s.count && s[at + 1] == bs && isAlnum(s[at + 2])
    }
}
