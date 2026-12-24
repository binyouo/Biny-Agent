/** Sleep 整理用到的纯函数，移植自 Alma 的 memory-sleep-helpers.ts 与 server-go/internal/memories（language.go、sleephelpers.go）。 */
import type { MemoryEntry, MemorySimilarityPair, MemorySleepRun } from "./memoryTypes.js";

export const maxSleepClusterSize = 50;

/** 今天最近几次整理连续失败达到 threshold 次时停止自动重试；换一天或中间出现非失败记录就重新计数。 */
export function shouldBackOffSleep(runs: readonly Pick<MemorySleepRun, "status" | "startedAt">[], now: Date, threshold = 3): boolean {
  const recent = [...runs].sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt)).slice(0, threshold);
  return recent.length === threshold && recent.every((run) => (
    run.status === "failed" && new Date(run.startedAt).toDateString() === now.toDateString()
  ));
}

/** 记忆保留价值，越大越优先：永久 > 重要度 > 访问次数 > 更新时间。 */
export function sleepSurvivorRank(entry: MemoryEntry): number {
  return (entry.durability === "permanent" ? 1_000_000 : 0)
    + 1_000 * (entry.importance ?? 0)
    + Math.min(entry.accessCount ?? 0, 10_000)
    + Math.floor(Date.parse(entry.updatedAt) / 1_000) / 1_000_000_000;
}

export interface NearDuplicateMerge { keep: MemoryEntry; losers: MemoryEntry[]; }

/**
 * 不经模型就能合并的部分。聚类按较低的下限连通，同一类里可能只有两条几乎相同、其余只是同主题，
 * 所以一条记忆只会因为它自己与保留者近似重复而归档。rest 是剩下的条目，保持原顺序。
 */
export function nearDuplicates(
  cluster: readonly MemoryEntry[],
  isDuplicate: (left: string, right: string) => boolean
): { merges: NearDuplicateMerge[]; rest: MemoryEntry[] } {
  const ranked = [...cluster].sort((left, right) => sleepSurvivorRank(right) - sleepSurvivorRank(left));
  const gone = new Set<string>();
  const merges: NearDuplicateMerge[] = [];
  ranked.forEach((keep, index) => {
    if (gone.has(keep.id)) return;
    const losers = ranked.slice(index + 1).filter((entry) => !gone.has(entry.id) && isDuplicate(keep.id, entry.id));
    if (!losers.length) return;
    for (const entry of losers) gone.add(entry.id);
    merges.push({ keep, losers });
  });
  return { merges, rest: cluster.filter((entry) => !gone.has(entry.id)) };
}

/**
 * 拆开超过 limit 条的聚类。无关记忆之间的相似度取决于向量模型：multilingual-e5-small 下中文记忆两两都在 0.7 以上，
 * 默认下限会把整库连成一类。从最相似的一对开始连接，直到下一对会让某组超过 limit 为止。
 */
export function splitCluster(pairs: readonly MemorySimilarityPair[], limit: number): string[][] {
  const parent = new Map<string, string>();
  const size = new Map<string, number>();
  const find = (id: string): string => {
    if (!parent.has(id)) {
      parent.set(id, id);
      size.set(id, 1);
    }
    let current = id;
    while (parent.get(current) !== current) {
      parent.set(current, parent.get(parent.get(current)!)!);
      current = parent.get(current)!;
    }
    return current;
  };
  const joined = new Set<string>();
  for (const pair of [...pairs].sort((left, right) => right.similarity - left.similarity)) {
    const left = find(pair.leftId);
    const right = find(pair.rightId);
    if (left !== right) {
      const total = size.get(left)! + size.get(right)!;
      if (total > limit) break;
      parent.set(left, right);
      size.set(right, total);
    }
    joined.add(pair.leftId).add(pair.rightId);
  }
  const groups = new Map<string, string[]>();
  for (const id of joined) {
    const root = find(id);
    const group = groups.get(root);
    if (group) group.push(id);
    else groups.set(root, [id]);
  }
  return [...groups.values()];
}

export type MemoryLanguage = "Chinese" | "Japanese" | "Korean";

/** 文本主要用中文、日文还是韩文写成；其他语言返回 undefined。路径、网址、标识符和代码块里的拉丁字母不计入。 */
export function memoryLanguage(text: string): MemoryLanguage | undefined {
  let han = 0;
  let kana = 0;
  let hangul = 0;
  let latin = 0;
  text.split("```").forEach((part, index) => {
    for (const token of part.split(/\s+/u)) {
      const code = index % 2 === 1 || /[/\\._`~=$@{}<>[\]|#]/u.test(token);
      for (const char of token) {
        if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char)) kana += 1;
        else if (/\p{Script=Hangul}/u.test(char)) hangul += 1;
        else if (/\p{Script=Han}/u.test(char)) han += 1;
        else if (!code && /[a-z]/iu.test(char)) latin += 1;
      }
    }
  });
  const cjk = han + kana + hangul;
  // 一个中日韩字符约等于一个词：夹着几个产品名的中文句子仍算中文。
  if (cjk < 4 || cjk * 4 < latin) return undefined;
  if (kana >= 2) return "Japanese";
  return hangul > han ? "Korean" : "Chinese";
}

/** 最近 40 条记忆多数使用的语言；没有哪种中日韩语言多过其他语言时返回 undefined。 */
export function storedMemoriesLanguage(entries: readonly Pick<MemoryEntry, "content" | "createdAt">[]): MemoryLanguage | undefined {
  const votes = new Map<MemoryLanguage | undefined, number>();
  const recent = [...entries].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, 40);
  for (const entry of recent) {
    const language = memoryLanguage(entry.content);
    votes.set(language, (votes.get(language) ?? 0) + 1);
  }
  let best: MemoryLanguage | undefined;
  for (const language of ["Chinese", "Japanese", "Korean"] as const) {
    if ((votes.get(language) ?? 0) > (votes.get(best) ?? 0)) best = language;
  }
  return best;
}
