// Adapted from Alma (https://github.com/yetone/alma), MIT License. See THIRD_PARTY_NOTICES.txt.

package webinput

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// nativeKey is a key as an NSEvent tells it: the virtual key code of
// the US layout, which WebKit makes the DOM's code of, the characters it
// types and those without modifiers but Shift, the flags function keys
// carry, and the flag of a modifier key.
type nativeKey struct {
	code        uint16
	chars, bare string
	flags       uint
	modifier    uint
}

const (
	flagNumericPad = 1 << 21
	flagFunction   = 1 << 23
)

// keyCodes is the US ANSI keyboard's virtual key codes (kVK_*) by
// the DOM's code.
var keyCodes = map[string]uint16{
	"KeyA": 0x00, "KeyS": 0x01, "KeyD": 0x02, "KeyF": 0x03, "KeyH": 0x04, "KeyG": 0x05, "KeyZ": 0x06, "KeyX": 0x07,
	"KeyC": 0x08, "KeyV": 0x09, "IntlBackslash": 0x0A, "KeyB": 0x0B, "KeyQ": 0x0C, "KeyW": 0x0D, "KeyE": 0x0E, "KeyR": 0x0F,
	"KeyY": 0x10, "KeyT": 0x11, "Digit1": 0x12, "Digit2": 0x13, "Digit3": 0x14, "Digit4": 0x15, "Digit6": 0x16,
	"Digit5": 0x17, "Equal": 0x18, "Digit9": 0x19, "Digit7": 0x1A, "Minus": 0x1B, "Digit8": 0x1C, "Digit0": 0x1D,
	"BracketRight": 0x1E, "KeyO": 0x1F, "KeyU": 0x20, "BracketLeft": 0x21, "KeyI": 0x22, "KeyP": 0x23, "Enter": 0x24,
	"KeyL": 0x25, "KeyJ": 0x26, "Quote": 0x27, "KeyK": 0x28, "Semicolon": 0x29, "Backslash": 0x2A, "Comma": 0x2B,
	"Slash": 0x2C, "KeyN": 0x2D, "KeyM": 0x2E, "Period": 0x2F, "Tab": 0x30, "Space": 0x31, "Backquote": 0x32,
	"Backspace": 0x33, "Escape": 0x35, "MetaRight": 0x36, "MetaLeft": 0x37, "ShiftLeft": 0x38, "CapsLock": 0x39,
	"AltLeft": 0x3A, "ControlLeft": 0x3B, "ShiftRight": 0x3C, "AltRight": 0x3D, "ControlRight": 0x3E, "F17": 0x40,
	"NumpadDecimal": 0x41, "NumpadMultiply": 0x43, "NumpadAdd": 0x45, "NumLock": 0x47, "NumpadDivide": 0x4B,
	"NumpadEnter": 0x4C, "NumpadSubtract": 0x4E, "F18": 0x4F, "F19": 0x50, "NumpadEqual": 0x51, "Numpad0": 0x52,
	"Numpad1": 0x53, "Numpad2": 0x54, "Numpad3": 0x55, "Numpad4": 0x56, "Numpad5": 0x57, "Numpad6": 0x58,
	"Numpad7": 0x59, "F20": 0x5A, "Numpad8": 0x5B, "Numpad9": 0x5C, "F5": 0x60, "F6": 0x61, "F7": 0x62, "F3": 0x63,
	"F8": 0x64, "F9": 0x65, "F11": 0x67, "F13": 0x69, "F16": 0x6A, "F14": 0x6B, "F10": 0x6D, "ContextMenu": 0x6E,
	"F12": 0x6F, "F15": 0x71, "Insert": 0x72, "Help": 0x72, "Home": 0x73, "PageUp": 0x74, "Delete": 0x75, "F4": 0x76,
	"End": 0x77, "F2": 0x78, "PageDown": 0x79, "F1": 0x7A, "ArrowLeft": 0x7B, "ArrowRight": 0x7C, "ArrowDown": 0x7D,
	"ArrowUp": 0x7E,
}

// namedKeys is what the DOM's named keys type, as AppKit tells them
// (NSUpArrowFunctionKey and the rest), and their code.
var namedKeys = map[string]struct {
	chars string
	code  string
	fn    bool
}{
	"Enter": {"\r", "Enter", false}, "Tab": {"\t", "Tab", false}, "Backspace": {"\x7f", "Backspace", false},
	"Escape": {"\x1b", "Escape", false}, " ": {" ", "Space", false}, "Space": {" ", "Space", false},
	"ArrowUp": {"", "ArrowUp", true}, "ArrowDown": {"", "ArrowDown", true},
	"ArrowLeft": {"", "ArrowLeft", true}, "ArrowRight": {"", "ArrowRight", true},
	"Insert": {"", "Insert", true}, "Delete": {"", "Delete", true}, "Home": {"", "Home", true},
	"End": {"", "End", true}, "PageUp": {"", "PageUp", true}, "PageDown": {"", "PageDown", true},
	"Help": {"", "Help", true}, "ContextMenu": {"", "ContextMenu", true},
	"F1": {"", "F1", true}, "F2": {"", "F2", true}, "F3": {"", "F3", true}, "F4": {"", "F4", true},
	"F5": {"", "F5", true}, "F6": {"", "F6", true}, "F7": {"", "F7", true}, "F8": {"", "F8", true},
	"F9": {"", "F9", true}, "F10": {"", "F10", true}, "F11": {"", "F11", true}, "F12": {"", "F12", true},
}

// modifierKeys is the modifier keys' flags by key and by code.
var modifierKeys = map[string]uint{
	"Shift": 1 << 17, "ShiftLeft": 1 << 17, "ShiftRight": 1 << 17,
	"Control": 1 << 18, "ControlLeft": 1 << 18, "ControlRight": 1 << 18,
	"Alt": 1 << 19, "AltLeft": 1 << 19, "AltRight": 1 << 19,
	"Meta": 1 << 20, "MetaLeft": 1 << 20, "MetaRight": 1 << 20,
	"CapsLock": 1 << 16,
}

// shifted is the US layout's shifted characters by the
// unshifted one of the same key.
var shifted = map[rune]rune{
	'1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
	'-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', '\'': '"', ',': '<', '.': '>', '/': '?', '`': '~',
}

var punctuation = map[rune]string{
	'-': "Minus", '=': "Equal", '[': "BracketLeft", ']': "BracketRight", '\\': "Backslash", ';': "Semicolon",
	'\'': "Quote", ',': "Comma", '.': "Period", '/': "Slash", '`': "Backquote", ' ': "Space",
}

// codeOf is the DOM code of the US layout key typing r, and
// whether it takes Shift.
func codeOf(r rune) (code string, shift bool) {
	switch {
	case r >= 'a' && r <= 'z':
		return "Key" + string(unicode.ToUpper(r)), false
	case r >= 'A' && r <= 'Z':
		return "Key" + string(r), true
	case r >= '0' && r <= '9':
		return "Digit" + string(r), false
	}
	if c, ok := punctuation[r]; ok {
		return c, false
	}
	for base, up := range shifted {
		if up == r {
			c, _ := codeOf(base)
			return c, true
		}
	}
	return "", false
}

// keyFor makes the NSEvent key of a DOM key event.
func keyFor(ev Event) nativeKey {
	var k nativeKey
	code := ev.Code
	if f, ok := modifierKeys[ev.Key]; ok {
		k.modifier = f
	} else if f, ok := modifierKeys[code]; ok && ev.Key == "" {
		k.modifier = f
	}
	if n, ok := namedKeys[ev.Key]; ok {
		k.chars, k.bare = n.chars, n.chars
		if code == "" {
			code = n.code
		}
		if n.fn {
			k.flags |= flagFunction
			if strings.HasPrefix(ev.Key, "Arrow") {
				k.flags |= flagNumericPad
			}
		}
		if ev.Key == "Tab" && ev.Modifiers&8 != 0 {
			k.chars = "\x19" // NSBackTabCharacter
		}
	} else if k.modifier == 0 {
		text := ev.Text
		if text == "" && utf8.RuneCountInString(ev.Key) == 1 {
			text = ev.Key
		}
		k.chars, k.bare = text, text
		if r, n := utf8.DecodeRuneInString(text); n == len(text) && n > 0 {
			c, _ := codeOf(r)
			if code == "" {
				code = c
			}
			// Control types the control character of a letter; Command
			// and Option are left to the key bindings, which insert
			// nothing for Command.
			lower := unicode.ToLower(r)
			if ev.Modifiers&2 != 0 && lower >= 'a' && lower <= 'z' {
				k.chars = string(lower - 'a' + 1)
				k.bare = string(lower)
				if ev.Modifiers&8 != 0 {
					k.bare = string(unicode.ToUpper(r))
				}
			}
		}
	}
	if strings.HasPrefix(code, "Numpad") {
		k.flags |= flagNumericPad
	}
	if c, ok := keyCodes[code]; ok {
		k.code = c
	} else {
		// No key of the US layout: a code AppKit has no name for.
		k.code = 0xFF
	}
	return k
}
