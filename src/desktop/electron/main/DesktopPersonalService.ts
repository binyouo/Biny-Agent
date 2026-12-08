import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AutomationCreateInput } from "../../../runtime/AutomationScheduler.js";
import { personalCheckInAutomationId } from "../../protocol.js";
import { writeSessionCatalogRecord } from "../../../session/catalog.js";
import { redactSecrets } from "../../../utils/secrets.js";
import { createSessionId } from "../../../session/recorder.js";
import { createSessionFile, listSessionFiles } from "../../../session/store.js";
import { writePersonalMainPointer } from "../../../runtime/personalHeartbeat.js";
import { defaultPersonalRunSettings, personalPermissionsSchema, writePersonalRunSettings, type PersonalRunSettings } from "../../../runtime/personalPolicy.js";
import type { DesktopPersonalSettings, DesktopPersonalSettingsPatch } from "../../protocol.js";

export const personalAssistantTitle = "个人助手";

export interface PersonalMain {
  projectId: string;
  sessionId: string;
}

export interface PersonalProjects {
  createProject(projectPath: string, iconDataUrl: undefined, defaultName: string): Promise<{ id: string; path: string }>;
  dataRoot(project: { id: string; path: string }): Promise<string>;
}

/** 个人助手工作区 Host 里的定时任务。主动问候只建一次，之后用更新、暂停和恢复维护，不删除重建。 */
export interface PersonalAutomations {
  /** 会启动或连上个人助手工作区的 Host，并保持连接，定时任务才会按时触发。 */
  list(projectId: string): Promise<unknown>;
  create(projectId: string, input: AutomationCreateInput): Promise<unknown>;
  update(projectId: string, automationId: string, input: Omit<AutomationCreateInput, "automationId">): Promise<unknown>;
  pause(projectId: string, automationId: string): Promise<unknown>;
  resume(projectId: string, automationId: string): Promise<unknown>;
}

const stateSchema = z.object({
  version: z.literal(1),
  mainSessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u),
  checkIn: z.boolean().optional(),
  /** 缺省即默认值，只保存用户改过的设置。 */
  reportResults: z.boolean().optional(),
  permissions: personalPermissionsSchema.partial().optional()
}).strict();

/** Host 返回的定时任务列表只取比对所需字段，其余字段原样忽略。 */
const automationListSchema = z.array(z.object({
  automationId: z.string(),
  status: z.string(),
  schedule: z.object({ cron: z.string().optional(), timezone: z.string().optional() }).passthrough(),
  executionTemplate: z.object({ prompt: z.string(), sessionId: z.string().optional() }).passthrough()
}).passthrough());

export const personalCheckInId = personalCheckInAutomationId;
/** 每天四个时段：上午、午后、傍晚、睡前。按电脑当前时区解释，换时区后重建。 */
export const personalCheckInCron = "30 9,13,17,21 * * *";
export const personalCheckInPrompt = [
  "[Scheduled check-in] Check in on the user the way a close friend who also handles things for them would. Look at what is going on before deciding:",
  "- this conversation: anything you promised to follow up on, a plan or deadline they mentioned, something they were worried about;",
  "- background tasks started from this conversation that finished, failed or are waiting for them;",
  "- anything else you can check that matters today.",
  "If there is something genuinely worth saying (a reminder at the right moment, a follow-up on what they told you, a heads-up, a result), tell them in one or two short sentences, in the language you two use.",
  "Do not message them if there is nothing specific to say, if you already checked in within the last few hours and they have not replied, or if it would only be a greeting or small talk. In that case reply exactly HEARTBEAT_OK and nothing else.",
  "Only look and report: do not start new work, send anything on their behalf, or buy anything during a check-in."
].join("\n");

type PersonalState = z.infer<typeof stateSchema>;

function runSettings(state: PersonalState | undefined): PersonalRunSettings {
  return {
    reportResults: state?.reportResults ?? defaultPersonalRunSettings.reportResults,
    permissions: { ...defaultPersonalRunSettings.permissions, ...state?.permissions }
  };
}

export class DesktopPersonalService {
  private pending: Promise<PersonalMain> | undefined;
  /** 开关与同步串行执行，避免并发的创建、更新与暂停交错。 */
  private checkInQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly projects: PersonalProjects,
    readonly workspacePath: string,
    private readonly statePath: string,
    private readonly automations?: PersonalAutomations,
    private readonly timeZone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone
  ) {}

  /** 是否已经建过主对话；没用过个人助手时，启动流程不应替用户创建它。 */
  async hasMain(): Promise<boolean> {
    return (await this.read()) !== undefined;
  }

  /** 只读状态文件，不为查看设置创建主对话。 */
  async settings(): Promise<DesktopPersonalSettings> {
    const state = await this.read();
    return { checkIn: state?.checkIn === true, ...runSettings(state) };
  }

  /** 打开或关闭主动问候，并让个人助手 Host 里的定时任务与开关一致。 */
  setCheckIn(enabled: boolean): Promise<boolean> {
    return this.serialize(async () => {
      const main = await this.main();
      const state = await this.read();
      await this.write({ ...state, version: 1, mainSessionId: state?.mainSessionId ?? main.sessionId, checkIn: enabled || undefined });
      await this.reconcile(main, enabled);
      return enabled;
    });
  }

  /** 修改后台规则：先落状态文件，再同步给个人助手 Host 读取的副本。 */
  updateSettings(patch: DesktopPersonalSettingsPatch): Promise<DesktopPersonalSettings> {
    return this.serialize(async () => {
      const main = await this.main();
      const state = await this.read();
      const next: PersonalState = {
        ...state, version: 1, mainSessionId: state?.mainSessionId ?? main.sessionId,
        reportResults: patch.reportResults ?? state?.reportResults,
        permissions: patch.permissions ? { ...state?.permissions, ...patch.permissions } : state?.permissions
      };
      await this.write(next);
      await writePersonalRunSettings(await this.dataRoot(), runSettings(next));
      return { checkIn: next.checkIn === true, ...runSettings(next) };
    });
  }

  /**
   * 启动时调用：开关打开时连上个人助手 Host（之后由连接保持常驻），并在主对话或时区变化后重建定时任务。
   * 开关关闭时不启动 Host。
   */
  syncCheckIn(): Promise<void> {
    return this.serialize(async () => {
      if ((await this.read())?.checkIn !== true) return;
      await this.reconcile(await this.main(), true);
    });
  }

  private async reconcile(main: PersonalMain, enabled: boolean): Promise<void> {
    if (!this.automations) throw new Error("个人助手的定时任务不可用。");
    const existing = automationListSchema.parse(await this.automations.list(main.projectId)).find((record) => record.automationId === personalCheckInId);
    if (!enabled) {
      if (existing?.status === "active") await this.automations.pause(main.projectId, personalCheckInId);
      return;
    }
    const desired: Omit<AutomationCreateInput, "automationId"> = {
      name: "主动问候",
      triggerType: "cron",
      schedule: { cron: personalCheckInCron, timezone: this.timeZone() },
      executionTemplate: { prompt: personalCheckInPrompt, sessionId: main.sessionId }
    };
    if (!existing) {
      await this.automations.create(main.projectId, { automationId: personalCheckInId, ...desired });
      return;
    }
    // 定时任务的身份事件不可重写：同一 ID 删除后再建会与首次创建冲突，所以只更新。
    const matches = existing.schedule.cron === desired.schedule.cron && existing.schedule.timezone === desired.schedule.timezone
      && existing.executionTemplate.prompt === desired.executionTemplate.prompt
      && existing.executionTemplate.sessionId === desired.executionTemplate.sessionId;
    if (!matches) await this.automations.update(main.projectId, personalCheckInId, desired);
    if (existing.status !== "active") await this.automations.resume(main.projectId, personalCheckInId);
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.checkInQueue.then(work, work);
    this.checkInQueue = next.catch(() => undefined);
    return next;
  }

  main(): Promise<PersonalMain> {
    this.pending ??= this.ensure().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async workspace(): Promise<{ id: string; dataRoot: string }> {
    await fs.mkdir(this.workspacePath, { recursive: true });
    const project = await this.projects.createProject(this.workspacePath, undefined, personalAssistantTitle);
    return { id: project.id, dataRoot: await this.projects.dataRoot(project) };
  }

  private async dataRoot(): Promise<string> {
    return (await this.workspace()).dataRoot;
  }

  private async ensure(): Promise<PersonalMain> {
    const { id: projectId, dataRoot } = await this.workspace();
    const saved = await this.read();
    // 每次进入都对齐副本：被改动或缺失的副本在这里恢复成状态文件里的设置。
    await writePersonalRunSettings(dataRoot, runSettings(saved));
    if (saved && (await listSessionFiles(dataRoot)).includes(`${saved.mainSessionId}.jsonl`)) {
      await writePersonalMainPointer(dataRoot, saved.mainSessionId);
      return { projectId, sessionId: saved.mainSessionId };
    }
    const sessionId = createSessionId();
    await createSessionFile(dataRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(dataRoot, { version: 1, sessionId, rootSessionId: sessionId, title: personalAssistantTitle, createdAt: now, updatedAt: now });
      }
    });
    await this.write({ ...saved, version: 1, mainSessionId: sessionId });
    // 个人助手 Host 凭这个指针把心跳结论转进主对话。
    await writePersonalMainPointer(dataRoot, sessionId);
    // 主对话换了，定时任务要改绑到新会话；不能在这里等待，同步本身也要取主对话。
    if (saved?.checkIn) void this.syncCheckIn().catch((error: unknown) => console.warn("[biny] 主动问候改绑失败：", redactSecrets(error instanceof Error ? error.message : String(error))));
    return { projectId, sessionId };
  }

  private async read(): Promise<PersonalState | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { value = undefined; }
    const parsed = stateSchema.safeParse(value);
    if (!parsed.success) throw new Error(`个人助手状态文件无法识别：${this.statePath}`);
    return parsed.data;
  }

  private async write(state: PersonalState): Promise<void> {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    await fs.rename(temporary, this.statePath);
  }
}
