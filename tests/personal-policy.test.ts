/** 个人助手后台规则：类别判定、最严档位、设置副本读取，以及主回合与后台任务两条执行链的拦截。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { ToolExecutionCoordinator } from "../src/agent/toolExecutionCoordinator.js";
import { defaultConfig } from "../src/config/schema.js";
import { createSubagentTools } from "../src/extensions/subagent.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import {
  defaultPersonalRunSettings, personalGrantMs, personalToolCategories, personalToolDecision, personalToolGate, personalUnattendedRules,
  readPersonalRunSettings, writePersonalRunSettings, type PersonalGrants, type PersonalRunSettings
} from "../src/runtime/personalPolicy.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { agentDir, createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry, createToolRegistry } from "../src/tools/registry.js";

const cases: Array<{ name: string; tool: string; capability?: string; args: unknown; expected: string[] }> = [
  { name: "Telegram DM", tool: "Bash", args: { command: "biny telegram dm 123 hello" }, expected: ["files", "send"] },
  { name: "Telegram owner", tool: "Bash", args: { command: "biny telegram dm-owner hello" }, expected: ["files", "send"] },
  { name: "web search", tool: "WebSearch", args: { query: "weather" }, expected: ["web"] },
  { name: "reading a page", tool: "WebFetch", args: { url: "https://example.com" }, expected: ["web"] },
  { name: "reading a browser tab", tool: "BrowserRead", args: {}, expected: ["browser"] },
  { name: "clicking an ordinary button", tool: "BrowserClick", args: { selector: "#next" }, expected: ["browser"] },
  { name: "clicking a checkout button", tool: "BrowserClick", args: { selector: "button", text: "Place order" }, expected: ["browser", "spend"] },
  { name: "clicking a checkout button by its ref in the user's browser", tool: "ChromeRelayClick", args: { ref: "e12", element: "Buy now" }, expected: ["browser", "spend"] },
  { name: "confirming a payment in an app", tool: "ComputerAction", args: { action: "click", element: "确认支付" }, expected: ["browser", "spend"] },
  { name: "looking at a window", tool: "ComputerObserve", args: { windowId: 1 }, expected: ["browser"] },
  { name: "writing a file", tool: "Write", capability: "filesystem.write", args: { path: "a.md" }, expected: ["files"] },
  { name: "editing a file", tool: "apply_patch", capability: "filesystem.edit", args: { patch: "" }, expected: ["files"] },
  { name: "reading a file", tool: "Read", capability: "filesystem.read", args: { path: "a.md" }, expected: [] },
  { name: "an ordinary command", tool: "Bash", args: { command: "ls -la" }, expected: ["files"] },
  { name: "opening a pull request", tool: "Bash", args: { command: "gh pr create --fill" }, expected: ["files", "send"] },
  { name: "posting to a Slack webhook", tool: "Bash", args: { command: "curl -X POST https://hooks.slack.com/services/x -d '{}'" }, expected: ["files", "web", "send"] },
  { name: "sending mail from the shell", tool: "Bash", args: { command: "echo hi | mail -s subject a@example.com" }, expected: ["files", "send"] },
  { name: "driving the browser from the shell", tool: "Bash", args: { command: "biny iab screenshot" }, expected: ["files", "browser"] },
  { name: "buying through the browser CLI", tool: "Bash", args: { command: "biny iab click 'button.buy-now' # Buy now" }, expected: ["files", "browser", "spend"] },
  { name: "buying by ref through the browser CLI", tool: "Bash", args: { command: "biny browser click e12 --element 'Confirm and pay'" }, expected: ["files", "browser", "spend"] },
  { name: "buying by name through the built-in browser CLI", tool: "Bash", args: { command: `biny iab locator '{"steps":[{"m":"getByRole","role":"button","name":"Buy now"}],"action":{"m":"click"}}'` }, expected: ["files", "browser", "spend"] },
  { name: "only reading a checkout button through the browser CLI", tool: "Bash", args: { command: `biny iab locator '{"steps":[{"m":"getByText","text":"Buy now"}],"action":{"m":"count"}}'` }, expected: ["files", "browser"] },
  { name: "buying by ref in the built-in browser", tool: "BrowserDOMAction", args: { snapshotId: "s", ref: "e3", element: "Place order", action: { m: "click" } }, expected: ["browser", "spend"] },
  { name: "a goal update", tool: "GoalUpdate", args: {}, expected: [] }
];

for (const item of cases) {
  test(`categories: ${item.name}`, () => {
    assert.deepEqual(personalToolCategories(item.tool, item.capability, item.args), item.expected);
  });
}

const settingsWith = (permissions: Partial<PersonalRunSettings["permissions"]>): PersonalRunSettings =>
  ({ ...defaultPersonalRunSettings, reportResults: true, permissions: { ...defaultPersonalRunSettings.permissions, ...permissions } });

test("the strictest level among the categories decides; allowed calls fall through to normal permissions", () => {
  const checkout = { selector: "button", text: "Place order" };
  assert.equal(personalToolDecision(settingsWith({ browser: "allow", spend: "ask" }), "BrowserClick", undefined, checkout)?.decision, "ask");
  assert.equal(personalToolDecision(settingsWith({ browser: "ask", spend: "never" }), "BrowserClick", undefined, checkout)?.decision, "deny");
  assert.equal(personalToolDecision(settingsWith({ browser: "allow", spend: "allow" }), "BrowserClick", undefined, checkout), undefined);
  assert.equal(personalToolDecision(settingsWith({ send: "never" }), "Bash", undefined, { command: "ls" }), undefined);
  assert.match(personalToolDecision(settingsWith({ send: "never" }), "Bash", undefined, { command: "gh issue comment 1 -b x" })!.reason, /以你的名义发消息或邮件/u);
  assert.equal(personalToolDecision(settingsWith({ files: "never" }), "Bash", undefined, { command: "rm report.md" })?.decision, "deny");
  assert.equal(personalToolDecision(settingsWith({ web: "never" }), "Bash", undefined, { command: "curl -s https://example.com" })?.decision, "deny");
});

test("a click by ref or position has to name its button, or whether it pays stays unknown", () => {
  const settings = settingsWith({});
  const unnamed: Array<[string, unknown]> = [
    ["Bash", { command: "biny browser click e12" }],
    ["Bash", { command: "biny browser click e1 --element Next && biny browser click e2" }],
    ["Bash", { command: "bash -c 'biny browser click e2'" }],
    ["Bash", { command: 'echo "$(biny browser click e2)"' }],
    ["Bash", { command: "biny 'browser' \"click\" e2" }],
    ["Bash", { command: "biny cu click e3 --pid 1" }],
    ["Bash", { command: `biny iab dom-action '{"snapshotId":"s","ref":"e3","action":{"m":"click"}}'` }],
    ["BrowserDOMAction", { snapshotId: "s", ref: "e3", action: { m: "click" } }],
    ["BrowserCUA", { action: "click", x: 1, y: 2 }],
    ["ComputerAction", { action: "click", elementToken: "t3" }],
    ["ComputerSequence", { actions: [{ action: "click", x: 1, y: 2 }, { action: "press_key", key: "Return" }] }]
  ];
  for (const [tool, args] of unnamed) {
    const decision = personalToolDecision(settings, tool, undefined, args);
    assert.equal(decision?.decision, "deny", `${tool} ${JSON.stringify(args)}`);
    assert.match(decision.reason, /element/u);
    assert.equal(personalToolDecision(settingsWith({ spend: "allow" }), tool, undefined, args), undefined);
  }
  const named: Array<[string, unknown]> = [
    ["Bash", { command: "biny browser click e12 --element 'Next page'" }],
    ["Bash", { command: "biny browser click 'a[href=\"?p=1&q=2\"]' --element 'Next page'" }],
    ["Bash", { command: "biny browser click e12 \\\n  --element 'Save & continue'" }],
    ["Bash", { command: "git commit -m 'Explain biny browser click e12'" }],
    ["Bash", { command: `biny iab dom-action '{"snapshotId":"s","ref":"e3","element":"Next","action":{"m":"click"}}'` }],
    ["Bash", { command: "biny browser type e5 hello" }],
    ["BrowserDOMAction", { snapshotId: "s", ref: "e3", element: "Next", action: { m: "click" } }],
    ["BrowserDOMAction", { snapshotId: "s", ref: "e3", action: { m: "type", text: "hi" } }],
    ["ComputerAction", { action: "click", elementToken: "t3", element: "Next" }]
  ];
  for (const [tool, args] of named) assert.equal(personalToolDecision(settings, tool, undefined, args), undefined, `${tool} ${JSON.stringify(args)}`);
  assert.equal(personalToolDecision(settings, "ComputerAction", undefined, { action: "click", x: 1, y: 2, element: "确认支付" })?.decision, "ask");
});

test("the rules for unattended runs list each level in words the model can follow", () => {
  const rules = personalUnattendedRules(settingsWith({ files: "never", web: "ask" }));
  assert.match(rules, /You may: use the browser or apps on this computer\./u);
  assert.match(rules, /Ask first: search and read the web; send messages or email as the user; buy, pay or book anything\./u);
  assert.match(rules, /Never: change files on this computer\./u);
  assert.doesNotMatch(personalUnattendedRules(settingsWith({ send: "allow", spend: "allow" })), /Ask first|Never:/u);
});

async function personalRoot(t: { after(fn: () => Promise<void>): void }, withMain: boolean): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-policy-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  // 主对话指针和设置副本是全局的；每个用例从空的个人助手状态开始。
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  if (withMain) {
    await createSessionFile(root, "main-session", new Uint8Array());
    await writePersonalMainPointer(root, "main-session");
  }
  return root;
}

test("other workspaces have no personal rules; the personal workspace uses defaults until Desktop writes its copy", async (t) => {
  const other = await personalRoot(t, false);
  const root = await personalRoot(t, true);
  assert.equal(await readPersonalRunSettings(other), undefined);
  assert.deepEqual(await readPersonalRunSettings(root), defaultPersonalRunSettings);
  const custom = settingsWith({ web: "never" });
  await writePersonalRunSettings({ ...custom, reportResults: false });
  assert.deepEqual(await readPersonalRunSettings(root), { ...custom, reportResults: false });
  assert.equal(await readPersonalRunSettings(other), undefined, "the shared copy does not reach unrelated projects");
});

test("the personal folder keeps its rules after the main conversation moves to a project, and that project gets them too", async (t) => {
  const home = await personalRoot(t, false);
  const project = await personalRoot(t, false);
  const other = await personalRoot(t, false);
  await createSessionFile(project, "project-main", new Uint8Array());
  await writePersonalMainPointer(project, "project-main", home);
  await writePersonalRunSettings(settingsWith({ spend: "never" }));
  for (const root of [home, project]) assert.equal((await readPersonalRunSettings(root))?.permissions.spend, "never");
  assert.equal(await readPersonalRunSettings(other), undefined);
});

test("a damaged copy falls back to the defaults instead of lifting the limits", async (t) => {
  const root = await personalRoot(t, true);
  await mkdir(personalStateDir(), { recursive: true });
  await writeFile(path.join(personalStateDir(), "settings.json"), JSON.stringify({ version: 1, reportResults: true, permissions: { send: "allow" } }));
  assert.deepEqual(await readPersonalRunSettings(root), defaultPersonalRunSettings);
  assert.equal((await personalToolGate(root, "Bash", undefined, { command: "gh pr create" }))?.decision, "ask");
});

test("before Desktop writes the shared copy, the copy in the personal workspace from the previous version still applies", async (t) => {
  const root = await personalRoot(t, false);
  await createSessionFile(root, "legacy-main", new Uint8Array());
  await writeFile(path.join(agentDir(root), "personal-main"), "legacy-main\n");
  await writeFile(path.join(agentDir(root), "personal-settings.json"), JSON.stringify({ version: 1, ...settingsWith({ spend: "never" }) }));
  assert.equal((await readPersonalRunSettings(root))?.permissions.spend, "never");
});

test("after the user approves a held step, the same kind of step in that conversation goes ahead for 30 minutes", () => {
  const settings = settingsWith({ spend: "ask", send: "never" });
  const grants: PersonalGrants = new Map();
  const pay = { command: "biny browser click e12 --element 'Confirm and pay'" };
  const now = Date.now();
  const held = personalToolDecision(settings, "Bash", undefined, pay, grants, now);
  assert.equal(held?.decision, "ask");
  assert.match(held?.reason ?? "", /30 分钟/u);
  held?.grant?.();
  assert.equal(personalToolDecision(settings, "Bash", undefined, pay, grants, now + 1_000), undefined, "approved once, not asked again");
  assert.equal(personalToolDecision(settings, "Bash", undefined, pay, grants, now + personalGrantMs + 1_000)?.decision, "ask", "asked again after it expires");
  assert.equal(personalToolDecision(settings, "Bash", undefined, { command: "gh pr comment 3 --body hi" }, grants, now + 1_000)?.decision, "deny", "never stays never");
  assert.equal(personalToolDecision(settings, "Bash", undefined, pay, new Map(), now + 1_000)?.decision, "ask", "another conversation still asks");
});

function bashStub(executions: string[]): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    name: "Bash", description: "Permission test stub", risk: "execute",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    schema: z.object({ command: z.string() }),
    resolveExecution: (args: { command: string }) => ({ execute: async () => { executions.push(args.command); return { output: "ok" }; } })
  });
  return registry;
}

for (const scenario of [
  { name: "asks even when every tool is auto-approved, and does not run it when declined", level: "ask", approvals: 1, ran: false },
  { name: "refuses without asking", level: "never", approvals: 0, ran: false },
  { name: "leaves allowed actions to the normal permissions", level: "allow", approvals: 0, ran: true }
] as const) {
  test(`unattended turn: sending ${scenario.name}`, async (t) => {
    const root = await personalRoot(t, true);
    await writePersonalRunSettings(settingsWith({ send: scenario.level }));
    const config = structuredClone(defaultConfig);
    config.permission.mode = "full-access";
    const executions: string[] = [];
    const prompts: Array<{ canRemember?: boolean }> = [];
    const recorder = new SessionRecorder(root);
    t.after(async () => { await recorder.close(); });
    const coordinator = new ToolExecutionCoordinator({
      workspaceRoot: root, config, recorder, toolRegistry: bashStub(executions),
      confirmPermission: async (request) => { prompts.push({ canRemember: request.canRemember }); return { approved: false }; },
      toolGate: async (toolName, capability, args) => await personalToolGate(root, toolName, capability, args)
    }, new PermissionManager(config.permission), () => undefined, () => ({}));
    const tool = coordinator.createAgentTools().find((item) => item.name === "Bash")!;
    await tool.execute("send-call", { command: "gh pr comment 3 --body done" });
    await tool.execute("plain-call", { command: "ls" });
    await coordinator.waitForIdle();
    assert.equal(prompts.length, scenario.approvals);
    assert.ok(prompts.every(prompt => prompt.canRemember === false), "a background approval is not remembered for later calls");
    assert.deepEqual(executions, scenario.ran ? ["gh pr comment 3 --body done", "ls"] : ["ls"], "commands outside the category are unaffected");
  });
}

test("unattended turn: an approved send is not asked again in the same conversation", async (t) => {
  const root = await personalRoot(t, true);
  await writePersonalRunSettings(settingsWith({ send: "ask" }));
  const config = structuredClone(defaultConfig);
  config.permission.mode = "full-access";
  const executions: string[] = [];
  let prompts = 0;
  const grants: PersonalGrants = new Map();
  const recorder = new SessionRecorder(root);
  t.after(async () => { await recorder.close(); });
  const coordinator = new ToolExecutionCoordinator({
    workspaceRoot: root, config, recorder, toolRegistry: bashStub(executions),
    confirmPermission: async () => { prompts += 1; return { approved: true, scope: "once" }; },
    toolGate: async (toolName, capability, args) => await personalToolGate(root, toolName, capability, args, grants)
  }, new PermissionManager(config.permission), () => undefined, () => ({}));
  const tool = coordinator.createAgentTools().find((item) => item.name === "Bash")!;
  await tool.execute("send-1", { command: "gh pr comment 3 --body first" });
  await tool.execute("send-2", { command: "gh pr comment 3 --body second" });
  await coordinator.waitForIdle();
  assert.equal(prompts, 1);
  assert.deepEqual(executions, ["gh pr comment 3 --body first", "gh pr comment 3 --body second"]);
});

test("a background task stops at a held action and reports why, without changing the file", async (t) => {
  const root = await personalRoot(t, true);
  await writePersonalRunSettings(settingsWith({ files: "ask" }));
  const registry = createToolRegistry({ workspaceRoot: root, ignore: [] }, { ...defaultConfig.web.search, enabled: false });
  const tools = createSubagentTools(registry, ["Write"], {
    accessMode: "workspace",
    permission: { manager: new PermissionManager({ mode: "full-access" }), workspaceRoot: root },
    toolGate: async (toolName, capability, args) => await personalToolGate(root, toolName, capability, args)
  });
  const write = tools.find((tool) => tool.name === "Write")!;
  const result = await write.execute("write-call", { path: "notes.md", content: "hello\n" });
  assert.equal(result.isError, true);
  assert.match(result.content.map(part => part.type === "text" ? part.text : "").join(""), /修改这台电脑上的文件要先问你/u);
  await assert.rejects(readFile(path.join(root, "notes.md"), "utf8"), { code: "ENOENT" });
});

test("旧副本里非单个的回执表情不影响权限和安静时段", async t => {
  const root = await personalRoot(t, true);
  const settings = { ...settingsWith({ files: "never" }), reportResults: false, quietHours: null };
  await writeFile(path.join(personalStateDir(), "settings.json"), JSON.stringify({ version: 1, ...settings, receiptEmoji: "👍👍" }));
  assert.deepEqual(await readPersonalRunSettings(root), { ...settings, receiptEmoji: null });
});
