import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { withGlobalConfigWriteLock } from "../../config/versioned.js";
import { globalConfigDir } from "../../config/paths.js";
import { moveIntoPlace } from "../../utils/fs.js";
import { currentEmotion, type EmotionState } from "./emotionTypes.js";

const baseFileName = "base.md";

export interface EmotionStorageOptions {
  configDir?: string;
  now?: () => Date;
}

export class EmotionStorage {
  private readonly root: string;
  private readonly now: () => Date;

  constructor(options: EmotionStorageOptions = {}) {
    this.root = path.join(path.resolve(options.configDir ?? globalConfigDir()), "emotions");
    this.now = options.now ?? (() => new Date());
  }

  get directory(): string {
    return this.root;
  }

  async readBase(): Promise<EmotionState | undefined> {
    return await this.readState(path.join(this.root, baseFileName));
  }

  async writeBase(state: EmotionState): Promise<void> {
    await withGlobalConfigWriteLock(this.root, async () => await this.writeState(path.join(this.root, baseFileName), state));
  }

  async readCurrent(now = this.now()): Promise<EmotionState> {
    return currentEmotion(await this.readBase(), now);
  }

  private async readState(filePath: string): Promise<EmotionState | undefined> {
    try {
      return parseEmotionDocument(await fs.readFile(filePath, "utf8"));
    } catch {
      return undefined;
    }
  }

  private async writeState(filePath: string, state: EmotionState): Promise<void> {
    const document = renderEmotionDocument(state);
    if (!parseEmotionDocument(document)) {
      throw new Error("Invalid emotion state: mood must be nonempty and numeric/time fields must be valid.");
    }
    const directory = path.dirname(filePath);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.chmod(directory, 0o700);
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(temporary, "w", 0o600);
      await handle.writeFile(document, "utf8");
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

function renderEmotionDocument(state: EmotionState): string {
  const trigger = state.trigger?.trim();
  const frontmatter = [
    "---",
    `mood: ${state.mood.trim()}`,
    `valence: ${String(state.valence)}`,
    `energy: ${String(state.energy)}`,
    `updated: ${state.updatedAt}`,
    "---"
  ].join("\n");
  return trigger ? `${frontmatter}\n\n${trigger}\n` : `${frontmatter}\n`;
}

function parseEmotionDocument(content: string): EmotionState | undefined {
  const normalized = content.replace(/\r\n?/gu, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/u);
  if (!match) return undefined;
  const fields: Record<string, string> = {};
  for (const line of match[1]?.split("\n") ?? []) {
    if (!line.trim()) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) return undefined;
    const key = line.slice(0, separator).trim();
    fields[key] = line.slice(separator + 1).trim();
  }

  const mood = fields.mood;
  const valence = Number(fields.valence);
  const energy = Number(fields.energy);
  const updatedAt = fields.updated;
  if (
    !mood
    || !Number.isFinite(valence)
    || fields.energy === undefined
    || !Number.isFinite(energy)
    || valence < 0
    || valence > 10
    || energy < 0
    || energy > 10
    || !updatedAt
    || !Number.isFinite(Date.parse(updatedAt))
  ) return undefined;

  const trigger = match[2]?.trim() || undefined;
  return { mood, valence, energy, updatedAt, trigger };
}
