// The E2E tunnel: one WebSocket to the relay, a three-message handshake,
// then AEAD-sealed frames (JSON, or binary with a Mac that offers it — see
// InnerFrame.swift) that multiplex HTTP requests and WebSockets to the Mac's
// local Biny server. A big request body goes up in small frames, paced by
// the Mac's acknowledgements, when the Mac offers it (`sb: 1`).
// Port of src/lib/relayE2E/{session,client}.ts.
// On the Mac's own network the same WebSocket goes straight to the Mac
// instead (see LanDirect.swift); everything above the dial is unchanged.

import CryptoKit
import Foundation

enum TunnelState: Sendable, Equatable {
    case idle, connecting, ready, closed(String)
}

struct RelayResponseHead: Sendable {
    let status: Int
    let headers: [String: String]
}

/// Response body bytes taken in but not yet acknowledged to the Mac (the
/// response window, `rw: 1`). The Mac keeps at most 256 KB unacknowledged
/// over every response together; acknowledging in 64 KB steps keeps it
/// sending, and what is left at the end of a response goes out with it.
/// Bytes of a response nobody waits for any more count all the same, or the
/// Mac's window would shrink by every cancelled request.
struct ResponseAcks: Equatable {
    static let step = 64 * 1024
    private(set) var pending = 0

    /// `n` more body bytes arrived: the count to acknowledge now, if any.
    mutating func received(_ n: Int) -> Int? {
        pending += n
        return pending >= Self.step ? flush() : nil
    }

    /// A response ended: whatever is left.
    mutating func flush() -> Int? {
        guard pending > 0 else { return nil }
        defer { pending = 0 }
        return pending
    }
}

/// A WebSocket carried inside the tunnel.
final class TunneledSocket: Sendable {
    let id: String
    let messages: AsyncStream<SocketMessage>
    private let continuation: AsyncStream<SocketMessage>.Continuation
    private let tunnel: RelayTunnel

    init(id: String, tunnel: RelayTunnel) {
        self.id = id
        self.tunnel = tunnel
        (messages, continuation) = AsyncStream.makeStream(bufferingPolicy: .unbounded)
    }

    func send(text: String) async throws { try await tunnel.sendFrame(["t": "wmsg", "id": id, "s": text]) }
    func send(data: Data) async throws { try await tunnel.sendFrame(["t": "wmsg", "id": id, "b": data]) }
    func close(code: Int = 1000, reason: String = "") async {
        try? await tunnel.sendFrame(["t": "wclose", "id": id, "code": code, "reason": reason])
        await tunnel.forgetSocket(id)
        continuation.finish()
    }

    // Called by the tunnel.
    func _deliver(_ message: SocketMessage) { continuation.yield(message) }
    func _finish() { continuation.finish() }
}

enum SocketMessage: Sendable {
    case text(String)
    case data(Data)
}

actor RelayTunnel {
    private let origin: URL
    private let code: String
    /// The ready link's socket: a WebSocket, or a WebRTC data channel.
    private var socket: TunnelSocket?
    private var receiveLoop: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    /// The dials in progress (the connect races two), cancelled by a teardown.
    private var dialing: [UUID: Task<Link, Error>] = [:]
    private var epoch = 0
    /// When the last big frame was handed to the socket.
    private var lastBulkSend: ContinuousClock.Instant?
    /// Last time a frame arrived from the relay.
    private var lastProgress = ContinuousClock.now
    /// Nothing on the relay side ever pings the phone (the Cloudflare
    /// worker hibernates), so the phone proves the leg itself: a
    /// protocol-level ping to the edge whenever the tunnel has been quiet.
    /// A dead TCP path after a lock, a Wi-Fi/cellular switch or a long
    /// suspend otherwise stays `.ready` for minutes while every request on
    /// it hangs. On the direct road the ping reaches the Mac itself.
    static let heartbeatInterval: Duration = .seconds(20)
    static let pongTimeout: Duration = .seconds(10)
    /// A big frame still draining out (a photo on a slow uplink) queues the
    /// ping behind it, so a missed pong then means "busy", not "dead". The
    /// tunnel used to be torn down mid-upload, the app resent the photo and
    /// the same thing happened again: "reconnecting" forever (Discord
    /// report). `send` returns once the frame is buffered, not written, so
    /// the grace runs from the send; past it, a silent path is dead after all.
    static let sendGrace: Duration = .seconds(120)
    static let bulkFrameBytes = 64 * 1024
    /// 与主机的单条消息上限（src/remote/crypto.ts 的 remoteMaxMessageBytes）一致，超出的包会让主机关闭通道。
    static let maxFrameBytes = 1024 * 1024
    /// How long a request may wait for the Mac's response head, or a
    /// socket for its open acknowledgement, over a live tunnel. Past this
    /// the caller gets an error it can retry instead of a spinner forever.
    static let headTimeout: Duration = .seconds(45)
    /// The head clock starts when the request is queued, so an upload also
    /// gets the time its body needs to drain at a poor uplink's pace;
    /// otherwise a photo on cellular "timed out" while still going up.
    static func headTimeout(bodyBytes: Int) -> Duration {
        headTimeout + .seconds(bodyBytes / slowUplinkBytesPerSecond)
    }
    static let slowUplinkBytesPerSecond = 16 * 1024
    /// Bodies bigger than this go up streamed to a Mac that takes it: in
    /// `bodyChunkBytes` frames with at most `bodyWindowBytes` unacknowledged.
    /// One 8 MB frame used to hold every other request and socket behind it
    /// until it had all gone up; small frames let them through in between,
    /// and the relay's 24 MiB message cap no longer bounds a request.
    static let streamBodyThreshold = 256 * 1024
    static let bodyChunkBytes = 64 * 1024
    static let bodyWindowBytes = 1024 * 1024
    /// The heartbeat only reaches the relay's edge, which answers for itself:
    /// a tunnel whose far side is gone (the Mac reconnected, so the relay no
    /// longer routes this socket anywhere) passes it forever while every
    /// request waits out `headTimeout`. When a request has heard nothing at
    /// all for this long, a tiny request to the Mac tells slow from gone.
    static let stallProbeAfter: Duration = .seconds(10)
    static let probeTimeout: Duration = .seconds(8)
    /// Waits between attempts to open the tunnel (see `connect`).
    /// Densest at first: a Mac whose relay link dropped is back in about
    /// 2.5 s, and a phone that waited 1 + 2 s found it only at 3 s.
    static let dialRetryDelays: [Duration] = [.milliseconds(500), .milliseconds(700), .seconds(1), .seconds(1), .seconds(2), .seconds(3)]
    static let relayHandshakeTimeout: Duration = .seconds(20)
    /// A relay handshake still pending after this gets a second connection
    /// alongside it, and the first to finish wins. On cellular (worse
    /// through a proxy app) one stalled flow otherwise held the first
    /// connect for the whole `relayHandshakeTimeout`.
    static let relayHedgeDelay: Duration = .seconds(2)
    static let relayDialAttempts = 2
    /// How far past its own timeout a dial may run before it is settled
    /// without the handshake: a URLSessionWebSocketTask told to cancel
    /// doesn't always end its pending receive, and a dial waiting on it
    /// left the tunnel `.connecting` until the app was killed.
    static let dialDeadlineSlack: Duration = .seconds(2)

    // LAN-direct (see LanDirect.swift)

    /// A Mac on the same network answers a TCP connect in a few ms; one that
    /// isn't there costs at most this before the relay is dialled.
    static let lanProbeTimeout: Duration = .milliseconds(700)
    static let lanHandshakeTimeout: Duration = .seconds(3)
    /// Through a VPN on cellular the Mac sits a mobile round trip or two
    /// away (Surge's Ponte goes through a server), so wait longer there.
    static let tunnelProbeTimeout: Duration = .milliseconds(1500)
    static let tunnelHandshakeTimeout: Duration = .seconds(6)
    /// While on the relay over Wi-Fi, when to look for the Mac nearby: soon
    /// after falling back (a Mac that is restarting answers again within
    /// seconds), then every `lanUpgradeInterval`.
    static let lanUpgradeDelays: [Duration] = [.seconds(10), .seconds(20), .seconds(30)]
    static let lanUpgradeInterval: Duration = .seconds(60)
    /// A direct road that answered waits this long for a moment with nothing
    /// mid-flight on the relay before this round gives up. Sampling a busy
    /// tunnel once a minute instead kept the phone on the relay for good.
    static let lanSwitchWait: Duration = .seconds(15)
    /// A big frame handed to the relay this recently may still be draining.
    static let switchSendGrace: Duration = .seconds(5)
    /// A relay silent this long while requests wait on it is stuck, and the
    /// direct road is taken without waiting for it to drain.
    static let stalledRelaySwitchAfter: Duration = .seconds(6)
    /// A network where the direct road just failed (the Mac is elsewhere,
    /// Local Network permission denied) is not tried again on connect for
    /// this long, so a relay connect never pays the probe twice in a row.
    static let lanFailureMemory: Duration = .seconds(180)
    /// A tailnet road found slower than the relay is left out of the direct
    /// checks on that network for this long.
    static let tailnetSlowMemory: Duration = .seconds(300)
    /// How long a network where the hole couldn't be punched is left alone:
    /// its NATs rarely change, and each try costs a few STUN packets.
    static let rtcFailureMemory: Duration = .seconds(600)
    /// A Mac that refused the offer is asked again after this (it may update).
    static let rtcRefusedMemory: Duration = .seconds(1800)
    /// Gathering on both sides (up to 6 s each), the offer through the
    /// relay and the ICE checks.
    static let rtcDialTimeout: Duration = .seconds(20)
    static let rtcHandshakeTimeout: Duration = .seconds(8)
    /// How long a direct link gets to answer a ping when the app comes back.
    static let directResumePingTimeout: Duration = .milliseconds(1500)
    /// A relay round trip older than this no longer speaks for the relay.
    static let relayRTTMaxAge: Duration = .seconds(900)
    /// On the tailnet road, when to time the relay against it.
    static let relayCheckDelays: [Duration] = [.seconds(15)]
    static let relayCheckInterval: Duration = .seconds(300)
    /// A direct link that dies this soon after its handshake counts as a
    /// direct failure too. The handshake alone proves little: when the LAN
    /// socket dropped right after it (a firewall or access point killing the
    /// flow, a responder erroring on the first frame), the phone redialed
    /// direct, handshook again and dropped again, forever, and never fell
    /// back to a relay that would have worked.
    static let directFlapWindow: Duration = .seconds(30)

    /// Whether a failure of the ready tunnel marks this network's direct
    /// road as failed (see `directFlapWindow`).
    static func directLinkFlapped(route: TunnelRoute?, installedAt: ContinuousClock.Instant?, now: ContinuousClock.Instant) -> Bool {
        guard route == .direct, let installedAt else { return false }
        return now - installedAt < directFlapWindow
    }
    /// How long a planned close reads as "switching" (see `isSwitchingRoute`).
    static let routeSwitchWindow: Duration = .seconds(8)
    static let routeSwitchReason = "Switching connection route"
    /// Max time a retired link stays alive to drain in-flight HTTP responses on route switch.
    static let retiredDrainTimeout: Duration = .seconds(30)

    // Suspension

    /// iOS freezes a backgrounded app. A timer that spans the freeze wakes
    /// already expired, and a timeout fired that way condemned a path the
    /// app never got to watch: a ping sent just before the lock, or a request
    /// in flight, "timed out" the instant the phone was unlocked and tore
    /// down a tunnel that may well have been fine. A wait that comes back
    /// this much later than asked was frozen, and only counts what it asked.
    static let frozenSlack: Duration = .seconds(2)

    /// Sleep until `d` of the app's own running time has passed.
    static func sleepAwake(for d: Duration) async {
        var left = d
        while left > .zero, !Task.isCancelled {
            let step = min(Duration.seconds(5), left)
            let started = ContinuousClock.now
            try? await Task.sleep(for: step)
            left -= awakeTime(step, took: ContinuousClock.now - started)
        }
    }

    /// The part of a `step`-long wait that the app was running for.
    static func awakeTime(_ step: Duration, took: Duration) -> Duration {
        took > step + frozenSlack ? step : took
    }

    static func dialFailureReason(status: Int?, error: Error) -> String {
        switch status {
        case 502?, 503?:
            return String(localized: "Your computer isn't connected to the relay right now. Make sure it's awake with Biny running, then try again.")
        case let code?:
            return String(localized: "The relay refused the connection (HTTP \(code)).")
        case nil:
            return String(localized: "Couldn't reach the relay: \(error.localizedDescription)")
        }
    }

    private(set) var state: TunnelState = .idle
    private var readyWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var stateObservers: [UUID: @Sendable (TunnelState) -> Void] = [:]

    // Route
    /// The road the ready tunnel is on; nil while it isn't ready.
    private(set) var route: TunnelRoute?
    /// Which direct road (nil on the relay or while not ready).
    private(set) var road: DirectRoad?
    private var routeObservers: [UUID: @Sendable (TunnelRoute?, DirectRoad?) -> Void] = [:]
    private let network = NetworkWatch()
    private var watchingNetwork = false
    private var lastNetwork: NetworkSnapshot?
    /// Network key → when the direct road last failed on it.
    private var lanFailures: [String: ContinuousClock.Instant] = [:]
    /// Network key → the relay's last handshake round trip there.
    private var relayRTTs: [String: (rtt: Duration, at: ContinuousClock.Instant)] = [:]
    /// Network key → when its tailnet road was last found slower than the relay.
    private var tailnetSlow: [String: ContinuousClock.Instant] = [:]
    /// Network key → the tailnet's failures there (see `TailnetBench`).
    private var tailnetBench: [String: TailnetBench] = [:]
    /// Set once in `watchNetwork`, read only in `deinit`.
    private nonisolated(unsafe) var preferenceObserver: (any NSObjectProtocol)?
    /// The ready link runs to the Mac's tailnet address.
    private var onTailnet = false
    /// On the tailnet proper (not the Mac's public address): the road
    /// "Skip Tailscale" in Settings turns off.
    private var onTailscale = false
    /// The ready link is a WebRTC data channel (RTCDirect.swift).
    private var onRTC = false
    /// Network key → when a WebRTC hole failed there, or was slower than the relay.
    private var rtcFailures: [String: ContinuousClock.Instant] = [:]
    /// When the Mac last said it takes no WebRTC offer (an older Biny, or it's off).
    private var rtcRefusedAt: ContinuousClock.Instant?
    /// The direct link's latest round trips (handshake, then heartbeat pings).
    private var directRTTs: [Duration] = []
    private var relayCheck: Task<Void, Never>?
    /// When the current link was installed; nil while there is none.
    private var installedAt: ContinuousClock.Instant?
    /// Foreground/background stamp captured when the link was installed (and
    /// refreshed once `checkAlive()` proves it alive in the foreground).
    private var installPresence = AppPresence.capture()
    private var lanUpgrade: Task<Void, Never>?
    private var tryingDirect = false
    /// The epoch whose dial is on the relay (see `dropRelayDialIfMacNearby`).
    private var relayDialEpoch: Int?
    /// The Mac proved this code was replaced: every dial from now on is pointless.
    private(set) var pairingReplaced = false
    nonisolated let routeSwitch = RouteSwitchMarker()

    /// The tunnel closed on purpose to change roads (relay ⇄ direct) within
    /// the last few seconds; its sockets are about to redial onto the new
    /// one. Readable from the main actor without a hop, so consumers can
    /// treat the close as a blip rather than an outage.
    nonisolated var isSwitchingRoute: Bool { routeSwitch.active }

    // Crypto (set when a dial completes its handshake)
    private var sendStream: AeadStream?
    private var recvStream: AeadStream?
    /// The Mac agreed to binary inner frames in its handshake `hi`.
    private var binaryFrames = false
    /// The Mac agreed to streamed request bodies in its handshake `hi`.
    private var streamedBodies = false
    /// The Mac paces response bodies by our acknowledgements (`rw: 1`).
    private var responseWindow = false
    /// The Mac agreed to strict order (`so: 1`): frames must arrive numbered
    /// with none missing, and its `sync` gets our `synced`.
    private var strictOrder = false
    /// Frames the replay window dropped on this tunnel (logged at 1, 2, 4…).
    private var replayedFrames = 0
    /// The Mac agreed to raw-deflate compressed binary `wmsg` text frames (`gz: 1`).
    private var compressFrames = false
    private var responseAcks = ResponseAcks()

    // Multiplexing
    private var counter = 0
    private var httpCalls: [String: HTTPCall] = [:]
    private var sockets: [String: TunneledSocket] = [:]
    private var pendingOpens: [String: CheckedContinuation<Void, Error>] = [:]
    private var probing = false
    /// Links that went away, not yet reported to the Mac.
    private var drops = LinkDropJournal()
    private var reportingDrops = false
    /// Streamed uploads in flight: request id → body bytes the Mac has acknowledged.
    private var uploads: [String: Int] = [:]
    /// An upload waiting for room in its window.
    private var uploadWaiters: [String: CheckedContinuation<Void, Never>] = [:]
    /// Retired links draining in-flight HTTP calls after a make-before-break route switch.
    private var retiredLinks: [UUID: RetiredLink] = [:]

    private struct RetiredLink {
        let socket: TunnelSocket
        var send: AeadStream
        var recv: AeadStream
        let responseWindow: Bool
        let strictOrder: Bool
        var responseAcks: ResponseAcks
        var calls: [String: HTTPCall]
        var loop: Task<Void, Never>?
        var timer: Task<Void, Never>?
    }

    private struct HTTPCall {
        var head: CheckedContinuation<RelayResponseHead, Error>?
        let body: AsyncThrowingStream<Data, Error>.Continuation
        /// The `hreq` frame was handed to the socket: from here the Mac
        /// may have it, and a teardown leaves its fate unknown.
        var wrote = false
    }

    init(origin: URL, code: String) {
        self.origin = origin
        self.code = code
    }

    deinit {
        if let preferenceObserver { NotificationCenter.default.removeObserver(preferenceObserver) }
    }

    // MARK: State

    func observeState(_ handler: @escaping @Sendable (TunnelState) -> Void) -> UUID {
        let id = UUID()
        stateObservers[id] = handler
        handler(state)
        return id
    }

    func removeObserver(_ id: UUID) { stateObservers[id] = nil }

    /// Called with the current route now and on every change (nil while
    /// the tunnel isn't ready), with which direct road when it is direct.
    func observeRoute(_ handler: @escaping @Sendable (TunnelRoute?, DirectRoad?) -> Void) -> UUID {
        let id = UUID()
        routeObservers[id] = handler
        handler(route, road)
        return id
    }

    func removeRouteObserver(_ id: UUID) { routeObservers[id] = nil }

    private func setState(_ s: TunnelState) {
        Log.relay.info("tunnel state \(String(describing: s)) (epoch \(self.epoch))")
        state = s
        for h in stateObservers.values { h(s) }
        if case .ready = s {
            let waiters = readyWaiters
            readyWaiters = [:]
            waiters.values.forEach { $0.resume() }
        }
    }

    private func setRoute(_ r: TunnelRoute?, road d: DirectRoad? = nil) {
        let d = r == .direct ? d : nil
        guard route != r || road != d else { return }
        route = r
        road = d
        for h in routeObservers.values { h(r, d) }
    }

    // MARK: Connect

    /// The relay and the direct road are dialed at once and the first link
    /// to finish its handshake is used; the other dial is cancelled. A
    /// direct road that answers takes the tunnel; one that is slow or dead
    /// never holds up the relay. (They used to run in turn: every connect
    /// paid for the direct try first, and after the Mac restarted the
    /// phone sat on it while the relay was the road that would answer.)
    /// The direct road is left out off Wi-Fi/Ethernet (a VPN on cellular
    /// checks direct only after the relay is up), without cached
    /// candidates, where it failed a moment ago, and on a network where the
    /// relay was the road last time (`RouteMemory`); `tryDirect` still
    /// looks for the Mac once the relay is ready.
    func connect() async throws {
        switch state {
        case .ready: return
        case .connecting: return try await waitReady()
        case .idle, .closed: break
        }
        if pairingReplaced { throw RelayError.pairingReplaced }
        epoch += 1
        let myEpoch = epoch
        setState(.connecting)
        // The dial is the tunnel's, not the caller's: a request or view
        // task that started it and then went away (a view closed, another
        // Mac picked) used to cancel it in a few ms, and with no teardown
        // to settle it the tunnel sat in `.connecting` with every later
        // request waiting behind it (Discord: Kano, "no road after 2ms").
        try await Task { try await self.dialTunnel(epoch: myEpoch) }.value
    }

    private func dialTunnel(epoch myEpoch: Int) async throws {
        watchNetwork()
        let started = ContinuousClock.now
        let refreshed = network.refresh()
        let net: NetworkSnapshot?
        if let refreshed {
            net = refreshed
        } else {
            net = await network.current(waitingUpTo: .milliseconds(300))
        }
        let plan = directPlan(net)
        // "Tailscale only": the relay is never dialed, so a tailnet that
        // doesn't answer ends the connect with that reason.
        let useRelay = RoutePreference.current.allowsRelay
        Log.relay.info("tunnel dialing (epoch \(myEpoch)) on \(net?.description ?? "no network"): \(plan.note)")
        if !useRelay, plan.direct == nil {
            Log.relay.info("connect (epoch \(myEpoch)): no road — \(plan.note)")
            guard epoch == myEpoch else { throw RelayError.closed("Client disconnected") }
            throw relayFailed(RelayDialFailure.down(Self.tailnetOnlyFailure))
        }

        // No direct dial in the race: the first time the relay fails, the
        // direct road is tried after all (see `DirectProbePlan.afterRelayFailure`).
        let fallback: DirectProbePlan? = plan.direct == nil && useRelay ? fallbackPlan(net) : nil
        let (relayFailures, relayFailureSignal) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        var log: [String] = []
        let winner: Link
        do {
            winner = try await withThrowingTaskGroup(of: RaceResult.self) { group in
                if let direct = plan.direct, let net {
                    group.addTask { .direct(await self.dialDirect(epoch: myEpoch, net: net, plan: direct)) }
                }
                if let fallback, let net {
                    group.addTask {
                        var waiting = relayFailures.makeAsyncIterator()
                        guard await waiting.next() != nil, !Task.isCancelled else { return .fallbackUnused }
                        return .fallback(await self.dialFallback(epoch: myEpoch, net: net, plan: fallback))
                    }
                }
                if useRelay {
                    group.addTask {
                        defer { relayFailureSignal.finish() }
                        do { return .relay(.success(try await self.dialRelay(epoch: myEpoch, onFailure: { relayFailureSignal.yield() }))) } catch { return .relay(.failure(error)) }
                    }
                } else {
                    relayFailureSignal.finish()
                }
                var directOpen = plan.direct != nil || fallback != nil
                var relayFailure: Error?
                var won: Link?
                while won == nil, let result = try await group.next() {
                    let took = ContinuousClock.now - started
                    switch result {
                    case .direct(let link?):
                        log.append("direct \(link.host ?? "?") ok in \(took.ms)")
                        won = link
                    case .direct(nil):
                        log.append("direct failed in \(took.ms)")
                        directOpen = false
                        if let relayFailure { throw relayFailure }
                        if !useRelay { throw RelayDialFailure.down(Self.tailnetOnlyFailure) }
                    case .fallback(let link?):
                        log.append("direct fallback \(link.host ?? "?") ok in \(took.ms)")
                        won = link
                    case .fallback(nil):
                        log.append("direct fallback failed in \(took.ms)")
                        directOpen = false
                        if let relayFailure { throw relayFailure }
                    case .fallbackUnused:
                        // The relay ended without being down (it connected, or the pairing was replaced).
                        directOpen = plan.direct != nil && directOpen
                    case .relay(.success(let link)):
                        log.append("relay ok in \(took.ms)")
                        won = link
                    case .relay(.failure(let error)):
                        log.append(plan.direct == nil && directOpen && Self.relayIsDown(error) ? "relay failed in \(took.ms), direct fallback still dialing" : "relay failed in \(took.ms)")
                        relayFailure = error
                        // Only a relay that is down sends the connect to the
                        // fallback; a replaced pairing or a teardown ends it.
                        if !directOpen || (plan.direct == nil && !Self.relayIsDown(error)) { throw error }
                    }
                }
                group.cancelAll()
                // The loser may have finished in the same instant: close it.
                while let late = try? await group.next() {
                    switch late {
                    case .direct(let link?): link.cancel(); log.append("direct also ok (closed)")
                    case .relay(.success(let link)): link.cancel(); log.append("relay also ok (closed)")
                    case .fallback(let link?): link.cancel(); log.append("direct fallback also ok (closed)")
                    case .direct(nil), .fallback(nil): log.append("direct cancelled")
                    case .fallbackUnused: break
                    case .relay(.failure): log.append("relay cancelled")
                    }
                }
                guard let won else { throw relayFailure ?? RelayDialFailure.cancelled }
                return won
            }
        } catch {
            Log.relay.info("connect (epoch \(myEpoch)): no road after \((ContinuousClock.now - started).ms) — \(log.joined(separator: ", "))")
            guard epoch == myEpoch else { throw RelayError.closed("Client disconnected") }
            throw relayFailed(error)
        }
        // A teardown that raced the dial's last step loses to the teardown.
        guard epoch == myEpoch else {
            winner.cancel()
            throw RelayError.closed("Client disconnected")
        }
        Log.relay.info("connect (epoch \(myEpoch)): \(winner.route.rawValue) in \((ContinuousClock.now - started).ms) — \(log.joined(separator: ", "))")
        install(winner)
    }

    private enum RaceResult: Sendable {
        case direct(Link?)
        /// The direct road tried after the relay failed (no direct dial raced it).
        case fallback(Link?)
        /// The relay ended without failing, so the fallback never dialed.
        case fallbackUnused
        case relay(Result<Link, Error>)
    }

    /// What the relay failing on this connect falls back to, if anything.
    private func fallbackPlan(_ net: NetworkSnapshot?) -> DirectProbePlan? {
        let pref = RoutePreference.current
        guard pref.allowsDirect, let net, let candidates = LanCandidateStore.load(code: code) else { return nil }
        return DirectProbePlan.afterRelayFailure(net, candidates, allowsTailnet: pref.allowsTailnet)
    }

    /// The Mac's last candidates, less the tailnet when Settings skips it
    /// (its public addresses stay: they are not Tailscale's).
    private func directCandidates() -> LanCandidates? {
        guard let c = LanCandidateStore.load(code: code) else { return nil }
        switch RoutePreference.current {
        case .tailnetOnly: return c.tailnetAlone
        case let pref: return pref.allowsTailnet ? c : c.withoutTailnet()
        }
    }

    /// Why a "Tailscale only" connect found no road.
    static let tailnetOnlyFailure = String(localized: "Tailscale only: the Mac didn't answer on its Tailscale address. Check that Tailscale is on, on the phone and on the Mac.")

    private static func relayIsDown(_ error: Error) -> Bool {
        if case .down? = error as? RelayDialFailure { return true }
        return false
    }

    /// Whether this connect races a direct dial, and why (for the log).
    private struct DirectPlan {
        struct Dial { let candidates: LanCandidates; let remembered: String? }
        let direct: Dial?
        let note: String
    }

    private func directPlan(_ net: NetworkSnapshot?) -> DirectPlan {
        guard RoutePreference.current.allowsDirect else { return DirectPlan(direct: nil, note: "relay only (set in Settings)") }
        if RoutePreference.current == .tailnetOnly {
            // Every network may reach the tailnet (a split-tunnel Tailscale
            // rides cellular), and there is no relay to prefer or remember.
            guard let candidates = directCandidates() else {
                return DirectPlan(direct: nil, note: "Tailscale only (set in Settings), but the Mac's Tailscale addresses aren't known yet")
            }
            guard let net, net.online else { return DirectPlan(direct: nil, note: "Tailscale only (set in Settings), offline") }
            let remembered = RouteMemory.last(code: code, network: net.key)?.host.flatMap { h in candidates.tailnet.contains(h) ? h : nil }
            return DirectPlan(direct: .init(candidates: candidates, remembered: remembered), note: "Tailscale only (set in Settings): \(remembered ?? candidates.tailnet.joined(separator: ", ")):\(candidates.port)")
        }
        guard let candidates = directCandidates() else { return DirectPlan(direct: nil, note: "relay (the Mac's addresses aren't known yet)") }
        guard let net, net.local else {
            return DirectPlan(direct: nil, note: "relay (not on Wi-Fi/Ethernet or a VPN\(candidates.remote.isEmpty ? "" : "; the internet road (\(candidates.remote.joined(separator: ", "))) is checked once ready"))")
        }
        if let failed = lanFailures[net.key], ContinuousClock.now - failed < Self.lanFailureMemory {
            return DirectPlan(direct: nil, note: "relay (direct failed on this network \((ContinuousClock.now - failed).ms) ago)")
        }
        // A VPN on cellular rarely reaches the Mac, and a proxy app answers
        // TCP for any address, so a direct try there could hold a connect
        // for seconds. The relay first; `tryDirect` moves over once ready.
        if net.tunnelOnly { return DirectPlan(direct: nil, note: "relay first (VPN on cellular; direct is checked once ready)") }
        let effectiveCandidates: LanCandidates
        if net.hotspotOnly {
            let matched = net.hotspotCandidates(candidates)
            guard !matched.isEmpty else {
                return DirectPlan(direct: nil, note: "relay (hotspot active, no Mac address on hotspot subnet yet; direct is checked once ready)")
            }
            effectiveCandidates = LanCandidates(port: candidates.port, hosts: matched, tailnet: candidates.tailnet, publicHosts: candidates.publicHosts)
        } else {
            effectiveCandidates = candidates
        }
        let last = RouteMemory.last(code: code, network: net.key)
        if let last, last.route == .relay {
            return DirectPlan(direct: nil, note: "relay (the road last time on this network, \(last.age); direct is checked once ready)")
        }
        let remembered = last?.host.flatMap { h in effectiveCandidates.allHosts.contains(h) ? h : nil }
        let order = remembered.map { "direct via \($0) (last time on this network)" } ?? "direct probe \(effectiveCandidates.allHosts.joined(separator: ", ")):\(effectiveCandidates.port)"
        return DirectPlan(direct: .init(candidates: effectiveCandidates, remembered: remembered), note: "racing \(order) against the relay")
    }

    private var relayURL: URL? {
        let token = RelayCrypto.routingToken(code: code)
        var comps = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        comps.scheme = comps.scheme == "http" ? "ws" : "wss"
        comps.setRelayPath("/c/\(token)/__biny_e2e__")
        comps.query = nil
        return comps.url
    }

    /// The relay answers the upgrade itself; a 502 means the Mac is not on
    /// the relay right now. A Mac that was asleep or whose connection just
    /// dropped dials back in within seconds, so try again briefly before
    /// giving up. Surfaced raw, a refused upgrade reads as iOS's "There was
    /// a bad response from the server." and says nothing.
    /// `onFailure` hears every failed attempt, the first one before any retry.
    private func dialRelay(epoch myEpoch: Int, onFailure: (@Sendable () -> Void)? = nil) async throws -> Link {
        guard let url = relayURL else { throw RelayDialFailure.invalidPairing }
        relayDialEpoch = myEpoch
        var attempt = 0
        while true {
            do {
                return try await dial(url, route: .relay, timeout: Self.relayHandshakeTimeout)
            } catch DialError.unreachable(let status, let error) {
                guard epoch == myEpoch, !Task.isCancelled else { throw RelayDialFailure.cancelled }
                onFailure?()
                if attempt < Self.dialRetryDelays.count {
                    Log.relay.info("tunnel dial failed (status \(status.map(String.init) ?? "none")): \(error.localizedDescription); retrying")
                    try? await Task.sleep(for: Self.dialRetryDelays[attempt])
                    attempt += 1
                    guard epoch == myEpoch, !Task.isCancelled else { throw RelayDialFailure.cancelled }
                    continue
                }
                throw RelayDialFailure.down(Self.dialFailureReason(status: status, error: error))
            } catch DialError.replaced {
                guard epoch == myEpoch else { throw RelayDialFailure.cancelled }
                throw RelayDialFailure.replaced
            } catch DialError.failed(let reason) {
                guard epoch == myEpoch else { throw RelayDialFailure.cancelled }
                onFailure?()
                throw RelayDialFailure.down(reason)
            } catch {
                // Cancelled: by a teardown, or the direct road won the race.
                throw RelayDialFailure.cancelled
            }
        }
    }

    /// Why the relay dial gave up, settled by `connect` once the direct
    /// road has had its say too.
    private enum RelayDialFailure: Error {
        case invalidPairing
        case replaced
        case down(String)
        case cancelled
    }

    /// Both roads failed: the relay's failure is the one the app hears.
    private func relayFailed(_ failure: Error) -> Error {
        switch failure as? RelayDialFailure {
        case .invalidPairing?:
            fail("Invalid pairing", cause: .handshake)
            return RelayError.invalidPairing
        case .replaced?:
            pairingReplaced = true
            fail(RelayError.pairingReplaced.localizedDescription, cause: .handshake, detail: "pairing replaced")
            return RelayError.pairingReplaced
        case .down(let reason)?:
            // Both roads are down, so the direct failure that sent this
            // dial to the relay proves nothing any more (often the Mac
            // was restarting). Remembering it kept the phone on a dead
            // relay for minutes while the Mac sat on the same Wi-Fi; only
            // a relaunch, which forgets it, got through.
            lanFailures.removeAll()
            fail(reason, cause: .dialFailed)
            return RelayError.closed(reason)
        case .cancelled?, nil:
            // Called only while this connect's epoch stands, so no teardown
            // settled the waiters: settle them here, or the tunnel would
            // stay `.connecting` for good.
            if case .connecting = state {
                fail(String(localized: "Encrypted relay connection was interrupted"), cause: .dialFailed, detail: "relay dial cancelled: \(String(describing: failure))")
            }
            return RelayError.closed("Client disconnected")
        }
    }

    /// The direct side of the connect's race, or nil to leave it to the
    /// relay. Never throws: anything wrong here just means "not now".
    /// The address that worked last time on this network is dialed at
    /// once, without probing the others first.
    private func dialDirect(epoch myEpoch: Int, net: NetworkSnapshot, plan: DirectPlan.Dial) async -> Link? {
        let candidates = plan.candidates
        let started = ContinuousClock.now
        let dialPresence = AppPresence.capture()
        var reach: LanReach
        if let host = plan.remembered {
            reach = LanReach(host: host, tailnet: candidates.remote.contains(host))
            if reach.tailnet, tailnetLeftOut(net) { return nil }
        } else {
            guard let found = await LanProbe.reach(candidates, timeout: Self.probeTimeout(net), overCellular: net.allowsCellularDirect, lanOnly: tailnetLeftOut(net)) else {
                guard !Task.isCancelled else { return nil }
                let suspended = AppPresence.wasBackgrounded(since: dialPresence)
                Log.relay.info("route: Mac not reachable on the LAN (\(candidates.allHosts.joined(separator: ", ")):\(candidates.port)), probed in \((ContinuousClock.now - started).ms)\(suspended ? " (suspended)" : "")")
                if !suspended { noteLanFailure(net) }
                return nil
            }
            reach = found
        }
        while true {
            let host = reach.host
            guard epoch == myEpoch, !Task.isCancelled, let url = candidates.url(host: host) else { return nil }
            do {
                var link = try await dial(url, route: .direct, timeout: Self.handshakeTimeout(net, tailnet: reach.tailnet), overCellular: net.allowsCellularDirect)
                link.tailnet = reach.tailnet
                link.host = host
                lanFailures[net.key] = nil
                if reach.tailnet, RoutePreference.current.allowsRelay, !RouteChoice.preferTailnet(tailnetRTT: link.rtt, relayRTT: relayRTT(net)) {
                    Log.relay.info("route: relay (\(candidates.roadLabel(host)) \(host) answers in \(link.rtt), the relay in \(self.relayRTT(net).map(String.init(describing:)) ?? "?"))")
                    tailnetSlow[net.key] = .now
                    link.cancel()
                    return nil
                }
                Log.relay.info("route: direct via \(host):\(candidates.port) in \(ContinuousClock.now - started) (rtt \(link.rtt)\(reach.tailnet ? ", \(candidates.roadLabel(host))" : ""))")
                return link
            } catch {
                guard epoch == myEpoch, !Task.isCancelled else { return nil }
                let suspended = AppPresence.wasBackgrounded(since: dialPresence)
                Log.relay.info("route: direct handshake with \(host) failed after \((ContinuousClock.now - started).ms)\(suspended ? " (suspended)" : ""): \(Self.describe(error))")
                if !suspended {
                    if plan.remembered == host { RouteMemory.forget(code: code, network: net.key) }
                    if let next = await tailnetAfterLanMiss(reach, candidates, net: net, overCellular: net.allowsCellularDirect, leftOut: tailnetLeftOut(net)),
                       epoch == myEpoch, !Task.isCancelled {
                        reach = next
                        continue
                    }
                    noteLanFailure(net)
                    if reach.tailnet { benchTailnet(net, lived: nil) }
                }
                return nil
            }
        }
    }

    /// The tailnet probed alone after a LAN host took the probe but failed
    /// the handshake (`LanCandidates.tailnetRetry`), or nil.
    private func tailnetAfterLanMiss(_ failed: LanReach, _ candidates: LanCandidates, net: NetworkSnapshot, overCellular: Bool, leftOut: Bool) async -> LanReach? {
        guard let retry = candidates.tailnetRetry(after: failed, tailnetLeftOut: leftOut) else { return nil }
        Log.relay.info("route: \(failed.host) took the probe but not the handshake (a proxy VPN?); trying the internet road \(retry.remote.joined(separator: ", "))")
        return await LanProbe.reach(retry, timeout: Self.probeTimeout(net), overCellular: overCellular)
    }

    private static func probeTimeout(_ net: NetworkSnapshot) -> Duration {
        net.tunnelOnly || net.tailnetOnly ? tunnelProbeTimeout : lanProbeTimeout
    }

    /// A tailnet handshake crosses the internet (often an ocean, or a DERP
    /// relay) even from Wi-Fi, so it gets the tunnel's longer wait.
    static func handshakeTimeout(_ net: NetworkSnapshot, tailnet: Bool) -> Duration {
        tailnet || net.tunnelOnly || net.tailnetOnly ? tunnelHandshakeTimeout : lanHandshakeTimeout
    }

    /// The direct road tried because the relay failed on a connect that
    /// raced none (`fallbackPlan`). Nil when the Mac doesn't answer there either.
    private func dialFallback(epoch myEpoch: Int, net: NetworkSnapshot, plan: DirectProbePlan) async -> Link? {
        let started = ContinuousClock.now
        guard epoch == myEpoch, !Task.isCancelled else { return nil }
        Log.relay.info("route: the relay failed; trying direct (\(plan.candidates.allHosts.joined(separator: ", ")):\(plan.candidates.port))")
        guard var reach = await LanProbe.reach(plan.candidates, timeout: Self.probeTimeout(net), overCellular: plan.overCellular, lanOnly: plan.lanOnly) else {
            if !Task.isCancelled { Log.relay.info("route: no direct answer either, probed in \((ContinuousClock.now - started).ms)") }
            return nil
        }
        while true {
            let host = reach.host
            guard epoch == myEpoch, !Task.isCancelled, let url = plan.candidates.url(host: host) else { return nil }
            do {
                var link = try await dial(url, route: .direct, timeout: Self.handshakeTimeout(net, tailnet: reach.tailnet), overCellular: plan.overCellular)
                link.tailnet = reach.tailnet
                link.host = host
                lanFailures[net.key] = nil
                // The relay is down: a tailnet slower than it is still the faster road.
                if reach.tailnet { tailnetSlow[net.key] = nil }
                Log.relay.info("route: direct via \(host):\(plan.candidates.port) after the relay failed, in \((ContinuousClock.now - started).ms) (rtt \(link.rtt)\(reach.tailnet ? ", \(plan.candidates.roadLabel(host))" : ""))")
                return link
            } catch {
                guard epoch == myEpoch, !Task.isCancelled else { return nil }
                Log.relay.info("route: direct handshake with \(host) after the relay failed: \(Self.describe(error))")
                if let next = await tailnetAfterLanMiss(reach, plan.candidates, net: net, overCellular: plan.overCellular, leftOut: plan.lanOnly),
                   epoch == myEpoch, !Task.isCancelled {
                    reach = next
                    continue
                }
                return nil
            }
        }
    }

    private func noteLanFailure(_ net: NetworkSnapshot) {
        lanFailures[net.key] = .now
    }

    /// The relay's round trip on this network, while it is recent enough to count.
    private func relayRTT(_ net: NetworkSnapshot) -> Duration? {
        guard let r = relayRTTs[net.key], ContinuousClock.now - r.at < Self.relayRTTMaxAge else { return nil }
        return r.rtt
    }

    /// The internet road (the tailnet, the Mac's public addresses) is left
    /// out of the direct checks on this network: slower than the relay a
    /// moment ago, or benched after failing (`TailnetBench`). The Settings
    /// switch that skips Tailscale drops its addresses from the candidates
    /// instead (`directCandidates`), so the public ones stay.
    private func tailnetLeftOut(_ net: NetworkSnapshot) -> Bool {
        // "Tailscale only" has no other road to leave it out for.
        if RoutePreference.current == .tailnetOnly { return false }
        if tailnetBench[net.key]?.benched(now: .now) == true { return true }
        guard let at = tailnetSlow[net.key] else { return false }
        return ContinuousClock.now - at < Self.tailnetSlowMemory
    }

    /// A tailnet road failed here: leave it out for a while, longer each
    /// time in a row. Without this a phone whose tailnet reached the Mac
    /// only through a far DERP server fell back to the relay, then switched
    /// to the tailnet again at the next direct check, and failed again.
    private func benchTailnet(_ net: NetworkSnapshot, lived: Duration?) {
        var bench = tailnetBench[net.key] ?? TailnetBench()
        bench.strike(now: .now, lived: lived)
        tailnetBench[net.key] = bench
        let left = bench.until.map { $0 - ContinuousClock.now } ?? .zero
        Log.relay.info("route: tailnet failed on this network (\(bench.strikes) in a row); left out for \(left)")
    }

    private func waitReady() async throws {
        if case .ready = state { return }
        if case .closed(let reason) = state { throw RelayError.closed(reason) }
        try Task.checkCancellation()
        let waiterID = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    c.resume(throwing: CancellationError())
                } else if case .ready = state {
                    c.resume()
                } else if case .closed(let reason) = state {
                    c.resume(throwing: RelayError.closed(reason))
                } else {
                    readyWaiters[waiterID] = c
                }
            }
        } onCancel: {
            Task { [weak self] in await self?.cancelReadyWaiter(waiterID) }
        }
    }

    private func cancelReadyWaiter(_ id: UUID) {
        readyWaiters.removeValue(forKey: id)?.resume(throwing: CancellationError())
    }

    private func cancelUploadWaiter(_ id: String) {
        uploadWaiters.removeValue(forKey: id)?.resume()
    }

    func close() {
        for id in Array(retiredLinks.keys) {
            finishRetiredLink(id, reason: "Client disconnected")
        }
        teardown(reason: "Client disconnected", cause: .client)
    }

    /// `unresponsive`: the link stopped answering while the app watched it
    /// (heartbeat, stalled request), not just a socket found dead on resume.
    /// `detail`: what the log and the Mac get beyond the user-facing reason.
    private func fail(_ reason: String, cause: LinkDropCause, detail: String? = nil, unresponsive: Bool = false) {
        Log.relay.error("tunnel failed [\(cause.rawValue)]: \(detail ?? reason)")
        // A link iOS aborted while the app was frozen says nothing about the
        // road: counted as a flap, it put the phone on the relay for three
        // minutes after every quick look away from the app.
        let frozen = cause == .suspended || cause == .resumeCheck
        let flapped = !frozen && Self.directLinkFlapped(route: route, installedAt: installedAt, now: .now)
        if let since = installedAt, flapped, let net = network.current {
            Log.relay.info("route: direct link died \(ContinuousClock.now - since) after its handshake; relay on this network for now")
            noteLanFailure(net)
            RouteMemory.forget(code: code, network: net.key)
        }
        if route == .direct, onTailnet, flapped || unresponsive, !routeSwitch.active,
           let since = installedAt, let net = network.current {
            benchTailnet(net, lived: ContinuousClock.now - since)
        }
        if route == .direct, onRTC, flapped || unresponsive, !routeSwitch.active, let net = network.current {
            Log.relay.info("route: WebRTC hole failed on this network; left out for \(Self.rtcFailureMemory)")
            rtcFailures[net.key] = .now
        }
        teardown(reason: reason, cause: cause, detail: detail)
    }

    /// `cause` says why, for the log and the Mac (see `LinkDropCause`).
    private func teardown(reason: String, cause: LinkDropCause, detail: String? = nil) {
        let lived = installedAt.map { ContinuousClock.now - $0 }
        let dropped = LinkDrop(
            at: Date(),
            cause: cause,
            detail: detail ?? reason,
            route: route?.rawValue ?? "none",
            lived: lived.map { Double($0.components.seconds) + Double($0.components.attoseconds) / 1e18 },
            network: (network.current ?? lastNetwork)?.description ?? "unknown"
        )
        if lived != nil || cause == .dialFailed || cause == .handshake { drops.record(dropped) }
        epoch += 1
        dialing.values.forEach { $0.cancel() }
        dialing = [:]
        receiveLoop?.cancel()
        receiveLoop = nil
        heartbeat?.cancel()
        heartbeat = nil
        lanUpgrade?.cancel()
        lanUpgrade = nil
        relayCheck?.cancel()
        relayCheck = nil
        onTailnet = false
        onTailscale = false
        onRTC = false
        directRTTs = []
        socket?.close(normal: true)
        socket = nil
        sendStream = nil
        recvStream = nil
        binaryFrames = false
        streamedBodies = false
        responseWindow = false
        strictOrder = false
        compressFrames = false
        responseAcks = ResponseAcks()
        uploads = [:]
        let uploading = uploadWaiters
        uploadWaiters = [:]
        uploading.values.forEach { $0.resume() }
        let waiters = readyWaiters
        readyWaiters = [:]
        waiters.values.forEach { $0.resume(throwing: RelayError.closed(reason)) }
        let wrote = httpCalls.values.filter(\.wrote).count
        Log.relay.info("tunnel teardown [\(cause.rawValue)] \(dropped.route), up \(lived.map { "\($0.ms)" } ?? "-"): \(detail ?? reason); dropping \(self.httpCalls.count) requests (\(wrote) already sent, \(self.httpCalls.count - wrote) not yet), \(self.pendingOpens.count) pending opens, \(self.sockets.count) sockets")
        // A request whose frame never went out is `unsent` (the caller may
        // send it again); one that did may have reached the Mac, and only
        // a caller holding an idempotency key can safely send it again.
        let calls = httpCalls
        httpCalls = [:]
        let opens = pendingOpens
        pendingOpens = [:]
        let openSockets = sockets
        sockets = [:]
        installedAt = nil
        setRoute(nil)
        setState(.closed(reason))
        for (_, call) in calls {
            let error = call.wrote ? RelayError.closed(reason) : RelayError.unsent(reason)
            call.head?.resume(throwing: error)
            call.body.finish(throwing: error)
        }
        for (_, c) in opens { c.resume(throwing: RelayError.closed(reason)) }
        for (_, s) in openSockets { s._finish() }
    }

    /// Make-before-break route switch: detaches the current socket and already-sent
    /// HTTP calls into a background drain loop (capped at `retiredDrainTimeout`) so
    /// the new link installs immediately without dropping active HTTP responses.
    private func retireCurrentLink(reason: String, cause: LinkDropCause) {
        guard let oldSocket = socket, let oldSend = sendStream, let oldRecv = recvStream else {
            teardown(reason: reason, cause: cause)
            return
        }
        // Partition before resuming anything: if no call has been written yet,
        // `teardown` resumes every unsent call once. Resuming unsent calls here
        // and then falling through to `teardown` double-resumed CheckedContinuation
        // and crashed with SIGTRAP (TestFlight 1.69 202612101123).
        var draining: [String: HTTPCall] = [:]
        var unsent: [HTTPCall] = []
        for (id, call) in httpCalls {
            if call.wrote {
                draining[id] = call
            } else {
                unsent.append(call)
            }
        }
        guard !draining.isEmpty else {
            teardown(reason: reason, cause: cause)
            return
        }
        httpCalls = [:]
        for call in unsent {
            let err = RelayError.unsent(reason)
            call.head?.resume(throwing: err)
            call.body.finish(throwing: err)
        }
        let lived = installedAt.map { ContinuousClock.now - $0 }
        let dropped = LinkDrop(
            at: Date(),
            cause: cause,
            detail: "\(reason) (draining \(draining.count) request(s))",
            route: route?.rawValue ?? "none",
            lived: lived.map { Double($0.components.seconds) + Double($0.components.attoseconds) / 1e18 },
            network: (network.current ?? lastNetwork)?.description ?? "unknown"
        )
        if lived != nil { drops.record(dropped) }
        epoch += 1
        dialing.values.forEach { $0.cancel() }
        dialing = [:]
        receiveLoop?.cancel()
        receiveLoop = nil
        heartbeat?.cancel()
        heartbeat = nil
        lanUpgrade?.cancel()
        lanUpgrade = nil
        relayCheck?.cancel()
        relayCheck = nil
        onTailnet = false
        onTailscale = false
        onRTC = false
        directRTTs = []
        let rid = UUID()
        retiredLinks[rid] = RetiredLink(
            socket: oldSocket,
            send: oldSend,
            recv: oldRecv,
            responseWindow: responseWindow,
            strictOrder: strictOrder,
            responseAcks: responseAcks,
            calls: draining
        )
        socket = nil
        sendStream = nil
        recvStream = nil
        binaryFrames = false
        streamedBodies = false
        responseWindow = false
        strictOrder = false
        compressFrames = false
        responseAcks = ResponseAcks()
        uploads = [:]
        let pendingUploads = uploadWaiters
        uploadWaiters = [:]
        pendingUploads.values.forEach { $0.resume() }
        let waiters = readyWaiters
        readyWaiters = [:]
        waiters.values.forEach { $0.resume(throwing: RelayError.closed(reason)) }
        let opens = pendingOpens
        pendingOpens = [:]
        let openSockets = sockets
        sockets = [:]
        Log.relay.info("tunnel retire [\(cause.rawValue)] \(dropped.route), up \(lived.map { "\($0.ms)" } ?? "-"): draining \(draining.count) request(s), closing \(opens.count) pending opens, \(openSockets.count) sockets")
        for (_, c) in opens { c.resume(throwing: RelayError.closed(reason)) }
        for (_, s) in openSockets { s._finish() }
        installedAt = nil
        setRoute(nil)
        setState(.closed(reason))

        retiredLinks[rid]?.timer = Task { [weak self] in
            await Self.sleepAwake(for: Self.retiredDrainTimeout)
            await self?.finishRetiredLink(rid, reason: reason)
        }
        retiredLinks[rid]?.loop = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await oldSocket.receive()
                    guard let self else { break }
                    let keepGoing = await self.handleRetired(rid, message: message, reason: reason)
                    if !keepGoing { break }
                } catch {
                    break
                }
            }
            await self?.finishRetiredLink(rid, reason: reason)
        }
    }

    private func sendRetired(_ rid: UUID, frame: [String: Any]) {
        guard var retired = retiredLinks[rid] else { return }
        let plaintext = InnerFrame.encode(frame, binary: false)
        guard let sealed = try? retired.send.seal(plaintext) else { return }
        retiredLinks[rid] = retired
        retired.socket.send(.data(sealed)) { _ in }
    }

    private func handleRetired(_ rid: UUID, message: URLSessionWebSocketTask.Message, reason: String) -> Bool {
        guard var retired = retiredLinks[rid] else { return false }
        guard case .data(let data) = message else { return true }
        let plaintext: Data?
        do {
            plaintext = try retired.strictOrder ? retired.recv.openInOrder(data) : retired.recv.open(data)
        } catch {
            return false
        }
        guard let plaintext else {
            retiredLinks[rid] = retired
            return true
        }
        guard let frame = try? InnerFrame.decode(plaintext), let t = frame["t"] as? String else {
            return false
        }
        if t == "sync" {
            retiredLinks[rid] = retired
            sendRetired(rid, frame: ["t": "synced"])
            return true
        }
        guard let id = frame["id"].map({ String(describing: $0) }) else {
            retiredLinks[rid] = retired
            return true
        }
        var ackBytes: Int?
        switch t {
        case "hres":
            if var call = retired.calls[id] {
                let status = (frame["status"] as? Int) ?? 200
                var headers: [String: String] = [:]
                if let h = frame["headers"] as? [String: Any] {
                    for (k, v) in h { headers[k.lowercased()] = String(describing: v) }
                }
                call.head?.resume(returning: RelayResponseHead(status: status, headers: headers))
                call.head = nil
                retired.calls[id] = call
            }
        case "hchunk":
            if let bytes = frame["b"] as? Data {
                if retired.responseWindow { ackBytes = retired.responseAcks.received(bytes.count) }
                retired.calls[id]?.body.yield(bytes)
            }
        case "hend":
            if retired.responseWindow { ackBytes = retired.responseAcks.flush() }
            if let call = retired.calls.removeValue(forKey: id) {
                call.head?.resume(throwing: RelayError.upstream("Upstream ended before response head"))
                call.body.finish()
            }
        case "herr":
            if retired.responseWindow { ackBytes = retired.responseAcks.flush() }
            if let call = retired.calls.removeValue(forKey: id) {
                let msg = frame["message"] as? String ?? "Upstream error"
                call.head?.resume(throwing: RelayError.upstream(msg))
                call.body.finish(throwing: RelayError.upstream(msg))
            }
        default:
            break
        }
        let empty = retired.calls.isEmpty
        retiredLinks[rid] = retired
        if let ackBytes { sendRetired(rid, frame: ["t": "hrack", "n": ackBytes]) }
        if empty {
            finishRetiredLink(rid, reason: reason)
            return false
        }
        return true
    }

    private func finishRetiredLink(_ rid: UUID, reason: String) {
        guard let retired = retiredLinks.removeValue(forKey: rid) else { return }
        retired.loop?.cancel()
        retired.timer?.cancel()
        retired.socket.close(normal: true)
        for (_, call) in retired.calls {
            let err = RelayError.closed(reason)
            call.head?.resume(throwing: err)
            call.body.finish(throwing: err)
        }
    }

    // MARK: Dial

    /// A WebSocket that has completed the handshake: the keys are agreed and
    /// both sides have proven they hold the pairing code.
    private struct Link: Sendable {
        let socket: TunnelSocket
        let route: TunnelRoute
        let send: AeadStream
        let recv: AeadStream
        let binary: Bool
        let streamedBodies: Bool
        let responseWindow: Bool
        let strictOrder: Bool
        let compress: Bool
        /// From sending our hello to the Mac's: one round trip to the Mac.
        let rtt: Duration
        /// Dialled to the Mac's tailnet address.
        var tailnet = false
        /// The Mac's address it was dialled to (direct only).
        var host: String?
        /// Over a WebRTC data channel (RTCDirect.swift), a hole punched
        /// through both NATs.
        var rtc = false

        func cancel() {
            socket.close(normal: true)
        }
    }

    private enum DialError: Error {
        /// The upgrade never happened (refused, unreachable); worth a retry.
        case unreachable(status: Int?, Error)
        /// The socket opened but the handshake did not complete.
        case failed(String)
        /// The Mac proved it replaced this pairing code.
        case replaced
    }

    private static func describe(_ error: Error) -> String {
        switch error {
        case DialError.unreachable(let status, let e): "unreachable (status \(status.map(String.init) ?? "none")): \(e.localizedDescription)"
        case DialError.failed(let m): m
        case DialError.replaced: "pairing replaced"
        default:
            // The domain and code tell "connection lost" (-1005), a reset
            // (POSIX 54) and a timeout apart in the drop journal.
            "\(error.localizedDescription) (\((error as NSError).domain) \((error as NSError).code))"
        }
    }

    /// Open `url` and run the handshake over it, relay or direct alike.
    /// Cancelled by a teardown while in flight.
    /// The dial settles by `timeout` (plus `dialDeadlineSlack`) even when
    /// URLSession never ends a handshake it was told to cancel, and on the
    /// relay a second attempt joins after `relayHedgeDelay` (see HedgedDial.swift).
    private func dial(_ url: URL, route: TunnelRoute, timeout: Duration, overCellular: Bool = false) async throws -> Link {
        let code = code
        let attempts = route == .relay ? Self.relayDialAttempts : 1
        let attempt = Task {
            do {
                return try await HedgedDial.run(
                    attempts: attempts,
                    stagger: Self.relayHedgeDelay,
                    deadline: timeout + Self.dialDeadlineSlack,
                    discard: { $0.cancel() },
                    onLaunch: { n in if n > 0 { Log.relay.info("\(route.rawValue) handshake slow; trying a second connection alongside") } }
                ) { _ in
                    try await Self.handshake(url: url, code: code, route: route, timeout: timeout, overCellular: overCellular)
                }
            } catch is HedgedDial.Timeout {
                throw DialError.failed(route == .relay ? String(localized: "Encrypted relay connection timed out") : String(localized: "Direct connection timed out"))
            }
        }
        let id = UUID()
        dialing[id] = attempt
        defer { dialing[id] = nil }
        // The connect's race cancels the losing road's dial.
        return try await withTaskCancellationHandler {
            try await attempt.value
        } onCancel: {
            attempt.cancel()
        }
    }

    private nonisolated static func handshake(url: URL, code: String, route: TunnelRoute, timeout: Duration, overCellular: Bool) async throws -> Link {
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 20
        // The Mac's LAN address means nothing over bare cellular; through a
        // VPN riding cellular it can (see NetworkSnapshot.tunnelOnly).
        if route == .direct, !overCellular { config.allowsCellularAccess = false }
        let session = URLSession(configuration: config)
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 64 * 1024 * 1024
        return try await handshake(socket: WebSocketTunnel(task: task, session: session), code: code, route: route, timeout: timeout) {
            task.resume()
        }
    }

    /// The E2E handshake over an open (or opening, `start`) socket.
    private nonisolated static func handshake(socket: TunnelSocket, code: String, route: TunnelRoute, timeout: Duration, start: @Sendable () -> Void = {}) async throws -> Link {
        let timedOut = Flag()
        let watchdog = Task {
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled else { return }
            timedOut.set()
            socket.close(normal: false)
        }
        defer { watchdog.cancel() }
        let closed = route == .relay ? String(localized: "Relay tunnel closed") : String(localized: "Direct connection closed")
        do {
            return try await withTaskCancellationHandler {
                start()
                // First frame on the wire is our handshake hello.
                let eph = P256.KeyAgreement.PrivateKey()
                let myNonce = RelayCrypto.randomNonce16()
                let hi: [String: Any] = [
                    "t": "hi",
                    "epk": Base64URL.encode(eph.publicKey.x963Representation),
                    "n": Base64URL.encode(myNonce),
                    InnerFrame.binaryField: 1,
                    InnerFrame.streamedBodiesField: 1,
                    InnerFrame.responseWindowField: 1,
                    InnerFrame.strictOrderField: 1,
                    InnerFrame.compressField: 1,
                ]
                do {
                    try await socket.send(.string(json(hi)))
                } catch {
                    throw DialError.unreachable(status: socket.upgradeStatus, error)
                }
                let helloSent = ContinuousClock.now
                while true {
                    let message: URLSessionWebSocketTask.Message
                    do { message = try await socket.receive() } catch {
                        Log.relay.error("tunnel receive failed during handshake: \(error.localizedDescription)")
                        throw DialError.failed(closed)
                    }
                    // Anything but the handshake before it completes is stray.
                    guard case .string(let text) = message,
                          let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                          let t = obj["t"] as? String else { continue }
                    switch t {
                    case "hi":
                        let rtt = ContinuousClock.now - helloSent
                        guard let epk = (obj["epk"] as? String).flatMap(Base64URL.decode),
                              let n = (obj["n"] as? String).flatMap(Base64URL.decode),
                              let cr = (obj["cr"] as? String).flatMap(Base64URL.decode) else {
                            throw DialError.failed("Malformed handshake")
                        }
                        let k: RelayCrypto.SessionKeys
                        do {
                            k = try RelayCrypto.deriveSessionKeys(
                                privateKey: eph,
                                peerPublicKeyRaw: epk,
                                code: code,
                                initiatorPublicKeyRaw: eph.publicKey.x963Representation,
                                responderPublicKeyRaw: epk,
                                initiatorNonce: myNonce,
                                responderNonce: n
                            )
                        } catch {
                            throw DialError.failed("Handshake failed: \(error.localizedDescription)")
                        }
                        guard RelayCrypto.timingSafeEqual(cr, k.confirmResponder) else {
                            try? await socket.send(.string(json(["t": "err", "message": "auth-failed"])))
                            throw DialError.failed("Handshake authentication failed (wrong code or man-in-the-middle)")
                        }
                        do {
                            try await socket.send(.string(json(["t": "ok", "ci": Base64URL.encode(k.confirmInitiator)])))
                        } catch {
                            throw DialError.failed(closed)
                        }
                        // An older Mac ignores our offer and doesn't echo it: stay on JSON.
                        let binary = (obj[InnerFrame.binaryField] as? Int) == 1
                        let streamed = (obj[InnerFrame.streamedBodiesField] as? Int) == 1
                        let windowed = (obj[InnerFrame.responseWindowField] as? Int) == 1
                        let strict = (obj[InnerFrame.strictOrderField] as? Int) == 1
                        let compress = binary && (obj[InnerFrame.compressField] as? Int) == 1
                        return Link(socket: socket, route: route, send: AeadStream(key: k.c2s), recv: AeadStream(key: k.s2c),
                                    binary: binary, streamedBodies: streamed, responseWindow: windowed, strictOrder: strict, compress: compress, rtt: rtt)
                    case "err":
                        if obj["message"] as? String == "pairing-replaced",
                           let proof = (obj["proof"] as? String).flatMap(Base64URL.decode),
                           proof == RelayCrypto.pairingReplacedProof(code: code, nonce: myNonce) {
                            throw DialError.replaced
                        }
                        throw DialError.failed("Peer rejected handshake: \(obj["message"] as? String ?? "unknown")")
                    default:
                        continue
                    }
                }
            } onCancel: {
                socket.close(normal: false)
            }
        } catch {
            socket.close(normal: false)
            if timedOut.value {
                throw DialError.failed(route == .relay ? String(localized: "Encrypted relay connection timed out") : String(localized: "Direct connection timed out"))
            }
            throw error
        }
    }

    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var stored = false
        var value: Bool { lock.lock(); defer { lock.unlock() }; return stored }
        func set() { lock.lock(); stored = true; lock.unlock() }
    }

    /// Put a finished dial to work: from here the tunnel is ready.
    private func install(_ link: Link) {
        let myEpoch = epoch
        socket = link.socket
        sendStream = link.send
        recvStream = link.recv
        binaryFrames = link.binary
        streamedBodies = link.streamedBodies
        responseWindow = link.responseWindow
        strictOrder = link.strictOrder
        replayedFrames = 0
        compressFrames = link.compress
        responseAcks = ResponseAcks()
        lastProgress = .now
        installedAt = .now
        onTailnet = link.route == .direct && link.tailnet
        onTailscale = onTailnet && link.host.map { LanCandidateStore.load(code: code)?.tailnet.contains($0) ?? true } ?? true
        onRTC = link.route == .direct && link.rtc
        directRTTs = link.route == .direct ? [link.rtt] : []
        if link.route == .relay, let net = network.current { relayRTTs[net.key] = (link.rtt, .now) }
        // A punched hole is not a road to dial next time: the relay comes
        // first, and the hole is punched again from it.
        if let net = network.current, net.online, !link.rtc {
            RouteMemory.remember(code: code, network: net.key, route: link.route, host: link.host)
        }
        let socket = link.socket
        let closed = link.route == .relay ? String(localized: "Relay tunnel closed") : String(localized: "Direct connection closed")
        installPresence = AppPresence.capture()
        receiveLoop = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                do {
                    let message = try await socket.receive()
                    guard await self.epoch == myEpoch else { return }
                    await self.noteProgress()
                    await self.handle(message)
                } catch {
                    guard await self.epoch == myEpoch else { return }
                    Log.relay.error("tunnel receive failed: \(error.localizedDescription)")
                    let moved = await self.markIfNetworkMoved()
                    let stamp = await self.installPresence
                    let (cause, detail) = LinkDropCause.ofClosedSocket(
                        closeCode: socket.peerCloseCode,
                        closeReason: socket.peerCloseReason,
                        networkMoved: moved,
                        backgrounded: AppPresence.wasBackgrounded(since: stamp),
                        error: Self.describe(error)
                    )
                    await self.fail(closed, cause: cause, detail: detail)
                    return
                }
            }
        }
        setRoute(link.route, road: onRTC || (onTailnet && !onTailscale) ? .internet : onTailscale ? .tailscale : .lan)
        setState(.ready)
        startHeartbeat()
        Task(priority: .utility) { [weak self] in await self?.afterReady(epoch: myEpoch) }
    }

    // MARK: Route switching

    /// Learn (again) where the Mac listens on its LAN, then, on the relay,
    /// keep looking for it nearby.
    private func afterReady(epoch e: Int) async {
        await refreshLanCandidates()
        Task(priority: .utility) { [weak self] in await self?.reportDrops(epoch: e) }
        if epoch == e, route == .direct, onTailnet || onRTC { startRelayCheck(epoch: e) }
        guard epoch == e, route == .relay else { return }
        await tryDirect(trigger: "ready")
        guard epoch == e, route == .relay else { return }
        lanUpgrade?.cancel()
        lanUpgrade = Task(priority: .utility) { [weak self] in
            var round = 0
            while !Task.isCancelled {
                let delays = Self.lanUpgradeDelays
                try? await Task.sleep(for: round < delays.count ? delays[round] : Self.lanUpgradeInterval)
                round += 1
                guard !Task.isCancelled, let self, await self.epoch == e else { return }
                await self.tryDirect(trigger: "periodic")
            }
        }
    }

    /// Tells the Mac about the links that went away since the last report,
    /// into its mobile-relay.log: the phone's side of "the relay keeps
    /// dropping", next to the Mac's own relay and tunnel lines.
    private func reportDrops(epoch e: Int) async {
        guard !reportingDrops, epoch == e, case .ready = state, !drops.drops.isEmpty else { return }
        reportingDrops = true
        defer { reportingDrops = false }
        let ids = Set(drops.drops.map(\.id))
        guard let body = drops.body(device: Self.deviceModel) else { return }
        do {
            let (head, stream) = try await request(method: "POST", path: LinkDropJournal.path, headers: ["Content-Type": "application/json"], body: body)
            for try await _ in stream {}
            // 404: a Mac from before the report; it never takes them.
            guard head.status == 200 || head.status == 204 || head.status == 404 else {
                Log.relay.info("link drops: the Mac answered HTTP \(head.status); keeping \(ids.count) for the next link")
                return
            }
            drops.reported(ids)
            Log.relay.info("link drops: reported \(ids.count) to the Mac (HTTP \(head.status))")
        } catch {
            Log.relay.info("link drops: report failed (\(Self.describe(error))); keeping \(ids.count)")
        }
    }

    /// "iPad16,3": the model, not the user's device name.
    private static let deviceModel: String = {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }()

    /// GET /__biny_lan__ through the tunnel. An answer without a server
    /// (`null`, 404, an older Biny's web page) forgets the old candidates;
    /// a failed request keeps them.
    private func refreshLanCandidates() async {
        guard case .ready = state else { return }
        do {
            let (head, body) = try await request(method: "GET", path: "/__biny_lan__", headers: [:], body: nil)
            var data = Data()
            for try await chunk in body { data.append(chunk) }
            guard head.status == 200 || head.status == 404 else { return }
            let json = head.status == 200 ? try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) : nil
            let candidates = json.flatMap(LanCandidates.init(json:))
            if candidates != LanCandidateStore.load(code: code) {
                Log.relay.info("LAN candidates: \(candidates.map { "\($0.allHosts.joined(separator: ", ")):\($0.port)" } ?? "none")")
                lanFailures.removeAll()
            }
            LanCandidateStore.save(candidates, code: code)
        } catch {
            Log.relay.debug("LAN candidates fetch failed: \(error.localizedDescription)")
        }
    }

    /// On the relay over Wi-Fi/Ethernet, a VPN, or cellular with a tailnet
    /// candidate (DirectProbePlan): if the Mac answers directly, move
    /// onto the direct road. Built before the relay is let go, and switched
    /// to only once nothing is mid-flight, so the switch costs the sockets
    /// one quick redial and loses no request.
    private func tryDirect(trigger: String) async {
        await tryAddresses(trigger: trigger)
        await tryRTC(trigger: trigger)
    }

    /// The Mac's own addresses (LAN, tailnet, public); see `tryDirect`.
    private func tryAddresses(trigger: String) async {
        guard case .ready = state, route == .relay, !tryingDirect, RoutePreference.current.allowsDirect else { return }
        guard let net = network.refresh() ?? network.current else { return }
        if trigger != "ready", net.local || net.tailnetOnly {
            await refreshLanCandidates()
        }
        guard let candidates = directCandidates(),
              let plan = DirectProbePlan.make(net, candidates, tailnetSlow: tailnetLeftOut(net)) else { return }
        // Over cellular (a VPN on it, or the tailnet from it), a road that
        // just failed is left alone for a while: the check costs mobile data
        // and a few seconds of radio.
        if plan.overCellular, !net.hotspotOnly, let failed = lanFailures[net.key], ContinuousClock.now - failed < Self.lanFailureMemory { return }
        tryingDirect = true
        defer { tryingDirect = false }
        let myEpoch = epoch
        guard var reach = await LanProbe.reach(plan.candidates, timeout: Self.probeTimeout(net), overCellular: plan.overCellular, lanOnly: plan.lanOnly) else {
            Log.relay.debug("direct check (\(trigger)): Mac not reachable on the LAN")
            noteLanFailure(net)
            return
        }
        var link: Link
        while true {
            let host = reach.host
            guard epoch == myEpoch, let url = candidates.url(host: host) else { return }
            do {
                link = try await dial(url, route: .direct, timeout: Self.handshakeTimeout(net, tailnet: reach.tailnet), overCellular: plan.overCellular)
                link.host = host
                break
            } catch {
                guard epoch == myEpoch else { return }
                Log.relay.info("direct check (\(trigger)): handshake with \(host) failed: \(Self.describe(error))")
                if let next = await tailnetAfterLanMiss(reach, candidates, net: net, overCellular: plan.overCellular, leftOut: plan.lanOnly),
                   epoch == myEpoch {
                    reach = next
                    continue
                }
                noteLanFailure(net)
                if reach.tailnet { benchTailnet(net, lived: nil) }
                return
            }
        }
        let host = reach.host
        link.tailnet = reach.tailnet
        lanFailures[net.key] = nil
        if reach.tailnet, !RouteChoice.preferTailnet(tailnetRTT: link.rtt, relayRTT: relayRTT(net)) {
            Log.relay.info("direct check (\(trigger)): \(candidates.roadLabel(host)) \(host) answers in \(link.rtt), the relay in \(self.relayRTT(net).map(String.init(describing:)) ?? "?"); staying on the relay")
            tailnetSlow[net.key] = .now
            link.cancel()
            return
        }
        await switchOffRelay(to: link, epoch: myEpoch, via: "\(host):\(candidates.port)", trigger: trigger)
    }

    /// Moves from the relay onto `link` once nothing is mid-flight.
    private func switchOffRelay(to link: Link, epoch myEpoch: Int, via: String, trigger: String) async {
        let canRetireImmediately = epoch == myEpoch && state == .ready && route == .relay && !uploading && pendingOpens.isEmpty
        if !canRetireImmediately {
            guard await waitForSwitchWindow(epoch: myEpoch, on: .relay) else {
                Log.relay.info("direct check (\(trigger)): reachable via \(via), but the tunnel stayed busy; staying on the relay for now")
                link.cancel()
                return
            }
        }
        Log.relay.info("route: relay → direct via \(via) (\(trigger))")
        routeSwitch.mark(for: Self.routeSwitchWindow)
        if !httpCalls.isEmpty && !uploading {
            retireCurrentLink(reason: Self.routeSwitchReason, cause: .routeSwitch)
        } else {
            teardown(reason: Self.routeSwitchReason, cause: .routeSwitch)
        }
        install(link)
    }

    /// Still on the relay after `tryAddresses`: punch a hole to the Mac
    /// with WebRTC (RTCDirect.swift), offered through the relay itself, and
    /// move onto it when it is not slower than the relay.
    private func tryRTC(trigger: String) async {
        let pref = RoutePreference.current
        guard RTCTunnelSocket.enabled, case .ready = state, route == .relay, !tryingDirect,
              pref.allowsDirect, pref != .tailnetOnly,
              let net = network.current, net.online else { return }
        if let at = rtcRefusedAt, ContinuousClock.now - at < Self.rtcRefusedMemory { return }
        if let at = rtcFailures[net.key], ContinuousClock.now - at < Self.rtcFailureMemory { return }
        tryingDirect = true
        defer { tryingDirect = false }
        let myEpoch = epoch
        let started = ContinuousClock.now
        var link: Link
        do {
            link = try await dialRTC()
        } catch RTCDirectError.refused(let status) {
            guard epoch == myEpoch else { return }
            Log.relay.info("WebRTC check (\(trigger)): the Mac answered HTTP \(status)")
            if status == 404 { rtcRefusedAt = .now } else { rtcFailures[net.key] = .now }
            return
        } catch {
            guard epoch == myEpoch else { return }
            Log.relay.info("WebRTC check (\(trigger)): no hole after \((ContinuousClock.now - started).ms): \(Self.describe(error))")
            rtcFailures[net.key] = .now
            return
        }
        guard epoch == myEpoch else { link.cancel(); return }
        if !RouteChoice.preferTailnet(tailnetRTT: link.rtt, relayRTT: relayRTT(net)) {
            Log.relay.info("WebRTC check (\(trigger)): the hole answers in \(link.rtt), the relay in \(self.relayRTT(net).map(String.init(describing:)) ?? "?"); staying on the relay")
            rtcFailures[net.key] = .now
            link.cancel()
            return
        }
        link.rtc = true
        await switchOffRelay(to: link, epoch: myEpoch, via: "a WebRTC hole (\(link.rtt))", trigger: trigger)
    }

    /// Offer, answer through the tunnel, data channel, E2E handshake.
    private func dialRTC() async throws -> Link {
        let code = code
        let attempt = Task {
            let socket = try await RTCTunnelSocket.connect(timeout: Self.rtcDialTimeout) { [weak self] offer in
                guard let self else { throw CancellationError() }
                return try await self.signalRTC(offer)
            }
            var link = try await Self.handshake(socket: socket, code: code, route: .direct, timeout: Self.rtcHandshakeTimeout)
            link.rtc = true
            return link
        }
        let id = UUID()
        dialing[id] = attempt
        defer { dialing[id] = nil }
        return try await withTaskCancellationHandler {
            try await attempt.value
        } onCancel: {
            attempt.cancel()
        }
    }

    /// POST /__biny_rtc__ {sdp: offer} through the tunnel → the Mac's answer.
    private func signalRTC(_ offer: String) async throws -> String {
        let body = try JSONSerialization.data(withJSONObject: ["sdp": offer])
        let (head, stream) = try await request(method: "POST", path: RTCTunnelSocket.signalPath, headers: ["Content-Type": "application/json"], body: body)
        var data = Data()
        for try await chunk in stream { data.append(chunk) }
        guard head.status == 200 else { throw RTCDirectError.refused(head.status) }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let sdp = obj["sdp"] as? String, !sdp.isEmpty else {
            throw RTCDirectError.failed("the Mac's WebRTC answer is malformed")
        }
        return sdp
    }

    /// Waits up to `lanSwitchWait` for `canSwitchRoute`; false if the
    /// tunnel stayed busy or stopped being the relay meanwhile. A relay
    /// that sent nothing for `stalledRelaySwitchAfter` while requests wait
    /// on it is not busy but stuck: those requests are lost either way, and
    /// the direct road that just answered is the one that can serve them.
    /// Waiting it out kept a phone behind a VPN on a dead relay until the
    /// heartbeat tore it down, and the redial picked the relay again. An
    /// upload still draining (`uploading`) can be silent for good reason.
    private func waitForSwitchWindow(epoch myEpoch: Int, on from: TunnelRoute) async -> Bool {
        let started = ContinuousClock.now
        let deadline = started + Self.lanSwitchWait
        while true {
            guard epoch == myEpoch, case .ready = state, route == from else { return false }
            if canSwitchRoute { return true }
            if !uploading, Self.relayStalled(lastProgress: lastProgress, waitStarted: started, now: .now) {
                Log.relay.info("direct check: the relay sent nothing for \(Self.stalledRelaySwitchAfter) with \(self.httpCalls.count) requests and \(self.pendingOpens.count) opens waiting; switching anyway")
                return true
            }
            guard ContinuousClock.now < deadline else { return false }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    /// True when not one frame has come from the relay since the switch wait
    /// began, and that wait has lasted `stalledRelaySwitchAfter`.
    static func relayStalled(lastProgress: ContinuousClock.Instant, waitStarted: ContinuousClock.Instant, now: ContinuousClock.Instant) -> Bool {
        lastProgress < waitStarted && now - waitStarted >= stalledRelaySwitchAfter
    }

    /// No request waiting on the Mac and no big frame still draining: a
    /// switch now fails nothing. Open sockets are fine, they redial.
    private var canSwitchRoute: Bool {
        let draining = lastBulkSend.map { ContinuousClock.now - $0 < Self.switchSendGrace } ?? false
        return httpCalls.isEmpty && pendingOpens.isEmpty && !draining
    }

    /// On the tailnet road, time the relay now and then: a Tailscale path
    /// that fell back to DERP far from home can be slower than the relay.
    private func startRelayCheck(epoch e: Int) {
        relayCheck?.cancel()
        relayCheck = Task(priority: .utility) { [weak self] in
            var round = 0
            while !Task.isCancelled {
                let delays = Self.relayCheckDelays
                try? await Task.sleep(for: round < delays.count ? delays[round] : Self.relayCheckInterval)
                round += 1
                guard !Task.isCancelled, let self, await self.epoch == e else { return }
                await self.tryRelay()
            }
        }
    }

    /// Dial the relay beside the tailnet link and take it if it is clearly
    /// faster (`RouteChoice.relayClearlyFaster`); otherwise drop it.
    private func tryRelay() async {
        guard case .ready = state, route == .direct, onTailnet || onRTC, !tryingDirect, RoutePreference.current.allowsRelay,
              let net = network.current, let url = relayURL, let directRTT = directRTTs.min() else { return }
        tryingDirect = true
        defer { tryingDirect = false }
        let myEpoch = epoch
        let link: Link
        do {
            link = try await dial(url, route: .relay, timeout: Self.relayHandshakeTimeout)
        } catch {
            Log.relay.debug("relay check: dial failed: \(Self.describe(error))")
            return
        }
        guard epoch == myEpoch else { link.cancel(); return }
        relayRTTs[net.key] = (link.rtt, .now)
        guard RouteChoice.relayClearlyFaster(directRTT: directRTT, relayRTT: link.rtt) else {
            Log.relay.debug("relay check: tailnet \(directRTT), relay \(link.rtt); staying on the tailnet")
            link.cancel()
            return
        }
        if onRTC { rtcFailures[net.key] = .now } else { tailnetSlow[net.key] = .now }
        let canRetireImmediately = epoch == myEpoch && state == .ready && route == .direct && !uploading && pendingOpens.isEmpty
        if !canRetireImmediately {
            guard await waitForSwitchWindow(epoch: myEpoch, on: .direct) else {
                Log.relay.info("relay check: the relay is faster, but the tunnel stayed busy; staying on the tailnet for now")
                link.cancel()
                return
            }
        }
        Log.relay.info("route: tailnet → relay (tailnet \(directRTT), relay \(link.rtt))")
        routeSwitch.mark(for: Self.routeSwitchWindow)
        if !httpCalls.isEmpty && !uploading {
            retireCurrentLink(reason: Self.routeSwitchReason, cause: .routeSwitch)
        } else {
            teardown(reason: Self.routeSwitchReason, cause: .routeSwitch)
        }
        install(link)
    }

    private func noteDirectRTT(_ rtt: Duration, epoch e: Int) {
        guard epoch == e, route == .direct else { return }
        directRTTs = Array((directRTTs + [rtt]).suffix(3))
    }

    private func watchNetwork() {
        guard !watchingNetwork else { return }
        watchingNetwork = true
        lastNetwork = network.current
        network.onChange { [weak self] snap in
            Task { await self?.networkChanged(snap) }
        }
        preferenceObserver = NotificationCenter.default.addObserver(forName: RoutePreference.changed, object: nil, queue: nil) { [weak self] _ in
            Task { await self?.routePreferenceChanged() }
        }
    }

    /// Settings changed which roads the tunnel may take. A road now turned
    /// off is left at once (a redial picks an allowed one); one turned on is
    /// looked for now rather than at the next periodic check.
    private func routePreferenceChanged() async {
        let pref = RoutePreference.current
        Log.relay.info("route preference: \(pref.rawValue)")
        tailnetBench.removeAll()
        lanFailures.removeAll()
        guard case .ready = state else { return }
        switch route {
        case .direct?:
            guard !pref.allowsDirect || (onTailscale && !pref.allowsTailnet) || (pref == .tailnetOnly && !onTailscale) else { return }
            Log.relay.info("route: leaving direct (turned off in Settings); redialing")
            routeSwitch.mark(for: Self.routeSwitchWindow)
            teardown(reason: Self.routeSwitchReason, cause: .routeSwitch, detail: "direct turned off in Settings")
            Task { [weak self] in try? await self?.connect() }
        case .relay?:
            guard pref.allowsRelay else {
                Log.relay.info("route: leaving the relay (Tailscale only in Settings); redialing")
                routeSwitch.mark(for: Self.routeSwitchWindow)
                teardown(reason: Self.routeSwitchReason, cause: .routeSwitch, detail: "relay turned off in Settings")
                Task { [weak self] in try? await self?.connect() }
                return
            }
            await tryDirect(trigger: "setting")
        case nil:
            break
        }
    }

    /// Off the network the direct road ran on, the direct socket is dead
    /// or about to be: redial now (which picks the relay unless the Mac is
    /// here too) rather than wait out the heartbeat. Onto Wi-Fi from the
    /// relay, look for the Mac.
    private func networkChanged(_ snap: NetworkSnapshot) async {
        let previous = lastNetwork
        lastNetwork = snap
        guard previous != snap else { return }
        Log.relay.info("network changed: \(previous.map(String.init(describing:)) ?? "unknown") → \(snap)")
        // Whatever road the tunnel is on, a socket bound to the old network
        // is about to die and redial on the new one (Wi-Fi → cellular on the
        // relay closes it outright): that drop is a switch, not an outage.
        if state != .idle { routeSwitch.mark(for: Self.routeSwitchWindow) }
        guard case .ready = state else { return }
        switch route {
        case .direct?:
            Log.relay.info("route: leaving direct (network changed); redialing")
            routeSwitch.mark(for: Self.routeSwitchWindow)
            teardown(reason: Self.routeSwitchReason, cause: .networkChange, detail: "left the direct road's network: \(previous.map(String.init(describing:)) ?? "unknown") → \(snap)")
            Task { [weak self] in try? await self?.connect() }
        case .relay?:
            guard snap.local || snap.tailnetOnly else { return }
            // A just-joined network may still be settling its routes.
            try? await Task.sleep(for: .seconds(1))
            await tryDirect(trigger: "network change")
        case nil:
            break
        }
    }

    /// The socket died on an interface change whose path update hasn't
    /// reached `networkChanged` yet: mark the switch now, before the
    /// teardown tells the sockets, so the drop reads as one.
    @discardableResult
    private func markIfNetworkMoved() -> Bool {
        guard let now = network.current, let last = lastNetwork, now != last else { return false }
        Log.relay.info("tunnel closed during a network change (\(last) → \(now))")
        routeSwitch.mark(for: Self.routeSwitchWindow)
        return true
    }

    // MARK: Inbound

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        switch message {
        case .string(let text):
            // After the handshake the only text the peer sends is a refusal.
            if let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], obj["t"] as? String == "err" {
                fail("Peer rejected handshake: \(obj["message"] as? String ?? "unknown")", cause: .handshake)
            }
        case .data(let data):
            guard var stream = recvStream else { return } // stray data before ready
            do {
                let opened = try strictOrder ? stream.openInOrder(data) : stream.open(data)
                recvStream = stream
                guard let plaintext = opened else {
                    // A frame the relay sent again (or one a window old): drop it, keep the tunnel.
                    replayedFrames += 1
                    if replayedFrames & (replayedFrames - 1) == 0 {
                        Log.relay.info("dropped a replayed or too-old E2E frame #\(AeadStream.counter(of: data)) (\(self.replayedFrames) so far)")
                    }
                    return
                }
                dispatch(try InnerFrame.decode(plaintext))
            } catch {
                fail("E2E session failed: \(error.localizedDescription)", cause: .handshake)
            }
        @unknown default:
            break
        }
    }

    private func startHeartbeat() {
        heartbeat?.cancel()
        let myEpoch = epoch
        guard let socket else { return }
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.heartbeatInterval)
                guard !Task.isCancelled, let self else { return }
                guard await self.epoch == myEpoch else { return }
                let pinged = ContinuousClock.now
                let (alive, rtt) = await Self.timedPing(socket, timeout: Self.pongTimeout)
                guard !Task.isCancelled, await self.epoch == myEpoch else { return }
                if let rtt { await self.noteDirectRTT(rtt, epoch: myEpoch) }
                if !alive, await self.isBusy(since: pinged) {
                    Log.relay.info("heartbeat pong late while a send is in flight; keeping the tunnel")
                    continue
                }
                if !alive {
                    // One lost pong is not a dead link: on cellular a pong
                    // can sit behind a radio wake-up or a hand-over for
                    // seconds. Ask once more before tearing down a link that
                    // in-flight requests and open sockets depend on.
                    Log.relay.info("heartbeat: no pong in \(Self.pongTimeout); pinging again")
                    let again = ContinuousClock.now
                    let (second, rtt2) = await Self.timedPing(socket, timeout: Self.pongTimeout)
                    guard !Task.isCancelled, await self.epoch == myEpoch else { return }
                    let busy = second ? false : await self.isBusy(since: pinged)
                    if second || busy {
                        Log.relay.info("heartbeat: the link answered the second ping\(rtt2.map { " in \($0.ms)" } ?? "")")
                        continue
                    }
                    await self.fail(
                        "Relay tunnel unresponsive",
                        cause: .heartbeat,
                        detail: "no pong to two pings (\((ContinuousClock.now - pinged).ms), the second \((ContinuousClock.now - again).ms))",
                        unresponsive: true
                    )
                    return
                }
                Log.relay.debug("heartbeat ok (epoch \(myEpoch))")
            }
        }
    }

    /// Foreground / network change: prove the tunnel is still there before
    /// anything is sent over it. A dead one is torn down here, so the
    /// sockets redial and the callers see a fresh tunnel instead of a hang.
    func checkAlive() async {
        guard case .ready = state, let socket else {
            await dropRelayDialIfMacNearby()
            return
        }
        let myEpoch = epoch
        let pinged = ContinuousClock.now
        // A direct socket answers from the Mac itself within milliseconds
        // or not at all (the Mac restarted, the phone left its Wi-Fi). Its
        // Wi-Fi glyph stays up while this runs, so the old 5 s + 6 s showed
        // a dead road as connected for up to 11 s after every update.
        let direct = route == .direct
        let alive = await Self.ping(socket, timeout: direct ? Self.directResumePingTimeout : .seconds(5))
        guard epoch == myEpoch else { return }
        if !alive && !isBusy(since: pinged) {
            Log.relay.info("resume: the \(self.route?.rawValue ?? "?") link did not answer in \((ContinuousClock.now - pinged).ms)")
            fail(
                direct ? "Direct connection unresponsive after resume" : "Relay tunnel unresponsive after resume",
                cause: .resumeCheck,
                detail: "no pong in \((ContinuousClock.now - pinged).ms) after resume"
            )
            return
        }
        // The edge answered; make sure the Mac still does too (a direct
        // link's answer already came from the Mac).
        if !direct, !uploading, !(await reachesMac(timeout: .seconds(6))) {
            guard epoch == myEpoch else { return }
            fail(String(localized: "The computer stopped answering through the relay"), cause: .resumeCheck, detail: "the relay answered, the Mac did not in 6s after resume")
            return
        }
        Log.relay.info("tunnel alive after resume")
        if !AppPresence.inBackground { installPresence = AppPresence.capture() }
        // Back in the app, maybe back home: look for the Mac nearby now
        // rather than at the next periodic check.
        if route == .relay { Task(priority: .utility) { [weak self] in await self?.tryDirect(trigger: "resume") } }
    }

    /// Explicit user tap on "Tap to retry": forgets cached LAN bans and
    /// restarts any stuck in-flight dial immediately.
    func retryNow() async {
        lanFailures.removeAll()
        switch state {
        case .ready:
            await checkAlive()
        case .connecting:
            Log.relay.info("retryNow: cancelling pending dial to start fresh")
            routeSwitch.mark(for: Self.routeSwitchWindow)
            teardown(reason: Self.routeSwitchReason, cause: .routeSwitch, detail: "manual retry requested")
            Task { [weak self] in try? await self?.connect() }
        case .idle, .closed:
            Task { [weak self] in try? await self?.connect() }
        }
    }

    /// Back in the app while a relay handshake is still pending (up to
    /// `relayHandshakeTimeout`): if the Mac answers on this network, drop
    /// the relay dial and go direct instead of waiting it out.
    private func dropRelayDialIfMacNearby() async {
        lanFailures.removeAll()
        guard case .connecting = state, relayDialEpoch == epoch, !tryingDirect,
              let candidates = LanCandidateStore.load(code: code) else { return }
        let refreshed = network.refresh()
        let maybeNet: NetworkSnapshot?
        if let refreshed {
            maybeNet = refreshed
        } else {
            maybeNet = await network.current(waitingUpTo: .milliseconds(300))
        }
        guard let net = maybeNet, net.local, !net.tunnelOnly else { return }
        let probeCandidates: LanCandidates
        if net.hotspotOnly {
            let matched = net.hotspotCandidates(candidates)
            guard !matched.isEmpty else { return }
            probeCandidates = LanCandidates(port: candidates.port, hosts: matched)
        } else {
            probeCandidates = candidates
        }
        tryingDirect = true
        defer { tryingDirect = false }
        let myEpoch = epoch
        guard let host = await LanProbe.reach(probeCandidates, timeout: Self.lanProbeTimeout, overCellular: net.allowsCellularDirect, lanOnly: true)?.host,
              epoch == myEpoch else { return }
        Log.relay.info("route: Mac answers at \(host) on the LAN; dropping the pending relay dial")
        teardown(reason: Self.routeSwitchReason, cause: .routeSwitch, detail: "Mac found on the LAN while the relay dialled")
        Task { [weak self] in try? await self?.connect() }
    }

    /// A big frame went out recently and may still be draining ahead of
    /// anything sent now (see `sendGrace`).
    private var uploading: Bool {
        guard let lastBulkSend else { return false }
        return ContinuousClock.now - lastBulkSend < Self.sendGrace
    }

    /// A request has waited `stallProbeAfter` and not one frame has arrived
    /// since it went out: ask the Mac for /api/health, and redial if even
    /// that gets no answer.
    private func probeIfStalled(_ id: String, since sent: ContinuousClock.Instant) async {
        guard case .ready = state, httpCalls[id]?.head != nil, lastProgress < sent, !uploading, !probing else { return }
        let myEpoch = epoch
        Log.relay.info("request \(id) silent for \(Self.stallProbeAfter); probing the Mac")
        if await reachesMac(timeout: Self.probeTimeout) { return }
        guard epoch == myEpoch else { return }
        fail(String(localized: "The computer stopped answering through the relay"), cause: .stalled, detail: "request \(id) heard nothing in \(Self.stallProbeAfter) and /api/health went unanswered for \(Self.probeTimeout)", unresponsive: true)
    }

    /// True when any frame arrives from the Mac within `timeout` of sending
    /// it a cheap request. Polled like `ping`, so a dead path can't hang it.
    private func reachesMac(timeout: Duration) async -> Bool {
        if probing { return true }
        probing = true
        defer { probing = false }
        let started = ContinuousClock.now
        Task { [weak self] in _ = try? await self?.request(method: "GET", path: "/api/health", headers: [:], body: nil) }
        let step: Duration = .milliseconds(200)
        var awake: Duration = .zero
        while awake < timeout {
            if lastProgress >= started { return true }
            let t0 = ContinuousClock.now
            try? await Task.sleep(for: step)
            awake += Self.awakeTime(step, took: ContinuousClock.now - t0)
        }
        return lastProgress >= started
    }

    private func noteProgress() {
        lastProgress = .now
    }

    /// The ping went unanswered, but the path is demonstrably working:
    /// a frame arrived since it was sent, or a big frame may still be
    /// draining ahead of it (within `sendGrace`).
    private func isBusy(since pinged: ContinuousClock.Instant) -> Bool {
        if lastProgress >= pinged { return true }
        guard let lastBulkSend else { return false }
        return ContinuousClock.now - lastBulkSend < Self.sendGrace
    }

    /// True when the edge answers the ping in time. The completion handler
    /// of a ping on a dead path may never fire, so it is polled, not awaited.
    private nonisolated static func ping(_ socket: TunnelSocket, timeout: Duration) async -> Bool {
        await timedPing(socket, timeout: timeout).alive
    }

    /// `ping`, with the round trip when the pong came (on the direct road
    /// the pong is the Mac's own; on the relay, only the edge's).
    private nonisolated static func timedPing(_ socket: TunnelSocket, timeout: Duration) async -> (alive: Bool, rtt: Duration?) {
        let result = PingResult()
        let sent = ContinuousClock.now
        socket.sendPing { error in result.set(error == nil) }
        // Counted in running time: a ping sent just before the app froze
        // gets its full timeout after the thaw (see `frozenSlack`).
        let step: Duration = .milliseconds(100)
        var awake: Duration = .zero
        func outcome(_ v: Bool) -> (alive: Bool, rtt: Duration?) {
            (v, v ? result.at.map { $0 - sent } : nil)
        }
        while awake < timeout {
            if let v = result.value { return outcome(v) }
            let t0 = ContinuousClock.now
            try? await Task.sleep(for: step)
            if Task.isCancelled { return (true, nil) }
            awake += awakeTime(step, took: ContinuousClock.now - t0)
        }
        return outcome(result.value ?? false)
    }

    private final class PingResult: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: Bool?
        private var answered: ContinuousClock.Instant?
        var value: Bool? { lock.lock(); defer { lock.unlock() }; return stored }
        var at: ContinuousClock.Instant? { lock.lock(); defer { lock.unlock() }; return answered }
        func set(_ v: Bool) { lock.lock(); stored = v; answered = .now; lock.unlock() }
    }

    private func dispatch(_ frame: [String: Any]) {
        if frame["t"] as? String == "sync" {
            // The Mac's relay link dropped and came back with this tunnel
            // kept: answering proves nothing from us was lost (strict order
            // on its side), as `sync` arriving in order proved it here.
            Task { [weak self] in try? await self?.sendFrame(["t": "synced"]) }
            return
        }
        guard let t = frame["t"] as? String, let id = frame["id"].map({ String(describing: $0) }) else { return }
        switch t {
        case "hres":
            guard var call = httpCalls[id] else { return }
            let status = (frame["status"] as? Int) ?? 200
            var headers: [String: String] = [:]
            if let h = frame["headers"] as? [String: Any] {
                for (k, v) in h { headers[k.lowercased()] = String(describing: v) }
            }
            call.head?.resume(returning: RelayResponseHead(status: status, headers: headers))
            call.head = nil
            httpCalls[id] = call
        case "hchunk":
            guard let bytes = frame["b"] as? Data else { return }
            if responseWindow { acknowledge(responseAcks.received(bytes.count)) }
            httpCalls[id]?.body.yield(bytes)
        case "hack":
            guard let acked = uploads[id], let n = frame["n"] as? Int, n > 0 else { return }
            uploads[id] = acked + n
            uploadWaiters.removeValue(forKey: id)?.resume()
        case "hend":
            wakeUpload(id)
            if responseWindow { acknowledge(responseAcks.flush()) }
            guard let call = httpCalls.removeValue(forKey: id) else { return }
            call.head?.resume(throwing: RelayError.upstream("Upstream ended before response head"))
            call.body.finish()
        case "herr":
            wakeUpload(id)
            if responseWindow { acknowledge(responseAcks.flush()) }
            guard let call = httpCalls.removeValue(forKey: id) else { return }
            let msg = frame["message"] as? String ?? "Upstream error"
            call.head?.resume(throwing: RelayError.upstream(msg))
            call.body.finish(throwing: RelayError.upstream(msg))
        case "wopened":
            pendingOpens.removeValue(forKey: id)?.resume()
        case "werr":
            let msg = frame["message"] as? String ?? "Desktop could not open the socket"
            Log.relay.error("socket \(id) werr: \(msg)")
            pendingOpens.removeValue(forKey: id)?.resume(throwing: RelayError.upstream(msg))
            sockets.removeValue(forKey: id)?._finish()
        case "wmsg":
            guard let s = sockets[id] else { return }
            if let text = frame["s"] as? String { s._deliver(.text(text)) }
            else if let bytes = frame["b"] as? Data { s._deliver(.data(bytes)) }
        case "wclose":
            Log.relay.info("socket \(id) closed by desktop")
            pendingOpens.removeValue(forKey: id)?.resume(throwing: RelayError.closed("Socket closed"))
            sockets.removeValue(forKey: id)?._finish()
        default:
            break
        }
    }

    private func acknowledge(_ n: Int?) {
        guard let n else { return }
        Task { [weak self] in try? await self?.sendFrame(["t": "hrack", "n": n]) }
    }

    // MARK: Outbound

    func sendFrame(_ obj: [String: Any]) async throws {
        try await sendEncoded(InnerFrame.encode(obj, binary: binaryFrames, compress: compressFrames))
    }

    func sendEncoded(_ plaintext: Data) async throws {
        guard plaintext.count <= Self.maxFrameBytes else { throw RelayError.tooLarge }
        guard case .ready = state, var stream = sendStream, let socket else { throw RelayError.notConnected }
        let sealed = try stream.seal(plaintext)
        sendStream = stream
        if sealed.count >= Self.bulkFrameBytes { lastBulkSend = .now }
        // Handed to the socket here, on the actor, in the order the frames
        // were numbered. `try await task.send(…)` left the actor before the
        // socket had the frame, so a second send sealed #n+1 and could reach
        // the socket first; the Mac reads frames strictly in order and closed
        // the tunnel ("E2E frame out of order (expected #8, got #9)").
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            socket.send(.data(sealed)) { error in
                if let error { c.resume(throwing: error) } else { c.resume() }
            }
        }
    }

    private static func json(_ obj: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: HTTP

    /// Send an HTTP request through the tunnel. The body stream yields chunks
    /// as the Mac produces them, which is what keeps SSE/streaming alive.
    func request(method: String, path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        try await connect()
        counter += 1
        let id = "h\(counter)"
        let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .unbounded)
        let m = method.uppercased()
        var frame: [String: Any] = ["t": "hreq", "id": id, "method": m, "path": path, "headers": headers]
        var streamed: Data?
        if let body, m != "GET", m != "HEAD" {
            if streamedBodies, body.count > Self.streamBodyThreshold {
                frame["stream"] = true
                streamed = body
            } else {
                frame["b"] = body
            }
        }
        continuation.onTermination = { [weak self] termination in
            if case .cancelled = termination {
                Task { await self?.cancelRequest(id) }
            }
        }
        let encoded = InnerFrame.encode(frame, binary: binaryFrames)
        let sent = ContinuousClock.now
        // A caller that gives up (a newer load of the same thread) stops
        // waiting now and tells the Mac to stop, instead of keeping the
        // request, and the body the Mac is pouring down, alive to the end.
        let head: RelayResponseHead = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { c in
                httpCalls[id] = HTTPCall(head: c, body: continuation)
                // `streamed` is a var: the tasks take its value, not the variable.
                Task { [weak self, streamed] in
                    do {
                        try await self?.sendRequestFrame(id, encoded)
                        if let streamed { try await self?.upload(id, streamed) }
                    } catch {
                        await self?.failCall(id, error)
                    }
                }
                Task { [weak self] in
                    await Self.sleepAwake(for: Self.stallProbeAfter)
                    await self?.probeIfStalled(id, since: sent)
                }
                Task { [weak self, streamed] in
                    await Self.sleepAwake(for: Self.headTimeout(bodyBytes: encoded.count + (streamed?.count ?? 0)))
                    await self?.timeOutHead(id)
                }
            }
        } onCancel: {
            Task { [weak self] in await self?.abandon(id) }
        }
        return (head, stream)
    }

    /// Send a streamed body after its `hreq`: `hbody` frames, never more
    /// than `bodyWindowBytes` ahead of the Mac's `hack`s, then `hreqend`.
    /// Stops quietly once the call is over (answered, cancelled, torn down).
    private func upload(_ id: String, _ body: Data) async throws {
        uploads[id] = 0
        defer {
            uploads[id] = nil
            uploadWaiters.removeValue(forKey: id)?.resume()
        }
        var offset = 0
        while offset < body.count {
            let end = min(offset + Self.bodyChunkBytes, body.count)
            while let acked = uploads[id], end - acked > Self.bodyWindowBytes, httpCalls[id] != nil {
                try Task.checkCancellation()
                await withTaskCancellationHandler {
                    await withCheckedContinuation { c in
                        if Task.isCancelled || httpCalls[id] == nil || uploads[id] == nil {
                            c.resume()
                        } else {
                            uploadWaiters[id] = c
                        }
                    }
                } onCancel: {
                    Task { [weak self] in await self?.cancelUploadWaiter(id) }
                }
            }
            try Task.checkCancellation()
            guard httpCalls[id] != nil, uploads[id] != nil else { return }
            try await sendEncoded(InnerFrame.encode(["t": "hbody", "id": id, "b": body.subdata(in: offset..<end)], binary: binaryFrames))
            offset = end
        }
        guard httpCalls[id] != nil else { return }
        try await sendFrame(["t": "hreqend", "id": id])
    }

    /// The `hreq` frame. Not sent (no ready link) is `unsent`; from the
    /// moment it is handed to the socket the Mac may have it, whatever the
    /// write then reports, and a teardown in the meantime says `closed`.
    private func sendRequestFrame(_ id: String, _ plaintext: Data) async throws {
        guard case .ready = state, sendStream != nil, socket != nil else {
            throw RelayError.unsent(String(localized: "Not connected to your computer."))
        }
        httpCalls[id]?.wrote = true
        do {
            try await sendEncoded(plaintext)
        } catch let e as RelayError {
            throw e
        } catch {
            throw RelayError.closed(Self.describe(error))
        }
    }

    /// The call is over: an upload waiting on its window stops.
    private func wakeUpload(_ id: String) {
        uploadWaiters.removeValue(forKey: id)?.resume()
    }

    private func timeOutHead(_ id: String) {
        if let call = httpCalls[id], call.head != nil {
            Log.relay.error("request \(id) timed out waiting for the Mac")
            failCall(id, RelayError.upstream(String(localized: "The computer did not respond in time")))
            return
        }
        for (rid, var retired) in retiredLinks {
            guard let call = retired.calls[id], call.head != nil else { continue }
            Log.relay.error("retired request \(id) timed out waiting for the Mac")
            retired.calls.removeValue(forKey: id)
            let err = RelayError.upstream(String(localized: "The computer did not respond in time"))
            call.head?.resume(throwing: err)
            call.body.finish(throwing: err)
            retiredLinks[rid] = retired
            if retired.calls.isEmpty { finishRetiredLink(rid, reason: Self.routeSwitchReason) }
            return
        }
    }

    private func failCall(_ id: String, _ error: Error) {
        guard let call = httpCalls.removeValue(forKey: id) else { return }
        wakeUpload(id)
        call.head?.resume(throwing: error)
        call.body.finish(throwing: error)
    }

    /// The caller was cancelled while it waited for the head.
    private func abandon(_ id: String) async {
        if let call = httpCalls[id], call.head != nil {
            failCall(id, CancellationError())
            try? await sendFrame(["t": "hcancel", "id": id])
            return
        }
        for (rid, var retired) in retiredLinks {
            guard let call = retired.calls[id], call.head != nil else { continue }
            retired.calls.removeValue(forKey: id)
            call.head?.resume(throwing: CancellationError())
            call.body.finish(throwing: CancellationError())
            retiredLinks[rid] = retired
            sendRetired(rid, frame: ["t": "hcancel", "id": id])
            if retired.calls.isEmpty { finishRetiredLink(rid, reason: Self.routeSwitchReason) }
            return
        }
    }

    private func cancelRequest(_ id: String) async {
        if httpCalls.removeValue(forKey: id) != nil {
            wakeUpload(id)
            try? await sendFrame(["t": "hcancel", "id": id])
            return
        }
        for (rid, var retired) in retiredLinks {
            guard retired.calls.removeValue(forKey: id) != nil else { continue }
            retiredLinks[rid] = retired
            sendRetired(rid, frame: ["t": "hcancel", "id": id])
            if retired.calls.isEmpty { finishRetiredLink(rid, reason: Self.routeSwitchReason) }
            return
        }
    }

    // MARK: WebSocket

    func openSocket(path: String) async throws -> TunneledSocket {
        try await connect()
        counter += 1
        let id = "w\(counter)"
        let socket = TunneledSocket(id: id, tunnel: self)
        sockets[id] = socket
        Log.relay.info("socket \(id) opening \(path)")
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    sockets.removeValue(forKey: id)?._finish()
                    c.resume(throwing: CancellationError())
                    return
                }
                pendingOpens[id] = c
                Task { [weak self] in
                    do { try await self?.sendFrame(["t": "wopen", "id": id, "path": path]) }
                    catch { await self?.failOpen(id, error) }
                }
                Task { [weak self] in
                    await Self.sleepAwake(for: Self.headTimeout)
                    guard let self, await self.pendingOpens[id] != nil else { return }
                    Log.relay.error("socket \(id) open timed out")
                    await self.failOpen(id, RelayError.upstream(String(localized: "The computer did not open the socket in time")))
                }
            }
        } onCancel: {
            Task { [weak self] in await self?.failOpen(id, CancellationError()) }
        }
        return socket
    }

    private func failOpen(_ id: String, _ error: Error) {
        pendingOpens.removeValue(forKey: id)?.resume(throwing: error)
        sockets.removeValue(forKey: id)?._finish()
    }

    func forgetSocket(_ id: String) { sockets[id] = nil }

    #if DEBUG
    /// Regression hook for `retireCurrentLink` when only unsent HTTP calls exist:
    /// installs a dummy active link, registers an unsent HTTP call (`wrote == false`),
    /// invokes `retireCurrentLink`, and verifies the continuation resumes exactly once
    /// with `RelayError.unsent` instead of double-resuming via `teardown`.
    func debugTestRetireWithOnlyUnsentCall() async -> Bool {
        let sendKey = SymmetricKey(data: Data(repeating: 7, count: 32))
        let recvKey = SymmetricKey(data: Data(repeating: 8, count: 32))
        let dummy = URLSession.shared.webSocketTask(with: URL(string: "wss://127.0.0.1:1/")!)
        socket = WebSocketTunnel(task: dummy, session: URLSession.shared)
        sendStream = AeadStream(key: sendKey)
        recvStream = AeadStream(key: recvKey)
        state = .ready
        let (_, bodyCont) = AsyncThrowingStream<Data, Error>.makeStream()
        let id = "debug-unsent-1"
        do {
            _ = try await withCheckedThrowingContinuation { (head: CheckedContinuation<RelayResponseHead, Error>) in
                httpCalls[id] = HTTPCall(head: head, body: bodyCont, wrote: false)
                retireCurrentLink(reason: Self.routeSwitchReason, cause: .routeSwitch)
            }
            return false
        } catch let err as RelayError {
            if case .unsent = err { return true }
            return false
        } catch {
            return false
        }
    }
    #endif
}
