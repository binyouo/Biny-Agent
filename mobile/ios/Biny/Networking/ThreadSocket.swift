// The /ws/threads socket: every thread event for every thread, plus the
// three client frames (generate_response / steer_generation / stop_generation).
// Reconnects itself (at once after a dropped link, then backing off);
// consumers resync on `.connected`.

import Foundation

struct ThreadEvent: Sendable {
    let type: String
    let data: JSONValue
    let timestamp: Date

    init?(_ json: JSONValue) {
        guard let type = json["type"]?.string else { return nil }
        self.type = type
        data = json["data"] ?? .object([:])
        timestamp = Date.fromISO(json["timestamp"]?.string) ?? Date()
    }

    static func local(_ type: String, _ data: JSONValue = .object([:])) -> ThreadEvent {
        ThreadEvent(type: type, data: data, timestamp: Date())
    }

    private init(type: String, data: JSONValue, timestamp: Date) {
        self.type = type
        self.data = data
        self.timestamp = timestamp
    }

    var threadId: String? { data["threadId"]?.string ?? data["id"]?.string }
}

actor ThreadSocket {
    private let backend: any Backend
    private var socket: (any BackendSocket)?
    private var loop: Task<Void, Never>?
    /// The backoff wait between dials; `redialNow()` cuts it short.
    private var backoff: Task<Void, Never>?
    private var stopped = false
    private var subscribers: [UUID: AsyncStream<ThreadEvent>.Continuation] = [:]
    private(set) var isConnected = false
    /// Counts the sockets dialed: a frame is known by the one it went out
    /// on (`generate` returns it), and `carries` says whether that one is
    /// still up.
    private var session = 0
    private var waiters: [UUID: CheckedContinuation<Bool, Never>] = [:]

    init(backend: any Backend) { self.backend = backend }

    func events() -> AsyncStream<ThreadEvent> {
        let id = UUID()
        let (stream, c) = AsyncStream<ThreadEvent>.makeStream(bufferingPolicy: .unbounded)
        subscribers[id] = c
        c.onTermination = { [weak self] _ in Task { await self?.unsubscribe(id) } }
        return stream
    }

    private func unsubscribe(_ id: UUID) { subscribers[id] = nil }

    private func publish(_ e: ThreadEvent) {
        for c in subscribers.values { c.yield(e) }
    }

    func start() {
        guard loop == nil else { return }
        stopped = false
        loop = Task { [weak self] in await self?.run() }
    }

    func stop() async {
        stopped = true
        backoff?.cancel()
        backoff = nil
        loop?.cancel()
        loop = nil
        await socket?.close()
        socket = nil
        setConnected(false)
        resumeWaiters(false)
    }

    /// The tunnel came back or the user tapped retry: dial now instead of
    /// waiting out the backoff sleep.
    func redialNow() { backoff?.cancel() }

    /// Tear down the current socket so the loop dials again immediately.
    func kick() async {
        backoff?.cancel()
        await socket?.close()
    }

    private func setConnected(_ v: Bool) {
        guard isConnected != v else { return }
        isConnected = v
        publish(.local(v ? "sync_connected" : "sync_disconnected"))
        if v { resumeWaiters(true) }
    }

    private func resumeWaiters(_ ok: Bool) {
        let w = waiters
        waiters.removeAll()
        for c in w.values { c.resume(returning: ok) }
    }

    /// A frame sent while the socket is between dials (a tunnel teardown,
    /// a resume from background) must not fail on the spot: the reader has
    /// already seen their bubble land. Wait, bounded, for the loop to
    /// reconnect; the bound covers a full relay handshake plus one redial.
    private func waitConnected(timeout: Duration) async -> Bool {
        if socket != nil { return true }
        let id = UUID()
        return await withCheckedContinuation { c in
            waiters[id] = c
            Task { [weak self] in
                try? await Task.sleep(for: timeout)
                await self?.timeoutWaiter(id)
            }
        }
    }

    private func timeoutWaiter(_ id: UUID) {
        waiters.removeValue(forKey: id)?.resume(returning: false)
    }

    /// A session that lasted this long ended because the link dropped (a
    /// tunnel teardown, a resume, a kick), not because the Mac refuses it:
    /// the next dial goes at once. One that keeps ending sooner backs off.
    static let healthySession: Duration = .seconds(5)

    private func run() async {
        var delay: Double = 1
        while !stopped && !Task.isCancelled {
            do {
                Log.socket.info("threads socket dialing")
                let s = try await backend.socket(path: "/ws/threads")
                socket = s
                session &+= 1
                setConnected(true)
                Log.socket.info("threads socket connected")
                let opened = ContinuousClock.now
                for await m in s.messages {
                    guard case .text(let text) = m, let json = JSONValue.parse(text), let e = ThreadEvent(json) else { continue }
                    publish(e)
                }
                Log.socket.info("threads socket ended")
                socket = nil
                setConnected(false)
                // A dropped link used to cost a flat second before the
                // redial even began, on top of the dial itself.
                if ContinuousClock.now - opened >= Self.healthySession { delay = 0 }
            } catch {
                Log.socket.error("threads socket dial failed: \(error.localizedDescription)")
                socket = nil
                setConnected(false)
            }
            guard !stopped else { return }
            if AppPresence.inBackground {
                Log.socket.info("threads socket paused in background")
                await AppPresence.waitUntilActive()
                delay = 0
                continue
            }
            Log.socket.info("threads socket redial in \(delay)s")
            if delay > 0 {
                let seconds = delay
                let wait = Task { _ = try? await Task.sleep(for: .seconds(seconds)) }
                backoff = wait
                await wait.value
                backoff = nil
            }
            delay = delay == 0 ? 1 : min(delay * 2, 8)
        }
    }

    /// Whether the socket a frame went out on (`generate`'s session) is
    /// still the one up: a frame written on a link that never dropped
    /// reached the Mac, however long its echo takes.
    func carries(_ session: Int) -> Bool { socket != nil && self.session == session }

    @discardableResult
    private func send(_ type: String, _ data: JSONValue) async throws -> Int {
        if socket == nil {
            Log.socket.info("send \(type): no socket, waiting for reconnect")
            let t0 = Date()
            let ok = await waitConnected(timeout: .seconds(30))
            Log.socket.info("send \(type): reconnect wait \(ok ? "succeeded" : "timed out") after \(Int(Date().timeIntervalSince(t0)))s")
        }
        guard let socket else {
            Log.socket.error("send \(type) with no socket")
            throw RelayError.notConnected
        }
        let frame: JSONValue = ["type": .string(type), "data": data]
        let on = session
        try await socket.send(text: frame.text)
        return on
    }

    struct GenerateRequest: Sendable {
        var threadId: String
        var model: String?
        var text: String?
        var files: [(mediaType: String, dataURL: String, filename: String)] = []
        var optimisticId: String?
        var retryOfMessageId: String?
        var replaceMessageId: String?
        /// Reply again to the user message the thread ends on (desktop's
        /// "retry from the conversation end"): no message is replaced, and a
        /// turn still running there is superseded instead of doubled.
        var regenerate = false
        var reasoningEffort: String?
        /// Fast (priority tier) for this turn; nil leaves the chat's own.
        var fastMode: Bool?
        /// Fold the message into the running turn (mid-turn steering) instead
        /// of starting one. The Mac falls back to a normal turn if the thread
        /// finished in the meantime, so this is safe to send on a stale flag.
        var steer = false
        /// The message this one answers (`userMessageMetadata.replyTo`).
        var replyTo: ReplyTo?
        /// The voice message this text was spoken as (`userMessageMetadata.voice`).
        var voice: VoiceNote?
    }

    /// Returns the session the frame went out on (see `carries`).
    @discardableResult
    func generate(_ r: GenerateRequest) async throws -> Int {
        var data: [String: JSONValue] = ["threadId": .string(r.threadId), "tools": ["__auto__"], "enabledMCPServerIds": []]
        if let m = r.model { data["model"] = .string(m) }
        if let text = r.text {
            var parts: [JSONValue] = r.files.map { ["type": "file", "mediaType": .string($0.mediaType), "url": .string($0.dataURL), "filename": .string($0.filename)] }
            parts.append(["type": "text", "text": .string(text)])
            data["userMessage"] = ["role": "user", "parts": .array(parts)]
        } else {
            data["userMessage"] = .null
        }
        data["retryOfMessageId"] = r.retryOfMessageId.map(JSONValue.string) ?? .null
        data["replaceMessageId"] = r.replaceMessageId.map(JSONValue.string) ?? .null
        if r.regenerate { data["regenerate"] = true }
        if let e = r.reasoningEffort { data["reasoningEffort"] = .string(e) }
        if let f = r.fastMode { data["fastMode"] = .bool(f) }
        var meta: [String: JSONValue] = ["sentAtTimeZone": .string(TimeZone.current.identifier)]
        if let o = r.optimisticId, r.replaceMessageId == nil { meta["optimisticId"] = .string(o) }
        if let reply = r.replyTo { meta["replyTo"] = reply.json }
        if let cite = r.replyTo?.cite { meta["cite"] = cite.json }
        if let voice = r.voice { meta["voice"] = voice.json }
        data["userMessageMetadata"] = .object(meta)
        data["fromQuickChat"] = false
        return try await send(r.steer ? "steer_generation" : "generate_response", .object(data))
    }

    func stopGeneration(threadId: String) async throws {
        try await send("stop_generation", ["threadId": .string(threadId)])
    }
}
