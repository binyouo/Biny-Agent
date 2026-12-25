import type { NativeServicePort } from "./nativeServicePort.js";
import { ipcMain, powerSaveBlocker, shell, systemPreferences, type BrowserWindow } from "electron";
import { z } from "zod";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { ComputerPermissionOverlay } from "./ComputerPermissionOverlay.js";
import { ACCESSIBILITY_SETTINGS_URL, findTargetRow, parseOcrLines, resolveOcrBinary, type OverlayRect } from "./computerPermissionGeometry.js";
import path from "node:path";
import { globalAgentDir } from "../../../config/paths.js";
import { ComputerAuditStore } from "../../../computer/auditStore.js";
import { ComputerAppApprovals } from "../../../computer/appApprovals.js";
import { ComputerUseController } from "../../../computer/controller.js";
import { computerSequenceSchema } from "../../../computer/protocol.js";
import { NativeProcessDriver } from "../../../computer/nativeDriver.js";
import { updateConfig, type AgentConfigStore } from "../../../config/store.js";
import { computerListSchema, computerImageSchema, computerActionSchema, computerMirrorSchema, computerIpc, windowObserveSchema, windowTargetSchema, type ComputerDiagnostics, type ComputerStatus, type ComputerPreview } from "../../../computer/protocol.js";
import { ComputerPreviewWindow } from "./ComputerPreviewWindow.js";
import type { DesktopBrowserService } from "./DesktopBrowserService.js";
import { createDesktopRemoteScreenHost, type AgentWindow } from "./remoteScreenHost.js";

const nativeAppsSchema = z.object({ apps: z.array(z.object({
  pid: windowTargetSchema.shape.pid.optional(),
  name: z.string().min(1).max(256),
  running: z.boolean(),
  bundleId: z.string().min(1).max(256).optional()
}).passthrough().refine(app => !app.running || app.pid !== undefined, { path: ["pid"], message: "Running applications require a PID" })) }).passthrough();
const nativeIdentitySchema = z.object({ pid: windowTargetSchema.shape.pid, running: z.literal(true),
  bundleId: z.string().min(1).max(256), name: z.string().min(1).max(256) });
const previewDataSchema = z.object({ cursor: z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1), remainingMs: z.number().min(0).max(8000),
  eventId: z.number().int().nonnegative().optional(), action: z.enum(["click", "drag", "type", "scroll"]).optional(),
  symbol: z.string().max(64).optional(), image: computerImageSchema.optional(),
  hotspot: z.object({ x: z.number().min(0).max(128), y: z.number().min(0).max(128) }).optional(),
  size: z.object({ width: z.number().positive().max(128), height: z.number().positive().max(128) }).optional()
}).optional() }).passthrough();
const windowFrameSchema = z.object({ x: z.number(), y: z.number(), w: z.number().positive() }).passthrough();
const previewWindowsSchema = z.array(z.object({ window_id: z.number().int().min(0).max(4294967295), onscreen: z.boolean().optional(), minimized: z.boolean().optional() }).passthrough()).optional();
function previewCursor(data: unknown, now: number): ComputerPreview["cursor"] {
  const cursor = previewDataSchema.parse(data).cursor;
  if (!cursor) return undefined;
  const { remainingMs, ...point } = cursor;
  return { ...point, expiresAt: now + remainingMs };
}

function runOcr(image: Buffer, workerPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const binary = resolveOcrBinary(workerPath);
    if (!binary) { reject(new Error("ocr_unavailable")); return; }
    const child = execFile(binary, ["-", "zh-Hans", "en-US", "--coords"], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout);
    });
    child.stdin?.on("error", () => undefined).end(image);
  });
}

export async function createComputerUseService(browser: DesktopBrowserService, getWindow: () => BrowserWindow | undefined, assertWorkAllowed: () => Promise<void>, configStore: AgentConfigStore, createDriver = (onExit: () => void) => new NativeProcessDriver(onExit), native?: NativeServicePort) {
  const ipc = native?.ipc ?? ipcMain;
  const config = await configStore.load();
  const auditStore = new ComputerAuditStore(path.join(configStore.configPath ? path.dirname(configStore.configPath()) : globalAgentDir(), "computer-actions.sqlite"));
  let closed = false;
  let nativeSourceEpoch = 0;
  let computerFrame: ComputerPreview | undefined; let computerError: string | undefined; let computerShown = false;
  let computerLabel = "电脑"; let computerApp: { pid: number; name: string } | undefined;
  let agentWindow: (AgentWindow & { at: number }) | undefined;
  const sessionProjects = new Map<string, { projectId: string }>();
  const dismissed = new Map<string, number>();
  const dismissalKey = (id: string, sessionId?: string): string => JSON.stringify([id, sessionId ?? ""]);
  function dismissSource(id: string, sessionId?: string): void { dismissed.set(dismissalKey(id, sessionId), Date.now()); }
  function isDismissed(id: string, sessionId?: string): boolean {
    const now = Date.now();
    for (const [key, at] of dismissed) if (now - at > 600_000) dismissed.delete(key);
    const key = dismissalKey(id, sessionId);
    if (!dismissed.has(key)) return false;
    dismissed.set(key, now); return true;
  }
  type PreviewSource = { label: string; sessionId?: string; projectId?: string; frame?: ComputerPreview; diagnostic?: string; lastUsed: number; capture(): Promise<{ frame?: ComputerPreview; diagnostic?: string; waiting?: boolean }> };
  const sources = new Map<string, PreviewSource>();
  function setSource(id: string, source: PreviewSource): void {
    if (closed) return;
    if (!sources.has(id) && sources.size >= 15) {
      const oldest = [...sources.entries()].filter(([key]) => !key.startsWith("mirror:")).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (!oldest) throw new Error("preview_item_limit");
      sources.delete(oldest[0]); preview.remove(oldest[0]);
    }
    source.diagnostic = sources.get(id)?.diagnostic;
    sources.set(id, source);
  }
  const returnToChat = (sessionId?: string, projectId?: string, revealBrowser?: boolean): void => {
    if (native) { native.navigate({ sessionId, projectId, revealBrowser }); return; }
    const window = getWindow(); if (!window || window.isDestroyed()) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); window.webContents.send(computerIpc.navigate, { sessionId, projectId, revealBrowser }); };
  const preview = new ComputerPreviewWindow(control => { void controlComputer(control).catch(() => undefined); }, () => controller.dismissPreview(), getWindow);
  const driver = createDriver(() => controller.crashed());
  async function readIdentity(pid: number, signal: AbortSignal) {
    const reply = await driver.daemonCommand("app_identity", { pid }, signal);
    if (reply.errorCode) throw new Error(reply.errorCode);
    const parsed = nativeIdentitySchema.safeParse(reply.data);
    if (!parsed.success || parsed.data.pid !== pid) throw new Error("computer_app_identity_unavailable: 无法确认目标应用身份，不截图或输入。");
    return parsed.data;
  }
  const approvals = new ComputerAppApprovals(configStore);
  let approvalWrites = Promise.resolve();
  const controller = new ComputerUseController(driver, { enabled: config.computer.enabled, previewEnabled: config.computer.previewEnabled, actionLogging: config.computer.actionLogging, auditStore, authorize: async (_session, target, signal) => {
    await approvalWrites; signal.throwIfAborted();
    const app = await readIdentity(target.pid, signal);
    signal.throwIfAborted();
    await approvals.authorize({ bundleId: app.bundleId, appName: app.name });
    signal.throwIfAborted();
    computerApp = { pid: target.pid, name: app.name };
    agentWindow = { pid: target.pid, windowId: target.windowId, label: app.name, at: Date.now() };
    return app.bundleId;
  }, authorizeLaunch: async (bundleId, signal) => {
    await approvalWrites; signal.throwIfAborted();
    const reply = await driver.daemonCommand("app_identity", { bundle: bundleId });
    const identity = z.object({ bundleId: z.literal(bundleId), name: z.string().min(1) }).parse(reply.data);
    await approvals.authorize({ bundleId, appName: identity.name });
    signal.throwIfAborted();
    computerLabel = identity.name;
  }, preview: frame => {
    computerFrame = frame; computerError = undefined;
    if (frame) computerLabel = frame.target.pid === computerApp?.pid ? computerApp.name : "电脑";
    if (computerShown) presentComputer();
  },
  externalMirrors: true,
  onMirrorChange: (windowId, requestId, closedByRequest) => {
    const id = `mirror:${windowId}`;
    if (!requestId) { sources.delete(id); if (!closedByRequest || !controller.status().preview || !preview.isRetiring(id)) preview.remove(id); return; }
    const sessionId = controller.status().owner;
    setSource(id, { label: `窗口 ${windowId}`, sessionId, projectId: sessionId ? sessionProjects.get(sessionId)?.projectId : undefined, lastUsed: Date.now(), capture: async () => {
      const reply = await driver.daemonCommand("pip_frame", { window_id: Number(windowId), request_id: requestId });
      const data = z.object({ state: z.string(), pid: z.number(), last_frame_age_ms: z.number().nullable(), image: computerImageSchema.optional(), error: z.string().optional() }).passthrough().parse(reply.data);
      const now = Date.now();
      return { waiting: data.state === "armed", diagnostic: data.error, frame: data.image ? { image: data.image, target: { pid: data.pid, windowId }, cursor: previewCursor(data, now), capturedAt: now - (data.last_frame_age_ms ?? 0) } : undefined };
    } });
    if (preview.isRetiring(id)) presentSource(id);
  },
  onPreviewError: error => { computerError = error; if (computerShown) presentComputer(); },
  allowAutomaticPreview: sessionId => !isDismissed("computer", sessionId),
  setPreviewVisible: (visible, completing) => { if (closed) return; computerShown = visible; if (visible) presentComputer(); else if (completing) preview.retire("computer"); else preview.remove("computer"); },
  refreshPreview: async (target, signal, launched) => {
    if (closed) throw new Error("Computer use service is closed");
    if (preview.activeItem() !== "computer") return undefined;
    let launchedName: string | undefined;
    if (!target && launched) {
      const listed = await driver.list("launch-preview", launched.pid, signal);
      signal.throwIfAborted();
      if (listed.errorCode) throw new Error(listed.errorCode);
      const matches = nativeAppsSchema.parse(listed.data).apps.filter(app => app.running && app.pid === launched.pid);
      if (matches.length !== 1 || matches[0]!.bundleId !== launched.bundleId) throw new Error("computer_app_identity_unavailable");
      const window = previewWindowsSchema.parse(matches[0]!.windows)?.find(item => item.window_id > 0 && item.onscreen !== false && item.minimized !== true);
      if (!window) return undefined;
      target = { pid: launched.pid, windowId: String(window.window_id) };
      launchedName = matches[0]!.name;
    }
    if (!target) return undefined;
    signal.throwIfAborted();
    const reply = await driver.capturePreview(target, signal);
    const image = reply.images[0];
    if (!image) throw new Error(String(reply.data.screenshot_error ?? "preview_frame_unavailable"));
    signal.throwIfAborted();
    if (launchedName) computerApp = { pid: target.pid, name: launchedName };
    const capturedAt = Date.now();
    return { image, target, cursor: previewCursor(reply.data, capturedAt), capturedAt };
  } });
  function presentComputer(): void {
    if (closed) return;
    const status = controller.status(), sessionId = status.owner;
    const projectId = sessionId ? sessionProjects.get(sessionId)?.projectId : undefined;
    preview.present({ id: "computer", label: computerLabel, frame: computerFrame, status: { ...status, diagnostic: computerError ?? status.diagnostic }, onReturn: () => returnToChat(sessionId, projectId), onClose: completing => { dismissSource("computer", sessionId); controller.dismissPreview(completing); } });
  }
  browser.attachPreviewActivity(source => {
    if (closed || !controller.status().preview) return;
    if (isDismissed(source.id, source.sessionId)) return;
    setSource(source.id, { ...source, lastUsed: Date.now(), capture: async () => ({ frame: { image: await source.capture(), target: { pid: 0, windowId: source.id }, capturedAt: Date.now() } }) });
    presentSource(source.id);
  });
  function presentSource(id: string): void {
    if (closed) return;
    const source = sources.get(id); if (!source) return;
    preview.present({ id, label: source.label, frame: source.frame, status: { ...controller.status(), diagnostic: source.diagnostic }, onReturn: () => returnToChat(source.sessionId, source.projectId, id.startsWith("browser:") ? true : undefined), onClose: () => {
      if (!id.startsWith("mirror:")) dismissSource(id, source.sessionId);
      sources.delete(id);
      if (id.startsWith("mirror:") && source.sessionId) void controller.mirror(source.sessionId, { operation: "close", windowId: id.slice(7) }).catch(() => { computerError = "computer_mirror_cleanup_failed"; });
    } });
  }
  const pendingSources = new Map<string, ReturnType<typeof setTimeout>>();
  const sourceTimer = setInterval(() => {
    if (closed || !controller.status().preview || sources.size === 0) return;
    for (const [id, source] of [...sources]) {
      if (closed || !controller.status().preview) break;
      if (sources.get(id) !== source) continue;
      if (!id.startsWith("mirror:") && Date.now() - source.lastUsed >= 90_000) { sources.delete(id); preview.retire(id); continue; }
      if (!id.startsWith("mirror:") && preview.activeItem() !== id) continue;
      if (pendingSources.has(id)) continue;
      if (pendingSources.size >= 16) { if (source.diagnostic !== "preview_capture_capacity") { source.diagnostic = "preview_capture_capacity"; presentSource(id); } continue; }
      let expired = false;
      const timeout = setTimeout(() => { expired = true; if (!closed && controller.status().preview && sources.get(id) === source) { source.diagnostic = "preview_capture_timeout"; presentSource(id); } }, 4000);
      pendingSources.set(id, timeout);
      void (async () => {
        try {
          const result = await source.capture();
          if (closed || expired || sources.get(id) !== source || !controller.status().preview) return;
          if (result.waiting) { if (source.diagnostic !== undefined) { source.diagnostic = undefined; presentSource(id); } return; }
          if (result.frame) source.frame = result.frame;
          source.diagnostic = result.diagnostic ?? (result.frame ? undefined : "preview_frame_unavailable");
          presentSource(id);
        } catch (error) { if (!closed && !expired && controller.status().preview && sources.get(id) === source) { source.diagnostic = error instanceof Error ? error.message : String(error); presentSource(id); } }
        finally { clearTimeout(timeout); if (pendingSources.get(id) === timeout) pendingSources.delete(id); }
      })();
    }
  }, 1000 / 3); sourceTimer.unref();

  let controlEpoch = 0;
  let setupTest: Promise<ComputerDiagnostics> | undefined;
  const probes = new Set<NativeProcessDriver>();
  const intentWrites = new Set<Promise<unknown>>();
  async function persistIntent(enabled: boolean, epoch: number): Promise<void> {
    const write = updateConfig(configStore, undefined, current => epoch === controlEpoch && (!enabled || !closed) ? { ...current, computer: { ...current.computer, enabled } } : current);
    intentWrites.add(write);
    try { await write; } finally { intentWrites.delete(write); }
  }
  async function diagnostics(setupError?: string, source = driver): Promise<ComputerDiagnostics> {
    const permission = z.enum(["granted", "denied", "unknown"]);
    const screen = process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") : undefined;
    const policy = await approvals.read();
    let helperPresent = false;
    try { helperPresent = existsSync(driver.workerPath()); } catch { helperPresent = false; }
    const result: ComputerDiagnostics = {
      workerPath: driver.workerPath(), helperPresent, hostPath: process.execPath, expectedVersion: "native", sdkLoaded: false, runtimeReady: false,
      permissions: { accessibility: process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied" : "unknown", screenRecording: screen === "granted" ? "granted" : screen === "denied" || screen === "restricted" ? "denied" : "unknown" },
      strictApproval: policy.strictApproval, approvals: policy.apps, audit: controller.audit(), error: setupError, actionLimits: []
    };
    try {
      const data = z.object({
        version: z.string().optional(), uptime: z.number().optional(),
        focusGuard: z.enum(["armed", "unavailable"]).optional(),
        accessibility: permission.optional(), screenRecording: permission.optional()
      }).passthrough().parse((await source.diagnostics()).data);
      return {
        ...result,
        sdkLoaded: true, runtimeReady: true,
        driverVersion: data.version, uptimeSeconds: data.uptime, focusGuard: data.focusGuard,
        permissions: {
          accessibility: data.accessibility ?? result.permissions.accessibility,
          screenRecording: data.screenRecording ?? result.permissions.screenRecording
        }
      };
    } catch (error) {
      return { ...result, error: setupError ?? (error instanceof Error ? error.message : String(error)) };
    }
  }
  function clearNativeSources(): void {
    nativeSourceEpoch++;
    if (!computerShown) preview.remove("computer");
    for (const id of new Set([...sources.keys(), ...preview.itemIds()])) if (id.startsWith("mirror:") || id.startsWith("external:")) { sources.delete(id); preview.remove(id); }
  }
  async function controlComputer(control: "pause" | "resume" | "takeover" | "stop"): Promise<ComputerStatus> {
    if (closed) throw new Error("Computer use service is closed");
    if (control !== "resume") clearNativeSources();
    if (control === "stop") {
      const epoch = ++controlEpoch;
      sessionProjects.clear();
      const results = await Promise.allSettled([
        controller.disable(),
        persistIntent(false, epoch)
      ]);
      preview.remove("computer");
      const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Computer use stop failed");
    }
    else controller.control(control);
    if (computerShown) presentComputer(); return controller.status();
  }
  const assertSender = (event: Electron.IpcMainInvokeEvent): void => {
    if (closed) throw new Error("Computer use service is closed");
    if (native && event === native.event) return;
    const contents = getWindow()?.webContents;
    if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) throw new Error("Untrusted computer-use IPC sender");
  };
  ipc.handle(computerIpc.status, event => { assertSender(event); return controller.status(); });
  ipc.handle(computerIpc.enable, async event => {
    assertSender(event);
    const epoch = ++controlEpoch;
    await assertWorkAllowed();
    if (closed || epoch !== controlEpoch) return controller.status();
    await persistIntent(true, epoch);
    if (!closed && epoch === controlEpoch) await controller.enable();
    return controller.status();
  });
  ipc.handle(computerIpc.control, async (event, value: unknown) => { assertSender(event); return await controlComputer(z.enum(["pause", "resume", "takeover", "stop"]).parse(value)); });
  ipc.handle(computerIpc.preview, async (event, value: unknown) => {
    assertSender(event); const enabled = z.boolean().parse(value);
    if (!enabled) nativeSourceEpoch++;
    await updateConfig(configStore, undefined, current => ({ ...current, computer: { ...current.computer, previewEnabled: enabled } }));
    assertSender(event);
    if (!enabled) nativeSourceEpoch++;
    if (enabled) dismissed.clear();
    controller.setPreview(enabled);
    if (!enabled) { for (const id of preview.itemIds()) preview.remove(id); sources.clear(); }
    return controller.status();
  });
  ipc.handle(computerIpc.logging, async (event, value: unknown) => { assertSender(event); const enabled = z.boolean().parse(value); await updateConfig(configStore, undefined, current => ({ ...current, computer: { ...current.computer, actionLogging: enabled } })); assertSender(event); controller.setLogging(enabled); return controller.status(); });
  async function changeApproval(update?: () => Promise<void>): Promise<void> {
    clearNativeSources();
    const previousCleanup = controller.authorizationChanged();
    const write = approvalWrites.then(async () => {
      const [saved] = await Promise.allSettled([update?.()]);
      clearNativeSources();
      const failures = (await Promise.all([previousCleanup, controller.authorizationChanged()])).flat();
      if (failures.length) {
        if (saved.status === "rejected") failures.unshift(saved.reason);
        throw new AggregateError(failures, "computer_approval_cleanup_failed");
      }
      if (saved.status === "rejected") throw saved.reason;
    });
    approvalWrites = write.catch(() => undefined);
    intentWrites.add(write);
    try { await write; } finally { intentWrites.delete(write); }
  }
  ipc.handle(computerIpc.strict, async (event, value: unknown) => {
    assertSender(event); const enabled = z.boolean().parse(value);
    await changeApproval(() => approvals.setStrict(enabled));
    return await diagnostics();
  });
  for (const operation of ["approve", "revoke"] as const) ipc.handle(computerIpc[operation], async (event, value: unknown) => {
    assertSender(event); const bundle = z.string().min(1).max(256).parse(value);
    await changeApproval(() => approvals[operation](bundle));
    return await diagnostics();
  });
  ipc.handle(computerIpc.diagnostics, async event => { assertSender(event); return await diagnostics(); });
  const guide = new ComputerPermissionOverlay();
  let guideRequest = 0;
  /** 打开「辅助功能」设置，并指出要开启的那一行。看不到系统设置（例如没有屏幕录制权限）时只打开页面。 */
  async function guideAccessibility(): Promise<void> {
    const request = ++guideRequest;
    guide.close();
    await shell.openExternal(ACCESSIBILITY_SETTINGS_URL);
    // 系统设置可能一直开着，两分钟后不再跟踪。
    const until = Date.now() + 120_000;
    let settings: number | undefined;
    const locate = async (): Promise<OverlayRect | undefined> => {
      if (Date.now() > until || (await driver.diagnostics()).data.accessibility === "granted") return undefined;
      settings ??= nativeAppsSchema.parse((await driver.list("permission-guide", undefined)).data).apps.find(app => app.bundleId === "com.apple.systempreferences")?.pid;
      if (settings === undefined) return undefined;
      const { images: [image], data } = await driver.captureScreen(settings);
      const row = image && findTargetRow(parseOcrLines(await runOcr(Buffer.from(image.dataBase64, "base64"), driver.workerPath())), "Biny");
      // 截到的是系统设置的窗口，按它在屏幕上的位置和缩放比例换算。
      const { x, y, w } = windowFrameSchema.parse(data.frame), scale = w / Number(data.width);
      return row && { x: x + row.x * scale, y: y + row.y * scale, width: row.width * scale, height: row.height * scale };
    };
    // 系统设置启动要几秒。
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (closed || request !== guideRequest) return;
      const row = await locate();
      if (closed || request !== guideRequest) return;
      if (row) { guide.reveal(row, locate); return; }
    }
  }
  ipc.handle(computerIpc.accessibility, async event => {
    assertSender(event);
    if (process.platform !== "darwin") throw new Error("Accessibility setup is available on macOS only");
    await driver.grantAccessibility().catch(() => undefined);
    const result = await diagnostics();
    if (result.permissions.accessibility !== "granted") void guideAccessibility().catch(() => undefined);
    return result;
  });
  ipc.handle(computerIpc.test, async event => {
    assertSender(event); await assertWorkAllowed();
    assertSender(event);
    if (!setupTest) {
      const probe = createDriver(() => undefined); probes.add(probe);
      setupTest = (async () => {
        try { await probe.start(); return await diagnostics(undefined, probe); }
        catch (error) { return await diagnostics(error instanceof Error ? error.message : String(error), probe); }
        finally { try { await probe.dispose(); } finally { probes.delete(probe); setupTest = undefined; } }
      })();
    }
    return await setupTest;
  });
  browser.attachComputerUse(async (method, input, signal) => {
    if (closed) throw new Error("Computer use service is closed");
    const sourceEpoch = nativeSourceEpoch;
    const externalPreviewCurrent = (): boolean => {
      const status = controller.status();
      return !closed && sourceEpoch === nativeSourceEpoch && status.state !== "disabled" && status.preview;
    };
    if (method === "computer_release") {
      const session = z.string().min(1).max(240).parse(input.session);
      const projectId = z.string().min(1).max(240).optional().parse(input.projectId);
      if (projectId && sessionProjects.get(session)?.projectId !== projectId) return { data: { released: false }, images: [] };
      controller.release(session); sessionProjects.delete(session); return { data: { released: true }, images: [] };
    }
    if (method === "computer_approval_changed") {
      z.object({}).strict().parse(input);
      await changeApproval();
      return { data: { invalidated: true }, images: [] };
    }
    await assertWorkAllowed();
    if (method === "computer_external_activity") {
      if (!externalPreviewCurrent()) return { data: { visible: false }, images: [] };
      const target = windowTargetSchema.parse(input), id = `external:${target.pid}:${target.windowId}`;
      if (isDismissed(id)) return { data: { visible: false }, images: [] };
      const current = await configStore.load();
      if (!externalPreviewCurrent() || !current.computer.enabled || !current.computer.previewEnabled) return { data: { visible: false }, images: [] };
      const identity = await readIdentity(target.pid, signal);
      if (!externalPreviewCurrent()) return { data: { visible: false }, images: [] };
      await approvals.authorize({ bundleId: identity.bundleId, appName: identity.name }); signal.throwIfAborted();
      if (!externalPreviewCurrent()) return { data: { visible: false }, images: [] };
      if (isDismissed(id)) return { data: { visible: false }, images: [] };
      setSource(id, { label: identity.name, lastUsed: Date.now(), capture: async () => { const reply = await driver.capturePreview(target); const capturedAt = Date.now(); return { frame: reply.images[0] ? { image: reply.images[0], target, cursor: previewCursor(reply.data, capturedAt), capturedAt } : undefined, diagnostic: typeof reply.data.screenshot_error === "string" ? reply.data.screenshot_error : undefined }; } });
      presentSource(id); return { data: { visible: true }, images: [] };
    }
    const session = z.string().min(1).max(240).parse(input.session);
    const projectId = z.string().min(1).max(240).optional().parse(input.projectId);
    const existingProject = sessionProjects.get(session)?.projectId;
    if (projectId && existingProject && existingProject !== projectId && controller.status().owner === session) throw new Error("computer_owner_conflict");
    const binding = projectId ? { projectId } : undefined;
    if (binding) sessionProjects.set(session, binding);
    const args = { ...input }; delete args.session; delete args.projectId;
    try {
      if (method === "computer_launch") return await controller.launch(session, z.object({ bundleId: z.string().min(1).max(256) }).strict().parse(args).bundleId, signal);
      if (method === "computer_list") { const parsed = computerListSchema.parse(args); return await controller.list(session, parsed.pid, signal, parsed.days); }
      if (method === "computer_observe") return await controller.observe(session, windowObserveSchema.parse(args), signal);
      if (method === "computer_action") return await controller.act(session, computerActionSchema.parse(args), signal);
      if (method === "computer_sequence") return await controller.sequence(session, computerSequenceSchema.parse(args), signal);
      if (method === "computer_mirror") return await controller.mirror(session, computerMirrorSchema.parse(args), signal);
      throw new Error("Unsupported computer method");
    } finally { if (binding && controller.status().owner !== session && sessionProjects.get(session) === binding) sessionProjects.delete(session); }
  });
  const screenWindow = (): AgentWindow | undefined => {
    if (closed || !agentWindow || controller.status().state === "disabled" || Date.now() - agentWindow.at > 600_000) return undefined;
    return agentWindow;
  };
  // 手机在看或控制时显示器不休眠，否则画面会变黑、操作也落不到屏幕上。
  let awake: number | undefined;
  const keepAwake = (on: boolean): void => {
    if (on && awake === undefined) awake = powerSaveBlocker.start("prevent-display-sleep");
    if (!on && awake !== undefined) { powerSaveBlocker.stop(awake); awake = undefined; }
  };
  const remoteScreen = createDesktopRemoteScreenHost(driver, screenWindow, keepAwake);
  return { controller, remoteScreen, screenWindow, close: async () => {
    closed = true; keepAwake(false); nativeSourceEpoch++; clearInterval(sourceTimer); for (const timer of pendingSources.values()) clearTimeout(timer); pendingSources.clear(); browser.attachPreviewActivity(undefined); sources.clear(); dismissed.clear(); sessionProjects.clear();
    const cleanup: Promise<unknown>[] = [controller.disable()];
    try { preview.close(); } catch (error) { cleanup.push(Promise.reject(error)); }
    guide.close();
    cleanup.push(driver.dispose(), ...[...probes].map(probe => probe.dispose()), ...intentWrites);
    const results = await Promise.allSettled(cleanup);
    for (const channel of Object.values(computerIpc)) ipc.removeHandler(channel);
    auditStore.close();
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Computer use cleanup failed");
  } };
}
