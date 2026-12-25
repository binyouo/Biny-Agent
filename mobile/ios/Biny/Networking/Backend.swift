// The phone talks to exactly one Biny backend at a time. Direct = a URL the
// phone can reach (LAN / dev), Relay = the E2E tunnel. Both hide behind
// this protocol so the rest of the app never knows which.

import Foundation

struct HTTPResponse: Sendable {
    let status: Int
    let headers: [String: String]
    let body: Data
    /// The link dropped after the request went out, and the answer came
    /// from sending it again (keyed, so the Mac ran it once).
    var interrupted = false

    var json: JSONValue? { JSONValue.parse(body) }
    var isOK: Bool { (200..<300).contains(status) }
}

protocol BackendSocket: AnyObject, Sendable {
    var messages: AsyncStream<SocketMessage> { get }
    func send(text: String) async throws
    func close() async
}

protocol Backend: AnyObject, Sendable {
    var displayName: String { get }
    var isEncrypted: Bool { get }
    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse
    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>)
    func socket(path: String) async throws -> any BackendSocket
    func shutdown() async
}

extension Backend {
    func get(_ path: String) async throws -> HTTPResponse { try await request("GET", path, headers: [:], body: nil) }
    func post(_ path: String, json: JSONValue) async throws -> HTTPResponse {
        try await request("POST", path, headers: ["content-type": "application/json"], body: json.encoded())
    }
    /// A POST the Mac runs once however often it is sent: the tunnel sends
    /// it again when its link drops before the answer (see `Idempotency`).
    func post(_ path: String, json: JSONValue, idempotencyKey: String) async throws -> HTTPResponse {
        try await request("POST", path, headers: ["content-type": "application/json", Idempotency.header: idempotencyKey], body: json.encoded())
    }
    func put(_ path: String, json: JSONValue) async throws -> HTTPResponse {
        try await request("PUT", path, headers: ["content-type": "application/json"], body: json.encoded())
    }
    func delete(_ path: String) async throws -> HTTPResponse { try await request("DELETE", path, headers: [:], body: nil) }
}

// MARK: - Idempotency

/// A request that changes something on the Mac (a prompt to an agent) and
/// may be sent twice: the first time, and again on the next link when the
/// tunnel dropped (a relay blip, a switch between the relay and the direct
/// road) after it went out but before its answer came back. The Mac runs
/// one key once and answers its retries with the first answer
/// (server-go/internal/idempotent, electron/idempotent-requests.ts).
enum Idempotency {
    static let header = "X-Biny-Idempotency-Key"

    static func newKey() -> String { UUID().uuidString }
}

/// A keyed request went out, the link dropped before its answer, and no
/// new link came up in time to ask again: the Mac may well have it.
/// Never read as "not sent": putting a prompt back for the user to send
/// again would run it twice.
struct DeliveryUnknown: LocalizedError, Sendable {
    let reason: String

    var errorDescription: String? {
        String(localized: "The connection dropped; the message may have reached the computer.")
    }
}

// MARK: - Direct

final class DirectBackend: Backend, @unchecked Sendable {
    let base: URL
    let identity: BackendIdentity?
    private let session: URLSession
    /// A task started on an invalidated session raises an Objective-C
    /// exception Swift cannot catch, and the app aborts. Switching computers
    /// shuts this backend down while work that captured it (a Live
    /// Activity's DELETE when it is dismissed, a poll mid-flight) can still
    /// call in, so: once closed, calls throw `cancelled`; the session is
    /// invalidated only when no call is between the check and its task.
    private let gate = NSLock()
    private var closed = false
    private var inFlight = 0
    var displayName: String { base.host ?? base.absoluteString }
    var isEncrypted: Bool { base.scheme == "https" }

    init(base: URL, identity: BackendIdentity? = nil) {
        self.identity = identity
        var comps = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        while comps.path.hasSuffix("/") { comps.path.removeLast() }
        self.base = comps.url ?? base
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 600
        cfg.waitsForConnectivity = false
        session = URLSession(configuration: cfg)
    }

    private func makeRequest(_ method: String, _ path: String, headers: [String: String], body: Data?) -> URLRequest {
        var req = URLRequest(url: URL(string: base.absoluteString + path)!)
        req.httpMethod = method
        for (k, v) in identity?.headers(headers) ?? headers { req.setValue(v, forHTTPHeaderField: k) }
        req.httpBody = body
        return req
    }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        try enter()
        defer { leave() }
        let (data, resp) = try await session.data(for: makeRequest(method, path, headers: headers, body: body))
        let http = resp as? HTTPURLResponse
        var h: [String: String] = [:]
        for (k, v) in http?.allHeaderFields ?? [:] { h[String(describing: k).lowercased()] = String(describing: v) }
        let response = HTTPResponse(status: http?.statusCode ?? 0, headers: h, body: data)
        identity?.inspect(response)
        return response
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        try enter()
        defer { leave() }
        let (bytes, resp) = try await session.bytes(for: makeRequest(method, path, headers: headers, body: body))
        let http = resp as? HTTPURLResponse
        var h: [String: String] = [:]
        for (k, v) in http?.allHeaderFields ?? [:] { h[String(describing: k).lowercased()] = String(describing: v) }
        let head = RelayResponseHead(status: http?.statusCode ?? 0, headers: h)
        let stream = AsyncThrowingStream<Data, Error> { continuation in
            let task = Task {
                do {
                    var buf = Data()
                    for try await b in bytes {
                        buf.append(b)
                        if buf.count >= 4096 { continuation.yield(buf); buf = Data() }
                    }
                    if !buf.isEmpty { continuation.yield(buf) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
        return (head, stream)
    }

    func socket(path: String) async throws -> any BackendSocket {
        var comps = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        // Appended as text so a `?query` in the path stays a query.
        try enter()
        defer { leave() }
        let task = session.webSocketTask(with: URL(string: comps.url!.absoluteString + path)!)
        task.maximumMessageSize = 64 * 1024 * 1024
        task.resume()
        return DirectSocket(task: task)
    }

    func shutdown() async {
        let now = gate.withLock {
            guard !closed else { return false }
            closed = true
            return inFlight == 0
        }
        if now {
            session.invalidateAndCancel()
        } else {
            // The last call to leave invalidates; cancel what is running so it leaves soon.
            for task in await session.allTasks { task.cancel() }
        }
    }

    private func enter() throws {
        try gate.withLock {
            if closed { throw URLError(.cancelled) }
            inFlight += 1
        }
    }

    private func leave() {
        let last = gate.withLock {
            inFlight -= 1
            return closed && inFlight == 0
        }
        if last { session.invalidateAndCancel() }
    }
}

final class DirectSocket: BackendSocket, @unchecked Sendable {
    let messages: AsyncStream<SocketMessage>
    private let task: URLSessionWebSocketTask
    private let loop: Task<Void, Never>
    private let pingLoop: Task<Void, Never>

    init(task: URLSessionWebSocketTask) {
        self.task = task
        let (stream, continuation) = AsyncStream<SocketMessage>.makeStream(bufferingPolicy: .unbounded)
        messages = stream
        let pingTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled else { return }
                let alive = await Self.ping(task, timeout: .seconds(10))
                if !alive, !Task.isCancelled {
                    task.cancel(with: .goingAway, reason: nil)
                    return
                }
            }
        }
        pingLoop = pingTask
        loop = Task {
            while !Task.isCancelled {
                do {
                    switch try await task.receive() {
                    case .string(let s): continuation.yield(.text(s))
                    case .data(let d): continuation.yield(.data(d))
                    @unknown default: break
                    }
                } catch {
                    break
                }
            }
            pingTask.cancel()
            continuation.finish()
        }
    }

    private static func ping(_ task: URLSessionWebSocketTask, timeout: Duration) async -> Bool {
        final class Box: @unchecked Sendable {
            private let lock = NSLock()
            private var done = false
            private var ok = false
            func set(_ v: Bool) { lock.lock(); done = true; ok = v; lock.unlock() }
            func read() -> (Bool, Bool) { lock.lock(); defer { lock.unlock() }; return (done, ok) }
        }
        let box = Box()
        task.sendPing { error in box.set(error == nil) }
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            if Task.isCancelled { return false }
            let (done, ok) = box.read()
            if done { return ok }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return false
    }

    func send(text: String) async throws { try await task.send(.string(text)) }
    func close() async {
        pingLoop.cancel()
        loop.cancel()
        task.cancel(with: .normalClosure, reason: nil)
    }
}

// MARK: - Relay

final class RelayBackend: Backend, @unchecked Sendable {
    let tunnel: RelayTunnel
    let host: String
    let identity: BackendIdentity?
    var displayName: String { host }
    var isEncrypted: Bool { true }

    init(origin: URL, code: String, identity: BackendIdentity? = nil) {
        self.identity = identity
        tunnel = RelayTunnel(origin: origin, code: code)
        host = origin.host ?? origin.absoluteString
    }

    private let shutDown = Flag()
    private let etagCache = RelayETagCache()

    /// How long a request cut off by a dropped link keeps trying for a new
    /// one before it gives up.
    static let resendWindow: Duration = .seconds(30)
    static let etagHeader = "x-biny-etag"

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        var headers = identity?.headers(headers) ?? headers
        headers[Self.gzipHeader] = "1"
        let tunnel = tunnel
        let shutDown = shutDown
        let upper = method.uppercased()
        let hasCallerConditional = headers.keys.contains {
            $0.caseInsensitiveCompare("if-none-match") == .orderedSame ||
            $0.caseInsensitiveCompare("range") == .orderedSame ||
            $0.caseInsensitiveCompare("authorization") == .orderedSame
        }
        let useETag = upper == "GET" && path != "/__biny_lan__" && !hasCallerConditional
        let cached: RelayETagCache.Entry?
        if useETag {
            headers[Self.etagHeader] = "1"
            cached = etagCache.get(path)
            if let cached { headers["If-None-Match"] = cached.etag }
        } else {
            cached = nil
        }
        let response = try await Self.deliver(
            keyed: headers[Idempotency.header] != nil,
            safe: upper == "GET" || upper == "HEAD",
            window: Self.resendWindow,
            alive: { !shutDown.value },
            connect: { try await tunnel.connect() }
        ) {
            let (head, stream) = try await tunnel.request(method: method, path: path, headers: headers, body: body)
            return try Self.unpacked(HTTPResponse(status: head.status, headers: head.headers, body: try await Self.readBody(stream)))
        }
        if useETag, response.status == 304, let cached {
            var mergedHeaders = cached.headers
            if let etKey = response.headers.keys.first(where: { $0.caseInsensitiveCompare("etag") == .orderedSame }),
               let et = response.headers[etKey], !et.isEmpty {
                mergedHeaders["etag"] = et
            }
            let hit = HTTPResponse(status: 200, headers: mergedHeaders, body: cached.body)
            identity?.inspect(hit)
            return hit
        }
        if useETag, response.status == 200, !response.interrupted {
            let et = response.headers.first(where: { $0.key.caseInsensitiveCompare("etag") == .orderedSame })?.value
            let ct = response.headers.first(where: { $0.key.caseInsensitiveCompare("content-type") == .orderedSame })?.value.lowercased() ?? ""
            let cc = response.headers.first(where: { $0.key.caseInsensitiveCompare("cache-control") == .orderedSame })?.value.lowercased() ?? ""
            if let et, !et.isEmpty, !ct.contains("text/event-stream"), !cc.contains("no-store") {
                etagCache.put(path, etag: et, headers: response.headers, body: response.body)
            }
        }
        identity?.inspect(response)
        return response
    }

    /// Asks the computer to gzip a whole JSON or text answer: nothing in the
    /// tunnel is compressed otherwise, and a Herdr chat page is half a
    /// megabyte of JSON that gzip makes a fifth of (Discord: Sloan). An older
    /// Biny ignores it and answers as before. Android RelayBackend the same.
    static let gzipHeader = "x-biny-gzip"

    /// The answer as the server wrote it: a gzipped body unpacked, its
    /// encoding and length dropped from the headers.
    static func unpacked(_ r: HTTPResponse) throws -> HTTPResponse {
        guard let key = r.headers.keys.first(where: { $0.caseInsensitiveCompare("content-encoding") == .orderedSame }),
              r.headers[key]?.lowercased() == "gzip" else { return r }
        guard let body = gunzip(r.body) else { throw URLError(.cannotDecodeContentData) }
        let headers = r.headers.filter { k, _ in
            k.caseInsensitiveCompare("content-encoding") != .orderedSame && k.caseInsensitiveCompare("content-length") != .orderedSame
        }
        var out = HTTPResponse(status: r.status, headers: headers, body: body)
        out.interrupted = r.interrupted
        return out
    }

    /// A gzip member: skip its header, inflate the raw deflate stream.
    static func gunzip(_ data: Data) -> Data? {
        let b = [UInt8](data)
        guard b.count > 18, b[0] == 0x1f, b[1] == 0x8b, b[2] == 8 else { return nil }
        let flags = b[3]
        var i = 10
        if flags & 0x04 != 0, i + 2 <= b.count { i += 2 + (Int(b[i]) | Int(b[i + 1]) << 8) }
        if flags & 0x08 != 0 { while i < b.count, b[i] != 0 { i += 1 }; i += 1 }
        if flags & 0x10 != 0 { while i < b.count, b[i] != 0 { i += 1 }; i += 1 }
        if flags & 0x02 != 0 { i += 2 }
        guard i < b.count - 8 else { return nil }
        return try? (Data(b[i..<(b.count - 8)]) as NSData).decompressed(using: .zlib) as Data
    }

    /// Runs `attempt` and, when the link drops under it, again on the next
    /// link. A request whose frame never left the phone (`unsent`) is sent
    /// again whatever it is. One that went out and lost its link (`closed`)
    /// is sent again only when keyed: the Mac then answers the retry with
    /// the first run's result instead of running it twice. A keyed request
    /// that may have arrived and cannot be asked about again in `window`
    /// ends in `DeliveryUnknown`, never in a plain error that reads as
    /// "not sent".
    static func deliver(
        keyed: Bool,
        safe: Bool = false,
        window: Duration,
        backoff: Duration = .milliseconds(250),
        alive: @Sendable () -> Bool = { true },
        connect: () async throws -> Void,
        attempt: () async throws -> HTTPResponse
    ) async throws -> HTTPResponse {
        let deadline = ContinuousClock.now + window
        var mayHaveArrived = false
        var tries = 0
        var closedReadRetries = 0
        while true {
            tries += 1
            do {
                try await connect()
            } catch {
                // No link to ask on. One that may have reached the Mac keeps
                // trying for a new link while the window lasts.
                guard mayHaveArrived else { throw error }
                let wait = min(backoff * (1 << min(tries - 1, 3)), .seconds(2))
                guard alive(), !Task.isCancelled, ContinuousClock.now + wait < deadline else {
                    throw DeliveryUnknown(reason: error.localizedDescription)
                }
                try? await Task.sleep(for: wait)
                continue
            }
            let failure: RelayError
            do {
                var response = try await attempt()
                response.interrupted = mayHaveArrived
                if tries > 1 { Log.relay.info("request answered on try \(tries)\(mayHaveArrived ? " (sent again after the link dropped)" : "")") }
                return response
            } catch let e as RelayError {
                failure = e
            }
            let resend: Bool
            switch failure {
            case .unsent: resend = true
            case .closed:
                if keyed {
                    resend = true
                    mayHaveArrived = true
                } else if safe && closedReadRetries < 2 {
                    // Safe read-only requests (GET/HEAD, e.g. images, chat
                    // history, bootstrap) can be retried across a route switch
                    // or brief link drop without ever returning DeliveryUnknown.
                    closedReadRetries += 1
                    resend = true
                } else {
                    resend = false
                }
            default: resend = false
            }
            let wait = min(backoff * (1 << min(tries - 1, 3)), .seconds(2))
            guard resend, alive(), !Task.isCancelled, ContinuousClock.now + wait < deadline else {
                if mayHaveArrived { throw DeliveryUnknown(reason: failure.localizedDescription) }
                throw failure
            }
            Log.relay.info("request cut off (\(failure.localizedDescription)); sending it again\(keyed ? " (keyed)" : "")")
            try? await Task.sleep(for: wait)
        }
    }

    final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var stored = false
        var value: Bool { lock.lock(); defer { lock.unlock() }; return stored }
        func set() { lock.lock(); stored = true; lock.unlock() }
    }

    private final class RelayETagCache: @unchecked Sendable {
        struct Entry {
            let etag: String
            let headers: [String: String]
            let body: Data
            var seq: UInt64
        }
        private let maxEntries = 64
        private let maxBytes = 16 * 1024 * 1024
        private let maxEntryBytes = 2 * 1024 * 1024
        private let lock = NSLock()
        private var items: [String: Entry] = [:]
        private var totalBytes = 0
        private var seq: UInt64 = 0

        func get(_ key: String) -> Entry? {
            lock.lock()
            defer { lock.unlock() }
            guard var entry = items[key] else { return nil }
            seq &+= 1
            entry.seq = seq
            items[key] = entry
            return entry
        }

        func put(_ key: String, etag: String, headers: [String: String], body: Data) {
            guard !etag.isEmpty, body.count <= maxEntryBytes else { return }
            lock.lock()
            defer { lock.unlock() }
            if let old = items.removeValue(forKey: key) {
                totalBytes -= old.body.count
            }
            seq &+= 1
            items[key] = Entry(etag: etag, headers: headers, body: body, seq: seq)
            totalBytes += body.count
            while items.count > maxEntries || totalBytes > maxBytes {
                guard let victim = items.min(by: { $0.value.seq < $1.value.seq })?.key,
                      let removed = items.removeValue(forKey: victim) else { break }
                totalBytes -= removed.body.count
            }
        }
    }

    /// The whole body, or CancellationError. A stream read by a cancelled
    /// task just ends, so the body used to come back cut short (often empty)
    /// as if it were complete: a thread load superseded by a newer one then
    /// failed with "Bad thread payload" instead of quietly giving way.
    static func readBody(_ stream: AsyncThrowingStream<Data, Error>) async throws -> Data {
        var data = Data()
        for try await chunk in stream { data.append(chunk) }
        try Task.checkCancellation()
        return data
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        try await tunnel.request(method: method, path: path, headers: identity?.headers(headers) ?? headers, body: body)
    }

    func socket(path: String) async throws -> any BackendSocket {
        try await tunnel.openSocket(path: path)
    }

    func shutdown() async {
        shutDown.set()
        await tunnel.close()
    }
}

extension TunneledSocket: BackendSocket {
    func close() async { await close(code: 1000, reason: "") }
}
