import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { AgentMessage, AgentModel, ModelRequestContext, ModelRequestObserver } from "../core/types.js";
import { globalConfigDir } from "../../config/paths.js";
import { generateNativeText } from "../../llm/nativeJson.js";
import type { ModelUsageObserver, UsageModelInfoResolver } from "../../observability/usage.js";
import { redactSecrets } from "../../utils/secrets.js";
import { isActivityMemory } from "../../activity/modelContext.js";
import {
  memoryVisibleInWorkspace,
  normalizeMemoryOriginAnchors,
  sanitizeMemoryEntryInput
} from "./memoryFormat.js";
import { memoryLanguage, storedMemoriesLanguage } from "./memorySleepHelpers.js";
import { rankByWords } from "./memoryWords.js";
import { MemoryStorage, StaleMemoryDecisionError } from "./memoryStorage.js";
import { memoryExtractionPrompt, memoryTimeAnchorInstruction, temporaryMemoryCleanupPrompt, parseMemoryOperations, recentMemoryConversation, type MemoryOperation, type ExtractedMemory } from "./memoryExtraction.js";
import {
  type MemoryDerivedIndexSink,
  type MemoryClearResult,
  type MemoryArchiveEntriesResult,
  type MemoryArchiveChain,
  type MemoryArchiveReason,
  type MemoryArchiveResult,
  type MemoryBulkArchiveResult,
  type MemoryDeleteResult,
  type MemoryEntriesResult,
  type MemoryEntry,
  type MemoryEntryInput,
  type MemoryEntryPatch,
  type MemoryOriginAnchor,
  type MemoryOriginFilter,
  type MemoryListOptions,
  type MemoryMatch,
  type MemoryMutationOptions,
  type MemoryOverview,
  type MemoryReadOptions,
  type MemorySimilarEntrySearch,
  type MemoryWriteResult
} from "./memoryTypes.js";

const memoryModelTimeoutMs = 30_000;

export class LocalMemory {
  private readonly storage: MemoryStorage;
  private readonly recallLimitSource: number | (() => number);

  constructor(
    private readonly workspaceRoot: string,
    private readonly getToolModel: () => AgentModel,
    private readonly onUsage: ModelUsageObserver = () => undefined,
    recallLimit: number | (() => number) = 3,
    private readonly onModelRequest: ModelRequestObserver = () => undefined,
    private readonly getModelRequestContext: () => ModelRequestContext | undefined = () => undefined,
    private readonly derivedIndex?: Pick<MemoryDerivedIndexSink, "indexEntry" | "removeEntries">,
    private readonly findSimilarEntries?: MemorySimilarEntrySearch,
    storageOptions: { agentDir?: string } = {},
    private readonly getUsageModelInfo?: UsageModelInfoResolver
  ) {
    this.recallLimitSource = recallLimit;
    this.storage = new MemoryStorage(workspaceRoot, storageOptions);
  }

  get recallLimit(): number {
    return typeof this.recallLimitSource === "function"
      ? this.recallLimitSource()
      : this.recallLimitSource;
  }

  close(): void {
    this.storage.close();
  }

  async getOverview(options: MemoryReadOptions = {}): Promise<MemoryOverview> {
    return await this.storage.getOverview(options);
  }
  async listMemoryEntries(options: MemoryListOptions = {}): Promise<MemoryEntriesResult> {
    return await this.storage.listEntries(options);
  }

  async getEntry(id: string, options: MemoryReadOptions = {}): Promise<MemoryEntry | undefined> {
    return await this.storage.getEntry(id, options);
  }

  async resolveArchiveChains(archiveIds: readonly string[], options: MemoryReadOptions = {}): Promise<Record<string, MemoryArchiveChain>> {
    return await this.storage.resolveArchiveChains(archiveIds, options);
  }

  async writeEntry(input: MemoryEntryInput, options: MemoryMutationOptions = {}): Promise<MemoryWriteResult> {
    const result = await this.storage.writeEntry(input, options);
    if (result.written && result.entry) await this.syncDerivedEntry(result.entry);
    return result;
  }

  async writeAutoEntry(
    input: MemoryEntryInput,
    options: MemoryMutationOptions & { checkpoint?: () => Promise<void>; model?: AgentModel } = {}
  ): Promise<MemoryWriteResult> {
    await options.checkpoint?.();
    options.signal?.throwIfAborted();
    const safe = sanitizeMemoryEntryInput(input);
    const person = parsePersonMemory(safe.content);
    if (person) {
      await this.appendPersonMemory(person.name, person.fact, options.signal, options.checkpoint);
      return { written: false, revision: (await this.getOverview({ signal: options.signal })).storeRevision };
    }
    const candidates = await this.findRelatedEntries(safe.content, 5, 0.3, options.signal, safe.userId ?? null, safe.workspaceId ?? null);
    await options.checkpoint?.();
    const duplicate = candidates.length
      ? await this.findDuplicateMemory(safe, candidates, options.signal, options.model)
      : undefined;
    await options.checkpoint?.();
    options.signal?.throwIfAborted();
    try {
      if (duplicate) {
        const target = candidates[duplicate.index];
        const current = target ? await this.getEntry(target.id, { activeOnly: true, signal: options.signal }) : undefined;
        if (target && (!current || current.revision !== target.revision)) throw new StaleMemoryDecisionError();
        return { written: false, entry: current, path: current ? `memory://${current.id}` : undefined,
          revision: (await this.getOverview({ signal: options.signal })).storeRevision };
      }
      return await this.writeEntry(safe, { ...options, expectedEntries: [...(options.expectedEntries ?? []), ...candidates] });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof StaleMemoryDecisionError)) throw error;
      return { written: false, deferred: true, revision: (await this.getOverview({ signal: options.signal })).storeRevision };
    }
  }

  async updateEntry(id: string, patch: MemoryEntryPatch, options: MemoryMutationOptions = {}): Promise<MemoryWriteResult> {
    const result = await this.storage.updateEntry(id, patch, options);
    if (result.written && result.entry) {
      if (result.entry.archivedAt === undefined) {
        await this.syncDerivedEntry(result.entry);
      }
    }
    return result;
  }

  async archiveEntry(id: string, archived: boolean, options: MemoryMutationOptions = {}): Promise<MemoryArchiveResult> {
    const result = await this.storage.archiveEntry(id, archived, options);
    if (archived) await this.removeDerivedEntries([id]);
    else if (result.entry) await this.syncDerivedEntry(result.entry);
    return result;
  }

  async archiveEntries(
    ids: readonly string[],
    reason: MemoryArchiveReason,
    options: MemoryMutationOptions & { mergedInto?: string } = {}
  ): Promise<MemoryBulkArchiveResult> {
    const result = await this.storage.archiveEntries(ids, reason, options);
    if (result.archived) await this.removeDerivedEntries(result.entries.map((entry) => entry.originalId ?? entry.id));
    return result;
  }

  async listArchivedEntries(options: MemoryListOptions = {}): Promise<MemoryArchiveEntriesResult> {
    return await this.storage.listArchivedEntries(options);
  }

  async deleteEntryById(id: string, options: MemoryMutationOptions = {}): Promise<MemoryDeleteResult> {
    const result = await this.storage.deleteEntry(id, options);
    if (result.deleted && result.entry?.archivedAt === undefined) await this.removeDerivedEntries([id]);
    return result;
  }

  async clearAllEntries(options: MemoryMutationOptions & { origin?: MemoryOriginFilter } = {}): Promise<MemoryClearResult> {
    const { deletedIds, ...result } = await this.storage.clearAll(options);
    if (deletedIds.length) await this.removeDerivedEntries(deletedIds);
    return result;
  }

  async clearThreadEntries(threadId: string, options: MemoryMutationOptions = {}): Promise<MemoryClearResult> {
    const { deletedIds, ...result } = await this.storage.clearThread(threadId, options);
    if (deletedIds.length) await this.removeDerivedEntries(deletedIds);
    return result;
  }

  private async syncDerivedEntry(entry: MemoryEntry): Promise<void> {
    try {
      await this.derivedIndex?.indexEntry(entry);
    } catch {}
  }

  private async removeDerivedEntries(entryIds: readonly string[]): Promise<void> {
    try {
      await this.derivedIndex?.removeEntries?.(entryIds);
    } catch {}
  }

  async recordRecallUsage(ids: string[], options: MemoryReadOptions & { now?: Date } = {}): Promise<void> {
    await this.storage.recordRecallUsage(ids, options);
  }

  async summarizeAndStoreMemories(
    messages: readonly AgentMessage[],
    options: {
      sessionId: string;
      turnId: string;
      messageId?: string;
      userId?: string;
      workspaceId?: string;
      originAnchors?: MemoryOriginAnchor[];
      runId: string;
      signal?: AbortSignal;
      now?: Date;
      onMemoryWritten?: (entry: MemoryEntry) => Promise<void>;
      /** 记忆工具模型出错时代替它的对话模型。 */
      fallbackModel?: () => AgentModel | undefined;
      /** 记忆工具模型的结果；failure 有值时表示它出错了，stoodIn 是代替它完成提取的模型。 */
      onModelOutcome?: (failure?: { model: string; error: unknown; stoodIn?: string }) => Promise<void>;
    }
  ): Promise<{ created: ExtractedMemory[]; deleted: ExtractedMemory[]; failed?: boolean }> {
    options.signal?.throwIfAborted();
    const recentMessages = recentMemoryConversation(messages);
    if (recentMessages.length < 2) return { created: [], deleted: [] };
    const originAnchors = normalizeMemoryOriginAnchors(options.originAnchors);
    const extracted = await this.extractMemoryOperations(recentMessages, options);
    if (!extracted) return { created: [], deleted: [], failed: true };
    const { operations, model } = extracted;

    const now = options.now ?? new Date();
    const deleted: ExtractedMemory[] = [];
    const created: ExtractedMemory[] = [];
    for (const { content: description } of operations.filter((operation) => operation.operation === "delete")) {
      options.signal?.throwIfAborted();
      try {
        deleted.push(...await this.deleteMemoryByDescription(description, options.signal, now, options.userId ?? null, model));
      } catch {
        options.signal?.throwIfAborted();
      }
    }
    for (const proposal of operations.filter((operation) => operation.operation === "add")) {
      options.signal?.throwIfAborted();
      try {
        const content = proposal.content.trim();
        if (!content) continue;
        const result = await this.writeAutoEntry({
          content,
          source: "auto",
          threadId: options.sessionId,
          messageId: options.messageId,
          userId: options.userId,
          workspaceId: options.workspaceId,
          tags: ["conversation-summary"],
          durability: proposal.durability,
          originAnchors
        }, { signal: options.signal, now, model });
        if (result.written) {
          created.push({ id: result.entry!.id, content: result.entry!.content });
          await options.onMemoryWritten?.(result.entry!);
        }
      } catch {
        options.signal?.throwIfAborted();
      }
    }
    deleted.push(...await this.cleanupTemporaryMemories(
      formatMemoryExtractionMessages(recentMessages), now, options.signal, options.userId ?? null, options.workspaceId, model
    ));
    return { created, deleted };
  }

  /** 先请记忆工具模型提取，出错时改用对话模型；都没有成功时返回 undefined。 */
  private async extractMemoryOperations(
    messages: readonly AgentMessage[],
    options: Pick<Parameters<LocalMemory["summarizeAndStoreMemories"]>[1], "signal" | "fallbackModel" | "onModelOutcome">
  ): Promise<{ operations: MemoryOperation[]; model: AgentModel } | undefined> {
    const systemPrompt = memoryExtractionPrompt + await this.languageInstruction(messages, options.signal);
    const content = "Extract memories from this conversation:\n\n" + formatMemoryExtractionMessages(messages);
    const extract = async (model: AgentModel) => ({
      operations: parseMemoryOperations(await this.askModel(model, content, options.signal, systemPrompt)), model
    });
    let chosen: AgentModel | undefined;
    let failure: { model: string; error: unknown };
    try {
      chosen = this.getToolModel();
      const result = await extract(chosen);
      await options.onModelOutcome?.();
      return result;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      failure = { model: chosen?.modelId ?? "", error };
    }
    let result: { operations: MemoryOperation[]; model: AgentModel } | undefined;
    try {
      const fallback = options.fallbackModel?.();
      if (fallback && !(chosen && fallback.provider === chosen.provider && fallback.modelId === chosen.modelId)) result = await extract(fallback);
    } catch {
      options.signal?.throwIfAborted();
    }
    await options.onModelOutcome?.({ ...failure, stoodIn: result?.model.modelId });
    return result;
  }

  /** 用户用中文、日文或韩文时要求记忆沿用；这几条消息看不出来时，以已有记忆多数使用的语言为准。 */
  private async languageInstruction(messages: readonly AgentMessage[], signal?: AbortSignal): Promise<string> {
    const language = memoryLanguage(formatMemoryExtractionMessages(messages.filter((message) => message.role === "user")))
      ?? memoryLanguage(formatMemoryExtractionMessages(messages))
      ?? storedMemoriesLanguage((await this.listMemoryEntries({ signal })).entries);
    return language === undefined ? "" : `\n\nLANGUAGE: The user writes in ${language}. Write every memory's "content" in ${language}, not English, keeping names, code, file paths and product names as they are.`;
  }

  private async askModel(model: AgentModel, content: string, signal?: AbortSignal, systemPrompt?: string): Promise<string> {
    // 请求期间用户可能换模型或改价格，用量按发出请求时的模型计算。
    const usageModel = this.getUsageModelInfo?.(model);
    const response = await generateNativeText(model, [{ role: "user", content }], {
      systemPrompt,
      signal,
      timeoutMs: memoryModelTimeoutMs,
      onRequestMetrics: this.onModelRequest,
      requestContext: { ...(this.getModelRequestContext() ?? {}), operation: "memory" }
    });
    if (response.usage) await this.onUsage(response.usage, "memory", usageModel);
    signal?.throwIfAborted();
    return response.text;
  }

  /** 与 query 相关的已有记忆；嵌入模型不可用或索引不完整时按文字查找。 */
  private async findRelatedEntries(
    query: string,
    limit: number,
    minimumSimilarity: number,
    signal?: AbortSignal,
    userId?: string | null,
    workspaceId?: string | null
  ): Promise<MemoryEntry[]> {
    const inScope = (entry: MemoryEntry) => (userId === undefined || entry.userId === (userId ?? undefined))
      && memoryVisibleInWorkspace(entry, workspaceId);
    let similar: MemoryEntry[] | undefined;
    try {
      similar = await this.findSimilarEntries?.(query, { limit, minimumSimilarity, signal, userId, workspaceId });
    } catch {
      signal?.throwIfAborted();
    }
    const related = similar?.filter(inScope)
      ?? rankByWords(query, (await this.listMemoryEntries({ signal })).entries.filter(inScope)).slice(0, limit).map(({ entry }) => entry);
    if (related.length) await this.recordRecallUsage(related.map((entry) => entry.id), { signal });
    return related;
  }

  private async findDuplicateMemory(
    proposed: MemoryEntryInput,
    candidates: readonly MemoryEntry[],
    signal?: AbortSignal,
    model?: AgentModel
  ): Promise<{ index: number } | undefined> {
    const existing = candidates.map((entry, index) => `${index + 1}. ${entry.durability === "temporary" ? "[temporary]" : "[permanent]"} ${entry.content} ${memorySourceDescription(entry)}`).join("\n");
    const prompt = `${memoryTimeAnchorInstruction}\n\nNew memory to add: "${proposed.content}" ${memorySourceDescription({ createdAt: new Date().toISOString(), originAnchors: proposed.originAnchors })}\n\nExisting memories in the database:\n${existing}\n\nIs the new memory essentially a duplicate of any existing memory? Consider it a duplicate if ANY of these hold:\n- It carries the same core fact (even if worded differently).\n- It is a subset of an existing memory (the existing one already implies it) — adding it would be redundant.\n- It is a vaguer or noisier restatement of an existing, cleaner memory.\n\nIt is NOT a duplicate if it adds a materially new fact, constraint, or detail not present in any existing memory.\n\nRespond with ONLY a JSON object:\n- If duplicate: {"isDuplicate": true, "reason": "brief explanation", "duplicateOf": <number>}\n- If not duplicate: {"isDuplicate": false}\n\nPrefer keeping the store clean: when the new memory adds no genuinely new information, mark it a duplicate.`;
    try {
      const text = await this.askModel(model ?? this.getToolModel(), prompt, signal);
      const object = text.match(/\{[\s\S]*\}/u);
      if (!object) return undefined;
      const decision: unknown = JSON.parse(object[0]);
      if (typeof decision !== "object" || decision === null || !("isDuplicate" in decision) || decision.isDuplicate !== true) return undefined;
      const index = "duplicateOf" in decision && typeof decision.duplicateOf === "number" ? decision.duplicateOf - 1 : -1;
      return { index };
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }

  private async deleteMemoryByDescription(description: string, signal: AbortSignal | undefined, now: Date, userId: string | null, model: AgentModel): Promise<ExtractedMemory[]> {
    if (!description.trim()) return [];
    // 其他项目的记忆也会被召回，所以要求忘记时不限项目。
    const candidates = await this.findRelatedEntries(description.trim(), 10, 0, signal, userId);
    if (!candidates.length) return [];
    const selectedIndexes = await this.selectMemoryDeletionCandidates(description, candidates, model, signal);
    const deleted: ExtractedMemory[] = [];
    for (const index of selectedIndexes) {
      signal?.throwIfAborted();
      const entry = candidates[index - 1];
      if (!entry) continue;
      try {
        const result = await this.deleteEntryById(entry.id, { signal, now, expectedEntries: [entry] });
        if (result.deleted) deleted.push({ id: entry.id, content: entry.content });
      } catch {
        signal?.throwIfAborted();
      }
    }
    return deleted;
  }

  private async selectMemoryDeletionCandidates(
    description: string,
    candidates: readonly MemoryEntry[],
    model: AgentModel,
    signal?: AbortSignal
  ): Promise<number[]> {
    const prompt = `The user wants to delete memories about: "${description}"\n\nHere are the candidate memories from the database:\n${candidates.map((entry, index) => `${index + 1}. ${entry.durability === "temporary" ? "[temporary]" : "[permanent]"} ${entry.content}`).join("\n")}\n\nWhich memories should be deleted? Respond with ONLY a JSON array of the numbers (1-indexed) of memories that should be deleted.\nIf none should be deleted, respond with [].\nExample response: [1, 3, 5] or []\n\nBe precise - only select memories that truly match what the user wants to delete.`;
    try {
      const text = await this.askModel(model, prompt, signal);
      const array = text.match(/\[[\d,\s]*\]/u);
      if (!array) return [];
      const parsed: unknown = JSON.parse(array[0]);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((index): index is number => typeof index === "number" && index >= 1 && index <= candidates.length);
    } catch {
      signal?.throwIfAborted();
      return [];
    }
  }

  private async cleanupTemporaryMemories(
    conversation: string, now: Date, signal: AbortSignal | undefined, userId: string | null, workspaceId: string | undefined, model: AgentModel
  ): Promise<ExtractedMemory[]> {
    let candidates: MemoryEntry[];
    try {
      candidates = await this.findRelatedEntries(conversation, 20, 0.3, signal, userId, workspaceId);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      return [];
    }
    const temporary = candidates.filter((entry) => entry.durability === "temporary");
    if (!temporary.length) return [];
    const formatDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${date.toLocaleTimeString()}`;
    const memories = temporary.map((entry) => `- id: "${entry.id}", created: "${formatDate(new Date(entry.createdAt))}", content: "${entry.content}"`).join("\n");
    const prompt = `Current date and time: ${formatDate(now)}\n\nCurrent conversation context:\n${conversation}\n\nTemporary memories related to this conversation:\n${memories}`;
    let selected: unknown[];
    try {
      const text = await this.askModel(model, prompt, signal, temporaryMemoryCleanupPrompt);
      const array = text.match(/\[[\s\S]*?\]/u);
      if (!array) return [];
      const parsed: unknown = JSON.parse(array[0]);
      if (!Array.isArray(parsed)) return [];
      selected = parsed;
    } catch {
      signal?.throwIfAborted();
      return [];
    }
    const deleted: ExtractedMemory[] = [];
    for (const id of selected) {
      const entry = temporary.find((candidate) => candidate.id === id);
      if (!entry) continue;
      signal?.throwIfAborted();
      try {
        const result = await this.deleteEntryById(entry.id, { signal, now, expectedEntries: [entry] });
        if (result.deleted) deleted.push({ id: entry.id, content: entry.content });
      } catch {
        signal?.throwIfAborted();
      }
    }
    return deleted;
  }

  private async appendPersonMemory(name: string, fact: string, signal?: AbortSignal,
    checkpoint?: () => Promise<void>): Promise<void> {
    signal?.throwIfAborted();
    const safeName = sanitizePersonFileName(name);
    if (!safeName) return;
    const peopleRoot = path.join(globalConfigDir(), "people");
    await mkdir(peopleRoot, { recursive: true, mode: 0o700 });
    await checkpoint?.();
    await appendFile(
      path.join(peopleRoot, `${safeName}.md`),
      `- ${redactSecrets(fact).replace(/\s+/gu, " ").trim()}\n`,
      { encoding: "utf8", mode: 0o600 }
    );
  }

}

interface PersonMemory {
  name: string;
  fact: string;
}

function parsePersonMemory(summary: string): PersonMemory | undefined {
  const match = /^PERSON:\s*([^:\n]{1,120}):\s*(.{1,2000})$/su.exec(summary.trim());
  if (!match?.[1] || !match[2]?.trim()) return undefined;
  return { name: match[1].trim(), fact: match[2].trim() };
}

function sanitizePersonFileName(name: string): string {
  return name
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-{2,}/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "")
    .slice(0, 80)
    .replace(/[._-]+$/gu, "");
}

const otherProjectRule = "A memory marked \"from another project\" is about that other project (possibly a sibling repo of the same product): never apply it to this project or answer this project's questions from it; check this workspace's own files instead.";

export function formatMemoryMatches(matches: Array<Pick<MemoryMatch, "entry" | "excerpt" | "project" | "server">>): string {
  const served = matches.filter((match) => match.server !== undefined);
  const local = matches.filter((match) => match.server === undefined);
  const sections: string[] = [];
  if (served.length) {
    const server = served[0]!.server!;
    sections.push([
      "## Relevant Memories",
      `The following are memories from ${server}, the memory the user chose, relevant to their message:`,
      ...served.length === 1 ? [served[0]!.excerpt] : served.map((match, index) => `${String(index + 1)}. ${match.excerpt}`),
      `Use these memories to give more personal and contextual answers. They are only what was found for this message, not everything ${server} remembers: when you need more, or something should be remembered, use ${server}'s own memory tools.`
    ].join("\n"));
  }
  if (local.length) {
    sections.push([
      served.length ? "## Relevant Memories From Screen Activity" : "## Relevant Memories",
      memoryTimeAnchorInstruction,
      "Only a subset of relevant memories is shown. Search with biny memory search for missing facts.",
      ...local.some((match) => match.project === "other") ? [otherProjectRule] : [],
      ...local.map(formatMemoryMatch)
    ].join("\n"));
  }
  return sections.join("\n\n");
}

function formatMemoryMatch(match: Pick<MemoryMatch, "entry" | "excerpt" | "project">): string {
  const tags = match.entry.tags.filter((tag) => tag && tag !== "conversation-summary");
  const source = match.entry.originAnchors?.length
    ? `source-message anchors: ${JSON.stringify(match.entry.originAnchors)}`
    : "original message time/timezone unknown";
  const temporal = match.entry.durability === "temporary" ? "[temporary; may be outdated] " : "";
  const origin = (isActivityMemory(match.entry) ? " (from screen activity)" : "")
    + (match.project === "same" ? " (this project)" : match.project === "other" ? " (from another project)" : "");
  return `- ${temporal}${match.excerpt}${tags.length ? ` [tags: ${tags.join(", ")}]` : ""}${origin} [Memory saved-at: ${match.entry.createdAt}; ${source}; saved-at is NOT event/due/completion time.]`;
}

function formatMemoryExtractionMessages(messages: readonly AgentMessage[]): string {
  return messages.map((message) => {
    const content = message.role === "user" ? message.originalContent ?? message.content : message.content;
    const text = typeof content === "string" ? content : content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    return `${message.role}: ${redactSecrets(text)}`;
  }).join("\n\n");
}

export { redactSecrets };
export type {
  MemoryBudgetOmission,
  MemoryArchiveReason,
  MemoryClearResult,
  MemoryBulkArchiveResult,
  MemoryDeleteResult,
  MemoryEntriesResult,
  MemoryEntry,
  MemoryEntryInput,
  MemoryDurability,
  MemoryListOptions,
  MemoryMaintenanceOptions,
  MemoryMaintenanceResult,
  MemoryMaintenanceStatus,
  MemoryMatch,
  MemoryMutationOptions,
  MemoryOmissionReason,
  MemoryOverview,
  MemoryReadOptions,
  MemoryRecallReport,
  MemorySearchOptions,
  MemorySearchResult,
  MemorySimilarityPair,
  MemoryWriteResult
} from "./memoryTypes.js";

function memorySourceDescription(entry: { createdAt: string; originAnchors?: MemoryOriginAnchor[] }): string {
  const anchors = entry.originAnchors;
  return `[Memory saved-at: ${entry.createdAt}; ${anchors?.length ? `source-message anchors: ${JSON.stringify(anchors)}` : "original message time/timezone unknown"}; saved-at is NOT event/due/completion time.]`;
}
