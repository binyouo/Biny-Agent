export interface BrowserKeyDescriptor {
  key: string;
  code?: string;
  windowsVirtualKeyCode?: number;
  text?: string;
}

const identities = new Map<string, { windowsVirtualKeyCode: number; code: string }>();
/** 按住 Shift 时打出的字符。 */
const shifted = new Map<string, string>();
function identify(windowsVirtualKeyCode: number, code: string, ...keys: string[]): void {
  for (const key of keys) identities.set(key, { windowsVirtualKeyCode, code });
  if (keys.length === 2) shifted.set(keys[0]!, keys[1]!);
}
for (const [code, name] of [
  [8, "Backspace"], [9, "Tab"], [13, "Enter"], [27, "Escape"], [33, "PageUp"], [34, "PageDown"], [35, "End"], [36, "Home"],
  [37, "ArrowLeft"], [38, "ArrowUp"], [39, "ArrowRight"], [40, "ArrowDown"], [45, "Insert"], [46, "Delete"]
] as const) identify(code, name, name);
for (let index = 1; index <= 12; index += 1) identify(111 + index, `F${index}`, `F${index}`);
// 很多网页只看键码，打出文字的键按美式键盘给出。
identify(32, "Space", " ");
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") identify(letter.charCodeAt(0), `Key${letter}`, letter.toLowerCase(), letter);
for (const [digit, symbol] of Array.from(")!@#$%^&*(").entries()) identify(48 + digit, `Digit${digit}`, String(digit), symbol);
for (const [code, name, keys] of [
  [186, "Semicolon", ";:"], [187, "Equal", "=+"], [188, "Comma", ",<"], [189, "Minus", "-_"], [190, "Period", ".>"], [191, "Slash", "/?"], [192, "Backquote", "`~"],
  [219, "BracketLeft", "[{"], [220, "Backslash", "\\|"], [221, "BracketRight", "]}"], [222, "Quote", "'\""]
] as const) identify(code, name, ...keys);

export function describeBrowserKey(key: string): BrowserKeyDescriptor {
  return { key, ...identities.get(key), text: key === "Enter" ? "\r" : key.length === 1 ? key : undefined };
}

const modifierBits = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;
export type BrowserModifier = keyof typeof modifierBits;

/** 复制、撤销等快捷键的修饰键：macOS 是 ⌘，其他平台是 Ctrl。 */
export function primaryBrowserModifier(platform = process.platform): number {
  return platform === "darwin" ? modifierBits.Meta : modifierBits.Control;
}

/** 按键名前面可以带修饰键，例如 Shift+Tab。空格写成 Space。 */
export function parseBrowserChord(chord: string, held: readonly BrowserModifier[] = []): { key: string; modifiers: number } {
  const prefix = /^(?:(?:Alt|Control|Meta|Shift)\+(?=.))*/u.exec(chord)![0];
  const name = chord.slice(prefix.length);
  if (/.\+/u.test(name)) throw new Error(`不认识的组合键 ${chord}，修饰键请写成 Alt、Control、Meta 或 Shift。`);
  const modifiers = [...held, ...prefix.split("+").slice(0, -1) as BrowserModifier[]].reduce((bits, name) => bits | modifierBits[name], 0);
  return { key: name === "Space" ? " " : modifiers === modifierBits.Shift ? shifted.get(name) ?? name : name, modifiers };
}

const chordId = (key: string, modifiers: number) => `${modifiers}:${key.length === 1 ? key.toLowerCase() : key}`;
// macOS 的组合键由系统翻译成编辑命令，经调试协议发送的按键要自己带上。其他平台由网页引擎处理。
const macEditingCommands: Readonly<Record<string, string>> = {
  "4:ArrowLeft": "moveToLeftEndOfLine", "4:ArrowRight": "moveToRightEndOfLine", "4:ArrowUp": "moveToBeginningOfDocument", "4:ArrowDown": "moveToEndOfDocument",
  "12:ArrowLeft": "moveToLeftEndOfLineAndModifySelection", "12:ArrowRight": "moveToRightEndOfLineAndModifySelection",
  "12:ArrowUp": "moveToBeginningOfDocumentAndModifySelection", "12:ArrowDown": "moveToEndOfDocumentAndModifySelection",
  "1:ArrowLeft": "moveWordLeft", "1:ArrowRight": "moveWordRight", "9:ArrowLeft": "moveWordLeftAndModifySelection", "9:ArrowRight": "moveWordRightAndModifySelection",
  "4:Backspace": "deleteToBeginningOfLine", "1:Backspace": "deleteWordBackward", "1:Delete": "deleteWordForward",
  "4:a": "selectAll", "4:z": "undo", "12:z": "redo",
  "2:a": "moveToBeginningOfParagraph", "2:e": "moveToEndOfParagraph", "2:k": "deleteToEndOfParagraph", "2:d": "deleteForward", "2:h": "deleteBackward",
  "2:b": "moveBackward", "2:f": "moveForward", "2:n": "moveDown", "2:p": "moveUp"
};

export function browserEditingCommands(key: string, modifiers: number, platform = process.platform): string[] | undefined {
  const command = platform === "darwin" ? macEditingCommands[chordId(key, modifiers)] : undefined;
  return command ? [command] : undefined;
}

/** 复制、剪切和粘贴的组合键，会读写系统剪贴板。 */
export function isBrowserClipboardChord(key: string, modifiers: number, platform = process.platform): boolean {
  return (platform === "darwin" ? ["4:c", "4:x", "4:v", "12:v", "13:v"] : ["2:c", "2:x", "2:v", "10:v", "2:Insert", "8:Insert", "8:Delete"]).includes(chordId(key, modifiers));
}
