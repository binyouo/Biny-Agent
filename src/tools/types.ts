import type { WorkspaceScanner } from "../workspace/workspaceScan.js";
import type { z } from "zod";
import { createHash } from "node:crypto";
import type { ToolAccessList } from "./access.js";
import type { FileSnapshot } from "./file/safeFileIo.js";
import type { PreparedFileChange, CommittedFileChange } from "./file/fileChange.js";
import type { JsonObjectSchema, JsonSchema } from "./schema.js";

export type ToolSource = "builtin" | "mcp" | "skill" | "plugin" | "subagent";
export type ToolRisk = "read" | "write" | "execute";
export type ToolExposure = "direct" | "model-only" | "codemode" | "deferred" | "hidden";

export interface ToolNamespace {
  name: string;
  description?: string;
  instructions?: string;
}

export type ToolExecutionState =
  | "not_started"
  | "running"
  | "admitted"
  | "side_effect_committed"
  | "cancel_requested"
  | "cancelled"
  | "succeeded"
  | "failed"
  | "unknown";

export type ToolRetrySafety = "safe" | "idempotent" | "unsafe" | "unknown";
export type ToolExecutionResultStatus = "cancelled" | "succeeded" | "failed" | "unknown";
export type ToolOutcomeUnknownReason =
  | "host_restarted"
  | "host_shutdown"
  | "timeout"
  | "interrupted"
  | "replaced"
  | "cancelled"
  | "paused"
  | "result_persistence_failed"
  | "unsettled_previous_invocation"
  | "operation_identity_ambiguous"
  | "transport_error";

export class ToolOutcomeUnknownError extends Error {
  readonly code = "tool_outcome_unknown";

  constructor(readonly reason: ToolOutcomeUnknownReason, detail: string) {
    super(detail);
    this.name = "ToolOutcomeUnknownError";
  }
}

export function createToolOperationId(sessionId: string, toolCallId: string): string {
  return `op_${createHash("sha256").update(`${sessionId}\0${toolCallId}`).digest("hex")}`;
}

export type ToolUpdateKind = "stdout" | "stderr" | "progress" | "status" | "custom";

export interface ToolUpdate {
  kind: ToolUpdateKind;
  text?: string;
  percent?: number;
  customKind?: string;
  customData?: unknown;
}

export interface ApprovedFileSnapshot {
  path: string;
  snapshot: FileSnapshot | null;
}

export interface ToolExecutionContext {
  toolDiscoveryNames?: ReadonlySet<string>;
  toolDiscoveryModelNames?: ReadonlySet<string>;
  toolDiscoveryNamespace?: string;
  prepareToolDiscovery?: (query?: string, signal?: AbortSignal) => Promise<{ pending: string[]; timedOut: boolean }>;
  mcpResultMode?: "envelope";
  computerMcpLeaseId?: string;
  deniedPaths?: readonly string[];
  toolCallId: string;
  operationId: string;
  sessionId?: string;
  runId?: string;
  turnId?: string;
  signal?: AbortSignal;
  onDispatched?: () => void;
  onUpdate?: (update: ToolUpdate) => void;
  onImage?: (image: { type: "image"; data: string; mimeType: string }) => boolean;
  onExecutionState?: (state: ToolExecutionState, evidence?: string) => void;
  onFileChangeCommitted?: (change: CommittedFileChange) => Promise<void>;
  approvedFile?: ApprovedFileSnapshot;
}

export type ToolInputDisplay =
  | { kind: "file_io"; operation: "read" | "write" | "update" | "delete" | "move" | "list" | "search" | "grep" | "git"; path?: string; destinationPath?: string; content?: string; before?: string; after?: string; detail?: string }
  | { kind: "command"; command: string; cwd?: string; description?: string; language?: string }
  | { kind: "generic"; summary: string; detail?: unknown };

export interface RunnableToolExecution<TResult = unknown> {
  accesses?: ToolAccessList;
  fileChange?: PreparedFileChange;
  fileChangeIsResult?: boolean;
  display?: ToolInputDisplay;
  description?: string;
  retrySafety?: ToolRetrySafety;
  approvalRule: string;
  interpretResult?(result: TResult, context: { script?: boolean }): { result: unknown; errorMessage?: string };
  execute(context: ToolExecutionContext): Promise<TResult>;
}

export type ToolExecution<TResult = unknown> = RunnableToolExecution<TResult> | { isError: true; result: TResult; errorMessage: string };

export interface Tool<TArgs = unknown, TResult = unknown> {
  name: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: JsonObjectSchema;
  outputSchema?: JsonSchema;
  schema: z.ZodType<TArgs, unknown>;
  exposure?: ToolExposure;
  namespace?: ToolNamespace;
  mcpIdentity?: { serverName: string; toolName: string };
  source?: ToolSource;
  capability?: string;
  risk?: ToolRisk;
  providerTool?: "openai-apply-patch";
  resolveExecution(args: TArgs): ToolExecution<TResult> | Promise<ToolExecution<TResult>>;
}

export interface ToolContext {
  workspaceRoot: string;
  ignore: string[];
  attachmentRoot?: string;
  /** Glob 和 Grep 用来列出文件，默认在本进程内扫描。 */
  scanWorkspace?: WorkspaceScanner;
  /** Read 用来读本机文件的一页，没有时在本进程内读。 */
  readPage?: ReadPageProvider;
}

export interface ReadPageRequest {
  /** 解析并通过权限检查之后的绝对路径。 */
  path: string;
  startLine: number;
  lineCount: number;
}

/** 不带 hashline 的一页：各行用 LF 连接，lines 是行数。 */
export interface ReadPage {
  content: string;
  lines: number;
  hasMore: boolean;
}

/** 返回 undefined 表示给不出可用的页，Read 在本进程内重读。只在调用方自己取消时抛错。 */
export type ReadPageProvider = (request: ReadPageRequest, signal?: AbortSignal) => Promise<ReadPage | undefined>;
