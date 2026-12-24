import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createServer } from "node:http";
import { test } from "node:test";
import { DesktopTerminalManager } from "../src/desktop/electron/main/DesktopTerminalManager.js";
test("重复启动开发服务器复用同一终端，不重复写入命令；停止后可重新启动", async () => {
  const writes: string[] = []; let created = 0; let killed = 0; let onSpawn: (() => void) | undefined;
  let dataHandler: ((data: string) => void) | undefined; let exitHandler: ((event: { exitCode: number }) => void) | undefined;
  const fake = { spawn: () => { created++; onSpawn?.(); return { resize() {}, onData(handler: (data: string) => void) { dataHandler = handler; }, onExit(handler: (event: { exitCode: number }) => void) { exitHandler = handler; }, write(value: string) { writes.push(value); }, kill() { killed++; } }; } };
  Object.assign(globalThis, { __previewPty: fake });
  const hook = registerHooks({ load(url, context, next) { return /\/node-pty\/lib\/index\.js$/.test(url) ? { format: "module", source: "export const spawn = (...args) => globalThis.__previewPty.spawn(...args);", shortCircuit: true } : next(url, context); } });
  const manager = new DesktopTerminalManager(() => {});
  const server = createServer((_request, response) => response.writeHead(200).end("ok"));
  try {
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const [a, b] = await Promise.all([manager.startPreview("p", "/tmp", "npm run dev"), manager.startPreview("p", "/tmp", "npm run dev")]);
    assert.equal(a.terminalId, b.terminalId); assert.equal(created, 1);
    assert.deepEqual(writes, ["npm run dev; exit\r"]);
    assert.deepEqual(manager.previewStatus("p"), { kind: "starting", terminalId: a.terminalId, message: undefined });
    dataHandler?.(`Local: http://localhost:${address.port}/\r\n`);
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("preview never became ready")), 2_000);
      const check = (): void => { if (manager.previewStatus("p").kind === "running") { clearTimeout(timeout); resolve(); } else setTimeout(check, 20); };
      check();
    });
    assert.deepEqual(manager.previewStatus("p"), { kind: "running", terminalId: a.terminalId, url: `http://localhost:${address.port}/` });
    await manager.startPreview("p", "/tmp", "npm run dev"); assert.equal(writes.length, 1);
    manager.dispose(a.terminalId);
    const restarted = await manager.startPreview("p", "/tmp", "npm run dev"); assert.equal(created, 2);
    dataHandler?.("missing dependency\r\n"); exitHandler?.({ exitCode: 1 });
    assert.match(manager.previewFailure("p") ?? "", /missing dependency/);
    assert.match(manager.previewStatus("p").kind, /failed/);
    await assert.rejects(manager.create("p", "/tmp", 80, 24, "preview", restarted.terminalId), /终端进程已退出/u);
    assert.equal(manager.list("p").length, 0, "选择已退出的终端不能重启 shell");
    await manager.startPreview("p", "/tmp", "npm run dev");
    exitHandler?.({ exitCode: 0 });
    assert.equal(manager.previewStatus("p").kind, "failed");
    onSpawn = () => manager.disposeAll();
    await assert.rejects(manager.startPreview("q", "/tmp", "npm run dev"), /取消|关闭/);
    assert.equal(manager.list("q").length, 0);
    assert.ok(killed >= 2);
  } finally { manager.disposeAll(); server.closeAllConnections(); server.close(); hook.deregister(); Reflect.deleteProperty(globalThis, "__previewPty"); }
});

test("移除项目时一起结束它名下工作树里的终端和开发服务器", async () => {
  const running = new Set<string>();
  const fake = { spawn: (_file: string, _args: string[], options: { cwd: string }) => {
    running.add(options.cwd);
    return { resize() {}, onData() {}, onExit() {}, write() {}, kill() { running.delete(options.cwd); } };
  } };
  Object.assign(globalThis, { __previewPty: fake });
  const manager = new DesktopTerminalManager(() => {});
  try {
    await manager.create("p", "/work/p", 80, 24);
    await manager.startPreview("p:s1", "/work/p-s1", "npm run dev");
    await manager.create("p2", "/work/p2", 80, 24);
    manager.disposeCheckout("p:s1");
    assert.deepEqual([...running], ["/work/p", "/work/p2"]);
    await manager.create("p:s1", "/work/p-s1", 80, 24);
    manager.disposeCheckout("p");
    assert.deepEqual([...running], ["/work/p2"], "编号相近的另一个项目不受影响");
  } finally { manager.disposeAll(); Reflect.deleteProperty(globalThis, "__previewPty"); }
});

test("界面没读完时暂停终端，读完再继续，不会把输出全堆在内存里", async () => {
  let flowing = true; let emitData = (_data: string): void => {};
  const fake = { spawn: () => ({
    resize() {}, onExit() {}, write() {}, kill() {}, onData(handler: (data: string) => void) { emitData = handler; },
    pause() { flowing = false; }, resume() { flowing = true; }
  }) };
  Object.assign(globalThis, { __previewPty: fake });
  let release: (() => void) | undefined; let behind = false; const received: string[] = [];
  const manager = new DesktopTerminalManager((event) => {
    if (event.type === "data") received.push(event.data);
    return behind ? new Promise<void>((resolve) => { release = resolve; }) : undefined;
  });
  try {
    const { terminalId } = await manager.create("p", "/tmp", 80, 24);
    emitData("a");
    assert.equal(flowing, true, "界面跟得上时不停");
    behind = true;
    emitData("b");
    assert.equal(flowing, false);
    behind = false;
    release!();
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(flowing, true);
    emitData("c");
    assert.deepEqual(received, ["a", "b", "c"], "一段都不丢");
    assert.equal(manager.read(terminalId).sequence, 3);
  } finally { manager.disposeAll(); Reflect.deleteProperty(globalThis, "__previewPty"); }
});
