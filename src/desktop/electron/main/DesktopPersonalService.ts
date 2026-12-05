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

export interface PersonalAutomations {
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
  reportResults: z.boolean().optional(),
  permissions: personalPermissionsSchema.partial().optional()
}).strict();

const automationListSchema = z.array(z.object({
  automationId: z.string(),
  status: z.string(),
  schedule: z.object({ cron: z.string().optional(), timezone: z.string().optional() }).passthrough(),
  executionTemplate: z.object({ prompt: z.string(), sessionId: z.string().optional() }).passthrough()
}).passthrough());

export const personalCheckInId = personalCheckInAutomationId;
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
  private checkInQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly projects: PersonalProjects,
    readonly workspacePath: string,
    private readonly statePath: string,
    private readonly automations?: PersonalAutomations,
    private readonly timeZone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone
  ) {}

  async hasMain(): Promise<boolean> {
    return (await this.read()) !== undefined;
  }

  async settings(): Promise<DesktopPersonalSettings> {
    const state = await this.read();
    return { checkIn: state?.checkIn === true, ...runSettings(state) };
  }

  setCheckIn(enabled: boolean): Promise<boolean> {
    return this.serialize(async () => {
      const main = await this.main();
      const state = await this.read();
      await this.write({ ...state, version: 1, mainSessionId: state?.mainSessionId ?? main.sessionId, checkIn: enabled || undefined });
      await this.reconcile(main, enabled);
      return enabled;
    });
  }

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
    await writePersonalMainPointer(dataRoot, sessionId);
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
