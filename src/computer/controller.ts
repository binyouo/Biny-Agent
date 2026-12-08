import { ComputerAuditStore } from "./auditStore.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { computerSequenceSchema, windowTargetSchema, type ComputerSequence } from "./protocol.js";
import { ToolOutcomeUnknownError } from "../tools/types.js";
import { computerActionSchema, computerImageSchema, computerMirrorSchema, windowObserveSchema, type ComputerMirrorRequest, type ComputerAction, type ComputerAuditEntry, type ComputerImage, type ComputerPreview, type ComputerStatus, type WindowObserve, type WindowTarget } from "./protocol.js";

export interface DriverReply { data: Record<string, unknown>; images: ComputerImage[]; errorCode?: string }
export interface ComputerDriver {
  start(): Promise<void>; stop(): Promise<void>;
  launchApp?(bundleId: string, signal?: AbortSignal): Promise<DriverReply>;
  list(session: string, pid: number | undefined, signal: AbortSignal, days?: number): Promise<DriverReply>;
  observe(session: string, target: WindowObserve, signal: AbortSignal): Promise<DriverReply>;
  act(session: string, action: ComputerAction, signal: AbortSignal): Promise<DriverReply>;
  mirror?(operation: ComputerMirrorRequest["operation"], args: Record<string, unknown>): Promise<DriverReply>;
}
const captureSchema = z.object({ pid: z.number().int(), window_id: z.number().int().safe(), capture_id: z.string().min(1), screenshot_width: z.number().int().positive(), screenshot_height: z.number().int().positive(), screenshot_frame_valid: z.literal(true), elements: z.array(z.object({ element_token: z.string().optional() }).passthrough()).optional() }).passthrough();
interface Capture { id: string; target: WindowTarget; observation: WindowObserve; at: number; width: number; height: number; tokens: Set<string>; appId?: string }
interface ControllerOptions {
  enabled?: boolean;
  previewEnabled?: boolean;
  actionLogging?: boolean;
  auditStore?: ComputerAuditStore;
  now?: () => number;
  preview?: (frame: ComputerPreview | undefined) => void;
  refreshPreview?: (target: WindowTarget | undefined, signal: AbortSignal, launched?: { pid: number; bundleId: string }) => Promise<ComputerPreview | undefined>;
  authorize?: (session: string, target: WindowTarget, signal: AbortSignal) => Promise<string>;
  authorizeLaunch?: (bundleId: string, signal: AbortSignal) => Promise<void>;
  setPreviewVisible?: (visible: boolean, completing?: boolean) => void;
  allowAutomaticPreview?: (session?: string) => boolean;
  previewIdleMs?: number;
  externalMirrors?: boolean;
  onMirrorChange?: (windowId: string, requestId?: string, closedByRequest?: boolean) => void;
  onPreviewError?: (error: string) => void;
}
export class ComputerUseController {
  private snapshot: ComputerStatus = { state: "disabled", preview: false, lastOutcome: "not-dispatched" };
  private capture?: Capture;
  private generation = 0;
  private active?: AbortController;
  private tail: Promise<void> = Promise.resolve();
  private started = false;
  private starting?: { promise: Promise<void>; generation: number; signal: AbortSignal };
  private readonly journal: ComputerAuditStore;
  private mirrors = new Map<string, string>();
  private mirrorGeneration = 0;
  private framePump?: ReturnType<typeof setInterval>;
  private previewRefresh?: AbortController;
  private previewRevision = 0;
  private launchPreview?: { pid: number; bundleId: string };
  private lastInputAt?: number;
  private readonly frameIntervalMs = 1000 / 3;
  private previewShown = false;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private readonly previewIdleMs: number;
  constructor(private readonly driver: ComputerDriver, private readonly options: ControllerOptions = {}) {
    this.journal = options.auditStore ?? new ComputerAuditStore();
    this.snapshot.preview = options.previewEnabled ?? true;
    this.snapshot.actionLogging = options.actionLogging ?? true;
    this.previewIdleMs = options.previewIdleMs ?? 90_000;
    if (options.enabled) this.snapshot.state = "ready";
  }
  status(): ComputerStatus { return { ...this.snapshot }; }
  audit(): ComputerAuditEntry[] { return this.journal.recent(); }
  setLogging(enabled: boolean): void { this.snapshot.actionLogging = enabled; }
  private record(action: ComputerAction, at: number, outcome: ComputerStatus["lastOutcome"], detail: { bundleId?: string; errorCode?: string } = {}): void {
    if (!this.snapshot.actionLogging) return;
    try { this.journal.append({
      at, action: action.action, target: { pid: action.pid, windowId: action.windowId },
      outcome, durationMs: Math.max(0, this.now() - at), bundleId: detail.bundleId, errorCode: detail.errorCode, args: actionArgs(action)
    }); } catch { this.snapshot.diagnostic = "computer_audit_write_failed"; }

  }
  async enable(): Promise<void> {
    if (this.snapshot.state !== "disabled") return;
    this.generation++;
    this.snapshot = { ...this.snapshot, state: "ready", diagnostic: undefined, lastOutcome: "not-dispatched" };
  }
  private async ensureStarted(signal: AbortSignal, generation: number): Promise<void> {
    signal.throwIfAborted();
    if (this.started) return;
    const previous = this.starting;
    if (previous && (previous.generation !== generation || previous.signal.aborted)) {
      await this.waitForStartup(previous.promise.catch(() => undefined), signal);
      signal.throwIfAborted();
      if (generation !== this.generation) throw new Error("computer_start_cancelled");
      return await this.ensureStarted(signal, generation);
    }
    if (!this.starting) {
      const promise = this.driver.start().then(async () => {
        if (signal.aborted || generation !== this.generation) {
          await this.driver.stop();
          throw new Error("computer_start_cancelled");
        }
        this.started = true;
        this.snapshot.diagnostic = undefined;
      }).catch((error: unknown) => {
        if (!signal.aborted && generation === this.generation) this.snapshot.diagnostic = error instanceof Error ? error.message : String(error);
        throw error;
      }).finally(() => { if (this.starting?.promise === promise) this.starting = undefined; });
      this.starting = { promise, generation, signal };
    }
    await this.waitForStartup(this.starting.promise, signal);
  }
  private async waitForStartup(startup: Promise<void>, signal: AbortSignal): Promise<void> {
    let abort: (() => void) | undefined;
    try {
      await Promise.race([startup, new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason ?? new DOMException("This operation was aborted", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      })]);
    } finally { if (abort) signal.removeEventListener("abort", abort); }
  }
  async disable(): Promise<void> {
    this.invalidate(); this.started = false; this.snapshot = { ...this.snapshot, state: "disabled", owner: undefined }; this.hidePreview(); this.stopFramePump();
    await this.driver.stop();
  }
  control(control: "pause" | "resume" | "takeover"): void {
    if (this.snapshot.state === "disabled") throw new Error("computer_disabled");
    this.invalidate(); this.snapshot.state = control === "resume" ? "ready" : control === "pause" ? "paused" : "taken-over";
  }
  release(session: string): void { if (this.snapshot.owner === session) { this.invalidate(); this.snapshot.owner = undefined; } }
  authorizationChanged(): Promise<unknown[]> { return this.invalidate(); }
  currentCapture(): { target: WindowTarget } | undefined { return this.capture; }
  setPreview(enabled: boolean): void {
    this.snapshot.preview = enabled;
    if (!enabled) {
      this.mirrorGeneration++;
      void this.closeMirrors();
    }
    if (enabled) this.showPreview(); else this.hidePreview();
  }
  dismissPreview(completing = false): void { this.hidePreview(completing); }
  noteActivity(): void {
    if (!this.snapshot.preview || this.options.allowAutomaticPreview?.(this.snapshot.owner) === false) return;
    this.showPreview();
  }
  private showPreview(): void {
    this.previewShown = true;
    this.options.setPreviewVisible?.(true);
    this.startFramePump();
    this.armPreviewIdle();
  }
  private hidePreview(completing = false): void {
    const wasShown = this.previewShown;
    this.previewShown = false;
    this.launchPreview = undefined;
    this.clearPreviewIdle();
    this.stopFramePump();
    if (wasShown) this.options.setPreviewVisible?.(false, completing);
    this.options.preview?.(undefined);
  }
  private armPreviewIdle(): void {
    this.clearPreviewIdle();
    this.previewTimer = setTimeout(() => { this.hidePreview(true); }, this.previewIdleMs);
    if (typeof this.previewTimer === "object" && "unref" in this.previewTimer) this.previewTimer.unref();
  }
  private clearPreviewIdle(): void {
    if (!this.previewTimer) return;
    clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
  }
  private startFramePump(): void {
    if (this.framePump || !this.options.refreshPreview) return;
    this.framePump = setInterval(() => {
      if (!this.snapshot.preview || !this.previewShown || this.previewRefresh || this.active) return;
      if (["paused", "taken-over", "unknown"].includes(this.snapshot.state)) return;
      if (this.lastInputAt !== undefined && this.now() - this.lastInputAt < 1_200) return;
      const controller = new AbortController();
      this.previewRefresh = controller;
      const revision = this.previewRevision, generation = this.generation, capture = this.capture, launched = this.launchPreview;
      void (async () => {
        try {
          const frame = await this.options.refreshPreview?.(capture ? { ...capture.target } : undefined, controller.signal, launched);
          if (controller.signal.aborted || revision !== this.previewRevision || generation !== this.generation || capture !== this.capture || launched !== this.launchPreview || this.active || !this.snapshot.preview || !this.previewShown) return;
          if (frame) this.options.preview?.(frame);
        } catch (error) { if (!controller.signal.aborted && revision === this.previewRevision) this.options.onPreviewError?.(error instanceof Error ? error.message : String(error)); }
        finally { if (this.previewRefresh === controller) this.previewRefresh = undefined; }
      })();
    }, this.frameIntervalMs);
    this.framePump.unref?.();
  }
  private stopFramePump(): void {
    this.previewRevision++; this.previewRefresh?.abort();
    if (!this.framePump) return;
    clearInterval(this.framePump);
    this.framePump = undefined;
  }
  crashed(): void { this.started = false; this.snapshot.state = "disabled"; this.snapshot.owner = undefined; this.snapshot.diagnostic = "driver_exited"; this.snapshot.lastOutcome = "unknown"; this.invalidate(); }
  private invalidate(): Promise<unknown[]> {
    this.generation++; this.capture = undefined; this.launchPreview = undefined; this.active?.abort(); this.previewRefresh?.abort(); this.options.preview?.(undefined);
    return this.closeMirrors();
  }
  private async closeMirrors(): Promise<unknown[]> {
    const pending = [...this.mirrors];
    this.mirrors.clear();
    const results = await Promise.allSettled(pending.map(async ([windowId, requestId]) => {
      this.options.onMirrorChange?.(windowId);
      const reply = await this.driver.mirror?.("close", { window_id: Number(windowId), request_id: requestId });
      if (reply?.errorCode) throw new Error(reply.errorCode);
    }));
    const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) this.snapshot.diagnostic = "computer_mirror_cleanup_failed";
    return failures;
  }
  private now(): number { return (this.options.now ?? Date.now)(); }
  private enqueue<T>(session: string, signal: AbortSignal | undefined, operation: (signal: AbortSignal, generation: number) => Promise<T>, allowUnknown = false): Promise<T> {
    const generation = this.generation;
    const run = this.tail.then(async () => {
      signal?.throwIfAborted();
      if (generation !== this.generation) throw new Error("computer_queue_invalidated");
      if (this.snapshot.state !== "ready" && !(allowUnknown && this.snapshot.state === "unknown")) throw new Error(`computer_${this.snapshot.state}`);
      if (this.snapshot.owner && this.snapshot.owner !== session) throw new Error("computer_owner_conflict");
      this.snapshot.owner = session;
      const controller = new AbortController(); this.active = controller;
      const abort = (): void => controller.abort(); signal?.addEventListener("abort", abort, { once: true });
      try {
        await this.ensureStarted(controller.signal, generation);
        controller.signal.throwIfAborted();
        if (generation !== this.generation || (this.snapshot.state !== "ready" && !(allowUnknown && this.snapshot.state === "unknown"))) throw new Error("computer_start_cancelled");
        return await operation(controller.signal, generation);
      }
      finally { signal?.removeEventListener("abort", abort); if (this.active === controller) this.active = undefined; }
    });
    this.tail = run.then(() => undefined, () => undefined); return run;
  }
  launch(session: string, bundleId: string, signal?: AbortSignal): Promise<DriverReply> {
    bundleId = z.string().min(1).max(256).parse(bundleId);
    return this.enqueue(session, signal, async (s, generation) => {
      if (!this.driver.launchApp || !this.options.authorizeLaunch) throw new Error("computer_launch_unavailable");
      await this.options.authorizeLaunch(bundleId, s);
      s.throwIfAborted();
      if (generation !== this.generation) throw new Error("computer_authorization_invalidated");
      this.capture = undefined; this.launchPreview = undefined; this.previewRefresh?.abort(); this.options.preview?.(undefined);
      this.lastInputAt = this.now();
      this.noteActivity();
      const revision = this.previewRevision;
      try {
        const reply = await this.driver.launchApp(bundleId, s);
        const pid = windowTargetSchema.shape.pid.safeParse(reply.data.pid);
        if (!reply.errorCode && !pid.success) throw new Error("computer_launch_pid_unconfirmed");
        if (pid.success && !reply.errorCode && !s.aborted && generation === this.generation && revision === this.previewRevision && this.previewShown) this.launchPreview = { pid: pid.data, bundleId };
        return reply;
      }
      catch { throw new ToolOutcomeUnknownError("interrupted", "应用启动结果未知，请先查询是否已运行，不要重复启动。"); }
    });
  }
  list(session: string, pid?: number, signal?: AbortSignal, days?: number): Promise<DriverReply> { return this.enqueue(session, signal, s => this.driver.list(session, pid, s, days), true); }
  mirror(session: string, input: ComputerMirrorRequest, signal?: AbortSignal): Promise<DriverReply> {
    const request = computerMirrorSchema.parse(input);
    const mirrorGeneration = this.mirrorGeneration;
    return this.enqueue(session, signal, async (s, generation) => {
      const mirror = this.driver.mirror?.bind(this.driver);
      if (!mirror) throw new Error("computer_mirrors_unavailable");
      if (request.operation === "list") return await mirror("list", {});
      if (request.operation === "close") {
        const ids = request.all ? [...this.mirrors.keys()] : [request.windowId!];
        let closed = 0;
        for (const windowId of ids) {
          const requestId = this.mirrors.get(windowId);
          if (!requestId) continue;
          const reply = await mirror("close", { window_id: Number(windowId), request_id: requestId });
          closed += Number(reply.data.closed ?? 0); this.mirrors.delete(windowId); this.options.onMirrorChange?.(windowId, undefined, true);
        }
        return { data: { closed }, images: [] };
      }
      if (!this.snapshot.preview) throw new Error("computer_preview_disabled");
      if (mirrorGeneration !== this.mirrorGeneration) throw new Error("computer_mirror_invalidated");
      const target = { pid: request.pid!, windowId: request.windowId! };
      await this.options.authorize?.(session, target, s);
      s.throwIfAborted();
      if (generation !== this.generation) throw new Error("computer_authorization_invalidated");
      if (mirrorGeneration !== this.mirrorGeneration) throw new Error("computer_mirror_invalidated");
      const requestId = this.mirrors.get(target.windowId) ?? randomUUID();
      this.mirrors.set(target.windowId, requestId);
      try {
        const reply = await mirror("open", { pid: target.pid, window_id: Number(target.windowId), on_minimize: request.onMinimize, request_id: requestId, external: this.options.externalMirrors });
        if (s.aborted || generation !== this.generation || mirrorGeneration !== this.mirrorGeneration) {
          await mirror("close", { window_id: Number(target.windowId), request_id: requestId });
          throw new Error("computer_mirror_invalidated");
        }
        this.options.onMirrorChange?.(target.windowId, requestId);
        return reply;
      } catch (error) {
        if (this.mirrors.get(target.windowId) === requestId) this.mirrors.delete(target.windowId);
        try { await mirror("close", { window_id: Number(target.windowId), request_id: requestId }); }
        catch { this.snapshot.diagnostic = "computer_mirror_cleanup_failed"; }
        throw error;
      }
    });
  }
  observe(session: string, target: WindowObserve, signal?: AbortSignal): Promise<DriverReply> {
    target = windowObserveSchema.parse(target);
    const { waitFor, ...observation } = target;
    return this.enqueue(session, signal, async (s, generation) => {
      if (!waitFor) return this.captureWindow(session, observation, s, generation);
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), waitFor.timeoutMs);
      const waiting = AbortSignal.any([s, deadline.signal]);
      let attempts = 0;
      try {
        while (true) {
          waiting.throwIfAborted();
          const reply = await this.captureWindow(session, { ...observation, interactiveOnly: observation.interactiveOnly ?? false }, waiting, generation);
          attempts++;
          if (reply.errorCode) return reply;
          const elements = reply.data.elements as Record<string, unknown>[] | undefined;
          const matched = elements?.some(element => [element.title, element.description, element.value, element.role_description].some(value => typeof value === "string" && value.includes(waitFor.text))) ?? false;
          if (matched) return { ...reply, data: { ...reply.data, wait: { matched: true, attempts } } };
          await delay(250, undefined, { signal: waiting });
        }
      } catch (error) {
        this.capture = undefined;
        if (s.aborted || !deadline.signal.aborted) throw error;
      } finally { clearTimeout(timer); }
      return { data: { wait: { matched: false, attempts, reason: "timeout" }, observationRequired: true }, images: [] };
    }, true);
  }
  private async captureWindow(session: string, observation: WindowObserve, signal: AbortSignal, generation: number): Promise<DriverReply> {
    const target = { pid: observation.pid, windowId: observation.windowId };
    this.capture = undefined; this.launchPreview = undefined; this.previewRefresh?.abort();
    const appId = await this.options.authorize?.(session, target, signal);
    signal.throwIfAborted(); if (generation !== this.generation) throw new Error("computer_authorization_invalidated");
    const reply = await this.driver.observe(session, observation, signal);
    signal.throwIfAborted(); if (generation !== this.generation) throw new Error("computer_observation_invalidated");
    if (reply.errorCode) return reply;
    if (reply.images.length === 0 && typeof reply.data.screenshot_error === "string") throw new Error(`computer_observation_image_unavailable: ${reply.data.screenshot_error}`);
    const data = captureSchema.parse(reply.data);
    if (data.pid !== target.pid || String(data.window_id) !== target.windowId) throw new Error("capture_target_mismatch");
    const images = reply.images.map(image => computerImageSchema.parse(image));
    if (images.length !== 1) throw new Error("computer_observation_requires_one_image");
    const at = this.now();
    if (this.snapshot.state === "unknown") { this.snapshot.state = "ready"; this.snapshot.diagnostic = undefined; }
    this.capture = { id: data.capture_id, target, observation: { ...observation }, appId, at, width: data.screenshot_width, height: data.screenshot_height, tokens: new Set(data.elements?.flatMap(element => element.element_token ? [element.element_token] : []) ?? []) };
    if (this.snapshot.preview) this.options.preview?.({ image: images[0]!, target, capturedAt: at });
    return { ...reply, images };
  }
  act(session: string, input: ComputerAction, signal?: AbortSignal): Promise<DriverReply> {
    const action = computerActionSchema.parse(input);
    return this.enqueue(session, signal, (s, generation) => this.performAction(session, action, s, generation));
  }
  sequence(session: string, input: ComputerSequence, signal?: AbortSignal): Promise<DriverReply> {
    const sequence = computerSequenceSchema.parse(input);
    return this.enqueue(session, signal, async (s, generation) => {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), 15_000);
      const running = AbortSignal.any([s, deadline.signal]);
      const steps: Record<string, unknown>[] = [];
      let reply: DriverReply = { data: {}, images: [] };
      let completedCount = 0;
      const finalContent = this.capture?.observation.content ?? "full";
      try {
        for (const [index, step] of sequence.actions.entries()) {
          running.throwIfAborted();
          reply = await this.performAction(session, computerActionSchema.parse({ ...step, pid: sequence.pid, windowId: sequence.windowId }), running, generation, index === sequence.actions.length - 1 ? finalContent : "image");
          steps.push({ index, action: step.action, status: reply.data.status, receipt: reply.data.action });
          const receipt = reply.data.action as Record<string, unknown> | undefined;
          const partial = receipt?.outcome === "partial";
          if (!reply.errorCode && reply.data.status !== "refused" && !partial) completedCount++;
          if (partial) return { ...reply, data: { ...reply.data, steps, completedCount, stoppedAt: index, stopReason: "partial_action", doNotRepeat: true } };
          if (reply.errorCode || reply.data.observationRequired || running.aborted || generation !== this.generation) return { ...reply, data: { ...reply.data, steps, completedCount, stoppedAt: index, doNotRepeat: true } };
        }
        return { ...reply, data: { ...reply.data, steps, completedCount, verificationRequired: true, doNotRepeat: true } };
      } catch (error) {
        if (error instanceof ToolOutcomeUnknownError) throw new ToolOutcomeUnknownError(error.reason, `连续动作已收到 ${completedCount} 步回执；第 ${steps.length + 1} 步执行情况未知，禁止重放。${error.message}`);
        this.capture = undefined;
        return { data: { steps, completedCount, stoppedAt: steps.length, observationRequired: true, doNotRepeat: true }, images: [], errorCode: error instanceof Error ? error.message : String(error) };
      } finally { clearTimeout(timer); }
    });
  }
  private async performAction(session: string, action: ComputerAction, s: AbortSignal, generation: number, content?: WindowObserve["content"]): Promise<DriverReply> {
    const capture = this.capture;
    // 坐标与控件引用按该窗口最近一次观察换算；观察可重复使用，直到被新观察替换或授权变化使其失效。
    if (!capture || capture.target.pid !== action.pid || capture.target.windowId !== action.windowId) throw new Error("capture_target_mismatch_or_missing");
    if (action.coordinateSpace !== "screen" && [[action.x, action.y], [action.x1, action.y1], [action.x2, action.y2]].some(([x, y]) => x !== undefined && (x < 0 || y === undefined || y < 0 || x >= capture.width || y >= capture.height))) throw new Error("capture_coordinates_out_of_bounds");
    if (action.elementToken && !capture.tokens.has(action.elementToken)) throw new Error("element_token_not_in_observation");
    const appId = await this.options.authorize?.(session, capture.target, s);
    if (appId !== capture.appId) { this.capture = undefined; throw new Error("capture_app_identity_changed: observe again"); }
    s.throwIfAborted();
    if (generation !== this.generation) throw new Error("computer_authorization_invalidated");
    this.previewRefresh?.abort(); this.snapshot.lastOutcome = "not-dispatched";
    let result: DriverReply;
    const at = this.now();
    this.lastInputAt = at;
    try {
      result = await this.driver.act(session, action, s);
    } catch (error) {
      this.record(action, at, "unknown", { bundleId: capture.appId, errorCode: error instanceof Error ? error.message : String(error) });
      // 结果未知不作废观察，也不锁定后续输入；是否重放由调用方按回执中的未知结果决定。
      if (generation === this.generation) this.snapshot.lastOutcome = "unknown";
      throw new ToolOutcomeUnknownError("interrupted", `computer action outcome unknown: ${error instanceof Error ? error.message : String(error)}`);
    }
    const effect = result.data.effect;
    const status = result.errorCode || effect === "refused" ? "refused" : effect === "confirmed" ? "completed" : "unverified";
    const failureCode = result.errorCode ?? (typeof result.data.code === "string" ? result.data.code : undefined);
    this.record(action, at, status, { bundleId: capture.appId, errorCode: failureCode });
    if (s.aborted || generation !== this.generation) return this.verificationUnavailable(result, status, "computer_verification_interrupted", generation);
    if (status !== "refused") this.noteActivity();
    this.snapshot.lastOutcome = status;
    if (status === "refused") return { ...result, data: { ...result.data, status } };
    try {
      const observation = await this.captureWindow(session, content ? { ...capture.observation, content } : capture.observation, s, generation);
      if (observation.errorCode) return this.verificationUnavailable(result, status, observation.errorCode, generation);
      return { data: { ...observation.data, status, action: result.data, verificationRequired: true, observationRequired: false, observation: { available: true }, doNotRepeat: true }, images: observation.images };
    } catch (error) {
      return this.verificationUnavailable(result, status, `computer_verification_interrupted: ${error instanceof Error ? error.message : String(error)}`, generation);
    }
  }
  private verificationUnavailable(result: DriverReply, status: ComputerStatus["lastOutcome"], reason: string, generation: number): DriverReply {
    if (generation === this.generation) { this.invalidate(); this.snapshot.state = "unknown"; this.snapshot.lastOutcome = status; this.snapshot.diagnostic = `Input ${status}; observation unavailable: ${reason}. Do not repeat the input.`; }
    return { data: { status, action: result.data, verificationRequired: status !== "refused", observation: { available: false, reason }, observationRequired: true, workflowInterrupted: true, doNotRepeat: true }, images: [], errorCode: status === "refused" ? result.errorCode : undefined };
  }
}
/** 审计只记录动作本身的参数；目标窗口另存，观察凭据不属于动作内容。 */
function actionArgs(action: ComputerAction): Record<string, unknown> {
  const { action: _action, pid: _pid, windowId: _windowId, captureId: _captureId, ...args } = action;
  return args;
}
