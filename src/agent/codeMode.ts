import { z } from "zod";
import { zodToolInput } from "../tools/zodToolInput.js";
import { runCodeModeScript, type CodeModeBridgeMethod } from "./codeModeRuntime.js";
import type { AgentTool, AgentToolResult } from "./core/types.js";

export const codeModeNestedToolNames = new Set(["Read", "Glob", "Grep",
  "TaskStatus", "ProcessStatus", "read_skill_resource", "Write", "Edit", "apply_patch", "Bash", "KillShell",
  "WebSearch", "WebFetch", "BrowserRead", "BrowserReadDom", "BrowserListEnvironments", "ChromeRelayStatus", "ChromeRelayListTabs", "ChromeRelayRead",
  "WidgetReadme", "read_checkpoint_evidence"]);

export const codeModePolicy = Object.freeze({
  timeoutMs: 30_000,
  hostCallTimeoutMs: 300_000,
  maxCellDurationMs: 600_000,
  memoryLimitBytes: 512 * 1024 * 1024,
  maxResultBytes: 1024 * 1024,
  maxConsoleOutputBytes: 1024 * 1024,
  maxSourceBytes: 64 * 1024,
  maxToolInputBytes: 1024 * 1024,
  maxToolOutputBytes: 1024 * 1024,
  maxInFlightBridgeRequests: 8
});
export type CodeModeLimits = Readonly<{ [Limit in keyof typeof codeModePolicy]: number }>;
export const codeModeInput = zodToolInput(z.object({
  description: z.string().min(1).max(120).regex(/\S/u).describe("Required short task title in the user's language, at most 8 words. Shown in the tool-call header; do not put code here."),
  code: z.string().min(1).max(codeModePolicy.maxSourceBytes).describe("Self-contained JS/TS program, at most 64 KiB UTF-8. Call admitted tools with await tools.ToolName({...}); return a JSON-serializable value or console.log only selected final data. Discover unfamiliar tool schemas before writing execution code. Use scripts for multiple calls, loops, filtering, or aggregation."),
  language: z.enum(["javascript", "typescript"]).optional().describe("Usually omit: JavaScript runs as written and TypeScript syntax is detected and compiled. Set typescript when explicit type arguments such as f<T>(x) are the only TypeScript syntax."),
  timeout_ms: z.number().int().min(1).max(600_000).optional().describe("Whole-script deadline in milliseconds including tool waits. Defaults to 120000; maximum 600000.")
}).strict());

export const codeModeDescription = [
  "Run JavaScript or TypeScript in an isolated Bun process to loop, filter, aggregate, or chain tool calls. Call a single ordinary tool directly instead.",
  "Discovery API (use a discovery step before composing execution code):\n"
    + "- await searchTools(query, {limit: 8}) -> ToolDefinition[]. The options object is optional; namespace restricts matches to one namespace. limit defaults to 8, maximum 20. The result is an array.\n"
    + "- await describeTool(name) -> ToolDefinition | null.\n"
    + "- await describeNamespace(name) -> namespace metadata with tools: ToolDefinition[], or null.\n"
    + "ToolDefinition includes name, description, namespace, parameters, and outputSchema/promptGuidelines when supplied. Read the complete parameters; do not guess field names or truncate schemas.\n"
    + "Use searchTools inside scripts; ToolSearch is for direct model calls. Matches with invocation: direct become available for direct model calls on the next step and cannot be invoked inside the script.",
  "Execution API:\n"
    + "- await tools.ToolName({...}) -> the tool's data result, as described by outputSchema; do not use tools.invoke. Read returns an object with content.\n"
    + "- await sh(command) -> stdout string, through Bash. An optional second object accepts cwd and timeoutMs.\n"
    + "- await fetch(url) -> bounded GET response with async text()/json(), through WebFetch. Non-GET requests use sh with curl under Shell permissions.\n"
    + "- setTimeout and clearTimeout are available for short waits between checks.",
  "Discovery example (return the complete schemas, inspect them, then compose a separate execution call):\n```javascript\nreturn await searchTools(\"Read\", {limit: 1});\n```",
  "Execution example after inspecting Read:\n```javascript\nconst results = [];\nfor (const path of [\"README.md\", \"package.json\"]) {\n  const page = await tools.Read({path, startLine: 1, lineCount: 8});\n  results.push({path, content: page.content, hasMore: page.hasMore});\n}\nreturn results;\n```",
  "Output: return a JSON-serializable value or console.log selected final data. The result has ok, value when returned, stdout when printed, and childCalls; failures include error. Intermediate tool results stay in the script. Stdout beyond 16000 characters is archived for Read; console capture is capped at 1 MiB and omitted output is marked.",
  "Errors: catch parameter-validation errors and safe built-in read failures for local recovery. Uncaught errors fail the script. Permission, cancellation, deadline, uncertain-outcome, and other tool failures stop subsequent calls even when caught. Never retry an entire script after partial failure; inspect child outcomes first.",
  `All nested calls use normal permissions. Up to ${String(codeModePolicy.maxInFlightBridgeRequests)} bridge requests can be in flight. Await every tool call before returning. Bun and Node APIs, the filesystem, processes, module imports and direct network access are not available; use the tools instead. Supply a short description in the user's language. timeout_ms defaults to 120000, maximum 600000.`
].join("\n\n");
const hostDrainTimeoutMs = 500;

class RecoverableCodeModeToolError extends Error {}

export interface CodeModeResult {
  ok: boolean;
  value?: unknown;
  stdout?: string;
  error?: string;
  outcomeUnknown?: boolean;
  childCalls: Array<{ tool: string; toolCallId: string }>;
}

export interface CodeModeSearchOptions {
  limit: number;
  namespace?: string;
  signal: AbortSignal;
  toolCallId: string;
  tools: readonly AgentTool[];
}

export type CodeModeSearch = (query: string, options: CodeModeSearchOptions) => Promise<readonly { name: string }[]>;

export async function executeCodeModeCell(input: {
  code: string;
  language?: "javascript" | "typescript";
  timeoutMs?: number;
  archiveStdout?: (stdout: string) => Promise<string>;
  parentToolCallId: string;
  tools: readonly AgentTool[];
  admittedTools?: readonly AgentTool[];
  prepareTools?: (query?: string, signal?: AbortSignal) => Promise<readonly AgentTool[]>;
  getModelTools?: () => readonly AgentTool[];
  searchTools?: CodeModeSearch;
  signal?: AbortSignal;
  onToolResult?: (result: AgentToolResult) => void;
  isCurrent: (name: string, tool: AgentTool) => boolean;
  onUnsettled?: (operations: readonly { toolCallId: string; settlement: Promise<unknown> }[]) => void;
  executionPolicy?: CodeModeLimits;
}): Promise<CodeModeResult> {
  const policy = { ...(input.executionPolicy ?? codeModePolicy) };
  if (input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > codeModePolicy.maxCellDurationMs)) throw new Error("Invalid script timeout_ms.");
  for (const key of Object.keys(codeModePolicy) as Array<keyof typeof codeModePolicy>) {
    if (!Number.isSafeInteger(policy[key]) || policy[key] < 1 || policy[key] > codeModePolicy[key]) {
      throw new Error(`Invalid Code Mode limit: ${key}`);
    }
  }
  policy.maxCellDurationMs = Math.min(policy.maxCellDurationMs, input.timeoutMs ?? 120_000);
  const active = new Map([...input.tools.filter((entry) => codeModeNestedToolNames.has(entry.name)), ...(input.admittedTools ?? [])]
    .map((entry) => [entry.name, entry] as const));
  const childCalls: CodeModeResult["childCalls"] = [];
  const pending = new Map<Promise<unknown>, string>();
  const bridgeAbort = new AbortController();
  const cellAbortSignal = input.signal ? AbortSignal.any([input.signal, bridgeAbort.signal]) : bridgeAbort.signal;
  const hostTimers = new Set<ReturnType<typeof setTimeout>>();
  let closed = false;
  let fatalError: string | undefined;
  let discoverySequence = 0;
  let invokeSequence = 0;
  const failDeadline = (message: string): void => {
    if (closed || cellAbortSignal.aborted) return;
    fatalError ??= message;
    bridgeAbort.abort(new Error(message));
  };
  const availableTools = () => [...active.values()].filter((entry) => input.isCurrent(entry.name, entry));
  const discoveryTools = () => [...new Map([...(input.getModelTools?.() ?? []), ...availableTools()].map((entry) => [entry.name, entry])).values()]
    .filter((entry) => input.isCurrent(entry.name, entry));
  const describeDiscovered = (entry: AgentTool) => active.has(entry.name)
    ? toolDescription(entry) : { ...toolDescription(entry), invocation: "direct" };
  const assertOpen = (): void => {
    cellAbortSignal.throwIfAborted();
    if (closed) throw new Error("Code Mode cell has already ended.");
    if (fatalError !== undefined) throw new Error(fatalError);
  };
  const refreshTools = async (query: string): Promise<void> => {
    if (!input.prepareTools) return;
    const prepared = await input.prepareTools(query, cellAbortSignal);
    assertOpen();
    active.clear();
    for (const entry of [...input.tools.filter((entry) => codeModeNestedToolNames.has(entry.name)), ...prepared]) active.set(entry.name, entry);
  };
  const invokeTool = async (args: Record<string, unknown>, setOperationId: (id: string) => void): Promise<unknown> => {
    const name = discoveryString(args.name, "tool name", 500);
    if (!args.args || typeof args.args !== "object" || Array.isArray(args.args)) throw new Error(`Invalid Code Mode arguments for ${name}.`);
    let entry = active.get(name);
    if (!entry) {
      await refreshTools(name);
      entry = active.get(name);
    }
    assertOpen();
    if (!entry || !input.isCurrent(name, entry)) throw new Error(`Tool ${name} is not available in this cell.`);
    const toolCallId = `${input.parentToolCallId}:nested:${String(childCalls.length + 1)}`;
    childCalls.push({ tool: name, toolCallId });
    setOperationId(toolCallId);
    const result: AgentToolResult = await entry.execute(toolCallId, args.args as Record<string, unknown>, cellAbortSignal);
    input.onToolResult?.(result);
    if (result.isError) {
      const ErrorType = result.recoverableError === true ? RecoverableCodeModeToolError : Error;
      throw new ErrorType(`Nested ${name} failed: ${nestedToolFailurePreview(result.details)}`);
    }
    return result.details ?? result.content;
  };
  const search = async (args: Record<string, unknown>, toolCallId: string): Promise<unknown> => {
    const query = discoveryString(args.query, "query", 500);
    const namespace = args.namespace === undefined ? undefined : discoveryString(args.namespace, "namespace", 500);
    const limit = args.limit ?? 8;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new Error("searchTools limit must be an integer between 1 and 20.");
    }
    if (!input.searchTools) throw new Error("Code Mode tool discovery is not configured.");
    await refreshTools(namespace ?? query);
    const candidates = discoveryTools().filter((entry) => namespace === undefined || entry.namespace?.name === namespace);
    const matches = await input.searchTools(query, { limit, namespace, signal: cellAbortSignal, toolCallId, tools: candidates });
    cellAbortSignal.throwIfAborted();
    const unique = new Set<string>();
    const byName = new Map(candidates.map((entry) => [entry.name, entry]));
    return matches.flatMap(({ name }) => {
      const entry = byName.get(name);
      if (!entry || unique.has(name) || !input.isCurrent(name, entry) || unique.size >= limit) return [];
      unique.add(name);
      return [describeDiscovered(entry)];
    });
  };
  const dispatch = async (method: CodeModeBridgeMethod, args: Record<string, unknown>, id: string, setOperationId: (id: string) => void): Promise<unknown> => {
    if (method === "invoke") return await invokeTool(args, setOperationId);
    if (method === "search") return await search(args, id);
    const name = discoveryString(args.name, method === "describeTool" ? "tool name" : "namespace", 500);
    await refreshTools(name);
    if (method === "describeTool") {
      const entry = discoveryTools().find((tool) => tool.name === name);
      return entry ? describeDiscovered(entry) : null;
    }
    const entries = discoveryTools().filter((entry) => entry.namespace?.name === name);
    const namespace = entries[0]?.namespace;
    return namespace ? { ...namespace, tools: entries.map(describeDiscovered) } : null;
  };
  const bridge = async (method: CodeModeBridgeMethod, args: Record<string, unknown>): Promise<unknown> => {
    assertOpen();
    const id = method === "invoke"
      ? `${input.parentToolCallId}:preparing:${String(++invokeSequence)}`
      : `${input.parentToolCallId}:discovery:${String(++discoverySequence)}`;
    let operationId = id;
    const hostTimer = setTimeout(() => {
      failDeadline(`Nested ${method === "invoke" ? String(args.name) : method} (${operationId}) exceeded its ${String(policy.hostCallTimeoutMs)}ms host/approval deadline. Do not replay this cell.`);
    }, policy.hostCallTimeoutMs);
    hostTimers.add(hostTimer);
    const operation = Promise.resolve().then(() => dispatch(method, args, id, (nextId) => {
      operationId = nextId;
      pending.set(operation, nextId);
    }));
    pending.set(operation, id);
    try {
      return await operation;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!closed && (!(error instanceof RecoverableCodeModeToolError) || cellAbortSignal.aborted)) fatalError ??= message;
      throw new Error(fatalError ?? message, { cause: error });
    } finally {
      clearTimeout(hostTimer);
      hostTimers.delete(hostTimer);
      pending.delete(operation);
    }
  };
  let stdout = "";
  let stdoutTruncated = false;
  const cellTimer = setTimeout(() => {
    failDeadline(`Code Mode exceeded its ${String(policy.maxCellDurationMs)}ms whole-cell deadline.`);
  }, policy.maxCellDurationMs);
  let result: CodeModeResult;
  try {
    if (Buffer.byteLength(input.code) > policy.maxSourceBytes) throw new Error("Code Mode source exceeds its byte limit.");
    const value = await runCodeModeScript({
      code: input.code,
      language: input.language ?? "auto",
      limits: {
        executionTimeoutMs: policy.timeoutMs, wallTimeoutMs: policy.maxCellDurationMs, memoryLimitBytes: policy.memoryLimitBytes,
        maxResultBytes: policy.maxResultBytes, maxConsoleOutputBytes: policy.maxConsoleOutputBytes,
        maxToolInputBytes: policy.maxToolInputBytes, maxToolOutputBytes: policy.maxToolOutputBytes, maxInFlightCalls: policy.maxInFlightBridgeRequests
      },
      signal: cellAbortSignal,
      bridge,
      onConsole: (event) => {
        stdout += event.text;
        stdoutTruncated ||= event.truncated;
      }
    });
    cellAbortSignal.throwIfAborted();
    result = fatalError !== undefined
      ? { ok: false, error: fatalError, childCalls }
      : { ok: true, value: value ?? null, childCalls };
  } catch (error) {
    result = { ok: false, error: fatalError ?? (error instanceof Error ? error.message : String(error)), childCalls };
  } finally {
    clearTimeout(cellTimer);
    for (const timer of hostTimers) clearTimeout(timer);
    hostTimers.clear();
  }
  closed = true;
  const detachedChildren = pending.size > 0;
  bridgeAbort.abort(new Error("Code Mode cell ended."));
  if (!await drainHostOperations(pending, hostDrainTimeoutMs)) {
    input.onUnsettled?.([...pending].map(([settlement, toolCallId]) => ({ toolCallId, settlement })));
    result = { ok: false, error: "A nested tool did not settle after Code Mode ended; its outcome is unknown. Do not replay this cell.", outcomeUnknown: true, childCalls };
  }
  if (result.ok && detachedChildren) {
    result = { ok: false, error: "Code Mode returned before all nested tools settled; do not replay this cell.", childCalls };
  }
  if (stdoutTruncated) stdout += "\n[Console capture limit reached; additional output is not retained.]";
  if (stdout.length > 16_000 && input.archiveStdout) {
    let previewEnd = 16_000;
    const last = stdout.charCodeAt(previewEnd - 1);
    const next = stdout.charCodeAt(previewEnd);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) previewEnd--;
    const preview = stdout.slice(0, previewEnd);
    try {
      const archivePath = await input.archiveStdout(stdout);
      result.stdout = preview + `\n[Output truncated. Read ${stdoutTruncated ? "captured" : "full"} stdout at ${archivePath}]`;
    } catch (error) {
      result.ok = false;
      result.error = [result.error, `Stdout archiving failed: ${String(error)}. Do not replay this cell.`].filter(Boolean).join(" ");
      result.stdout = preview + "\n[Output truncated; archive unavailable]";
    }
  } else if (stdout) result.stdout = stdout;
  return result;
}

function nestedToolFailurePreview(details: unknown): string {
  const content = typeof details === "object" && details !== null && "isError" in details && details.isError === true
    && "content" in details && Array.isArray(details.content) ? details.content : [];
  const text = content.flatMap((part: unknown) => typeof part === "object" && part !== null
    && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n").trim();
  if (text && text.length < 2_048 && typeof details === "object" && details !== null
    && "structuredContent" in details && details.structuredContent !== undefined) {
    return `${text}\n${JSON.stringify(details.structuredContent)}`.slice(0, 2_048);
  }
  return (text || String(JSON.stringify(details))).slice(0, 2_048);
}

function discoveryString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) throw new Error(`Invalid Code Mode ${name}.`);
  return value.trim();
}

function toolSummary(entry: AgentTool) {
  return { name: entry.name, description: entry.description, namespace: entry.namespace?.name };
}

function toolDescription(entry: AgentTool) {
  return { ...toolSummary(entry), parameters: entry.parameters, outputSchema: entry.outputSchema, promptGuidelines: entry.promptGuidelines };
}

async function drainHostOperations(operations: ReadonlyMap<Promise<unknown>, string>, timeoutMs: number): Promise<boolean> {
  if (operations.size === 0) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.allSettled([...operations.keys()]).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function codeModeCatalog(tools: readonly AgentTool[]): string {
  return tools
    .filter((entry) => codeModeNestedToolNames.has(entry.name))
    .map((entry) => `${entry.name}: ${entry.description}`)
    .join("\n");
}
