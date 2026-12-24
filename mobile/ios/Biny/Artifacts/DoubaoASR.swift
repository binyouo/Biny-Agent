// Doubao's streaming recognizer (Volcengine's big-model ASR, the one behind
// the Doubao input method), with the reader's own Volcengine keys. Audio
// goes up as 16 kHz PCM over a WebSocket in Volcengine's binary framing;
// the whole transcript so far comes back as it is revised, and once the
// last packet is sent the server answers with the settled words.

import AVFoundation
import Foundation

/// The reader's Volcengine credentials, in the Keychain: the new console's
/// single API key, or the old console's App ID + Access Token.
struct DoubaoKeys: Sendable {
    var apiKey: String
    var appID: String
    var accessToken: String
    var resourceID: String

    static let defaultResource = "volc.bigasr.sauc.duration"
    /// What a blank Resource ID tries when tested: model 1.0 then 2.0, by
    /// the hour then by concurrency. A key opened for 2.0 only is refused
    /// the 1.0 default (Discord: Kong).
    static let knownResources = [
        "volc.bigasr.sauc.duration", "volc.seedasr.sauc.duration",
        "volc.bigasr.sauc.concurrent", "volc.seedasr.sauc.concurrent",
    ]

    private static let apiKeyKey = "doubao.apiKey"
    private static let appIDKey = "doubao.appID"
    private static let tokenKey = "doubao.accessToken"
    private static let resourceKey = "doubao.resourceID"

    static func load() -> DoubaoKeys? {
        let key = Keychain.get(apiKeyKey) ?? ""
        let id = Keychain.get(appIDKey) ?? ""
        let token = Keychain.get(tokenKey) ?? ""
        guard !key.isEmpty || (!id.isEmpty && !token.isEmpty) else { return nil }
        let resource = Keychain.get(resourceKey).flatMap { $0.isEmpty ? nil : $0 } ?? defaultResource
        return DoubaoKeys(apiKey: key, appID: id, accessToken: token, resourceID: resource)
    }

    static func save(apiKey: String, appID: String, accessToken: String, resourceID: String) {
        func put(_ value: String, _ key: String) {
            let v = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if v.isEmpty { Keychain.remove(key) } else { try? Keychain.set(v, for: key) }
        }
        put(apiKey, apiKeyKey)
        put(appID, appIDKey)
        put(accessToken, tokenKey)
        let resource = resourceID.trimmingCharacters(in: .whitespacesAndNewlines)
        put(resource == defaultResource ? "" : resource, resourceKey)
    }

    /// The handshake headers: X-Api-Key when there is an API key, else the
    /// App ID and Access Token.
    func authorize(_ request: inout URLRequest, resource: String) {
        if apiKey.isEmpty {
            request.setValue(appID, forHTTPHeaderField: "X-Api-App-Key")
            request.setValue(accessToken, forHTTPHeaderField: "X-Api-Access-Key")
        } else {
            request.setValue(apiKey, forHTTPHeaderField: "X-Api-Key")
        }
        request.setValue(resource, forHTTPHeaderField: "X-Api-Resource-Id")
        request.setValue(UUID().uuidString, forHTTPHeaderField: "X-Api-Connect-Id")
    }
}

final class DoubaoPipe: DictationPipe, @unchecked Sendable {
    private static let endpoint = URL(string: "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async")!
    /// 200 ms of 16 kHz 16-bit mono, the packet size Volcengine suggests.
    private static let packetBytes = 6400

    private let keys: DoubaoKeys
    private let mic = MicTap()
    private let lock = NSLock()
    private var socket: URLSessionWebSocketTask?
    private var receiver: Task<Void, Never>?
    private var pending = Data()
    private var transcript = ""
    private var settled: CheckedContinuation<String?, Never>?
    private var finishing = false
    private var stopped = false

    init(keys: DoubaoKeys) { self.keys = keys }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        var request = URLRequest(url: Self.endpoint)
        keys.authorize(&request, resource: keys.resourceID)
        let socket = URLSession.shared.webSocketTask(with: request)
        self.socket = socket
        socket.resume()

        do {
            try await socket.send(.data(Self.frame(type: 0b0001, flags: 0, serialization: 1, payload: try Self.setup())))
            // The first reply says whether the keys were taken.
            let first = try await socket.receive()
            if case .failure(let message) = handle(first, onText: onText) { throw Self.error(message) }
        } catch {
            socket.cancel(with: .goingAway, reason: nil)
            throw Self.connectError(error, socket: socket)
        }
        guard !stopped else { return }

        receiver = Task { [weak self] in
            while let self, !self.stopped {
                do {
                    let message = try await socket.receive()
                    switch self.handle(message, onText: onText) {
                    case .failure(let text):
                        self.resumeSettled(nil)
                        onError(text)
                        return
                    case .last:
                        self.resumeSettled(self.currentTranscript)
                        return
                    case .partial:
                        break
                    }
                } catch {
                    let quiet = self.stopped || self.isFinishing
                    self.resumeSettled(nil)
                    if !quiet { onError(String(localized: "Lost the connection to Doubao.")) }
                    return
                }
            }
        }

        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
        try mic.start(format: format, onLevel: onLevel, onLost: onError) { [weak self] buffer in
            guard let self, let data = buffer.int16ChannelData?[0] else { return }
            let bytes = Data(bytes: data, count: Int(buffer.frameLength) * 2)
            self.lock.lock()
            guard !self.finishing else {
                self.lock.unlock()
                return
            }
            self.pending.append(bytes)
            var packets: [Data] = []
            while self.pending.count >= Self.packetBytes {
                packets.append(self.pending.prefix(Self.packetBytes))
                self.pending.removeFirst(Self.packetBytes)
            }
            self.lock.unlock()
            for p in packets {
                socket.send(.data(Self.frame(type: 0b0010, flags: 0, serialization: 0, payload: p))) { _ in }
            }
        }
    }

    private static func setup() throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "user": ["uid": "biny-ios"],
            "audio": ["format": "pcm", "codec": "raw", "rate": 16000, "bits": 16, "channel": 1],
            "request": [
                "model_name": "bigmodel",
                "enable_itn": true,
                "enable_punc": true,
                "enable_ddc": true,
                "result_type": "full",
            ],
        ] as [String: Any])
    }

    /// Settings' Test Connection: the handshake and the setup frame, as a
    /// dictation starts, with no microphone. nil when Doubao took them, else
    /// what it said.
    static func probe(_ keys: DoubaoKeys, resource: String) async -> String? {
        var request = URLRequest(url: endpoint, timeoutInterval: 10)
        keys.authorize(&request, resource: resource)
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.resume()
        let deadline = Task {
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { socket.cancel(with: .goingAway, reason: nil) }
        }
        defer {
            deadline.cancel()
            socket.cancel(with: .normalClosure, reason: nil)
        }
        do {
            try await socket.send(.data(frame(type: 0b0001, flags: 0, serialization: 1, payload: try setup())))
            let reply = try await socket.receive()
            if case .failure(let message) = DoubaoPipe(keys: keys).handle(reply, onText: { _ in }) { return message }
            return nil
        } catch {
            return connectError(error, socket: socket).localizedDescription
        }
    }

    /// Tries the Resource ID as typed, or each known one when it is blank;
    /// the first Doubao takes, else the first error.
    static func test(_ keys: DoubaoKeys, resourceTyped: Bool) async -> Result<String, NSError> {
        var first: String?
        for resource in resourceTyped ? [keys.resourceID] : DoubaoKeys.knownResources {
            guard let failure = await probe(keys, resource: resource) else { return .success(resource) }
            if first == nil { first = failure }
        }
        return .failure(error(first ?? String(localized: "Doubao refused the connection.")))
    }

    func finish() async -> String? {
        mic.stop()
        let (tail, alreadyStopped) = lock.withLock { () -> (Data, Bool) in
            finishing = true
            defer { pending = Data() }
            return (pending, stopped)
        }
        guard !alreadyStopped, let socket, receiver != nil else { return currentTranscript }
        // Strong local box guarantees the CheckedContinuation resumes exactly once
        // even on Task cancellation, concurrent stop(), or deallocation before timeout.
        return await withTaskCancellationHandler {
            await withCheckedContinuation { c in
                let early: Bool = lock.withLock {
                    if stopped || Task.isCancelled { return true }
                    settled?.resume(returning: nil)
                    settled = c
                    return false
                }
                if early {
                    c.resume(returning: currentTranscript)
                    return
                }
                // The last packet carries the "last" flag; the server then
                // sends the settled transcript and closes.
                socket.send(.data(Self.frame(type: 0b0010, flags: 0b0010, serialization: 0, payload: tail))) { _ in }
                Task {
                    try? await Task.sleep(for: .seconds(4))
                    self.resumeSettled(self.currentTranscript)
                }
            }
        } onCancel: {
            self.resumeSettled(self.currentTranscript)
        }
    }

    func stop() {
        lock.lock()
        stopped = true
        finishing = true
        lock.unlock()
        mic.stop()
        receiver?.cancel()
        receiver = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        resumeSettled(nil)
    }

    private var isFinishing: Bool {
        lock.lock()
        defer { lock.unlock() }
        return finishing
    }

    private var currentTranscript: String {
        lock.lock()
        defer { lock.unlock() }
        return transcript
    }

    private func resumeSettled(_ text: String?) {
        lock.lock()
        let c = settled
        settled = nil
        lock.unlock()
        c?.resume(returning: text)
    }

    // MARK: Framing

    private enum Reply {
        case partial
        case last
        case failure(String)
    }

    private func handle(_ message: URLSessionWebSocketTask.Message, onText: @Sendable (String) -> Void) -> Reply {
        guard case .data(let data) = message else { return .partial }
        let b = [UInt8](data)
        guard b.count >= 4 else { return .partial }
        let headerSize = Int(b[0] & 0x0f) * 4
        let type = b[1] >> 4
        let flags = b[1] & 0x0f
        let compression = b[2] & 0x0f
        var i = headerSize
        func u32() -> Int? {
            guard i + 4 <= b.count else { return nil }
            defer { i += 4 }
            return Int(b[i]) << 24 | Int(b[i + 1]) << 16 | Int(b[i + 2]) << 8 | Int(b[i + 3])
        }
        func body(_ size: Int) -> Data? {
            guard size >= 0, i + size <= b.count else { return nil }
            let raw = Data(b[i..<(i + size)])
            return compression == 1 ? Self.gunzip(raw) : raw
        }
        switch type {
        case 0b1111:
            let code = u32() ?? 0
            let message = u32().flatMap(body).flatMap { String(data: $0, encoding: .utf8) } ?? ""
            return .failure(Self.describe(code: code, message: message))
        case 0b1001:
            if flags & 0b0001 != 0 { _ = u32() } // sequence number
            if let payload = u32().flatMap(body),
               let json = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
               let result = json["result"] as? [String: Any],
               let text = result["text"] as? String {
                lock.lock()
                transcript = text
                lock.unlock()
                onText(text)
            }
            return flags & 0b0010 != 0 ? .last : .partial
        default:
            return .partial
        }
    }

    /// Volcengine's frame: a 4-byte header (protocol 1, header 1 word,
    /// message type and flags, serialization and compression), the payload
    /// size, the payload. Nothing is compressed.
    private static func frame(type: UInt8, flags: UInt8, serialization: UInt8, payload: Data) -> Data {
        var d = Data([0x11, type << 4 | flags, serialization << 4, 0x00])
        let n = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: n) { d.append(contentsOf: $0) }
        d.append(payload)
        return d
    }

    /// A gzip member: skip its header, inflate the raw deflate stream.
    private static func gunzip(_ data: Data) -> Data? {
        let b = [UInt8](data)
        guard b.count > 18, b[0] == 0x1f, b[1] == 0x8b else { return data }
        let flags = b[3]
        var i = 10
        if flags & 0x04 != 0, i + 2 <= b.count { i += 2 + (Int(b[i]) | Int(b[i + 1]) << 8) }
        if flags & 0x08 != 0 { while i < b.count, b[i] != 0 { i += 1 }; i += 1 }
        if flags & 0x10 != 0 { while i < b.count, b[i] != 0 { i += 1 }; i += 1 }
        if flags & 0x02 != 0 { i += 2 }
        guard i < b.count - 8 else { return nil }
        return try? (Data(b[i..<(b.count - 8)]) as NSData).decompressed(using: .zlib) as Data
    }

    private static func describe(code: Int, message: String) -> String {
        switch code {
        case 45000001: String(localized: "Doubao didn't accept the request: \(message)")
        case 45000002: String(localized: "Doubao heard no speech.")
        case 45000081: String(localized: "Doubao timed out waiting for audio.")
        default: message.isEmpty ? String(localized: "Doubao error \(code).") : String(localized: "Doubao: \(message)")
        }
    }

    private static func error(_ message: String) -> NSError {
        NSError(domain: "Dictation", code: 4, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private static func connectError(_ error: Error, socket: URLSessionWebSocketTask) -> Error {
        if (error as NSError).domain == "Dictation" { return error }
        switch (socket.response as? HTTPURLResponse)?.statusCode {
        case 401?, 403?: return Self.error(String(localized: "Doubao didn't accept these keys. Check them in Settings → Voice Input."))
        case let code?: return Self.error(String(localized: "Doubao refused the connection (\(code))."))
        case nil: return Self.error(String(localized: "Couldn't reach Doubao: \(error.localizedDescription)"))
        }
    }
}
