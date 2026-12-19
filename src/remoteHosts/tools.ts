/**
 * 远程项目的文件与命令工具：名称、参数与结果形状和本地工具一致，执行经 SSH 落到远程主机。
 * 文件读写走远端文件助手（带读取时快照校验的原子替换），搜索与命令以 sh -c 在项目目录执行。
 * 工具结果归档与 @attachments/ 仍在本机，交给本地 Read 处理。
 */
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { isToolResultArchiveReference } from "../session/toolResultArchive.js";
import { createUnifiedDiff } from "../utils/diff.js";
import { ToolAccesses } from "../tools/access.js";
import { createReadFileTool, maxReadPageBytes } from "../tools/file/readFile.js";
import { FileChangeUncertainError, fileChangeOutputSchema, type FileChangeResult } from "../tools/file/fileChange.js";
import { applyStringEdit, assertUnicodeText } from "../tools/file/stringEdit.js";
import { hashlineAnchor } from "../tools/file/hashline.js";
import { BoundedUtf8Tail } from "../tools/shell/boundedUtf8Tail.js";
import type { RunCommandResult } from "../tools/shell/runCommand.js";
import type { Tool, ToolContext } from "../tools/types.js";
import { zodToolInput } from "../tools/zodToolInput.js";
import { RemoteFileError, type RemoteDaemon } from "./daemon.js";
import { cdScript, shellQuote, SshConnectionError, type SshExecutor } from "./ssh.js";
import type { RemoteHostRecord } from "./store.js";

export interface RemoteWorkspaceTarget {
  host: RemoteHostRecord;
  /** 远端项目目录的绝对路径。 */
  root: string;
}

type RemoteFiles = Pick<RemoteDaemon, "call">;

interface RemoteBackend {
  ssh: SshExecutor;
  daemon(): Promise<RemoteFiles>;
}

interface RemoteStat { type: "file" | "directory" | "symlink" | "other"; version: string }

const defaultLineCount = 200;
const maxLineCount = 2_000;
const maxReadBytes = 8 * 1024 * 1024;
const maxEditBytes = 4 * 1024 * 1024;
const outputTail = 64 * 1024;

/** 把工作区相对路径解析到远端项目目录内；不能经 .. 或绝对路径离开项目。 */
export function resolveRemotePath(root: string, requested: string): { absolute: string; relative: string } {
  const absolute = path.posix.normalize(path.posix.isAbsolute(requested) ? requested : path.posix.join(root, requested));
  const relative = path.posix.relative(root, absolute);
  if (relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative)) throw new Error(`Path is outside the remote workspace: ${requested}`);
  return { absolute, relative: relative || "." };
}

/** 并发冲突判断用的本地占位路径：每个远程项目在本地的数据目录下各占一份命名空间。 */
function accessPath(context: ToolContext, relative: string): string {
  return path.join(context.workspaceRoot, ".remote-workspace", relative);
}

async function readRemoteText(daemon: RemoteFiles, absolute: string, maxBytes: number): Promise<{ content: string; version: string } | undefined> {
  try {
    const file = await daemon.call<{ b64: string; version: string }>("readFile", { path: absolute, maxBytes });
    const bytes = Buffer.from(file.b64, "base64");
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { content, version: file.version };
  } catch (error) {
    if (error instanceof RemoteFileError && error.code === "ENOENT") return undefined;
    if (error instanceof TypeError) throw new Error(`${absolute} is not valid UTF-8 text.`);
    throw error;
  }
}

async function mutateFile(daemon: RemoteFiles, method: "rename" | "rm" | "writeFile", params: Record<string, unknown>): Promise<void> {
  try {
    await daemon.call(method, params);
  } catch (error) {
    if (error instanceof RemoteFileError && error.code === "EUNCERTAIN") throw new FileChangeUncertainError(error.message, { cause: error });
    throw error;
  }
}

function hostLabel(target: RemoteWorkspaceTarget): string {
  return target.host.name;
}

export function createRemoteWorkspaceTools(context: ToolContext, target: RemoteWorkspaceTarget, remote: RemoteBackend): Tool[] {
  // 每次文件调用都带上项目根目录，由远端助手拒绝经符号链接落到项目外的路径。
  const backend: RemoteBackend = { ssh: remote.ssh, daemon: async () => {
    const daemon = await remote.daemon();
    return { call: async (method, params = {}, timeoutMs) => await daemon.call(method, { ...params, root: target.root }, timeoutMs) };
  } };
  return [readTool(context, target, backend), globTool(context, target, backend), grepTool(context, target, backend),
    writeTool(context, target, backend), editTool(context, target, backend), bashTool(context, target, backend)] as Tool[];
}

function readTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<{ path: string; startLine?: number; lineCount?: number; offset?: number; length?: number }, unknown> {
  const local = createReadFileTool(context);
  return {
    ...local,
    description: `${local.description}\n\nWorkspace files live on the remote host ${hostLabel(target)} (${target.root}).`,
    resolveExecution(args) {
      if (isToolResultArchiveReference(args.path) || args.path.startsWith("@attachments/")) return local.resolveExecution(args);
      if (args.offset !== undefined || args.length !== undefined) throw new Error("Workspace files use startLine and lineCount, not offset and length.");
      const resolved = resolveRemotePath(target.root, args.path);
      return {
        accesses: ToolAccesses.readFile(accessPath(context, resolved.relative)),
        display: { kind: "file_io", operation: "read", path: args.path },
        description: `Read ${args.path}`,
        approvalRule: `Read(${args.path})`,
        async execute({ signal }) {
          signal?.throwIfAborted();
          const file = await readRemoteText(await backend.daemon(), resolved.absolute, maxReadBytes);
          if (!file) throw new Error(`File not found on ${hostLabel(target)}: ${args.path}`);
          const lines = file.content.split(/\r?\n/u);
          if (lines.at(-1) === "") lines.pop();
          const startLine = args.startLine ?? 1;
          const page = lines.slice(startLine - 1, startLine - 1 + Math.min(args.lineCount ?? defaultLineCount, maxLineCount));
          const endLine = page.length === 0 ? startLine - 1 : startLine + page.length - 1;
          const hasMore = endLine < lines.length;
          const content = page.join("\n");
          if (Buffer.byteLength(content) > maxReadPageBytes) throw new Error(`Read page exceeds the ${String(maxReadPageBytes)}-byte output limit; request fewer lines.`);
          return { path: args.path, content, startLine, endLine, hasMore, nextStartLine: hasMore ? endLine + 1 : undefined };
        }
      };
    }
  };
}

function globTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<{ path?: string; pattern?: string; cursor?: string; limit?: number }, unknown> {
  return {
    name: "Glob",
    description: `List workspace files on the remote host ${hostLabel(target)} in stable path order. Supports a workspace-relative root path, glob filtering, and cursor pagination.`,
    promptSnippet: "List workspace files with root, glob, and cursor pagination",
    ...zodToolInput(z.object({
      path: z.string().min(1).optional().describe("Workspace-relative directory to list. Defaults to the workspace root."),
      pattern: z.string().min(1).optional().describe("Optional glob matched against workspace-relative file paths."),
      cursor: z.string().min(1).optional().describe("Exclusive workspace-relative path cursor returned by a previous page."),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum files to return. Defaults to 200.")
    }).strict()),
    capability: "filesystem.list",
    risk: "read",
    resolveExecution(args) {
      const base = resolveRemotePath(target.root, args.path ?? ".");
      return {
        accesses: ToolAccesses.searchTree(accessPath(context, base.relative)),
        display: { kind: "file_io", operation: "list", path: args.path ?? "." },
        description: `List ${args.path ?? "."}`,
        approvalRule: `Glob(${args.path ?? "."})`,
        async execute({ signal }) {
          signal?.throwIfAborted();
          const limit = args.limit ?? 200;
          const prefix = base.relative === "." ? "" : `${base.relative}/`;
          const listed = await (await backend.daemon()).call<{ items: Array<{ path: string }>; truncated: boolean; unreadableDirectories: string[] }>("glob", {
            cwd: base.absolute, prefix, pattern: args.pattern ?? "**/*", cursor: args.cursor, limit: limit + 1, dot: true
          });
          if (listed.truncated) throw new Error("Remote Glob reached its traversal limit; narrow the search directory.");
          const page = listed.items.slice(0, limit).map(item => item.path);
          const hasMore = listed.items.length > limit;
          return { files: page, hasMore, nextCursor: hasMore ? page.at(-1) : undefined,
            unreadableDirectories: listed.unreadableDirectories.length ? listed.unreadableDirectories : undefined };
        }
      };
    }
  };
}

function grepTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<{ query: string; mode?: "literal" | "regex"; path?: string; glob?: string; caseSensitive?: boolean; offset?: number; limit?: number }, unknown> {
  return {
    name: "Grep",
    description: `Search UTF-8 workspace files on the remote host ${hostLabel(target)} with ripgrep (or grep when ripgrep is not installed). Supports literal text or regular expressions, workspace-relative path and glob filters, case control, and offset/limit pagination.`,
    promptSnippet: "Search workspace text with filters and pagination",
    ...zodToolInput(z.object({
      query: z.string().min(1).describe("Single-line literal text or regular expression."),
      mode: z.enum(["literal", "regex"]).optional().describe("Search interpretation. Defaults to literal."),
      path: z.string().min(1).optional().describe("Workspace-relative directory to search. Defaults to the workspace root."),
      glob: z.string().min(1).optional().describe("Optional glob matched against file paths."),
      caseSensitive: z.boolean().optional().describe("Whether matching is case-sensitive. Defaults to true."),
      offset: z.number().int().min(0).optional().describe("Number of matching lines to skip. Defaults to 0."),
      limit: z.number().int().min(1).max(200).optional().describe("Maximum matches to return. Defaults to 50.")
    }).strict()),
    capability: "filesystem.search",
    risk: "read",
    resolveExecution(args) {
      if (args.query.includes("\n") || args.query.includes("\0")) throw new Error("Grep queries must be a single line without NUL bytes.");
      const base = resolveRemotePath(target.root, args.path ?? ".");
      return {
        accesses: ToolAccesses.searchTree(accessPath(context, base.relative)),
        display: { kind: "file_io", operation: "grep", path: args.path ?? ".", detail: args.query },
        description: `Search ${args.query}`,
        approvalRule: `Grep(${args.path ?? "."})`,
        async execute({ signal }) {
          const offset = args.offset ?? 0;
          const limit = args.limit ?? 50;
          const literal = (args.mode ?? "literal") === "literal";
          const ignoreCase = args.caseSensitive === false;
          const rg = ["rg", "--no-config", "--no-heading", "--line-number", "--column", "--null", "--sort=path", "--color=never", ...(literal ? ["-F"] : []), ...(ignoreCase ? ["-i"] : []),
            ...(args.glob ? ["--glob", args.glob] : []), "-e", args.query, "."].map(shellQuote).join(" ");
          const grep = ["grep", "-rInH", "--null", "--exclude-dir=.git", ...(literal ? ["-F"] : ["-E"]), ...(ignoreCase ? ["-i"] : []),
            ...(args.glob ? [`--include=${args.glob}`] : []), "-e", args.query, "."].map(shellQuote).join(" ");
          await (await backend.daemon()).call("lstat", { path: base.absolute });
          const script = `${cdScript(base.absolute)} || exit 96; if command -v rg >/dev/null 2>&1; then printf 'rg\\n'; ${rg}; else printf 'grep\\n'; ${grep}; fi`;
          const result = await backend.ssh.run(target.host, script, { timeoutMs: 60_000, signal, maxOutputBytes: 8 * 1024 * 1024 });
          if (result.exitCode === 96) throw new Error(`Directory not found on ${hostLabel(target)}: ${args.path ?? "."}`);
          if (result.truncated) throw new Error("Remote search output exceeds 8 MiB; narrow the query.");
          if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr.trim() || `Search failed (exit ${String(result.exitCode)}).`);
          const prefix = base.relative === "." ? "" : `${base.relative}/`;
          const ripgrep = result.stdout.startsWith("rg\n");
          // 文件名可含换行和冒号，以 NUL 定界。rg 列号按字节计，本地工具约定按 UTF-16 计。
          const pattern = ripgrep ? /(?:\.\/)?([^\0]+)\0(\d+):(\d+):([^\n]*)\n?/uy : /(?:\.\/)?([^\0]+)\0(\d+):([^\n]*)\n?/uy;
          pattern.lastIndex = result.stdout.indexOf("\n") + 1;
          const rawMatches: Array<{ path: string; line: number; byteCol?: number; text: string }> = [];
          const scannedPaths = new Set<string>();
          while (pattern.lastIndex < result.stdout.length) {
            const match = pattern.exec(result.stdout);
            if (!match) throw new Error("Remote search returned an invalid result.");
            const relativePath = `${prefix}${match[1]!}`;
            scannedPaths.add(relativePath);
            rawMatches.push({
              path: relativePath,
              line: Number(match[2]),
              byteCol: ripgrep ? Number(match[3]) : undefined,
              text: match[ripgrep ? 4 : 3]!.replace(/\r$/u, "")
            });
          }
          if (!ripgrep) rawMatches.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line);
          const page = rawMatches.slice(offset, offset + limit).map((item) => {
            const column = item.byteCol !== undefined
              ? Buffer.from(item.text).subarray(0, item.byteCol - 1).toString("utf8").length + 1
              : literal && !ignoreCase ? Math.max(0, item.text.indexOf(args.query)) + 1 : 1;
            return { path: item.path, line: item.line, column, anchor: hashlineAnchor(item.text, item.line), text: item.text, before: [], after: [] };
          });
          const hasMore = rawMatches.length > offset + limit;
          return { matches: page, offset, limit, hasMore, nextOffset: hasMore ? offset + page.length : undefined, scannedFiles: scannedPaths.size };
        }
      };
    }
  };
}

function writeTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<{ path: string; content: string }, FileChangeResult> {
  return {
    name: "Write",
    description: `Create a new file or overwrite an existing file on the remote host ${hostLabel(target)} with the complete UTF-8 content supplied. Missing parent directories are created. Use Edit for localized changes. Returns {change} with operation create or update, path, committed, diff, and bytes written.`,
    promptSnippet: "Create a new file or replace a file with complete UTF-8 content",
    ...zodToolInput(z.object({
      path: z.string().min(1).describe("Workspace-relative file path to create or overwrite."),
      content: z.string().describe("Complete UTF-8 file content.")
    }).strict()),
    outputSchema: fileChangeOutputSchema,
    capability: "filesystem.write",
    risk: "write",
    resolveExecution(args) {
      assertUnicodeText(args.content, "content");
      const resolved = resolveRemotePath(target.root, args.path);
      const server = hostLabel(target);
      return {
        accesses: ToolAccesses.writeFile(accessPath(context, resolved.relative)),
        fileChange: { operation: "write", path: resolved.relative, server },
        fileChangeIsResult: true,
        display: { kind: "file_io", operation: "write", path: resolved.relative, content: args.content },
        description: `Write ${resolved.relative}`,
        retrySafety: "unsafe",
        approvalRule: `Write(${args.path})`,
        async execute({ signal, onFileChangeCommitted, onExecutionState }) {
          signal?.throwIfAborted();
          const daemon = await backend.daemon();
          const before = await readRemoteText(daemon, resolved.absolute, maxReadBytes);
          const change: FileChangeResult["change"] = { operation: before ? "update" : "create", path: resolved.relative, committed: true,
            diff: createUnifiedDiff(resolved.relative, before?.content ?? "", args.content, before ? "update" : "create"), bytes: Buffer.byteLength(args.content, "utf8"), server };
          signal?.throwIfAborted();
          await mutateFile(daemon, "writeFile", { path: resolved.absolute, b64: Buffer.from(args.content, "utf8").toString("base64"), mkdirp: true, expected: before?.version ?? null });
          await onFileChangeCommitted?.(change);
          if (!onFileChangeCommitted) onExecutionState?.("side_effect_committed", `Wrote ${resolved.relative} on ${server}`);
          return { change };
        }
      };
    }
  };
}

type RemoteEditArgs = { operation: "update"; path: string; old_string: string; new_string: string; replace_all: boolean } | { operation: "delete"; path: string } | { operation: "move"; path: string; to: string };

function editTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<RemoteEditArgs, FileChangeResult> {
  const schema = z.union([
    z.object({ operation: z.literal("update").default("update").describe("Replace text in an existing file; the default operation"), path: z.string().min(1).describe("Workspace-relative file path to update"),
      old_string: z.string().min(1).describe("Text copied from Read, including whitespace; must identify one occurrence unless replace_all is true"),
      new_string: z.string().describe("Replacement text"), replace_all: z.boolean().default(false).describe("Replace every occurrence") }).strict(),
    z.object({ operation: z.literal("delete").describe("Remove one regular file"), path: z.string().min(1).describe("Workspace-relative file path to delete") }).strict(),
    z.object({ operation: z.literal("move").describe("Move one regular file without overwriting the destination"), path: z.string().min(1).describe("Workspace-relative source file path"), to: z.string().min(1).describe("Workspace-relative destination path; must not exist") }).strict()
  ]);
  return {
    name: "Edit",
    description: `Change one existing file on the remote host ${hostLabel(target)} with operation update, delete, or move.\n\nupdate (default): Read first, then supply old_string and new_string. Include enough context for one match; use replace_all only when every occurrence should change.\n\nReturns {change} with operation, path, committed, diff, and operation-specific details.`,
    promptSnippet: "Update, delete, or move one workspace file",
    ...zodToolInput<RemoteEditArgs>(schema as unknown as z.ZodType<RemoteEditArgs>),
    outputSchema: fileChangeOutputSchema,
    capability: "filesystem.edit",
    risk: "write",
    resolveExecution(args) {
      const source = resolveRemotePath(target.root, args.path);
      const destination = args.operation === "move" ? resolveRemotePath(target.root, args.to) : undefined;
      const server = hostLabel(target);
      return {
        accesses: destination ? [...ToolAccesses.readWriteFile(accessPath(context, source.relative)), ...ToolAccesses.writeFile(accessPath(context, destination.relative))]
          : ToolAccesses.readWriteFile(accessPath(context, source.relative)),
        fileChange: { operation: args.operation, path: source.relative, destinationPath: destination?.relative, server },
        fileChangeIsResult: true,
        display: { kind: "file_io", operation: args.operation, path: source.relative, destinationPath: destination?.relative },
        description: destination ? `Move ${source.relative} to ${destination.relative}` : `${args.operation === "delete" ? "Delete" : "Update"} ${source.relative}`,
        retrySafety: "unsafe",
        approvalRule: destination ? `Edit(move:${source.relative}->${destination.relative})` : `Edit(${args.operation}:${source.relative})`,
        async execute({ signal, onFileChangeCommitted, onExecutionState }) {
          signal?.throwIfAborted();
          const daemon = await backend.daemon();
          const committed = async (change: FileChangeResult["change"]): Promise<FileChangeResult> => {
            await onFileChangeCommitted?.(change);
            if (!onFileChangeCommitted) onExecutionState?.("side_effect_committed", `${change.operation} ${change.path} on ${server}`);
            return { change };
          };
          if (args.operation === "move") {
            const stat = await daemon.call<RemoteStat>("lstat", { path: source.absolute });
            if (stat.type !== "file") throw new Error(`Only regular files can be moved: ${source.relative}`);
            signal?.throwIfAborted();
            await mutateFile(daemon, "rename", { from: source.absolute, to: destination!.absolute, expected: stat.version });
            return await committed({ operation: "move", path: source.relative, destinationPath: destination!.relative, committed: true,
              diff: `diff --git a/${source.relative} b/${destination!.relative}\nsimilarity index 100%\nrename from ${source.relative}\nrename to ${destination!.relative}`, server });
          }
          const file = await readRemoteText(daemon, source.absolute, maxEditBytes);
          if (!file) throw new Error(`File not found on ${server}: ${source.relative}`);
          if (args.operation === "delete") {
            signal?.throwIfAborted();
            await mutateFile(daemon, "rm", { path: source.absolute, expected: file.version });
            return await committed({ operation: "delete", path: source.relative, committed: true, diff: createUnifiedDiff(source.relative, file.content, "", "delete"), server });
          }
          const next = applyStringEdit(file.content, args.old_string, args.new_string, args.replace_all);
          signal?.throwIfAborted();
          await mutateFile(daemon, "writeFile", { path: source.absolute, b64: Buffer.from(next.content, "utf8").toString("base64"), expected: file.version });
          return await committed({ operation: "update", path: source.relative, committed: true, diff: createUnifiedDiff(source.relative, file.content, next.content, "update"),
            edits: next.replacements, firstChangedLine: next.firstChangedLine, server });
        }
      };
    }
  };
}

function bashTool(context: ToolContext, target: RemoteWorkspaceTarget, backend: RemoteBackend): Tool<{ command: string; description?: string; cwd?: string; timeoutMs?: number }, RunCommandResult & { background: false }> {
  return {
    name: "Bash",
    description: `Run a shell command in the workspace on the remote host ${hostLabel(target)} over SSH (sh login shell, project directory as the working directory). Foreground only, with a bounded timeout; long-running servers are not supported on remote hosts.`,
    promptSnippet: "Run a finite command on the remote host",
    promptGuidelines: ["Provide a brief description of the command purpose in the user's language", "Pass a workspace-relative cwd for commands in a subdirectory"],
    ...zodToolInput(z.object({
      command: z.string().min(1).describe("Shell command to run in the workspace."),
      description: z.string().trim().max(200).optional().describe("Brief task description in the user's language for the activity row."),
      cwd: z.string().min(1).optional().describe("Optional workspace-relative working directory."),
      timeoutMs: z.number().int().min(1).max(600_000).optional().describe("Timeout in milliseconds; defaults to 120000.")
    }).strict()),
    capability: "shell.execute",
    risk: "execute",
    resolveExecution(args) {
      const cwd = resolveRemotePath(target.root, args.cwd ?? ".");
      const preview = args.command.length > 80 ? `${args.command.slice(0, 80)}...` : args.command;
      return {
        accesses: ToolAccesses.all(),
        display: { kind: "command", command: args.command, cwd: cwd.relative === "." ? undefined : cwd.relative, description: args.description },
        description: args.description ?? `Run ${preview}`,
        retrySafety: "unsafe",
        approvalRule: `Bash(${args.command})`,
        async execute({ signal, onUpdate }) {
          // 远端先用登录 shell 载入用户环境，再在项目目录执行命令；不转发本机环境变量与凭据。
          const script = `${cdScript(cwd.absolute)} || { printf '%s\\n' ${shellQuote("Directory not found: " + cwd.relative)} >&2; exit 96; }; exec sh -lc ${shellQuote(args.command)}`;
          const decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
          const emit = (kind: "stdout" | "stderr", chunk?: Buffer): void => {
            const text = chunk ? decoders[kind].write(chunk) : decoders[kind].end();
            if (text) onUpdate?.({ kind, text });
          };
          const result = await backend.ssh.run(target.host, script, { timeoutMs: args.timeoutMs ?? 120_000, signal,
            onStdout: chunk => emit("stdout", chunk), onStderr: chunk => emit("stderr", chunk) })
            .catch(error => {
              if (error instanceof SshConnectionError && error.mark.includes("timed out")) return { stdout: "", stderr: error.message, exitCode: -1, timedOut: true };
              throw error;
            });
          emit("stdout");
          emit("stderr");
          const tail = (text: string): string => {
            if (Buffer.byteLength(text) <= outputTail) return text;
            const buffer = new BoundedUtf8Tail(outputTail);
            buffer.append(text);
            return buffer.toString();
          };
          const stdout = tail(result.stdout);
          const stderr = tail(result.stderr);
          const timedOut = "timedOut" in result;
          return {
            background: false,
            status: timedOut ? "timed_out" : result.exitCode === 0 ? "completed" : "failed",
            stdout, stderr,
            stdoutBytes: Buffer.byteLength(result.stdout), stdoutRetainedBytes: Buffer.byteLength(stdout), stdoutTruncated: stdout.length < result.stdout.length, stdoutTruncationDirection: stdout.length < result.stdout.length ? "tail" : undefined,
            stderrBytes: Buffer.byteLength(result.stderr), stderrRetainedBytes: Buffer.byteLength(stderr), stderrTruncated: stderr.length < result.stderr.length, stderrTruncationDirection: stderr.length < result.stderr.length ? "tail" : undefined,
            exitCode: result.exitCode,
            sandbox: `remote host ${hostLabel(target)} over SSH`
          };
        }
      };
    }
  };
}
