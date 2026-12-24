import { execFile } from "node:child_process";
import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isIgnoredPath } from "../workspace/ignore.js";
import { resolveWorkspaceDirectory, resolveWorkspacePath } from "../workspace/resolvePath.js";
import { gitInspectionEnvironment } from "../tools/git/environment.js";
import { openBoundRegularFile } from "../tools/file/safeFileIo.js";
import { pathExists } from "../utils/fs.js";
import { programPath } from "../utils/programs.js";

const execFileAsync = promisify(execFile);

export interface ProjectContext {
  cwd: string;
  packageManager: string;
  packageJson?: PackageJsonSummary;
  tsconfig?: TsconfigSummary;
  readme?: string;
  srcTree: string[];
  gitStatus: string;
}

export interface PackageJsonSummary {
  name?: string;
  version?: string;
  type?: string;
  scripts: string[];
  dependencies: string[];
  devDependencies: string[];
}

export interface TsconfigSummary {
  compilerOptions: Record<string, unknown>;
  include?: unknown;
  exclude?: unknown;
}

export async function collectProjectContext(workspaceRoot: string, ignore: string[], signal?: AbortSignal): Promise<ProjectContext> {
  signal?.throwIfAborted();
  const [packageManager, packageJson, tsconfig, readme, srcTree, gitStatus] = await Promise.all([
    detectPackageManager(workspaceRoot, ignore, signal),
    readPackageJsonSummary(workspaceRoot, ignore, signal),
    readTsconfigSummary(workspaceRoot, ignore, signal),
    readTextSummary(workspaceRoot, "README.md", ignore, 3000, signal),
    readSrcTree(workspaceRoot, ignore, 120, signal),
    readGitStatus(workspaceRoot, signal)
  ]);
  signal?.throwIfAborted();

  return {
    cwd: workspaceRoot,
    packageManager,
    packageJson,
    tsconfig,
    readme,
    srcTree,
    gitStatus
  };
}

export function formatProjectContext(context: ProjectContext): string {
  return [
    `cwd: ${context.cwd}`,
    `packageManager: ${context.packageManager}`,
    context.packageJson ? `package.json: ${JSON.stringify(context.packageJson, null, 2)}` : "package.json: (missing)",
    context.tsconfig ? `tsconfig.json: ${JSON.stringify(context.tsconfig, null, 2)}` : "tsconfig.json: (missing)",
    `README.md:\n${context.readme ?? "(missing)"}`,
    `src tree:\n${context.srcTree.length ? context.srcTree.join("\n") : "(missing or empty)"}`,
    `git status:\n${context.gitStatus || "(clean)"}`
  ].join("\n\n");
}

async function detectPackageManager(workspaceRoot: string, ignore: string[], signal?: AbortSignal): Promise<string> {
  // 通过 lockfile 并行探测包管理器，结果仍按 pnpm > yarn > npm > bun 优先级选取。
  signal?.throwIfAborted();
  const [hasPnpm, hasYarn, hasNpm, hasBun] = await Promise.all([
    hasWorkspaceFile(workspaceRoot, "pnpm-lock.yaml", ignore),
    hasWorkspaceFile(workspaceRoot, "yarn.lock", ignore),
    hasWorkspaceFile(workspaceRoot, "package-lock.json", ignore),
    hasWorkspaceFile(workspaceRoot, "bun.lockb", ignore)
  ]);
  signal?.throwIfAborted();
  if (hasPnpm) return "pnpm";
  if (hasYarn) return "yarn";
  if (hasNpm) return "npm";
  if (hasBun) return "bun";
  return "unknown";
}

async function readPackageJsonSummary(workspaceRoot: string, ignore: string[], signal?: AbortSignal): Promise<PackageJsonSummary | undefined> {
  signal?.throwIfAborted();
  const filePath = resolveProjectFile(workspaceRoot, "package.json", ignore);
  if (!filePath || !(await pathExists(filePath))) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(await readProjectText(filePath, signal)) as unknown;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
  signal?.throwIfAborted();
  if (!isRecord(value)) return undefined;
  return {
    name: stringValue(value.name),
    version: stringValue(value.version),
    type: stringValue(value.type),
    scripts: objectKeys(value.scripts),
    dependencies: objectKeys(value.dependencies),
    devDependencies: objectKeys(value.devDependencies)
  };
}

async function readTsconfigSummary(workspaceRoot: string, ignore: string[], signal?: AbortSignal): Promise<TsconfigSummary | undefined> {
  signal?.throwIfAborted();
  const filePath = resolveProjectFile(workspaceRoot, "tsconfig.json", ignore);
  if (!filePath || !(await pathExists(filePath))) return undefined;
  let value: unknown;
  try {
    value = parseJsonc(await readProjectText(filePath, signal));
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
  signal?.throwIfAborted();
  if (!isRecord(value)) return undefined;
  const compilerOptions = isRecord(value.compilerOptions) ? value.compilerOptions : {};
  return {
    compilerOptions,
    include: value.include,
    exclude: value.exclude
  };
}

async function readTextSummary(workspaceRoot: string, requestedPath: string, ignore: string[], maxChars: number, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted();
  const filePath = resolveProjectFile(workspaceRoot, requestedPath, ignore);
  if (!filePath || !(await pathExists(filePath))) return undefined;
  let content: string;
  try {
    content = await readProjectText(filePath, signal);
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
  signal?.throwIfAborted();
  return content.slice(0, maxChars);
}

async function readProjectText(filePath: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const handle = await openBoundRegularFile(filePath);
  try {
    signal?.throwIfAborted();
    return await handle.readFile({ encoding: "utf8", signal });
  } finally {
    await handle.close();
  }
}

async function readSrcTree(workspaceRoot: string, ignore: string[], limit: number, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const srcRoot = resolveProjectDirectory(workspaceRoot, "src", ignore);
  if (!srcRoot || !(await pathExists(srcRoot))) return [];
  const entries: string[] = [];
  await walk(srcRoot, "src", 0);
  return entries;

  async function walk(currentDir: string, relativeDir: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    if (entries.length >= limit || depth > 6) return;
    let dirEntries: Dirent[];
    try {
      dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      signal?.throwIfAborted();
      return;
    }
    dirEntries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of dirEntries) {
      signal?.throwIfAborted();
      if (entries.length >= limit) return;
      const relativePath = path.join(relativeDir, entry.name);
      if (isIgnoredPath(relativePath, ignore)) continue;
      if (entry.isSymbolicLink()) continue;
      entries.push(`${"  ".repeat(depth)}${entry.isDirectory() ? "[d] " : "[f] "}${relativePath}`);
      if (entry.isDirectory()) {
        const childDirectory = resolveProjectDirectory(workspaceRoot, relativePath, ignore);
        if (childDirectory) await walk(childDirectory, relativePath, depth + 1);
      }
    }
  }
}

async function readGitStatus(workspaceRoot: string, signal?: AbortSignal): Promise<string> {
  try {
    signal?.throwIfAborted();
    const result = await execFileAsync(programPath("git"), [
      "--no-pager",
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--short",
      "--ignore-submodules=all"
    ], { cwd: workspaceRoot, env: gitInspectionEnvironment(), timeout: 10_000, signal });
    signal?.throwIfAborted();
    return result.stdout.replace(/\r?\n$/u, "");
  } catch {
    signal?.throwIfAborted();
    return "(not a git repository)";
  }
}

async function hasWorkspaceFile(workspaceRoot: string, requestedPath: string, ignore: string[]): Promise<boolean> {
  const filePath = resolveProjectFile(workspaceRoot, requestedPath, ignore);
  return filePath ? await pathExists(filePath) : false;
}

function resolveProjectFile(workspaceRoot: string, requestedPath: string, ignore: string[]): string | undefined {
  try {
    return resolveWorkspacePath(workspaceRoot, requestedPath, ignore);
  } catch {
    return undefined;
  }
}

function resolveProjectDirectory(workspaceRoot: string, requestedPath: string, ignore: string[]): string | undefined {
  try {
    return resolveWorkspaceDirectory(workspaceRoot, requestedPath, ignore);
  } catch {
    return undefined;
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseJsonc(text: string): unknown {
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  let output = "";
  let inString = false;
  let pendingComma = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      output += char;
      if (char === "\\" && index + 1 < text.length) {
        index += 1;
        output += text[index]!;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      pendingComma = -1;
      output += char;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }
    if (char === ",") {
      pendingComma = output.length;
      output += char;
      continue;
    }
    if ((char === "}" || char === "]") && pendingComma >= 0 && !/\S/.test(output.slice(pendingComma + 1))) {
      output = output.slice(0, pendingComma);
    }
    if (!/\s/.test(char)) pendingComma = -1;
    output += char;
  }
  return JSON.parse(output);
}

function objectKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value).sort() : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
