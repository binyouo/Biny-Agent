import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultConfig } from "../src/config/schema.js";
import { globalConfigPath, projectSessionsDir } from "../src/config/paths.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import { LocalReferenceService, LocalReferenceUnavailableError } from "../src/session/localReferences.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-ref-discovery-"));
const workspace = path.join(root, "project");
try {
  await mkdir(workspace);
  await mkdir(path.join(workspace, "out"));
  for (let index = 0; index < 40; index += 1) await writeFile(path.join(workspace, "out", `asset-${index}.js`), "generated");
  await writeFile(path.join(workspace, "notes.md"), "项目笔记");
  await mkdir(path.join(workspace, ".biny", "agents"), { recursive: true });
  await writeFile(path.join(workspace, ".biny", "agents", "reviewer.md"), "---\nname: reviewer\ndescription: 检查代码\n---\n检查改动的正确性。\n");
  const directory = projectSessionsDir(workspace, { env: { BINY_AGENT_DIR: root } });
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "thread-1.jsonl"), [
    { type: "user_message", messageId: "m1", content: "讨论方案" },
    { type: "tool_call", tool: "Read", toolCallId: "call-1", args: { path: "notes.md" } }
  ].map((event) => JSON.stringify(event) + "\n").join(""));
  const memory = new MemoryStorage(workspace, { agentDir: root });
  await memory.writeEntry({ content: "长期偏好" });
  memory.close();
  const config = structuredClone(defaultConfig);
  config.providers.fixture = { type: "openai-compatible", baseUrl: "https://example.invalid" };
  config.extensions.subagent.enabled = true;
  const service = new LocalReferenceService({ root, projects: [{ id: "p1", path: workspace, name: "项目" }],
    loadConfig: async () => config,
    runtimeEntries: async () => [{ kind: "task", id: "task-1", label: "任务一", content: "任务一" }] });
  const candidates = await service.search("", "p1", undefined, 30, "Asia/Shanghai");
  assert.deepEqual(candidates.filter((item) => item.kind === "date").map((item) => item.label), ["今天", "本周", "下周一"]);
  assert.equal((await service.search("本周", "p1", "date", 5, "Asia/Shanghai"))[0]?.label, "本周");
  for (const kind of ["date", "project", "file", "thread", "message", "tool-call", "memory", "provider", "task", "agent"]) {
    assert.equal(candidates.some((item) => item.kind === kind), true, `${kind} should be discoverable`);
  }
  assert.equal(candidates.some((item) => item.uri.includes("/out/")), false);
  assert.equal((await service.search("asset-0", "p1", "file")).some((item) => item.uri.includes("/out/")), true);
  // 独立工作树的会话按自己的目录找文件；目录已经不在时没有文件可选，其他引用照常。
  const checkout = path.join(root, "checkout");
  await mkdir(checkout);
  await writeFile(path.join(checkout, "only-here.md"), "工作树里的内容");
  const isolated = (fileRoot: string): LocalReferenceService => new LocalReferenceService({ root, projects: [{ id: "p1", path: workspace, name: "项目" }], loadConfig: async () => config, fileRoot: () => fileRoot });
  assert.deepEqual((await isolated(checkout).search("", "p1", "file")).map((item) => item.label), ["only-here.md"]);
  assert.equal((await isolated(checkout).resolve("biny://file/only-here.md", "p1")).content, "工作树里的内容");
  await assert.rejects(isolated(checkout).resolve("biny://file/notes.md", "p1"), LocalReferenceUnavailableError);
  assert.ok((await isolated(path.join(root, "removed")).search("", "p1")).some((item) => item.kind === "message"));
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const locked = path.join(workspace, "aaa-locked");
    await mkdir(locked, { mode: 0 });
    try { assert.equal((await service.search("notes", "p1", "file"))[0]?.label, "notes.md", "一个读不了的子目录不能让整次搜索失败"); }
    finally { await chmod(locked, 0o700); }
  }
  const agent = candidates.find((item) => item.kind === "agent");
  assert.match((await service.resolve(agent!.uri, "p1")).content, /检查改动/u);
  await rm(path.join(workspace, ".biny", "agents", "reviewer.md"));
  await assert.rejects(service.resolve(agent!.uri, "p1"), LocalReferenceUnavailableError);
  // 搜索只用到配置里的名称。带凭据读取会把刚写进文件的密钥搬进默认的凭据存储，当前应用未必读得到那里。
  const withKey = JSON.stringify({ ...config, providers: { ...config.providers, fixture: { ...config.providers.fixture, apiKey: "SYNTHETIC_KEY" } } });
  await writeFile(globalConfigPath(), withKey);
  const names = new LocalReferenceService({ root, projects: [{ id: "p1", path: workspace, name: "项目" }] });
  assert.equal((await names.search("fixture", "p1", "provider"))[0]?.label, "fixture");
  assert.equal(await readFile(globalConfigPath(), "utf8"), withKey);
  console.log("local reference discovery tests passed");
} finally { await rm(root, { recursive: true, force: true }); }
