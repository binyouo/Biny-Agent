import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { loadSubagentDefinitions } from "../src/extensions/agents.js";
import { currentProjectTrustMaterial, recordProjectTrust } from "../src/config/projectTrust.js";
import { prepareSubagentTask } from "../src/extensions/subagent.js";
import { acpConfigSchema } from "../src/acp/config.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { workerSessionId } from "../src/runtime/WorkerSession.js";
import { sessionFilePath } from "../src/session/store.js";
import type { AgentModel } from "../src/agent/core/types.js";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-auto-worker-"));
  const previousPath = process.env.PATH;
  process.env.PATH = root;
  let nativeCalls = 0;
  const config = configSchema.parse({ ...defaultConfig,
    permission: { ...defaultConfig.permission, mode: "full-access", denyPaths: [] },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, enabled: false }, identity: { ...defaultConfig.context.identity, enabled: false } },
    extensions: { ...defaultConfig.extensions, subagent: { enabled: true, runtime: "auto" } } });
  await mkdir(path.join(root, ".biny/agents"), { recursive: true });
  const define = async (frontmatter: string) => {
    await writeFile(path.join(root, ".biny/agents/coder.md"), `---\nname: coder\ndescription: Code worker\n${frontmatter}---\nDo the task.`);
    await recordProjectTrust(root, await currentProjectTrustMaterial(root, [".biny/agents"]));
  };
  await define("");
  const model: AgentModel = testModel({ provider: "fixture", modelId: "native", supportsTools: true,
    async stream() { nativeCalls++; return (async function* () { yield { type: "text-delta" as const, text: "native result" }; yield { type: "finish" as const, reason: "stop" as const }; })(); } });
  const requestedModels: Array<string | undefined> = [];
  const options = { workspaceRoot: root, config, toolRegistry: new ToolRegistry(),
    loadAgentDefinitions: () => loadSubagentDefinitions({ workspaceRoot: root, projectPaths: [".biny/agents"], globalRoot: path.join(root, "empty") }),
    getModelSettings: (alias?: string) => { requestedModels.push(alias); return { model, contextWindow: undefined }; } };
  const prepare = async (id: string, task = "task", access: "workspace" | "read-only" = "workspace") =>
    await prepareSubagentTask(options, task, access, "coder", { taskId: id, persistenceRoot: root });
  return { root, config, define, options, prepare, requestedModels, nativeCalls: () => nativeCalls,
    async run(...args: Parameters<typeof prepare>) {
      const worker = await prepare(...args);
      try { return await worker.run(); } finally { await worker.close(); }
    },
    async installClaude(mode = 0o755) {
      await writeFile(path.join(root, "claude"), `#!${process.execPath}\nlet text = ''; process.stdin.on('data', d => text += d); process.stdin.on('end', () => console.log(JSON.stringify({type:'result',subtype:text.includes('fail')?'error_during_execution':'success',is_error:text.includes('fail'),result:'claude result'})));\n`);
      await chmod(path.join(root, "claude"), mode);
    },
    async close() {
      if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
      await rm(root, { recursive: true, force: true });
    } };
}

test("automatic workers stay on the built-in agent even when Claude Code is installed", { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    await f.installClaude();
    assert.equal(await f.run("global-auto"), "native result");
    await f.define("runtime: auto\n");
    f.config.extensions.subagent.runtime = "claude-code";
    assert.equal(await f.run("definition-auto"), "native result", "a worker's own runtime wins over the global choice");
    assert.equal(f.nativeCalls(), 2);
  } finally { await f.close(); }
});

test("selected Claude Code handles workspace tasks, falls back visibly before launch and never replays a failed run", { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    f.config.extensions.subagent.runtime = "claude-code";
    f.config.extensions.subagent.model = "opus";
    assert.match(await f.run("absent"), /^native result\n\n\[Coding Agent\] 本机没有找到 Claude Code，本次改用内置 Agent。$/u);
    await f.installClaude(0o644);
    assert.match(await f.run("non-executable"), /native result/u);
    await f.installClaude();
    assert.equal(await f.run("installed"), "claude result");
    const events = await readFile(sessionFilePath(f.root, workerSessionId("installed")), "utf8");
    assert.match(events, /claude-code/u);
    assert.equal(await f.run("inspect", "task", "read-only"), "native result", "read-only work needs no coding agent and no warning");
    assert.equal(f.nativeCalls(), 3);
    await assert.rejects(f.run("failed", "fail"));
    assert.equal(f.nativeCalls(), 3, "a CLI failure must not trigger a second execution");
    const worker = await f.prepare("vanished");
    await rm(path.join(f.root, "claude"));
    try { await assert.rejects(worker.run()); } finally { await worker.close(); }
    assert.equal(f.nativeCalls(), 3, "a vanished CLI must not silently change the admitted runtime");
    await f.installClaude();
    await f.define(`model: ${f.config.defaultModel}\n`);
    assert.equal(await f.run("explicit-model"), "native result", "a worker with its own model ignores the global choice");
    assert.ok(!f.requestedModels.includes("opus"), "a Claude Code model name is never used for the built-in agent");
  } finally { await f.close(); }
});

test("restrictions the selected agent cannot honour send the task to the built-in agent with the reason", { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    await f.installClaude();
    f.config.extensions.subagent.runtime = "claude-code";
    f.config.permission.denyPaths = [".env"];
    assert.equal(await f.run("deny-paths"), "claude result", "Claude Code keeps running with denied paths, as before");
    f.config.sandbox.allowNetwork = false;
    assert.match(await f.run("network"), /native result[^]*沙箱或网络限制/u);
    f.config.sandbox.allowNetwork = true;
    f.config.extensions.subagent.maxSteps = 5;
    assert.match(await f.run("budget"), /native result[^]*预算/u);
    f.config.extensions.subagent.maxSteps = undefined;
    f.config.permission.mode = "auto";
    assert.match(await f.run("permission"), /native result[^]*完全访问/u);
    f.config.permission.mode = "full-access";
    f.config.extensions.subagent = { ...f.config.extensions.subagent, runtime: "acp", providerAlias: "removed" };
    assert.match(await f.run("missing-acp"), /native result[^]*“removed”已不存在/u);
  } finally { await f.close(); }
});

test("a missing Codex or ACP program sends the task to the built-in agent, and an npx-launchable agent is not missing", { timeout: 30000, skip: process.platform === "win32" }, async () => {
  const f = await fixture();
  const previousHome = process.env.HOME;
  process.env.HOME = f.root;
  try {
    const subagent = f.config.extensions.subagent;
    f.config.extensions.subagent = { ...subagent, runtime: "codex", model: "gpt" };
    assert.match(await f.run("codex-absent"), /^native result\n\n\[Coding Agent\] 本机没有找到 Codex，本次改用内置 Agent。$/u);
    await writeFile(path.join(f.root, "codex"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    await assert.rejects(f.run("codex-installed"), /code 7/u);

    const useAcp = (command: string): void => {
      f.config.providers.external = { type: "acp", displayName: "外部", acp: acpConfigSchema.parse({ command }) };
      f.config.extensions.subagent = { ...subagent, runtime: "acp", providerAlias: "external" };
    };
    for (const command of ["biny-missing-agent", path.join(f.root, "missing"), "./missing"]) {
      useAcp(command);
      assert.match(await f.run(`acp-absent-${path.basename(command)}-${String(command.length)}`), /^native result\n\n\[Coding Agent\] 本机没有找到 ACP 连接“外部”的程序，本次改用内置 Agent。$/u);
    }
    const calls = f.nativeCalls();
    await writeFile(path.join(f.root, "local-agent"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    useAcp("./local-agent");
    await assert.rejects(f.run("acp-installed"), /ACP/u);
    await writeFile(path.join(f.root, "npx"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    useAcp("commandcode");
    await assert.rejects(f.run("acp-npx"), /ACP/u);
    assert.equal(f.nativeCalls(), calls, "an available external agent is never replaced silently");
  } finally {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await f.close();
  }
});

test("a worker whose model lives on an ACP provider runs that agent, and project workers must declare it", { timeout: 30000 }, async () => {
  const f = await fixture();
  try {
    f.config.providers.external = { type: "acp", acp: acpConfigSchema.parse({ command: process.execPath, args: [path.resolve("tests/fixtures/acp-agent.mjs")] }) };
    f.config.models.external = { provider: "external", model: "test" };
    await f.define("model: external\n");
    await assert.rejects(f.run("undeclared"), /runtime: acp/u);
    const definitions = await f.options.loadAgentDefinitions();
    f.options.loadAgentDefinitions = async () => definitions.map((definition) => ({ ...definition, scope: "global" as const }));
    assert.match(await f.run("global"), /Reply 1/u);
    assert.equal(f.nativeCalls(), 0);
  } finally { await f.close(); }
});
