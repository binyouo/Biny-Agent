import path from "node:path";
import { LocalMemory } from "../agent/context/LocalMemory.js";
import type {
  ActivityAnalyzerDeps,
  ActivityMemoryCandidate,
  ActivityMemoryWriteContext
} from "./analyzer.js";
import { activityMemoryInput } from "./memoryInput.js";
import type { MemoryEntry } from "../agent/context/memoryTypes.js";

export interface ActivityMemoryPipelineOptions {
  workspaceRoot: string;
  resolveWorkspace?: (project: string | undefined) => Promise<string | undefined>;
  skipUnknownWorkspace?: boolean;
  indexEntry?: (entry: MemoryEntry) => Promise<void>;
  findSimilarEntries?: NonNullable<ConstructorParameters<typeof LocalMemory>[7]>;
  requireSemantic?: boolean;
}

export interface ActivityMemoryPipeline {
  writeMemories: NonNullable<ActivityAnalyzerDeps["writeMemories"]>;
}

/** 模型给出的项目可能是显示名、文件夹名或路径，大小写也不固定。同名的有多个时不猜，返回空。 */
export function matchActivityProject<T extends { name: string; path: string; missing: boolean }>(name: string | undefined, projects: readonly T[]): T | undefined {
  const wanted = name?.trim().toLocaleLowerCase();
  if (!wanted) return undefined;
  const available = projects.filter((project) => !project.missing);
  for (const matches of [
    path.isAbsolute(wanted) ? available.filter((project) => path.resolve(project.path).toLocaleLowerCase() === path.resolve(wanted)) : [],
    available.filter((project) => project.name.trim().toLocaleLowerCase() === wanted),
    available.filter((project) => path.basename(project.path).toLocaleLowerCase() === wanted)
  ]) {
    if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  }
  return undefined;
}

export async function createActivityMemoryPipeline(options: ActivityMemoryPipelineOptions): Promise<ActivityMemoryPipeline> {
  const writeMemories = async (
    candidates: readonly ActivityMemoryCandidate[],
    context: ActivityMemoryWriteContext
  ): Promise<void> => {
    context.signal?.throwIfAborted();
    const workspaceRoot = await options.resolveWorkspace?.(context.project);
    let hadFailedCandidate = false;
    for (const candidate of candidates) {
      await context.checkpoint?.();
      context.signal?.throwIfAborted();
      if (workspaceRoot === undefined && options.skipUnknownWorkspace === true && candidate.type !== "user") {
        console.error("[ActivityMemoryPipeline] project memory skipped because workspace is unknown", context.sessionId);
        continue;
      }
      const memory = new LocalMemory(workspaceRoot ?? options.workspaceRoot, () => context.model, undefined, 5, undefined, undefined, options.indexEntry === undefined ? undefined : { indexEntry: options.indexEntry }, options.findSimilarEntries);
      let deferred = false;
      try {
        const input = activityMemoryInput(candidate, context);
        const result = await memory.writeAutoEntry(input, {
          signal: context.signal,
          checkpoint: context.checkpoint,
          now: new Date(context.analyzedAt),
          requireSemantic: options.requireSemantic !== false
        });
        deferred = result.deferred === true;
      } catch (error) {
        await context.checkpoint?.();
        context.signal?.throwIfAborted();
        if (error instanceof Error && error.name === "AbortError") throw error;
        hadFailedCandidate = true;
        console.error("[ActivityMemoryPipeline] memory candidate write failed", context.sessionId);
      } finally {
        memory.close();
      }
      if (deferred) hadFailedCandidate = true;
    }
    if (hadFailedCandidate) throw new Error("语义检索暂不可用、写入判断或存储失败，部分活动记忆未写入。");
  };

  return { writeMemories };
}
