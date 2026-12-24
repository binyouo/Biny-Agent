import assert from "node:assert/strict";
import { access, constants, cp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { BridgeClient, createSandbox } from "./fixtures/mygo-bridge-client.mjs";

const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
test("隔离档案通过打包的桥接服务记录模拟前台事件、截图和 OCR，关闭后停止", {
  skip: process.platform !== "darwin" || !runtime, timeout: 45_000
}, async () => {
  const sandbox = createSandbox();
  const root = path.join(sandbox.root, "runtime");
  const native = path.join(root, "out/native");
  let client: BridgeClient | undefined;
  try {
    // 只替换临时副本的系统输入及截图来源，不读取用户屏幕或监听真实输入。
    for (const name of ["activity-input-monitor", "activity-ocr", "focused-window-probe", "computer-use.app/Contents/MacOS/computer-use"]) {
      await access(path.join(runtime!, "out/native", name), constants.X_OK);
    }
    await mkdir(native, { recursive: true });
    await cp(path.join(runtime!, "dist"), path.join(root, "dist"), { recursive: true });
    for (const name of ["node_modules", "package.json"]) await symlink(path.join(runtime!, name), path.join(root, name));
    const write = async (name: string, code: string) => writeFile(path.join(native, name), `#!${process.execPath}\n${code}`, { mode: 0o700 });
    await write("activity-input-monitor", `
import { createInterface } from "node:readline";
const permissions = {screenRecordingGranted:true, accessibilityGranted:false};
if (process.argv.includes("--permissions")) { console.log(JSON.stringify(permissions)); process.exit(0); }
createInterface({input:process.stdin}).on("line", line => {
  const command = JSON.parse(line);
  if (command.type === "stop") process.exit(0);
  if (command.type !== "start") return;
  console.log(JSON.stringify({type:"status",status:"running",...permissions}));
  console.log(JSON.stringify({type:"event",eventType:"app_focus",occurredAt:new Date().toISOString(),bundleId:"example.history",application:"Fixture"}));
});`);
    const frame = path.join(root, "frame.jpg");
    await sharp({ create: { width: 320, height: 180, channels: 3, background: "#ebebeb" } }).jpeg().toFile(frame);
    await write("computer-use", `
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { copyFileSync } from "node:fs";
createServer(socket => createInterface({input:socket}).on("line", line => {
  const {id,cmd,args} = JSON.parse(line);
  if (cmd !== "shot_display") throw new Error(cmd);
  copyFileSync(${JSON.stringify(frame)}, args.out);
  socket.write(JSON.stringify({id,ok:true,data:{}})+"\\n");
})).listen(process.argv[process.argv.indexOf("--socket")+1], () => console.log("ready"));`);
    await write("activity-ocr", 'console.log("mygoactivityfixture");');
    const bridge = new BridgeClient(path.join(root, "dist/desktop/bridge/main.js"), sandbox, { node: path.join(runtime!, "bin/node") });
    client = bridge;
    await bridge.call("hello", { protocol: 2 });
    assert.equal((await bridge.desktop("activitySnapshot")).state, "paused");
    assert.deepEqual(await bridge.desktop("activityPermissions"), {
      platform: "darwin", screenRecording: "granted", accessibility: false, openSettingsCapable: true
    });
    const settings = await bridge.desktop("activitySettings");
    const enabled = await bridge.desktop("activityUpdateSettings", {
      enabled: true, ocrEveryNFrames: 1, browserPollIntervalMs: 0, visualPollMs: 0
    }, settings.configRevision);
    await bridge.until(() => bridge.events.some(event => event.method === "activityEvent" && event.payload.currentApplication === "Fixture"), "前台应用");
    for (const end = Date.now() + 15_000; ; ) {
      const results = await bridge.desktop("activitySearch", "mygoactivityfixture", 10);
      if (results.length > 0) {
        const { sessionId, snapshotId } = results[0];
        assert.ok(sessionId);
        const detail = await bridge.desktop("activitySessionDetail", sessionId);
        assert.equal(detail.id, sessionId);
        assert.ok(detail.events.length > 0);
        assert.ok(detail.events.every((event: Record<string, unknown>) => !("snapshotPath" in event)));
        const shot = detail.snapshots[0];
        assert.equal(shot.sessionId, sessionId);
        if (snapshotId) assert.equal(shot.id, snapshotId);
        const preview = await bridge.desktop("activitySnapshotPreview", shot.id);
        const prefix = "data:image/jpeg;base64,";
        assert.ok(preview.startsWith(prefix));
        const image = await sharp(Buffer.from(preview.slice(prefix.length), "base64")).metadata();
        assert.deepEqual([image.format, image.width, image.height], ["jpeg", 320, 180]);
        break;
      }
      assert.ok(Date.now() < end, "未检索到截图 OCR 结果");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await bridge.desktop("activitySessionDetail", "missing-session"), undefined);
    assert.equal(await bridge.desktop("activitySnapshotPreview", "missing-shot"), undefined);
    await assert.rejects(bridge.desktop("activitySnapshotPreview", "../frame.jpg"));
    const note = await bridge.desktop("dailyMemoryNote", "today");
    assert.match(note.dateKey, /^\d{4}-\d{2}-\d{2}$/u);
    assert.ok(!note.content);
    const snapshot = await bridge.desktop("activitySnapshot");
    assert.equal(snapshot.state, "running");
    assert.equal(snapshot.fallbackCaptures, 1);
    assert.ok(snapshot.storageBytes > 0);
    await bridge.desktop("activityUpdateSettings", { enabled: false }, enabled.configRevision);
    assert.equal((await bridge.desktop("activitySnapshot")).state, "paused");
  } finally {
    await client?.close();
    await rm(sandbox.root, { recursive: true, force: true });
  }
});
