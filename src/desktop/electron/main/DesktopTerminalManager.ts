import { randomUUID } from "node:crypto";
import type { IPty } from "node-pty";
import type { DesktopTerminalEvent } from "../../protocol.js";
import { defaultShell, interactiveShellInvocation, type ShellPlan } from "../../../tools/shell/shell.js";

const maxReplayBytes = 256 * 1024;
const ptyBatchMs = 16;
const ptyFlushChars = 32 * 1024;

interface TerminalSession {
  id: string;
  projectId: string;
  slotId: string;
  pty: IPty;
  replayChunks: string[];
  replayLength: number;
  pendingData: string;
  flushTimer?: ReturnType<typeof setTimeout>;
  sequence: number;
  stopping?: boolean;
  shell: ShellPlan;
}

function appendReplay(session: TerminalSession, data: string): void {
  if (!data) return;
  session.replayChunks.push(data);
  session.replayLength += data.length;
  while (session.replayLength > maxReplayBytes && session.replayChunks.length > 1) {
    const dropped = session.replayChunks.shift()!;
    session.replayLength -= dropped.length;
  }
  if (session.replayLength > maxReplayBytes && session.replayChunks.length === 1) {
    session.replayChunks[0] = session.replayChunks[0]!.slice(-maxReplayBytes);
    session.replayLength = session.replayChunks[0]!.length;
  }
}

function readReplay(session: TerminalSession): string {
  if (session.replayChunks.length === 0) return "";
  if (session.replayChunks.length === 1) return session.replayChunks[0]!;
  const joined = session.replayChunks.join("").slice(-maxReplayBytes);
  session.replayChunks = [joined];
  session.replayLength = joined.length;
  return joined;
}

type PreviewStatus = { kind: "starting"; terminalId: string } | { kind: "running"; terminalId: string; url: string } | { kind: "failed"; error: string } | { kind: "stopped" };
interface PreviewLaunch { terminalId: string; status: "starting" | "running"; url?: string; candidate?: string; timer?: ReturnType<typeof setTimeout>; deadline: number }

export interface DesktopTerminalCreation {
  terminalId: string;
  replay: string;
  sequence: number;
}

export class DesktopTerminalManager {
  private generation = 0;
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly byProject = new Map<string, string>();
  private readonly pendingByProject = new Map<string, Promise<DesktopTerminalCreation>>();

  private readonly pendingPreviews = new Map<string, Promise<DesktopTerminalCreation>>();
  private readonly previewFailures = new Map<string, string>();
  private readonly previews = new Map<string, PreviewLaunch>();

  constructor(private readonly emit: (event: DesktopTerminalEvent) => void) {}

  async startPreview(projectId: string, cwd: string, command: string): Promise<DesktopTerminalCreation> {
    const pending = this.pendingPreviews.get(projectId);
    if (pending) return await pending;
    const start = async (): Promise<DesktopTerminalCreation> => {
      this.previewFailures.delete(projectId);
      const existing = this.list(projectId).some((entry) => entry.slotId === "preview");
      const handle = await this.create(projectId, cwd, 100, 30, "preview");
      if (!existing) {
        const launch: PreviewLaunch = { terminalId: handle.terminalId, status: "starting", deadline: Date.now() + 60_000 };
        this.previews.set(projectId, launch);
        this.schedulePreviewProbe(projectId, launch);
      }
      if (!existing) {
        const shell = this.sessions.get(handle.terminalId)!.shell;
        this.write(handle.terminalId, `${command}${shell.kind === "cmd" ? " & exit" : "; exit"}\r`);
      }
      return handle;
    };
    const operation = start(); this.pendingPreviews.set(projectId, operation);
    try { return await operation; } finally { if (this.pendingPreviews.get(projectId) === operation) this.pendingPreviews.delete(projectId); }
  }

  previewFailure(projectId: string): string | undefined { return this.previewFailures.get(projectId); }
  clearPreviewFailure(projectId: string): void { this.previewFailures.delete(projectId); }
  previewStatus(projectId: string): PreviewStatus {
    const launch = this.previews.get(projectId);
    if (launch) return launch.status === "running" && launch.url
      ? { kind: "running", terminalId: launch.terminalId, url: launch.url }
      : { kind: "starting", terminalId: launch.terminalId };
    const error = this.previewFailures.get(projectId);
    return error ? { kind: "failed", error } : { kind: "stopped" };
  }

  private schedulePreviewProbe(projectId: string, launch: PreviewLaunch): void {
    launch.timer = setTimeout(() => { void this.probePreview(projectId, launch); }, 250);
    launch.timer.unref?.();
  }

  private async probePreview(projectId: string, launch: PreviewLaunch): Promise<void> {
    if (this.previews.get(projectId) !== launch || launch.status === "running") return;
    if (Date.now() >= launch.deadline) {
      this.dispose(launch.terminalId);
      this.previewFailures.set(projectId, "开发服务器在 60 秒内未提供可访问的本地地址，请检查终端输出。");
      return;
    }
    const candidate = launch.candidate;
    if (candidate) {
      try {
        await fetch(candidate, { redirect: "manual", signal: AbortSignal.timeout(1_000) });
        if (this.previews.get(projectId) === launch && launch.candidate === candidate) {
          launch.url = candidate;
          launch.status = "running";
          return;
        }
      } catch {}
    }
    if (this.previews.get(projectId) === launch) this.schedulePreviewProbe(projectId, launch);
  }

  async create(projectId: string, cwd: string, cols: number, rows: number, slotId = "default", expectedTerminalId?: string): Promise<DesktopTerminalCreation> {
    const key = JSON.stringify([projectId, slotId]);
    const existingId = this.byProject.get(key);
    const existing = existingId ? this.sessions.get(existingId) : undefined;
    if (expectedTerminalId !== undefined && existing?.id !== expectedTerminalId) throw new Error("终端进程已退出。");
    if (existing) {
      this.flushPendingOutput(existing);
      existing.pty.resize(sanitizeSize(cols, 80), sanitizeSize(rows, 24));
      return { terminalId: existing.id, replay: readReplay(existing), sequence: existing.sequence };
    }
    const pending = this.pendingByProject.get(key);
    if (pending) return await pending;
    const creation = this.spawnSession(projectId, cwd, cols, rows, slotId);
    this.pendingByProject.set(key, creation);
    try {
      return await creation;
    } finally {
      if (this.pendingByProject.get(key) === creation) this.pendingByProject.delete(key);
    }
  }

  list(projectId: string): { terminalId: string; slotId: string }[] {
    return [...this.sessions.values()].filter((session) => session.projectId === projectId)
      .map((session) => ({ terminalId: session.id, slotId: session.slotId }));
  }

  private async spawnSession(projectId: string, cwd: string, cols: number, rows: number, slotId: string): Promise<DesktopTerminalCreation> {
    const generation = this.generation;
    const { spawn } = await import("node-pty");
    if (generation !== this.generation) throw new Error("终端创建已取消：窗口正在关闭。");
    const shell = defaultShell();
    const invocation = interactiveShellInvocation(shell);
    const pty = spawn(invocation.executable, invocation.args, {
      name: "xterm-256color",
      cwd,
      cols: sanitizeSize(cols, 80),
      rows: sanitizeSize(rows, 24),
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" }
    });
    if (generation !== this.generation) { pty.kill(); throw new Error("终端创建已取消：窗口正在关闭。"); }
    const key = JSON.stringify([projectId, slotId]);
    const session: TerminalSession = { id: randomUUID(), projectId, slotId, pty, replayChunks: [], replayLength: 0, pendingData: "", sequence: 0, shell };
    this.sessions.set(session.id, session);
    this.byProject.set(key, session.id);
    pty.onData((data) => {
      appendReplay(session, data);
      if (slotId === "preview") {
        const launch = this.previews.get(projectId);
        if (launch?.terminalId === session.id && launch.status === "starting") {
          const clean = readReplay(session).slice(-8_000).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "");
          const matches = clean.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{2,5})?(?:\/[^\s]*)?/giu);
          const match = [...matches].at(-1);
          if (match) {
            try {
              const url = new URL(match[0]);
              if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
              launch.candidate = url.href;
            } catch {}
          }
        }
      }
      session.pendingData += data;
      if (session.pendingData.length >= ptyFlushChars) {
        this.flushPendingOutput(session);
      } else if (!session.flushTimer) {
        session.flushTimer = setTimeout(() => this.flushPendingOutput(session), ptyBatchMs);
        session.flushTimer.unref?.();
      }
    });
    pty.onExit(({ exitCode }) => {
      this.flushPendingOutput(session);
      const launchAtExit = slotId === "preview" ? this.previews.get(projectId) : undefined;
      if (slotId === "preview") {
        const launch = this.previews.get(projectId);
        if (launch?.terminalId === session.id) { if (launch.timer) clearTimeout(launch.timer); this.previews.delete(projectId); }
      }
      if (slotId === "preview" && !session.stopping && (exitCode !== 0 || launchAtExit?.status === "starting")) {
        const output = readReplay(session).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").trim().slice(-2_000);
        this.previewFailures.set(projectId, output || `开发服务器在就绪前退出，代码 ${exitCode}。`);
      }
      this.sessions.delete(session.id);
      if (this.byProject.get(key) === session.id) this.byProject.delete(key);
      this.emit({ terminalId: session.id, type: "exit", exitCode, sequence: ++session.sequence });
    });
    return { terminalId: session.id, replay: "", sequence: 0 };
  }

  private flushPendingOutput(session: TerminalSession): void {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = undefined;
    }
    if (!session.pendingData) return;
    const data = session.pendingData;
    session.pendingData = "";
    this.emit({ terminalId: session.id, type: "data", data, sequence: ++session.sequence });
  }

  write(terminalId: string, data: string): void {
    this.sessions.get(terminalId)?.pty.write(data);
  }

  read(terminalId: string): DesktopTerminalCreation {
    const session = this.sessions.get(terminalId);
    if (!session) throw new Error("Terminal is no longer running.");
    this.flushPendingOutput(session);
    return { terminalId, replay: readReplay(session), sequence: session.sequence };
  }

  resize(terminalId: string, cols: number, rows: number): void {
    this.sessions.get(terminalId)?.pty.resize(sanitizeSize(cols, 80), sanitizeSize(rows, 24));
  }

  dispose(terminalId: string): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    session.stopping = true;
    if (session.flushTimer) { clearTimeout(session.flushTimer); session.flushTimer = undefined; }
    session.pendingData = "";
    if (session.slotId === "preview") {
      this.previewFailures.delete(session.projectId);
      const launch = this.previews.get(session.projectId);
      if (launch?.terminalId === terminalId) { if (launch.timer) clearTimeout(launch.timer); this.previews.delete(session.projectId); }
    }
    this.sessions.delete(terminalId);
    const key = JSON.stringify([session.projectId, session.slotId]);
    if (this.byProject.get(key) === terminalId) this.byProject.delete(key);
    session.pty.kill();
  }

  disposeAll(): void {
    this.generation++;
    for (const session of this.sessions.values()) {
      session.stopping = true;
      if (session.flushTimer) { clearTimeout(session.flushTimer); session.flushTimer = undefined; }
      session.pendingData = "";
      session.pty.kill();
    }
    this.sessions.clear();
    this.byProject.clear();
    this.previewFailures.clear();
    for (const launch of this.previews.values()) if (launch.timer) clearTimeout(launch.timer);
    this.previews.clear();
  }
}

function sanitizeSize(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 2 && value <= 1_000 ? Math.floor(value) : fallback;
}
