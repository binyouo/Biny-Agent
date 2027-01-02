import { appshotsIpc, type AppshotEvent, type AppshotsSettings, type AppshotsState } from "../../computer/appshotsProtocol.js";
import { computerIpc, type ComputerControl, type ComputerDiagnostics, type ComputerStatus } from "../../computer/protocol.js";
import type { MemoryExtractionFailure } from "../../agent/context/memoryExtractionHealth.js";
import type { AgentHostEvent } from "../../runtime/agentEvents.js";
import type { PersonalPresence } from "../../runtime/personalPresence.js";
import type { RecipeSuggestion } from "../../session/recipes.js";
import type { DesktopProjectWork, ProjectWorkAction } from "../electron/main/DesktopProjectWork.js";
import { desktopIpc, type DesktopApi, type DesktopAttachment, type DesktopEvents } from "../protocol.js";
import type { BrowserDownload } from "./browserDownloads.js";
import type { BrowserLiveArea, BrowserLiveInput, BrowserLiveUpdate } from "./browserLive.js";

/** 原生界面能用的全部通道。电脑控制和应用截图两组接口沿用自己的通道名。 */
export const bridgeDesktopIpc = {
  ...desktopIpc,
  remotePairingQRCode: "mygo:remote:pairing-qr",
  personalPresence: "mygo:personal:presence", personalPresenceSeen: "mygo:personal:presence-seen",
  projectMain: "mygo:project:main", projectMainCreate: "mygo:project:main-create",
  projectMainUpdate: "mygo:project:main-update", projectMainRemove: "mygo:project:main-remove",
  projectWork: "mygo:project:work", projectWorkOverview: "mygo:project:work-overview",
  projectWorkMessage: "mygo:project:work-message", projectWorkAct: "mygo:project:work-act",
  projectPreferences: "mygo:project:preferences", projectPreferencesSave: "mygo:project:preferences-save",
  computerStatus: computerIpc.status, computerEnable: computerIpc.enable, computerControl: computerIpc.control,
  computerPreview: computerIpc.preview, computerLogging: computerIpc.logging, computerStrict: computerIpc.strict,
  computerApprove: computerIpc.approve, computerRevoke: computerIpc.revoke, computerDiagnostics: computerIpc.diagnostics,
  computerTest: computerIpc.test, computerAccessibility: computerIpc.accessibility,
  appshotsState: appshotsIpc.state, appshotsSettings: appshotsIpc.settings, appshotsPrewarm: appshotsIpc.prewarm,
  appshotsCapture: appshotsIpc.capture, appshotsAttach: appshotsIpc.attach,
  browserScreenshot: "desktop:browser:screenshot",
  browserLiveShow: "mygo:browser:live-show", browserLiveNext: "mygo:browser:live-next", browserLiveInput: "mygo:browser:live-input"
} as const;

/** 只有原生界面使用的请求。与 DesktopApi 一起构成原生界面能调用的全部方法。 */
export interface NativeRequests {
  remotePairingQRCode(expectedUrl: string): Promise<string>;
  personalPresence(): Promise<PersonalPresence>;
  personalPresenceSeen(): Promise<void>;
  projectMain(projectId: string, fresh?: boolean): ReturnType<DesktopProjectWork["main"]>;
  projectMainCreate(projectId: string, name: string): ReturnType<DesktopProjectWork["create"]>;
  projectMainUpdate(projectId: string, change: { name?: string; pinned?: boolean }): Promise<void>;
  projectMainRemove(projectId: string): Promise<void>;
  projectWork(projectId: string): ReturnType<DesktopProjectWork["work"]>;
  projectWorkOverview(): ReturnType<DesktopProjectWork["overview"]>;
  projectWorkMessage(projectId: string, workId: string, text: string, attachments?: DesktopAttachment[]): Promise<void>;
  projectWorkAct(projectId: string, workId: string, action: ProjectWorkAction): Promise<void>;
  projectPreferences(projectId: string): ReturnType<DesktopProjectWork["preferences"]>;
  projectPreferencesSave(projectId: string, preferences: Parameters<DesktopProjectWork["savePreferences"]>[1]): Promise<void>;
  computerStatus(): Promise<ComputerStatus>;
  computerEnable(): Promise<ComputerStatus>;
  computerControl(control: ComputerControl): Promise<ComputerStatus>;
  computerPreview(enabled: boolean): Promise<ComputerStatus>;
  computerLogging(enabled: boolean): Promise<ComputerStatus>;
  computerStrict(enabled: boolean): Promise<ComputerDiagnostics>;
  computerApprove(bundleId: string): Promise<ComputerDiagnostics>;
  computerRevoke(bundleId: string): Promise<ComputerDiagnostics>;
  computerDiagnostics(): Promise<ComputerDiagnostics>;
  computerTest(): Promise<ComputerDiagnostics>;
  computerAccessibility(): Promise<ComputerDiagnostics>;
  appshotsState(): Promise<AppshotsState>;
  appshotsSettings(patch: Partial<AppshotsSettings>): Promise<AppshotsState>;
  appshotsPrewarm(): Promise<AppshotsState>;
  appshotsCapture(): Promise<AppshotsState>;
  appshotsAttach(projectId: string, id: string): Promise<{ name: string; path: string; mimeType: string; size: number }>;
  browserScreenshot(projectId: string, tabId: string): Promise<string>;
  /** area 为空表示不再显示。 */
  browserLiveShow(projectId: string, tabId: string, area: BrowserLiveArea | null): Promise<void>;
  browserLiveNext(projectId: string, tabId: string): Promise<BrowserLiveUpdate | null>;
  browserLiveInput(projectId: string, tabId: string, events: BrowserLiveInput[]): Promise<void>;
}

/** 只有原生界面收到的推送。 */
export interface NativeEvents {
  computerNavigate: { sessionId?: string; projectId?: string; revealBrowser?: boolean };
  appshotsEvent: AppshotEvent;
  remoteClientWindow: { link: string };
  personalPresenceChanged: PersonalPresence;
  notify: { projectId: string; sessionId?: string; title: string; body: string };
  quitRequested: null;
  browserDownload: BrowserDownload;
  recipeReady: { projectId: string; sessionId: string } & RecipeSuggestion;
  skillExtraction: { projectId: string; sessionId: string } & Pick<Extract<AgentHostEvent, { type: "skill_extraction.updated" }>, "runId" | "stage" | "skillName" | "skillDescription" | "updated">;
  memoryExtractionFailing: MemoryExtractionFailure;
}

export type BridgeRequests = DesktopApi & NativeRequests;
export type BridgeEvents = DesktopEvents & NativeEvents;
export type BridgeMethod = keyof BridgeRequests;
export type BridgeEvent = keyof BridgeEvents;

// 每个通道都要有请求或推送的类型，反过来也一样；缺了哪个，这里报错并指出名字。
type Missing<Expected, Actual> = [Exclude<Expected, Actual>] extends [never] ? true : Exclude<Expected, Actual>;
const channelsAreTyped: Missing<keyof typeof bridgeDesktopIpc, BridgeMethod | BridgeEvent> = true;
const requestsHaveChannels: Missing<BridgeMethod, keyof typeof bridgeDesktopIpc> = true;
void channelsAreTyped;
void requestsHaveChannels;

const eventNames: ReadonlySet<string> = new Set(Object.keys({
  remoteAccessChanged: true, applicationImportsChanged: true, browserOpenRequest: true, browserState: true, threadBriefChanged: true,
  appearanceChanged: true, quickChatContext: true, quickChatClickThroughChanged: true, terminalEvent: true, sessionHandoff: true, activityEvent: true
} satisfies Record<keyof DesktopEvents, true>));

export function isBridgeMethod(value: string): value is BridgeMethod {
  return Object.hasOwn(bridgeDesktopIpc, value) && !eventNames.has(value);
}
