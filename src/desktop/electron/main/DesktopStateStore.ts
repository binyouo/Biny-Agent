import { promises as fs } from "node:fs";
import { isHeartbeatSessionId } from "../../../session/store.js";
import path from "node:path";
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH } from "../../sidebarSizing.js";
import { clampStoredFilePanelWidth, DEFAULT_FILE_PANEL_WIDTH } from "../../filePanelSizing.js";
import { DEFAULT_FONT_PREFERENCE, normalizeFontPreference } from "../../fontPreference.js";
import type { DesktopActiveView, DesktopFontPreference, DesktopProject, DesktopQuickChatSettings, DesktopThemePreference } from "../../protocol.js";
import { isNotFound } from "../../../utils/fs.js";

export interface DesktopWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

interface PersistedDesktopState {
  version: 2;
  projects: DesktopProject[];
  activeProjectId?: string;
  selectedSessionIds: Record<string, string>;
  activeView: DesktopActiveView;
  sidebarWidth: number;
  filePanelWidth: number;
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
  quickChat: DesktopQuickChatSettings;
  quickChatBounds?: DesktopWindowBounds;
  preferenceRevision: number;
  windowBounds?: DesktopWindowBounds;
}

const DEFAULT_QUICKCHAT_SETTINGS: DesktopQuickChatSettings = {
  autoHideOnBlur: false,
  injectScreenContext: true,
  clickThrough: false
};

const defaultState: PersistedDesktopState = {
  version: 2,
  projects: [],
  activeProjectId: undefined,
  selectedSessionIds: {},
  activeView: "chat",
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  filePanelWidth: DEFAULT_FILE_PANEL_WIDTH,
  themePreference: "system",
  fontPreference: { ...DEFAULT_FONT_PREFERENCE },
  quickChat: { ...DEFAULT_QUICKCHAT_SETTINGS },
  quickChatBounds: undefined,
  preferenceRevision: 0,
  windowBounds: undefined
};

export class DesktopStateStore {
  private state: PersistedDesktopState = structuredClone(defaultState);
  private writeTail = Promise.resolve();
  private lastOrdinarySave = Promise.resolve();
  private readonly projectInspectionTokens = new WeakMap<DesktopProject, object>();
  private readonly projectGitInspectionTokens = new WeakMap<DesktopProject, object>();

  constructor(private readonly filePath: string) {}

  /** 状态有改动、已经在内存里生效时调用，例如项目增删和改名。 */
  onChange: (() => void) | undefined;

  async load(): Promise<void> {
    let content: string;
    try {
      content = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    try {
      const raw = JSON.parse(content) as Partial<PersistedDesktopState>;
      this.state = {
        version: 2,
        projects: Array.isArray(raw.projects) ? raw.projects.map((project) => ({
          ...project,
          iconDataUrl: validProjectIconDataUrl(project.iconDataUrl) ? project.iconDataUrl : undefined,
          pinned: project.pinned === true
        })) : [],
        activeProjectId: typeof raw.activeProjectId === "string" ? raw.activeProjectId : undefined,
        selectedSessionIds: isRecord(raw.selectedSessionIds) ? stringRecord(raw.selectedSessionIds) : {},
        activeView: validActiveView(raw.activeView) ? raw.activeView : "chat",
        sidebarWidth: typeof raw.sidebarWidth === "number" ? clampSidebarWidth(raw.sidebarWidth) : DEFAULT_SIDEBAR_WIDTH,
        filePanelWidth: typeof raw.filePanelWidth === "number" ? clampStoredFilePanelWidth(raw.filePanelWidth) : DEFAULT_FILE_PANEL_WIDTH,
        themePreference: validThemePreference(raw.themePreference) ? raw.themePreference : "system",
        fontPreference: normalizeFontPreference(raw.fontPreference),
        quickChat: normalizeQuickChatSettings(raw.quickChat),
        quickChatBounds: validWindowBounds(raw.quickChatBounds) ? raw.quickChatBounds : undefined,
        preferenceRevision: validPreferenceRevision(raw.preferenceRevision) ? raw.preferenceRevision : 0,
        windowBounds: validWindowBounds(raw.windowBounds) ? raw.windowBounds : undefined
      };
    } catch {
      const corruptPath = `${this.filePath}.corrupt-${String(Date.now())}`;
      await fs.rename(this.filePath, corruptPath).catch(() => undefined);
      this.state = structuredClone(defaultState);
    }
  }

  projects(): DesktopProject[] {
    return this.state.projects.map((project) => ({ ...project }));
  }

  project(projectId: string): DesktopProject | undefined {
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    return project ? { ...project } : undefined;
  }

  async upsertProject(project: DesktopProject): Promise<void> {
    const index = this.state.projects.findIndex((candidate) => candidate.id === project.id);
    if (index === -1) this.state.projects.push({ ...project });
    else this.state.projects[index] = { ...project };
    await this.save();
  }

  async refreshProjectInspection(
    projectId: string,
    inspect: (project: DesktopProject) => Promise<Pick<DesktopProject, "branch" | "dirty" | "missing">>,
    refreshGit = true
  ): Promise<DesktopProject | undefined> {
    const storedProject = this.state.projects.find((project) => project.id === projectId);
    if (!storedProject) return undefined;
    const token = {};
    this.projectInspectionTokens.set(storedProject, token);
    if (refreshGit) this.projectGitInspectionTokens.set(storedProject, token);
    const inspected = await inspect({ ...storedProject });
    const current = this.state.projects.find((project) => project.id === projectId);
    if (current !== storedProject) return current ? { ...current } : undefined;
    const { missing, branch, dirty } = current;
    if (this.projectInspectionTokens.get(current) === token) {
      current.missing = inspected.missing;
      if (inspected.missing) this.projectGitInspectionTokens.delete(current);
    }
    if (current.missing) {
      current.branch = undefined;
      current.dirty = false;
    } else if (refreshGit && this.projectGitInspectionTokens.get(current) === token && !inspected.missing) {
      current.branch = inspected.branch;
      current.dirty = inspected.dirty;
    }
    await this.save(current.missing !== missing || current.branch !== branch || current.dirty !== dirty);
    return this.project(projectId);
  }

  async removeProject(projectId: string): Promise<void> {
    this.state.projects = this.state.projects.filter((project) => project.id !== projectId);
    delete this.state.selectedSessionIds[projectId];
    if (this.state.activeProjectId === projectId) this.state.activeProjectId = this.state.projects.at(0)?.id;
    await this.save();
  }

  activeProjectId(): string | undefined {
    return this.state.activeProjectId;
  }

  async setActiveProject(projectId: string | undefined): Promise<void> {
    this.state.activeProjectId = projectId;
    await this.save();
  }

  async commitSelection(projectId: string, sessionId: string | undefined, activeView: DesktopActiveView): Promise<void> {
    if (!this.state.projects.some((project) => project.id === projectId)) {
      throw new Error(`Unknown project: ${projectId}`);
    }
    this.state.activeProjectId = projectId;
    if (sessionId === undefined) delete this.state.selectedSessionIds[projectId];
    else this.state.selectedSessionIds[projectId] = sessionId;
    this.state.activeView = activeView;
    await this.save();
  }

  activeView(): DesktopActiveView {
    return this.state.activeView;
  }

  async setActiveView(activeView: DesktopActiveView): Promise<void> {
    this.state.activeView = activeView;
    await this.save();
  }

  async setProjectPinned(projectId: string, pinned: boolean): Promise<void> {
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    project.pinned = pinned;
    await this.save();
  }

  async reorderProjects(projectIds: string[]): Promise<void> {
    const byId = new Map(this.state.projects.map((project) => [project.id, project]));
    const seen = new Set<string>();
    const ordered: DesktopProject[] = [];
    for (const projectId of projectIds) {
      const project = byId.get(projectId);
      if (!project || seen.has(projectId)) continue;
      ordered.push(project);
      seen.add(projectId);
    }
    for (const project of this.state.projects) {
      if (!seen.has(project.id)) ordered.push(project);
    }
    this.state.projects = ordered;
    await this.save();
  }

  async setProjectName(projectId: string, name: string): Promise<void> {
    const project = this.state.projects.find((candidate) => candidate.id === projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    project.name = name;
    await this.save();
  }

  selectedSessionId(projectId: string): string | undefined {
    const id = this.state.selectedSessionIds[projectId];
    return id && !isHeartbeatSessionId(id) ? id : undefined;
  }

  async setSelectedSession(projectId: string, sessionId: string | undefined): Promise<void> {
    const previous = this.state.selectedSessionIds[projectId];
    if (sessionId === undefined) delete this.state.selectedSessionIds[projectId];
    else this.state.selectedSessionIds[projectId] = sessionId;
    await this.save(previous !== sessionId);
  }

  sidebarWidth(): number {
    return this.state.sidebarWidth;
  }

  async setSidebarWidth(width: number): Promise<void> {
    this.state.sidebarWidth = clampSidebarWidth(width);
    await this.save();
  }

  filePanelWidth(): number {
    return this.state.filePanelWidth;
  }

  async setFilePanelWidth(width: number): Promise<void> {
    this.state.filePanelWidth = clampStoredFilePanelWidth(width);
    await this.save();
  }

  themePreference(): DesktopThemePreference {
    return this.state.themePreference;
  }

  async setThemePreference(theme: DesktopThemePreference): Promise<void> {
    await this.queueSettingsPreferences({ themePreference: theme });
  }

  fontPreference(): DesktopFontPreference {
    return { ...this.state.fontPreference };
  }

  async setFontPreference(font: DesktopFontPreference): Promise<void> {
    await this.queueSettingsPreferences({ fontPreference: font });
  }

  quickChatSettings(): DesktopQuickChatSettings {
    return { ...this.state.quickChat };
  }

  async setQuickChatSettings(settings: DesktopQuickChatSettings): Promise<void> {
    const quickChat = normalizeQuickChatSettings(settings);
    const snapshot = structuredClone(this.state);
    await this.enqueueWrite(async () => {
      const { revision, ...preferences } = this.settingsPreferences();
      await this.writeSnapshot({ ...snapshot, ...preferences, preferenceRevision: revision, quickChat });
      this.state.quickChat = quickChat;
    });
  }

  quickChatBounds(): DesktopWindowBounds | undefined {
    return this.state.quickChatBounds ? { ...this.state.quickChatBounds } : undefined;
  }

  async setQuickChatBounds(bounds: DesktopWindowBounds): Promise<void> {
    this.state.quickChatBounds = { ...bounds };
    await this.save();
  }

  settingsPreferences(): DesktopPreferenceSnapshot {
    return {
      revision: this.state.preferenceRevision,
      themePreference: this.state.themePreference,
      fontPreference: { ...this.state.fontPreference },
    };
  }

  async applySettingsPreferences(
    patch: DesktopPreferencePatch,
    expectedRevision: number
  ): Promise<DesktopPreferenceSnapshot> {
    return await this.queueSettingsPreferences(patch, expectedRevision);
  }

  private queueSettingsPreferences(
    patch: DesktopPreferencePatch,
    expectedRevision?: number
  ): Promise<DesktopPreferenceSnapshot> {
    const capturedPatch = structuredClone(patch);
    const snapshot = structuredClone(this.state);
    return this.enqueueWrite(async () => {
      const previous = this.settingsPreferences();
      if (expectedRevision !== undefined && previous.revision !== expectedRevision) {
        throw new DesktopPreferenceRevisionConflictError(expectedRevision, previous.revision);
      }
      const themePreference = capturedPatch.themePreference ?? previous.themePreference;
      const fontPreference = capturedPatch.fontPreference === undefined
        ? previous.fontPreference
        : normalizeFontPreference(capturedPatch.fontPreference);
      if (themePreference === previous.themePreference && sameFont(fontPreference, previous.fontPreference)) {
        return previous;
      }
      const preferenceRevision = previous.revision + 1;
      await this.writeSnapshot({ ...snapshot, themePreference, fontPreference, preferenceRevision, quickChat: this.quickChatSettings() });
      this.state.themePreference = themePreference;
      this.state.fontPreference = { ...fontPreference };
      this.state.preferenceRevision = preferenceRevision;
      return this.settingsPreferences();
    });
  }

  async restoreSettingsPreferences(
    snapshot: DesktopPreferenceSnapshot,
    expectedRevision: number
  ): Promise<DesktopPreferenceSnapshot> {
    return await this.applySettingsPreferences({
      themePreference: snapshot.themePreference,
      fontPreference: snapshot.fontPreference,
    }, expectedRevision);
  }

  settingsTransactionJournalPath(): string {
    return `${this.filePath}.settings-journal.json`;
  }

  windowBounds(): DesktopWindowBounds | undefined {
    return this.state.windowBounds ? { ...this.state.windowBounds } : undefined;
  }

  async setWindowBounds(bounds: DesktopWindowBounds): Promise<void> {
    this.state.windowBounds = { ...bounds };
    await this.save();
  }

  private save(changed = true): Promise<void> {
    // 内存先于磁盘更新。相同值仍要等前一次普通写入成功，失败后重试当前状态。
    if (!changed) return this.lastOrdinarySave.catch(() => this.save());
    const snapshot = structuredClone(this.state);
    this.onChange?.();
    this.lastOrdinarySave = this.enqueueWrite(async () => {
      const { revision, ...preferences } = this.settingsPreferences();
      await this.writeSnapshot({ ...snapshot, ...preferences, preferenceRevision: revision, quickChat: this.quickChatSettings() });
    });
    return this.lastOrdinarySave;
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.writeTail.then(operation);
    this.writeTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async writeSnapshot(snapshot: PersistedDesktopState): Promise<void> {
    const serialized = JSON.stringify(snapshot, null, 2);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await fs.writeFile(temporaryPath, `${serialized}\n`, "utf8");
    await fs.rename(temporaryPath, this.filePath);
  }
}

export interface DesktopPreferenceSnapshot {
  revision: number;
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
}

export interface DesktopPreferencePatch {
  themePreference?: DesktopThemePreference;
  fontPreference?: DesktopFontPreference;
}

export class DesktopPreferenceRevisionConflictError extends Error {
  readonly name = "DesktopPreferenceRevisionConflictError";

  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number
  ) {
    super(`Desktop preference revision conflict: expected ${String(expectedRevision)}, actual ${String(actualRevision)}.`);
  }
}

function validPreferenceRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function sameFont(left: DesktopFontPreference, right: DesktopFontPreference): boolean {
  return left.family === right.family && left.size === right.size;
}

function normalizeQuickChatSettings(value: unknown): DesktopQuickChatSettings {
  if (!isRecord(value)) return { ...DEFAULT_QUICKCHAT_SETTINGS };
  return {
    autoHideOnBlur: typeof value.autoHideOnBlur === "boolean" ? value.autoHideOnBlur : DEFAULT_QUICKCHAT_SETTINGS.autoHideOnBlur,
    injectScreenContext: typeof value.injectScreenContext === "boolean" ? value.injectScreenContext : DEFAULT_QUICKCHAT_SETTINGS.injectScreenContext,
    clickThrough: typeof value.clickThrough === "boolean" ? value.clickThrough : DEFAULT_QUICKCHAT_SETTINGS.clickThrough
  };
}

function validThemePreference(value: unknown): value is DesktopThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function validActiveView(value: unknown): value is DesktopActiveView {
  return value === "chat" || value === "runtime";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validProjectIconDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.length <= 700_000 && /^data:image\/png;base64,[A-Za-z\d+/]+=*$/u.test(value);
}

function stringRecord(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function validWindowBounds(value: unknown): value is DesktopWindowBounds {
  if (!isRecord(value)) return false;
  return typeof value.width === "number" && typeof value.height === "number";
}
