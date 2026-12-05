import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, desktopCapturer, screen, session } from "electron";
import type { RemoteRtcHost, RemoteRtcSignal, RemoteScreenQuality } from "../../../remote/screen.js";
import type { AgentWindow } from "./remoteScreenHost.js";

export type RemoteIceServer = { urls: string | string[]; username?: string; credential?: string };

const qualities: Record<RemoteScreenQuality, { maxWidth: number; fps: number; maxBitrate: number }> = {
  low: { maxWidth: 1280, fps: 15, maxBitrate: 1_500_000 },
  balanced: { maxWidth: 1920, fps: 30, maxBitrate: 4_000_000 },
  high: { maxWidth: 2560, fps: 30, maxBitrate: 12_000_000 }
};
const connectTimeoutMs = 20_000;
const pollMs = 1000;

const page = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<script>
window.binyRtc = (() => {
  let pc, stream, state = "new", error;
  const early = [];
  async function capture(config) {
    const video = { frameRate: { max: config.fps }, width: { max: config.maxWidth } };
    if (!config.audio) return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
    // 电脑声音取不到（系统版本或授权）时只传画面。
    try { return await navigator.mediaDevices.getDisplayMedia({ video, audio: true }); }
    catch { return navigator.mediaDevices.getDisplayMedia({ video, audio: false }); }
  }
  async function start(config) {
    stream = await capture(config);
    pc = new RTCPeerConnection({ iceServers: config.iceServers });
    for (const track of stream.getTracks()) {
      if (track.kind === "video") track.contentHint = "detail";
      track.onended = () => { state = "closed"; error = "电脑上的画面采集已停止。"; };
      pc.addTrack(track, stream);
    }
    pc.onconnectionstatechange = () => { state = pc.connectionState; };
    const sender = pc.getSenders().find(item => item.track && item.track.kind === "video");
    if (sender) {
      const parameters = sender.getParameters();
      parameters.encodings = [{ ...(parameters.encodings && parameters.encodings[0]), maxBitrate: config.maxBitrate, maxFramerate: config.fps }];
      parameters.degradationPreference = "maintain-resolution";
      await sender.setParameters(parameters).catch(() => undefined);
    }
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise(resolve => {
      if (pc.iceGatheringState === "complete") return resolve();
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
      setTimeout(resolve, 3000);
    });
    return { sdp: pc.localDescription.sdp, audio: stream.getAudioTracks().length > 0 };
  }
  async function answer(sdp) {
    await pc.setRemoteDescription({ type: "answer", sdp });
    for (const candidate of early.splice(0)) await pc.addIceCandidate(candidate).catch(() => undefined);
  }
  async function ice(candidate) {
    if (!pc || !pc.remoteDescription) { early.push(candidate); return; }
    await pc.addIceCandidate(candidate).catch(() => undefined);
  }
  function status() { return { state, error }; }
  function stop() { if (stream) stream.getTracks().forEach(track => track.stop()); if (pc) pc.close(); state = "closed"; }
  return { start, answer, ice, status, stop };
})();
</script>`;

export function createElectronRemoteRtcHost(options: { agentWindow(): AgentWindow | undefined; iceServers(): Promise<RemoteIceServer[]> }): RemoteRtcHost {
  return {
    async open(request, signal) {
      const directory = await mkdtemp(path.join(tmpdir(), "biny-rtc-"));
      const file = path.join(directory, "index.html");
      await writeFile(file, page, { mode: 0o600 });
      const partition = `biny-remote-rtc-${randomUUID()}`;
      const capture = session.fromPartition(partition);
      capture.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "media" || permission === "display-capture"));
      capture.setDisplayMediaRequestHandler((_request, callback) => {
        void (async () => {
          const agent = request.target === "agent" ? options.agentWindow() : undefined;
          const sources = await desktopCapturer.getSources({ types: [request.target === "agent" ? "window" : "screen"], thumbnailSize: { width: 0, height: 0 } });
          const source = request.target === "agent"
            ? sources.find(item => agent?.windowId !== undefined && item.id.split(":")[1] === agent.windowId)
            : sources.find(item => item.display_id === String(screen.getPrimaryDisplay().id)) ?? sources[0];
          if (!source) { callback({}); return; }
          callback({ video: source, audio: request.audio ? "loopback" : undefined });
        })().catch(() => callback({}));
      });
      const window = new BrowserWindow({ show: false, width: 320, height: 240,
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      let closed = false;
      const timers: { poll?: ReturnType<typeof setInterval>; deadline?: ReturnType<typeof setTimeout> } = {};
      const run = async <T>(script: string, gesture = false): Promise<T> => await window.webContents.executeJavaScript(script, gesture) as T;
      const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        clearInterval(timers.poll);
        clearTimeout(timers.deadline);
        if (!window.isDestroyed()) {
          await run("binyRtc.stop()").catch(() => undefined);
          window.destroy();
        }
        await capture.clearStorageData().catch(() => undefined);
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      };
      const finish = (state: "failed" | "closed", error?: string): void => {
        if (closed) return;
        signal({ kind: "state", state, error });
        void close();
      };
      try {
        await window.loadFile(file);
        const iceServers = await options.iceServers().catch(() => []);
        const quality = qualities[request.quality];
        const offer = await run<{ sdp: string }>(`binyRtc.start(${JSON.stringify({ ...quality, audio: request.audio, iceServers })})`, true);
        signal({ kind: "offer", sdp: offer.sdp, iceServers } satisfies RemoteRtcSignal);
        signal({ kind: "state", state: "connecting" });
      } catch (error) {
        await close();
        throw new Error(error instanceof Error && error.message ? `实时画面不可用：${error.message}` : "实时画面不可用。");
      }
      let connected = false;
      timers.deadline = setTimeout(() => { if (!connected) finish("failed", "实时画面没能连通，改为逐帧画面。"); }, connectTimeoutMs);
      timers.poll = setInterval(() => {
        void run<{ state: string; error?: string }>("binyRtc.status()").then(status => {
          if (closed) return;
          if (status.state === "connected" && !connected) {
            connected = true;
            clearTimeout(timers.deadline);
            signal({ kind: "state", state: "connected" });
          } else if (status.state === "failed" || status.state === "closed") {
            finish(status.state === "closed" ? "closed" : "failed", status.error);
          }
        }, () => finish("failed"));
      }, pollMs);
      return {
        answer: async sdp => { if (!closed) await run(`binyRtc.answer(${JSON.stringify(sdp)})`); },
        ice: async candidate => { if (!closed) await run(`binyRtc.ice(${JSON.stringify(candidate)})`); },
        close
      };
    }
  };
}
