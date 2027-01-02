/**
 * 项目对话指针：你手动新建的项目才有，一个目录最多一个。你在这里说要做的事，由它分派成一件件「事」（见 projectWork.ts）。
 * 没有这份记录的目录只有普通会话。
 *
 * 指针放在项目自己的数据目录里，由 Desktop 在你新建项目时写好；会话被删后，由下一个用到它的 Desktop 或 Host 补建。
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

const pointerSchema = z.object({
  version: z.literal(1), sessionId: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/u),
  /** 项目自己的名字，和目录名互不影响。早先自动建的记录没有，见 DesktopProjectWork.migrate。 */
  name: z.string().trim().min(1).max(120).optional(),
  pinned: z.boolean().optional()
}).strict();
export type ProjectMain = Omit<z.infer<typeof pointerSchema>, "version">;
const pointerPath = (persistenceRoot: string): string => path.join(agentDir(persistenceRoot), "project-main.json");

export async function writeProjectMainPointer(persistenceRoot: string, sessionId: string, details: Omit<ProjectMain, "sessionId"> = {}): Promise<void> {
  const target = pointerPath(persistenceRoot);
  const content = `${JSON.stringify(pointerSchema.parse({ version: 1, sessionId, ...details }))}\n`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function removeProjectMainPointer(persistenceRoot: string): Promise<void> {
  await fs.rm(pointerPath(persistenceRoot), { force: true });
}

/** 新建过的项目；没建过或记录损坏时返回 undefined。它的会话可能已经被删。 */
export async function readProjectMain(persistenceRoot: string): Promise<ProjectMain | undefined> {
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
  const { version: _version, ...main } = parsed.data;
  return main;
}

/** 项目对话的会话 ID；还没建过、指针损坏或会话已删除时返回 undefined。 */
export async function readProjectMainPointer(persistenceRoot: string): Promise<string | undefined> {
  const main = await readProjectMain(persistenceRoot);
  if (!main) return undefined;
  try {
    await fs.stat(sessionFilePath(persistenceRoot, main.sessionId));
    return main.sessionId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * 这个项目的对话，没有就建一个并默认置顶；fresh 时另起一个，原来那个改名留在目录的会话里。已经起过的名字和置顶状态不变。
 * Desktop 和项目的 Host 可能同时来建，用文件锁保证只有一个。
 */
export async function ensureProjectMain(persistenceRoot: string, projectName: string, fresh = false): Promise<string> {
  const existing = fresh ? undefined : await readProjectMainPointer(persistenceRoot);
  if (existing) return existing;
  await ensureAgentDirs(persistenceRoot);
  return await withLocalFileWriteLock(agentDir(persistenceRoot), "project-main.lock", async () => {
    const [saved, current] = await Promise.all([readProjectMain(persistenceRoot), readProjectMainPointer(persistenceRoot)]);
    if (current && !fresh) return current;
    const name = saved?.name ?? projectName;
    const sessionId = createSessionId();
    // 空文件是合法的会话起点；目录记录先写好，列表和标题才能找到它。
    await createSessionFile(persistenceRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(persistenceRoot, { version: 1, sessionId, rootSessionId: sessionId, title: name, createdAt: now, updatedAt: now });
      }
    });
    await writeProjectMainPointer(persistenceRoot, sessionId, { name, pinned: saved?.pinned ?? true });
    if (current) {
      const record = await readSessionCatalogRecord(persistenceRoot, current).catch(() => undefined);
      const today = new Date();
      // 只改没被用户改过的名字，方便在目录的会话里认出来。
      if (record?.title === name) await updateSessionCatalogMetadata(persistenceRoot, current, { title: `${name}（到 ${today.getMonth() + 1} 月 ${today.getDate()} 日）` }).catch(() => undefined);
    }
    return sessionId;
  }, { inProject: true });
}
