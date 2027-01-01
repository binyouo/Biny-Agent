import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError, goBackendMethodRevisions } from "../src/runtime/goBackend/protocol.js";
import { messageSourceHashes, ruleSource, type MessageSourceFile } from "./helpers/eventRuleSources.js";
import { evaluateMessages, messagesBytes, messagesRequest, type MessagesCase } from "./helpers/sessionMessagesCases.js";
import type { LocatedPage } from "./helpers/sessionMessagesReference.js";
import { deviceText, withSummaryStorage } from "./helpers/sessionSummaryCases.js";

const directory = new URL("./fixtures/go-contract/session-messages/", import.meta.url);
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort().map(file => JSON.parse(readFileSync(new URL(file, directory), "utf8")) as MessagesCase);
const sourcesText = readFileSync(new URL("schema/sources.json", directory), "utf8");
const skip = process.platform === "win32" && "会话目录的权限和文件形态按 POSIX 准备";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL("../out/native/biny-server", import.meta.url));
const skipGo = skip || !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("历史检查、消息树、投影和逐行解析的源码与登记的哈希一致", () => {
  assert.deepEqual(messageSourceHashes(), JSON.parse(sourcesText),
    "TS 这里变了，Go 的 session.messages 要同步核对：有差异的函数是 Go 照着实现的。行为有变化时同步 Go、样例和 README.txt，并提高 session.messages 的修订号；然后运行 generate.ts");
});

test("事件的校验或这些函数改动时必须核对修订号", () => {
  const summary = (file: string) => readFileSync(new URL(`../session-summary/schema/${file}`, directory), "utf8");
  const digest = createHash("sha256").update(JSON.stringify([summary("fields.json"), summary("rules.json"), sourcesText].map(text => JSON.parse(text) as unknown))).digest("hex");
  /** 每个修订号对应的源码。行为改变时加一项；行为没变、只是源码改了写法时，更新现在这一项。 */
  const sources: Record<number, string> = { 1: "71fd5b7543fe553b3d5a11456bd7743425134520cf65da3138b22b46d92c113b" };
  assert.equal(digest, sources[goBackendMethodRevisions["session.messages"]!], "源码变了而 session.messages 的修订号没有变：行为也变了的话，旧的 biny-server 会被当成支持新规则");
});

test("这些函数的改动都能看出来；注释、空白、换行和不影响分页的函数不算", () => {
  const original = messageSourceHashes();
  const changed = (file: MessageSourceFile, from: string, to: string) => {
    const text = ruleSource(file);
    assert.ok(text.includes(from), from);
    return messageSourceHashes(target => target === file ? text.replace(from, () => to) : ruleSource(target));
  };
  const replay = "src/session/replay.ts";
  const tree = "src/session/messageTree.ts";
  for (const [file, from, to] of [
    [replay, "if (!pendingCalls.length || callsFlushed) return;", "if (!pendingCalls.length) return;"],
    [replay, "if (!result || result.tool !== part.name) continue;", "if (!result) continue;"],
    [replay, "content: [...replayReasoningParts(event.reasoningBlocks), ...(event.content ?", "content: [...(event.content ?"],
    [replay, "block.text && block.providerOptions", "block.text"],
    ["src/session/inspection.ts", "Math.max(0, total - options.limit)", "total - options.limit"],
    ["src/session/limits.ts", "maxSessionEvents = 50_000", "maxSessionEvents = 50_001"]
  ] as const) assert.notDeepEqual(changed(file, from, to), original, from);
  for (const file of [replay, tree, "src/session/runtimeEvent.ts", "src/session/inspection.ts", "src/session/limits.ts"] as const) {
    // 每个分号后面换行并加注释：只有写法变了。
    const text = ruleSource(file);
    const spaced = text.replace(/;\n/gu, ";\n\n    // 注释\n  ").replaceAll(") {\n", ")\n{\n");
    assert.notEqual(spaced, text);
    assert.deepEqual(messageSourceHashes(target => target === file ? spaced : ruleSource(target)), original, file);
  }
  assert.deepEqual(changed(replay, 'return { role: "user", content: event.content };', 'return { content: event.content, role: "user" };'), original, "由来源行拼消息的函数只在 TypeScript 里");
});

test("session-messages 样例：TypeScript 的页与 output 一致，参考实现与 expected 一致，goError 与拒绝规则一致", { skip, timeout: 120_000 }, async context => {
  assert.ok(cases.length > 0);
  await withSummaryStorage(async storage => {
    for (const contract of cases) {
      const unmet = contract.requires?.includes("unprivileged") && process.getuid?.() === 0;
      await context.test(contract.name, { skip: unmet }, async () => {
        const { expected, output, error, goError } = contract;
        const actual = await evaluateMessages(storage, contract);
        assert.deepEqual({ output: actual.output, error: actual.error }, { output, error });
        // 途中变化的样例带着没有改动时的结果；其余带 goError 的没有 expected。
        if (goError === undefined || contract.change) assert.deepEqual(actual.expected, expected); else assert.equal(expected, undefined);
        // TypeScript 报错的文件 Go 都必须拒绝。
        if (error !== undefined) assert.notEqual(goError, undefined);
        // size 与文件不符和途中的改动取决于文件系统，规则函数看不到。
        if (/^(?:change-(?!evidence)|size-)/u.test(contract.name) && actual.byRule !== goError) assert.match(goError!, /^unsupported_file_(?:access|binding|change|size|tail)$/u);
        else assert.equal(actual.byRule, goError);
      });
    }
  });
});

test("session-messages Go：真实的 biny-server 与样例一致", { skip: skipGo, timeout: 120_000 }, async context => {
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  try {
    await withSummaryStorage(async storage => {
      for (const contract of cases) {
        const unmet = contract.requires?.includes("unprivileged") && process.getuid?.() === 0;
        // 读的途中改文件的动作插不进真实的二进制，由 Go 的单元测试核对。
        await context.test(contract.name, { skip: unmet || contract.change !== undefined }, async () => {
          await storage.withFile(messagesRequest(contract), messagesBytes(contract), async ({ file, params }) => {
            const reply = await client.request("session.messages", params as Record<string, unknown>, { timeoutMs: 10_000 }).catch((error: unknown) => {
              if (error instanceof GoBackendError) return error;
              throw error;
            });
            if (contract.goError !== undefined) { assert.equal(reply instanceof GoBackendError ? reply.reason : "accepted", contract.goError); return; }
            if (reply instanceof GoBackendError) assert.fail(reply.reason);
            const { file: identity, ...located } = reply as unknown as LocatedPage & { file: unknown };
            const { dev, ino, size, mtimeNs, ctimeNs } = lstatSync(file, { bigint: true });
            assert.deepEqual(identity, { dev: deviceText(dev), ino: String(ino), size: String(size), mtimeNs: String(mtimeNs), ctimeNs: String(ctimeNs) });
            assert.deepEqual(located, contract.expected);
          });
        });
      }
    });
  } finally {
    await client.close();
  }
});
