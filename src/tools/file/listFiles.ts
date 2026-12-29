import path from "node:path";
import { z } from "zod";
import { resolveWorkspaceDirectory, toWorkspaceRelative } from "../../workspace/resolvePath.js";
import { scanWorkspace } from "../../workspace/workspaceScan.js";
import { ToolAccesses } from "../access.js";
import type { Tool, ToolContext } from "../types.js";

export interface ListFilesArgs {
  path?: string;
  pattern?: string;
  cursor?: string;
  limit?: number;
}

export interface ListFilesResult {
  files: string[];
  hasMore: boolean;
  nextCursor?: string;
  unreadableDirectories?: string[];
}

const defaultLimit = 200;
const maxLimit = 1_000;

const listSchema = z.object({
  path: z.string().min(1).optional(),
  pattern: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(maxLimit).optional()
}) satisfies z.ZodType<ListFilesArgs>;

export function createListFilesTool(context: ToolContext): Tool<ListFilesArgs, ListFilesResult> {
  return {
    name: "Glob",
    description: "List workspace files in stable path order. Supports a workspace-relative root path, glob filtering, and cursor pagination.",
    promptSnippet: "List workspace files with root, glob, and cursor pagination",
    promptGuidelines: [
      "Continue with nextCursor when hasMore is true; pattern matches workspace-relative paths",
      "unreadableDirectories means the listing is incomplete even when hasMore is false"
    ],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "Workspace-relative directory to list. Defaults to the workspace root." },
        pattern: { type: "string", minLength: 1, description: "Optional glob matched against workspace-relative file paths." },
        cursor: { type: "string", minLength: 1, description: "Exclusive workspace-relative path cursor returned by a previous page." },
        limit: { type: "integer", minimum: 1, maximum: maxLimit, description: `Maximum files to return. Defaults to ${String(defaultLimit)}.` }
      },
      required: [],
      additionalProperties: false
    },
    schema: listSchema,
    capability: "filesystem.list",
    risk: "read",
    resolveExecution(args) {
      const listRoot = resolveWorkspaceDirectory(context.workspaceRoot, args.path ?? ".", context.ignore);
      const relativeRoot = normalizePath(toWorkspaceRelative(context.workspaceRoot, listRoot));
      const pattern = args.pattern;
      const cursor = args.cursor;
      if (args.pattern !== undefined && !pattern?.trim()) throw new Error("Glob requires a non-empty pattern.");
      if (args.cursor !== undefined && !cursor) throw new Error("Glob requires a non-empty cursor.");
      if (pattern) path.matchesGlob("validation-path", pattern);
      return {
        accesses: ToolAccesses.searchTree(listRoot),
        display: { kind: "file_io", operation: "list", path: args.path ?? ".", detail: pattern ?? `limit ${String(args.limit ?? defaultLimit)}` },
        description: pattern ? `Expand ${pattern} under ${args.path ?? "."}` : `List ${args.path ?? "."}`,
        approvalRule: "Glob",
        async execute({ signal }) {
          signal?.throwIfAborted();
          const currentRoot = resolveWorkspaceDirectory(context.workspaceRoot, args.path ?? ".", context.ignore);
          if (currentRoot !== listRoot) throw new Error("The list root changed after the tool call was prepared.");
          const limit = args.limit ?? defaultLimit;
          const { files: candidates, skippedDirectories } = await (context.scanWorkspace ?? scanWorkspace)({
            root: context.workspaceRoot, ignore: context.ignore, limit: limit + 1, relativeRoot, glob: pattern, cursor
          }, signal);
          const files = candidates.slice(0, limit).map(normalizePath);
          const hasMore = candidates.length > limit;
          const result: ListFilesResult = {
            files,
            hasMore,
            nextCursor: hasMore ? files.at(-1) : undefined
          };
          if (skippedDirectories.length) result.unreadableDirectories = skippedDirectories;
          return result;
        }
      };
    }
  };
}

function normalizePath(value: string): string {
  return value.split(path.sep).join("/");
}
