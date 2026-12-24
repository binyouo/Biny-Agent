// WebRTC direct: the E2E tunnel over a WebRTC data channel, for when the
// Mac can't be reached at any address it told us (no shared LAN, no
// tailnet, no public address that answers) but the two NATs let a UDP hole
// be punched. The phone offers through the tunnel it already has (POST
// /__biny_rtc__ {sdp}, every candidate gathered first); the Mac answers
// with its own, and the channel then carries what the WebSocket carries:
// the handshake as text, AEAD frames as binary. No TURN: NATs that can't be
// punched keep the phone on the relay.
//
// A channel message is one chunk of at most `RTCChunks.maxBytes`: byte 0
// is its kind, the rest its payload (server-go rtcdirect.go is the other side).
//
//   0x00 binary, last chunk   0x02 binary, more follow
//   0x01 text, last chunk     0x03 text, more follow
//   0x04 ping                 0x05 pong (the ping's payload back)

import Foundation
import WebRTC

enum RTCChunks {
    static let maxBytes = 16 * 1024
    static let binary: UInt8 = 0x00
    static let text: UInt8 = 0x01
    static let more: UInt8 = 0x02
    static let ping: UInt8 = 0x04
    static let pong: UInt8 = 0x05
    /// The largest tunnel message taken (the Mac's lanMaxPayload).
    static let maxMessage = 64 * 1024 * 1024

    static func split(_ message: URLSessionWebSocketTask.Message) -> [Data] {
        switch message {
        case .string(let s): split(kind: text, Data(s.utf8))
        case .data(let d): split(kind: binary, d)
        @unknown default: []
        }
    }

    static func split(kind: UInt8, _ data: Data) -> [Data] {
        let room = maxBytes - 1
        var out: [Data] = []
        var i = data.startIndex
        repeat {
            let n = min(room, data.endIndex - i)
            let last = i + n == data.endIndex
            var chunk = Data(capacity: n + 1)
            chunk.append(last ? kind : kind | more)
            chunk.append(data[i..<(i + n)])
            out.append(chunk)
            i += n
        } while i < data.endIndex
        return out
    }

    enum Piece: Equatable {
        case text(String)
        case binary(Data)
        case ping(Data)
        case pong(Data)
    }

    struct ChunkError: Error, LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// Joins chunks back into tunnel messages.
    struct Assembler {
        private var buf = Data()
        private var started = false
        private var isText = false

        /// A whole message once its last chunk came, a ping or pong, or nil.
        mutating func push(_ chunk: Data) throws -> Piece? {
            guard let k = chunk.first else { throw ChunkError(message: "empty WebRTC message") }
            let payload = chunk.dropFirst()
            switch k {
            case RTCChunks.ping: return .ping(Data(payload))
            case RTCChunks.pong: return .pong(Data(payload))
            default: break
            }
            guard k <= (RTCChunks.text | RTCChunks.more) else {
                throw ChunkError(message: "unknown WebRTC chunk kind \(k)")
            }
            let t = k & RTCChunks.text != 0
            if started, t != isText { throw ChunkError(message: "WebRTC chunk of another message") }
            guard buf.count + payload.count <= RTCChunks.maxMessage else { throw ChunkError(message: "WebRTC message too large") }
            if k & RTCChunks.more != 0 {
                started = true
                isText = t
                buf.append(payload)
                return nil
            }
            var whole = Data(payload)
            if started {
                buf.append(payload)
                whole = buf
                buf = Data()
                started = false
            }
            if t {
                guard let s = String(data: whole, encoding: .utf8) else { throw ChunkError(message: "WebRTC text is not UTF-8") }
                return .text(s)
            }
            return .binary(whole)
        }
    }
}

enum RTCDirectError: Error, LocalizedError {
    /// The Mac answered the offer with this HTTP status (404: an older Mac, or WebRTC direct off).
    case refused(Int)
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .refused(let status): "the Mac refused the WebRTC offer (HTTP \(status))"
        case .failed(let m): m
        }
    }
}

/// The data channel road (see the top of the file).
final class RTCTunnelSocket: NSObject, TunnelSocket, @unchecked Sendable {
    static let label = "biny"
    static let signalPath = "/__biny_rtc__"
    /// Where both sides learn their public addresses (server-go uses the same).
    static let stunServers = [
        "stun:stun.cloudflare.com:3478",
        "stun:stun.l.google.com:19302",
        "stun:stun.miwifi.com:3478",
    ]
    /// How long the offer waits for our own candidates (a STUN server that never answers).
    static let gatherTimeout: Duration = .seconds(6)
    /// The channel's own buffer is kept under this; libwebrtc closes a
    /// channel whose buffer passes 16 MB.
    static let sendHigh: UInt64 = 1 << 20
    /// `-BinyNoWebRTCDirect YES` turns it off (tests, a bad network).
    static var enabled: Bool { !UserDefaults.standard.bool(forKey: "BinyNoWebRTCDirect") }

    nonisolated(unsafe) private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        // No media: a data channel never opens the microphone or the speaker.
        return RTCPeerConnectionFactory(encoderFactory: nil, decoderFactory: nil, audioDevice: ScreenAudioOut.shared)
    }()

    private let lock = NSLock()
    private var pc: RTCPeerConnection?
    private var dc: RTCDataChannel?
    private var assembler = RTCChunks.Assembler()
    private var inbox: [URLSessionWebSocketTask.Message] = []
    private var receivers: [CheckedContinuation<URLSessionWebSocketTask.Message, Error>] = []
    private var pings: [UInt32: @Sendable (Error?) -> Void] = [:]
    private var nextPing: UInt32 = 0
    private var failure: Error?
    private var gathered = false
    private var gatherWaiter: CheckedContinuation<Void, Never>?
    private var opened = false
    private var openWaiter: CheckedContinuation<Void, Error>?
    private var outbox: [(chunks: [Data], done: (@Sendable (Error?) -> Void)?)] = []
    private var writing = false
    private let writer = DispatchQueue(label: "biny.rtc-direct.send", qos: .userInitiated)

    /// Offers, signals with `signal` (offer SDP → answer SDP) and waits for
    /// the channel to open, all within `timeout`. The E2E handshake is the caller's.
    static func connect(timeout: Duration, signal: @escaping @Sendable (String) async throws -> String) async throws -> RTCTunnelSocket {
        let socket = RTCTunnelSocket()
        let watchdog = Task { [weak socket] in
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled else { return }
            socket?.fail(RTCDirectError.failed("WebRTC connection timed out"))
        }
        defer { watchdog.cancel() }
        do {
            try await withTaskCancellationHandler {
                try await socket.open(signal: signal)
            } onCancel: {
                socket.fail(CancellationError())
            }
            return socket
        } catch {
            socket.close(normal: false)
            throw error
        }
    }

    private func check() throws {
        if let failure = lock.withLock({ failure }) { throw failure }
    }

    private func open(signal: @Sendable (String) async throws -> String) async throws {
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.continualGatheringPolicy = .gatherOnce
        config.tcpCandidatePolicy = .disabled
        config.iceServers = [RTCIceServer(urlStrings: Self.stunServers)]
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = Self.factory.peerConnection(with: config, constraints: constraints, delegate: self) else {
            throw RTCDirectError.failed("no WebRTC peer connection")
        }
        let cfg = RTCDataChannelConfiguration()
        cfg.isOrdered = true
        guard let dc = pc.dataChannel(forLabel: Self.label, configuration: cfg) else {
            pc.close()
            throw RTCDirectError.failed("no WebRTC data channel")
        }
        dc.delegate = self
        let late = lock.withLock { () -> Bool in
            self.pc = pc
            self.dc = dc
            return failure != nil
        }
        if late { teardown(pc, dc) }
        try check()
        let offer = try await pc.offer(for: constraints)
        try await pc.setLocalDescription(offer)
        let gatherWatch = Task { [weak self] in
            try? await Task.sleep(for: Self.gatherTimeout)
            self?.finishGathering()
        }
        await waitGathered()
        gatherWatch.cancel()
        try check()
        guard let sdp = pc.localDescription?.sdp else { throw RTCDirectError.failed("no local description") }
        let answer = try await signal(sdp)
        try check()
        try await pc.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: answer))
        try await waitOpen()
    }

    private func waitGathered() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            let now = lock.withLock { () -> Bool in
                if gathered || failure != nil { return true }
                gatherWaiter = c
                return false
            }
            if now { c.resume() }
        }
    }

    private func finishGathering() {
        let w = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            gathered = true
            defer { gatherWaiter = nil }
            return gatherWaiter
        }
        w?.resume()
    }

    private func waitOpen() async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            let now = lock.withLock { () -> Result<Void, Error>? in
                if let failure { return .failure(failure) }
                if opened { return .success(()) }
                openWaiter = c
                return nil
            }
            if let now { c.resume(with: now) }
        }
    }

    /// Ends everything once: waiters get `error`, the connection closes.
    private func fail(_ error: Error) {
        let taken = lock.withLock { () -> (receivers: [CheckedContinuation<URLSessionWebSocketTask.Message, Error>], pings: [@Sendable (Error?) -> Void], open: CheckedContinuation<Void, Error>?, gather: CheckedContinuation<Void, Never>?, pc: RTCPeerConnection?, dc: RTCDataChannel?)? in
            guard failure == nil else { return nil }
            failure = error
            defer {
                receivers = []
                pings = [:]
                openWaiter = nil
                gatherWaiter = nil
                pc = nil
                dc = nil
            }
            return (receivers, Array(pings.values), openWaiter, gatherWaiter, pc, dc)
        }
        guard let taken else { return }
        taken.receivers.forEach { $0.resume(throwing: error) }
        taken.pings.forEach { $0(error) }
        taken.open?.resume(throwing: error)
        taken.gather?.resume()
        teardown(taken.pc, taken.dc)
    }

    private func teardown(_ pc: RTCPeerConnection?, _ dc: RTCDataChannel?) {
        nonisolated(unsafe) let pc = pc
        nonisolated(unsafe) let dc = dc
        // Never closed on the thread a delegate callback runs on.
        DispatchQueue.global(qos: .utility).async {
            dc?.delegate = nil
            dc?.close()
            pc?.close()
        }
    }

    // MARK: TunnelSocket

    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable (Error?) -> Void) {
        enqueue(RTCChunks.split(message), done: completionHandler)
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<URLSessionWebSocketTask.Message, Error>) in
            let now = lock.withLock { () -> Result<URLSessionWebSocketTask.Message, Error>? in
                if !inbox.isEmpty { return .success(inbox.removeFirst()) }
                if let failure { return .failure(failure) }
                receivers.append(c)
                return nil
            }
            if let now { c.resume(with: now) }
        }
    }

    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) {
        let id = lock.withLock { () -> UInt32? in
            guard failure == nil else { return nil }
            nextPing &+= 1
            pings[nextPing] = pongReceiveHandler
            return nextPing
        }
        guard let id else {
            pongReceiveHandler(RTCDirectError.failed("WebRTC channel closed"))
            return
        }
        var chunk = Data([RTCChunks.ping])
        withUnsafeBytes(of: id.bigEndian) { chunk.append(contentsOf: $0) }
        enqueue([chunk], done: nil)
    }

    var peerCloseCode: Int? { nil }
    var peerCloseReason: String? { nil }
    var upgradeStatus: Int? { nil }

    func close(normal: Bool) {
        fail(RTCDirectError.failed("WebRTC channel closed"))
    }

    // MARK: Sending

    private func enqueue(_ chunks: [Data], done: (@Sendable (Error?) -> Void)?) {
        let start = lock.withLock { () -> Result<Bool, Error> in
            if let failure { return .failure(failure) }
            outbox.append((chunks, done))
            if writing { return .success(false) }
            writing = true
            return .success(true)
        }
        switch start {
        case .failure(let error): done?(error)
        case .success(true): writer.async { [self] in drain() }
        case .success(false): break
        }
    }

    /// Writes the outbox in order, holding back while the channel's buffer is full.
    private func drain() {
        while true {
            let next = lock.withLock { () -> (item: (chunks: [Data], done: (@Sendable (Error?) -> Void)?)?, dc: RTCDataChannel?, dropped: [(@Sendable (Error?) -> Void)?], error: Error?) in
                if failure != nil || outbox.isEmpty || dc == nil {
                    let dropped = outbox.map(\.done)
                    outbox = []
                    writing = false
                    return (nil, nil, dropped, failure)
                }
                return (outbox.removeFirst(), dc, [], nil)
            }
            guard let item = next.item, let dc = next.dc else {
                let error = next.error ?? RTCDirectError.failed("WebRTC channel closed")
                next.dropped.forEach { $0?(error) }
                return
            }
            var error: Error?
            for chunk in item.chunks {
                while dc.bufferedAmount > Self.sendHigh, lock.withLock({ failure == nil }) {
                    Thread.sleep(forTimeInterval: 0.005)
                }
                if !dc.sendData(RTCDataBuffer(data: chunk, isBinary: true)) {
                    error = RTCDirectError.failed("WebRTC send failed")
                    break
                }
            }
            item.done?(error)
            if let error { fail(error) }
        }
    }

    // MARK: Receiving

    private func deliver(_ piece: RTCChunks.Piece) {
        switch piece {
        case .text(let s): hand(.string(s))
        case .binary(let d): hand(.data(d))
        case .ping(let p): enqueue([Data([RTCChunks.pong]) + p], done: nil)
        case .pong(let p):
            guard p.count == 4 else { return }
            let id = p.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
            let handler = lock.withLock { pings.removeValue(forKey: id) }
            handler?(nil)
        }
    }

    private func hand(_ message: URLSessionWebSocketTask.Message) {
        let waiter = lock.withLock { () -> CheckedContinuation<URLSessionWebSocketTask.Message, Error>? in
            guard failure == nil else { return nil }
            if !receivers.isEmpty { return receivers.removeFirst() }
            inbox.append(message)
            return nil
        }
        waiter?.resume(returning: message)
    }
}

extension RTCTunnelSocket: RTCPeerConnectionDelegate {
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
        if newState == .complete { finishGathering() }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        switch newState {
        case .failed: fail(RTCDirectError.failed("WebRTC connection failed"))
        case .closed: fail(RTCDirectError.failed("WebRTC connection closed"))
        default: break
        }
    }
}

extension RTCTunnelSocket: RTCDataChannelDelegate {
    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        switch dataChannel.readyState {
        case .open:
            let w = lock.withLock { () -> CheckedContinuation<Void, Error>? in
                opened = true
                defer { openWaiter = nil }
                return openWaiter
            }
            w?.resume()
        case .closing, .closed:
            fail(RTCDirectError.failed("The Mac closed the WebRTC channel"))
        default:
            break
        }
    }

    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        let piece: RTCChunks.Piece?
        do {
            piece = try lock.withLock { try assembler.push(buffer.data) }
        } catch {
            fail(error)
            return
        }
        if let piece { deliver(piece) }
    }
}
