import { classifyDiffLines } from "../../utils/diffLines.js";
import { commandOutputPreview, commandOutputText } from "../../presentation/commandOutput.js";
import type { TimelineCommand, TimelineTool, TimelineToolStatus, TimelineTurn } from "../../presentation/sessionTimeline.js";
import { languageForPath, textLanguage } from "../../presentation/syntaxHighlight.js";
import { projectWebSearchView, type WebSearchResultView } from "../../presentation/webSearchPresentation.js";
import { activityPhases, executionEntries, phaseText } from "../../presentation/activityGroup.js";
import { toolIcon } from "../../presentation/toolIcon.js";
import { toolDuration, toolImages } from "./activityRows.js";
import { visibleSteps } from "./timelineRows.js";

export interface BridgeCode {
  text: string;
  language: string;
}

export interface BridgeChildCall {
  id: string;
  tool: string;
  icon: ReturnType<typeof toolIcon>;
  status: TimelineToolStatus;
  duration?: string;
  args?: BridgeCode;
  result?: BridgeCode;
  error?: string;
}

/** 展开一条记录后依次显示的内容块。 */
export type BridgeDetailBlock =
  | { kind: "thinking"; text: string }
  | { kind: "note"; text: string }
  | { kind: "parameters"; fields: { name: string; value: string }[]; code: ({ name: string } & BridgeCode)[] }
  | { kind: "script"; status: TimelineToolStatus; callCount: number; calls: BridgeChildCall[]; saved?: string; stdout?: BridgeCode; value?: BridgeCode; error?: string; empty?: string }
  | { kind: "command"; command: string; status: TimelineToolStatus; running: boolean; exitCode?: number; output?: string; truncated?: boolean; error?: string; empty?: string }
  | { kind: "executed"; text: string }
  | { kind: "plain"; title?: string; text: string }
  | { kind: "markdown"; title?: string; text: string }
  | { kind: "diff"; files: string[]; additions: number; deletions: number; text: string; marks: string }
  | { kind: "search"; query: string; provider?: string; running?: string; done: boolean; results: WebSearchResultView[] }
  | { kind: "file"; count?: string; text?: string; path?: string; language?: string }
  | { kind: "result"; failed: boolean; code: BridgeCode }
  | { kind: "error"; text: string };

export interface BridgeItemDetail {
  id: string;
  blocks: BridgeDetailBlock[];
}

/** 单段正文上限。超长输出在工作区或归档里仍有原件，界面只需要可读的部分。 */
const textCharacters = 400_000;

export function timelineItemDetail(turns: readonly TimelineTurn[], itemId: string): BridgeItemDetail | undefined {
  const tool = findTool(turns, itemId);
  if (tool) return { id: itemId, blocks: toolBlocks(tool) };
  for (const turn of turns.toReversed()) {
    for (const entry of executionEntries(visibleSteps(turn))) {
      const phase = Array.isArray(entry) ? activityPhases(entry).find((candidate) => candidate.items[0]?.step.id === itemId) : undefined;
      if (phase) return { id: itemId, blocks: [{ kind: "thinking", text: phaseText(phase) }] };
    }
  }
  return undefined;
}

export function timelineItemImages(turns: readonly TimelineTurn[], itemId: string): string[] | undefined {
  const tool = findTool(turns, itemId);
  return tool && (toolImages(tool)?.images ?? []);
}

/** 时间线只保留输出末尾；复制全文时从逐条更新里重新拼出来。 */
export function timelineItemOutput(turns: readonly TimelineTurn[], itemId: string): string | undefined {
  const tool = findTool(turns, itemId);
  const command = tool && commandDetails(tool);
  return command && commandOutputText(command, tool.updates);
}

export function findTool(turns: readonly TimelineTurn[], itemId: string): TimelineTool | undefined {
  for (const turn of turns.toReversed()) {
    for (const entry of executionEntries(turn.steps)) {
      if (!Array.isArray(entry)) {
        if (entry.kind === "tool" && entry.tool.id === itemId) return entry.tool;
        continue;
      }
      if (!entry.some((step) => step.kind === "tool" && step.tool.id === itemId)) continue;
      const nested = activityPhases(entry).flatMap((phase) => phase.items).find(({ step }) => step.kind === "tool" && step.tool.id === itemId);
      if (nested?.step.kind === "tool") return nested.step.tool;
      return entry.flatMap((step) => step.kind === "tool" ? [step.tool] : []).find((tool) => tool.id === itemId);
    }
  }
  return undefined;
}

function toolBlocks(tool: TimelineTool): BridgeDetailBlock[] {
  const blocks: BridgeDetailBlock[] = [];
  const script = tool.tool === "run_script" || tool.tool === "exec";
  const command = commandDetails(tool);
  const result = record(tool.result);
  const { optimization, fileChange } = tool;
  // 退出码已经单独显示，不再重复同一句错误。
  const error = command?.exitCode !== undefined && /^Command exited with code \d+\.$/u.test(tool.error ?? "") ? undefined : tool.error;
  const note = (text: string): void => { blocks.push({ kind: "note", text }); };

  if (optimization && !script) {
    note(`${optimization.kind === "ptc" ? "脚本筛选与聚合" : "RTK 命令输出压缩"} · ≈${optimization.beforeTokens.toLocaleString()} → ≈${optimization.afterTokens.toLocaleString()} tokens。工具结果估算，不代表账单节省。`);
  }
  if (!command || script) blocks.push(...parameters(tool.args, tool.tool));
  if (script) blocks.push(scriptBlock(tool));
  else if (command) {
    blocks.push(commandBlock(tool, command, error));
    const { command: _input, description: _description, ...args } = record(tool.args) ?? {};
    if (command.cwd && args.cwd === undefined) args.cwd = command.cwd;
    if (Object.keys(args).length) blocks.push(...parameters(args, tool.tool));
  }
  if (command) {
    if (typeof result?.executedCommand === "string") blocks.push({ kind: "executed", text: result.executedCommand });
    if (typeof result?.optimizationWarning === "string") note(result.optimizationWarning);
  }
  if (optimization?.kind === "rtk") note("当前记录保存压缩后的输出；原始命令输出未保留。");
  if (fileChange) {
    const summary = `${fileChange.operation} ${fileChange.path}${fileChange.destinationPath ? ` → ${fileChange.destinationPath}` : ""}`;
    blocks.push({ kind: "plain", title: fileChange.server ? `远端变更 · ${fileChange.server}` : "已提交变更", text: summary });
    if (fileChange.diff) {
      if (fileChange.server || fileChange.operation === "delete") blocks.push({ kind: "plain", text: clip(fileChange.diff) });
      else blocks.push(diffBlock(fileChange.diff));
    }
  }
  const search = tool.tool === "WebSearch" ? projectWebSearchView(tool.args, tool.result) : undefined;
  if (search) {
    const running = tool.status === "running" || tool.status === "waiting";
    blocks.push({
      kind: "search", query: search.query, provider: search.providerLabel, results: search.results, done: tool.status === "success",
      running: running ? tool.updates.findLast((update) => update.text)?.text ?? "正在搜索网页…" : undefined
    });
  }
  const isSkill = tool.tool === "Skill" || tool.tool === "skill_call";
  if (isSkill && tool.display?.kind === "generic" && typeof tool.display.detail === "string") {
    blocks.push({ kind: "markdown", title: "技能介绍", text: tool.display.detail });
  }
  const skillInstructions = isSkill && typeof result?.instructions === "string" && result.instructions.trim() ? result.instructions : undefined;
  if (skillInstructions) {
    blocks.push({ kind: "markdown", title: "技能说明", text: clip(skillInstructions) });
  }
  if (!script && !command && !search && !fileChange && !skillInstructions) {
    const payload = payloadBlock(tool);
    if (payload) blocks.push(payload);
  }
  if (error && !command) blocks.push({ kind: "error", text: error });
  return blocks;
}

const codeFields = /^(code|script|source|command|content|sql|query|patch|diff|body|html|css|svg|markdown|md|template|prompt)$/iu;

function parameters(args: unknown, toolName: string): BridgeDetailBlock[] {
  if (args === undefined) return [];
  const values = record(args);
  const entries: [string, unknown][] = values ? Object.entries(values) : [["arguments", args]];
  const hint = typeof values?.language === "string" ? values.language : undefined;
  const fields: { name: string; value: string }[] = [];
  const code: ({ name: string } & BridgeCode)[] = [];
  for (const [name, value] of entries) {
    if (value !== null && typeof value === "object") code.push({ name, text: clip(JSON.stringify(value, null, 2)), language: "json" });
    else if (typeof value === "string" && !(toolName === "WebSearch" && name === "query") && (codeFields.test(name) || value.includes("\n") || value.length > 120)) {
      code.push({ name, text: clip(value), language: parameterLanguage(name, hint) });
    } else fields.push({ name, value: typeof value === "string" ? value || '""' : String(value) });
  }
  return [{ kind: "parameters", fields, code }];
}

function parameterLanguage(name: string, hint?: string): string {
  switch (name.toLowerCase()) {
    case "code": case "script": case "source": return hint ?? "typescript";
    case "command": return "bash";
    case "sql": case "query": return "sql";
    case "patch": case "diff": return "diff";
    case "html": return "html";
    case "css": return "css";
    case "svg": return "xml";
    case "markdown": case "md": return "markdown";
    default: return hint ?? "text";
  }
}

function scriptBlock(tool: TimelineTool): BridgeDetailBlock {
  const result = tool.modelResult ?? tool.result;
  const values = record(result);
  const envelope = typeof values?.ok === "boolean" && Array.isArray(values.childCalls) ? values : undefined;
  const calls = tool.children ?? [];
  const progress = tool.updates.flatMap((update) => update.text ? [update.text] : []).join("\n");
  const stdout = typeof envelope?.stdout === "string" ? envelope.stdout : result === undefined ? progress : "";
  const value = envelope ? envelope.value : result;
  const error = typeof envelope?.error === "string" ? envelope.error : undefined;
  const saved = tool.optimization?.savedTokens;
  return {
    kind: "script", status: tool.status, calls: calls.map(childCall), callCount: calls.length || (Array.isArray(envelope?.childCalls) ? envelope.childCalls.length : 0),
    saved: saved === undefined ? undefined : saved >= 0 ? `~${saved.toLocaleString()} tokens saved` : `~${Math.abs(saved).toLocaleString()} extra tokens`,
    stdout: stdout ? { text: clip(stdout), language: textLanguage(stdout) } : undefined,
    value: value === undefined ? undefined : codeOf(value, (item) => JSON.stringify(item, null, 2)),
    error: error && error !== tool.error ? error : undefined,
    empty: !stdout && value === undefined && !error && !tool.error ? tool.status === "success" ? "已完成，无输出" : "暂无输出" : undefined
  };
}

function childCall(tool: TimelineTool): BridgeChildCall {
  return {
    id: tool.id, tool: tool.tool, icon: toolIcon(tool.tool), status: tool.status, duration: toolDuration(tool), error: tool.error,
    args: tool.args === undefined ? undefined : codeOf(tool.args, compactJson), result: tool.result === undefined ? undefined : codeOf(tool.result, compactJson)
  };
}

function codeOf(value: unknown, print: (value: unknown) => string): BridgeCode {
  return typeof value === "string" ? { text: clip(value), language: textLanguage(value) } : { text: clip(print(value)), language: "json" };
}

function compactJson(value: unknown): string {
  const flat = JSON.stringify(value);
  return flat.length <= 120 ? flat : JSON.stringify(value, null, 2);
}

function commandBlock(tool: TimelineTool, command: TimelineCommand, error: string | undefined): BridgeDetailBlock {
  const { text, truncated } = commandOutputPreview(command);
  const waiting = tool.permission !== undefined && !tool.permission.resolved;
  const exitCode = command.exitCode === 0 ? undefined : command.exitCode;
  const status = waiting ? "waiting" : tool.status === "success" && exitCode !== undefined ? "failed" : tool.status;
  return {
    kind: "command", command: command.command, status, running: status === "running", exitCode, output: text || undefined, truncated: truncated || undefined, error,
    empty: text || error ? undefined : status === "success" ? "已完成，无输出" : status === "running" ? "等待输出…" : "暂无输出"
  };
}

function commandDetails(tool: TimelineTool): TimelineCommand | undefined {
  if (tool.command) return tool.command;
  const args = record(tool.args);
  const display = tool.display?.kind === "command" ? tool.display : undefined;
  const inferred = tool.tool === "Bash" ? text(args?.command) : undefined;
  if (!display && !inferred) return undefined;
  const result = record(tool.result);
  const process = result?.background === true ? record(result.process) : undefined;
  return {
    command: display?.command ?? inferred ?? "", cwd: display ? display.cwd : text(args?.cwd),
    stdout: process ? `Background process ${text(process.processId) ?? "unknown"} ${text(process.state) ?? "started"}` : text(result?.stdout) ?? text(result?.output) ?? "",
    stderr: text(result?.stderr) ?? "", exitCode: typeof result?.exitCode === "number" ? result.exitCode : undefined
  };
}

/** marks 逐行对应 text：a 新增、d 删除、h 段头、m 文件头、c 上下文。 */
function diffBlock(diff: string): BridgeDetailBlock {
  const source = clip(diff);
  const raw = source.split("\n");
  let additions = 0;
  let deletions = 0;
  const marks = Array.from(classifyDiffLines(source.replace(/\r\n/gu, "\n")), ({ kind }, index) => {
    if (kind === "add") { additions += 1; return "a"; }
    if (kind === "delete") { deletions += 1; return "d"; }
    if (kind === "hunk") return "h";
    if (kind === "context") return "c";
    return kind === "meta" && !/^(?:diff |index |---|\+\+\+)/u.test(raw[index] ?? "") ? "c" : "m";
  }).join("");
  const files = raw.flatMap((line) => /^diff --git a\/.+ b\/(.+)$/u.exec(line)?.[1] ?? []);
  return { kind: "diff", files, additions, deletions, text: source, marks };
}

function payloadBlock(tool: TimelineTool): BridgeDetailBlock | undefined {
  if (tool.display?.kind === "file_io") {
    const path = tool.display.path ?? tool.path;
    const result = fileResult(tool.result);
    return result && { kind: "file", count: result.count, text: result.text === undefined ? undefined : clip(result.text), path, language: path && languageForPath(path) };
  }
  const images = toolImages(tool);
  const progress = tool.updates.flatMap((update) => update.text ? [update.text] : []).join("\n");
  const output = (images ? images.caption : resultText(tool.result)) ?? (progress || undefined);
  if (output === undefined) return undefined;
  return {
    kind: "result", failed: ["failed", "denied", "unknown", "cancelled"].includes(tool.status),
    code: { text: clip(output), language: images || tool.result === undefined ? "text" : typeof tool.result === "string" ? textLanguage(output) : "json" }
  };
}

function fileResult(value: unknown): { count?: string; text?: string } | undefined {
  if (typeof value === "string") return { text: value };
  const values = record(value);
  if (Array.isArray(values?.matches)) {
    const lines = values.matches.slice(0, 200).map((match: unknown) => {
      const item = record(match);
      if (!item) return String(match);
      return [item.path, item.line].filter((part) => typeof part === "string" || typeof part === "number").join(":") + (typeof item.text === "string" ? `  ${item.text}` : "");
    });
    return { count: `${String(values.matches.length)} 个命中`, text: lines.join("\n") };
  }
  if (Array.isArray(values?.files)) return { count: `${String(values.files.length)} 个文件`, text: values.files.slice(0, 300).map(String).join("\n") };
  for (const key of ["content", "output", "message", "summary"]) {
    const content = text(values?.[key]);
    if (content !== undefined) return { text: content };
  }
  return undefined;
}

function resultText(value: unknown): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function clip(value: string): string {
  return value.length > textCharacters ? `${value.slice(0, textCharacters)}\n…` : value;
}
