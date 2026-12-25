import Foundation

/// In-process broadcaster used by Appshot subsystems (e.g. the bare-modifier
/// monitor) to push unsolicited events to subscribed socket clients.
///
/// Wire shape — each event becomes one NDJSON line on the daemon socket:
/// ```
/// {"evt":true,"topic":"appshot.monitor","payload":{"type":"down","hotkey":"DoubleCommand"}}
/// ```
/// The TypeScript `ComputerUseManager` looks for `evt:true` lines and routes
/// them to topic subscribers; regular request/response (`id` correlation)
/// keeps working unchanged.
///
/// Mirror of Codex's `subscribeFromHost` worker-bus pattern: the daemon stays
/// purely request/response for everything else, only this one channel is
/// server-push.
final class AppshotEvents {
    static let shared = AppshotEvents()

    /// Topic → sink id → sink closure. A sink is a closure that writes one
    /// NDJSON line (with trailing newline already appended) into the client's
    /// serialised write queue.
    private var sinks: [String: [UInt64: (Data) -> Void]] = [:]
    private var nextId: UInt64 = 1
    private let lock = NSLock()

    /// Register an event sink for `topic`. Returns a token to pass to
    /// `unsubscribe`. The sink must serialise writes itself (the daemon's
    /// per-connection write queue handles that).
    func subscribe(topic: String, _ sink: @escaping (Data) -> Void) -> UInt64 {
        lock.lock(); defer { lock.unlock() }
        let id = nextId; nextId &+= 1
        sinks[topic, default: [:]][id] = sink
        return id
    }

    func unsubscribe(topic: String, token: UInt64) {
        lock.lock(); defer { lock.unlock() }
        sinks[topic]?.removeValue(forKey: token)
        if sinks[topic]?.isEmpty == true { sinks.removeValue(forKey: topic) }
    }

    /// Drop every subscription owned by a connection. Called when the client
    /// socket closes so we don't write into a dead fd.
    func unsubscribeAll(tokens: [(String, UInt64)]) {
        lock.lock(); defer { lock.unlock() }
        for (t, id) in tokens {
            sinks[t]?.removeValue(forKey: id)
            if sinks[t]?.isEmpty == true { sinks.removeValue(forKey: t) }
        }
    }

    /// Broadcast `payload` on `topic`. Caller owns the payload shape — the
    /// broadcaster only frames it as `{evt,topic,payload}\n`.
    func broadcast(topic: String, payload: [String: Any]) {
        let envelope: [String: Any] = [
            "evt": true,
            "topic": topic,
            "payload": payload,
        ]
        guard let body = try? JSONSerialization.data(withJSONObject: envelope, options: [.withoutEscapingSlashes]) else { return }
        var line = body; line.append(0x0A)

        lock.lock()
        let copy = sinks[topic]?.values.map { $0 } ?? []
        lock.unlock()

        for sink in copy { sink(line) }
    }

    /// Active subscriber count for `topic`. Used by services that gate
    /// expensive work (e.g. CGEventTap) on whether anyone's listening.
    func subscriberCount(topic: String) -> Int {
        lock.lock(); defer { lock.unlock() }
        return sinks[topic]?.count ?? 0
    }
}
