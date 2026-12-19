import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AutomationCreateInput } from "../../../runtime/AutomationScheduler.js";
import { personalCheckInAutomationId } from "../../protocol.js";
import { readSessionCatalogRecord, SessionCatalogConflictError, sessionCatalogRecordRevision, updateSessionCatalogMetadata, writeSessionCatalogRecord } from "../../../session/catalog.js";
import { redactSecrets } from "../../../utils/secrets.js";
import { createSessionId } from "../../../session/recorder.js";
import { createSessionFile, listSessionFiles } from "../../../session/store.js";
import { writePersonalMainPointer } from "../../../runtime/personalMain.js";
import {
  defaultPersonalRunSettings, personalEmojiSchema, personalPermissionsSchema, personalQuietHoursSchema, storedReceiptEmojiSchema, writePersonalRunSettings, type PersonalRunSettings
} from "../../../runtime/personalPolicy.js";
import type { DesktopMacNotificationSettings, DesktopPersonalPastMain, DesktopPersonalSettings, DesktopPersonalSettingsPatch } from "../../protocol.js";

/** 个人助手的名字：工作区名、主对话标题和手机主页显示的都是它。 */
export const personalAssistantTitle = "Biny";
/**
 * 改名前创建的工作区和主对话都叫「个人助手」。仍是这个默认名的在进入时改成 Biny，用户自己改过的名字不动。
 * 只为改名前的数据保留；改名后的版本发布、老用户都打开过一次个人助手后可移除。
 */
const legacyTitle = "个人助手";

export interface PersonalMain {
  projectId: string;
  sessionId: string;
}

export interface PersonalProjects {
  /** 同一路径重复登记时沿用原项目 id 与名称。 */
  createProject(projectPath: string, iconDataUrl: undefined, defaultName: string): Promise<{ id: string; path: string; name: string }>;
  renameProject(projectId: string, name: string): Promise<unknown>;
  dataRoot(project: { id: string; path: string }): Promise<string>;
  /** 未知项目抛错。 */
  requireProject(projectId: string): { id: string; path: string; name: string };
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

const sessionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u);
const stateSchema = z.object({
  version: z.literal(1),
  mainSessionId: sessionIdSchema,
  /** 主对话所在的项目；缺省是「个人」工作区。 */
  mainProjectId: z.string().min(1).optional(),
  /** 换下来的主对话，最近的在前，最多 pastLimit 条。projectId 缺省是「个人」工作区。 */
  past: z.array(z.object({ projectId: z.string().min(1).optional(), sessionId: sessionIdSchema, endedAt: z.string() }).strict()).optional(),
  checkIn: z.boolean().optional(),
  checkInRemoved: z.boolean().optional(),
  /** 缺省即默认值，只保存用户改过的设置。 */
  reportResults: z.boolean().optional(),
  permissions: personalPermissionsSchema.partial().optional(),
  quietHours: personalQuietHoursSchema.nullable().optional(),
  receiptEmoji: personalEmojiSchema.nullable().optional(),
  /** Mac 通知转给主对话；缺省关闭。 */
  macNotifications: z.object({
    enabled: z.boolean(), autoStart: z.boolean(), mutedApps: z.array(z.string().min(1).max(200)).max(200)
  }).strict().optional()
}).strict();

const storedStateSchema = stateSchema.extend({ receiptEmoji: storedReceiptEmojiSchema });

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
  "[Scheduled check-in] Check in on the user the way a close friend who also handles things for them would. You run in a separate background conversation; their main conversation with you is attached as MAIN CONVERSATION. Look at what is going on before deciding:",
  "- the main conversation: anything you promised to follow up on, a plan or deadline they mentioned, something they were worried about (search older messages with the command shown there when you need them);",
  "- background tasks started from it that failed or are waiting for them;",
  "- anything else you can check that matters today.",
  "If there is something genuinely worth saying (a reminder at the right moment, a follow-up on what they told you, a heads-up), write it as your whole reply: one or two short sentences in the language you two use. It is posted to the main conversation exactly as written, so do not mention this check-in.",
  "If there is nothing specific to say, if the main conversation shows you already said something in the last few hours and they have not replied, or if it would only be a greeting or small talk, reply exactly (no output) and nothing else.",
  "Only look and report: do not start new work, send anything on their behalf, or buy anything during a check-in."
].join("\n");

type PersonalState = z.infer<typeof stateSchema>;
const pastLimit = 50;

function runSettings(state: PersonalState | undefined): PersonalRunSettings {
  return {
    reportResults: state?.reportResults ?? defaultPersonalRunSettings.reportResults,
    permissions: { ...defaultPersonalRunSettings.permissions, ...state?.permissions },
    quietHours: state?.quietHours === undefined ? defaultPersonalRunSettings.quietHours : state.quietHours,
    receiptEmoji: state?.receiptEmoji === undefined ? defaultPersonalRunSettings.receiptEmoji : state.receiptEmoji
  };
}

export class DesktopPersonalService {
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 旧项目只供找回原先派出的会话，不能据此管理它的其他任务。 */
  async pastWorkspaces(): Promise<Array<{ id: string; dataRoot: string }>> {
    const ids = new Set((await this.read())?.past?.flatMap(item => item.projectId ? [item.projectId] : []));
    const locations = await Promise.all([...ids].map(async id => await this.locate(id).catch(() => undefined)));
    return locations.flatMap(item => item ? [{ id: item.projectId, dataRoot: item.dataRoot }] : []);
  }

  async checkInProject(): Promise<string | undefined> {
    const state = await this.read();
    if (!state || state.checkInRemoved) return undefined;
    return state.mainProjectId ?? (await this.workspace()).id;
  }

  private pending: Promise<PersonalMain> | undefined;
  private cachedWorkspace: { id: string; dataRoot: string } | undefined;
  private workspacePending: Promise<{ id: string; dataRoot: string }> | undefined;
  private cachedState: { mtimeMs: number; size: number; value: PersonalState } | undefined;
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

  /** 当前主对话，不创建也不修复：还没用过个人助手时返回 undefined；主对话被删时由下次进入（main）重建。 */
  async current(): Promise<PersonalMain | undefined> {
    const state = await this.read();
    if (!state) return undefined;
    return { projectId: state.mainProjectId ?? (await this.workspace()).id, sessionId: state.mainSessionId };
  }

  /**
   * 个人助手的工作区：「个人」项目和主对话所在的项目（两者常是同一个）。还没用过个人助手时为空，不为查看创建任何东西。
   */
  async workspaces(): Promise<Array<{ id: string; dataRoot: string }>> {
    const main = await this.current();
    if (!main) return [];
    const home = await this.workspace();
    if (main.projectId === home.id) return [home];
    const located = await this.locate(main.projectId).catch(() => undefined);
    return located ? [home, { id: located.projectId, dataRoot: located.dataRoot }] : [home];
  }

  /** 只读状态文件，不为查看设置创建主对话。 */
  async settings(): Promise<DesktopPersonalSettings> {
    const state = await this.read();
    return { checkIn: state?.checkIn === true, ...runSettings(state) };
  }

  /** Mac 通知的开关；只读状态文件，不为查看创建主对话。 */
  async macNotifications(): Promise<DesktopMacNotificationSettings> {
    return (await this.read())?.macNotifications ?? { enabled: false, autoStart: false, mutedApps: [] };
  }

  updateMacNotifications(patch: Partial<DesktopMacNotificationSettings>): Promise<void> {
    return this.serialize(async () => {
      const main = await this.main();
      const state = await this.read();
      await this.write({ ...state, version: 1, mainSessionId: state?.mainSessionId ?? main.sessionId, macNotifications: { ...await this.macNotifications(), ...patch } });
    });
  }

  /** 打开或关闭主动问候，并让个人助手 Host 里的定时任务与开关一致。 */
  setCheckIn(enabled: boolean, remove = false): Promise<boolean> {
    return this.serialize(async () => {
      const main = await this.main();
      const state = await this.read();
      await this.write({ ...state, version: 1, mainSessionId: state?.mainSessionId ?? main.sessionId, checkIn: enabled || undefined, checkInRemoved: !enabled && remove || undefined });
      await this.reconcile(main, enabled);
      for (const listener of this.listeners) listener();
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
        permissions: patch.permissions ? { ...state?.permissions, ...patch.permissions } : state?.permissions,
        quietHours: patch.quietHours === undefined ? state?.quietHours : patch.quietHours,
        receiptEmoji: patch.receiptEmoji === undefined ? state?.receiptEmoji : patch.receiptEmoji
      };
      await this.write(next);
      await writePersonalRunSettings(runSettings(next));
      for (const listener of this.listeners) listener();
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

  /** 设为主对话：之前的主对话进「过去的主对话」，主动问候改到新主对话所在的项目。 */
  setMain(projectId: string, sessionId: string): Promise<PersonalMain> {
    return this.serialize(async () => {
      const current = await this.main();
      const project = this.projects.requireProject(projectId);
      const dataRoot = await this.projects.dataRoot(project);
      if (!sessionIdSchema.safeParse(sessionId).success || !(await listSessionFiles(dataRoot)).includes(`${sessionId}.jsonl`)) throw new Error("这条会话已经不在了。");
      if (current.projectId === projectId && current.sessionId === sessionId) return current;
      await this.switchMain(current, { projectId, sessionId }, dataRoot);
      return { projectId, sessionId };
    });
  }

  /** 在「个人」工作区新建一条空会话作为主对话；之前的主对话进「过去的主对话」。 */
  newMain(): Promise<PersonalMain> {
    return this.serialize(async () => {
      const current = await this.main();
      const home = await this.workspace();
      const sessionId = await this.createMainSession(home.dataRoot);
      await this.switchMain(current, { projectId: home.id, sessionId }, home.dataRoot);
      return { projectId: home.id, sessionId };
    });
  }

  /** 过去的主对话，最近换下的在前；会话已删除的不列出。 */
  async pastMains(): Promise<DesktopPersonalPastMain[]> {
    const state = await this.read();
    if (!state?.past?.length) return [];
    const home = await this.workspace();
    const items = await Promise.all(state.past.map(async (entry): Promise<DesktopPersonalPastMain | undefined> => {
      const projectId = entry.projectId ?? home.id;
      try {
        const project = this.projects.requireProject(projectId);
        const dataRoot = await this.projects.dataRoot(project);
        const record = await readSessionCatalogRecord(dataRoot, entry.sessionId);
        if (!record || !(await listSessionFiles(dataRoot)).includes(`${entry.sessionId}.jsonl`)) return undefined;
        return { projectId, projectName: projectId === home.id ? undefined : project.name, sessionId: entry.sessionId, title: record.title ?? personalAssistantTitle, endedAt: entry.endedAt };
      } catch { return undefined; }
    }));
    return items.filter((item): item is DesktopPersonalPastMain => item !== undefined);
  }

  private async switchMain(current: PersonalMain, next: PersonalMain, dataRoot: string): Promise<void> {
    const state = await this.read();
    const home = await this.workspace();
    const same = (entry: { projectId?: string; sessionId: string }, target: PersonalMain): boolean => (entry.projectId ?? home.id) === target.projectId && entry.sessionId === target.sessionId;
    const past = [
      { projectId: current.projectId === home.id ? undefined : current.projectId, sessionId: current.sessionId, endedAt: new Date().toISOString() },
      ...(state?.past ?? []).filter(entry => !same(entry, current) && !same(entry, next))
    ].slice(0, pastLimit);
    await this.write({ ...state, version: 1, mainSessionId: next.sessionId, mainProjectId: next.projectId === home.id ? undefined : next.projectId, past });
    await writePersonalMainPointer(dataRoot, next.sessionId, home.dataRoot);
    // 主动问候跟着主对话走：在新项目里建好或恢复，再停掉旧项目里的那一项。
    try {
      if (state?.checkIn && current.projectId !== next.projectId) {
        await this.reconcile(next, true);
        await this.pauseCheckIn(current.projectId);
      }
    } finally {
      // 指针已落盘，问候调度失败也不能让手机继续向旧主对话发送消息。
      for (const listener of this.listeners) listener();
    }
  }

  private async pauseCheckIn(projectId: string): Promise<void> {
    if (!this.automations) return;
    const existing = automationListSchema.parse(await this.automations.list(projectId)).find((record) => record.automationId === personalCheckInId);
    if (existing?.status === "active") await this.automations.pause(projectId, personalCheckInId);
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
      executionTemplate: { prompt: personalCheckInPrompt }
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

  private workspace(): Promise<{ id: string; dataRoot: string }> {
    if (this.cachedWorkspace) {
      try {
        const existing = this.projects.requireProject(this.cachedWorkspace.id);
        if (existing.name !== legacyTitle) return Promise.resolve(this.cachedWorkspace);
      } catch {
        this.cachedWorkspace = undefined;
      }
    }
    this.workspacePending ??= (async () => {
      await fs.mkdir(this.workspacePath, { recursive: true });
      const project = await this.projects.createProject(this.workspacePath, undefined, personalAssistantTitle);
      if (project.name === legacyTitle) await this.projects.renameProject(project.id, personalAssistantTitle);
      const resolved = { id: project.id, dataRoot: await this.projects.dataRoot(project) };
      this.cachedWorkspace = resolved;
      return resolved;
    })().finally(() => { this.workspacePending = undefined; });
    return this.workspacePending;
  }

  private async ensure(): Promise<PersonalMain> {
    const home = await this.workspace();
    const saved = await this.read();
    // 每次进入都对齐副本：被改动或缺失的副本在这里恢复成状态文件里的设置。
    await writePersonalRunSettings(runSettings(saved));
    if (saved) {
      const located = await this.locate(saved.mainProjectId ?? home.id).catch(() => undefined);
      if (located && (await listSessionFiles(located.dataRoot)).includes(`${saved.mainSessionId}.jsonl`)) {
        await writePersonalMainPointer(located.dataRoot, saved.mainSessionId, home.dataRoot);
        if (located.projectId === home.id) await this.renameLegacyMain(home.dataRoot, saved.mainSessionId);
        return { projectId: located.projectId, sessionId: saved.mainSessionId };
      }
    }
    // 主对话被删除（或所在项目被移除）、或从未创建：在「个人」工作区新建一条。
    const sessionId = await this.createMainSession(home.dataRoot);
    await this.write({ ...saved, version: 1, mainSessionId: sessionId, mainProjectId: undefined });
    // 各项目的 Host 凭这个指针判断主对话在不在自己这里，由它把后台结论贴进主对话。
    await writePersonalMainPointer(home.dataRoot, sessionId, home.dataRoot);
    // 原主对话在别的项目里时，主动问候要搬回「个人」工作区；不能在这里等待，同步本身也要取主对话。
    if (saved) for (const listener of this.listeners) listener();
    if (saved?.checkIn) void this.syncCheckIn().catch((error: unknown) => console.warn("[biny] 主动问候同步失败：", redactSecrets(error instanceof Error ? error.message : String(error))));
    return { projectId: home.id, sessionId };
  }

  private async locate(projectId: string): Promise<{ projectId: string; dataRoot: string }> {
    return { projectId, dataRoot: await this.projects.dataRoot(this.projects.requireProject(projectId)) };
  }

  /**
   * 新建一条空会话。空文件是合法的会话起点，桌面端能直接打开，Host 也会把它当作已有会话恢复，而不是另起一个随机 id。
   * 空会话没有可汇总的事件，目录记录必须在文件出现前写好，列表和标题才能找到它。
   */
  private async createMainSession(dataRoot: string): Promise<string> {
    const sessionId = createSessionId();
    await createSessionFile(dataRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(dataRoot, { version: 1, sessionId, rootSessionId: sessionId, title: personalAssistantTitle, createdAt: now, updatedAt: now });
      }
    });
    return sessionId;
  }

  /** 只改仍是旧默认名的主对话；读到改名之间用户改了标题时，以用户的为准。改名失败不挡住进入主对话。 */
  private async renameLegacyMain(dataRoot: string, sessionId: string): Promise<void> {
    try {
      const record = await readSessionCatalogRecord(dataRoot, sessionId);
      if (record?.title !== legacyTitle) return;
      await updateSessionCatalogMetadata(dataRoot, sessionId, { title: personalAssistantTitle }, sessionCatalogRecordRevision(record));
    } catch (error) {
      if (!(error instanceof SessionCatalogConflictError)) console.warn("[biny] 个人助手主对话改名失败：", redactSecrets(error instanceof Error ? error.message : String(error)));
    }
  }

  private async read(): Promise<PersonalState | undefined> {
    let stat: { mtimeMs: number; size: number };
    try {
      stat = await fs.stat(this.statePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cachedState = undefined;
        return undefined;
      }
      throw error;
    }
    if (this.cachedState && this.cachedState.mtimeMs === stat.mtimeMs && this.cachedState.size === stat.size) {
      return this.cachedState.value;
    }
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cachedState = undefined;
        return undefined;
      }
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { value = undefined; }
    const parsed = storedStateSchema.safeParse(value);
    if (!parsed.success) throw new Error(`个人助手状态文件无法识别：${this.statePath}`);
    this.cachedState = { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed.data };
    return parsed.data;
  }

  private async write(state: PersonalState): Promise<void> {
    const validated = stateSchema.parse(state);
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(validated)}\n`, { mode: 0o600 });
    await fs.rename(temporary, this.statePath);
    this.cachedState = undefined;
  }
}
