import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import { MemoryStorage } from "../agent/context/memoryStorage.js";
import { globalAgentDir, projectSessionsDir } from "../config/paths.js";
import { loadConfig } from "../config/loader.js";
import type { AgentConfig } from "../config/schema.js";
import { loadSkills } from "../extensions/skills.js";
import { loadSubagentDefinitions } from "../extensions/agents.js";
import { activeSessionEventsForPath, activeSessionMessageIds, sessionMessageTree } from "./messageTree.js";
import { sessionIdFromFile } from "./store.js";
import { validateDateReferenceRange, type DateReferenceRange } from "./dateReference.js";
import type { SessionEvent } from "./events.js";
import { LocalReferenceGraph } from "./referenceGraph.js";
import { redactSensitiveValue } from "../utils/secrets.js";

export type LocalReferenceKind = "date" | "project" | "file" | "thread" | "message" | "memory" | "snippet" | "scratch"
  | "skill" | "agent" | "mcp" | "model" | "provider" | "tool" | "tool-call" | "task" | "cron" | "plan";
export type ParsedLocalReference =
  | { kind: "date"; range: DateReferenceRange }
  | { kind: Exclude<LocalReferenceKind, "date" | "message" | "tool-call">; id: string }
  | { kind: "message" | "tool-call"; threadId: string; id: string };
export interface LocalReferenceResult {
  kind: LocalReferenceKind;
  uri: string;
  label: string;
  content: string;
  projectId?: string;
  threadId?: string;
  messageId?: string;
  /** 内容只有开头部分，原件更长。 */
  truncated?: boolean;
}
/** 引用的对象已经不在了。读取失败、后台正在恢复等暂时的原因不用它，界面只把这种标成失效。 */
export class LocalReferenceUnavailableError extends Error {
  readonly code = "not_found";
}
export interface LocalReferenceProject { id: string; path: string; name: string }
export interface LocalReferenceSearchScope { sessionId?: string }

const labels: Record<LocalReferenceKind, string> = {
  date: "日期", project: "项目", file: "文件", thread: "会话", message: "消息", memory: "记忆", snippet: "片段", scratch: "临时引用",
  skill: "技能", agent: "子代理", mcp: "MCP", model: "模型", provider: "服务商", tool: "工具", "tool-call": "工具调用", task: "任务", cron: "定时任务",
  plan: "计划"
};
export const localReferenceKinds = Object.entries(labels).map(([kind, label]) => ({ kind: kind as LocalReferenceKind, label }));

function segment(value: string): string {
  if (!value || value.length > 2048 || /[\\/\u0000-\u001f]/u.test(value) || value === "." || value === "..") throw new Error("Invalid reference identifier.");
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { throw new Error("Invalid reference encoding."); }
  if (!decoded || decoded === "." || decoded === ".." || /[\\/\u0000-\u001f]/u.test(decoded) || decoded.includes("%")) {
    throw new Error("Invalid reference identifier.");
  }
  return decoded;
}

function encoded(value: string): string { return encodeURIComponent(value); }

export function parseLocalReferenceUri(uri: string): ParsedLocalReference {
  if (uri.length > 4096 || !uri.startsWith("biny://") || /[?#]/u.test(uri)) throw new Error("Invalid reference URI.");
  const [kind, ...raw] = uri.slice(7).split("/");
  if (kind === "thread" && raw.length === 3 && raw[1] === "message") {
    return { kind: "message", threadId: segment(raw[0]!), id: segment(raw[2]!) };
  }
  if (kind === "thread" && raw.length === 3 && raw[1] === "tool") {
    return { kind: "tool-call", threadId: segment(raw[0]!), id: segment(raw[2]!) };
  }
  if (kind === "date" && raw.length === 3) {
    let timeZone: string;
    try { timeZone = decodeURIComponent(raw[2]!); } catch { throw new Error("Invalid reference encoding."); }
    if (!timeZone || timeZone.length > 100 || /[\u0000-\u001f\\%]/u.test(timeZone)) throw new Error("Invalid reference time zone.");
    return { kind: "date", range: validateDateReferenceRange({ startDate: segment(raw[0]!), endDate: segment(raw[1]!), timeZone }) };
  }
  if (kind !== undefined && kind in labels && kind !== "date" && kind !== "message" && kind !== "tool-call" && raw.length >= 1) {
    if (kind !== "file" && raw.length !== 1) throw new Error("Invalid reference URI.");
    return { kind: kind as Exclude<LocalReferenceKind, "date" | "message" | "tool-call">, id: raw.map(segment).join("/") };
  }
  throw new Error("Unsupported reference kind.");
}

/** 写错的链接和已经删除的目标一样，再试也打不开。 */
function parseTarget(uri: string): ParsedLocalReference {
  try { return parseLocalReferenceUri(uri); }
  catch (cause) { throw new LocalReferenceUnavailableError(cause instanceof Error ? cause.message : String(cause)); }
}

export function localReferenceUri(reference: ParsedLocalReference): string {
  if (reference.kind === "date") {
    validateDateReferenceRange(reference.range);
    return `biny://date/${encoded(reference.range.startDate)}/${encoded(reference.range.endDate)}/${encoded(reference.range.timeZone)}`;
  }
  if (reference.kind === "message" || reference.kind === "tool-call") {
    segment(encoded(reference.threadId)); segment(encoded(reference.id));
    return `biny://thread/${encoded(reference.threadId)}/${reference.kind === "message" ? "message" : "tool"}/${encoded(reference.id)}`;
  }
  const parts = reference.id.split("/");
  if (reference.kind !== "file" && parts.length !== 1) throw new Error("Invalid reference identifier.");
  for (const part of parts) segment(encoded(part));
  const encodedParts = parts.map(part => reference.kind === "file"
    ? encoded(part).replace(/\(/gu, "%28").replace(/\)/gu, "%29") : encoded(part));
  return `biny://${reference.kind}/${encodedParts.join("/")}`;
}

/** 含字面量 % 等无法编码的标识不能成为引用；搜索跳过该对象，避免一个候选让整次搜索失败。 */
function candidateUri(reference: ParsedLocalReference): string | undefined {
  try { return localReferenceUri(reference); }
  catch (cause) {
    if (cause instanceof Error && cause.message === "Invalid reference identifier.") return undefined;
    throw cause;
  }
}

export function formatLocalReference(label: string, uri: string): string {
  const reference = parseLocalReferenceUri(uri);
  if (!label.trim() || label.length > 80 || /[\]\n\r]/u.test(label)) throw new Error("Invalid reference label.");
  return `@[${label}](${reference.kind === "file" ? localReferenceUri(reference) : uri})`;
}

function textOf(event: SessionEvent): string | undefined {
  if (event.type === "user_message") return event.auditOnly ? undefined : event.content;
  if (event.type === "agent_message" && event.message.role === "assistant") {
    const text = event.message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    return text.trim() ? text : undefined;
  }
  return undefined;
}

function visibleMessages(events: SessionEvent[]): Array<{ slotId: string; messageId: string; content: string }> {
  const nodes = sessionMessageTree(events);
  const hasParentLinks = nodes.some((node) => node.parentId !== undefined);
  const active = hasParentLinks ? activeSessionMessageIds(events, nodes) : undefined;
  // 普通回合的最终回复和提问共用版本槽。保留提问的原链接，回复的各版本
  // 共用首个回复的编号。只有落盘的 replyTo 明确指向同槽提问时才拆开。
  const questions = new Map(nodes.filter(node => node.message.role === "user").map(node => [node.id, node.slotId]));
  const slots = new Set(nodes.map(node => node.slotId));
  const answers = new Map<string, string>();
  const answerVersions = new Map<string, string>();
  for (const node of nodes) {
    const event = events[node.eventIndex]!;
    if (!node.slotId || event.type !== "agent_message" || !event.replyToMessageId
      || event.message.role !== "assistant" || questions.get(event.replyToMessageId) !== node.slotId) continue;
    const answer = answers.get(node.slotId) ?? node.id;
    if (slots.has(answer)) continue;
    answers.set(node.slotId, answer);
    answerVersions.set(node.id, answer);
  }
  const selected = new Map<string, string>();
  const roles = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const node of nodes) if (node.slotId) {
    const slot = answerVersions.get(node.id) ?? node.slotId;
    const role = roles.get(slot);
    if (role !== undefined && role !== node.message.role) ambiguous.add(slot);
    roles.set(slot, node.message.role);
    if (!active || active.has(node.id)) selected.set(slot, node.id);
  }
  for (const event of events) if (event.type === "message_version_selected") selected.set(answerVersions.get(event.messageId) ?? event.slotId, event.messageId);
  return nodes.flatMap((node) => {
    // A slot reused across roles cannot safely resolve a historical message reference.
    const slotId = answerVersions.get(node.id) ?? node.slotId;
    if (!slotId || ambiguous.has(slotId) || selected.get(slotId) !== node.id || (active && !active.has(node.id))) return [];
    const content = textOf(events[node.eventIndex]!);
    return content === undefined ? [] : [{ slotId, messageId: node.id, content }];
  });
}

function* visibleToolCalls(events: SessionEvent[], threadId: string, projectId: string, requestedUri?: string): Generator<LocalReferenceResult> {
  const active = activeSessionEventsForPath(events);
  const results = new Map<string, Extract<SessionEvent, { type: "tool_result" }>>();
  for (const event of active) if (event.type === "tool_result" && !event.auditOnly && event.toolCallId) {
    results.set(event.toolCallId, event);
  }
  for (const event of active) {
    if (event.type !== "tool_call" || event.auditOnly || !event.toolCallId) continue;
    const uri = candidateUri({ kind: "tool-call", threadId, id: event.toolCallId });
    if (!uri || (requestedUri !== undefined && uri !== requestedUri)) continue;
    const result = results.get(event.toolCallId);
    const content = JSON.stringify({ tool: event.tool, args: redactSensitiveValue(event.args), result: redactSensitiveValue(result?.result),
      executionStatus: result?.executionStatus ?? "pending" }).slice(0, 64 * 1024);
    yield { kind: "tool-call", uri, label: event.tool.slice(0, 80), content, projectId, threadId };
  }
}

const fileContentLimit = 64 * 1024;

/** 引用只带文件开头的内容，大文件不整份读入。 */
async function readFileHead(file: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(file, { end: fileContentLimit - 1 })) chunks.push(chunk as Buffer);
  // 截断可能落在一个字符中间，stream 会丢掉结尾不完整的字节。
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Buffer.concat(chunks), { stream: true });
}

export class LocalReferenceService {
  private readonly root: string;
  private readonly projects: LocalReferenceProject[];
  private readonly loadConfig: (workspaceRoot: string) => Promise<AgentConfig>;
  private readonly sessionRoot?: (projectId: string) => Promise<string> | string;
  private readonly fileRoot?: (projectId: string) => Promise<string> | string;
  private readonly runtimeEntries?: (projectId: string, kind?: LocalReferenceKind) => Promise<Array<Pick<LocalReferenceResult, "kind" | "label" | "content"> & { id: string }>>;
  constructor(options: { root?: string; projects: LocalReferenceProject[];
    loadConfig?: (workspaceRoot: string) => Promise<AgentConfig>;
    sessionRoot?: (projectId: string) => Promise<string> | string;
    /** 文件引用按哪个目录搜索和读取，默认是项目目录。独立工作树的会话修改的是自己的目录。 */
    fileRoot?: (projectId: string) => Promise<string> | string;
    runtimeEntries?: (projectId: string, kind?: LocalReferenceKind) => Promise<Array<Pick<LocalReferenceResult, "kind" | "label" | "content"> & { id: string }>> }) {
    this.root = options.root ?? globalAgentDir();
    this.projects = options.projects;
    // 引用只用到名称，不读凭据。带凭据读取会把配置里的明文密钥迁进默认的凭据存储，那不一定是当前应用使用的。
    this.loadConfig = options.loadConfig ?? loadConfig;
    this.sessionRoot = options.sessionRoot;
    this.fileRoot = options.fileRoot;
    this.runtimeEntries = options.runtimeEntries;
  }

  kinds(): typeof localReferenceKinds { return localReferenceKinds; }

  private project(id: string): LocalReferenceProject {
    const project = this.projects.find((item) => item.id === id);
    if (!project) throw new LocalReferenceUnavailableError("Project is not available.");
    return project;
  }

  private async *sessionFiles(project: LocalReferenceProject, threadId?: string): AsyncGenerator<{ id: string; file: string }> {
    const workspace = this.sessionRoot ? await this.sessionRoot(project.id) : project.path;
    const directory = projectSessionsDir(workspace, { env: { ...process.env, BINY_AGENT_DIR: this.root } });
    try {
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(directory) !== directory) {
        throw new Error("Project session storage is not a real directory.");
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw cause;
    }
    const rows: Array<{ id: string; file: string }> = [];
    const walk = async (current: string): Promise<void> => {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const file = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (await realpath(file) === file) await walk(file);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        if (threadId !== undefined && entry.name !== `${threadId}.jsonl`) continue;
        rows.push({ id: sessionIdFromFile(file), file });
      }
    };
    await walk(directory);
    // 保留跨目录排序，只在实际消费候选时复核文件路径和类型。
    rows.sort((left, right) => left.file.localeCompare(right.file));
    for (const row of rows) {
      const [resolved, stat] = await Promise.all([realpath(row.file), lstat(row.file)]);
      if (resolved !== row.file || !stat.isFile()) continue;
      yield row;
    }
  }

  private async *sessions(project: LocalReferenceProject, threadId?: string): AsyncGenerator<{ id: string; events: SessionEvent[] }> {
    for await (const { id, file } of this.sessionFiles(project, threadId)) {
      const events: SessionEvent[] = [];
      for (const line of (await readFile(file, "utf8")).split("\n")) {
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line) as SessionEvent); } catch { break; }
      }
      yield { id, events };
    }
  }

  async resolve(uri: string, projectId: string): Promise<LocalReferenceResult> {
    const project = this.project(projectId);
    const ref = parseTarget(uri);
    if (ref.kind === "snippet" || ref.kind === "scratch") {
      const graph = new LocalReferenceGraph(this.root, this);
      try { return await graph.resolve(uri, projectId); } finally { graph.close(); }
    }
    if (ref.kind === "date") return { kind: "date", uri, label: `${ref.range.startDate}–${ref.range.endDate}`,
      content: JSON.stringify(ref.range), projectId };
    if (ref.kind === "project") {
      if (ref.id !== project.id) throw new LocalReferenceUnavailableError("Project is not available.");
      return { kind: "project", uri, label: project.name, content: project.path, projectId };
    }
    if (ref.kind === "file") {
      const root = await realpath(this.fileRoot ? await this.fileRoot(projectId) : project.path);
      const target = await realpath(path.join(root, ref.id)).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT" || cause.code === "ENOTDIR") throw new LocalReferenceUnavailableError("File is not available.");
        throw cause;
      });
      const stat = target.startsWith(`${root}${path.sep}`) ? await lstat(target) : undefined;
      if (!stat?.isFile()) throw new LocalReferenceUnavailableError("File is not available.");
      return { kind: "file", uri, label: ref.id, content: await readFileHead(target), projectId, truncated: stat.size > fileContentLimit || undefined };
    }
    if (ref.kind === "memory") {
      const store = new MemoryStorage(project.path, { agentDir: this.root });
      try {
        const entry = (await store.listEntries()).entries.find((item) => item.id === ref.id);
        if (!entry) throw new LocalReferenceUnavailableError("Memory is not available.");
        return { kind: "memory", uri, label: entry.content.slice(0, 80), content: entry.content, projectId };
      } finally { store.close(); }
    }
    if (!["thread", "message", "tool-call"].includes(ref.kind)) {
      const existing = (await this.existingEntries(projectId, ref.kind)).find((item) => item.uri === uri);
      if (!existing) throw new LocalReferenceUnavailableError("Reference object is not available.");
      return existing;
    }
    const threadId = ref.kind === "message" || ref.kind === "tool-call" ? ref.threadId : ref.id;
    if (ref.kind === "thread") {
      for await (const { id } of this.sessionFiles(project, threadId)) {
        if (id === threadId) return { kind: "thread", uri, label: threadId, content: threadId, projectId, threadId };
      }
      throw new LocalReferenceUnavailableError("Conversation is not available.");
    }
    let session;
    for await (const row of this.sessions(project, threadId)) session ??= row;
    if (!session) throw new LocalReferenceUnavailableError("Conversation is not available.");
    if (ref.kind === "tool-call") {
      for (const call of visibleToolCalls(session.events, threadId, projectId, uri)) return call;
      throw new LocalReferenceUnavailableError("Tool call is not available.");
    }
    const message = visibleMessages(session.events).find((item) => item.slotId === ref.id);
    if (!message) throw new LocalReferenceUnavailableError("Message is not available.");
    return { kind: "message", uri, label: message.content.slice(0, 80), content: message.content,
      projectId, threadId, messageId: message.messageId };
  }

  async search(query: string, projectId: string, kind?: LocalReferenceKind, limit = 30,
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, scope?: LocalReferenceSearchScope): Promise<LocalReferenceResult[]> {
    const project = this.project(projectId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || query.length > 200) throw new Error("Invalid reference search.");
    const needle = query.trim().toLocaleLowerCase();
    const matches = (value: string): boolean => !needle || value.toLocaleLowerCase().includes(needle);
    const results: LocalReferenceResult[] = [];
    let pinned: LocalReferenceResult[] = [];
    const pinGraph = new LocalReferenceGraph(this.root, this);
    try {
      pinned = (await pinGraph.pins(projectId, limit, kind, scope)).filter(item => matches(item.label));
      results.push(...pinned);
    }
    finally { pinGraph.close(); }
    if (!kind || kind === "date") {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
      const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
      const today = `${part("year")}-${part("month")}-${part("day")}`;
      const addDays = (day: string, count: number): string => {
        const date = new Date(`${day}T00:00:00.000Z`);
        date.setUTCDate(date.getUTCDate() + count);
        return date.toISOString().slice(0, 10);
      };
      const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();
      const weekStart = addDays(today, -((weekday + 6) % 7));
      const nextMonday = addDays(weekStart, 7);
      const presets = [
        { label: "今天", startDate: today, endDate: addDays(today, 1) },
        { label: "本周", startDate: weekStart, endDate: nextMonday },
        { label: "下周一", startDate: nextMonday, endDate: addDays(nextMonday, 1) }
      ];
      for (const preset of presets) if (!needle || matches(preset.label)) {
        const range = { startDate: preset.startDate, endDate: preset.endDate, timeZone };
        results.push({ kind: "date", uri: localReferenceUri({ kind: "date", range }), label: preset.label,
          content: JSON.stringify(range), projectId });
      }
      const day = needle;
      if (/^\d{4}-\d{2}-\d{2}$/u.test(day)) {
        const next = new Date(`${day}T00:00:00.000Z`);
        if (!Number.isNaN(next.getTime()) && next.toISOString().slice(0, 10) === day) {
          const range = { startDate: day, endDate: addDays(day, 1), timeZone };
          results.push({ kind: "date", uri: localReferenceUri({ kind: "date", range }), label: day,
            content: JSON.stringify(range), projectId });
        }
      }
    }
    if ((!kind || kind === "project") && matches(project.name)) {
      results.push({ kind: "project", uri: localReferenceUri({ kind: "project", id: project.id }), label: project.name, content: project.path, projectId });
    }
    if (!kind || kind === "file") {
      let fileMatches = 0;
      const walk = async (directory: string, prefix = "", depth = 0): Promise<void> => {
        if (depth > 8 || fileMatches >= limit) return;
        // 读不了或刚被删掉的子目录里没有可引用的文件，不让它中断整次搜索。
        const entries = await readdir(directory, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
          if (depth === 0 && cause.code !== "ENOENT") throw cause;
          return [];
        });
        for (const entry of entries) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          if (!needle && !kind && entry.isDirectory() && ["out", "dist", "release", "coverage", ".next"].includes(entry.name)) continue;
          const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative, depth + 1);
          else if (entry.isFile() && matches(relative)) {
            const uri = candidateUri({ kind: "file", id: relative });
            if (uri) {
              results.push({ kind: "file", uri, label: relative, content: relative, projectId });
              fileMatches += 1;
            }
          }
          if (fileMatches >= limit) break;
        }
      };
      await walk(this.fileRoot ? await this.fileRoot(projectId) : project.path);
    }
    if (!kind || kind === "thread" || kind === "message" || kind === "tool-call") {
      let threadMatches = 0;
      let messageMatches = 0;
      let toolCallMatches = 0;
      const addThread = (id: string): void => {
        if (threadMatches >= limit || !matches(id)) return;
        const uri = candidateUri({ kind: "thread", id });
        if (!uri) return;
        results.push({ kind: "thread", uri, label: id, content: id, projectId, threadId: id });
        threadMatches += 1;
      };
      if (kind === "thread" || (scope && !kind)) {
        for await (const { id } of this.sessionFiles(project)) {
          addThread(id);
          if (threadMatches >= limit) break;
        }
      }
      if (kind !== "thread" && (!scope || scope.sessionId)) {
        for await (const session of this.sessions(project, scope?.sessionId)) {
          if (!kind && !scope) addThread(session.id);
          if ((!kind || kind === "message") && messageMatches < limit) {
            for (const message of visibleMessages(session.events)) {
              if (!matches(message.content)) continue;
              const uri = candidateUri({ kind: "message", threadId: session.id, id: message.slotId });
              if (!uri) continue;
              results.push({ kind: "message", uri, label: message.content.slice(0, 80), content: message.content,
                projectId, threadId: session.id, messageId: message.messageId });
              if (++messageMatches >= limit) break;
            }
          }
          if ((!kind || kind === "tool-call") && toolCallMatches < limit) {
            for (const call of visibleToolCalls(session.events, session.id, projectId)) {
              if (!matches(call.label) && !matches(call.content)) continue;
              results.push(call);
              if (++toolCallMatches >= limit) break;
            }
          }
          if ((kind || scope || threadMatches >= limit) && (kind === "tool-call" || messageMatches >= limit)
            && (kind === "message" || toolCallMatches >= limit)) break;
        }
      }
    }
    if (!kind || kind === "memory") {
      const store = new MemoryStorage(project.path, { agentDir: this.root });
      let memoryMatches = 0;
      try { for (const entry of (await store.listEntries({ limit: 1000 })).entries) {
        const uri = candidateUri({ kind: "memory", id: entry.id });
        if (uri && matches(entry.content)) results.push({ kind: "memory", uri,
          label: entry.content.slice(0, 80), content: entry.content, projectId });
        if (matches(entry.content)) memoryMatches += 1;
        if (memoryMatches >= limit) break;
      } } finally { store.close(); }
    }
    if (!kind || ["skill", "agent", "mcp", "model", "provider", "tool", "task", "cron", "plan"].includes(kind)) {
      results.push(...(await this.existingEntries(projectId, kind, !scope || !!kind)).filter((item) => matches(item.label) || matches(item.content)));
    }
    if (!kind || kind === "snippet" || kind === "scratch") {
      const graph = new LocalReferenceGraph(this.root, this);
      try {
        for (const storedKind of ["snippet", "scratch"] as const) {
          if (kind && kind !== storedKind) continue;
          results.push(...await graph.searchStored(needle, projectId, storedKind, limit, undefined, scope));
        }
      } finally { graph.close(); }
    }
    const unique = [...new Map(results.map((item) => [item.uri, item])).values()];
    if (kind) return unique.slice(0, limit);
    const visiblePins = pinned.slice(0, Math.min(8, limit));
    const pinUris = new Set(visiblePins.map((item) => item.uri));
    const groups = new Map<LocalReferenceKind, LocalReferenceResult[]>();
    for (const item of unique) if (!pinUris.has(item.uri)) groups.set(item.kind, [...(groups.get(item.kind) ?? []), item]);
    const ordered = [...groups.keys()].sort((left, right) => localReferenceKinds.findIndex((item) => item.kind === left)
      - localReferenceKinds.findIndex((item) => item.kind === right));
    const balanced: LocalReferenceResult[] = [];
    while (balanced.length < limit - visiblePins.length && ordered.length) {
      for (const current of [...ordered]) {
        const next = groups.get(current)?.shift();
        if (next) balanced.push(next);
        else ordered.splice(ordered.indexOf(current), 1);
        if (balanced.length >= limit - visiblePins.length) break;
      }
    }
    return [...visiblePins, ...balanced.sort((left, right) => localReferenceKinds.findIndex((item) => item.kind === left.kind)
      - localReferenceKinds.findIndex((item) => item.kind === right.kind))];
  }

  async allMessages(projectId: string, threadId?: string): Promise<LocalReferenceResult[]> {
    return this.messageReferences(projectId, threadId);
  }

  private async messageReferences(projectId: string, threadId?: string): Promise<LocalReferenceResult[]> {
    const project = this.project(projectId);
    const messages: LocalReferenceResult[] = [];
    for await (const session of this.sessions(project, threadId)) {
      for (const message of visibleMessages(session.events)) {
        const uri = candidateUri({ kind: "message", threadId: session.id, id: message.slotId });
        if (uri) messages.push({ kind: "message", uri, label: message.content.slice(0, 80), content: message.content,
          projectId, threadId: session.id, messageId: message.messageId });
      }
    }
    return messages;
  }

  async referenceForMessage(threadId: string, messageId: string, projectId: string): Promise<LocalReferenceResult> {
    const message = (await this.messageReferences(projectId, threadId)).find((item) => item.threadId === threadId && item.messageId === messageId);
    if (!message) throw new Error("Message is not available on the active path.");
    return message;
  }

  private async existingEntries(projectId: string, kind?: LocalReferenceKind, includeRuntime = true): Promise<LocalReferenceResult[]> {
    const project = this.project(projectId);
    const result: LocalReferenceResult[] = [];
    const add = (entryKind: LocalReferenceKind, id: string, label: string, content: string): void => {
      const uri = candidateUri({ kind: entryKind as Exclude<LocalReferenceKind, "date" | "message" | "tool-call">, id });
      if (!uri) return;
      result.push({ kind: entryKind, uri, label: label.slice(0, 80), content: content.slice(0, 64 * 1024), projectId });
    };
    if (!kind || ["provider", "model", "mcp", "skill", "agent"].includes(kind)) {
      const config = await this.loadConfig(project.path);
      if (!kind || kind === "provider") for (const [alias, provider] of Object.entries(config.providers)) {
        add("provider", alias, provider.displayName ?? alias, `${alias} (${provider.type})`);
      }
      if (!kind || kind === "model") for (const [alias, model] of Object.entries(config.models)) {
        add("model", alias, model.displayName ?? alias, `${model.provider}/${model.model}`);
      }
      if (!kind || kind === "mcp") for (const name of Object.keys(config.extensions.mcp)) add("mcp", name, name, name);
      if (!kind || kind === "skill") {
        const bundle = await loadSkills({ workspaceRoot: project.path, projectPaths: config.extensions.skills });
        for (const skill of bundle.skills) add("skill", skill.ref, skill.name, skill.description);
      }
      if ((!kind || kind === "agent") && config.extensions.subagent.enabled) {
        const definitions = await loadSubagentDefinitions({ workspaceRoot: project.path,
          projectPaths: config.extensions.subagent.agentPaths });
        for (const definition of definitions) add("agent", definition.name, definition.name,
          `${definition.description}\n${definition.prompt}`);
      }
    }
    if (includeRuntime && this.runtimeEntries && (!kind || ["tool", "task", "cron", "plan"].includes(kind))) {
      let entries: Awaited<ReturnType<NonNullable<typeof this.runtimeEntries>>>;
      try { entries = await this.runtimeEntries(projectId, kind); }
      catch (cause) {
        if (kind) throw cause;
        entries = [];
      }
      for (const entry of entries) {
        if (kind && entry.kind !== kind) continue;
        if (!["tool", "task", "cron", "plan"].includes(entry.kind)) continue;
        add(entry.kind, entry.id, entry.label, entry.content);
      }
    }
    return result;
  }
}

export function localReferenceProjectId(projectPath: string): string {
  return createHash("sha256").update(path.resolve(projectPath)).digest("hex").slice(0, 20);
}

export async function localReferenceContext(input: string, service: LocalReferenceService, projectId: string, maxChars = 8_000): Promise<string> {
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 30_000) throw new Error("Invalid reference context budget.");
  const references = [...new Set([...input.matchAll(/@\[[^\]\n]{1,80}\]\((biny:\/\/[^\s)]+)\)/gu)].slice(0, 8).map((match) => match[1]!))];
  const blocks: string[] = [];
  for (const [index, uri] of references.entries()) {
    // 剩下的引用平分篇幅，前面用不完的留给后面，避免第一个长文件占满，其余的一字不附。
    const share = Math.floor((maxChars - blocks.join("\n").length) / (references.length - index));
    if (share < 30) break;
    try {
      const result = await service.resolve(uri, projectId);
      const room = share - uri.length - result.kind.length - 5;
      const note = "\n[Truncated: only the beginning is included.]";
      const cut = result.truncated || result.content.length > room;
      blocks.push(`[${result.kind}] ${uri}\n${cut ? result.content.slice(0, Math.max(0, room - note.length)) + note : result.content}`);
    } catch {}
  }
  return blocks.join("\n").slice(0, maxChars);
}

export { LocalReferenceGraph } from "./referenceGraph.js";
