import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { AgentMessage, AgentModel, ModelRequestContext, ModelRequestObserver } from "../core/types.js";
import { globalConfigDir } from "../../config/paths.js";
import { generateNativeText } from "../../llm/nativeJson.js";
import type { ModelUsageObserver, UsageModelInfoResolver } from "../../observability/usage.js";
import { redactSecrets } from "../../utils/secrets.js";
import {
  memoryVisibleInWorkspace,
  normalizeMemoryOriginAnchors,
  sanitizeMemoryEntryInput
} from "./memoryFormat.js";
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
    options: MemoryMutationOptions & { requireSemantic?: boolean; checkpoint?: () => Promise<void> } = {}
  ): Promise<MemoryWriteResult> {
    await options.checkpoint?.();
    options.signal?.throwIfAborted();
    const safe = sanitizeMemoryEntryInput(input);
    const person = parsePersonMemory(safe.content);
    if (person) {
      await this.appendPersonMemory(person.name, person.fact, options.signal, options.checkpoint);
      return { written: false, revision: (await this.getOverview({ signal: options.signal })).storeRevision };
    }
    const candidates = await this.findSemanticMemoryEntries(safe.content, 5, 0.3, options.signal, safe.userId ?? null, safe.workspaceId ?? null);
    await options.checkpoint?.();
    if (options.requireSemantic && candidates === undefined) {
      return { written: false, deferred: true, revision: (await this.getOverview({ signal: options.signal })).storeRevision };
    }
    const duplicate = candidates?.length
      ? await this.findDuplicateMemory(safe, candidates, options.signal)
      : undefined;
    await options.checkpoint?.();
    options.signal?.throwIfAborted();
    try {
      if (duplicate) {
        const target = candidates?.[duplicate.index];
        const current = target ? await this.getEntry(target.id, { activeOnly: true, signal: options.signal }) : undefined;
        if (target && (!current || current.revision !== target.revision)) throw new StaleMemoryDecisionError();
        return { written: false, entry: current, path: current ? `memory://${current.id}` : undefined,
          revision: (await this.getOverview({ signal: options.signal })).storeRevision };
      }
      return await this.writeEntry(safe, { ...options, expectedEntries: [...(options.expectedEntries ?? []), ...(candidates ?? [])] });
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

  async clearAllEntries(options: MemoryMutationOptions = {}): Promise<MemoryClearResult> {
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
    }
  ): Promise<{ created: ExtractedMemory[]; deleted: ExtractedMemory[] }> {
    options.signal?.throwIfAborted();
    const recentMessages = recentMemoryConversation(messages);
    if (recentMessages.length < 2) return { created: [], deleted: [] };
    const originAnchors = normalizeMemoryOriginAnchors(options.originAnchors);
    let operations: MemoryOperation[];
    try {
      const model = this.getToolModel();
      const usageModel = this.getUsageModelInfo?.(model);
      const response = await generateNativeText(model, [{
        role: "user",
        content: "Extract memories from this conversation:\n\n" + formatMemoryExtractionMessages(recentMessages)
      }], {
        systemPrompt: memoryExtractionPrompt,
        signal: options.signal,
        timeoutMs: memoryModelTimeoutMs,
        onRequestMetrics: this.onModelRequest,
        requestContext: { ...(this.getModelRequestContext() ?? {}), operation: "memory" }
      });
      if (response.usage) await this.onUsage(response.usage, "memory", usageModel);
      operations = parseMemoryOperations(response.text);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      return { created: [], deleted: [] };
    }

    const now = options.now ?? new Date();
    const deleted: ExtractedMemory[] = [];
    const created: ExtractedMemory[] = [];
    for (const { content: description } of operations.filter((operation) => operation.operation === "delete")) {
      options.signal?.throwIfAborted();
      try {
        deleted.push(...await this.deleteMemoryByDescription(description, options.signal, now, options.userId ?? null, options.workspaceId));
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
        }, { signal: options.signal, now, requireSemantic: true });
        if (result.written) {
          created.push({ id: result.entry!.id, content: result.entry!.content });
          await options.onMemoryWritten?.(result.entry!);
        }
      } catch {
        options.signal?.throwIfAborted();
      }
    }
    deleted.push(...await this.cleanupTemporaryMemories(
      formatMemoryExtractionMessages(recentMessages), now, options.signal, options.userId ?? null, options.workspaceId
    ));
    return { created, deleted };
  }

  private async findSemanticMemoryEntries(
    query: string,
    limit: number,
    minimumSimilarity: number,
    signal?: AbortSignal,
    userId?: string | null,
    workspaceId?: string | null
  ): Promise<MemoryEntry[] | undefined> {
    if (!this.findSimilarEntries) return undefined;
    let candidates: MemoryEntry[] | undefined;
    try {
      candidates = await this.findSimilarEntries(query, { limit, minimumSimilarity, signal, userId, workspaceId });
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
    const scoped = candidates?.filter((entry) => (userId === undefined || entry.userId === (userId ?? undefined))
      && memoryVisibleInWorkspace(entry, workspaceId));
    if (scoped?.length) await this.recordRecallUsage(scoped.map((entry) => entry.id), { signal });
    return scoped;
  }

  private async findDuplicateMemory(
    proposed: MemoryEntryInput,
    candidates: readonly MemoryEntry[],
    signal?: AbortSignal
  ): Promise<{ index: number } | undefined> {
    const existing = candidates.map((entry, index) => `${index + 1}. ${entry.durability === "temporary" ? "[temporary]" : "[permanent]"} ${entry.content} ${memorySourceDescription(entry)}`).join("\n");
    const prompt = `${memoryTimeAnchorInstruction}\n\nNew memory to add: "${proposed.content}" ${memorySourceDescription({ createdAt: new Date().toISOString(), originAnchors: proposed.originAnchors })}\n\nExisting memories in the database:\n${existing}\n\nIs the new memory essentially a duplicate of any existing memory? Consider it a duplicate if ANY of these hold:\n- It carries the same core fact (even if worded differently).\n- It is a subset of an existing memory (the existing one already implies it) — adding it would be redundant.\n- It is a vaguer or noisier restatement of an existing, cleaner memory.\n\nIt is NOT a duplicate if it adds a materially new fact, constraint, or detail not present in any existing memory.\n\nRespond with ONLY a JSON object:\n- If duplicate: {"isDuplicate": true, "reason": "brief explanation", "duplicateOf": <number>}\n- If not duplicate: {"isDuplicate": false}\n\nPrefer keeping the store clean: when the new memory adds no genuinely new information, mark it a duplicate.`;
    try {
      const model = this.getToolModel();
      const usageModel = this.getUsageModelInfo?.(model);
      const response = await generateNativeText(model, [{ role: "user", content: prompt }], {
        signal,
        timeoutMs: memoryModelTimeoutMs,
        onRequestMetrics: this.onModelRequest,
        requestContext: { ...(this.getModelRequestContext() ?? {}), operation: "memory" }
      });
      if (response.usage) await this.onUsage(response.usage, "memory", usageModel);
      signal?.throwIfAborted();
      const object = response.text.match(/\{[\s\S]*\}/u);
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

  private async deleteMemoryByDescription(description: string, signal: AbortSignal | undefined, now: Date, userId: string | null, workspaceId?: string): Promise<ExtractedMemory[]> {
    if (!description.trim()) return [];
    const candidates = await this.findSemanticMemoryEntries(description.trim(), 10, 0, signal, userId, workspaceId);
    if (!candidates?.length) return [];
    const selectedIndexes = await this.selectMemoryDeletionCandidates(description, candidates, signal);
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
    signal?: AbortSignal
  ): Promise<number[]> {
    const prompt = `The user wants to delete memories about: "${description}"\n\nHere are the candidate memories from the database:\n${candidates.map((entry, index) => `${index + 1}. ${entry.durability === "temporary" ? "[temporary]" : "[permanent]"} ${entry.content}`).join("\n")}\n\nWhich memories should be deleted? Respond with ONLY a JSON array of the numbers (1-indexed) of memories that should be deleted.\nIf none should be deleted, respond with [].\nExample response: [1, 3, 5] or []\n\nBe precise - only select memories that truly match what the user wants to delete.`;
    try {
      const model = this.getToolModel();
      const usageModel = this.getUsageModelInfo?.(model);
      const response = await generateNativeText(model, [{ role: "user", content: prompt }], {
        signal,
        timeoutMs: memoryModelTimeoutMs,
        onRequestMetrics: this.onModelRequest,
        requestContext: { ...(this.getModelRequestContext() ?? {}), operation: "memory" }
      });
      if (response.usage) await this.onUsage(response.usage, "memory", usageModel);
      signal?.throwIfAborted();
      const array = response.text.match(/\[[\d,\s]*\]/u);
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
    conversation: string, now: Date, signal: AbortSignal | undefined, userId: string | null, workspaceId?: string
  ): Promise<ExtractedMemory[]> {
    let candidates: MemoryEntry[] | undefined;
    try {
      candidates = await this.findSemanticMemoryEntries(conversation, 20, 0.3, signal, userId, workspaceId);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      return [];
    }
    const temporary = candidates?.filter((entry) => entry.durability === "temporary") ?? [];
    if (!temporary.length) return [];
    const formatDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${date.toLocaleTimeString()}`;
    const memories = temporary.map((entry) => `- id: "${entry.id}", created: "${formatDate(new Date(entry.createdAt))}", content: "${entry.content}"`).join("\n");
    const prompt = `Current date and time: ${formatDate(now)}\n\nCurrent conversation context:\n${conversation}\n\nTemporary memories related to this conversation:\n${memories}`;
    let selected: unknown[];
    try {
      const model = this.getToolModel();
      const usageModel = this.getUsageModelInfo?.(model);
      const response = await generateNativeText(model, [{ role: "user", content: prompt }], {
        systemPrompt: temporaryMemoryCleanupPrompt,
        signal,
        timeoutMs: memoryModelTimeoutMs,
        onRequestMetrics: this.onModelRequest,
        requestContext: { ...(this.getModelRequestContext() ?? {}), operation: "memory" }
      });
      if (response.usage) await this.onUsage(response.usage, "memory", usageModel);
      signal?.throwIfAborted();
      const array = response.text.match(/\[[\s\S]*?\]/u);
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

export function formatMemoryMatches(matches: Array<Pick<MemoryMatch, "entry" | "excerpt">>): string {
  if (!matches.length) return "";
  return [
    "## Relevant Memories",
    memoryTimeAnchorInstruction,
    "Only a subset of relevant memories is shown. Search with biny memory search for missing facts.",
    ...matches.map((match) => {
      const tags = match.entry.tags.filter((tag) => tag && tag !== "conversation-summary");
      const source = match.entry.originAnchors?.length
        ? `source-message anchors: ${JSON.stringify(match.entry.originAnchors)}`
        : "original message time/timezone unknown";
      const temporal = match.entry.durability === "temporary" ? "[temporary; may be outdated] " : "";
      return `- ${temporal}${match.excerpt}${tags.length ? ` [tags: ${tags.join(", ")}]` : ""} [Memory saved-at: ${match.entry.createdAt}; ${source}; saved-at is NOT event/due/completion time.]`;
    })
  ].join("\n");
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
