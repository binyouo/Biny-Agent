/**
 * 自动交付的规则：根据 PR 的最新观察决定下一步。这里只做判断，不访问网络，也不发消息。
 *
 * 所有改动都由会话里的 Agent 按请求完成，沿用该会话的权限；每类修复有次数上限，
 * 遇到需要人处理的情况就停下。
 */
import { z } from "zod";
import type { GitChanges } from "./changes.js";
import type { PullRequest, PullRequestLookup } from "./pullRequest.js";

export const deliveryAttemptLimit = 3;
/** 请求结束后 GitHub 的数据会稍晚更新，这之前的观察不作数。 */
export const deliverySettleMs = 15_000;
/** 创建或合入请求结束后，等这么久仍看不到结果才算没有成功。 */
export const deliveryResultGraceMs = 60_000;
/** 新提交超过这么久没有任何检查，才当作仓库没有 CI；检查通过后规则仍不放行，也等这么久再停下。 */
export const deliveryNoChecksMs = 5 * 60_000;
/** GitHub 逐个登记检查，先完成的几项全绿不代表齐了。检查数量这么久没有变化才算全部通过。 */
export const deliveryChecksStableMs = 60_000;

export const deliveryOptionsSchema = z.object({
  fixCi: z.boolean(), resolveConflicts: z.boolean(), merge: z.boolean(), method: z.enum(["auto", "squash", "merge", "rebase"])
});
export type DeliveryOptions = z.infer<typeof deliveryOptionsSchema>;

const stepSchema = z.enum(["create", "commit", "ready", "conflicts", "ci", "merge"]);
export type DeliveryStep = z.infer<typeof stepSchema>;

const requestSchema = z.object({
  step: stepSchema, attempt: z.number().int(), messageId: z.string(), text: z.string(), runId: z.string().optional(),
  state: z.enum(["running", "settled", "failed", "stopped"]), at: z.number(), error: z.string().optional()
});
export type DeliveryRequest = z.infer<typeof requestSchema>;

export const deliveryProgressSchema = z.object({
  epoch: z.string(), branch: z.string(), pull: z.number().int().optional(),
  /** 开启前就已合入或关闭的 PR，不是这次要推进的对象。 */
  previous: z.number().int().optional(),
  /** 开启时的本地改动只在一开始提交一次，之后的改动属于用户自己的工作。 */
  opened: z.boolean(),
  fixed: z.array(z.string()), resolved: z.array(z.string()), merged: z.array(z.string()),
  unchecked: z.object({ head: z.string(), since: z.number() }).optional(),
  passed: z.object({ head: z.string(), checks: z.number().int(), since: z.number() }).optional(),
  /** 已经通知过「可以合入」的提交。 */
  announced: z.string().optional(),
  requests: z.array(requestSchema)
});
export type DeliveryProgress = z.infer<typeof deliveryProgressSchema>;

export const deliveryStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("working"), step: stepSchema, attempt: z.number().int() }),
  z.object({ state: z.literal("waiting"), for: z.enum(["ci", "github", "session"]) }),
  z.object({ state: z.literal("ready") }),
  z.object({ state: z.literal("merged") }),
  z.object({ state: z.literal("stalled"), reason: z.string(), message: z.string() })
]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

export interface DeliveryDecision {
  progress: DeliveryProgress;
  status: DeliveryStatus;
  request?: DeliveryRequest;
}

export function newDelivery(epoch: string, branch: string): DeliveryProgress {
  return { epoch, branch, opened: false, fixed: [], resolved: [], merged: [], requests: [] };
}

const stalls = {
  stopped: "你停止了上一次请求",
  request_failed: "上一次请求没有完成",
  branch_changed: "项目已切换到其他分支",
  github: "无法读取 GitHub",
  pr_not_created: "没有创建出 PR",
  pr_closed: "PR 已关闭",
  pr_draft: "PR 仍是草稿",
  conflicts: "有合并冲突，未开启自动解决",
  conflict_limit: `解了 ${String(deliveryAttemptLimit)} 次冲突仍有冲突`,
  ci_failed: "CI 未通过，未开启自动修复",
  ci_limit: `修了 ${String(deliveryAttemptLimit)} 次 CI 仍未通过`,
  no_new_commit: "上一次请求没有推送新提交",
  review: "需要有人审查",
  changes: "审查要求修改",
  merge_blocked: "仓库规则不允许合入",
  merge_behind: "合入前需要先更新分支",
  merge_failed: "合入请求后 PR 仍未合入"
} as const;

const methods = { auto: "仓库默认方式", squash: "squash", merge: "merge commit", rebase: "rebase" } as const;

function requestText(step: DeliveryStep, options: DeliveryOptions, pull?: PullRequest): string {
  const target = pull ? `${pull.repository} PR #${String(pull.number)}` : "";
  switch (step) {
    case "create": return "自动交付：提交未提交的改动，推送当前分支，并为它创建 PR（非草稿）。";
    case "commit": return "自动交付：提交未提交的改动，并推送当前分支。";
    case "ready": return `自动交付：把 ${target} 标记为可审阅：${pull!.url}`;
    case "conflicts": return `自动交付：解决 ${target} 的合并冲突，并推送当前分支：${pull!.url}`;
    case "ci": {
      // 检查名称来自外部，只作为列表项引用。
      const failed = pull!.checks.filter((check) => check.state === "failed").slice(0, 10)
        .map((check) => `- ${check.name.replace(/\s+/gu, " ").slice(0, 120)}${check.url ? ` ${check.url}` : ""}`);
      return [`自动交付：修复 ${target} 未通过的 CI 检查，并推送当前分支：${pull!.url}`, ...failed].join("\n");
    }
    case "merge": return [
      `自动交付：CI 已通过，合入 ${target}：${pull!.url}`,
      `使用${methods[options.method]}，只合入提交 ${pull!.head}。PR 有新提交、检查未通过或需要审查时不要合入，说明原因即可；不要绕过保护规则。`
    ].join("\n");
  }
}

/** lookup 是 observedAt 时刻读到的 PR。progress 不会被修改，返回新的进度。 */
export function decideDelivery(input: {
  options: DeliveryOptions; progress: DeliveryProgress; changes: GitChanges; lookup: PullRequestLookup; observedAt: number; now: number;
}): DeliveryDecision {
  const { options, changes, lookup, now } = input;
  const progress = structuredClone(input.progress);
  const last = progress.requests.at(-1);
  const result = (status: DeliveryStatus): DeliveryDecision => ({ progress, status });
  const stall = (reason: keyof typeof stalls, message: string = stalls[reason]): DeliveryDecision => result({ state: "stalled", reason, message });
  const wait = (target: "ci" | "github"): DeliveryDecision => result({ state: "waiting", for: target });
  const ask = (step: DeliveryStep, attempt: number, pull?: PullRequest): DeliveryDecision => {
    const request: DeliveryRequest = {
      step, attempt, text: requestText(step, options, pull), state: "running", at: now,
      messageId: `delivery-${progress.epoch}-${String(progress.requests.length + 1)}`
    };
    progress.requests.push(request);
    return { progress, request, status: { state: "working", step, attempt } };
  };

  if (last?.state === "running") return result({ state: "working", step: last.step, attempt: last.attempt });
  if (last?.state === "stopped") return stall("stopped");
  if (last?.state === "failed") return stall("request_failed", last.error ? `${stalls.request_failed}：${last.error}` : stalls.request_failed);
  if (changes.branch !== progress.branch) return stall("branch_changed", `项目已离开分支 ${progress.branch}`);
  if (last && input.observedAt < last.at + deliverySettleMs) return wait("github");
  const recent = last !== undefined && now - last.at < deliveryResultGraceMs;

  if (lookup.status === "unavailable") return lookup.reason === "failed" ? wait("github") : stall("github", lookup.message);
  if (lookup.status === "found" && progress.pull === undefined && !last && lookup.pull.state !== "open") progress.previous = lookup.pull.number;
  if (lookup.status === "none" || lookup.pull.number === progress.previous) {
    if (last?.step === "create") return recent ? wait("github") : stall("pr_not_created");
    progress.opened = true;
    return ask("create", 1);
  }
  const { pull } = lookup;
  progress.pull = pull.number;
  if (pull.ci !== "passed") progress.passed = undefined;
  if (pull.state === "merged") return result({ state: "merged" });
  if (pull.state === "closed") return stall("pr_closed");
  if (!progress.opened) {
    progress.opened = true;
    if (changes.files > 0 || changes.unpushed > 0) return ask("commit", 1);
  }
  if (pull.draft) {
    return progress.requests.some((request) => request.step === "ready") ? (recent ? wait("github") : stall("pr_draft")) : ask("ready", 1, pull);
  }
  if (pull.mergeable === "conflict") {
    if (!options.resolveConflicts) return stall("conflicts");
    if (progress.resolved.includes(pull.head)) return recent ? wait("github") : stall("no_new_commit");
    if (progress.resolved.length >= deliveryAttemptLimit) return stall("conflict_limit");
    progress.resolved.push(pull.head);
    return ask("conflicts", progress.resolved.length, pull);
  }
  if (pull.ci === "failed") {
    if (!options.fixCi) return stall("ci_failed");
    if (progress.fixed.includes(pull.head)) return recent ? wait("github") : stall("no_new_commit");
    if (progress.fixed.length >= deliveryAttemptLimit) return stall("ci_limit");
    progress.fixed.push(pull.head);
    return ask("ci", progress.fixed.length, pull);
  }
  if (pull.ci === "running") return wait("ci");
  if (pull.ci === "none") {
    if (progress.unchecked?.head !== pull.head) progress.unchecked = { head: pull.head, since: now };
    if (now - progress.unchecked.since < deliveryNoChecksMs) return wait("ci");
  } else if (progress.passed?.head !== pull.head || progress.passed.checks !== pull.checks.length) {
    progress.passed = { head: pull.head, checks: pull.checks.length, since: now };
  }
  const settled = now - (progress.passed?.since ?? now);
  if (pull.ci === "passed" && settled < deliveryChecksStableMs) return wait("ci");
  if (!options.merge) return result({ state: "ready" });
  if (progress.merged.includes(pull.head)) return recent ? wait("github") : stall("merge_failed");
  if (pull.review) return stall(pull.review === "changes" ? "changes" : "review");
  // 必需的检查还没登记时也是这个状态，先等一阵。
  if (pull.gate === "blocked") return pull.ci === "passed" && settled < deliveryNoChecksMs ? wait("ci") : stall("merge_blocked");
  if (pull.gate === "behind") return stall("merge_behind");
  if (pull.mergeable === "unknown" || pull.gate === "unknown") return wait("github");
  progress.merged.push(pull.head);
  return ask("merge", 1, pull);
}
