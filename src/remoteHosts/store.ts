import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { moveIntoPlace } from "../utils/fs.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";
import type { SshHost } from "./ssh.js";

/** 登记的远程主机；连接信息只保存别名或 user@host，密钥与密码留在 ssh 自己的配置里。 */
export interface RemoteHostRecord extends SshHost {
  source: "ssh_config" | "manual";
  createdAt: string;
}

const recordSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  sshTarget: z.string().min(1).max(300),
  port: z.number().int().min(1).max(65535).optional(),
  identityFile: z.string().min(1).max(1000).optional(),
  source: z.enum(["ssh_config", "manual"]),
  createdAt: z.string()
}).strict();
const fileSchema = z.object({ version: z.literal(1), hosts: z.array(recordSchema).max(200) }).strict();

export class RemoteHostConflictError extends Error {
  constructor(readonly host: RemoteHostRecord) { super(`已经登记过 ${host.sshTarget}。`); this.name = "RemoteHostConflictError"; }
}

/** 远程主机清单的唯一权威：一个 JSON 文件，按 sshTarget 精确去重。桌面端和 CLI 同时管理它，所以不留缓存，写入在文件锁里基于最新内容整体替换。 */
export class RemoteHostStore {
  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {}

  async list(): Promise<RemoteHostRecord[]> {
    let text: string;
    try { text = await readFile(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    // 文件损坏时不静默清空：报错让用户处理，避免下一次写入覆盖掉原有登记。
    const parsed = fileSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`远程主机清单格式无效：${this.file}`);
    return parsed.data.hosts as RemoteHostRecord[];
  }

  async get(id: string): Promise<RemoteHostRecord | undefined> {
    return (await this.list()).find(host => host.id === id);
  }

  async create(input: { sshTarget: string; name?: string; port?: number; identityFile?: string; source?: string }): Promise<RemoteHostRecord> {
    const sshTarget = input.sshTarget.trim();
    if (!sshTarget) throw new Error("请填写 ~/.ssh/config 里的别名或 user@host。");
    if (/\s/u.test(sshTarget) || sshTarget.startsWith("-")) throw new Error("连接目标不能包含空白，也不能以 - 开头。");
    const record = recordSchema.parse({ id: randomUUID(), name: input.name?.trim() || sshTarget, sshTarget, port: input.port, identityFile: input.identityFile?.trim() || undefined,
      source: input.source === "ssh_config" ? "ssh_config" : "manual", createdAt: this.now().toISOString() }) as RemoteHostRecord;
    await this.update(hosts => {
      const existing = hosts.find(host => host.sshTarget === sshTarget);
      if (existing) throw new RemoteHostConflictError(existing);
      return [...hosts, record];
    });
    return record;
  }

  async remove(id: string): Promise<boolean> {
    let removed = false;
    await this.update(hosts => {
      const next = hosts.filter(host => host.id !== id);
      removed = next.length < hosts.length;
      return removed ? next : undefined;
    });
    return removed;
  }

  /** 返回 undefined 表示不需要写入。 */
  private async update(change: (hosts: RemoteHostRecord[]) => RemoteHostRecord[] | undefined): Promise<void> {
    const directory = path.dirname(this.file);
    await mkdir(directory, { recursive: true });
    await withLocalFileWriteLock(directory, `.${path.basename(this.file)}.lock`, async () => {
      const hosts = change(await this.list());
      if (!hosts) return;
      const temporary = `${this.file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify({ version: 1, hosts }, null, 2), { mode: 0o600 });
      await moveIntoPlace(temporary, this.file);
    });
  }
}
