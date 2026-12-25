// Adapted from Alma (https://github.com/yetone/alma, MIT),
// electron/chrome-extension/layout.js.

// a US layout: the key a character is on, and whether Shift is held
const SHIFTED = { "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`" };
const PUNCT = { "-": ["Minus", 189], "=": ["Equal", 187], "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "\\": ["Backslash", 220], ";": ["Semicolon", 186], "'": ["Quote", 222], ",": ["Comma", 188], ".": ["Period", 190], "/": ["Slash", 191], "`": ["Backquote", 192], " ": ["Space", 32] };

// keyOf is the key a character is typed with on a US keyboard, or null
// when it isn't on one
export function keyOf(ch) {
  let base = ch, shift = false;
  if (/^[A-Z]$/.test(ch)) { base = ch.toLowerCase(); shift = true; }
  else if (SHIFTED[ch]) { base = SHIFTED[ch]; shift = true; }
  if (/^[a-z]$/.test(base)) return { key: ch, code: "Key" + base.toUpperCase(), keyCode: base.toUpperCase().charCodeAt(0), shift };
  if (/^[0-9]$/.test(base)) return { key: ch, code: "Digit" + base, keyCode: base.charCodeAt(0), shift };
  if (PUNCT[base]) return { key: ch, code: PUNCT[base][0], keyCode: PUNCT[base][1], shift };
  return null;
}
