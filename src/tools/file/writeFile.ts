import { z } from "zod";
import { createUnifiedDiff } from "../../utils/diff.js";
import { resolveWorkspacePath, toWorkspaceRelative } from "../../workspace/resolvePath.js";
import { ToolAccesses } from "../access.js";
import type { Tool, ToolContext } from "../types.js";
import { zodToolInput } from "../zodToolInput.js";
import { fileChangeOutputSchema, type FileChangeResult } from "./fileChange.js";
import { assertUnicodeText } from "./stringEdit.js";
import { atomicWriteWorkspaceUtf8File, readUtf8FileForEdit } from "./safeFileIo.js";

export interface WriteFileArgs {
  path: string;
  content: string;
}

const writeFileInput = zodToolInput(z.object({
  path: z.string().min(1).describe("Workspace-relative file path to create or overwrite."),
  content: z.string().describe("Complete UTF-8 file content. Replaces all existing content; an empty string writes an empty file.")
}).strict());

export function createWriteFileTool(context: ToolContext): Tool<WriteFileArgs, FileChangeResult> {
  return {
    name: "Write",
    description: "Create a new workspace file or overwrite an existing file with the complete UTF-8 content supplied. Missing parent directories are created safely. Use Edit for localized changes; Write replaces the entire file. Returns {change} with operation create or update, path, committed, diff, and bytes written.",
    promptSnippet: "Create a new file or replace a file with complete UTF-8 content",
    promptGuidelines: ["Use Write for new files or intentional full rewrites; use Edit for localized changes"],
    ...writeFileInput,
    outputSchema: fileChangeOutputSchema,
    capability: "filesystem.write",
    risk: "write",
    resolveExecution(args) {
      assertUnicodeText(args.content, "content");
      const absolutePath = resolveWorkspacePath(context.workspaceRoot, args.path, context.ignore);
      const path = toWorkspaceRelative(context.workspaceRoot, absolutePath);
      return {
        accesses: ToolAccesses.writeFile(absolutePath),
        fileChange: { operation: "write", path },
        fileChangeIsResult: true,
        display: { kind: "file_io", operation: "write", path, content: args.content },
        description: `Write ${path}`,
        retrySafety: "unsafe",
        approvalRule: `Write(${args.path})`,
        async execute({ signal, approvedFile, onFileChangeCommitted, onExecutionState }) {
          signal?.throwIfAborted();
          const currentPath = resolveWorkspacePath(context.workspaceRoot, args.path, context.ignore);
          if (currentPath !== absolutePath) throw new Error("The write target changed after the tool call was prepared.");
          if (approvedFile && approvedFile.path !== absolutePath) {
            throw new Error("The approved write target does not match the prepared tool target.");
          }
          const before = await readOptionalFile(absolutePath, signal);
          const change: FileChangeResult["change"] = {
            operation: before.snapshot ? "update" : "create",
            path,
            committed: true,
            diff: createUnifiedDiff(path, before.content, args.content, before.snapshot ? "update" : "create"),
            bytes: Buffer.byteLength(args.content, "utf8")
          };
          await atomicWriteWorkspaceUtf8File(
            context.workspaceRoot,
            absolutePath,
            args.content,
            approvedFile ? approvedFile.snapshot : before.snapshot,
            signal,
            async (evidence) => {
              await onFileChangeCommitted?.(change);
              if (!onFileChangeCommitted) onExecutionState?.("side_effect_committed", evidence);
            }
          );
          return { change };
        }
      };
    }
  };
}

export async function readOptionalFile(filePath: string, signal?: AbortSignal, requireValidUtf8 = false): Promise<{
  content: string;
  snapshot: Awaited<ReturnType<typeof readUtf8FileForEdit>>["snapshot"] | null;
}> {
  try {
    return await readUtf8FileForEdit(filePath, signal, requireValidUtf8);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return { content: "", snapshot: null };
    }
    throw error;
  }
}
