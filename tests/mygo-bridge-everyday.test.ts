import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BridgeClient, createSharedSandbox, packagedElectron, processesWith } from "./fixtures/mygo-bridge-client.mjs";
import { startMockModel } from "./fixtures/mygo-mock-model.mjs";

// 用打包后的共享模式走一遍日常操作，macOS 和 Windows 都要通过。各步骤互不依赖，一次运行能看到全部问题。
const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
const windows = process.platform === "win32";
const secret = "sk-test-only-0123456789";

test("共享模式完成日常操作，重新打开后恢复", { skip: !runtime, timeout: 300_000 }, async (t) => {
  const sandbox = createSharedSandbox("biny-day-");
  const directory = sandbox.project;
  mkdirSync(path.join(directory, "src"));
  writeFileSync(path.join(directory, "README.md"), "# 示例\n");
  writeFileSync(path.join(directory, "src", "main.ts"), "export const answer = 42;\n");
  writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name: "sample", scripts: { dev: "node server.mjs" } }));
  writeFileSync(path.join(directory, "server.mjs"), `import { createServer } from "node:http";
const server = createServer((_, response) => response.end("预览页面")).listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port + "/"));`);
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: directory, env: sandbox.env as NodeJS.ProcessEnv, encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", ".");
  git("commit", "-m", "init");

  const model = await startMockModel();
  const launch = (): InstanceType<typeof BridgeClient> => new BridgeClient(path.join(runtime!, "shared"), sandbox, { node: packagedElectron(runtime) });
  let client = launch();
  let projectId = "";
  const row = (sessionId: string, kind: string): any => client.timeline(sessionId).findLast((item: any) => item.kind === kind);
  const answered = (sessionId: string): Promise<unknown> => client.until(() => {
    const user = row(sessionId, "user");
    return client.sessions.get(sessionId)?.busy === false && user && row(sessionId, "actions")?.turn === user.turn && !row(sessionId, "status");
  }, "回合结束", 60_000);
  const ask = async (text: string): Promise<string> => {
    const { sessionId } = await client.send(projectId, text);
    await client.call("session.open", { projectId, sessionId });
    await answered(sessionId);
    return sessionId;
  };
  // 后台的标题、记忆整理也会请求模型，只有对话回合带工具。
  const turns = (): number => model.requests.filter(({ input }: { input: { tools?: unknown[] } }) => input.tools?.length).length;
  const tools = (sessionId: string): any[] => client.timeline(sessionId).flatMap((item: any) => item.kind === "activity" ? item.activity.phases.flatMap((phase: any) => phase.tools ?? []) : []);
  try {
    await client.call("hello", { protocol: 2 });
    projectId = (await client.openProject(directory)).project.id;
    // macOS 的密钥由登录钥匙串保护，测试不碰它，只在 Windows 上保存密钥。
    await client.call("provider.save", { projectId, provider: { providerType: "openai-compatible", providerAlias: "mock", baseUrl: model.url, model: "mock-model", ...windows && { apiKey: secret } } });
    let first = "";

    await t.test("发送消息并收到回复", async () => {
      first = await ask("第一条");
      assert.match(row(first, "assistant").text, /收到：第一条/u);
      if (!windows) return;
      assert.equal(model.requests.at(-1)!.authorization, `Bearer ${secret}`, "请求带上刚保存的密钥");
      const leaks = readdirSync(sandbox.root, { recursive: true, withFileTypes: true }).filter((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        try {
          return entry.isFile() && statSync(file).size < 50_000_000 && readFileSync(file).includes(secret);
        } catch {
          return false; // 浏览器数据正被占用，读不到。
        }
      });
      assert.deepEqual(leaks.map(({ name }) => name), [], "密钥没有以明文落盘");
    });

    await t.test("读取、搜索和编辑文件", async () => {
      const sessionId = await ask("[[tour]]");
      const states = tools(sessionId).map(({ object, status }) => `${object} ${status}`);
      assert.deepEqual(states.slice(0, 3), ["Read README.md success", "示例 success", "README.md success"]);
      assert.match(readFileSync(path.join(directory, "README.md"), "utf8"), /^# 示例项目\r?\n\r?\n这是测试用的说明。/u);
      assert.equal(row(sessionId, "files").files[0].path.replaceAll("\\", "/").endsWith("README.md"), true);
    });

    await t.test("执行命令，保留中文输出和退出码", async () => {
      const sessionId = await ask(`[[bash node -e "console.log('输出 ' + 6 * 7); process.exit(3)"]]`);
      const [command] = tools(sessionId);
      const { blocks } = await client.call("item.detail", { projectId, sessionId, itemId: command.id });
      const detail = blocks.find((block: any) => block.kind === "command");
      assert.deepEqual([detail.exitCode, detail.output.trim()], [3, "输出 42"]);
    });

    await t.test("终端", async () => {
      const { terminalId } = await client.desktop("createTerminal", projectId, 100, 30);
      const output = (): string => client.events.filter((event: any) => event.method === "terminalEvent" && event.payload.terminalId === terminalId).map((event: any) => event.payload.data ?? "").join("");
      await client.until(() => output().length > 0, "终端提示符");
      await client.desktop("writeTerminal", terminalId, `node -p "'终端' + 123 * 1001"\r`);
      await client.until(() => output().includes("终端123123"), `终端输出：${JSON.stringify(output().slice(-2_000))}`);
      await client.desktop("disposeTerminal", terminalId);
    });

    await t.test("项目文件", async () => {
      const root = await client.desktop("listWorkspaceDirectory", projectId, ".");
      assert.ok(root.entries.some(({ path: name }: { path: string }) => name === "src"), JSON.stringify(root.entries));
      assert.deepEqual((await client.desktop("listWorkspaceDirectory", projectId, "src")).entries.map(({ path: name }: { path: string }) => name), ["src/main.ts"]);
      assert.match((await client.desktop("readWorkspaceFile", projectId, "src/main.ts")).content, /answer = 42/u);
    });

    await t.test("查看改动并提交", async () => {
      writeFileSync(path.join(directory, "说明 1.txt"), "新文件\n");
      const status = await client.desktop("projectGitStatus", projectId);
      assert.ok(status.files.some(({ path: name }: { path: string }) => name === "说明 1.txt"), JSON.stringify(status.files));
      await client.desktop("commitProjectFiles", projectId, { message: "docs: 添加说明", paths: ["说明 1.txt"], revision: status.revision });
      assert.equal(git("log", "-1", "--format=%s", "--", "说明 1.txt").trim(), "docs: 添加说明");
    });

    await t.test("启动项目预览", async () => {
      const started = await client.desktop("startProjectPreview", projectId);
      assert.equal(started.kind, "script", JSON.stringify(started));
      let status: any;
      for (const deadline = Date.now() + 45_000; ; await new Promise((resolve) => setTimeout(resolve, 300))) {
        status = await client.desktop("projectPreviewStatus", projectId);
        if (status.kind !== "starting") break;
        assert.ok(Date.now() < deadline, `预览一直没有就绪：${JSON.stringify(status)}`);
      }
      assert.equal(status.kind, "script", JSON.stringify(status));
      assert.equal(await (await fetch(status.url)).text(), "预览页面");
      await client.desktop("stopProjectPreview", projectId);
    });

    await t.test("连接 MCP 服务器", async () => {
      const result = await client.desktop("mcpTestServer", null, {
        name: "sample", transport: "stdio", command: process.execPath, env: [], headers: [], args: [fileURLToPath(new URL("./fixtures/file-change-mcp.mjs", import.meta.url))]
      });
      assert.deepEqual([result.success, result.toolNames?.length], [true, 1], JSON.stringify(result));
    });

    await t.test("数据被占用时说明原因", async () => {
      const other = launch();
      await assert.rejects(other.call("hello", { protocol: 2 }), /正在使用原有数据/u);
      assert.equal((await other.exited).code, 73);
    });

    await t.test("异常退出后重新打开，恢复对话且不再请求模型", async () => {
      client.child.kill("SIGKILL");
      await client.exited;
      const before = turns();
      client = launch();
      await client.call("hello", { protocol: 2 });
      assert.equal((await client.call("bootstrap")).activeProjectId, projectId);
      await client.call("session.open", { projectId, sessionId: first });
      await client.until(() => /收到：第一条/u.test(row(first, "assistant")?.text ?? ""), "恢复已保存的回复");
      assert.equal(turns(), before);
      const second = await client.send(projectId, "第二条", { sessionId: first });
      assert.equal(second.sessionId, first);
      await client.until(() => /收到：第二条/u.test(row(first, "assistant")?.text ?? ""), "接着原来的对话回复");
    });
  } finally {
    await client.close();
    await model.close();
    const workers = (): string[] => processesWith(sandbox.root);
    for (const line of workers()) try { process.kill(Number.parseInt(line, 10), "SIGTERM"); } catch { /* 已自行退出 */ }
    for (const deadline = Date.now() + 15_000; workers().length > 0;) {
      assert.ok(Date.now() < deadline, `后台进程没有退出：${workers().join("\n")}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
