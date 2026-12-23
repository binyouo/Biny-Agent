import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { globalConfigDir } from "../config/paths.js";
import type { AgentConfigStore } from "../config/store.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";
import { extendImportedSession, parseSessionImport, parsePreparedChatGptImport, persistImportedSession, SessionImportCleanupError, type ParsedSessionImport } from "../session/transfer.js";
import { ensureAgentDirs, resolveSessionFile, SessionNotFoundError } from "../session/store.js";
import { isSessionWriterConflictError, SessionLeaseStore } from "../runtime/SessionLease.js";
import { prepareChatGptSource, type PreparedChatGptSource } from "../session/import/chatgpt.js";
import { discoverConfigurationImports, type ConfigurationImportCandidate } from "./configuration.js";
import { applicationImportSources, type ApplicationImportHistory, type ApplicationImportPreview, type ApplicationImportResult, type ApplicationImportSnapshot, type ApplicationImportSource, type ApplicationImportSyncOutcome } from "./types.js";

const maxSourceBytes = 64 * 1024 * 1024;
const maxStateBytes = 32 * 1024 * 1024;
const maxItems = 256;
const maxScanEntries = 4_096;
const maxReceipts = 4_096;
/** 自动检查时，刚写过的会话可能停在一轮回答的中间，等来源安静下来再读。 */
const quietMs = 2 * 60_000;
const sourceSchema = z.enum(["claude", "codex", "chatgpt"]);
const categorySchema = z.enum(["settings", "mcp", "sessions"]);
const resultSchema = z.object({ id: z.string().max(256), category: categorySchema, label: z.string().max(512),
  status: z.enum(["imported", "skipped", "failed", "unknown"]), detail: z.string().max(2_048).optional(), sessionId: z.string().max(256).optional() });
const historySchema = z.object({ id: z.string().uuid(), source: sourceSchema, label: z.string().max(512), time: z.string(), workspaceRoot: z.string().max(4_096), results: z.array(resultSchema).max(maxItems) });
const itemSchema = z.object({ id: z.string().max(256), category: categorySchema, label: z.string().max(512), detail: z.string().max(2_048),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u), digest: z.string().regex(/^[a-f0-9]{64}$/u), sourcePath: z.string().max(4_096).optional(), conversationId: z.string().max(256).optional(), configurationId: z.string().max(256).optional() });
const previewSchema = z.object({ id: z.string().uuid(), source: sourceSchema, label: z.string(), filePath: z.string().max(4_096).optional(), items: z.array(itemSchema).max(maxItems), warnings: z.array(z.string().max(2_048)).max(256) });
const selectedFileSchema = z.object({ id: z.string().max(256), path: z.string().max(4_096) });
const selectionSchema = z.object({ source: sourceSchema, filePath: z.string().max(4_096).optional(), workspaceRoot: z.string().max(4_096), itemIds: z.array(z.string().max(256)).max(maxItems), files: z.array(selectedFileSchema).max(maxItems).optional() });
const stateSchema = z.object({ version: z.literal(1), previews: z.array(previewSchema).max(12), history: z.array(historySchema).max(50),
  receipts: z.array(z.object({ key: z.string(), scope: z.string(), status: z.enum(["attempting", "imported", "skipped", "unknown"]), historyId: z.string(), itemId: z.string(), sessionId: z.string().optional() })).max(maxReceipts),
  sync: z.object({ enabled: z.boolean(), selections: z.array(selectionSchema).max(256), lastError: z.string().max(2_048).optional() }) });
type StoredPreview = z.infer<typeof previewSchema>;
type ImportState = z.infer<typeof stateSchema>;
type StoredItem = StoredPreview["items"][number];
interface ScannedSource {
  preview: StoredPreview;
  configurations: Map<string, ConfigurationImportCandidate>;
  contents: Map<string, Buffer>;
  /** 每个来源项目现在的版本。文件没有变化、不需要读取时也会记录。 */
  versions: Map<string, string>;
  preparedChatGpt?: PreparedChatGptSource;
}

export class ApplicationImportService {
  private readonly configStore: AgentConfigStore;
  private readonly homeDir: string;
  private stateRoot: string;
  /** 同步时已经处理过的来源版本，没有变化就不再读取。只留在内存里，重新启动后会完整检查一次。 */
  private readonly checked = new Map<string, { version: string; failed: boolean }>();

  constructor(options: { configStore: AgentConfigStore; homeDir?: string; stateRoot?: string }) {
    this.configStore = options.configStore;
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
    this.stateRoot = path.resolve(options.stateRoot ?? path.join(globalConfigDir(), "application-imports"));
  }

  async snapshot(): Promise<ApplicationImportSnapshot> {
    return await this.withState(async (state) => await this.toSnapshot(state));
  }

  async preview(source: ApplicationImportSource, filePath?: string): Promise<ApplicationImportPreview> {
    sourceSchema.parse(source);
    const scanned = await this.scan(source, filePath);
    return await this.withState(async (state) => {
      state.previews = [scanned.preview, ...state.previews].slice(0, 12);
      return publicPreview(scanned.preview);
    });
  }

  async run(options: { previewId: string; itemIds: string[]; workspaceRoot: string }): Promise<ApplicationImportHistory> {
    const workspaceRoot = await canonicalWorkspace(options.workspaceRoot);
    return await this.withState(async (state) => {
      const preview = state.previews.find((entry) => entry.id === options.previewId);
      if (!preview) throw new Error("导入预览已失效，请重新预览。");
      const ids = [...new Set(options.itemIds)];
      if (!ids.length || ids.length > maxItems || ids.some((id) => !preview.items.some((item) => item.id === id))) throw new Error("请选择当前预览中的导入项目。");
      const selection = { source: preview.source, filePath: preview.filePath, workspaceRoot, itemIds: ids, files: selectedFiles(preview, ids) };
      const current = state.sync.selections.find((entry) => entry.source === selection.source && entry.filePath === selection.filePath && entry.workspaceRoot === workspaceRoot);
      if (current) { current.itemIds = ids; current.files = selection.files; }
      else {
        if (state.sync.selections.length >= 256) throw new Error("导入同步选择已达上限。");
        state.sync.selections.push(selection);
      }
      return await this.execute(state, preview, ids, workspaceRoot);
    });
  }

  async setSyncEnabled(enabled: boolean): Promise<ApplicationImportSnapshot> {
    if (typeof enabled !== "boolean") throw new Error("同步设置无效。");
    return await this.withState(async (state) => {
      if (enabled && !state.sync.selections.length) throw new Error("请先选择要同步的来源项目。");
      state.sync.enabled = enabled;
      return await this.toSnapshot(state);
    });
  }

  async configureSyncSelection(options: { previewId: string; itemIds: string[]; workspaceRoot: string }): Promise<ApplicationImportSnapshot> {
    const workspaceRoot = await canonicalWorkspace(options.workspaceRoot);
    return await this.withState(async (state) => {
      const preview = state.previews.find((entry) => entry.id === options.previewId);
      if (!preview) throw new Error("导入预览已失效，请重新预览。");
      const ids = [...new Set(options.itemIds)];
      if (ids.length > maxItems || ids.some((id) => !preview.items.some((item) => item.id === id))) throw new Error("请选择当前预览中的同步项目。");
      state.sync.selections = state.sync.selections.filter((entry) => entry.source !== preview.source || entry.filePath !== preview.filePath || entry.workspaceRoot !== workspaceRoot);
      if (ids.length) {
        if (state.sync.selections.length >= 256) throw new Error("导入同步选择已达上限。");
        state.sync.selections.push({ source: preview.source, filePath: preview.filePath, workspaceRoot, itemIds: ids, files: selectedFiles(preview, ids) });
      }
      if (!state.sync.selections.length) state.sync.enabled = false;
      return await this.toSnapshot(state);
    });
  }

  async sync(): Promise<ApplicationImportSnapshot> {
    return (await this.syncWithEffects()).snapshot;
  }

  async syncWithEffects(automatic = false): Promise<ApplicationImportSyncOutcome> {
    const effects: ApplicationImportSyncOutcome["effects"] = { mcpImported: false, settingsImported: false, sessions: [], stateChanged: false };
    const snapshot = await this.withState(async (state) => {
      if (!state.sync.enabled) return await this.toSnapshot(state);
      const previous = JSON.stringify(state);
      const sources = new Map<string, ScannedSource>();
      const checkKey = (workspaceRoot: string, itemId: string) => JSON.stringify([workspaceRoot, itemId]);
      // 自动检查不重复处理失败过的内容，否则每分钟都会多一条相同的失败记录；手动检查时再试一次。
      const settled = (workspaceRoot: string, itemId: string, version: string) => {
        const last = this.checked.get(checkKey(workspaceRoot, itemId));
        return last?.version === version && (automatic || !last.failed);
      };
      state.sync.lastError = undefined;
      for (const selection of state.sync.selections) {
        try {
          const workspaceRoot = await canonicalWorkspace(selection.workspaceRoot);
          const sourceKey = JSON.stringify([selection.source, selection.filePath]);
          let scanned = sources.get(sourceKey);
          if (!scanned) {
            const matching = state.sync.selections.filter(item => item.source === selection.source && item.filePath === selection.filePath);
            scanned = await this.scan(selection.source, selection.filePath, matching.flatMap(item => item.itemIds), matching.flatMap(item => item.files ?? []), (ids, version, modifiedAt) => {
              const age = Date.now() - modifiedAt;
              return automatic && age >= 0 && age < quietMs
                || matching.every((entry) => ids.every((id) => !entry.itemIds.includes(id) || settled(entry.workspaceRoot, id, version)));
            });
            sources.set(sourceKey, scanned);
          }
          const { versions } = scanned;
          if (!selection.itemIds.some((id) => versions.has(id))) { state.sync.lastError = "已选择的来源项目不可用，请重新预览。"; continue; }
          const items: StoredItem[] = [];
          for (const item of scanned.preview.items) {
            const version = versions.get(item.id)!;
            if (!selection.itemIds.includes(item.id) || settled(selection.workspaceRoot, item.id, version)) continue;
            const followed = item.category === "sessions" ? await this.followSession(state, item, workspaceRoot, scanned, effects) : "new";
            if (followed === "new") items.push(item);
            else if (followed !== "busy") this.checked.set(checkKey(selection.workspaceRoot, item.id), { version, failed: followed === "failed" });
          }
          if (!items.length) continue;
          const previousHistory = state.history;
          const receiptCount = state.receipts.length;
          const history = await this.execute(state, { ...scanned.preview, items }, items.map((item) => item.id), workspaceRoot, scanned, effects);
          if (state.receipts.length === receiptCount && history.results.every(result => result.status === "skipped")) state.history = previousHistory;
          for (const result of history.results) {
            this.checked.set(checkKey(selection.workspaceRoot, result.id), { version: versions.get(result.id)!, failed: result.status === "unknown" || result.status === "failed" });
          }
        } catch { state.sync.lastError = "同步来源或目标不可用，请重新预览并检查导入历史。"; }
      }
      if (state.sync.selections.some((selection) => selection.itemIds.some((id) => this.checked.get(checkKey(selection.workspaceRoot, id))?.failed))) {
        state.sync.lastError ??= "部分同步项目未完成，请查看导入历史。";
      }
      effects.stateChanged = previous !== JSON.stringify(state);
      return await this.toSnapshot(state);
    });
    return { snapshot, effects };
  }

  /** 来源在导入后又有变化：把新内容接到原来那份会话里，不再另存一份。返回 "new" 时按新会话导入。 */
  private async followSession(state: ImportState, item: StoredItem, workspaceRoot: string, scanned: ScannedSource, effects: ApplicationImportSyncOutcome["effects"]): Promise<"new" | "done" | "busy" | "failed"> {
    const scope = digest(`${scanned.preview.source}\0${item.id}\0${workspaceRoot}`);
    const receipt = state.receipts.findLast((entry) => entry.scope === scope);
    if (receipt?.status !== "imported" || !receipt.sessionId) return "new";
    const key = digest(`${scope}\0${item.digest}`);
    if (receipt.key === key) return "done";
    const record = state.history.find((history) => history.id === receipt.historyId)?.results.find((result) => result.id === item.id);
    try {
      const outcome = await extendSession(workspaceRoot, receipt.sessionId, parseSessionItem(scanned.preview.source, item, scanned));
      if (outcome === "new" || outcome === "busy") return outcome;
      if (outcome === "extended") {
        receipt.key = key;
        addImportedSession(effects, workspaceRoot, receipt.sessionId);
      }
      if (record) record.detail = outcome === "extended" ? "来源的新内容已接到这份会话。" : "这份会话已在 Biny 中删除，不再同步。";
      return "done";
    } catch {
      if (record) record.detail = "来源的新内容没有同步成功，这份会话保持不变。";
      return "failed";
    }
  }

  private async execute(state: ImportState, preview: StoredPreview, ids: string[], workspaceRoot: string, scannedSource?: ScannedSource, effects?: ApplicationImportSyncOutcome["effects"]): Promise<ApplicationImportHistory> {
    const history: ApplicationImportHistory = { id: randomUUID(), source: preview.source, label: preview.label, time: new Date().toISOString(), workspaceRoot, results: [] };
    state.history = [history, ...state.history].slice(0, 50);
    let scanned: ScannedSource | undefined;
    try { scanned = scannedSource ?? await this.scan(preview.source, preview.filePath, ids, selectedFiles(preview, ids)); } catch {}
    for (const id of ids) {
      const selected = preview.items.find((item) => item.id === id)!;
      const result: ApplicationImportResult = { id, category: selected.category, label: selected.label, status: "failed" };
      history.results.push(result);
      const current = scanned?.preview.items.find((item) => item.id === id);
      if (!current || current.sourceHash !== selected.sourceHash) {
        result.detail = "来源已变化或不可用，请重新预览。";
        continue;
      }
      const target = current.category === "sessions" ? workspaceRoot : await canonicalFuturePath(this.configStore.configPath?.() ?? this.stateRoot);
      const scope = digest(`${preview.source}\0${id}\0${target}`);
      const key = digest(`${scope}\0${current.digest}`);
      const uncertain = state.receipts.find((receipt) => receipt.scope === scope && (receipt.status === "unknown" || receipt.status === "attempting"));
      if (uncertain) { result.status = "unknown"; result.detail = "此前写入结果未知，禁止自动重试，请检查目标内容。"; continue; }
      const imported = state.receipts.find((receipt) => receipt.key === key && (receipt.status === "imported" || receipt.status === "skipped"));
      // 导入的会话已经在 Biny 中删除时，用户可以重新导入。
      if (imported && !(imported.sessionId && await sessionDeleted(workspaceRoot, imported.sessionId))) { result.status = "skipped"; result.detail = imported.status === "imported" ? "相同内容已导入。" : "相同内容已处理，保留此前跳过结果。"; result.sessionId = imported.sessionId; continue; }
      const others = state.receipts.filter((receipt) => receipt.scope !== scope);
      if (others.length >= maxReceipts) { result.detail = "导入收据已达上限，请保留历史并检查存储。"; continue; }
      let preparedImport: ParsedSessionImport | undefined;
      try {
        if (current.category === "sessions") preparedImport = parseSessionItem(preview.source, current, scanned!);
      } catch { result.detail = "源会话格式无效或没有可导入内容。"; continue; }
      const receipt: ImportState["receipts"][number] = { key, scope, status: "attempting", historyId: history.id, itemId: id };
      // 每个来源项目只留最近一次的收据，来源经常变化时不会把数量用完。
      state.receipts = [...others, receipt];
      result.status = "unknown";
      result.detail = "导入已开始，写入结果尚未确认。";
      await this.writeState(state);
      try {
        if (current.category === "sessions") {
          await ensureAgentDirs(workspaceRoot);
          const importedSession = await persistImportedSession(workspaceRoot, preparedImport!);
          result.sessionId = importedSession.sessionId;
          receipt.sessionId = importedSession.sessionId;
          result.detail = importedSession.skippedContentCount || importedSession.attachmentsSkipped
            ? `已导入；跳过 ${importedSession.skippedContentCount} 项不支持的内容和 ${importedSession.attachmentsSkipped} 个附件。` : "已导入新会话，源文件保持不变。";
        } else {
          const candidate = scanned?.configurations.get(current.configurationId!);
          if (!candidate) throw new Error("Missing configuration.");
          const applied = await candidate.apply(workspaceRoot, this.configStore);
          result.status = applied.status;
          result.detail = applied.detail ?? (current.category === "mcp" ? "MCP 已导入并保持禁用。" : "设置已导入。");
        }
        if (current.category === "sessions") result.status = "imported";
        receipt.status = result.status === "skipped" ? "skipped" : "imported";
        await this.writeState(state);
        if (effects && result.status === "imported") {
          if (result.category === "mcp") effects.mcpImported = true;
          else if (result.category === "settings") effects.settingsImported = true;
          else if (result.sessionId) addImportedSession(effects, workspaceRoot, result.sessionId);
        }
      } catch (error) {
        receipt.status = "unknown";
        result.status = "unknown";
        result.detail = "写入结果未知，禁止自动重试，请检查目标内容。";
        if (error instanceof SessionImportCleanupError) {
          const retained = error.retainedAttachmentPaths.slice(0, 8).map((file) => JSON.stringify(file.slice(0, 160)));
          result.detail += ` 未清理的附件：${retained.join("、")}${error.retainedAttachmentPaths.length > 8 ? "（更多路径未显示）" : ""}`;
        }
        result.detail = result.detail.slice(0, 1_700);
        await this.writeState(state);
      } finally {
        result.detail = result.detail?.slice(0, 2_048);
      }
    }
    return history;
  }

  private async scan(source: ApplicationImportSource, filePath?: string, itemIds?: string[], knownFiles: Array<z.infer<typeof selectedFileSchema>> = [],
    skip?: (itemIds: string[], version: string, modifiedAt: number) => boolean): Promise<ScannedSource> {
    const itemLimit = itemIds?.length ?? maxItems;
    const preview: StoredPreview = { id: randomUUID(), source,
      label: source === "chatgpt" && filePath !== undefined ? `${applicationImportSources.chatgpt.label} · ${path.basename(filePath).slice(0, 256)}` : applicationImportSources[source].label,
      filePath: filePath === undefined ? undefined : path.resolve(filePath), items: [], warnings: [] };
    const configurations = new Map<string, ConfigurationImportCandidate>();
    const contents = new Map<string, Buffer>();
    const versions = new Map<string, string>();
    let preparedChatGpt: PreparedChatGptSource | undefined;
    if (source !== "chatgpt" && (!itemIds || itemIds.some(id => id.startsWith("configuration:")))) {
      try {
        for (const candidate of await discoverConfigurationImports(source, this.homeDir)) {
          if (itemIds && !itemIds.includes(`configuration:${candidate.id}`)) continue;
          if (preview.items.length >= itemLimit) { preview.warnings.push("设置项目超过 256 项，只显示前 256 项。"); break; }
          const id = `configuration:${candidate.id}`;
          configurations.set(candidate.id, candidate);
          versions.set(id, candidate.fingerprint);
          preview.items.push({ id, category: candidate.category, label: candidate.label, detail: candidate.detail, configurationId: candidate.id, sourceHash: candidate.fingerprint, digest: candidate.fingerprint });
        }
      } catch { preview.warnings.push("部分源设置不可读取或格式无效，未列为可导入项目。"); }
    }
    const files = source === "chatgpt"
      ? filePath === undefined ? [] : [path.resolve(filePath)]
      : await this.localSessionFiles(source, preview.warnings, itemIds, knownFiles);
    let totalBytes = 0;
    for (const sourcePath of files) {
      if (preview.items.length >= itemLimit) { preview.warnings.push("来源项目超过 256 项，请缩小来源范围后重试。"); break; }
      try {
        const { size, mtimeMs } = await fs.lstat(sourcePath);
        const version = `${String(size)}:${String(mtimeMs)}`;
        const fileItems = source === "chatgpt" ? itemIds ?? [] : [`session:${digest(sourcePath)}`];
        if (skip?.(fileItems, version, mtimeMs)) {
          for (const id of fileItems) versions.set(id, version);
          continue;
        }
        const bytes = await readRegularFile(sourcePath, maxSourceBytes);
        totalBytes += bytes.length;
        if (totalBytes > 256 * 1024 * 1024) { preview.warnings.push("来源总大小超过扫描上限，请缩小来源范围。"); break; }
        contents.set(sourcePath, bytes);
        const sourceHash = digest(bytes);
        if (source === "chatgpt") {
          preparedChatGpt = prepareChatGptSource(bytes.toString("utf8"), sourcePath);
          for (const { summary: conversation, stableId, contentHash: hashRecord } of preparedChatGpt.records(digest)) {
            if (preview.items.length >= itemLimit) { preview.warnings.push("对话超过 256 项，只显示前 256 项。"); break; }
            const contentHash = hashRecord();
            if (!stableId) preview.warnings.push("部分对话缺少稳定来源身份；内容变化后需重新选择，不自动同步其他记录。");
            if (conversation.importError) preview.warnings.push(`对话不可导入：${conversation.title.slice(0, 256)}`);
            const id = `session:${digest(`${sourcePath}\0${conversation.id}\0${stableId ? "" : contentHash}`)}`;
            if (itemIds && !itemIds.includes(id)) continue;
            versions.set(id, version);
            preview.items.push({ id, category: "sessions", label: conversation.title.slice(0, 512), detail: `${conversation.messageCount} 条消息 · ${path.basename(sourcePath).slice(0, 256)}`, sourcePath, conversationId: conversation.id, sourceHash, digest: contentHash });
          }
        } else {
          versions.set(fileItems[0]!, version);
          preview.items.push({ id: fileItems[0]!, category: "sessions", label: firstUserText(bytes) ?? path.basename(sourcePath, ".jsonl").slice(0, 512),
            detail: `${new Date(mtimeMs).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })} · ${sourcePath}`.slice(0, 2_048), sourcePath, sourceHash, digest: sourceHash });
        }
      } catch { preview.warnings.push(`跳过不可读取、不安全或格式无效的来源：${path.basename(sourcePath).slice(0, 256)}`); }
    }
    preview.warnings = preview.warnings.slice(0, 256);
    return { preview, configurations, contents, versions, preparedChatGpt };
  }

  private async localSessionFiles(source: "claude" | "codex", warnings: string[], itemIds?: string[], knownFiles: Array<z.infer<typeof selectedFileSchema>> = []): Promise<string[]> {
    const sourceRoot = path.join(this.homeDir, source === "claude" ? ".claude" : ".codex");
    const root = path.join(sourceRoot, source === "claude" ? "projects" : "sessions");
    const files: string[] = [];
    const selected = itemIds && new Set(itemIds.filter(id => id.startsWith("session:")));
    if (selected?.size === 0) return files;
    for (const file of knownFiles) {
      if (!selected?.has(file.id)) continue;
      const relative = path.relative(root, file.path);
      const parts = relative.split(path.sep);
      if (!path.isAbsolute(file.path) || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)
        || parts.length > (source === "claude" ? 2 : 9) || !file.path.endsWith(".jsonl") || (source === "codex" && !path.basename(file.path).startsWith("rollout-"))
        || file.id !== `session:${digest(file.path)}`) throw new Error("已选择的来源身份无效，请重新预览。");
      if (!files.includes(file.path)) files.push(file.path);
    }
    if (selected && files.length === selected.size) return files;
    let scanned = 0;
    const found: string[] = [];
    const visit = async (directory: string, depth: number): Promise<void> => {
      if (depth > (source === "claude" ? 1 : 8) || scanned >= maxScanEntries) return;
      const stat = await fs.lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) { warnings.push("跳过不安全的来源目录。"); return; }
      // 按日期分的目录从最近的看起，数量到上限时留下的才是近期会话。
      const entries = (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => b.name.localeCompare(a.name));
      for (const entry of entries) {
        if (++scanned > maxScanEntries) break;
        const file = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) { warnings.push("跳过来源中的符号链接。"); continue; }
        if (entry.isDirectory()) await visit(file, depth + 1);
        else if (entry.isFile() && entry.name.endsWith(".jsonl") && (source === "claude" || entry.name.startsWith("rollout-"))
          && (!selected || selected.has(`session:${digest(file)}`)) && !files.includes(file)) found.push(file);
      }
    };
    try {
      const stat = await fs.lstat(sourceRoot);
      if (stat.isSymbolicLink() || !stat.isDirectory()) { warnings.push("跳过不安全的应用来源目录。"); return []; }
      await visit(root, 0);
      const modified = await Promise.all(found.map(async (file) => ({ file, time: (await fs.lstat(file).catch(() => undefined))?.mtimeMs ?? 0 })));
      files.push(...modified.sort((a, b) => b.time - a.time).slice(0, maxItems - files.length).map(({ file }) => file));
      if (scanned >= maxScanEntries || found.length > maxItems) warnings.push("会话较多，只列出最近更新的一部分。");
    } catch (error) { if (!isNotFound(error)) warnings.push("无法完整读取本机来源目录。"); }
    return files;
  }

  private async withState<T>(action: (state: ImportState) => Promise<T>): Promise<T> {
    await fs.mkdir(this.stateRoot, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.stateRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("导入状态目录必须是真实目录。");
    this.stateRoot = await fs.realpath(this.stateRoot);
    return await withLocalFileWriteLock(this.stateRoot, ".imports.lock", async () => {
      const state = await this.readState();
      const previous = JSON.stringify(state);
      for (const receipt of state.receipts) {
        if (receipt.status !== "attempting") continue;
        receipt.status = "unknown";
        const result = state.history.find((history) => history.id === receipt.historyId)?.results.find((entry) => entry.id === receipt.itemId);
        if (result) { result.status = "unknown"; result.detail = "上次导入中断，写入结果未知，禁止自动重试。"; }
      }
      const result = await action(state);
      if (previous !== JSON.stringify(state)) await this.writeState(state);
      return structuredClone(result);
    });
  }

  private async readState(): Promise<ImportState> {
    try { return stateSchema.parse(JSON.parse((await readRegularFile(path.join(this.stateRoot, "state.json"), maxStateBytes)).toString("utf8"))); }
    catch (error) {
      if (!isNotFound(error)) throw new Error("导入状态无法安全读取，请保留文件并检查状态。");
      return { version: 1, previews: [], history: [], receipts: [], sync: { enabled: false, selections: [] } };
    }
  }

  private async writeState(state: ImportState): Promise<void> {
    const bytes = Buffer.from(JSON.stringify(stateSchema.parse(state)), "utf8");
    if (bytes.length > maxStateBytes) throw new Error("导入状态超过存储上限。");
    const target = path.join(this.stateRoot, "state.json");
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new Error("导入状态文件必须是真实单链接文件。");
    } catch (error) { if (!isNotFound(error)) throw error; }
    const temporary = path.join(this.stateRoot, `.state-${randomUUID()}.json`);
    const handle = await fs.open(temporary, "wx", 0o600);
    let identity: Stats | undefined;
    try {
      try { identity = await handle.stat(); await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temporary, target);
      const directory = await fs.open(this.stateRoot, constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    } finally {
      if (identity) await removeOwnedTemporaryFile(temporary, identity);
    }
  }

  private async toSnapshot(state: ImportState): Promise<ApplicationImportSnapshot> {
    const detected = async (source: "claude" | "codex") => {
      try { const stat = await fs.lstat(path.join(this.homeDir, source === "claude" ? ".claude" : ".codex")); return stat.isDirectory() && !stat.isSymbolicLink(); }
      catch { return false; }
    };
    return {
      sources: await Promise.all(Object.values(applicationImportSources).map(async source => ({
        ...source, detected: source.source !== "chatgpt" && await detected(source.source)
      }))),
      history: state.history,
      sync: { enabled: state.sync.enabled, hasSelection: state.sync.selections.length > 0, lastError: state.sync.lastError,
        selections: state.sync.selections.map(({ source, filePath, workspaceRoot, itemIds }) => ({ source,
          label: source === "chatgpt" && filePath !== undefined ? `${applicationImportSources.chatgpt.label} · ${path.basename(filePath).slice(0, 256)}` : applicationImportSources[source].label,
          workspaceRoot, itemIds })) }
    };
  }
}

function publicPreview(preview: StoredPreview): ApplicationImportPreview {
  return { id: preview.id, source: preview.source, label: preview.label, items: preview.items.map(({ id, category, label, detail }) => ({ id, category, label, detail })), warnings: preview.warnings };
}
function selectedFiles(preview: StoredPreview, ids: string[]): Array<z.infer<typeof selectedFileSchema>> {
  return preview.items.filter(item => ids.includes(item.id) && item.sourcePath !== undefined).map(item => ({ id: item.id, path: item.sourcePath! }));
}
/** 来源的文件名只是编号，用第一条用户消息让人认出是哪个会话。 */
function firstUserText(bytes: Buffer): string | undefined {
  for (const line of bytes.toString("utf8", 0, 512 * 1024).split("\n")) {
    let record: { message?: unknown; payload?: unknown };
    try { record = JSON.parse(line) as typeof record; } catch { continue; }
    const message = (record?.message ?? record?.payload) as { role?: unknown; content?: unknown } | undefined;
    if (message?.role !== "user") continue;
    const text = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.map((part: { text?: unknown } | null) => typeof part?.text === "string" ? part.text : "").join("\n") : "";
    const title = text.trim().split("\n")[0]!.trim();
    // 尖括号开头的是应用自己写入的环境说明，不是用户说的话。
    if (title && !title.startsWith("<")) return title.slice(0, 120);
  }
  return undefined;
}
function parseSessionItem(source: ApplicationImportSource, item: StoredItem, scanned: ScannedSource): ParsedSessionImport {
  if (source === "chatgpt") {
    if (!scanned.preparedChatGpt) throw new Error("Missing prepared source.");
    return parsePreparedChatGptImport(scanned.preparedChatGpt, item.conversationId);
  }
  const bytes = item.sourcePath === undefined ? undefined : scanned.contents.get(item.sourcePath);
  if (!bytes) throw new Error("Missing source.");
  return parseSessionImport(bytes.toString("utf8"), item.sourcePath!, { format: source, conversationId: item.conversationId });
}
function addImportedSession(effects: ApplicationImportSyncOutcome["effects"], workspaceRoot: string, sessionId: string): void {
  let project = effects.sessions.find(item => item.workspaceRoot === workspaceRoot);
  if (!project) { project = { workspaceRoot, sessionIds: [] }; effects.sessions.push(project); }
  project.sessionIds.push(sessionId);
}
async function extendSession(workspaceRoot: string, sessionId: string, source: ParsedSessionImport): Promise<"extended" | "deleted" | "busy" | "new"> {
  if (await sessionDeleted(workspaceRoot, sessionId)) return "deleted";
  const leases = await SessionLeaseStore.open(workspaceRoot);
  try {
    leases.acquire(sessionId);
    return await extendImportedSession(workspaceRoot, sessionId, source) ? "extended" : "new";
  } catch (error) {
    if (isSessionWriterConflictError(error)) return "busy";
    throw error;
  } finally { leases.close(); }
}
async function sessionDeleted(workspaceRoot: string, sessionId: string): Promise<boolean> {
  await ensureAgentDirs(workspaceRoot);
  try { await resolveSessionFile(workspaceRoot, sessionId); return false; }
  catch (error) { if (error instanceof SessionNotFoundError) return true; throw error; }
}
function digest(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
function isNotFound(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"; }
async function removeOwnedTemporaryFile(filePath: string, identity: Pick<Stats, "dev" | "ino">): Promise<void> {
  try {
    const current = await fs.lstat(filePath);
    if (current.isSymbolicLink() || !current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino || current.nlink !== 1) throw new Error("导入状态临时文件身份变化，未删除无法确认归属的文件。");
    await fs.unlink(filePath);
  } catch (error) { if (!isNotFound(error)) throw error; }
}
async function canonicalWorkspace(workspaceRoot: string): Promise<string> {
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) throw new Error("请选择已有的目标项目目录。");
  const canonical = await fs.realpath(workspaceRoot);
  if (!(await fs.stat(canonical)).isDirectory()) throw new Error("目标项目必须是目录。");
  return canonical;
}
async function canonicalFuturePath(targetPath: string): Promise<string> {
  let existing = path.resolve(targetPath);
  const suffix: string[] = [];
  while (true) {
    try { return path.join(await fs.realpath(existing), ...suffix); }
    catch (error) {
      if (!isNotFound(error) || path.dirname(existing) === existing) throw error;
      suffix.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
}
async function readRegularFile(filePath: string, maxBytes: number): Promise<Buffer> {
  const parentPath = path.resolve(path.dirname(filePath));
  const parent = await fs.lstat(parentPath);
  if (!parent.isDirectory() || parent.isSymbolicLink() || await fs.realpath(parentPath) !== parentPath) throw new Error("来源父目录不能包含符号链接。");
  const before = await fs.lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > maxBytes) throw new Error("来源不是安全的有界文件。");
  const handle = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1 || opened.size > maxBytes) throw new Error("来源在读取时变化。");
    const chunks: Buffer[] = [];
    let size = 0;
    while (true) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes - size + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > maxBytes) throw new Error("来源超过读取上限。");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    const binding = await fs.lstat(filePath);
    const parentAfter = await fs.lstat(parentPath);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || binding.isSymbolicLink() || binding.ino !== after.ino || binding.dev !== after.dev
      || parentAfter.isSymbolicLink() || parentAfter.ino !== parent.ino || parentAfter.dev !== parent.dev || await fs.realpath(parentPath) !== parentPath) throw new Error("来源在读取时变化。");
    return Buffer.concat(chunks, size);
  } finally { await handle.close(); }
}
