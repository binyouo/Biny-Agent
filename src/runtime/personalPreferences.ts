/**
 * 个人助手的主动偏好：用户希望它什么时候开口、什么时候别说，例如「价格变化超过 ¥100 再告诉我」。
 *
 * 一份全局列表，放在个人助手的状态目录里。设置页可以增删，对话里说「以后别提醒我…」时主对话用
 * `biny personal prefs add` 记进来；例行检查和例行任务每次运行都带上它。
 * Desktop 和 CLI 可能同时改，读改写用一个短锁串行，写入先写临时文件再改名。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { moveIntoPlace } from "../utils/fs.js";
import { redactSecrets } from "../utils/secrets.js";
import { personalStateDir } from "./personalMain.js";

export interface PersonalPreference {
  id: string;
  text: string;
  createdAt: string;
}

export const personalPreferenceLimit = 50;
export const personalPreferenceTextLimit = 200;
const fileSchema = z.object({
  version: z.literal(1),
  items: z.array(z.object({ id: z.string().regex(/^pref-[a-f0-9]{8}$/u), text: z.string().min(1).max(personalPreferenceTextLimit), createdAt: z.string() }).strict())
}).strict();
const preferencesPath = (): string => path.join(personalStateDir(), "preferences.json");
const lockPath = (): string => path.join(personalStateDir(), ".preferences.lock");
/** 锁目录超过这么久没释放，视为上一个进程退出时留下的。 */
const staleLockMs = 10_000;

/** 读不出（损坏）时当作空列表：偏好只影响说不说话，不涉及权限。 */
export async function listPersonalPreferences(): Promise<PersonalPreference[]> {
  let raw: string;
  try {
    raw = await fs.readFile(preferencesPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = fileSchema.safeParse(value);
  return parsed.success ? parsed.data.items : [];
}

/** 记一条偏好；同样的话已经有了就返回原来那条。 */
export async function addPersonalPreference(text: string, now = new Date()): Promise<PersonalPreference> {
  const normalized = redactSecrets(text).replace(/\s+/gu, " ").trim();
  if (!normalized) throw new Error("The preference is empty.");
  if (normalized.length > personalPreferenceTextLimit) throw new Error(`Keep a preference under ${personalPreferenceTextLimit} characters.`);
  return await withLock(async () => {
    const items = await listPersonalPreferences();
    const existing = items.find(item => item.text === normalized);
    if (existing) return existing;
    if (items.length >= personalPreferenceLimit) throw new Error(`There are already ${personalPreferenceLimit} preferences; remove one first.`);
    const item: PersonalPreference = { id: `pref-${randomUUID().replace(/-/gu, "").slice(0, 8)}`, text: normalized, createdAt: now.toISOString() };
    await write([...items, item]);
    return item;
  });
}

/** 删除一条；不存在时返回 false。 */
export async function removePersonalPreference(id: string): Promise<boolean> {
  return await withLock(async () => {
    const items = await listPersonalPreferences();
    const next = items.filter(item => item.id !== id);
    if (next.length === items.length) return false;
    await write(next);
    return true;
  });
}

/** 写进例行运行提示的一段；没有偏好时为空。 */
export function personalPreferencesPrompt(items: readonly PersonalPreference[]): string {
  if (!items.length) return "";
  return [
    "The user's preferences about when to speak up (follow them; they decide whether something is worth telling):",
    ...items.map(item => `- ${item.text}`)
  ].join("\n");
}

async function write(items: PersonalPreference[]): Promise<void> {
  const target = preferencesPath();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(fileSchema.parse({ version: 1, items }))}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function withLock<T>(work: () => Promise<T>): Promise<T> {
  await fs.mkdir(personalStateDir(), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + staleLockMs;
  for (;;) {
    try {
      await fs.mkdir(lockPath());
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const stat = await fs.stat(lockPath()).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > staleLockMs) await fs.rm(lockPath(), { recursive: true, force: true });
      else if (Date.now() > deadline) throw new Error("Personal preferences are busy; try again.");
      else await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  try {
    return await work();
  } finally {
    await fs.rm(lockPath(), { recursive: true, force: true });
  }
}
