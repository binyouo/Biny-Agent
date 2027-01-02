/**
 * 项目对话的验收，用真实的 Host、Git 工作树和假模型：
 * 一句话说两件事，变成两件各自在工作树里做的事；「刚才那个改一下」回到原来那件；合并后改动进项目目录；重启 Host 后还能接着做；开了 PR 的盯到合并。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { createRuntimeHostFactory } from "../src/runtime/host/runtimeFactory.js";
import { writeProjectMainPointer } from "../src/runtime/projectMain.js";
import { readProjectPreferences } from "../src/runtime/projectPreferences.js";
import { listProjectWork, projectWorkFixInput, projectWorkSummaryInput, type ProjectWork } from "../src/runtime/projectWork.js";
import { connectRuntimeHost, startRuntimeHost } from "../src/runtime/RuntimeHost.js";
import { readAttachment, saveAttachment } from "../src/attachments/store.js";
import { readSessionEvents } from "../src/session/events.js";
import { createSessionFile, ensureAgentDirs, listSessionFiles, sessionFilePath } from "../src/session/store.js";
import { readyHostClient } from "./helpers/readyHostClient.js";

type Message = { role: string; content: unknown };
const textOf = (content: unknown): string => typeof content === "string" ? content : JSON.stringify(content);
const call = (id: string, name: string, args: unknown, index = 0) => ({ index, id, type: "function", function: { name, arguments: JSON.stringify(args) } });

test("two asks become two isolated pieces of work, a follow-up returns to the first, and both survive a Host restart", { timeout: 120_000 }, async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-project-e2e-")));
  const savedAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "..", `${path.basename(root)}-state`);
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  await writeFile(path.join(root, ".gitignore"), ".biny/\n");
  await writeFile(path.join(root, "button.txt"), "green\n");
  git("add", "-A");
  git("commit", "-qm", "init");

  // 假的 gh：开 PR 打印地址；读的时候第一次提交检查没过，修过以后已经合并。
  const bin = path.join(process.env.BINY_AGENT_DIR, "bin");
  const fixedMark = path.join(bin, "fixed");
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "gh"), `#!${process.execPath}
const target = process.argv.at(-1).split("?")[0];
const fixed = require("node:fs").existsSync(${JSON.stringify(fixedMark)});
const answer = process.argv[2] === "pr" ? "https://github.com/acme/app/pull/7"
  : target === "user" ? { login: "me" }
  : target.endsWith("/pulls/7") ? { state: fixed ? "closed" : "open", merged: fixed, mergeable: true, user: { login: "me" }, head: { sha: "a1" } }
  : target.endsWith("/check-runs") ? { check_runs: [{ id: 1, name: "unit-tests", status: "completed", conclusion: "failure" }] }
  : target.endsWith("/status") ? { statuses: [] } : [];
console.log(typeof answer === "string" ? answer : JSON.stringify(answer));
`);
  await chmod(path.join(bin, "gh"), 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
  const fixes: string[] = [];

  const mainPrompts: string[] = [];
  const itemPrompts: string[] = [];
  let toolNames: string[] = [];
  let looked = "";
  let sequence = 0;
  let checks = 0;
  let handedBack = "";
  const followThroughs: string[] = [];
  const configured: Array<{ model?: string; prompt: string }> = [];
  const provider = createServer((request, response) => { void (async () => {
    let source = "";
    for await (const chunk of request) source += String(chunk);
    const body = JSON.parse(source) as { model?: string; messages: Message[]; tools?: Array<{ function: { name: string } }> };
    const names = (body.tools ?? []).map((tool) => tool.function.name);
    const lastUser = textOf(body.messages.findLast((message) => message.role === "user" && textOf(message.content).includes("biny-turn-context:end"))?.content ?? "");
    const afterTool = body.messages.at(-1)?.role === "tool";
    const id = `call-${++sequence}`;
    let delta: Record<string, unknown>;
    if (!names.length && textOf(body.messages).includes("TASK-DELEGATE")) delta = { content: JSON.stringify({ tools: ["Task"], skillIds: [] }) };
    else if (names.length && lastUser.includes("TASK-DELEGATE")) {
      if (afterTool) handedBack = textOf(body.messages.at(-1)!.content);
      delta = afterTool ? { content: "子任务停下了。" } : { tool_calls: [call(id, "Task", { task: "WORKER-PR open a pull request" })] };
    } else if (names.length && textOf(body.messages).includes("WORKER-PR") && !textOf(body.messages).includes("TASK-DELEGATE")) {
      delta = afterTool ? { content: textOf(body.messages.at(-1)!.content) } : { tool_calls: [call(id, "Bash", { command: "gh pr create --fill", description: "开 PR" })] };
    } else if (!names.length) delta = { content: JSON.stringify({ tools: [], skillIds: [] }) };
    else if (names.includes("ProjectWork")) {
      toolNames = names;
      const follow = lastUser.includes("PROJECT FOLLOW-THROUGH");
      if (follow && !afterTool) followThroughs.push(lastUser);
      if (!afterTool && !follow) mainPrompts.push(textOf(body.messages));
      const workId = /work-[a-f0-9]{8}(?= 「把按钮改成蓝色」)/u.exec(lastUser)?.[0];
      delta = afterTool ? { content: "安排好了。" }
        : follow && lastUser.includes("next: 照着改") ? { tool_calls: [call(id, "ProjectWork", { action: "start", title: "照着改", task: "TASK-NOTES 照着改" })] }
        : follow ? { content: "都做完了。" }
        : lastUser.includes("以后都用中文") ? { tool_calls: [call(id, "ProjectWork", { action: "configure", instruction: "说明都用中文写。", concurrency: 1, model: "other-test" })] }
        : lastUser.includes("换个模型写") ? { tool_calls: [call(id, "ProjectWork", { action: "start", title: "换模型写", task: "TASK-MODEL write notes" })] }
        : lastUser.includes("先看图") ? { tool_calls: [call(id, "ProjectWork", { action: "start", title: "看图", task: "TASK-LOOK", mode: "read", then: "照着改" })] }
        : lastUser.includes("改成红色") ? { tool_calls: [call(id, "ProjectWork", { action: "message", workId, message: "按钮改成红色" })] }
          : { tool_calls: [
            call(`${id}-a`, "ProjectWork", { action: "start", title: "把按钮改成蓝色", task: "TASK-BUTTON color blue" }),
            call(`${id}-b`, "ProjectWork", { action: "start", title: "写说明", task: "TASK-NOTES write notes", mode: "isolated" }, 1)
          ] };
    } else {
      if (!afterTool) itemPrompts.push(textOf(body.messages));
      if (/TASK-MODEL|再补一句/u.test(lastUser)) configured.push({ model: body.model, prompt: textOf(body.messages) });
      const fixing = lastUser.includes("PULL REQUEST CHECKS FAILED") || textOf(body.messages).includes("PULL REQUEST CHECKS FAILED") && lastUser.includes(projectWorkFixInput);
      if (fixing && !afterTool) fixes.push(textOf(body.messages));
      const command = fixing ? `touch '${fixedMark}'` : lastUser.includes("TASK-PR") ? "gh pr create --fill" : lastUser.includes("红色") ? "echo red > button.txt && git commit -qam red"
        : lastUser.includes("TASK-BUTTON") ? "echo blue > button.txt && git commit -qam blue"
          : "echo notes > notes.txt && git add -A && git commit -qm notes";
      const checking = textOf(body.messages).includes("PROJECT WORK CHECK") && lastUser.includes("对照要求检查一遍");
      if (checking) checks += 1;
      if (!afterTool && lastUser.includes("TASK-LOOK")) looked = JSON.stringify(body.messages);
      const instead = textOf(body.messages.at(-1)?.content ?? "").includes("保持原样");
      const ask = !checking && !instead && lastUser.includes("TASK-ASK");
      delta = instead ? { content: "没有改。" } : checking ? { content: "做好了，对照过了。" } : afterTool ? { content: ask ? `收到：${textOf(body.messages.at(-1)!.content)}` : "做好了。" } : ask ? { tool_calls: [call(id, "AskUserQuestion", {
        questions: [{ id: "tone", question: "用哪种蓝？", options: [{ label: "深蓝" }, { label: "浅蓝" }] }]
      })] } : { tool_calls: [call(id, "Bash", { command, description: "改文件" })] };
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([{ choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }] }, "[DONE]"]
      .map((part) => `data: ${typeof part === "string" ? part : JSON.stringify(part)}\n\n`).join(""));
  })().catch((error: unknown) => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address !== "string");

  const configDir = path.join(process.env.BINY_AGENT_DIR, "config");
  const configStore = createFileConfigStore(root, { globalDir: configDir });
  await configStore.save({
    ...structuredClone(defaultConfig), defaultModel: "local-test",
    providers: { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "other-test": { provider: "local", model: "other-test", contextWindow: 128000, capabilities: { tools: true, vision: true, reasoning: false, streaming: true } }, "local-test": { provider: "local", model: "local-test", contextWindow: 128000, capabilities: { tools: true, vision: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    chat: { ...defaultConfig.chat, defaultToolSelection: "auto", defaultSkillSelection: "none" },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
    heartbeat: { ...defaultConfig.heartbeat, enabled: false },
    extensions: { ...defaultConfig.extensions, subagent: { ...defaultConfig.extensions.subagent, enabled: true } },
    permission: { ...defaultConfig.permission, mode: "full-access" }
  });
  await ensureAgentDirs(root);
  await createSessionFile(root, "project-main-chat", new Uint8Array());
  await writeProjectMainPointer(root, "project-main-chat");

  const open = async () => {
    const createRuntime = createRuntimeHostFactory(root, () => ({ persistenceRoot: root, configStore }));
    const host = await startRuntimeHost(root, async (resourceRegistry) => await createRuntime(undefined, { resourceRegistry }), { workspaceRoot: root, configDir, createRuntime });
    const client = await readyHostClient(await connectRuntimeHost(root, { configDir, surface: "desktop", clientId: "project-test" }));
    await client.ensureSession({ sessionId: "project-main-chat", focus: true });
    return { host, client };
  };
  let live = await open();
  t.after(async () => {
    await live.client.close().catch(() => undefined);
    await live.host.close().catch(() => undefined);
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    const state = process.env.BINY_AGENT_DIR!;
    process.env.PATH = savedPath;
    if (savedAgentDir === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = savedAgentDir;
    await rm(root, { recursive: true, force: true });
    await rm(state, { recursive: true, force: true });
  });
  const works = async (): Promise<ProjectWork[]> => await listProjectWork(root);
  const until = async (check: (all: ProjectWork[]) => boolean, label: string, wait = 20_000): Promise<ProjectWork[]> => {
    const deadline = Date.now() + wait;
    for (;;) {
      const all = await works();
      if (check(all)) return all;
      if (Date.now() > deadline) assert.fail(`${label}: ${JSON.stringify(all, null, 1)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const named = (all: ProjectWork[], title: string): ProjectWork => all.find((work) => work.title === title)!;

  assert.equal((await live.client.submitPrompt("按钮改成蓝色，再写一份说明").completion).status, "completed");
  assert.match(mainPrompts[0]!, /PROJECT CONVERSATION/u, "the project conversation knows its role");
  assert.ok(toolNames.includes("ProjectWork"));
  let all = await until((entries) => entries.length === 2 && entries.every((entry) => entry.status === "review"), "both finish");
  const button = named(all, "把按钮改成蓝色");
  assert.notEqual(button.sessionId, named(all, "写说明").sessionId);
  assert.ok(button.branch && named(all, "写说明").branch && button.branch !== named(all, "写说明").branch);
  assert.equal(button.requests[0]?.text, "按钮改成蓝色，再写一份说明", "the card quotes the user, not the rewritten task");
  assert.equal(button.result, "做好了，对照过了。", "the result is compared with the request before the user sees it");
  assert.equal(checks, 2);
  assert.match(itemPrompts[0]!, /PROJECT WORK/u);
  assert.ok(!itemPrompts[0]!.includes("PROJECT CONVERSATION"), "work sessions do not dispatch");
  assert.equal(await readFile(path.join(root, "button.txt"), "utf8"), "green\n", "the user's folder is untouched");
  assert.equal(git("show", `${button.branch}:button.txt`), "blue\n");

  // 一句话派出的两件都做完，项目对话自己总结一句，记成自动触发的一轮。
  await until((entries) => entries.every((entry) => entry.summarized), "it sums up once both are done");
  assert.equal(followThroughs.length, 1);
  const recorded = (await readSessionEvents(sessionFilePath(root, "project-main-chat"))).filter((event) => event.type === "user_message");
  assert.deepEqual(recorded.map((event) => [event.content, event.metadata?.source]), [["按钮改成蓝色，再写一份说明", undefined], [projectWorkSummaryInput, "auto"]]);

  // Host 重启：两件事都还在，后续消息仍然回到原来的会话。
  await live.client.close();
  await live.host.close();
  live = await open();
  assert.equal((await live.client.submitPrompt("刚才那个按钮改成红色").completion).status, "completed");
  assert.match(mainPrompts.at(-1)!, /WORK IN THIS PROJECT/u);
  all = await until((entries) => named(entries, "把按钮改成蓝色").requests.length === 2 && named(entries, "把按钮改成蓝色").status === "review", "the follow-up finishes");
  assert.equal(all.length, 2, "no new work is created");
  assert.equal(named(all, "把按钮改成蓝色").sessionId, button.sessionId);
  assert.equal(git("show", `${button.branch}:button.txt`), "red\n");

  await live.client.projectWorkAction("merge", button.workId);
  assert.equal(await readFile(path.join(root, "button.txt"), "utf8"), "red\n");
  assert.equal(named(await works(), "把按钮改成蓝色").status, "done");
  assert.equal(git("branch", "--list", button.branch!).trim(), "", "the merged branch is cleaned up");

  await live.client.projectWorkMessage(button.workId, "TASK-BUTTON 再来一次");
  all = await until((entries) => named(entries, "把按钮改成蓝色").status === "review", "merged work can be continued");
  assert.ok(named(all, "把按钮改成蓝色").branch, "it gets a fresh branch");

  // 只有你能定的：停下来等你选；不选、直接说一句也行。
  await live.client.projectWorkMessage(button.workId, "TASK-ASK 换个蓝");
  let asking = named(await until((entries) => named(entries, "把按钮改成蓝色").status === "waiting", "it asks"), "把按钮改成蓝色");
  assert.equal(asking.question?.input.questions[0]?.question, "用哪种蓝？");
  await live.client.answerUserInput(asking.sessionId!, asking.question!.runId, asking.question!.toolCallId, { status: "answered", answers: [{ id: "tone", selected: ["深蓝"] }] });
  all = await until((entries) => named(entries, "把按钮改成蓝色").status === "review", "the answer lets it finish");
  assert.match(named(all, "把按钮改成蓝色").result ?? "", /深蓝/u);
  await live.client.projectWorkMessage(button.workId, "TASK-ASK 再换一个");
  asking = named(await until((entries) => named(entries, "把按钮改成蓝色").status === "waiting", "it asks again"), "把按钮改成蓝色");
  await live.client.projectWorkMessage(button.workId, "算了，保持原样");
  all = await until((entries) => named(entries, "把按钮改成蓝色").status === "review", "saying something else moves it on");
  assert.equal(named(all, "把按钮改成蓝色").result, "没有改。");
  assert.equal((await listSessionFiles(root)).filter((name) => name.includes(button.sessionId!)).length, 1);
  assert.equal(existsSync(path.join(root, "notes.txt")), false);

  // 图片跟着派出去；看完以后项目对话接着派下一件，图片也跟着。
  const image = await saveAttachment(root, "home.png", "image/png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  assert.equal((await live.client.submitPrompt("先看图，看完照着改", [(await readAttachment(root, image))!]).completion).status, "completed");
  all = await until((entries) => entries.length === 4 && named(entries, "照着改")?.status === "review" && entries.filter((entry) => entry.batch === named(entries, "看图").batch).every((entry) => entry.summarized), "the next step follows by itself and is summed up");
  assert.match(looked, /iVBORw0KGgo/u, "the work sees the image itself");
  assert.equal(named(all, "看图").then, undefined);
  assert.deepEqual(named(all, "照着改").requests[0], { ...named(all, "照着改").requests[0], text: "先看图，看完照着改", files: ["home.png"] });
  assert.equal(followThroughs.length, 3);

  // 派给子代理也绕不过去：它停在开 PR 之前，把这一步交回来。
  await live.client.projectWorkMessage(button.workId, "TASK-DELEGATE 让子代理开 PR");
  await until((entries) => handedBack !== "" && named(entries, "把按钮改成蓝色").status === "review", "the subagent stops before opening a pull request");
  assert.match(handedBack, /这一步由派出它的会话自己执行/u);
  assert.doesNotMatch(handedBack, /pull\/7/u);

  // 开了 PR 的：先问你；检查没过回到原会话自己修，不当成你说的话；合并后自动算做完。
  await live.client.projectWorkMessage(button.workId, "TASK-PR 开个 PR");
  asking = named(await until((entries) => named(entries, "把按钮改成蓝色").status === "waiting", "opening a pull request asks first"), "把按钮改成蓝色");
  await live.client.answerPermissionRequest(asking.waitingFor!, { approved: true, action: "allow_once" }, asking.sessionId);
  await until((entries) => named(entries, "把按钮改成蓝色").pr?.number === 7, "the pull request is noted");
  all = await until((entries) => named(entries, "把按钮改成蓝色").status === "done", "the check is fixed and the merged pull request settles it", 45_000);
  assert.equal(fixes.length, 1);
  assert.match(fixes[0]!, /unit-tests/u);
  assert.equal(named(all, "把按钮改成蓝色").pr?.state, "merged");
  assert.equal(named(all, "把按钮改成蓝色").requests.at(-1)?.text, "TASK-PR 开个 PR");
  const inWork = (await readSessionEvents(sessionFilePath(root, named(all, "把按钮改成蓝色").sessionId!))).filter((event) => event.type === "user_message" && event.content === projectWorkFixInput);
  assert.deepEqual(inWork.map((event) => event.type === "user_message" && event.metadata?.source), ["auto"]);

  // 说一句就记进项目说明；之后派出的事照着做、用指定的模型，重启后接着用，全局选的模型不变。
  assert.equal((await live.client.submitPrompt("以后都用中文写说明，一次只做一件，用 other-test").completion).status, "completed");
  assert.deepEqual(readProjectPreferences(root), { instructions: "说明都用中文写。", concurrency: 1, model: "other-test" });
  assert.equal((await live.client.submitPrompt("换个模型写").completion).status, "completed");
  assert.match(mainPrompts.at(-1)!, /PROJECT INSTRUCTIONS[^]*说明都用中文写。/u);
  all = await until((entries) => named(entries, "换模型写")?.status === "review", "it finishes with the other model");
  assert.equal(named(all, "换模型写").model, "other-test");
  await live.client.close();
  await live.host.close();
  live = await open();
  await live.client.projectWorkMessage(named(all, "换模型写").workId, "再补一句");
  await until((entries) => named(entries, "换模型写").requests.length === 2 && named(entries, "换模型写").status === "review", "the follow-up finishes after a restart");
  assert.ok(configured.length >= 4);
  assert.deepEqual([...new Set(configured.map(({ model }) => model))], ["other-test"]);
  assert.ok(configured.every(({ prompt }) => /PROJECT INSTRUCTIONS[^]*说明都用中文写。/u.test(prompt)));
  assert.equal((await configStore.load()).defaultModel, "local-test", "the model selected in the app is untouched");
});
