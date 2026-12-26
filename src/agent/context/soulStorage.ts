import { promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { globalConfigDir } from "../../config/paths.js";
import { renderSoulPrompt, type SoulPromptSource } from "../builtinSoul.js";
import { isAlreadyExists, isNotFound, moveIntoPlace } from "../../utils/fs.js";

type SoulMarkdownParser = { parse(content: string): { children: Array<{ type: string; depth?: number; value?: string; ordered?: boolean | null; position?: { start: { line: number }; end: { line: number } }; children?: Array<{ position?: { start: { line: number }; end: { line: number } } }> }> } };
let soulMarkdownParserPromise: Promise<SoulMarkdownParser> | undefined;
async function getSoulMarkdownParser(): Promise<SoulMarkdownParser> {
  soulMarkdownParserPromise ??= Promise.all([import("unified"), import("remark-parse")]).then(
    ([{ unified }, { default: remarkParse }]) => unified().use(remarkParse) as unknown as SoulMarkdownParser
  );
  return await soulMarkdownParserPromise;
}

const soulFileName = "SOUL.md";
const lockDirectoryName = ".soul.lock";
const lockTimeoutMs = 5_000;
const staleLockMs = 120_000;
export const maxSoulTraits = 15;

export interface SoulStorageOptions {
  configDir?: string;
  now?: () => Date;
}

export interface SoulSnapshot {
  content: string;
  source: SoulPromptSource;
  revision: string;
  path: string;
}

const emptySha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export class SoulStorage {
  private readonly now: () => Date;
  private readonly root: string;
  private readonly filePath: string;
  private cachedRead: { key: string; snapshot: SoulSnapshot } | undefined;

  constructor(options: SoulStorageOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.root = path.resolve(options.configDir ?? globalConfigDir());
    this.filePath = path.join(this.root, soulFileName);
  }

  get directory(): string {
    return this.root;
  }

  get path(): string {
    return this.filePath;
  }

  async initialize(): Promise<void> {
    await this.ensureRoot();
  }

  async read(): Promise<SoulSnapshot> {
    let statKey: string | undefined;
    try {
      const stat = await fs.stat(this.filePath);
      statKey = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (this.cachedRead?.key === statKey) return { ...this.cachedRead.snapshot };
    } catch (error) {
      if (isNotFound(error)) {
        this.cachedRead = undefined;
        return {
          content: "",
          revision: emptySha256,
          source: "builtin",
          path: this.filePath
        };
      }
      throw error;
    }
    const userContent = normalizeSoulContent(await readOptional(this.filePath));
    const snapshot: SoulSnapshot = {
      content: userContent,
      revision: userContent ? createHash("sha256").update(userContent).digest("hex") : emptySha256,
      source: userContent ? "user" : "builtin",
      path: this.filePath
    };
    if (statKey) this.cachedRead = { key: statKey, snapshot };
    return { ...snapshot };
  }

  async promptText(): Promise<string | undefined> {
    const snapshot = await this.read();
    return snapshot.source === "user" ? renderSoulPrompt(snapshot.content, snapshot.source, snapshot.path) : undefined;
  }

  async set(content: string): Promise<SoulSnapshot> {
    const normalized = validateSoulContent(content);
    return await this.withLock(async () => {
      await this.writeFile(this.filePath, normalized + "\n");
      return await this.read();
    });
  }

  async ensureEditable(): Promise<SoulSnapshot> {
    return await this.withLock(async () => {
      const current = normalizeSoulContent(await readOptional(this.filePath));
      if (!current) await this.writeFile(this.filePath, "# Soul\n\n");
      return await this.read();
    });
  }

  async reset(): Promise<SoulSnapshot> {
    return await this.withLock(async () => {
      await fs.unlink(this.filePath).catch((error: unknown) => {
        if (!isNotFound(error)) throw error;
      });
      return await this.read();
    });
  }

  async traits(): Promise<Array<{ date?: string; description: string }>> {
    const { traits, lines } = soulTraitSection(await getSoulMarkdownParser(), (await this.read()).content);
    return traits.map(({ start, description }) => ({ date: /^\s*-\s+\[(\d{4}-\d{2}-\d{2})\]/u.exec(lines[start] ?? "")?.[1], description }));
  }

  /** replaces 是被这条取代的旧特质原文；已经不在了就当作新增。 */
  async appendTrait(description: string, replaces?: string): Promise<SoulSnapshot> {
    return await this.withLock(async () => {
      const current = normalizeSoulContent(await readOptional(this.filePath));
      const next = await appendTrait(current, description, this.now(), replaces);
      if (next !== current) await this.writeFile(this.filePath, validateSoulContent(next) + "\n");
      return await this.read();
    });
  }

  private async ensureRoot(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await fs.chmod(this.root, 0o700);
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    await this.ensureRoot();
    const lockPath = path.join(this.root, lockDirectoryName);
    const startedAt = Date.now();
    while (true) {
      try {
        await fs.mkdir(lockPath, { mode: 0o700 });
        break;
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        try {
          const stat = await fs.stat(lockPath);
          if (Date.now() - stat.mtimeMs > staleLockMs) await fs.rm(lockPath, { recursive: true, force: true });
        } catch (statError) {
          if (!isNotFound(statError)) throw statError;
        }
        if (Date.now() - startedAt >= lockTimeoutMs) throw new Error("Soul 存储锁等待超时，请稍后重试。");
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
    }
    try {
      return await work();
    } finally {
      await fs.rm(lockPath, { recursive: true, force: true });
    }
  }

  private async writeFile(filePath: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = filePath + "." + randomUUID() + ".tmp";
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(temporary, "w", 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await moveIntoPlace(temporary, filePath);
    } finally {
      await handle?.close().catch(() => undefined);
      await fs.unlink(temporary).catch(() => undefined);
    }
  }
}

function validateSoulContent(content: string): string {
  const normalized = normalizeSoulContent(content);
  if (!normalized) throw new Error("Soul content cannot be empty.");
  return normalized;
}

function normalizeSoulContent(content: string | undefined): string {
  return content?.replace(/\r\n?/gu, "\n").trim() ?? "";
}

function normalizeTrait(description: string): string {
  return description
    .replace(/\r\n?/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^-+\s*/u, "")
    .trim();
}

function soulTraitSection(parser: SoulMarkdownParser, content: string) {
  const lines = content.split("\n");
  const blocks = parser.parse(content).children;
  let start = -1;
  let end = lines.length;
  for (const block of blocks) {
    if (block.type !== "heading" || (block.depth ?? 0) > 2 || !block.position) continue;
    const index = block.position.start.line - 1;
    if (start >= 0) { end = index; break; }
    if (lines[index]?.trim().toLowerCase() === "## evolved traits") start = index;
  }
  const traits: Array<{ start: number; end: number; description: string }> = [];
  const markers: number[] = [];
  if (start >= 0) for (const block of blocks) {
    if (!block.position || block.position.start.line - 1 <= start || block.position.end.line - 1 >= end) continue;
    if (block.type === "list" && !block.ordered) {
      for (const item of block.children ?? []) {
        if (!item.position) continue;
        const index = item.position.start.line - 1;
        const description = traitDescription(lines[index] ?? "");
        if (description !== undefined) traits.push({ start: index, end: item.position.end.line, description });
      }
    } else if (block.type === "html" && block.position.start.line === block.position.end.line
      && /^<!-- biny-soul-growth:\d{4}-\d{2}-\d{2} -->$/u.test((block.value ?? "").trim())) {
      markers.push(block.position.start.line - 1);
    }
  }
  return { lines, start, end, traits, markers };
}

async function appendTrait(content: string, description: string, now: Date, replaces?: string): Promise<string> {
  const parser = await getSoulMarkdownParser();
  const trait = validateTrait(description);
  let section = soulTraitSection(parser, content);
  if (section.start < 0) {
    section = soulTraitSection(parser, `${content}\n\n## Evolved Traits\n`);
    if (section.start < 0) throw new Error("Cannot append a Soul trait while Markdown hides the Evolved Traits section.");
  }
  const duplicate = section.traits.some((item) => item.description === trait);
  const removed = new Set(section.markers);
  const replaced = duplicate || replaces === undefined ? undefined : section.traits.find((item) => item.description === replaces);
  const kept = section.traits.filter((item) => item !== replaced);
  if (!duplicate) for (const item of [...(replaced ? [replaced] : []), ...kept.slice(0, Math.max(0, kept.length - maxSoulTraits + 1))]) {
    for (let index = item.start; index < item.end; index += 1) removed.add(index);
  }
  const body = section.lines.slice(section.start + 1, section.end).filter((_line, index) => !removed.has(section.start + 1 + index));
  if (!duplicate) {
    let insertion = body.length;
    while (insertion > 0 && body[insertion - 1]?.trim() === "") insertion -= 1;
    const separator = insertion > 0 && traitDescription(body[insertion - 1] ?? "") === undefined ? [""] : [];
    body.splice(insertion, 0, ...separator, `- [${now.toISOString().slice(0, 10)}] ${trait}`);
  }
  const result = [...section.lines.slice(0, section.start + 1), ...body, ...section.lines.slice(section.end)].join("\n").trim();
  if (!duplicate && !soulTraitSection(parser, result).traits.some((item) => item.description === trait)) {
    throw new Error("Cannot append a Soul trait while Markdown hides the new list item.");
  }
  return result;
}

function traitDescription(line: string): string | undefined {
  return line.match(/^\s*-\s+(?:\[\d{4}-\d{2}-\d{2}\]\s+)?(.+)$/u)?.[1];
}

function validateTrait(description: string): string {
  const trait = normalizeTrait(description);
  if (!trait) throw new Error("Soul trait cannot be empty.");
  return trait;
}

async function readOptional(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}
