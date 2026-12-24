import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { browserEditingCommands, describeBrowserKey, isBrowserClipboardChord, parseBrowserChord, primaryBrowserModifier } from "../src/browser/keyInput.js";

const keys = [
  ["Backspace", 8, "Backspace"], ["Tab", 9, "Tab"], ["Enter", 13, "Enter"], ["Escape", 27, "Escape"],
  [" ", 32, "Space"], ["PageUp", 33, "PageUp"], ["PageDown", 34, "PageDown"], ["End", 35, "End"],
  ["Home", 36, "Home"], ["ArrowLeft", 37, "ArrowLeft"], ["ArrowUp", 38, "ArrowUp"],
  ["ArrowRight", 39, "ArrowRight"], ["ArrowDown", 40, "ArrowDown"], ["Insert", 45, "Insert"], ["Delete", 46, "Delete"]
] as const;

for (const [key, vk, code] of keys) test(`named key identity: ${JSON.stringify(key)}`, () => {
  assert.deepEqual(describeBrowserKey(key), { key, windowsVirtualKeyCode: vk, code,
    text: key === "Enter" ? "\r" : key === " " ? " " : undefined });
});

test("ASCII letter shortcuts have stable virtual and DOM codes without changing case", () => {
  for (let vk = 65; vk <= 90; vk++) {
    const upper = String.fromCharCode(vk);
    for (const key of [upper, upper.toLowerCase()]) assert.deepEqual(describeBrowserKey(key),
      { key, windowsVirtualKeyCode: vk, code: `Key${upper}`, text: key });
  }
});

test("digits, punctuation and function keys carry the codes pages look at", () => {
  for (const [key, vk, code] of [["1", 49, "Digit1"], ["!", 49, "Digit1"], ["0", 48, "Digit0"], ["/", 191, "Slash"], ["?", 191, "Slash"], [".", 190, "Period"], ["'", 222, "Quote"], ["\\", 220, "Backslash"], ["F1", 112, "F1"], ["F12", 123, "F12"]] as const) {
    assert.deepEqual(describeBrowserKey(key), { key, windowsVirtualKeyCode: vk, code, text: key.length === 1 ? key : undefined });
  }
});

test("unmapped keys preserve previous text behavior without Unicode or prototype guesses", () => {
  for (const key of ["中", "é", "K", "ſ", "😀", "￥", "CustomKey", "constructor", "__proto__", ""]) {
    assert.deepEqual(describeBrowserKey(key), { key, text: key.length === 1 ? key : undefined });
  }
});

const serviceFile = new URL("../src/desktop/electron/main/DesktopBrowserService.ts", import.meta.url);
const source = ts.createSourceFile(serviceFile.pathname, readFileSync(serviceFile, "utf8"), ts.ScriptTarget.Latest, true);
const cls = source.statements.find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === "DesktopBrowserService");
assert.ok(cls);
const methods = ["press", "sendKey", "performCoordinateAction", "sendDebuggerCommand"].map(name => {
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(source) === name);
  assert.ok(method, name);
  return method.getText(source);
});
const code = ts.transpileModule(`class Subject { ${methods.join("\n")} }; Subject;`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
interface Command { method: string; params: Record<string, unknown> }
interface Owner {
  isDestroyed(): boolean;
  debugger: { isAttached(): boolean; attach(): void; sendCommand(method: string, params: Record<string, unknown>): Promise<unknown> };
}
interface Subject {
  ensureContents(owner?: Owner): Promise<Owner>;
  pageOperation(operation: string, args: unknown, signal: AbortSignal | undefined, owner: Owner): Promise<unknown>;
  pageState(owner: Owner): Promise<unknown>;
  /** 页面上没有弹窗，弹窗打开时的处理见 mygo-bridge-browser-live。 */
  tabOf(owner: Owner): undefined;
  untilDialog(owner: Owner, command: Promise<unknown>): Promise<unknown>;
  press(selector: string | undefined, key: string, signal?: AbortSignal): Promise<unknown>;
  performCoordinateAction(action: { action: "keypress"; key: string; modifiers: string[] },
    signal: AbortSignal | undefined, onAction: ((owner: Owner) => void) | undefined, owner: Owner): Promise<unknown>;
}
const SubjectClass = vm.runInNewContext(code, { browserEditingCommands, describeBrowserKey, isBrowserClipboardChord, parseBrowserChord, BrowserInputNotDispatchedError: Error,
  z: new Proxy({}, { get() { throw new Error("Non-key coordinate branches are outside this fixture."); } })
}) as new () => Subject;

function fixture(onCommand?: (command: Command) => void) {
  const commands: Command[] = [], operations: string[] = [];
  const owner: Owner = {
    isDestroyed: () => false,
    debugger: {
      isAttached: () => true,
      attach() { assert.fail("No native debugger attachment."); },
      async sendCommand(method, params) {
        const command = { method, params }; commands.push(command); onCommand?.(command); return {};
      }
    }
  };
  const subject = new SubjectClass();
  subject.ensureContents = async requested => { assert.ok(requested === undefined || requested === owner); return owner; };
  subject.pageOperation = async (operation, _args, _signal, requested) => { assert.equal(requested, owner); operations.push(operation); };
  subject.pageState = async requested => { assert.equal(requested, owner); return { url: "about:blank", title: "Fixture" }; };
  subject.tabOf = () => undefined;
  subject.untilDialog = async (_owner, command) => await command;
  return { subject, owner, commands, operations };
}

for (const [key, vk, domCode] of keys) test(`BrowserPress uses matching key identity through release: ${JSON.stringify(key)}`, async () => {
  for (const selector of [undefined, "#field"]) {
    const f = fixture(); await f.subject.press(selector, key);
    assert.deepEqual(f.operations, selector ? ["reveal", "wait", "press"] : []);
    assert.equal(f.commands.length, 2);
    for (const [index, command] of f.commands.entries()) {
      assert.equal(command.method, "Input.dispatchKeyEvent");
      assert.deepEqual(JSON.parse(JSON.stringify(command.params)), { type: index === 0 ? "keyDown" : "keyUp",
        key, windowsVirtualKeyCode: vk, code: domCode, modifiers: 0,
        ...(index === 0 && (key === "Enter" || key === " ") ? { text: key === "Enter" ? "\r" : " " } : {}) });
    }
  }
});

for (const [key, modifiers, bits, vk, domCode] of [
  ["b", ["Control"], 2, 66, "KeyB"], ["A", ["Meta"], 4, 65, "KeyA"],
  ["ArrowLeft", ["Shift"], 8, 37, "ArrowLeft"], ["Backspace", ["Alt", "Shift"], 9, 8, "Backspace"],
  ["Enter", [], 0, 13, "Enter"], ["Enter", ["Shift"], 8, 13, "Enter"],
  ["b", ["Control", "Control"], 2, 66, "KeyB"], ["x", ["Alt", "Control", "Meta", "Shift"], 15, 88, "KeyX"]
] as const) test(`CUA preserves modifiers: ${key} ${modifiers.join("+")}`, async () => {
  const f = fixture(); const observed: Owner[] = [];
  await f.subject.performCoordinateAction({ action: "keypress", key, modifiers: [...modifiers] }, undefined, owner => observed.push(owner), f.owner);
  assert.equal(f.commands.length, 2); assert.deepEqual(observed, [f.owner]);
  for (const [index, { params }] of f.commands.entries()) {
    assert.equal(params.type, index === 0 ? "keyDown" : "keyUp");
    assert.equal(params.key, key); assert.equal(params.modifiers, bits);
    assert.equal(params.windowsVirtualKeyCode, vk); assert.equal(params.code, domCode);
    assert.equal(params.text, index === 0 && key === "Enter" ? "\r" : undefined, "Shift 不影响按键输入文字");
    if (index === 1) assert.equal(params.commands, undefined);
    assert.equal(Object.hasOwn(params, "nativeVirtualKeyCode"), false);
  }
});

test("service printable and unknown fallback remain unchanged", async () => {
  for (const key of ["x", "中", "K", "😀", "CustomKey"]) {
    const f = fixture(); await f.subject.press(undefined, key);
    assert.equal(f.commands[0]!.params.text, key.length === 1 ? key : undefined);
    assert.equal(f.commands[1]!.params.text, undefined);
    if (key !== "x") assert.equal(f.commands[0]!.params.windowsVirtualKeyCode, undefined);
  }
});

for (const route of ["press", "cua"] as const) test(`${route} preserves release after an in-flight abort`, async () => {
  const controller = new AbortController();
  const f = fixture(({ params }) => { if (params.type === "keyDown") controller.abort(); });
  if (route === "press") await f.subject.press(undefined, "Enter", controller.signal);
  else await f.subject.performCoordinateAction({ action: "keypress", key: "Enter", modifiers: [] }, controller.signal, undefined, f.owner);
  assert.deepEqual(f.commands.map(x => x.params.type), ["keyDown", "keyUp"]);
  assert.equal(f.commands[1]!.params.windowsVirtualKeyCode, 13);
});

for (const route of ["press", "cua"] as const) test(`${route} keeps release retry and original error`, async () => {
  const expected = new Error("inert release failure");
  let releases = 0;
  const f = fixture(({ params }) => { if (params.type === "keyUp" && ++releases === 1) throw expected; });
  await assert.rejects(route === "press" ? f.subject.press(undefined, "Backspace")
    : f.subject.performCoordinateAction({ action: "keypress", key: "Backspace", modifiers: ["Control"] }, undefined, undefined, f.owner),
  error => error === expected);
  assert.deepEqual(f.commands.map(x => x.params.type), ["keyDown", "keyUp", "keyUp"]);
  assert.deepEqual(f.commands[1]!.params, f.commands[2]!.params);
});

test("修饰键可以写在按键名前面，写错的组合键直接报错", async () => {
  for (const [chord, key, modifiers] of [["Shift+Tab", "Tab", 8], ["Meta+A", "A", 4], ["Control+Shift+z", "z", 10], ["Shift+a", "A", 8], ["Shift+/", "?", 8], ["Control+Shift+/", "/", 10], ["Control+Space", " ", 2], ["+", "+", 0], ["Control++", "+", 2], ["Enter", "Enter", 0]] as const) {
    assert.deepEqual(parseBrowserChord(chord), { key, modifiers }, chord);
  }
  assert.deepEqual(parseBrowserChord("Shift+ArrowLeft", ["Alt"]), { key: "ArrowLeft", modifiers: 9 });
  const f = fixture();
  await f.subject.press(undefined, "Shift+Tab");
  assert.deepEqual(f.commands.map(({ params }) => [params.type, params.key, params.modifiers]), [["keyDown", "Tab", 8], ["keyUp", "Tab", 8]]);
  for (const chord of ["Ctrl+A", "Shift+"]) await assert.rejects(f.subject.press(undefined, chord), /不认识的组合键/u);
  assert.equal(f.commands.length, 2, "没有发送按键");
});

test("macOS 的组合键带上编辑命令，其他平台交给网页引擎", () => {
  assert.deepEqual([primaryBrowserModifier("darwin"), primaryBrowserModifier("win32")], [4, 2]);
  for (const [key, modifiers, command] of [["a", 4, "selectAll"], ["A", 4, "selectAll"], ["z", 12, "redo"], ["ArrowLeft", 4, "moveToLeftEndOfLine"], ["Backspace", 1, "deleteWordBackward"], ["e", 2, "moveToEndOfParagraph"]] as const) {
    assert.deepEqual(browserEditingCommands(key, modifiers, "darwin"), [command]);
    assert.equal(browserEditingCommands(key, modifiers, "win32"), undefined);
  }
  assert.equal(browserEditingCommands("a", 0, "darwin"), undefined);
});

test("Agent 不能用快捷键读写系统剪贴板", async () => {
  for (const [platform, chords, allowed] of [
    ["darwin", [["c", 4], ["X", 4], ["v", 4], ["v", 12], ["v", 13]], [["c", 2], ["v", 0], ["x", 12], ["Insert", 8]]],
    ["win32", [["c", 2], ["x", 2], ["v", 2], ["V", 10], ["Insert", 2], ["Insert", 8], ["Delete", 8]], [["c", 4], ["x", 10], ["Delete", 0], ["Insert", 0]]]
  ] as const) {
    for (const [key, modifiers] of chords) assert.equal(isBrowserClipboardChord(key, modifiers, platform), true, `${platform} ${modifiers}+${key}`);
    for (const [key, modifiers] of allowed) assert.equal(isBrowserClipboardChord(key, modifiers, platform), false, `${platform} ${modifiers}+${key}`);
  }
  const f = fixture(), name = primaryBrowserModifier() === 4 ? "Meta" : "Control";
  await assert.rejects(f.subject.press(undefined, `${name}+v`), /剪贴板/u);
  await assert.rejects(f.subject.performCoordinateAction({ action: "keypress", key: "c", modifiers: [name] }, undefined, undefined, f.owner), /剪贴板/u);
  assert.equal(f.commands.length, 0);
});

test("already aborted press still dispatches no key", async () => {
  const controller = new AbortController(); controller.abort();
  const f = fixture(); await assert.rejects(f.subject.press(undefined, "Enter", controller.signal));
  assert.equal(f.commands.length, 0);
});
