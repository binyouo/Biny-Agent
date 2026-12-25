import Foundation

/// Why a tunnel went away. Logged with every teardown and reported to the
/// Mac (its mobile-relay.log) over the next link, so "the relay keeps
/// dropping" can be told apart: the relay or the Mac closed it, the phone
/// changed networks, the heartbeat found it dead, a check after resume
/// failed, ... (yetone, 2026-11-26: "为啥中继服务老是会断开？").
enum LinkDropCause: String, Sendable, Codable, CaseIterable {
    /// The far end closed the socket with a close frame (code and reason
    /// in the detail): the relay dropped it (1012 when the Mac's own relay
    /// link came back), or the Mac did.
    case serverClosed = "server-closed"
    /// The socket died without a close frame, on the same network: the
    /// path went away under it (NAT timeout, cellular hand-over, the edge).
    case socketError = "socket-error"
    /// The phone moved networks (Wi-Fi ⇄ cellular, a VPN came up).
    case networkChange = "network-change"
    /// Closed on purpose to change roads (relay ⇄ direct, a setting).
    case routeSwitch = "route-switch"
    /// Two heartbeat pings in a row went unanswered.
    case heartbeat
    /// Back in the app, the link (or the Mac behind it) did not answer.
    case resumeCheck = "resume-check"
    /// A request heard nothing and the Mac did not answer a probe.
    case stalled
    /// The Mac refused the handshake or the encrypted session broke.
    case handshake
    /// No road could be dialled.
    case dialFailed = "dial-failed"
    /// The app closed it (sign-out, unpairing, backgrounded for long).
    case client
    /// The socket died while the app was in the background: iOS freezes a
    /// backgrounded app and aborts its sockets ("Software caused connection
    /// abort", POSIX 53), relay and direct alike, and the app finds it on
    /// the way back. Not the network's doing, and no reason to leave the
    /// direct road (yetone, 2026-12-06: "同一个局域网中，还会掉线").
    case suspended

    /// Not an outage: nothing to look into.
    var expected: Bool { self == .routeSwitch || self == .client }

    /// A socket that ended on its own: told apart by whether the far end
    /// said goodbye and whether the phone's network changed under it.
    /// `backgrounded`: the app went to the background since the link came up.
    static func ofClosedSocket(closeCode: Int?, closeReason: String?, networkMoved: Bool, backgrounded: Bool = false, error: String) -> (LinkDropCause, String) {
        if let code = closeCode, code != 0 {
            let reason = closeReason.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
            return (.serverClosed, reason.isEmpty ? "close \(code)" : "close \(code) \(reason)")
        }
        if networkMoved { return (.networkChange, error) }
        return (backgrounded ? .suspended : .socketError, error)
    }
}

/// One link that went away.
struct LinkDrop: Sendable, Codable, Equatable {
    var id = UUID()
    let at: Date
    let cause: LinkDropCause
    let detail: String
    /// relay, direct, or none (a dial that never got a link).
    let route: String
    /// Seconds the link had been up.
    let lived: Double?
    let network: String

    var json: [String: Any] {
        var o: [String: Any] = [
            "at": Self.iso.string(from: at),
            "cause": cause.rawValue,
            "detail": detail,
            "route": route,
            "network": network,
        ]
        if let lived { o["lived"] = (lived * 10).rounded() / 10 }
        return o
    }

    // ISO8601DateFormatter is thread-safe (Foundation documents it so);
    // it is only configured here, never mutated after.
    nonisolated(unsafe) private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

/// The drops not yet reported to the Mac, kept across launches (a link
/// that died in the background is reported after the next one comes up).
// @unchecked: UserDefaults is documented thread-safe but not marked Sendable.
struct LinkDropJournal: @unchecked Sendable {
    static let limit = 40
    static let path = "/api/mobile-relay/link-drops"
    private(set) var drops: [LinkDrop]
    private let store: UserDefaults?
    private let storeKey: String

    init(store: UserDefaults? = .standard, key: String = "relay.linkDrops") {
        self.store = store
        self.storeKey = key
        drops = store?.data(forKey: key).flatMap { try? JSONDecoder().decode([LinkDrop].self, from: $0) } ?? []
    }

    mutating func record(_ drop: LinkDrop) {
        guard !drop.cause.expected else { return }
        drops.append(drop)
        if drops.count > Self.limit { drops.removeFirst(drops.count - Self.limit) }
        save()
    }

    /// The Mac has these.
    mutating func reported(_ ids: Set<UUID>) {
        drops.removeAll { ids.contains($0.id) }
        save()
    }

    func body(device: String) -> Data? {
        try? JSONSerialization.data(withJSONObject: ["device": device, "drops": drops.map(\.json)])
    }

    private func save() {
        store?.set(try? JSONEncoder().encode(drops), forKey: storeKey)
    }
}

/// Whether the app is currently in the background and how many times it has
/// been there, readable from any actor. A link that dies while the app is in
/// the background, after a trip to the background, or that was opened during a
/// brief background wake before being proven alive in the foreground died while
/// iOS had the app frozen (see `LinkDropCause.suspended`).
enum AppPresence {
    struct Stamp: Sendable, Equatable {
        let backgroundings: Int
        let inBackground: Bool
    }

    private struct State {
        var count = 0
        var inBackground = false
        var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]
        var observing = false
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var state = State()

    static var backgroundings: Int { lock.withLock { state.count } }
    static var inBackground: Bool { lock.withLock { state.inBackground } }

    static func capture() -> Stamp {
        lock.withLock { Stamp(backgroundings: state.count, inBackground: state.inBackground) }
    }

    /// True if the app was already in the background when `stamp` was captured,
    /// is in the background now, or went to the background since.
    static func wasBackgrounded(since stamp: Stamp) -> Bool {
        lock.withLock { state.inBackground || stamp.inBackground || state.count != stamp.backgroundings }
    }

    static func wentToBackground() {
        lock.withLock {
            guard !state.inBackground else { return }
            state.inBackground = true
            state.count += 1
        }
    }

    static func becameActive() {
        let waiters: [CheckedContinuation<Void, Never>] = lock.withLock {
            state.inBackground = false
            let list = Array(state.waiters.values)
            state.waiters.removeAll()
            return list
        }
        for c in waiters { c.resume() }
    }

    /// Suspends while the app is in the background so passive socket loops do
    /// not open doomed 0-second connections during brief background wakes.
    /// Returns immediately when active or cancelled.
    static func waitUntilActive() async {
        guard inBackground, !Task.isCancelled else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                let resumeNow: Bool = lock.withLock {
                    if !state.inBackground || Task.isCancelled { return true }
                    state.waiters[id] = c
                    return false
                }
                if resumeNow { c.resume() }
            }
        } onCancel: {
            let c = lock.withLock { state.waiters.removeValue(forKey: id) }
            c?.resume()
        }
    }

    /// Subscribes synchronously to UIApplication lifecycle notifications so
    /// background transitions are recorded before SwiftUI's async `scenePhase`.
    static func observeLifecycle(center: NotificationCenter = .default, background: Notification.Name, foreground: [Notification.Name]) {
        let shouldInstall: Bool = lock.withLock {
            guard !state.observing else { return false }
            state.observing = true
            return true
        }
        guard shouldInstall else { return }
        center.addObserver(forName: background, object: nil, queue: nil) { _ in wentToBackground() }
        for name in foreground {
            center.addObserver(forName: name, object: nil, queue: nil) { _ in becameActive() }
        }
    }
}
