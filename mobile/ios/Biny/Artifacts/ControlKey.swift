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
}
