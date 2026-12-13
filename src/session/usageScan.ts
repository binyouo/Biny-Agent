/**
 * 全局用量扫描：只从 session JSONL 里取用量相关的控制面字段。
 *
 * `biny usage` 只需要两样东西：带用量的事件、以及它们的运行事件 ID（跨文件去重）。
 * 完整解析会用 Zod 校验每一行，但本地历史里绝大多数字节是消息正文和工具结果，与用量无关。
 *
 * 所以这里先在字节层面筛出候选行，只对命中的行做 `JSON.parse`。代价是无关行不再被校验：
 * 与完整解析相比，一份内容损坏但与用量无关的 session 不会再让整份用量报告失败。读取与
 * 文件绑定校验仍由 `readBoundSessionBytes` 完成，这里只处理已经通过校验的字节。
 */
import type { SessionUsage } from "./recorder.js";

/**
 * 按文件内顺序排列的一条带用量的事件贡献。
 *
 * 只保留带用量的事件：运行事件 ID 的去重效果只体现在“这条用量算不算”上，没有用量的同名事件
 * 被丢弃与否都不影响汇总结果。这样派生缓存里不必保存整份历史的全部事件 ID。
 */
export interface UsageContribution {
  eventId?: string;
  usage: SessionUsage[];
}

export interface UsageScanResult {
  contributions: UsageContribution[];
  /** 候选行里 JSON 无法解析的行数；调用方据此判定该文件不可缓存。 */
  invalidLines: number;
}

/**
 * 与 `JSON.stringify` 的输出严格对应。`"preparationUsage"` 和 `"relatedUsage"` 都以 `Usage":`
 * 结尾，所以两条标记就能覆盖三类字段；同一行命中多个标记只解析一次。
 */
const usageMarkers = ['"usage":', 'Usage":'].map((marker) => Buffer.from(marker, "utf8"));
const newline = 0x0a;

export function scanUsageContributions(bytes: Buffer): UsageScanResult {
  // 只记录命中的行首偏移，顺序由行首偏移排序恢复。
  const candidateStarts: number[] = [];
  for (const marker of usageMarkers) {
    let hit = bytes.indexOf(marker);
    while (hit !== -1) {
      candidateStarts.push(bytes.lastIndexOf(newline, hit) + 1);
      const lineEnd = bytes.indexOf(newline, hit);
      if (lineEnd === -1) break;
      hit = bytes.indexOf(marker, lineEnd + 1);
    }
  }
  candidateStarts.sort((left, right) => left - right);

  const contributions: UsageContribution[] = [];
  let invalidLines = 0;
  let previousStart = -1;
  for (const start of candidateStarts) {
    if (start === previousStart) continue;
    previousStart = start;
    const end = bytes.indexOf(newline, start);
    const text = bytes.toString("utf8", start, end === -1 ? bytes.length : end);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      invalidLines += 1;
      continue;
    }
    const contribution = contributionOf(parsed);
    if (contribution) contributions.push(contribution);
  }
  return { contributions, invalidLines };
}

function contributionOf(parsed: unknown): UsageContribution | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const event = parsed as Record<string, unknown>;
  const usage: SessionUsage[] = [];
  // 与 `sessionUsage` 的取值口径一致：assistant 的单条 usage、user 的 preparationUsage，
  // 以及任意事件上的 relatedUsage。字段不是对象时按“没有用量”处理，不让单条脏数据中断汇总。
  if (event.type === "assistant_message" && isUsage(event.usage)) usage.push(event.usage);
  if (event.type === "user_message" && Array.isArray(event.preparationUsage)) {
    for (const entry of event.preparationUsage) if (isUsage(entry)) usage.push(entry);
  }
  if (Array.isArray(event.relatedUsage)) {
    for (const entry of event.relatedUsage) if (isUsage(entry)) usage.push(entry);
  }
  if (usage.length === 0) return undefined;
  return { eventId: runtimeEventId(event.runtime), usage };
}

function runtimeEventId(runtime: unknown): string | undefined {
  if (typeof runtime !== "object" || runtime === null || Array.isArray(runtime)) return undefined;
  const eventId = (runtime as Record<string, unknown>).eventId;
  return typeof eventId === "string" && eventId ? eventId : undefined;
}

function isUsage(value: unknown): value is SessionUsage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
