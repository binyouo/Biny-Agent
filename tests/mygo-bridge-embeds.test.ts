import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TimelineTool } from "../src/desktop/renderer/src/sessionTimeline.js";
import { activityOf } from "../src/desktop/bridge/activityRows.js";
import { widgetContent, patternPreview, remoteScreenDocument, widgetPreview } from "../src/desktop/bridge/embeds.js";

const html = '<button onclick="this.textContent=42">demo</button><script>document.querySelector("button").textContent="ready";parent.postMessage({type:"test-drawn",untrusted:typeof window.mygo==="undefined" && typeof window.biny==="undefined"},"*")</script>';
const result = { kind: "widget", title: "交互卡片", html };
const tool: TimelineTool = { id: "w", tool: "WidgetRenderer", args: { title: "草稿", html }, updates: [], status: "success", result };

test("只有完整成功的 WidgetRenderer 结果允许交互", () => {
  assert.equal(widgetContent({ ...tool, tool: "Bash" }), undefined);
  assert.equal(widgetContent(tool)?.executable, true);
  for (const status of ["waiting", "running", "failed", "denied", "aborted"] as const) {
    assert.equal(widgetContent({ ...tool, status })?.executable, false);
  }
  for (const partial of [{ truncated: true }, { html: "" }, { title: "" }, { kind: "other" }]) {
    assert.equal(widgetContent({ ...tool, result: { ...result, ...partial } })?.executable, false);
  }
});

test("等长修改也刷新卡片、内部调用和思考详情", () => {
  const revision = (...tools: TimelineTool[]) => activityOf(
    tools.map(tool => ({ kind: "tool", id: tool.id, tool })), { running: false, interactive: true }
  ).phases[0]?.tools?.[0]?.revision;
  const changed = { ...tool, result: { ...result, html: html.replace("demo", "test") } };
  assert.equal(revision(tool), revision(structuredClone(tool)));
  assert.notEqual(revision(tool), revision(changed));
  const script: TimelineTool = { id: "e", tool: "exec", updates: [], status: "running" };
  const child: TimelineTool = { id: "e:nested:1", tool: "Read", result: "a", updates: [], status: "success" };
  assert.notEqual(revision(script, child), revision(script, { ...child, result: "b" }));
  const reasoning = (content: string) => activityOf([{ kind: "reasoning", id: "r", completed: true, content }], { running: false, interactive: true });
  assert.notEqual(reasoning("第一步").phases[0]?.revision, reasoning("第二步").phases[0]?.revision);
});

test("步骤没有变化时沿用算好的过程行，换了步骤或状态就重算", () => {
  const steps = [tool, { ...tool, id: "w2" }].map(item => ({ kind: "tool" as const, id: item.id, tool: item }));
  const options = { running: true, interactive: true };
  const first = activityOf(steps, options);
  assert.equal(activityOf([...steps], { ...options }), first);
  const failed = activityOf([steps[0]!, { ...steps[1]!, tool: { ...steps[1]!.tool, status: "error" } }], options);
  assert.notEqual(failed, first);
  assert.equal(failed.phases[0]?.tools?.[1]?.status, "error");
  assert.equal(failed.phases[0]?.tools?.[0], first.phases[0]?.tools?.[0]);
  assert.equal(activityOf(steps, { ...options, running: false }).running, false);
});

test("真实沙盒隔离交互卡片、未完成预览及音乐播放器", { skip: process.platform !== "darwin", timeout: 180_000 }, async () => {
  const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
  const engines: { widgetPreview: typeof widgetPreview; patternPreview: typeof patternPreview; remoteScreenDocument: typeof remoteScreenDocument } = runtime
    ? await import(pathToFileURL(path.resolve(runtime, "dist/desktop/bridge/embeds.js")).href)
    : { widgetPreview, patternPreview, remoteScreenDocument };
  const root = mkdtempSync(path.join(tmpdir(), "mygo-embed-"));
  try {
    const card = JSON.parse(readFileSync(new URL("./fixtures/mygo-ui/widget.json", import.meta.url), "utf8"));
    const examples = {
      card: await engines.widgetPreview({ ...tool, result: card }, false),
      interactive: await engines.widgetPreview(tool, false),
      incomplete: await engines.widgetPreview({ ...tool, status: "failed" }, true),
      music: await engines.patternPreview('note("c3 e3 g3")', true)
    };
    for (const [name, value] of Object.entries(examples)) {
      assert.ok(value?.document.includes('sandbox="allow-scripts"'));
      writeFileSync(path.join(root, name + ".html"), value.document);
    }
    // 画面区脚本只在打包时生成。
    if (runtime) writeFileSync(path.join(root, "remote-screen.html"), await engines.remoteScreenDocument());
    execFileSync(createRequire(import.meta.url)("electron"), [
      fileURLToPath(new URL("./fixtures/mygo-ui/embeds.cjs", import.meta.url)), root
    ], { env: { HOME: root, PATH: process.env.PATH }, stdio: "inherit", timeout: 45_000 });
    if (runtime && process.env.BINY_MYGO_TEST_UI === "1") {
      execFileSync("go", ["test", "-mod=readonly", "-count=1", "-run", "^(TestNative(EmbeddedFrames|RemoteScreen|WindowCapture|SettingsWindow)|TestFindEmailsInText)$", ".", "./internal/app"], {
        cwd: fileURLToPath(new URL("../native/mygo-desktop/", import.meta.url)),
        env: { ...process.env, BINY_MYGO_EMBED_ROOT: root, BINY_MYGO_TEXT_READER: path.resolve(runtime, "out/native/activity-ocr") }, stdio: "inherit", timeout: 120_000
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
