import type { Command } from "commander";
import type { RelayMethod } from "../../browser/relayProtocol.js";

interface Options { json?: boolean; tab?: string; browser?: string; [key: string]: unknown }
interface Entry {
  name: string; method: RelayMethod; description: string; args?: Array<[name: string, description: string]>;
  options?: Array<[flags: string, description: string]>;
  input?(values: string[], options: Options, rest: string[]): Record<string, unknown>;
}

const number = (value: unknown): number | undefined => value === undefined ? undefined : Number(value);
const tabNumber = (value: unknown): number | undefined => value === undefined ? undefined : Number(String(value).replace(/^t/iu, ""));

const entries: Entry[] = [
  { name: "tabs", method: "tabs", description: "list the open tabs and whose they are" },
  { name: "open", method: "open", description: "open an address in a new tab of your own", args: [["<url>", "HTTP(S) URL"]], options: [["--show", "bring the tab to the front"]], input: ([url], { show }) => ({ url, show }) },
  { name: "use", method: "select", description: "go on in another tab", args: [["<tab-id>", "tab from the list"]], input: ([tab]) => ({ tabId: tabNumber(tab) }) },
  { name: "close", method: "close", description: "close your current tab, or the one named with --tab" },
  { name: "read", method: "read", description: "read the page, with a ref on each element that can be acted on", options: [["--text", "only the readable text"], ["--interactive", "only what can be acted on"], ["--ref <ref>", "only the part under a ref"], ["--max <characters>", "longest answer"]],
    input: (_values, options) => ({ mode: options.text ? "text" : undefined, interactive: options.interactive, ref: options.ref, maxCharacters: number(options.max) }) },
  { name: "navigate", method: "navigate", description: "go to an address in your tab", args: [["<url>", "HTTP(S) URL"]], input: ([url]) => ({ url }) },
  { name: "back", method: "back", description: "go back" },
  { name: "forward", method: "forward", description: "go forward" },
  { name: "reload", method: "reload", description: "reload the page" },
  { name: "click", method: "click", description: "click an element", args: [["<ref>", "ref such as e12, or a CSS selector"]], options: [["--element <name>", "the element's name as the page shows it, used to decide on approval"], ["--double", "double click"], ["--button <button>", "left, right or middle"]], input: ([ref], { element, double, button }) => ({ ref, element, double, button }) },
  { name: "hover", method: "hover", description: "move the mouse over an element", args: [["<ref>", "ref or CSS selector"]], input: ([ref]) => ({ ref }) },
  { name: "type", method: "fill", description: "type into a field, replacing what is there", args: [["<ref>", "ref or CSS selector"], ["<text>", "text to type"]], options: [["--append", "keep the text that is there"], ["--submit", "press Enter after it"]], input: ([ref, value], { append, submit }) => ({ ref, value, append, submit }) },
  { name: "press", method: "press", description: "press a key or chord such as Control+a", args: [["<key>", "key"]], options: [["--ref <ref>", "focus this element first"]], input: ([key], { ref }) => ({ key, ref }) },
  { name: "select", method: "choose", description: "choose options of a native list", args: [["<ref>", "ref or CSS selector"], ["<values...>", "labels or values"]], input: ([ref], _options, values) => ({ ref, values }) },
  { name: "drag", method: "drag", description: "drag one element onto another", args: [["<from>", "ref or CSS selector"], ["<to>", "ref or CSS selector"]], input: ([from, to]) => ({ from, to }) },
  { name: "scroll", method: "scroll", description: "scroll the page", args: [["[direction]", "up, down, left or right"]], options: [["--ref <ref>", "scroll here, or this into view"], ["--amount <pixels>", "CSS pixels"]], input: ([direction], { ref, amount }) => ({ direction, ref, amount: number(amount) }) },
  { name: "wait", method: "wait", description: "wait for the page", options: [["--text <text>", "text to appear"], ["--text-gone <text>", "text to disappear"], ["--url <part>", "address to reach"], ["--selector <css>", "element to show"], ["--seconds <seconds>", "a fixed time"], ["--timeout <seconds>", "10 by default"]],
    input: (_values, { text, textGone, url, selector, seconds, timeout }) => ({ text, textGone, url, selector, seconds: number(seconds), timeoutSeconds: number(timeout) }) },
  { name: "screenshot", method: "screenshot", description: "save a picture of the page as PNG", args: [["<path>", "new workspace-relative file"]], options: [["--full-page", "the whole page"], ["--ref <ref>", "only this element"], ["--width <pixels>", "lay the page out at this width"]], input: ([path], { fullPage, ref, width }) => ({ path, fullPage, ref, width: number(width) }) },
  { name: "upload", method: "upload", description: "choose workspace files in a file field", args: [["<ref>", "ref or CSS selector"], ["<paths...>", "workspace-relative files"]], input: ([ref], _options, paths) => ({ ref, paths }) },
  { name: "download", method: "download", description: "save an address with the page's login", args: [["<url>", "HTTP(S) URL"], ["<path>", "new workspace-relative file"]], input: ([url, path]) => ({ url, path }) },
  { name: "eval", method: "evaluate", description: "run JavaScript in the page", args: [["<code>", "expression or function"]], options: [["--ref <ref>", "pass this element to the function"]], input: ([code], { ref }) => ({ code, ref }) },
  { name: "console", method: "console", description: "show what the page logged", options: [["--errors", "only errors"], ["--limit <count>", "how many lines"]], input: (_values, { errors, limit }) => ({ level: errors ? "errors" : undefined, limit: number(limit) }) },
  { name: "dialog", method: "dialog", description: "answer the page's dialog", args: [["<answer>", "accept or dismiss"], ["[text]", "answer to a prompt"]], input: ([answer, text]) => ({ accept: answer === "accept" ? true : answer === "dismiss" ? false : undefined, text }) }
];

export function registerBrowserCommands(program: Command): void {
  const browser = program.command("browser").description("Use the browser on this computer that has the Biny extension");
  const fail = async (error: unknown, json?: boolean): Promise<void> => {
    const [{ BrowserRelayError }, { redactSecrets }] = await Promise.all([
      import("../../browser/relayProtocol.js"),
      import("../../utils/secrets.js")
    ]);
    const code = error instanceof BrowserRelayError ? error.code : "unavailable";
    const message = error instanceof BrowserRelayError ? redactSecrets(error.message) : "浏览器连接操作失败，请检查 Desktop 服务和扩展安装目录。";
    if (json) console.log(JSON.stringify({ ok: false, code, error: message }));
    else console.error(message);
    process.exitCode = 1;
  };
  const perform = async (method: RelayMethod, args: unknown, json?: boolean): Promise<void> => {
    try {
      const { requestBrowserRelay } = await import("../../browser/relayClient.js");
      // 对话里运行的命令和这个对话的工具用同一个标签。
      const sessionId = process.env.BINY_AGENT_SESSION_ID?.trim() || "cli";
      let result: unknown;
      if (method === "screenshot" || method === "upload" || method === "download") {
        const [{ BrowserRelayError }, { transferBrowserFile, transferSchemas }] = await Promise.all([import("../../browser/relayProtocol.js"), import("../../browser/transfers.js")]);
        if (!transferSchemas[method].safeParse(args).success) throw new BrowserRelayError("invalid", "浏览器参数无效，请核对操作参数。");
        result = await transferBrowserFile(method, args, { workspaceRoot: process.cwd(), ignore: [".git", "node_modules"], deniedPaths: [".env", ".ssh/"], sessionId });
      } else result = await requestBrowserRelay(method, args, { sessionId });
      if (!json && typeof result === "object" && result !== null && "text" in result) console.log(String(result.text));
      else console.log(JSON.stringify(result, null, json ? undefined : 2));
    } catch (error) { await fail(error, json); }
  };
  browser.command("status").description("show whether the extension is connected").option("--json", "print JSON").action((options: Options) => perform("status", {}, options.json));
  for (const entry of entries) {
    const command = browser.command(entry.name).description(entry.description);
    for (const [name, description] of entry.args ?? []) command.argument(name, description);
    for (const [flags, description] of entry.options ?? []) command.option(flags, description);
    if (!["tabs", "open", "use"].includes(entry.name)) command.option("--tab <tab-id>", "work in this tab instead of your current one");
    command.option("--browser <browser-id>", "which browser, when several are connected").option("--json", "print JSON");
    command.action(async () => {
      const options = command.opts<Options>();
      const values = command.processedArgs as unknown[];
      const rest = values.find((value): value is string[] => Array.isArray(value)) ?? [];
      await perform(entry.method, defined({
        browserId: options.browser, tabId: tabNumber(options.tab), ...entry.input?.(values.filter((value): value is string => typeof value === "string"), options, rest)
      }), options.json);
    });
  }
  browser.command("setup").description("put the extension on disk and say how to add it").option("--open", "open Chrome extension manager on macOS").option("--json", "print JSON").action(async (options: { open?: boolean; json?: boolean }) => {
    try {
      const { installExtensionForRelay, openChromeExtensionManager } = await import("../../browser/extensionAssets.js");
      const { browserRelayFile } = await import("../../browser/relayClient.js");
      const extensionPath = await installExtensionForRelay(browserRelayFile());
      if (options.open) await openChromeExtensionManager();
      const instructions = "在 chrome://extensions/ 开启开发者模式，通过「加载已解压的扩展程序」加载此目录。Biny 正在运行时，扩展会自己连接，不用填写任何内容。";
      console.log(options.json ? JSON.stringify({ extensionPath, instructions }) : `${extensionPath}\n${instructions}`);
    } catch (error) { await fail(error, options.json); }
  });
}

/** 去掉没有填写的参数。 */
function defined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}
