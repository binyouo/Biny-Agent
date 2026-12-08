/**
 * 远程窗口的实时画面：只接收电脑发来的画面与声音，本机不发送任何媒体。
 * 信令经加密通道往返（offer 来自电脑，应答与候选地址由这里交回），媒体走 WebRTC 自己的加密连接。
 * 操作经同一连接的数据通道送回电脑：input 有序可靠，motion 只放光标移动，不排序不重传，与电脑约定固定 id 100。
 */
import type { RemoteRtcCandidate, RemoteScreenInput } from "../../../../remote/screen.js";

export interface LiveReceiverEvents {
  stream(stream: MediaStream): void;
  connected(): void;
  failed(): void;
  candidate(candidate: RemoteRtcCandidate): void;
}

export class LiveReceiver {
  private peer?: RTCPeerConnection;
  private input?: RTCDataChannel;
  private motion?: RTCDataChannel;
  private seq = 0;

  constructor(private readonly events: LiveReceiverEvents) {}

  /** 按电脑的 offer 建立连接并返回应答 SDP。 */
  async answer(sdp: string, iceServers: RTCIceServer[]): Promise<string> {
    this.close();
    const peer = new RTCPeerConnection({ iceServers });
    this.peer = peer;
    const stream = new MediaStream();
    peer.ontrack = event => {
      if (this.peer !== peer) return;
      stream.addTrack(event.track);
      this.events.stream(stream);
    };
    peer.onicecandidate = event => {
      if (this.peer !== peer || !event.candidate?.candidate) return;
      this.events.candidate({ candidate: event.candidate.candidate, sdpMid: event.candidate.sdpMid, sdpMLineIndex: event.candidate.sdpMLineIndex });
    };
    peer.onconnectionstatechange = () => {
      if (this.peer !== peer) return;
      if (peer.connectionState === "connected") this.events.connected();
      else if (peer.connectionState === "failed" || peer.connectionState === "closed") this.events.failed();
    };
    peer.ondatachannel = event => { if (this.peer === peer && event.channel.label === "input") this.input = event.channel; };
    await peer.setRemoteDescription({ type: "offer", sdp });
    this.motion = peer.createDataChannel("motion", { negotiated: true, id: 100, ordered: false, maxRetransmits: 0 });
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    return peer.localDescription?.sdp ?? answer.sdp ?? "";
  }

  /** 经数据通道发一条操作；通道没打开时返回 false，由调用方改走加密通道。 */
  send(event: RemoteScreenInput, motion: boolean): boolean {
    const channel = motion ? this.motion : this.input;
    if (channel?.readyState !== "open") return false;
    channel.send(JSON.stringify(motion ? { event, seq: ++this.seq } : { event }));
    return true;
  }

  close(): void {
    const peer = this.peer;
    this.peer = undefined;
    this.input = undefined;
    this.motion = undefined;
    peer?.close();
  }
}
