import AVFoundation
import Foundation
import WebRTC

@MainActor
final class RtcReceiver: NSObject {
    enum State { case connecting, connected, failed }

    var onTrack: ((RTCVideoTrack) -> Void)?
    var onState: ((State) -> Void)?
    var onCandidate: (([String: Any]) -> Void)?

    private static let factory: RTCPeerConnectionFactory = {
        let audio = RTCAudioSessionConfiguration.webRTC()
        audio.category = AVAudioSession.Category.playback.rawValue
        audio.mode = AVAudioSession.Mode.default.rawValue
        audio.categoryOptions = [.mixWithOthers]
        RTCAudioSessionConfiguration.setWebRTC(audio)
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(), decoderFactory: RTCDefaultVideoDecoderFactory())
    }()

    private var connection: RTCPeerConnection?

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
        let answer = try await connection.answer(for: constraints)
        try await connection.setLocalDescription(answer)
        return answer.sdp
    }

    func close() {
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
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}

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
