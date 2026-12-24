import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { programPath } from "../utils/programs.js";
import { redactSecrets } from "../utils/redaction.js";

const execFileAsync = promisify(execFile);
const fields = "number,title,url,state,isDraft,headRefOid,headRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup";

export type CheckState = "passed" | "failed" | "running" | "skipped";

export interface PullRequestCheck {
  name: string;
  state: CheckState;
  seconds?: number;
  url?: string;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  repository: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  branch: string;
  head: string;
  mergeable: "yes" | "conflict" | "unknown";
  /** GitHub 对能否合入的判断。 */
  gate: "open" | "blocked" | "behind" | "unknown";
  review?: "required" | "changes";
  ci: "none" | "running" | "failed" | "passed";
  checks: PullRequestCheck[];
}

export type PullRequestLookup =
  | { status: "found"; pull: PullRequest }
  | { status: "none" }
  | { status: "unavailable"; reason: "not-github" | "no-cli" | "signed-out" | "failed"; message: string };

const optionalText = z.string().nullish();
const response = z.object({
  number: z.number().int(), title: z.string(), url: z.string().regex(/^https:\/\//u), state: z.string(), isDraft: z.boolean(),
  headRefOid: z.string().regex(/^[0-9a-f]{7,64}$/u), headRefName: z.string(), mergeable: z.string(), mergeStateStatus: z.string(), reviewDecision: optionalText,
  statusCheckRollup: z.array(z.object({
    name: optionalText, context: optionalText, workflowName: optionalText, status: optionalText, conclusion: optionalText, state: optionalText,
    startedAt: optionalText, completedAt: optionalText, detailsUrl: optionalText, targetUrl: optionalText
  })).nullish()
});
type RawCheck = NonNullable<z.infer<typeof response>["statusCheckRollup"]>[number];

function checkState(raw: RawCheck): CheckState {
  // 提交状态只有 state，检查运行有 status 和 conclusion。
  if (raw.state) return raw.state === "SUCCESS" ? "passed" : raw.state === "PENDING" || raw.state === "EXPECTED" ? "running" : "failed";
  if (raw.status !== "COMPLETED") return "running";
  switch (raw.conclusion) {
    case "SUCCESS": return "passed";
    case "NEUTRAL": case "SKIPPED": return "skipped";
    default: return "failed";
  }
}

const order: CheckState[] = ["failed", "running", "passed", "skipped"];

function readChecks(raw: RawCheck[]): PullRequestCheck[] {
  // 重跑会留下同名的旧结果，只看最近一次。
  const latest = new Map<string, RawCheck>();
  for (const check of raw) {
    const key = `${check.workflowName ?? ""}\0${check.name ?? check.context ?? ""}`;
    const known = latest.get(key);
    if (!known || Date.parse(check.startedAt ?? "") >= (Date.parse(known.startedAt ?? "") || 0)) latest.set(key, check);
  }
  return [...latest.values()].map((check) => {
    const seconds = (Date.parse(check.completedAt ?? "") - Date.parse(check.startedAt ?? "")) / 1000;
    const url = check.detailsUrl ?? check.targetUrl ?? "";
    return {
      name: check.name ?? check.context ?? "未命名检查", state: checkState(check),
      seconds: seconds > 0 ? Math.round(seconds) : undefined, url: /^https:\/\//u.test(url) ? url : undefined
    };
  }).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name, "en", { numeric: true }));
}

export function parsePullRequest(body: string): PullRequest {
  const raw = response.parse(JSON.parse(body));
  const checks = readChecks(raw.statusCheckRollup ?? []);
  const has = (state: CheckState): boolean => checks.some((check) => check.state === state);
  return {
    number: raw.number, title: raw.title, url: raw.url, repository: new URL(raw.url).pathname.split("/").slice(1, 3).join("/"),
    state: raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : "open",
    draft: raw.isDraft, branch: raw.headRefName, head: raw.headRefOid,
    mergeable: raw.mergeable === "CONFLICTING" || raw.mergeStateStatus === "DIRTY" ? "conflict" : raw.mergeable === "MERGEABLE" ? "yes" : "unknown",
    gate: raw.mergeStateStatus === "BLOCKED" ? "blocked" : raw.mergeStateStatus === "BEHIND" ? "behind" : raw.mergeStateStatus === "UNKNOWN" ? "unknown" : "open",
    review: raw.reviewDecision === "REVIEW_REQUIRED" ? "required" : raw.reviewDecision === "CHANGES_REQUESTED" ? "changes" : undefined,
    ci: !checks.length ? "none" : has("failed") ? "failed" : has("running") ? "running" : "passed",
    checks
  };
}

/** 从 Finder 启动的应用拿不到终端里的 PATH，补上常见的安装位置。后台轮询不代表用户在使用 gh，不发送它的遥测。 */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_TELEMETRY: "false", NO_COLOR: "1" };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  env.PATH = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", path.join(homedir(), ".local", "bin")].filter(Boolean).join(path.delimiter);
  return env;
}

export function pullRequestFailure(error: unknown): PullRequestLookup {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown };
  const text = typeof stderr === "string" ? stderr : "";
  if (code === "ENOENT") return { status: "unavailable", reason: "no-cli", message: "没有找到 GitHub 命令行工具 gh，安装并登录后才能读取 PR。" };
  if (/no pull requests found/iu.test(text)) return { status: "none" };
  if (/none of the git remotes|no git remotes/iu.test(text)) return { status: "unavailable", reason: "not-github", message: "当前仓库没有 GitHub 远端。" };
  if (/gh auth login|authentication|HTTP 401/iu.test(text)) return { status: "unavailable", reason: "signed-out", message: "gh 还没有登录 GitHub，请在终端运行 gh auth login。" };
  const detail = redactSecrets(text.trim().split("\n")[0] ?? "").slice(0, 200);
  return { status: "unavailable", reason: "failed", message: `读取 PR 失败${detail ? `：${detail}` : "。"}` };
}

/** 用本机 gh 的登录读取当前分支的 PR；指定编号时读取那一个。 */
export async function readPullRequest(cwd: string, number?: number): Promise<PullRequestLookup> {
  try {
    const { stdout } = await execFileAsync(programPath("gh"), ["pr", "view", ...(number === undefined ? [] : [String(number)]), "--json", fields],
      { cwd, env: environment(), timeout: 20_000, maxBuffer: 8 * 1024 * 1024 });
    return { status: "found", pull: parsePullRequest(stdout) };
  } catch (error) {
    return pullRequestFailure(error);
  }
}
