/**
 * Code Mode 脚本在 Bun 进程里的运行程序，启动时写入该次运行的临时目录。
 * 只依赖 Bun 自带模块。通过标准输入输出与宿主逐行交换 JSON，脚本本身接触不到这条通道。
 *
 * 分两层：外层持有 Bun 的能力（标准输入输出、转译器、计时器）；脚本运行在独立的 vm 上下文中，
 * 只能拿到下方 bootstrap 定义的函数。两层之间只传字符串和数字：一旦把外层对象交给脚本，
 * 脚本就能顺着它的 constructor 取回外层的 Function，进而拿到 process。
 */

/** 脚本上下文的初始化代码。host 的每个函数只收发基本类型，并在这里包一层，避免外层抛出的错误对象传给脚本。 */
const bootstrapSource = String.raw`(host => {
  "use strict";
  const { parse, stringify } = JSON;
  const { keys, defineProperty, getPrototypeOf, freeze } = Object;
  const NativePromise = Promise, NativeError = Error, NativeMap = Map, NativeSet = Set, NativeDate = Date;
  const toText = String;
  const calls = new NativeMap();
  const timers = new NativeMap();
  const take = NativeMap.prototype.get.call.bind(NativeMap.prototype.get);
  const put = NativeMap.prototype.set.call.bind(NativeMap.prototype.set);
  const drop = NativeMap.prototype.delete.call.bind(NativeMap.prototype.delete);
  let sequence = 0, unawaited = 0;
  const enter = (name, a, b) => {
    let value;
    try { value = host[name](a, b); } catch { throw new NativeError("Code Mode runtime call failed"); }
    return value;
  };

  // 调用栈对象来自外层，不能交给脚本处理。
  defineProperty(NativeError, "prepareStackTrace", { value: undefined, writable: false, configurable: false });
  for (const name of ["ShadowRealm", "WebAssembly", "SharedArrayBuffer", "Atomics", "console"]) delete globalThis[name];

  // await 与 Promise.all 都会调用子类实例的 then，由此判断脚本有没有等待这次调用。
  class ToolPromise extends NativePromise {
    static get [Symbol.species]() { return NativePromise; }
    #observed = false;
    then(resolve, reject) {
      if (!this.#observed) { this.#observed = true; unawaited--; }
      return super.then(resolve, reject);
    }
  }
  const call = (method, args) => {
    const text = stringify(args);
    if (enter("size", text) > enter("inputLimit")) throw new NativeError("Tool input exceeds the " + enter("inputLimit") + " byte size limit.");
    const id = ++sequence;
    unawaited++;
    return new ToolPromise((resolve, reject) => {
      put(calls, id, { resolve, reject });
      enter("call", id, '{"type":"call","id":' + id + ',"method":' + stringify(method) + ',"args":' + text + "}");
    });
  };

  const format = (value, depth, seen) => {
    if (typeof value === "string") return depth ? stringify(value) : value;
    if (typeof value === "bigint") return value + "n";
    if (typeof value === "function") return "[Function" + (value.name ? ": " + toText(value.name) : "") + "]";
    if (typeof value !== "object" || value === null) return toText(value);
    if (value instanceof NativeError) return toText(value);
    if (value instanceof NativeDate) return isNaN(value) ? "Invalid Date" : value.toISOString();
    if (value instanceof RegExp) return toText(value);
    if (seen.includes(value)) return "[Circular]";
    if (depth > 4) return Array.isArray(value) ? "[Array]" : "[Object]";
    const inner = [...seen, value];
    const list = items => {
      const shown = [];
      for (const item of items) {
        if (shown.length === 1000) { shown.push("..."); break; }
        shown.push(item);
      }
      return shown.join(", ");
    };
    const wrap = (open, body, close) => body ? open + " " + body + " " + close : open + close;
    if (Array.isArray(value) || ArrayBuffer.isView(value) && !(value instanceof DataView)) return wrap("[", list(Array.from(value, item => format(item, depth + 1, inner))), "]");
    if (value instanceof NativeMap) return "Map(" + value.size + ") " + wrap("{", list([...value].map(([key, item]) => format(key, depth + 1, inner) + " => " + format(item, depth + 1, inner))), "}");
    if (value instanceof NativeSet) return "Set(" + value.size + ") " + wrap("{", list([...value].map(item => format(item, depth + 1, inner))), "}");
    if (value instanceof NativePromise) return "Promise {}";
    return wrap("{", list(keys(value).map(key => (/^[\w$]+$/.test(key) ? key : stringify(key)) + ": " + format(value[key], depth + 1, inner))), "}");
  };
  const print = (...values) => {
    let rest = values, text = "";
    if (typeof values[0] === "string" && values.length > 1 && /%[sdifjoO%]/.test(values[0])) {
      let index = 1;
      text = values[0].replace(/%([sdifjoO%])/g, (match, kind) => {
        if (kind === "%") return "%";
        if (index >= values.length) return match;
        const value = values[index++];
        if (kind === "d") return toText(Number(value));
        if (kind === "i") return toText(parseInt(value, 10));
        if (kind === "f") return toText(parseFloat(value));
        if (kind === "j") return toText(stringify(value));
        return format(value, 0, []);
      });
      rest = values.slice(index);
      if (rest.length) text += " ";
    }
    enter("print", (text + rest.map(value => format(value, 0, [])).join(" ") + "\n").toWellFormed());
  };
  const describe = error => {
    try {
      if (error !== null && typeof error === "object" && typeof error.message === "string" && error.message) {
        return error.message;
      }
      return typeof error === "string" ? error : error instanceof NativeError ? toText(error) : format(error, 0, []);
    } catch { return "Script failed with an unreadable error"; }
  };

  // 辅助函数通过 define 成为脚本的全局变量；脚本里用 const 声明同名变量不会冲突。
  const define = (name, value) => defineProperty(globalThis, name, { value, writable: true, configurable: true });
  define("console", freeze({ log: print, info: print, warn: print, error: print, debug: print }));
  const tools = new Proxy(Object.create(null), {
    // 返回 Promise 时引擎会读取 then，不能把它当成工具。
    get: (_target, name) => typeof name === "symbol" || name === "then" ? undefined : args => call("invoke", { name, args })
  });
  define("tools", tools);
  define("searchTools", (query, options = {}) => call("search", { ...options, query }));
  define("describeTool", name => call("describeTool", { name }));
  define("describeNamespace", name => call("describeNamespace", { name }));
  define("sh", async (command, options = {}) => {
    if (typeof command !== "string" || !command) throw new NativeError("sh requires a command string");
    if (keys(options).some(key => !["cwd", "timeoutMs"].includes(key))) throw new NativeError("sh supports cwd and timeoutMs only");
    const result = await call("invoke", { name: "Bash", args: { ...options, command } });
    if (result.exitCode !== 0) throw new NativeError("Shell exited with " + result.exitCode + ": " + toText(result.stderr || result.stdout || "").slice(0, 2000));
    return result.stdout;
  });
  define("fetch", async (url, options = {}) => {
    if (options.method && options.method !== "GET" || keys(options).some(key => key !== "method")) throw new NativeError("fetch supports GET only; use sh with curl for other HTTP requests under Shell permissions");
    const result = await call("invoke", { name: "WebFetch", args: { url: toText(url), raw: true, length: 200000 } });
    if (result.hasMore || result.truncatedAtByteLimit) throw new NativeError("Response exceeds fetch limit; use tools.WebFetch with offset/length to page the response");
    return { ok: result.status >= 200 && result.status < 300, status: result.status, url: result.finalUrl, text: async () => result.content, json: async () => parse(result.content) };
  });
  define("setTimeout", (callback, delay = 0, ...args) => {
    if (typeof callback !== "function") throw new TypeError("setTimeout requires a function");
    const id = ++sequence;
    put(timers, id, () => callback(...args));
    enter("timer", id, Number(delay) || 0);
    return id;
  });
  define("clearTimeout", id => { drop(timers, id); });

  const finish = line => enter("finish", line);
  return freeze({
    importError: () => new NativeError("Module imports are unavailable in Code Mode. Use the provided tools instead."),
    unawaited: () => unawaited,
    settle: (id, ok, text) => {
      const pending = take(calls, id);
      if (!pending) return;
      drop(calls, id);
      if (ok) pending.resolve(text === undefined ? undefined : parse(text));
      else pending.reject(new NativeError(text));
    },
    fire: id => {
      const callback = take(timers, id);
      drop(timers, id);
      // 与 Bun 直接运行脚本时一样，计时器里未捕获的错误会结束脚本。
      if (callback) try { callback(); } catch (error) { finish(stringify({ type: "fail", error: describe(error) })); }
    },
    run: main => {
      new NativePromise(resolve => resolve(main())).then(value => {
        const text = stringify(value) ?? "null";
        if (enter("size", text) > enter("resultLimit")) throw new NativeError("Script result exceeds the " + enter("resultLimit") + " byte size limit.");
        finish('{"type":"done","value":' + text + "}");
      }).then(undefined, error => finish(stringify({ type: "fail", error: describe(error) })));
    }
  });
})`;

/** 独立线程：主线程被死循环占住时仍能检查内存，并在宿主退出后结束进程。 */
const guardSource = String.raw`
import { writeSync } from "node:fs";
const parent = process.ppid;
const stop = reason => { try { writeSync(2, reason + "\n"); } catch {} process.kill(process.pid, "SIGKILL"); };
onmessage = ({ data }) => {
  const deadline = performance.now() + data.lifetimeMs;
  setInterval(() => {
    if (process.memoryUsage.rss() > data.rssLimit) stop(data.memoryMarker);
    if (process.ppid !== parent || performance.now() > deadline) stop("orphaned");
  }, 25);
  postMessage("ready");
};`;

export const codeModeMemoryMarker = "biny-code-mode-memory-limit";

export const codeModeGuestSource = String.raw`import vm from "node:vm";
import { writeSync } from "node:fs";
const bootstrapSource = ${JSON.stringify(bootstrapSource)};
const guardSource = ${JSON.stringify(guardSource)};
const memoryMarker = ${JSON.stringify(codeModeMemoryMarker)};

const send = line => {
  let bytes = Buffer.from(line + "\n");
  while (bytes.length) {
    try { bytes = bytes.subarray(writeSync(1, bytes)); }
    catch (error) { if (error.code !== "EAGAIN") process.exit(1); }
  }
};
let guest, limits, finished = false, inFlight = 0, flushing = false, consoleBytes = 0, consoleClosed = false, baseline;
const waiting = [];
const cpuMs = () => { const usage = process.cpuUsage(baseline); return (usage.user + usage.system) / 1000; };

// 等脚本这一轮代码跑完再派发：没有 await 就返回的脚本不会触发任何工具。
const flush = () => {
  flushing = false;
  while (!finished && waiting.length && inFlight < limits.maxInFlight) { inFlight++; send(waiting.shift()); }
};
const schedule = () => { if (!flushing) { flushing = true; setImmediate(flush); } };
const host = Object.freeze({
  size: text => Buffer.byteLength(text),
  inputLimit: () => limits.maxToolInputBytes,
  resultLimit: () => limits.maxResultBytes,
  call: (_id, line) => { waiting.push(line); schedule(); },
  timer: (id, delay) => { setTimeout(() => { if (!finished) guest.fire(id); }, delay); },
  print: text => {
    if (consoleClosed || finished) return;
    let bytes = Buffer.from(text);
    const left = limits.maxConsoleOutputBytes - consoleBytes;
    if (bytes.length > left) {
      consoleClosed = true;
      let end = left;
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      bytes = bytes.subarray(0, end);
    }
    consoleBytes += bytes.length;
    send(JSON.stringify({ type: "console", text: bytes.toString(), truncated: consoleClosed }));
  },
  finish: line => {
    if (finished) return;
    finished = true;
    const abandoned = waiting.length + inFlight || guest.unawaited();
    send(abandoned && line.startsWith('{"type":"done"') ? '{"type":"fail","error":"Script returned with an unawaited tool call. Await every tool call before returning; do not replay this cell."}' : line);
  }
});

function reject(error) {
  const detail = error?.errors?.map?.(item => item.message).join("\n") || error?.message || String(error);
  send(JSON.stringify({ type: "fail", error: "Syntax error: " + detail }));
}

function start(message) {
  limits = message.limits;
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  guest = vm.runInContext(bootstrapSource, context)(host);
  // 即使有外层对象漏进脚本，也不能再用它的 constructor 编译代码。
  for (const sample of [() => {}, async () => {}, function* () {}, async function* () {}]) {
    Object.defineProperty(Object.getPrototypeOf(sample), "constructor", { value: undefined, writable: false, configurable: false });
  }
  // Bun 在运行时才报告语法错误；这里得到的只是一个还没有调用的函数。
  const compile = source => new vm.Script(source, { filename: "script", importModuleDynamically: () => { throw guest.importError(); } }).runInContext(context);
  const plain = () => compile("(async () => {\n" + message.code + "\n})");
  const typed = () => compile("(" + new Bun.Transpiler({ loader: "ts", target: "bun", deadCodeElimination: false, inline: false })
    .transformSync("export default async () => {\n" + message.code + "\n}").replace(/^(?:var \{require\}=import\.meta;)?export default /u, "").replace(/;\s*$/u, "") + ")");
  let main;
  try {
    // 没有指明语言时先按 JavaScript 原样解析，解析不了再编译：转译器会改写 typeof require 之类的表达式。
    if (message.language === "auto") try { main = plain(); } catch {}
    main ??= message.language === "javascript" ? plain() : typed();
  } catch (error) { return reject(error); }
  baseline = process.cpuUsage();
  send('{"type":"started"}');
  // 脚本改写内置原型可能让 run 直接抛错，此时也要给宿主一个结果。
  try { guest.run(main); } catch { host.finish('{"type":"fail","error":"Script broke its own runtime by changing built-in objects."}'); }
}

process.on("unhandledRejection", () => {});
process.on("uncaughtException", () => {});
const receive = line => {
  const message = JSON.parse(line);
  if (message.type === "start") {
    const guard = new Worker(URL.createObjectURL(new Blob([guardSource], { type: "text/javascript" })));
    guard.onmessage = () => start(message);
    guard.onerror = () => process.exit(1);
    guard.postMessage({ rssLimit: process.memoryUsage.rss() + message.limits.memoryLimitBytes, lifetimeMs: message.limits.lifetimeMs, memoryMarker });
  } else if (message.type === "ping") send(JSON.stringify({ type: "pong", cpuMs: baseline ? cpuMs() : 0 }));
  else if (message.type === "result") {
    inFlight--;
    if (!finished) guest.settle(message.id, message.ok, message.text);
    schedule();
  }
};
let buffered = [];
process.stdin.on("data", chunk => {
  let begin = 0;
  for (let end; (end = chunk.indexOf(10, begin)) !== -1; begin = end + 1) {
    buffered.push(chunk.subarray(begin, end));
    const line = Buffer.concat(buffered).toString();
    buffered = [];
    receive(line);
  }
  if (begin < chunk.length) buffered.push(chunk.subarray(begin));
});
process.stdin.on("end", () => process.exit(0));
`;
