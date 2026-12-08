import AVFoundation
import Foundation
import WebRTC

/// 「电脑」面板的实时画面：只接收电脑发来的画面与声音，手机不发送任何媒体。
/// 信令经加密通道往返（offer 来自电脑，应答与候选地址由这里交回），媒体走 WebRTC 自己的加密连接。
/// 操作经同一连接的数据通道送回电脑：input 有序可靠（点按、按键、文字），motion 只放光标移动，不排序不重传，
/// 与电脑约定固定 id 100；通道没打开时由调用方改走加密通道。
@MainActor
final class RtcReceiver: NSObject {
    enum State { case connecting, connected, failed }

    /// 收到电脑的视频轨后交给界面渲染。
    var onTrack: ((RTCVideoTrack) -> Void)?
    var onState: ((State) -> Void)?
    /// 本机的候选地址；交给电脑补充连通路径。
    var onCandidate: (([String: Any]) -> Void)?

    private static let factory: RTCPeerConnectionFactory = {
        // 只播放不录音：用 playback 类别，接收电脑声音时不需要麦克风授权，也不打断其它 App 的播放。
        let audio = RTCAudioSessionConfiguration.webRTC()
        audio.category = AVAudioSession.Category.playback.rawValue
        audio.mode = AVAudioSession.Mode.default.rawValue
        audio.categoryOptions = [.mixWithOthers]
        RTCAudioSessionConfiguration.setWebRTC(audio)
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(), decoderFactory: RTCDefaultVideoDecoderFactory())
    }()

    private var connection: RTCPeerConnection?
    private var input: RTCDataChannel?
    private var motion: RTCDataChannel?
    private var motionSeq = 0

    /// 按电脑的 offer 建立连接并返回应答 SDP。
    func answer(offer sdp: String, iceServers: [[String: Any]]) async throws -> String {
        close()
        let configuration = RTCConfiguration()
        configuration.sdpSemantics = .unifiedPlan
        configuration.continualGatheringPolicy = .gatherContinually
        configuration.iceServers = iceServers.compactMap { entry in
            let urls = (entry["urls"] as? [String]) ?? (entry["urls"] as? String).map { [$0] } ?? []
            guard !urls.isEmpty else { return nil }
            return RTCIceServer(urlStrings: urls, username: entry["username"] as? String, credential: entry["credential"] as? String)
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let connection = Self.factory.peerConnection(with: configuration, constraints: constraints, delegate: self) else {
            throw EngineError(message: "无法建立实时画面。")
        }
        self.connection = connection
        try await connection.setRemoteDescription(RTCSessionDescription(type: .offer, sdp: sdp))
        let motionConfiguration = RTCDataChannelConfiguration()
        motionConfiguration.isNegotiated = true
        motionConfiguration.channelId = 100
        motionConfiguration.isOrdered = false
        motionConfiguration.maxRetransmits = 0
        motion = connection.dataChannel(forLabel: "motion", configuration: motionConfiguration)
        let answer = try await connection.answer(for: constraints)
        try await connection.setLocalDescription(answer)
        return answer.sdp
    }

    /// 经数据通道发一条操作；通道没打开时返回 false。
    func send(_ event: [String: Any], motion isMotion: Bool) -> Bool {
        guard let channel = isMotion ? motion : input, channel.readyState == .open else { return false }
        var message: [String: Any] = ["event": event]
        if isMotion { motionSeq += 1; message["seq"] = motionSeq }
        guard let data = try? JSONSerialization.data(withJSONObject: message) else { return false }
        return channel.sendData(RTCDataBuffer(data: data, isBinary: false))
    }

    func close() {
        input?.close()
        motion?.close()
        input = nil
        motion = nil
        connection?.close()
        connection = nil
    }
}

extension RtcReceiver: RTCPeerConnectionDelegate {
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    nonisolated func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        guard dataChannel.label == "input" else { return }
        Task { @MainActor in
            guard self.connection === peerConnection else { return }
            self.input = dataChannel
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        var body: [String: Any] = ["candidate": candidate.sdp, "sdpMLineIndex": Int(candidate.sdpMLineIndex)]
        if let mid = candidate.sdpMid { body["sdpMid"] = mid }
        Task { @MainActor in
            guard self.connection === peerConnection else { return }
            self.onCandidate?(body)
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams mediaStreams: [RTCMediaStream]) {
        guard let track = rtpReceiver.track as? RTCVideoTrack else { return }
        Task { @MainActor in
            guard self.connection === peerConnection else { return }
            self.onTrack?(track)
        }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        let state: State? = switch newState {
        case .connected: .connected
        case .failed, .closed: .failed
        case .new, .connecting, .disconnected: .connecting
        @unknown default: nil
        }
        guard let state else { return }
        Task { @MainActor in
            guard self.connection === peerConnection else { return }
            self.onState?(state)
        }
    }
}
