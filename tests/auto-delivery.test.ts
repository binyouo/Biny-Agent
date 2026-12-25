import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { DeliveryRunner, type DeliveryPort } from "../src/desktop/bridge/delivery.js";
import {
  decideDelivery, deliveryAttemptLimit, deliveryChecksStableMs, deliveryNoChecksMs, deliveryResultGraceMs, newDelivery,
  type DeliveryOptions, type DeliveryProgress
} from "../src/git/autoDelivery.js";
import { readGitChanges, type GitChanges } from "../src/git/changes.js";
import { parsePullRequest, pullRequestFailure, type PullRequest, type PullRequestLookup } from "../src/git/pullRequest.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";

const root = mkdtempSync(path.join(os.tmpdir(), "biny-delivery-"));
after(() => { rmSync(root, { recursive: true, force: true }); });

const all: DeliveryOptions = { fixCi: true, resolveConflicts: true, merge: true, method: "auto" };
const clean: GitChanges = { branch: "feature", files: 0, added: 0, removed: 0, unpushed: 0, commits: 1, hasRemote: true, onDefault: false };
const pull = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: 7, title: "示例", url: "https://github.com/o/r/pull/7", repository: "o/r", state: "open", draft: false, branch: "feature",
  head: "a".repeat(40), mergeable: "yes", gate: "open", ci: "passed", checks: [], ...over
});
const found = (over?: Partial<PullRequest>): PullRequestLookup => ({ status: "found", pull: pull(over) });

/** 依次给出观察结果；每次请求都视为立即完成，再隔十分钟观察下一次。 */
function play(observations: PullRequestLookup[], options = all, changes = clean): { steps: string[]; last: ReturnType<typeof decideDelivery> } {
  let progress: DeliveryProgress = newDelivery("epoch", "feature");
  let now = 1_000_000;
  const steps: string[] = [];
  let last!: ReturnType<typeof decideDelivery>;
  for (const lookup of observations) {
    now += 600_000;
    last = decideDelivery({ options, progress, changes, lookup, observedAt: now, now });
    progress = last.progress;
    if (last.request) {
      steps.push(last.request.step);
      Object.assign(progress.requests.at(-1)!, { state: "settled", at: now });
    }
  }
  return { steps, last };
}

test("没有 PR 时先创建，CI 通过后合入，合入后结束", () => {
  const { steps, last } = play([{ status: "none" }, found({ ci: "running" }), found(), found(), found({ state: "merged" })], all, { ...clean, files: 3 });
  assert.deepEqual([steps, last.status], [["create", "merge"], { state: "merged" }]);
});

test("开启时的本地改动只提交一次，草稿先转为可审阅", () => {
  const dirty = { ...clean, files: 2 };
  assert.deepEqual(play([found({ draft: true }), found({ draft: true }), found({ ci: "running" })], all, dirty).steps, ["commit", "ready"]);
});

test("修复 CI 有次数上限，没有推送新提交就停下", () => {
  const heads = Array.from({ length: deliveryAttemptLimit + 1 }, (_, index) => found({ ci: "failed", head: String(index).repeat(40) }));
  const limited = play(heads);
  assert.equal(limited.steps.length, deliveryAttemptLimit);
  assert.equal(limited.last.status.state === "stalled" && limited.last.status.reason, "ci_limit");
  const same = play([found({ ci: "failed" }), found({ ci: "failed" })]);
  assert.equal(same.last.status.state === "stalled" && same.last.status.reason, "no_new_commit");
});

test("关闭的选项、审查和保护规则都交还给人", () => {
  const reason = (lookup: PullRequestLookup, options = all): unknown => {
    const { status } = play([lookup, lookup], options).last;
    return status.state === "stalled" ? status.reason : status.state;
  };
  assert.equal(reason(found({ ci: "failed" }), { ...all, fixCi: false }), "ci_failed");
  assert.equal(reason(found({ mergeable: "conflict" }), { ...all, resolveConflicts: false }), "conflicts");
  assert.equal(reason(found(), { ...all, merge: false }), "ready");
  assert.equal(reason(found({ review: "required" })), "review");
  assert.equal(reason(found({ gate: "blocked" })), "merge_blocked");
  assert.equal(reason({ status: "unavailable", reason: "signed-out", message: "未登录" }), "github");
  const merged = play([found(), found(), found()]).last.status;
  assert.equal(merged.state === "stalled" && merged.reason, "merge_failed");
});

test("没有检查的新提交要等一段时间才当作没有 CI", () => {
  const progress = newDelivery("epoch", "feature");
  const input = { options: all, changes: clean, lookup: found({ ci: "none" }), observedAt: 0 };
  const first = decideDelivery({ ...input, progress, now: 0 });
  assert.deepEqual(first.status, { state: "waiting", for: "ci" });
  assert.equal(decideDelivery({ ...input, progress: first.progress, now: deliveryNoChecksMs }).request?.step, "merge");
});

test("检查没有登记齐时不当作通过", () => {
  const check = (name: string) => ({ name, state: "passed" as const });
  let progress = newDelivery("epoch", "feature");
  const at = (now: number, over: Partial<PullRequest>) => {
    const decision = decideDelivery({ options: all, progress, changes: clean, lookup: found(over), observedAt: now, now });
    ({ progress } = decision);
    return decision.request?.step ?? decision.status;
  };
  const waiting = { state: "waiting", for: "ci" };
  // 先完成的检查全绿，后面的检查陆续出现；数量不再变化一段时间后才合入。
  assert.deepEqual(at(0, { checks: [check("lint")] }), waiting);
  assert.deepEqual(at(30_000, { checks: [check("lint"), check("unit")] }), waiting);
  assert.deepEqual(at(80_000, { checks: [check("lint"), check("unit")] }), waiting);
  assert.deepEqual(at(85_000, { ci: "running", checks: [check("lint"), check("unit")] }), waiting);
  assert.deepEqual(at(100_000, { checks: [check("lint"), check("unit")] }), waiting);
  // 必需的检查还没登记时 GitHub 显示为不允许合入，先等一阵再交还给人。
  assert.deepEqual(at(100_000 + deliveryChecksStableMs, { gate: "blocked", checks: [check("lint"), check("unit")] }), waiting);
  assert.equal(at(101_000 + deliveryChecksStableMs, { checks: [check("lint"), check("unit")] }), "merge");
});

test("开启前就已合入的 PR 不算这次的结果", () => {
  const old = found({ number: 3, state: "merged" });
  const { steps, last } = play([old, old]);
  assert.deepEqual(steps, ["create"]);
  assert.equal(last.status.state === "stalled" && last.status.reason, "pr_not_created");
});

test("请求结束后的旧数据不作数，切走分支就停下", () => {
  const progress = newDelivery("epoch", "feature");
  progress.requests.push({ step: "ci", attempt: 1, messageId: "m", text: "", state: "settled", at: 100_000 });
  const input = { options: all, progress, changes: clean, lookup: found(), now: 100_000 + deliveryResultGraceMs };
  assert.deepEqual(decideDelivery({ ...input, observedAt: 100_000 }).status, { state: "waiting", for: "github" });
  const moved = decideDelivery({ ...input, observedAt: 200_000, changes: { ...clean, branch: "other" } }).status;
  assert.equal(moved.state === "stalled" && moved.reason, "branch_changed");
});

test("解析 gh 的结果：失败排在前面，重跑只看最近一次", () => {
  const value = parsePullRequest(JSON.stringify({
    number: 7, title: "示例", url: "https://github.com/o/r/pull/7", state: "OPEN", isDraft: false, headRefOid: "a".repeat(40), headRefName: "feature",
    mergeable: "MERGEABLE", mergeStateStatus: "UNSTABLE", reviewDecision: "",
    statusCheckRollup: [
      { name: "unit", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T00:00:00Z", completedAt: "2026-01-01T00:01:00Z" },
      { name: "unit", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-01T01:00:00Z", completedAt: "2026-01-01T01:05:19Z", detailsUrl: "https://github.com/o/r/runs/1" },
      { name: "docs", workflowName: "CI", status: "COMPLETED", conclusion: "SKIPPED" },
      { context: "deploy", state: "FAILURE", targetUrl: "javascript:alert(1)" }
    ]
  }));
  assert.deepEqual(value.checks, [
    { name: "deploy", state: "failed", seconds: undefined, url: undefined },
    { name: "unit", state: "passed", seconds: 319, url: "https://github.com/o/r/runs/1" },
    { name: "docs", state: "skipped", seconds: undefined, url: undefined }
  ]);
  assert.deepEqual([value.ci, value.gate, value.repository], ["failed", "open", "o/r"]);
  assert.deepEqual(pullRequestFailure({ stderr: 'no pull requests found for branch "x"' }), { status: "none" });
  const failure = pullRequestFailure({ stderr: "boom token=ghp_abcdefghijklmnop" });
  assert.ok(failure.status === "unavailable" && failure.reason === "failed" && !failure.message.includes("ghp_"));
});

test("统计改动行数、未跟踪文件和未推送提交", async () => {
  const directory = path.join(root, "repo"), remote = path.join(root, "remote.git");
  mkdirSync(directory);
  const git = (...args: string[]): void => { execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: directory, stdio: "ignore" }); };
  assert.equal(await readGitChanges(root), undefined);
  git("init", "-b", "main");
  writeFileSync(path.join(directory, "new.txt"), "一\n二");
  assert.deepEqual(await readGitChanges(directory), { branch: "main", files: 1, added: 2, removed: 0, unpushed: 0, commits: 0, hasRemote: false, onDefault: true });
  git("add", "."); git("commit", "-m", "init");
  execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
  git("remote", "add", "origin", remote); git("push", "-u", "origin", "main"); git("checkout", "-b", "feature");
  writeFileSync(path.join(directory, "new.txt"), "一\n三\n四\n");
  git("commit", "-am", "change");
  writeFileSync(path.join(directory, "new.txt"), "一\n");
  assert.deepEqual(await readGitChanges(directory), { branch: "feature", files: 1, added: 0, removed: 2, unpushed: 1, commits: 1, hasRemote: true, onDefault: false });
});

function runner(name: string, over: Partial<DeliveryPort> = {}) {
  const state = { now: 1_000_000, busy: false, deleted: false, lookup: found({ ci: "failed" }) as PullRequestLookup, sent: [] as string[], notices: [] as string[] };
  const port: DeliveryPort = {
    file: path.join(root, name, "auto-delivery.json"), now: () => state.now, directory: async () => root, exists: async () => !state.deleted, busy: async () => state.busy,
    send: async (_project, _session, text) => { state.sent.push(text); return { runId: `run-${String(state.sent.length)}` }; },
    changed: () => undefined, notify: (_project, _session, title) => { state.notices.push(title); }, report: (error) => { throw error; },
    readChanges: async () => clean, readPull: async () => state.lookup, ...over
  };
  return { state, port, delivery: new DeliveryRunner(port) };
}
const ended = (type: string, runId: string): AgentHostEvent => ({ type, runId, sessionId: "s", durationMs: 1 }) as unknown as AgentHostEvent;

test("等会话空闲才发请求，回合结束后继续，合入后自动关闭", async () => {
  const { state, delivery, port } = runner("flow");
  state.busy = true;
  await delivery.start("p", "s", all);
  await delivery.check("p", "s");
  assert.deepEqual([state.sent.length, delivery.view("p", "s")?.status], [0, { state: "waiting", for: "session" }]);
  state.busy = false;
  await delivery.check("p", "s");
  assert.match(state.sent[0]!, /修复 o\/r PR #7/u);
  await delivery.check("p", "s");
  assert.equal(state.sent.length, 1, "上一次请求没结束时不再发送");
  delivery.receive("p", "s", ended("run.completed", "run-1"));
  await delivery.check("p", "s");
  state.now += 60_000;
  state.lookup = found({ head: "b".repeat(40) });
  await delivery.check("p", "s");
  assert.equal(state.sent.length, 1, "检查刚通过时先确认没有别的检查");
  state.now += deliveryChecksStableMs;
  await delivery.check("p", "s");
  assert.match(state.sent[1]!, new RegExp(`只合入提交 ${"b".repeat(40)}`, "u"));
  delivery.receive("p", "s", ended("run.completed", "run-2"));
  await delivery.check("p", "s");
  state.now += 60_000;
  state.lookup = found({ state: "merged" });
  await delivery.check("p", "s");
  await delivery.close();
  assert.equal(delivery.view("p", "s"), undefined);
  assert.deepEqual([state.notices, readFileSync(port.file, "utf8")], [["自动交付已完成"], "[]"]);
});

test("用户停止回合后交还控制，重启后保留状态且不重发", async () => {
  const { state, delivery, port } = runner("stop");
  await delivery.start("p", "s", all);
  await delivery.check("p", "s");
  delivery.receive("p", "s", ended("run.cancelled", "run-1"));
  await delivery.check("p", "s");
  const status = delivery.view("p", "s")!.status;
  assert.equal(status.state === "stalled" && status.reason, "stopped");
  await delivery.close();
  const restarted = new DeliveryRunner(port);
  await restarted.load();
  await restarted.check("p", "s");
  assert.deepEqual([state.sent.length, restarted.view("p", "s")!.status], [1, status]);
  await restarted.stop("p", "s");
  await restarted.close();
});

test("仓库一直读不到时停下，不无限重试", async () => {
  let broken = false;
  const { state, delivery } = runner("broken", { report: () => undefined, directory: async () => { if (broken) throw new Error("项目不存在"); return root; } });
  await delivery.start("p", "s", all);
  broken = true;
  for (let count = 0; count < 5; count += 1) await delivery.check("p", "s");
  const { status } = delivery.view("p", "s")!;
  assert.deepEqual([status.state === "stalled" && status.reason, state.sent.length, state.notices.length], ["unreadable", 0, 1]);
  await delivery.close();
});

test("会话删除后不再发送，也不留下记录", async () => {
  const { state, delivery, port } = runner("deleted");
  await delivery.start("p", "s", all);
  state.deleted = true;
  await delivery.check("p", "s");
  await delivery.close();
  assert.deepEqual([state.sent.length, delivery.view("p", "s"), readFileSync(port.file, "utf8"), state.notices.length], [0, undefined, "[]", 0]);
});

test("会话在决定之后又忙起来时不算发过，空闲后重新请求", async () => {
  let taken = true;
  const { state, delivery } = runner("taken", {
    send: async (_project, _session, text) => { if (taken) return undefined; state.sent.push(text); return { runId: "run-1" }; }
  });
  await delivery.start("p", "s", all);
  await delivery.check("p", "s");
  assert.deepEqual(delivery.view("p", "s"), { options: all, status: { state: "waiting", for: "session" }, pull: undefined, steps: [] });
  taken = false;
  await delivery.check("p", "s");
  const view = delivery.view("p", "s")!;
  assert.deepEqual([state.sent.length, view.steps.map(({ step, attempt }) => [step, attempt])], [1, [["ci", 1]]]);
  await delivery.close();
});

test("写不进磁盘时不发送，恢复后只发一次", async () => {
  const reports: unknown[] = [];
  const { state, delivery, port } = runner("unwritable", { report: (error) => { reports.push(error); } });
  await delivery.start("p", "s", all);
  const folder = path.dirname(port.file), aside = `${folder}-aside`;
  renameSync(folder, aside);
  writeFileSync(folder, "");
  await delivery.check("p", "s");
  assert.deepEqual([state.sent.length, reports.length, delivery.view("p", "s")!.steps.length], [0, 1, 0]);
  rmSync(folder);
  renameSync(aside, folder);
  await delivery.check("p", "s");
  await delivery.check("p", "s");
  assert.equal(state.sent.length, 1);
  await delivery.close();
});

test("一直写不进磁盘时停下并通知，不会悄悄结束", async () => {
  const { state, delivery, port } = runner("full", { report: () => undefined });
  await delivery.start("p", "s", all);
  rmSync(path.dirname(port.file), { recursive: true });
  writeFileSync(path.dirname(port.file), "");
  for (let count = 0; count < 5; count += 1) await delivery.check("p", "s");
  const { status } = delivery.view("p", "s")!;
  assert.deepEqual([status.state === "stalled" && status.reason, state.sent.length, state.notices], ["unreadable", 0, ["自动交付等你处理"]]);
  await delivery.close();
});

test("同一个提交只通知一次可以合入", async () => {
  const { state, delivery } = runner("announce");
  state.lookup = found();
  await delivery.start("p", "s", { ...all, merge: false });
  const observe = async (): Promise<unknown> => { state.now += deliveryChecksStableMs; await delivery.check("p", "s"); return delivery.view("p", "s")!.status.state; };
  assert.deepEqual([await observe(), await observe()], ["waiting", "ready"]);
  state.busy = true;
  assert.equal(await observe(), "waiting");
  state.busy = false;
  assert.equal(await observe(), "ready");
  assert.deepEqual(state.notices, ["PR 可以合入"]);
  await delivery.close();
});

test("记录暂时读不到时保留原文件，也不允许开启新的交付", async () => {
  const { delivery, port } = runner("unreadable", { report: () => undefined });
  mkdirSync(port.file, { recursive: true });
  await delivery.load();
  await assert.rejects(delivery.start("p", "s", all));
  assert.ok(statSync(port.file).isDirectory());
  await delivery.close();
});

test("默认分支、没有改动和重复推进同一分支都拒绝开启", async () => {
  await assert.rejects(runner("default", { readChanges: async () => ({ ...clean, branch: "main", onDefault: true }) }).delivery.start("p", "s", all), /默认分支/u);
  await assert.rejects(runner("empty", { readChanges: async () => ({ ...clean, commits: 0 }), readPull: async () => ({ status: "none" }) }).delivery.start("p", "s", all), /没有可以交付/u);
  const { delivery } = runner("shared");
  await delivery.start("p", "s", all);
  await assert.rejects(delivery.start("p", "other", all), /另一个会话/u);
  await delivery.close();
});
