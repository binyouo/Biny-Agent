/**
 * 个人助手主对话指针：全局只有一条主对话，它可以是任意项目里的任意会话。
 *
 * Desktop 写指针，各项目的 Host 读：指针指向自己数据目录里的会话时，这个 Host 就是主对话所在的 Host，
 * 负责把通知队列里的结论贴进主对话（见 personalNotices.ts）；其它 Host 只往通知队列里写。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { globalAgentDir } from "../config/paths.js";
import { agentDir, sessionFilePath } from "../session/store.js";
import { moveIntoPlace } from "../utils/fs.js";

const sessionIdPattern = /^[A-Za-z0-9._-]{1,200}$/u;
const absolutePath = z.string().min(1).refine(value => path.isAbsolute(value));
const pointerSchema = z.object({
  version: z.literal(1),
  persistenceRoot: absolutePath,
  sessionId: z.string().regex(sessionIdPattern),
  homeRoot: absolutePath.optional()
}).strict();

export interface PersonalMainLocation {
  /** 主对话所在项目的数据根，与该项目 Host 的 persistenceRoot 相同。 */
  persistenceRoot: string;
  sessionId: string;
  /** 个人助手自己的工作区（「个人」文件夹）的数据根；主对话换到别的项目后它仍是个人助手的工作区。 */
  homeRoot?: string;
}

/** 个人助手的全局状态目录：主对话指针和通知队列都在这里，任何项目的 Host 都读写得到。 */
export function personalStateDir(): string {
  return path.join(globalAgentDir(), "personal");
}

const pointerPath = (): string => path.join(personalStateDir(), "main.json");
/**
 * 换成全局指针前，指针只写在个人工作区自己的数据目录里。全局指针还没写过时按它读；
 * Desktop 下次进入个人助手就会写全局指针并删掉它。所有用户都打开过一次新版个人助手后可移除。
 */
const legacyPointerName = "personal-main";

/** Desktop 写入：内容没变不改写。 */
export async function writePersonalMainPointer(persistenceRoot: string, sessionId: string, homeRoot?: string): Promise<void> {
  if (!sessionIdPattern.test(sessionId)) throw new Error("Invalid personal main session id.");
  const content = `${JSON.stringify(pointerSchema.parse({ version: 1, persistenceRoot: path.resolve(persistenceRoot), sessionId,
    homeRoot: homeRoot === undefined ? undefined : path.resolve(homeRoot) }))}\n`;
  const target = pointerPath();
  if (await fs.readFile(target, "utf8").catch(() => "") !== content) {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
      await moveIntoPlace(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  await fs.rm(path.join(agentDir(persistenceRoot), legacyPointerName), { force: true });
}

/** 原样读指针，不检查会话是否还在；损坏时按没有指针处理。 */
async function readPointer(): Promise<PersonalMainLocation | "missing" | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(pointerPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = pointerSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** 指针缺失、损坏或指向已删除的会话时返回 undefined。 */
export async function readPersonalMain(): Promise<PersonalMainLocation | undefined> {
  const pointer = await readPointer();
  if (pointer === "missing" || !pointer) return undefined;
  return await sessionExists(pointer.persistenceRoot, pointer.sessionId) ? pointer : undefined;
}

/**
 * 这个数据根是不是个人助手的工作区：「个人」文件夹，或主对话当前所在的项目。
 * 不看主对话会话是否还在：主对话被删、还没重建时，个人工作区里的定时任务仍按个人助手的规则执行。
 */
export async function isPersonalWorkspace(persistenceRoot: string): Promise<boolean> {
  const pointer = await readPointer();
  const root = path.resolve(persistenceRoot);
  if (pointer === "missing") return await fs.stat(path.join(agentDir(persistenceRoot), legacyPointerName)).then(() => true, () => false);
  return pointer !== undefined && (path.resolve(pointer.persistenceRoot) === root || (pointer.homeRoot !== undefined && path.resolve(pointer.homeRoot) === root));
}

/** 主对话在这个数据根里时返回它的会话 ID；不在（或没有主对话）时返回 undefined。 */
export async function readPersonalMainPointer(persistenceRoot: string): Promise<string | undefined> {
  const pointer = await readPointer();
  if (pointer !== "missing") {
    if (!pointer || path.resolve(pointer.persistenceRoot) !== path.resolve(persistenceRoot)) return undefined;
    return await sessionExists(pointer.persistenceRoot, pointer.sessionId) ? pointer.sessionId : undefined;
  }
  let sessionId: string;
  try {
    sessionId = (await fs.readFile(path.join(agentDir(persistenceRoot), legacyPointerName), "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return sessionIdPattern.test(sessionId) && await sessionExists(persistenceRoot, sessionId) ? sessionId : undefined;
}

async function sessionExists(persistenceRoot: string, sessionId: string): Promise<boolean> {
  try {
    await fs.stat(sessionFilePath(persistenceRoot, sessionId));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
