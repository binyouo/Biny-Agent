// Ctrl held from a key strip: the phone keyboard has no Control key, so the
// strip's ⌃ arms it and the next character typed (or the next strip key)
// goes over as a Ctrl chord instead of as text.

import Foundation

enum ControlKey {
    /// The control byte a terminal sends for Ctrl + `ch` (xterm's table:
    /// Ctrl-B is 0x02, Ctrl-[ is ESC, Ctrl-? is DEL), or nil for a
    /// character with no control form.
    static func byte(for ch: Character) -> UInt8? {
        if ch.isASCII, ch.isLetter, let a = ch.lowercased().unicodeScalars.first?.value {
            return UInt8(a - 96)
        }
        switch ch {
        case " ", "@", "2", "`": return 0x00
        case "[", "{", "3": return 0x1b
        case "\\", "|", "4": return 0x1c
        case "]", "}", "5": return 0x1d
        case "^", "~", "6": return 0x1e
        case "_", "/", "-", "7": return 0x1f
        case "?", "8": return 0x7f
        default: return nil
        }
    }

    /// Keys herdr's `pane.send_keys` names on its own (herdr-core keys.rs),
    /// besides letters.
    private static let herdrKeys = Set("0123456789`\\[],=-.';/")

    /// Ctrl + `ch` in herdr's key spelling ("ctrl+b", "esc"), or nil for a
    /// character with no control form (that one is typed as text). Upper
    /// case is the same chord as lower case. The ones with a common
    /// meaning are spelled as the key that means it (Ctrl-[ is Esc, Ctrl-?
    /// is Backspace), so a program in kitty keyboard mode gets that key
    /// and not a literal Ctrl-[.
    static func herdrKey(for ch: Character) -> String? {
        if ch.isASCII, ch.isLetter { return "ctrl+" + ch.lowercased() }
        switch byte(for: ch) {
        case 0x00: return "ctrl+space"
        case 0x1b: return "esc"
        case 0x1c: return "ctrl+backslash"
        case 0x1d: return "ctrl+]"
        case 0x1e: return "ctrl+6"
        case 0x1f: return "ctrl+/"
        case 0x7f: return "backspace"
        default: return herdrKeys.contains(ch) ? "ctrl+\(ch)" : nil
        }
    }

    /// A strip key name with Ctrl added ("left" → "ctrl+left"); one that
    /// already holds Ctrl ("ctrl+c") stays as it is.
    static func adding(to key: String) -> String {
        let mods = key.lowercased().split(separator: "+").dropLast()
        return mods.contains("ctrl") || mods.contains("control") ? key : "ctrl+" + key
    }

    /// A strip key pressed while ⌃ is armed. A single character is the
    /// chord typing it would make (` is Ctrl-` = NUL, "ctrl+space"), so a
    /// strip key and the keyboard agree; any other key gains ctrl+.
    static func withCtrl(key: String) -> String {
        if key.count == 1, let ch = key.first, let chord = herdrKey(for: ch) { return chord }
        return adding(to: key)
    }

    /// The one character typed between `old` and `new`, if that edit was
    /// exactly one character inserted (a paste, a deletion or an
    /// autocorrect rewrite is not a keystroke to take).
    static func typedCharacter(from old: String, to new: String) -> Character? {
        guard new.count == old.count + 1 else { return nil }
        let a = Array(old), b = Array(new)
        let prefix = zip(a, b).prefix { $0 == $1 }.count
        guard Array(b[(prefix + 1)...]) == Array(a[prefix...]) else { return nil }
        return b[prefix]
    }
}
