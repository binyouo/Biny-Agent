import { constants, promises as fs, type BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { maxSkillFileBytes, parseSkillDocument, readSkillMetadataFields, type SkillMetadata } from "./skillDocument.js";
import { z } from "zod";
import { ToolAccesses } from "../tools/access.js";
import type { Tool } from "../tools/types.js";
import { DEFAULT_PROJECT_SKILL_PATHS, defaultGlobalSkillRoots, GLOBAL_SKILL_ROOT_CONVENTIONS, isBinyGlobalSkillRoot, skillRootPrecedence, type SkillRootSource } from "./skillRoots.js";
import { resolveSkillActivation } from "./skillActivation.js";
import { createSkillId, createSkillRef } from "./skillRef.js";
import type { SkillRef } from "./skillTypes.js";
import type { CapabilitySelectionValue } from "../agent/capabilitySelection.js";
import { builtinSkillRoot } from "./builtinSkills.js";
import { isManagedSkillVersionPath, readManagedSkillVersion } from "./skillVersions.js";

const maxSkillResourceBytes = 512 * 1024;
const maxSkillDescriptionChars = 1024;

export type SkillScope = "builtin" | "project" | "global";

export interface SkillDefinition extends SkillMetadata {
  ref: SkillRef;
  id: string;
  name: string;
  description: string;
  path: string;
  filePath: string;
  rootPath: string;
  scope: SkillScope;
  source: SkillRootSource;
  alwaysInject: boolean;
}

export interface SkillBundle {
  skills: SkillDefinition[];
  paths: string[];
  instructions: Record<string, string>;
  prompt: string;
  warnings: string[];
  conflicts: SkillConflict[];
  errors: string[];
}

export interface SkillConflict {
  name: string;
  winner: SkillDefinition;
  shadowed: SkillDefinition[];
}

export interface LoadSkillsOptions {
  workspaceRoot: string;
  projectPaths: string[];
  globalRoot?: string;
  globalDefaults?: Readonly<Record<string, boolean>>;
  projectOverrides?: Readonly<Record<string, boolean>>;
}

interface SkillFileSnapshot {
  device: bigint;
  inode: bigint;
  size: bigint;
  mode: bigint;
  links: bigint;
  modifiedAt: bigint;
  changedAt: bigint;
}

interface SkillFileCandidate {
  path: string;
  rootPath: string;
  snapshot: SkillFileSnapshot;
}

interface SkillCandidate {
  skill: SkillDefinition;
  content: string;
  precedence: number;
}

interface ParsedSkillCacheEntry {
  snapshot: SkillFileSnapshot;
  content: string;
  name: string;
  description: string;
  frontmatter: SkillMetadata;
}

const parsedSkillCache = new Map<string, ParsedSkillCacheEntry>();
const maxParsedSkillCacheEntries = 512;

export async function loadSkills(options: LoadSkillsOptions): Promise<SkillBundle> {
  const canonicalWorkspace = await fs.realpath(path.resolve(options.workspaceRoot));

  const collectProjectScope = async (): Promise<{ candidates: SkillCandidate[]; warnings: string[]; errors: string[] }> => {
    const candidates: SkillCandidate[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const configuredPath of [...new Set([...DEFAULT_PROJECT_SKILL_PATHS, ...options.projectPaths])]) {
      if (isOfficialProjectSkillPath(configuredPath)) {
        const repositoryRoot = await findRepositoryRoot(canonicalWorkspace);
        for (const target of officialProjectSkillTargets(canonicalWorkspace, repositoryRoot)) {
          const relative = path.relative(repositoryRoot, target);
          const absolutePath = await resolveRootedSkillPath(repositoryRoot, relative);
          if (!absolutePath) continue;
          const files: SkillFileCandidate[] = [];
          await collectSkillFiles(repositoryRoot, absolutePath, files, seen);
          // 目标目录按构造就是各级 .agents/skills，source 固定为 agents；当候选落在
          // canonicalWorkspace 之外（工作区是仓库子目录）时不能靠相对路径推断。
          await appendSkillDefinitions(candidates, warnings, errors, canonicalWorkspace, files, "project", skillRootPrecedence("project", ".agents/skills"), "agents");
        }
        continue;
      }
      const absolutePath = await resolveRootedSkillPath(canonicalWorkspace, configuredPath);
      if (!absolutePath) continue;
      const files: SkillFileCandidate[] = [];
      await collectSkillFiles(canonicalWorkspace, absolutePath, files, seen);
      await appendSkillDefinitions(candidates, warnings, errors, canonicalWorkspace, files, "project", skillRootPrecedence("project", configuredPath), sourceForProjectSkill(files[0]?.path, canonicalWorkspace));
    }
    return { candidates, warnings, errors };
  };

  const collectGlobalScope = async (): Promise<{ candidates: SkillCandidate[]; warnings: string[]; errors: string[] }> => {
    const candidates: SkillCandidate[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    // 显式传 globalRoot 时只扫描该目录（测试和嵌入方可隔离）；默认与桌面技能目录共用同一根目录。
    const globalRoots = options.globalRoot
      ? [options.globalRoot]
      : defaultGlobalSkillRoots();
    const resolvedGlobalRoots: Array<{ configuredPath: string; canonicalPath: string }> = [];
    const rootResolutions = await Promise.allSettled(globalRoots.map((configuredPath) => resolveGlobalSkillRoot(configuredPath)));
    for (const [index, result] of rootResolutions.entries()) {
      const configuredPath = globalRoots[index]!;
      if (result.status === "fulfilled") {
        if (result.value) resolvedGlobalRoots.push({ configuredPath, canonicalPath: result.value });
      } else {
        const message = `Skipped skill root ${configuredPath}: ${errorMessage(result.reason)}`;
        warnings.push(message);
        errors.push(message);
      }
    }
    const allowedGlobalDirectories = [...new Set(resolvedGlobalRoots.map(({ canonicalPath }) => canonicalPath))];
    const globalSeen = new Set<string>();
    for (const { configuredPath, canonicalPath } of resolvedGlobalRoots) {
      try {
        const globalFiles: SkillFileCandidate[] = [];
        await collectSkillFiles(canonicalPath, canonicalPath, globalFiles, globalSeen, true, allowedGlobalDirectories);
        await appendSkillDefinitions(candidates, warnings, errors, canonicalWorkspace, globalFiles, "global", skillRootPrecedence("global", configuredPath), sourceForGlobalRoot(configuredPath));
      } catch (error) {
        const message = `Skipped skill root ${canonicalPath}: ${errorMessage(error)}`;
        warnings.push(message);
        errors.push(message);
      }
    }
    return { candidates, warnings, errors };
  };

  const collectBuiltinScope = async (): Promise<{ candidates: SkillCandidate[]; warnings: string[]; errors: string[] }> => {
    const candidates: SkillCandidate[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const bundledRoot = builtinSkillRoot();
    const bundledFiles: SkillFileCandidate[] = [];
    await collectSkillFiles(bundledRoot, bundledRoot, bundledFiles, new Set<string>());
    await appendSkillDefinitions(candidates, warnings, errors, canonicalWorkspace, bundledFiles, "builtin", skillRootPrecedence("builtin", bundledRoot), "builtin");
    return { candidates, warnings, errors };
  };

  // project / global / builtin 三个独立作用域并行扫描，归并时严格保留原顺序。
  const [projectResult, globalResult, builtinResult] = await Promise.all([
    collectProjectScope(),
    collectGlobalScope(),
    collectBuiltinScope()
  ]);
  const candidates = [...projectResult.candidates, ...globalResult.candidates, ...builtinResult.candidates];
  const warnings = [...projectResult.warnings, ...globalResult.warnings, ...builtinResult.warnings];
  const errors = [...projectResult.errors, ...globalResult.errors, ...builtinResult.errors];

  const { skills, conflicts } = selectSkillCandidates(candidates, options, warnings);
  return {
    skills,
    paths: skills.map((skill) => skill.path),
    instructions: Object.fromEntries(candidates.filter((candidate) => skills.includes(candidate.skill)).map(({ skill, content }) => [skill.filePath, content])),
    prompt: buildSkillPrompt(skills),
    warnings,
    conflicts,
    errors
  };
}

function isOfficialProjectSkillPath(configuredPath: string): boolean {
  return path.normalize(configuredPath) === path.join(".agents", "skills");
}

async function findRepositoryRoot(workspaceRoot: string): Promise<string> {
  let current = workspaceRoot;
  while (true) {
    try {
      await fs.lstat(path.join(current, ".git"));
      return current;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return workspaceRoot;
    current = parent;
  }
}

function officialProjectSkillTargets(workspaceRoot: string, repositoryRoot: string): string[] {
  const targets: string[] = [];
  let current = workspaceRoot;
  while (true) {
    targets.push(path.join(current, ".agents", "skills"));
    if (current === repositoryRoot) return targets;
    const parent = path.dirname(current);
    if (parent === current) return targets;
    current = parent;
  }
}

async function appendSkillDefinitions(
  candidates: SkillCandidate[],
  warnings: string[],
  errors: string[],
  projectRoot: string,
  files: SkillFileCandidate[],
  scope: SkillScope,
  precedence: number,
  source: SkillRootSource
): Promise<void> {
  const sorted = files.sort((left, right) => left.path.localeCompare(right.path));
  for (let offset = 0; offset < sorted.length;) {
    const batch = sorted.slice(offset, offset + 16);
    offset += batch.length;
    const results = await Promise.allSettled(batch.map((candidate) => readSkillMetadata(projectRoot, candidate, scope, source)));
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") candidates.push({ ...result.value, precedence });
      else {
        const message = `Skipped ${batch[index]!.path}: ${errorMessage(result.reason)}`;
        warnings.push(message);
        errors.push(message);
      }
    }
  }
}

function selectSkillCandidates(
  candidates: SkillCandidate[],
  options: LoadSkillsOptions,
  warnings: string[]
): { skills: SkillDefinition[]; conflicts: SkillConflict[] } {
  const grouped = new Map<string, SkillCandidate[]>();
  for (const candidate of candidates) {
    const key = candidate.skill.name.toLocaleLowerCase();
    const group = grouped.get(key);
    if (group) group.push(candidate);
    else grouped.set(key, [candidate]);
  }

  const winners: SkillCandidate[] = [];
  const conflicts: SkillConflict[] = [];
  for (const group of grouped.values()) {
    group.sort((left, right) => left.precedence - right.precedence || left.skill.path.localeCompare(right.skill.path));
    const winner = group[0];
    if (!winner) continue;
    winners.push(winner);
    const shadowed = group.slice(1).map(({ skill }) => skill);
    if (shadowed.length) {
      conflicts.push({ name: winner.skill.name, winner: winner.skill, shadowed });
      warnings.push(`Skill conflict for ${winner.skill.name}: using ${winner.skill.path}; shadowed ${shadowed.map((skill) => skill.path).join(", ")}.`);
    }
  }

  const skills = winners
    .filter(({ skill }) => resolveSkillActivation({
      ref: skill.ref,
      globalDefaults: options.globalDefaults,
      projectOverrides: options.projectOverrides
    }).enabled)
    .map(({ skill }) => skill);
  return { skills, conflicts };
}

function buildSkillPrompt(skills: SkillDefinition[]): string {
  if (!skills.length) return "";
  const guidance = [
    "Skills use progressive disclosure: the list above holds metadata only, and the Skill tool loads a skill's full instructions on demand.",
    "When a task matches a listed skill, invoke Skill before following its workflow.",
    "A /skill:name or $skill-name mention in the user's message is an explicit request: load that skill before replying about the task."
  ].join(" ");
  return ["<available_skills>", ...skills.map((skill) => `- "${skill.name}": ${skill.description}`), "</available_skills>", guidance].join("\n");
}

export async function skillPromptForSelection(bundle: SkillBundle, selection?: CapabilitySelectionValue): Promise<string> {
  return buildSkillPrompt(selectSkills(bundle, selection));
}

export function skillPathsForSelection(bundle: SkillBundle, selection?: CapabilitySelectionValue): string[] {
  return selectSkills(bundle, selection).map((skill) => skill.path);
}

function selectSkills(bundle: SkillBundle, selection?: CapabilitySelectionValue): SkillDefinition[] {
  if (selection === undefined || selection === "auto" || selection === "all") return bundle.skills;
  if (selection === "none") return [];
  const selected = new Set(selection);
  return bundle.skills.filter((skill) => skill.alwaysInject || selected.has(skill.ref) || selected.has(skill.id) || selected.has(skill.name));
}

const invokeSkillArgsSchema = z.object({
  skill: z.string().trim().min(1)
});

type SkillBundleSource = SkillBundle | (() => SkillBundle);

export function createSkillTool(source: SkillBundleSource, refresh?: (force?: boolean) => Promise<void>): Tool {
  return {
    name: "Skill",
    description: "Load the full instructions of an installed skill by name through progressive disclosure. The available skill list contains names and descriptions only. Invoke before following a skill's workflow. A real invocation is recorded as Skill usage and remains subject to normal permissions.",
    promptSnippet: "Load the full instructions for an available skill",
    parameters: {
      type: "object",
      properties: {
        skill: { type: "string", description: "Skill name exactly as listed in <available_skills>." }
      },
      required: ["skill"],
      additionalProperties: false
    },
    schema: invokeSkillArgsSchema,
    source: "skill",
    capability: "skills",
    risk: "read",
    async resolveExecution(args: unknown) {
      const parsed = invokeSkillArgsSchema.safeParse(args);
      if (!parsed.success) {
        return { isError: true as const, result: "Skill requires a skill name.", errorMessage: "Skill requires a skill name." };
      }
      const requested = parsed.data.skill;
      await refresh?.();
      let bundle = currentBundle(source);
      let resolved = resolveSkill(bundle, requested);
      if (typeof resolved === "string" && refresh) {
        await refresh(true);
        bundle = currentBundle(source);
        resolved = resolveSkill(bundle, requested);
      }
      if (typeof resolved === "string") {
        const message = resolved;
        return { isError: true as const, result: message, errorMessage: message };
      }
      const definition = resolved;
      return {
        accesses: ToolAccesses.readFile(definition.filePath),
        display: { kind: "generic" as const, summary: `Skill ${definition.name}`, detail: truncateChars(definition.description, 200) },
        description: `Load skill instructions from ${definition.path}`,
        approvalRule: `Skill:${definition.name}`,
        async execute(): Promise<unknown> {
          await assertReadableSkillFile(definition.rootPath, definition.filePath);
          const content = bundle.instructions[definition.filePath]!;
          let body = content;
          let metadata: SkillMetadata | undefined;
          try {
            const parsed = splitFrontmatter(content);
            metadata = parsed.frontmatter;
            if (path.basename(definition.filePath) === "SKILL.md" || parsed.frontmatter.name || parsed.frontmatter.description) {
              body = parsed.body;
            }
          } catch (error) {
            if (path.basename(definition.filePath) === "SKILL.md") throw error;
          }
          const resources = await listSkillResources(definition.filePath, metadata);
          return renderSkillInstructions(definition, body.trim() || content.trim(), metadata, resources);
        }
      };
    }
  };
}

function renderSkillInstructions(
  skill: SkillDefinition,
  body: string,
  metadata: SkillMetadata | undefined,
  resources: SkillResourceEntry[]
): string {
  const directory = path.dirname(skill.filePath);
  const declarations = [
    metadata?.compatibility ? `Compatibility notes (not automatically verified): ${metadata.compatibility}` : undefined,
    metadata?.allowedTools?.length ? `Declared tools (normal permissions still apply): ${metadata.allowedTools.join(" ")}` : undefined
  ].filter((line): line is string => line !== undefined);
  const resourceLines = resources.length
    ? [
        "Resources in this skill directory (pass these relative paths to read_skill_resource):",
        ...resources.map((resource) => `- ${resource.path} (${resource.kind})`)
      ]
    : [];
  return [
    `# Skill: ${skill.name}`,
    "",
    `**Skill Directory:** \`${directory}\``,
    "",
    `> Read referenced text files with \`read_skill_resource\`: pass \`skill: ${JSON.stringify(skill.name)}\` and \`path\` relative to this skill directory (for example, \`references/guide.md\`). Skill resources may be outside the workspace; do not pass their absolute paths to \`Read\`. For script execution, use absolute paths under Skill Directory with the normal execution tools and permissions.`,
    "",
    "---",
    "",
    ...declarations,
    ...(declarations.length ? [""] : []),
    body,
    "",
    "---",
    ...resourceLines,
    ...(resourceLines.length ? [""] : []),
    "Follow the instructions above for your response."
  ].join("\n");
}

const readSkillResourceArgsSchema = z.object({
  skill: z.string().trim().min(1),
  path: z.string().min(1).refine((value) => value.trim().length > 0)
});

export function createSkillResourceTool(source: SkillBundleSource): Tool {
  return {
    name: "read_skill_resource",
    description: "Read a text resource from an activated skill. Use a relative path listed by Skill.",
    promptSnippet: "Read a referenced text resource from an activated skill",
    parameters: {
      type: "object",
      properties: {
        skill: { type: "string", description: "Activated skill name." },
        path: { type: "string", description: "Resource path relative to the skill directory." }
      },
      required: ["skill", "path"],
      additionalProperties: false
    },
    schema: readSkillResourceArgsSchema,
    source: "skill",
    capability: "skills",
    risk: "read",
    async resolveExecution(args: unknown) {
      const parsed = readSkillResourceArgsSchema.safeParse(args);
      if (!parsed.success) {
        const message = "read_skill_resource requires a skill name and relative resource path.";
        return { isError: true as const, result: message, errorMessage: message };
      }
      const resolved = resolveSkill(currentBundle(source), parsed.data.skill);
      if (typeof resolved === "string") return { isError: true as const, result: resolved, errorMessage: resolved };
      let resource = parsed.data.path;
      let resourcePath: string;
      let resourceSnapshot: SkillFileSnapshot;
      try {
        resourcePath = resolveSkillResourcePath(resolved, resource);
        if (resource !== resource.trim()) {
          try {
            await fs.lstat(resourcePath);
          } catch (error) {
            if (!isNotFound(error)) throw error;
            resource = resource.trim();
            resourcePath = resolveSkillResourcePath(resolved, resource);
          }
        }
        resourceSnapshot = await assertReadableSkillResource(resolved, resourcePath);
      } catch (error) {
        const message = errorMessage(error);
        return { isError: true as const, result: message, errorMessage: message };
      }
      return {
        accesses: ToolAccesses.readFile(resourcePath),
        retrySafety: "safe" as const,
        display: { kind: "file_io" as const, operation: "read" as const, path: resource },
        description: `Read ${resource} from skill ${resolved.name}`,
        approvalRule: `read_skill_resource:${resolved.name}:${resource}`,
        async execute({ signal }): Promise<unknown> {
          const content = await readSkillResourceFresh(resolved, resourcePath, resourceSnapshot, signal);
          return {
            skill: resolved.name,
            skillPath: resolved.path,
            path: resource,
            content,
            ...(resourcePath === resolved.filePath && content.trim() ? { loadedSkill: resolved.name } : {})
          };
        }
      };
    }
  };
}

function currentBundle(source: SkillBundleSource): SkillBundle {
  return typeof source === "function" ? source() : source;
}

export function rankSkillsByQuery(
  skills: SkillDefinition[],
  query: string,
  limit: number
): SkillDefinition[] {
  const tokens = [...new Set(query.normalize("NFKC").toLowerCase().split(/\s+/u).filter((token) => token.length > 0))];
  if (!tokens.length) return [];
  const ranked = skills
    .map((skill) => {
      const name = skill.name.normalize("NFKC").toLowerCase();
      const description = skill.description.normalize("NFKC").toLowerCase();
      let covered = 0;
      let score = 0;
      for (const token of tokens) {
        if (name.includes(token)) {
          covered += 1;
          score += 10;
        } else if (description.includes(token)) {
          covered += 1;
          score += 2;
        }
      }
      return { skill, covered, score };
    })
    .filter((entry) => entry.covered > 0);
  ranked.sort((left, right) => right.covered - left.covered || right.score - left.score || left.skill.name.localeCompare(right.skill.name));
  return ranked.slice(0, limit).map(({ skill }) => skill);
}

function resolveSkill(bundle: SkillBundle, requested: string): SkillDefinition | string {
  const selected = bundle.skills.find((skill) => skill.name.toLowerCase() === requested.toLowerCase());
  if (!selected) {
    const known = bundle.skills.map((skill) => `${skill.name} [${skill.path}]`).join(", ") || "none";
    return `Unknown skill: ${requested}. Available skills: ${known}.`;
  }
  return selected;
}

async function readSkillMetadata(projectRoot: string, candidate: SkillFileCandidate, scope: SkillScope, source: SkillRootSource): Promise<{ skill: SkillDefinition; content: string }> {
  const rootPath = candidate.rootPath;
  const cached = parsedSkillCache.get(candidate.path);
  let content: string;
  let frontmatter: SkillMetadata;
  let name: string;
  let description: string;
  if (cached && sameSkillSnapshot(cached.snapshot, candidate.snapshot)) {
    ({ content, frontmatter, name, description } = cached);
  } else {
    content = await readBoundedSkillFile(rootPath, candidate, maxSkillFileBytes);
    const standardSkill = path.basename(candidate.path) === "SKILL.md";
    frontmatter = {};
    let body = content;
    try {
      ({ frontmatter, body } = splitFrontmatter(content));
      if (!standardSkill && !frontmatter.name && !frontmatter.description) body = content;
    } catch (error) {
      if (standardSkill) throw error;
    }
    const fallbackName = deriveSkillName(candidate.path);
    const parsedName = frontmatter.name ?? (standardSkill ? undefined : fallbackName);
    if (!parsedName) throw new Error("SKILL.md frontmatter must include name.");
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(parsedName) || parsedName.length > 64) {
      throw new Error(`Invalid skill name: ${parsedName}. Use 1-64 lowercase letters, numbers, and single hyphens.`);
    }
    if (standardSkill && path.basename(path.dirname(candidate.path)) !== parsedName) {
      throw new Error(`Skill name ${parsedName} must match its directory name.`);
    }
    if (standardSkill && !frontmatter.description) throw new Error("SKILL.md frontmatter must include description.");
    const rawDescription = (frontmatter.description ?? firstDescriptiveLine(body) ?? "No description provided.").trim();
    if (standardSkill && rawDescription.length > maxSkillDescriptionChars) {
      throw new Error(`Skill description exceeds ${String(maxSkillDescriptionChars)} characters.`);
    }
    description = truncateChars(rawDescription, maxSkillDescriptionChars);
    if (!description) throw new Error("Skill description cannot be empty.");
    name = parsedName;
    if (parsedSkillCache.size >= maxParsedSkillCacheEntries) parsedSkillCache.clear();
    parsedSkillCache.set(candidate.path, { snapshot: candidate.snapshot, content, name, description, frontmatter });
  }
  const relative = path.relative(rootPath, candidate.path);
  const ref = createSkillRef({ scope, name, projectRoot: scope === "project" ? projectRoot : undefined, source });
  return { content, skill: {
    ref,
    id: createSkillId(ref),
    name,
    description,
    license: frontmatter.license,
    compatibility: frontmatter.compatibility,
    allowedTools: frontmatter.allowedTools ? [...frontmatter.allowedTools] : undefined,
    metadata: frontmatter.metadata ? { ...frontmatter.metadata } : undefined,
    path: scope === "global" ? globalDisplayPath(rootPath, relative) : scope === "builtin" ? `builtin/${relative}` : relative,
    filePath: candidate.path,
    rootPath,
    scope,
    source,
    alwaysInject: frontmatter.alwaysInject === true
  } };
}

function globalDisplayPath(rootPath: string, relative: string): string {
  const fromHome = path.relative(os.homedir(), rootPath);
  if (fromHome && !fromHome.startsWith("..") && !path.isAbsolute(fromHome)) return path.join("~", fromHome, relative);
  return path.join(rootPath, relative);
}

function sourceForProjectSkill(candidatePath: string | undefined, projectRoot: string): SkillRootSource {
  if (candidatePath === undefined) return "biny";
  const relative = path.relative(projectRoot, candidatePath).split(path.sep).join("/");
  return relative.startsWith(".agents/skills/") || relative === ".agents/skills" ? "agents" : "biny";
}

function sourceForGlobalRoot(configuredPath: string): SkillRootSource {
  if (isBinyGlobalSkillRoot(configuredPath)) return "biny";
  const relative = path.relative(os.homedir(), path.resolve(configuredPath)).split(path.sep).join("/");
  return GLOBAL_SKILL_ROOT_CONVENTIONS.find((convention) => convention.relativePath === relative)?.source ?? "agents";
}

function deriveSkillName(filePath: string): string {
  const stem = path.basename(filePath, path.extname(filePath));
  if (path.basename(filePath) === "SKILL.md") return path.basename(path.dirname(filePath));
  return stem;
}

function splitFrontmatter(content: string): { frontmatter: SkillMetadata; body: string } {
  const parsed = parseSkillDocument(content);
  return { frontmatter: readSkillMetadataFields(parsed.frontmatter), body: parsed.body };
}

function firstDescriptiveLine(body: string): string | undefined {
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed === "---") continue;
    return trimmed;
  }
  return undefined;
}

function truncateChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  let end = maxChars - 1;
  const previous = value.charCodeAt(end - 1);
  const next = value.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return `${value.slice(0, end)}…`;
}

interface SkillResourceEntry {
  path: string;
  kind: "script" | "reference" | "asset" | "file";
  size: number;
}

async function listSkillResources(skillFilePath: string, metadata: SkillMetadata | undefined): Promise<SkillResourceEntry[]> {
  const filename = path.basename(skillFilePath);
  if (filename.toLowerCase() !== "skill.md") return [];
  if (filename !== "SKILL.md" && !metadata?.name && !metadata?.description) return [];
  const skillRoot = path.dirname(skillFilePath);
  const resources: SkillResourceEntry[] = [];
  const visit = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const target = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await visit(target);
        continue;
      }
      if (!entry.isFile() || target === skillFilePath) continue;
      try {
        const stat = await fs.lstat(target, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || await escapesRoot(skillRoot, target)) continue;
        const relative = path.relative(skillRoot, target);
        const top = relative.split(path.sep, 1)[0]?.toLowerCase();
        resources.push({
          path: relative,
          kind: top === "scripts" ? "script" : top === "references" ? "reference" : top === "assets" ? "asset" : "file",
          size: Number(stat.size)
        });
      } catch {}
    }
  };
  await visit(skillRoot);
  return resources;
}

function resolveSkillResourcePath(skill: SkillDefinition, resource: string): string {
  if (path.isAbsolute(resource)) throw new Error("Skill resource path must be relative.");
  const skillRoot = path.dirname(skill.filePath);
  const target = path.resolve(skillRoot, resource);
  const relative = path.relative(skillRoot, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Skill resource escapes its skill directory: ${resource}`);
  }
  return target;
}

async function assertReadableSkillResource(skill: SkillDefinition, resourcePath: string): Promise<SkillFileSnapshot> {
  const stat = await fs.lstat(resourcePath, { bigint: true });
  if (stat.isSymbolicLink()) throw new Error(`Skill resource cannot be a symbolic link: ${resourcePath}`);
  if (!stat.isFile()) throw new Error(`Skill resource is not a file: ${resourcePath}`);
  if (stat.nlink !== 1n) throw new Error(`Skill resources cannot be hardlinks: ${resourcePath}`);
  if (await escapesRoot(path.dirname(skill.filePath), resourcePath)) throw new Error(`Skill resource escapes its skill directory: ${resourcePath}`);
  if (stat.size > BigInt(maxSkillResourceBytes)) {
    throw new Error(`Skill resource exceeds ${String(maxSkillResourceBytes)} bytes: ${resourcePath}`);
  }
  return skillSnapshot(stat);
}

async function readSkillResourceFresh(skill: SkillDefinition, resourcePath: string, snapshot: SkillFileSnapshot, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const current = await assertReadableSkillResource(skill, resourcePath);
  if (!sameSkillSnapshot(snapshot, current)) throw new Error(`Skill resource changed after the tool call was prepared: ${resourcePath}`);
  const content = await readBoundedSkillFile(
    path.dirname(skill.filePath),
    { path: resourcePath, rootPath: path.dirname(skill.filePath), snapshot },
    maxSkillResourceBytes,
    signal
  );
  if (content.includes("\0")) throw new Error(`Skill resource is binary and cannot be read as text: ${resourcePath}`);
  return content;
}

async function assertReadableSkillFile(rootPath: string, filePath: string): Promise<void> {
  const stat = await fs.lstat(filePath, { bigint: true });
  if (stat.isSymbolicLink()) throw new Error(`Skill file cannot be a symbolic link: ${filePath}`);
  if (!stat.isFile()) throw new Error(`Skill path is not a file: ${filePath}`);
  if (stat.nlink !== 1n) throw new Error(`Skill files cannot be hardlinks: ${filePath}`);
  if (await escapesRoot(rootPath, filePath)) throw new Error(`Skill file escapes its root: ${filePath}`);
}

async function collectSkillFiles(
  rootPath: string,
  target: string,
  files: SkillFileCandidate[],
  seen: Set<string>,
  allowDirectDirectorySymlink = false,
  allowedDirectorySymlinks: readonly string[] = []
): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(target, { bigint: true });
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return;
  }
  if (stat.isSymbolicLink()) {
    if (!allowDirectDirectorySymlink || path.dirname(target) !== rootPath) return;
    let canonical: string;
    try {
      canonical = await fs.realpath(target);
    } catch {
      return;
    }
    const managedVersionLink = await isCurrentManagedVersionLink(rootPath, target, canonical);
    if (!managedVersionLink && !allowedDirectorySymlinks.some((directory) => isPathInside(directory, canonical))) return;
    const linkedStat = await fs.lstat(canonical, { bigint: true });
    if (!linkedStat.isDirectory()) return;
    await collectSkillFiles(canonical, canonical, files, seen);
    return;
  }
  if (await escapesRoot(rootPath, target)) throw new Error(`Skill path escapes workspace: ${target}`);
  if (stat.isFile()) {
    if (stat.nlink !== 1n) throw new Error(`Skill files cannot be hardlinks: ${target}`);
    if (path.extname(target).toLowerCase() === ".md" && !seen.has(target)) {
      seen.add(target);
      files.push({ path: target, rootPath, snapshot: skillSnapshot(stat) });
    }
    return;
  }
  if (!stat.isDirectory()) return;
  let entries;
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch {
    return;
  }
  const skillEntry = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === "skill.md");
  if (skillEntry) {
    await collectSkillFiles(rootPath, path.join(target, skillEntry.name), files, seen);
    return;
  }
  const visibleEntries = entries
    .filter((entry) => !entry.name.startsWith(".") && entry.name !== "node_modules" && entry.name !== ".git")
    .sort((left, right) => left.name.localeCompare(right.name));
  // 同层多个技能子目录按有界批次并行扫描，再按排序后顺序归并，保留确定性与去重语义。
  for (let offset = 0; offset < visibleEntries.length;) {
    const batch = visibleEntries.slice(offset, offset + 12);
    offset += batch.length;
    const collected = await Promise.all(batch.map(async (entry) => {
      const localFiles: SkillFileCandidate[] = [];
      const localSeen = new Set<string>();
      await collectSkillFiles(rootPath, path.join(target, entry.name), localFiles, localSeen, allowDirectDirectorySymlink, allowedDirectorySymlinks);
      return localFiles;
    }));
    for (const localFiles of collected) {
      for (const candidate of localFiles) {
        if (!seen.has(candidate.path)) {
          seen.add(candidate.path);
          files.push(candidate);
        }
      }
    }
  }
}

async function isCurrentManagedVersionLink(rootPath: string, linkPath: string, canonicalTarget: string): Promise<boolean> {
  const name = path.basename(linkPath);
  if (!isManagedSkillVersionPath(rootPath, name, canonicalTarget)) return false;
  try {
    const version = await readManagedSkillVersion(rootPath, name);
    return version?.id === path.basename(path.dirname(canonicalTarget));
  } catch {
    return false;
  }
}

async function resolveRootedSkillPath(rootPath: string, configuredPath: string): Promise<string | undefined> {
  const absolutePath = path.resolve(rootPath, configuredPath);
  const relative = path.relative(rootPath, absolutePath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Skill path must stay inside workspace: ${configuredPath}`);
  }
  try {
    const stat = await fs.lstat(absolutePath);
    if (stat.isSymbolicLink()) return undefined;
    const canonical = await fs.realpath(absolutePath);
    if (path.relative(rootPath, canonical).startsWith(`..${path.sep}`) || path.isAbsolute(path.relative(rootPath, canonical))) {
      throw new Error(`Skill path escapes workspace: ${configuredPath}`);
    }
    if (canonical !== absolutePath) throw new Error(`Skill paths cannot contain symbolic links: ${configuredPath}`);
    return canonical;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function resolveGlobalSkillRoot(globalRoot: string): Promise<string | undefined> {
  try {
    const canonical = await fs.realpath(path.resolve(globalRoot));
    const stat = await fs.lstat(canonical);
    return stat.isDirectory() ? canonical : undefined;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

async function readBoundedSkillFile(
  rootPath: string,
  candidate: SkillFileCandidate,
  maxBytes: number,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  let handle: FileHandle;
  try {
    handle = await fs.open(candidate.path, constants.O_RDONLY | noFollowFlag() | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (isSymbolicLinkError(error)) throw new Error(`Skill file changed to a symbolic link before it could be read: ${candidate.path}`);
    throw error;
  }

  try {
    const initial = await assertSkillFileBinding(rootPath, candidate, handle);
    const chunks: Buffer[] = [];
    const readLimit = maxBytes + 1;
    let bytesRead = 0;
    while (bytesRead < readLimit) {
      signal?.throwIfAborted();
      const chunk = Buffer.allocUnsafe(Math.min(16 * 1024, readLimit - bytesRead));
      const result = await handle.read(chunk, 0, chunk.length, bytesRead);
      signal?.throwIfAborted();
      if (result.bytesRead === 0) break;
      chunks.push(chunk.subarray(0, result.bytesRead));
      bytesRead += result.bytesRead;
    }
    const current = await assertSkillFileBinding(rootPath, candidate, handle);
    if (!sameSkillSnapshot(initial, current)) throw new Error(`Skill file changed while it was being read: ${candidate.path}`);
    if (bytesRead > maxBytes) {
      throw new Error(`Skill file exceeds ${String(maxBytes)} bytes: ${candidate.path}`);
    }
    return Buffer.concat(chunks, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function assertSkillFileBinding(
  rootPath: string,
  candidate: SkillFileCandidate,
  handle: FileHandle
): Promise<SkillFileSnapshot> {
  const descriptorStat = await handle.stat({ bigint: true });
  const pathStat = await fs.lstat(candidate.path, { bigint: true });
  const canonical = await fs.realpath(candidate.path);
  const relative = path.relative(rootPath, canonical);
  const snapshot = skillSnapshot(descriptorStat);
  if (
    !descriptorStat.isFile()
    || descriptorStat.nlink !== 1n
    || pathStat.isSymbolicLink()
    || !pathStat.isFile()
    || pathStat.nlink !== 1n
    || descriptorStat.dev !== pathStat.dev
    || descriptorStat.ino !== pathStat.ino
    || canonical !== candidate.path
    || relative === ".."
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)
    || !sameSkillSnapshot(candidate.snapshot, snapshot)
  ) {
    throw new Error(`Skill file changed after validation: ${candidate.path}`);
  }
  return snapshot;
}

function skillSnapshot(stat: BigIntStats): SkillFileSnapshot {
  return {
    device: stat.dev,
    inode: stat.ino,
    size: stat.size,
    mode: stat.mode,
    links: stat.nlink,
    modifiedAt: stat.mtimeNs,
    changedAt: stat.ctimeNs
  };
}

function sameSkillSnapshot(left: SkillFileSnapshot, right: SkillFileSnapshot): boolean {
  return left.device === right.device
    && left.inode === right.inode
    && left.size === right.size
    && left.mode === right.mode
    && left.links === right.links
    && left.modifiedAt === right.modifiedAt
    && left.changedAt === right.changedAt;
}

async function escapesRoot(rootPath: string, target: string): Promise<boolean> {
  const canonical = await fs.realpath(target);
  const relative = path.relative(rootPath, canonical);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function isSymbolicLinkError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error.code === "ELOOP" || error.code === "EMLINK");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
