import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, desktopCapturer, screen, session } from "electron";
import { createRtcInputReader, liveEncoding, type RemoteLiveEncoding, type RemoteRtcHost, type RemoteRtcSignal, type RemoteRtcStats, type RemoteScreenQuality, type RemoteScreenView } from "../../../remote/screen.js";
import type { AgentWindow } from "./remoteScreenHost.js";

export type RemoteIceServer = { urls: string | string[]; username?: string; credential?: string };

/** 发出 offer 后这么久还没连通就放弃，手机继续看截图帧。 */
const connectTimeoutMs = 20_000;
const pollMs = 1000;

/**
 * 隐藏页面里的采集与编码：getDisplayMedia 取画面（可选电脑声音），RTCPeerConnection 发给手机。
 * 候选地址收集完（或 3 秒）再给出 offer，主进程不用逐条转发；手机的候选地址可以随后补充。
 *
 * 清晰度相关的几处处理：
 * - 编码优先 H.264，其中 High 先于 Main 先于 Baseline：同样的码率下文字更清楚，手机用硬件解码。
 *   Chromium 给的 High 是 profile-level-id 64001f，手机的硬件解码只声明 Constrained High（640c1f），
 *   两边不认作同一档会一路退到 Baseline；offer 里改写成 640c1f 给手机，应答再改回 64001f。
 * - 应答里加 x-google-start/min/max-bitrate：码率估计默认从约 300 kbit/s 起步、要十几秒才爬上来，
 *   静止的桌面会一直停在那一帧模糊的关键帧上。
 * - 码率估计涨到上一关键帧时的 1.8 倍以上，就微调一次码率上限让编码器重出关键帧（间隔至少 2.5 秒，每路最多 5 次）。
 * - 电脑声音按音乐而不是通话编码：Opus 立体声、128 kbit/s。
 *
 * 手机的操作经两条数据通道送回：input 有序可靠，motion 只放光标移动、不排序不重传（协商好的固定 id 100）。
 */
const page = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<script>
window.binyRtc = (() => {
  const HIGH = "64001f", CONSTRAINED_HIGH = "640c1f", OPUS_BITRATE = 128000;
  let pc, stream, sender, state = "new", error, bitrate, previous, startedAt;
  const key = { rate: 0, at: 0, count: 0, nudge: false };
  const early = [];
  function box(config) { return { width: { max: config.edge }, height: { max: config.edge }, frameRate: { max: config.fps } }; }
  async function capture(config) {
    const video = box(config);
    if (!config.audio) return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
    // 电脑声音取不到（系统版本或授权）时只传画面。
    try { return await navigator.mediaDevices.getDisplayMedia({ video, audio: true }); }
    catch { return navigator.mediaDevices.getDisplayMedia({ video, audio: false }); }
  }
  function rank(codec) {
    const fmtp = String(codec.sdpFmtpLine || "").toLowerCase();
    const profile = (/profile-level-id=([0-9a-f]{6})/.exec(fmtp) || [, "42"])[1].slice(0, 2);
    return (profile === "64" ? 0 : profile === "4d" ? 1 : 2) * 2 + (/packetization-mode=1/.test(fmtp) ? 0 : 1);
  }
  function swapProfile(sdp, from, to) {
    return sdp.replace(new RegExp("(a=fmtp:[0-9]+ [^\\\\r\\\\n]*profile-level-id=)" + from, "g"), "$1" + to);
  }
  // 给应答里所有视频编码加上码率参数，给 Opus 加上立体声与码率。
  function mungeAnswer(sdp) {
    const lines = sdp.split("\\r\\n");
    const video = new Set(), withFmtp = new Set();
    let opus = null;
    for (const line of lines) {
      const rtpmap = /^a=rtpmap:(\\d+) (H264|H265|VP9|VP8|AV1)\\//i.exec(line);
      if (rtpmap) video.add(rtpmap[1]);
      const audio = /^a=rtpmap:(\\d+) opus\\/48000/i.exec(line);
      if (audio && opus === null) opus = audio[1];
      const fmtp = /^a=fmtp:(\\d+) /.exec(line);
      if (fmtp) withFmtp.add(fmtp[1]);
    }
    const rates = ["x-google-start-bitrate=" + Math.round(bitrate.start / 1000), "x-google-min-bitrate=" + Math.round(bitrate.min / 1000), "x-google-max-bitrate=" + Math.round(bitrate.max / 1000)].join(";");
    const stereo = ["stereo=1", "sprop-stereo=1", "maxaveragebitrate=" + OPUS_BITRATE];
    const out = [];
    for (const line of lines) {
      const fmtp = /^a=fmtp:(\\d+) (.*)$/.exec(line);
      if (fmtp && video.has(fmtp[1])) { out.push(line + ";" + rates); continue; }
      if (fmtp && fmtp[1] === opus) {
        const kept = fmtp[2].split(";").filter(part => part && !/^(stereo|sprop-stereo|maxaveragebitrate)=/.test(part.trim()));
        out.push("a=fmtp:" + opus + " " + kept.concat(stereo).join(";"));
        continue;
      }
      out.push(line);
      const rtpmap = /^a=rtpmap:(\\d+) /.exec(line);
      if (rtpmap && video.has(rtpmap[1]) && !withFmtp.has(rtpmap[1])) out.push("a=fmtp:" + rtpmap[1] + " " + rates);
      if (rtpmap && rtpmap[1] === opus && !withFmtp.has(opus)) out.push("a=fmtp:" + opus + " " + stereo.join(";"));
    }
    return out.join("\\r\\n");
  }
  async function encode(config) {
    const parameters = sender.getParameters();
    for (const encoding of parameters.encodings || []) { encoding.maxBitrate = config.maxBitrate; encoding.maxFramerate = config.fps; }
    parameters.degradationPreference = config.preferFramerate ? "maintain-framerate" : "maintain-resolution";
    await sender.setParameters(parameters);
  }
  async function start(config) {
    stream = await capture(config);
    startedAt = performance.now();
    pc = new RTCPeerConnection({ iceServers: config.iceServers, bundlePolicy: "max-bundle" });
    const input = pc.createDataChannel("input", { ordered: true });
    const motion = pc.createDataChannel("motion", { ordered: false, maxRetransmits: 0, negotiated: true, id: 100 });
    input.onmessage = event => binyRtcHost.input("input", String(event.data));
    motion.onmessage = event => binyRtcHost.input("motion", String(event.data));
    const video = stream.getVideoTracks()[0];
    // 桌面内容：保文字清楚，而不是动作平滑。
    video.contentHint = "detail";
    for (const track of stream.getTracks()) track.onended = () => { state = "closed"; error = "电脑上的画面采集已停止。"; };
    const transceiver = pc.addTransceiver(video, { direction: "sendonly", streams: [stream], sendEncodings: [{ maxBitrate: config.maxBitrate, maxFramerate: config.fps }] });
    try {
      const codecs = RTCRtpSender.getCapabilities("video").codecs;
      const h264 = codecs.filter(codec => /h264/i.test(codec.mimeType)).sort((a, b) => rank(a) - rank(b));
      if (h264.length) transceiver.setCodecPreferences([...h264, ...codecs.filter(codec => !/h264/i.test(codec.mimeType))]);
    } catch {}
    sender = transceiver.sender;
    await encode(config).catch(() => undefined);
    const audio = stream.getAudioTracks()[0];
    if (audio) {
      audio.contentHint = "music";
      pc.addTransceiver(audio, { direction: "sendonly", streams: [stream], sendEncodings: [{ maxBitrate: OPUS_BITRATE }] });
    }
    bitrate = { start: config.startBitrate, min: config.minBitrate, max: config.maxBitrate };
    pc.onconnectionstatechange = () => { state = pc.connectionState; };
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise(resolve => {
      if (pc.iceGatheringState === "complete") return resolve();
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
      setTimeout(resolve, 3000);
    });
    return { sdp: swapProfile(pc.localDescription.sdp, HIGH, CONSTRAINED_HIGH), audio: !!audio };
  }
  async function answer(sdp) {
    await pc.setRemoteDescription({ type: "answer", sdp: mungeAnswer(swapProfile(sdp, CONSTRAINED_HIGH, HIGH)) });
    for (const candidate of early.splice(0)) await pc.addIceCandidate(candidate).catch(() => undefined);
  }
  async function ice(candidate) {
    if (!pc || !pc.remoteDescription) { early.push(candidate); return; }
    await pc.addIceCandidate(candidate).catch(() => undefined);
  }
  async function update(config) {
    const video = stream && stream.getVideoTracks()[0];
    if (video) await video.applyConstraints(box(config)).catch(() => undefined);
    if (sender) await encode(config).catch(() => undefined);
    if (bitrate) bitrate.max = config.maxBitrate;
  }
  // 码率估计已经远高于当前关键帧编码时：改一下码率上限让编码器重新配置，下一帧就是按新码率编的关键帧。
  async function refresh(target, now) {
    if (!sender || !target) return;
    if (!key.rate) { key.rate = target; key.at = now; return; }
    if (key.count >= 5 || target < key.rate * 1.8 || now - key.at < 2500) return;
    const parameters = sender.getParameters();
    if (!parameters.encodings || !parameters.encodings.length) return;
    key.nudge = !key.nudge;
    parameters.encodings[0].maxBitrate = bitrate.max - (key.nudge ? 1000 : 0);
    await sender.setParameters(parameters).catch(() => undefined);
    key.rate = target; key.at = now; key.count += 1;
  }
  async function stats() {
    if (!pc || pc.connectionState !== "connected") return null;
    const report = await pc.getStats();
    let out = null, pair = null;
    report.forEach(item => {
      if (item.type === "outbound-rtp" && item.kind === "video") out = item;
      if (item.type === "candidate-pair" && item.state === "succeeded" && (!pair || item.nominated)) pair = item;
    });
    if (!out) return null;
    const now = performance.now();
    const before = previous || { at: startedAt, bytes: 0, frames: 0 };
    const seconds = Math.max(0.001, (now - before.at) / 1000);
    previous = { at: now, bytes: out.bytesSent || 0, frames: out.framesEncoded || 0 };
    const codec = out.codecId ? report.get(out.codecId) : null;
    const local = pair && pair.localCandidateId ? report.get(pair.localCandidateId) : null;
    const remote = pair && pair.remoteCandidateId ? report.get(pair.remoteCandidateId) : null;
    await refresh(out.targetBitrate || 0, now);
    return {
      width: out.frameWidth || 0, height: out.frameHeight || 0,
      fps: Math.round((previous.frames - before.frames) / seconds),
      kbps: Math.round((previous.bytes - before.bytes) * 8 / seconds / 1000),
      codec: codec ? String(codec.mimeType).replace(/^video\\//, "") : "",
      rttMs: pair && typeof pair.currentRoundTripTime === "number" ? Math.round(pair.currentRoundTripTime * 1000) : 0,
      path: (local ? local.candidateType : "?") + "->" + (remote ? remote.candidateType : "?"),
      limit: String(out.qualityLimitationReason || "none")
    };
  }
  function status() { return { state, error }; }
  function stop() { if (stream) stream.getTracks().forEach(track => track.stop()); if (pc) pc.close(); state = "closed"; }
  return { start, answer, ice, update, stats, status, stop };
})();
</script>`;

/** 页面只拿到一个转发操作的函数；通道名和原文由主进程校验。 */
const preload = `const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("binyRtcHost", { input: (channel, text) => ipcRenderer.send("biny-rtc-input", channel, text) });
`;

/** 采集源的像素尺寸：整个桌面取主显示器；Biny 操作的窗口不会比它大，按主显示器估算。 */
function sourceSize(): { w: number; h: number } {
  const display = screen.getPrimaryDisplay();
  return { w: Math.round(display.size.width * display.scaleFactor), h: Math.round(display.size.height * display.scaleFactor) };
}

function encoding(quality: RemoteScreenQuality, view?: RemoteScreenView): RemoteLiveEncoding {
  return liveEncoding(sourceSize(), quality, view);
}

/**
 * 用 Chromium 的 WebRTC 把电脑画面（和电脑声音）实时发给手机。每路画面一个隐藏窗口和独立的内存会话，
 * 采集源由主进程按目标选定，页面拿不到选择权；结束时窗口、会话与临时页面一起清掉。
 */
export function createElectronRemoteRtcHost(options: { agentWindow(): AgentWindow | undefined; iceServers(): Promise<RemoteIceServer[]> }): RemoteRtcHost {
  return {
    async open(request, signal, input) {
      const directory = await mkdtemp(path.join(tmpdir(), "biny-rtc-"));
      const file = path.join(directory, "index.html");
      const preloadFile = path.join(directory, "preload.js");
      await writeFile(file, page, { mode: 0o600 });
      await writeFile(preloadFile, preload, { mode: 0o600 });
      const partition = `biny-remote-rtc-${randomUUID()}`;
      const capture = session.fromPartition(partition);
      capture.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "media" || permission === "display-capture"));
      capture.setDisplayMediaRequestHandler((_request, callback) => {
        void (async () => {
          const agent = request.target === "agent" ? options.agentWindow() : undefined;
          if (request.owner && (agent?.sessionId !== request.owner.sessionId || agent.projectId !== request.owner.projectId)) { callback({}); return; }
          const sources = await desktopCapturer.getSources({ types: [request.target === "agent" ? "window" : "screen"], thumbnailSize: { width: 0, height: 0 } });
          // macOS 的窗口源 ID 形如 window:<CGWindowID>:0；整个桌面取主显示器。
          const source = request.target === "agent"
            ? sources.find(item => agent?.windowId !== undefined && item.id.split(":")[1] === agent.windowId)
            : sources.find(item => item.display_id === String(screen.getPrimaryDisplay().id)) ?? sources[0];
          if (!source) { callback({}); return; }
          callback({ video: source, audio: request.audio ? "loopback" : undefined });
        })().catch(() => callback({}));
      });
      const window = new BrowserWindow({ show: false, width: 320, height: 240,
        webPreferences: { partition, preload: preloadFile, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      const readInput = createRtcInputReader(input);
      window.webContents.ipc.on("biny-rtc-input", (_event, channel: unknown, text: unknown) => readInput(channel, text));
      let closed = false;
      // 计时器在连通前就可能被 close 清理，先放进可变的槽位里。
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
        const config = { ...encoding(request.quality, request.view), audio: request.audio, iceServers };
        // getDisplayMedia 需要用户手势；这里由主进程代为发起，采集源已在上方限定。
        const offer = await run<{ sdp: string }>(`binyRtc.start(${JSON.stringify(config)})`, true);
        signal({ kind: "offer", sdp: offer.sdp, iceServers } satisfies RemoteRtcSignal);
        signal({ kind: "state", state: "connecting" });
      } catch (error) {
        await close();
        throw new Error(error instanceof Error && error.message ? `实时画面不可用：${error.message}` : "实时画面不可用。");
      }
      let connected = false;
      let polls = 0;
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
        // 每两秒报一次编码器的实际状况。
        if (connected && ++polls % 2 === 0) {
          void run<RemoteRtcStats | null>("binyRtc.stats()").then(stats => { if (stats && !closed) signal({ kind: "stats", stats }); }, () => undefined);
        }
      }, pollMs);
      return {
        answer: async sdp => { if (!closed) await run(`binyRtc.answer(${JSON.stringify(sdp)})`); },
        ice: async candidate => { if (!closed) await run(`binyRtc.ice(${JSON.stringify(candidate)})`); },
        update: async next => { if (!closed) await run(`binyRtc.update(${JSON.stringify(encoding(next.quality, next.view))})`); },
        close
      };
    }
  };
}
