/**
 * 项目对话指针：每个项目只有一个固定对话，你在这里说要做的事，由它分派成一件件「事」（见 projectWork.ts）。
 *
 * 指针放在项目自己的数据目录里：你第一次进入时由 Desktop 建好，个人助手先转来活时由这个项目的 Host 建好。
 * 指针指向的会话带上分派规则和 ProjectWork 工具。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readSessionCatalogRecord, updateSessionCatalogMetadata, writeSessionCatalogRecord } from "../session/catalog.js";
import { createSessionId } from "../session/recorder.js";
import { agentDir, createSessionFile, ensureAgentDirs, sessionFilePath } from "../session/store.js";
import { moveIntoPlace } from "../utils/fs.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";

const pointerSchema = z.object({ version: z.literal(1), sessionId: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/u) }).strict();
const pointerPath = (persistenceRoot: string): string => path.join(agentDir(persistenceRoot), "project-main.json");

export async function writeProjectMainPointer(persistenceRoot: string, sessionId: string): Promise<void> {
  const target = pointerPath(persistenceRoot);
  const content = `${JSON.stringify(pointerSchema.parse({ version: 1, sessionId }))}\n`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 项目对话的会话 ID；还没建过、指针损坏或会话已删除时返回 undefined。 */
export async function readProjectMainPointer(persistenceRoot: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(pointerPath(persistenceRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  const parsed = pointerSchema.safeParse(value);
  if (!parsed.success) return undefined;
  try {
    await fs.stat(sessionFilePath(persistenceRoot, parsed.data.sessionId));
    return parsed.data.sessionId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * 这个项目的对话，没有就建一个；fresh 时另起一个，原来那个改名留在「以前的会话」里。
 * Desktop 和项目的 Host 可能同时来建，用文件锁保证只有一个。
 */
export async function ensureProjectMain(persistenceRoot: string, projectName: string, fresh = false): Promise<string> {
  const existing = fresh ? undefined : await readProjectMainPointer(persistenceRoot);
  if (existing) return existing;
  await ensureAgentDirs(persistenceRoot);
  return await withLocalFileWriteLock(agentDir(persistenceRoot), "project-main.lock", async () => {
    const current = await readProjectMainPointer(persistenceRoot);
    if (current && !fresh) return current;
    const sessionId = createSessionId();
    // 空文件是合法的会话起点；目录记录先写好，列表和标题才能找到它。
    await createSessionFile(persistenceRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(persistenceRoot, { version: 1, sessionId, rootSessionId: sessionId, title: projectName, createdAt: now, updatedAt: now });
      }
    });
    await writeProjectMainPointer(persistenceRoot, sessionId);
    if (current) {
      const record = await readSessionCatalogRecord(persistenceRoot, current).catch(() => undefined);
      const today = new Date();
      // 只改没被用户改过的名字，方便在「以前的会话」里认出来。
      if (record?.title === projectName) await updateSessionCatalogMetadata(persistenceRoot, current, { title: `${projectName}（到 ${today.getMonth() + 1} 月 ${today.getDate()} 日）` }).catch(() => undefined);
    }
    return sessionId;
  }, { inProject: true });
}
