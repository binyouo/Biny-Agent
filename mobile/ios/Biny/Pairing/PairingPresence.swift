// Whether a paired computer the phone is not showing is online, for the
// dots in Settings → Your Devices (Discord: jjb). The phone keeps one tunnel,
// to the device on screen; for the others it asks the relay. A desktop with
// Remote Access keeps a socket on the relay while it runs, so the relay
// answers a request for one that is away itself, with a 502 that carries
// `x-biny-tunnel-offline`; any other answer came from the desktop (which
// turns away a plain request on an E2E pairing with a 403) and means it is
// there. A LAN pairing is asked for /api/health directly.

import Foundation

enum PairingPresence: Equatable, Sendable {
    case online, offline
}

/// What /api/health says about the computer behind a pairing: its name and
/// its own id (`deviceId`, servers from 0.4.1540 on), and whether it has no
/// desktop to show (`display: false`, a server nobody is signed in to).
struct MacIdentity: Equatable, Sendable {
    var name: String?
    var deviceId: String?
    var noDisplay: Bool

    init(name: String?, deviceId: String?, noDisplay: Bool = false) {
        self.name = Self.clean(name)
        self.deviceId = Self.clean(deviceId)
        self.noDisplay = noDisplay
    }

    init(health json: JSONValue?) {
        self.init(name: json?["name"]?.string, deviceId: json?["deviceId"]?.string, noDisplay: json?["display"]?.bool == false)
    }

    init?(healthBody data: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        self.init(name: o["name"] as? String, deviceId: o["deviceId"] as? String, noDisplay: o["display"] as? Bool == false)
    }

    private static func clean(_ s: String?) -> String? {
        let t = s?.trimmingCharacters(in: .whitespacesAndNewlines)
        return t?.isEmpty == false ? t : nil
    }
}

enum PairingPresenceProbe {
    static let offlineHeader = "x-biny-tunnel-offline"
    static let timeout: TimeInterval = 8

    /// The URL the probe asks: the relay's client path for the pairing's
    /// routing token, or the LAN server's health check.
    static func url(for link: PairingLink) -> URL? {
        if link.e2e {
            guard var comps = URLComponents(url: link.target, resolvingAgainstBaseURL: false) else { return nil }
            comps.scheme = comps.scheme == "http" || comps.scheme == "ws" ? "http" : "https"
            comps.setRelayPath("/c/\(RelayCrypto.routingToken(code: link.code))/__biny_presence__")
            comps.query = nil
            comps.fragment = nil
            return comps.url
        }
        return link.target.appendingPathComponent("api/health")
    }

    /// What an answer says. nil: the request did not get an answer (no
    /// network, the relay unreachable): nothing is known.
    static func classify(e2e: Bool, status: Int?, offlineHeader: Bool) -> PairingPresence? {
        guard let status else { return e2e ? nil : .offline }
        if e2e { return offlineHeader || status == 502 || status == 503 ? .offline : .online }
        return (200..<300).contains(status) ? .online : .offline
    }

    static func probe(_ link: PairingLink) async -> PairingPresence? {
        await probeWithIdentity(link).presence
    }

    /// The probe, with what a LAN pairing's /api/health said about the
    /// computer (a relay probe never reaches it, so there is none).
    static func probeWithIdentity(_ link: PairingLink) async -> (presence: PairingPresence?, identity: MacIdentity?) {
        guard let url = url(for: link) else { return (nil, nil) }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = "GET"
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, resp) = try await session.data(for: req)
            let http = resp as? HTTPURLResponse
            let state = classify(e2e: link.e2e, status: http?.statusCode, offlineHeader: http?.value(forHTTPHeaderField: offlineHeader) != nil)
            return (state, !link.e2e && state == .online ? MacIdentity(healthBody: data) : nil)
        } catch {
            return (classify(e2e: link.e2e, status: nil, offlineHeader: false), nil)
        }
    }
}
