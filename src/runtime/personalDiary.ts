/**
 * 个人助手主对话的每日日记：主对话所在的 Host 每天自动把前一天的聊天写成一篇日记（`biny diary show <日期> --personal`），
 * 作为跨天回忆的入口。以前只有手动 `biny diary refresh` 才写。
 *
 * - 只在主对话所在的数据根里跑，同一台电脑上只有一个 Host 负责。
 * - 每小时看一次；前一天已经写过（记在全局 personal/diary.json）就跳过。电脑关了几天时只补最近三天。
 * - 写日记只读主对话并使用记忆模型，不占主对话：不开回合、不排队。失败下一个小时再试。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { moveIntoPlace } from "../utils/fs.js";
import { redactSecrets } from "../utils/secrets.js";
import { personalStateDir, readPersonalMainPointer } from "./personalMain.js";
import { localDay } from "./personalOverview.js";

export const personalDiaryIntervalMs = 60 * 60_000;
/** 电脑关了好几天时最多补写的天数。 */
const backfillDays = 3;

export interface PersonalDiaryOptions {
  persistenceRoot(): string;
  /** 写某一天的日记；dateKey 是本机时区的 YYYY-MM-DD。 */
  refresh(sessionId: string, dateKey: string): Promise<{ written: boolean; reason?: string }>;
  canStart(): boolean;
  now?(): Date;
  intervalMs?: number;
}

const stateSchema = z.object({ version: z.literal(1), lastDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) }).strict();
const statePath = (): string => path.join(personalStateDir(), "diary.json");

export class PersonalDiary {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(private readonly options: PersonalDiaryOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => this.requestTick(), this.options.intervalMs ?? personalDiaryIntervalMs);
    this.timer.unref?.();
    this.requestTick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  hasActiveWork(): boolean {
    return this.running !== undefined;
  }

  requestTick(): void {
    if (this.stopped || this.running) return;
    const run = this.tick().catch((error: unknown) => {
      console.warn(`[biny] 主对话日记没有写成：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    }).finally(() => { if (this.running === run) this.running = undefined; });
    this.running = run;
  }

  /** 补写还没写过的前几天，最多三天，从早到晚；测试直接调用。 */
  async tick(): Promise<string[]> {
    if (!this.options.canStart()) return [];
    const sessionId = await readPersonalMainPointer(this.options.persistenceRoot());
    if (!sessionId) return [];
    const now = this.options.now?.() ?? new Date();
    const last = await readLastDate();
    const days = Array.from({ length: backfillDays }, (_, index) => {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - backfillDays + index);
      return localDay(day);
    }).filter(day => last === undefined ? day === localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)) : day > last);
    const done: string[] = [];
    for (const day of days) {
      // Host 停下时 canStart 随之为 false。
      if (!this.options.canStart()) break;
      // 没有聊天的那天也算写过：日记模块会说 empty，下次不再试。
      await this.options.refresh(sessionId, day);
      await writeLastDate(day);
      done.push(day);
    }
    return done;
  }
}

async function readLastDate(): Promise<string | undefined> {
  try {
    const parsed = stateSchema.safeParse(JSON.parse(await fs.readFile(statePath(), "utf8")) as unknown);
    return parsed.success ? parsed.data.lastDate : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function writeLastDate(lastDate: string): Promise<void> {
  const target = statePath();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(stateSchema.parse({ version: 1, lastDate }))}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
