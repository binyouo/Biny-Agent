// The WebRTC half of the live Mac browser: one peer connection that receives
// the Mac's H.264 video track (the same screencast the JPEG frames come
// from, but encoded once and paced by the network instead of by us) and
// carries taps, scrolls and typing back on an ordered data channel.
//
// The Mac is the offerer; BrowserLiveModel relays the SDP and ICE messages
// over the existing `/ws/iab/<threadId>` socket. Everything here is
// best-effort: any failure reports `failed` and the model falls back to
// JPEG frames without the user noticing more than a redraw.

import Foundation
import WebRTC

@MainActor
final class BrowserRTC: NSObject {
    enum Event {
        case answer(String)
        case ice(JSONValue)
        /// RTCPeerConnection.connectionState as the Mac would name it.
        case state(String)
        /// The Mac's video track arrived; attach it to a renderer.
        case track(RTCVideoTrack)
        /// The Mac's sound arrived (the Screen tab asks for it); it plays by itself.
        case audio(RTCAudioTrack)
        case inputChannelOpen(Bool)
    }

    /// The remote video track, once it arrives. Attach it to a renderer.
    private(set) var videoTrack: RTCVideoTrack?
    private(set) var audioTrack: RTCAudioTrack?
    private(set) var inputOpen = false
    let onEvent: @MainActor (Event) -> Void

    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(
            encoderFactory: RTCDefaultVideoEncoderFactory(),
            decoderFactory: RTCDefaultVideoDecoderFactory(),
            // Playout only: never the call-style device that opens the microphone.
            audioDevice: ScreenAudioOut.shared
        )
    }()

    private var pc: RTCPeerConnection?
    private var input: RTCDataChannel?
    /// The pointer's moves (the Mac offered it): unordered, never resent.
    private var motion: RTCDataChannel?
    private var remoteSet = false
    private var pendingIce: [RTCIceCandidate] = []
    private var closed = false

    init(onEvent: @escaping @MainActor (Event) -> Void) {
        self.onEvent = onEvent
        super.init()
    }

    // MARK: - Signaling

    /// The Mac's offer arrived: build the peer connection and answer it.
    func accept(offer sdp: String, iceServers: JSONValue?, relayOnly: Bool, motion wantsMotion: Bool = false) {
        guard !closed, pc == nil else { return }
        #if DEBUG
        Self.startLibLogging()
        #endif
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.continualGatheringPolicy = .gatherContinually
        config.iceTransportPolicy = relayOnly ? .relay : .all
        config.iceServers = (iceServers?.array ?? []).compactMap { s in
            let urls: [String]
            if let one = s["urls"]?.string { urls = [one] } else { urls = s["urls"]?.array?.compactMap(\.string) ?? [] }
            guard !urls.isEmpty else { return nil }
            if let u = s["username"]?.string, let c = s["credential"]?.string {
                return RTCIceServer(urlStrings: urls, username: u, credential: c)
            }
            return RTCIceServer(urlStrings: urls)
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = Self.factory.peerConnection(with: config, constraints: constraints, delegate: self) else {
            onEvent(.state("failed"))
            return
        }
        self.pc = pc
        if wantsMotion {
            // Negotiated at the id the Mac opened it with (screen-live.ts), so
            // no announcement: one lost packet holds up no later move.
            let cfg = RTCDataChannelConfiguration()
            cfg.isOrdered = false
            cfg.maxRetransmits = 0
            cfg.isNegotiated = true
            cfg.channelId = Self.motionChannelID
            motion = pc.dataChannel(forLabel: "motion", configuration: cfg)
        }
        Task { await negotiate(pc, offer: RTCSessionDescription(type: .offer, sdp: sdp), constraints: constraints) }
    }

    private func negotiate(_ pc: RTCPeerConnection, offer: RTCSessionDescription, constraints: RTCMediaConstraints) async {
        do {
            try await pc.setRemoteDescription(offer)
            guard !closed else { return }
            remoteSet = true
            for c in pendingIce { pc.add(c) { _ in } }
            pendingIce.removeAll()
            let answer = try await pc.answer(for: constraints)
            guard !closed else { return }
            try await pc.setLocalDescription(answer)
            guard !closed else { return }
            onEvent(.answer(answer.sdp))
        } catch {
            fail("negotiation: \(error.localizedDescription)")
        }
    }

    func add(ice json: JSONValue) {
        guard let sdp = json["candidate"]?.string else { return }
        let candidate = RTCIceCandidate(
            sdp: sdp,
            sdpMLineIndex: Int32(json["sdpMLineIndex"]?.int ?? 0),
            sdpMid: json["sdpMid"]?.string
        )
        guard let pc, remoteSet else {
            pendingIce.append(candidate)
            return
        }
        pc.add(candidate) { _ in }
    }

    // MARK: - Input

    /// Sends one JSON input message on the data channel; false when it is
    /// not open or its SCTP send buffer is backed up (the caller then uses
    /// the WebSocket instead of queueing into a stalled peer).
    @discardableResult
    func send(_ msg: JSONValue) -> Bool {
        guard let input, input.readyState == .open, input.bufferedAmount < Self.maxBufferedBytes else { return false }
        return input.sendData(RTCDataBuffer(data: msg.encoded(), isBinary: false))
    }

    /// Sends a pointer move on the motion channel; false when there is none
    /// open or its SCTP send buffer is backed up.
    func sendMotion(_ msg: JSONValue) -> Bool {
        guard let motion, motion.readyState == .open, motion.bufferedAmount < Self.maxBufferedBytes else { return false }
        return motion.sendData(RTCDataBuffer(data: msg.encoded(), isBinary: false))
    }

    static let maxBufferedBytes: UInt64 = 65_536
    static let motionChannelID: Int32 = 100

    func close() {
        guard !closed else { return }
        closed = true
        motion?.close()
        motion = nil
        input?.close()
        input = nil
        videoTrack = nil
        pc?.close()
        pc = nil
    }

    private func fail(_ reason: String) {
        NSLog("[BrowserRTC] %@", reason)
        onEvent(.state("failed"))
    }

    private nonisolated static func name(_ s: RTCPeerConnectionState) -> String {
        switch s {
        case .new: return "new"
        case .connecting: return "connecting"
        case .connected: return "connected"
        case .disconnected: return "disconnected"
        case .failed: return "failed"
        case .closed: return "closed"
        @unknown default: return "unknown"
        }
    }
}

// MARK: - RTCPeerConnectionDelegate (called on WebRTC's signaling thread)

#if DEBUG
extension BrowserRTC {
    nonisolated(unsafe) private static var callbackLogger: RTCCallbackLogger?
    /// Debug builds mirror libwebrtc's ICE/TURN chatter into the app log so a
    /// silent allocation failure can be read with `log show`.
    static func startLibLogging() {
        guard callbackLogger == nil else { return }
        let logger = RTCCallbackLogger()
        logger.severity = .warning
        // libwebrtc calls this on its own threads: keep the closure off the main actor.
        // Only TURN/STUN trouble is mirrored; addresses in those lines are the
        // TURN server's, never the phone's.
        let sink: @Sendable (String) -> Void = { msg in
            let m = msg.trimmingCharacters(in: .whitespacesAndNewlines)
            if m.contains("turn_port") || m.contains("stun_request") || m.contains("stun_port") {
                NSLog("[BrowserLive:lib] %@", m)
            }
        }
        logger.start(sink)
        callbackLogger = logger
    }
}
#endif

extension BrowserRTC: RTCPeerConnectionDelegate {
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    nonisolated func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        NSLog("[BrowserLive] ice connection %d", newState.rawValue)
    }
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
        NSLog("[BrowserLive] ice gathering %d", newState.rawValue)
    }
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        let name = Self.name(newState)
        Task { @MainActor in
            guard !self.closed else { return }
            self.onEvent(.state(name))
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        // Only the candidate type (host/srflx/relay) is logged; never the address.
        let typ = candidate.sdp.components(separatedBy: " typ ").last?.components(separatedBy: " ").first ?? "?"
        NSLog("[BrowserLive] ice candidate typ %@", typ)
        let json: JSONValue = [
            "candidate": .string(candidate.sdp),
            "sdpMid": candidate.sdpMid.map { .string($0) } ?? .null,
            "sdpMLineIndex": .number(Double(candidate.sdpMLineIndex)),
        ]
        Task { @MainActor in
            guard !self.closed else { return }
            self.onEvent(.ice(json))
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didStartReceivingOn transceiver: RTCRtpTransceiver) {
        if let audio = transceiver.receiver.track as? RTCAudioTrack { gotAudio(audio) }
        guard let track = transceiver.receiver.track as? RTCVideoTrack else { return }
        gotTrack(track)
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams mediaStreams: [RTCMediaStream]) {
        if let audio = rtpReceiver.track as? RTCAudioTrack { gotAudio(audio) }
        guard let track = rtpReceiver.track as? RTCVideoTrack else { return }
        gotTrack(track)
    }

    private nonisolated func gotAudio(_ track: RTCAudioTrack) {
        nonisolated(unsafe) let t = track
        Task { @MainActor in
            guard !self.closed, self.audioTrack !== t else { return }
            self.audioTrack = t
            self.onEvent(.audio(t))
        }
    }

    private nonisolated func gotTrack(_ track: RTCVideoTrack) {
        // WebRTC objects are thread-safe handles; hand this one to the main actor.
        nonisolated(unsafe) let t = track
        Task { @MainActor in
            guard !self.closed, self.videoTrack !== t else { return }
            self.videoTrack = t
            self.onEvent(.track(t))
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        dataChannel.delegate = self
        nonisolated(unsafe) let dc = dataChannel
        Task { @MainActor in
            guard !self.closed else { return }
            self.input = dc
            let open = dc.readyState == .open
            self.inputOpen = open
            self.onEvent(.inputChannelOpen(open))
        }
    }
}

extension BrowserRTC: RTCDataChannelDelegate {
    nonisolated func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        let open = dataChannel.readyState == .open
        Task { @MainActor in
            guard !self.closed else { return }
            self.inputOpen = open
            self.onEvent(.inputChannelOpen(open))
        }
    }

    nonisolated func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {}
}
