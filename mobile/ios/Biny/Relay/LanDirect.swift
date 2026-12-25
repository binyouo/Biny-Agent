// LAN-direct: when the phone shares a network with the Mac, the tunnel skips
// the relay and dials the Mac's own E2E WebSocket (ws://host:port/__biny_e2e__).
// Same handshake, same frames; the pairing code still authenticates, so a
// wrong host simply fails the handshake. The Mac says where it listens via
// GET /__biny_lan__ over any tunnel, and the phone keeps the last answer.
// Away from home the same socket may answer over the internet: at the Mac's
// Tailscale addresses, or at its public ones (a global IPv6, or the router's
// IPv4 that UPnP forwards to it) — "the internet road", raced against the
// relay and taken only when it is no slower.

import CryptoKit
import Foundation
import Network

/// Which road the tunnel is on.
enum TunnelRoute: String, Sendable {
    /// Straight to the Mac on the local network.
    case direct
    /// Through the relay server.
    case relay
}

/// Which kind of direct road: what Settings and the title glyph name.
enum DirectRoad: String, Sendable {
    /// The Mac's own address on the local network.
    case lan
    /// The Mac's Tailscale address.
    case tailscale
    /// Across the open internet: the Mac's public address, or a WebRTC
    /// hole punched through both NATs.
    case internet
}

/// Which roads the user lets the tunnel take (Settings → Advanced →
/// Connection). Automatic tries the LAN, then Tailscale, then the relay.
/// Away from home a tailnet that reaches the Mac only through a far DERP
/// server (a phone in China, the Mac's tailnet abroad) can hold every
/// connect for seconds and drop mid-turn; people asked to turn it off.
enum RoutePreference: String, CaseIterable, Sendable {
    case automatic
    /// The LAN, then the relay: the Mac's tailnet addresses are never tried.
    case noTailnet
    /// The relay only.
    case relayOnly
    /// The Mac's tailnet addresses only: never the LAN, never the relay.
    /// For a phone that reaches its Mac over Tailscale and wants nothing to
    /// cross Biny's relay; with the tailnet down the connect fails instead
    /// of falling back (Discord: wk_apollo).
    case tailnetOnly

    static let defaultsKey = "relay.routePreference"
    static let changed = Notification.Name("biny.routePreferenceChanged")

    static var current: RoutePreference {
        UserDefaults.standard.string(forKey: defaultsKey).flatMap(RoutePreference.init(rawValue:)) ?? .automatic
    }

    var allowsDirect: Bool { self != .relayOnly }
    var allowsTailnet: Bool { self == .automatic || self == .tailnetOnly }
    var allowsRelay: Bool { self != .tailnetOnly }
}

/// How long a tailnet road that failed is left out of the direct checks on
/// that network. Each failure in a row waits longer, so a tailnet that keeps
/// dying is not switched back to every minute; one that held up for
/// `TailnetBench.healthyAfter` before dying starts over.
struct TailnetBench: Equatable {
    static let steps: [Duration] = [.seconds(300), .seconds(900), .seconds(3600)]
    static let healthyAfter: Duration = .seconds(900)

    private(set) var strikes = 0
    private(set) var until: ContinuousClock.Instant?

    /// `lived`: how long the failed link was up (nil: it never came up).
    mutating func strike(now: ContinuousClock.Instant, lived: Duration? = nil) {
        if let lived, lived >= Self.healthyAfter { strikes = 0 }
        strikes += 1
        until = now + Self.steps[min(strikes, Self.steps.count) - 1]
    }

    func benched(now: ContinuousClock.Instant) -> Bool {
        guard let until else { return false }
        return now < until
    }
}

/// Where the Mac's LAN server listens: `<hostname>.local` first, then its
/// private IPv4 addresses. `tailnet`: its Tailscale addresses, tried only
/// when no `hosts` entry answers — a proxy app answers TCP for any address,
/// so mixed in they could win the race at home and fail the handshake.
/// `publicHosts` (`public` in the JSON): its addresses on the open internet,
/// a global IPv6 of its own or the router's IPv4 forwarded to it by UPnP.
/// They are the same kind of road as the tailnet (`remote`) and are tried
/// the same way, but the "Skip Tailscale" setting leaves them in.
struct LanCandidates: Codable, Sendable, Equatable {
    let port: Int
    let hosts: [String]
    let tailnet: [String]
    let publicHosts: [String]

    init(port: Int, hosts: [String], tailnet: [String] = [], publicHosts: [String] = []) {
        self.port = port
        self.hosts = hosts
        self.tailnet = tailnet
        self.publicHosts = publicHosts
    }

    private enum CodingKeys: String, CodingKey {
        case port, hosts, tailnet
        case publicHosts = "public"
    }

    /// Candidates saved before the tailnet (or the public road) existed decode with none.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        port = try c.decode(Int.self, forKey: .port)
        hosts = try c.decode([String].self, forKey: .hosts)
        tailnet = try c.decodeIfPresent([String].self, forKey: .tailnet) ?? []
        publicHosts = try c.decodeIfPresent([String].self, forKey: .publicHosts) ?? []
    }

    /// The body of GET /__biny_lan__: an object, or `null` when the Mac has
    /// no LAN server.
    init?(json: Any) {
        guard let obj = json as? [String: Any],
              let port = obj["port"] as? Int, (1...65535).contains(port),
              let hosts = obj["hosts"] as? [String] else { return nil }
        let clean = hosts.filter { !$0.isEmpty }
        guard !clean.isEmpty else { return nil }
        self.port = port
        self.hosts = clean
        self.tailnet = Self.strings(obj["tailnet"])
        self.publicHosts = Self.strings(obj["public"])
    }

    private static func strings(_ v: Any?) -> [String] {
        ((v as? [Any]) ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }
    }

    /// Every address, for logs.
    var allHosts: [String] { hosts + tailnet + publicHosts }

    /// The addresses across the internet: the tailnet, then the public ones.
    var remote: [String] { tailnet + publicHosts }

    /// The "Skip Tailscale" setting: the same candidates without the tailnet.
    func withoutTailnet() -> LanCandidates {
        LanCandidates(port: port, hosts: hosts, tailnet: [], publicHosts: publicHosts)
    }

    /// The "Tailscale only" setting: the tailnet addresses alone, or nil
    /// when the Mac has reported none.
    var tailnetAlone: LanCandidates? {
        tailnet.isEmpty ? nil : LanCandidates(port: port, hosts: [], tailnet: tailnet, publicHosts: [])
    }

    /// The internet road alone (no LAN hosts).
    var remoteOnly: LanCandidates {
        LanCandidates(port: port, hosts: [], tailnet: tailnet, publicHosts: publicHosts)
    }

    /// What kind of road `host` is, for the log: "tailnet", "public" or "".
    func roadLabel(_ host: String) -> String {
        tailnet.contains(host) ? "tailnet" : publicHosts.contains(host) ? "public" : ""
    }

    func url(host: String) -> URL? {
        // An IPv6 literal goes in brackets (URLComponents won't add them).
        if host.contains(":") {
            guard host.allSatisfy({ $0.isHexDigit || $0 == ":" || $0 == "." }) else { return nil }
            return URL(string: "ws://[\(host)]:\(port)/__biny_e2e__")
        }
        var comps = URLComponents()
        comps.scheme = "ws"
        comps.host = host
        comps.port = port
        comps.path = "/__biny_e2e__"
        return comps.url
    }

    /// A LAN host answered the probe but failed the handshake: the tailnet
    /// addresses alone, to try before giving up, or nil. Behind a proxy VPN
    /// the probe proves nothing, since the VPN takes TCP for any address
    /// it carries: away from home a LAN address "answered" first, failed,
    /// and the Mac's tailnet addresses, which the same VPN can route
    /// (Shadowrocket's Tailscale node), were never dialed. The Tailscale
    /// app carries only its own range, so there the LAN miss was honest
    /// and the tailnet won (Discord: Kayphoon).
    /// The Mac's public addresses are retried the same way.
    func tailnetRetry(after failed: LanReach, tailnetLeftOut: Bool) -> LanCandidates? {
        guard !failed.tailnet, !tailnetLeftOut, !remote.isEmpty else { return nil }
        return remoteOnly
    }
}

/// The last candidates each pairing's Mac reported, keyed by a hash of its
/// routing token so the defaults never hold anything derived 1:1 from the code.
enum LanCandidateStore {
    private static func key(code: String) -> String {
        let token = RelayCrypto.routingToken(code: code)
        let digest = SHA256.hash(data: Data(token.utf8))
        return "relay.lan." + digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    static func load(code: String) -> LanCandidates? {
        guard let data = UserDefaults.standard.data(forKey: key(code: code)) else { return nil }
        return try? JSONDecoder().decode(LanCandidates.self, from: data)
    }

    static func save(_ c: LanCandidates?, code: String) {
        if let c, let data = try? JSONEncoder().encode(c) {
            UserDefaults.standard.set(data, forKey: key(code: code))
        } else {
            UserDefaults.standard.removeObject(forKey: key(code: code))
        }
    }
}

/// The road that last connected on each network, kept across launches:
/// after the Mac restarts (an update) or the app comes back, a connect on
/// the same network dials the Mac's address that worked there without
/// probing every candidate first, or goes straight to the relay where the
/// relay was the road. Keyed per pairing; a network is its `NetworkSnapshot.key`.
enum RouteMemory {
    struct Entry: Codable, Equatable {
        let route: String
        let host: String?
        let at: Date
    }

    struct Last {
        let route: TunnelRoute
        let host: String?
        let at: Date
        var age: String {
            let s = Int(Date().timeIntervalSince(at))
            return s < 120 ? "\(s)s ago" : s < 7200 ? "\(s / 60)m ago" : "\(s / 3600)h ago"
        }
    }

    /// Older than this, a network's road is probed afresh.
    static let maxAge: TimeInterval = 7 * 24 * 3600
    /// Networks kept per pairing (the newest).
    static let maxNetworks = 16

    private static func key(code: String) -> String {
        let token = RelayCrypto.routingToken(code: code)
        let digest = SHA256.hash(data: Data(token.utf8))
        return "relay.route." + digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    private static func load(code: String) -> [String: Entry] {
        guard let data = UserDefaults.standard.data(forKey: key(code: code)) else { return [:] }
        return (try? JSONDecoder().decode([String: Entry].self, from: data)) ?? [:]
    }

    private static func store(_ all: [String: Entry], code: String) {
        let kept = all.sorted { $0.value.at > $1.value.at }.prefix(maxNetworks)
        if let data = try? JSONEncoder().encode(Dictionary(uniqueKeysWithValues: kept.map { ($0.key, $0.value) })) {
            UserDefaults.standard.set(data, forKey: key(code: code))
        }
    }

    static func last(code: String, network: String, now: Date = Date()) -> Last? {
        guard let e = load(code: code)[network], now.timeIntervalSince(e.at) < maxAge,
              let route = TunnelRoute(rawValue: e.route) else { return nil }
        return Last(route: route, host: e.host, at: e.at)
    }

    static func remember(code: String, network: String, route: TunnelRoute, host: String?, now: Date = Date()) {
        var all = load(code: code)
        all[network] = Entry(route: route.rawValue, host: route == .direct ? host : nil, at: now)
        store(all, code: code)
    }

    static func forget(code: String, network: String) {
        var all = load(code: code)
        guard all.removeValue(forKey: network) != nil else { return }
        store(all, code: code)
    }
}

extension Duration {
    /// Whole milliseconds, for the connection log ("412ms").
    var ms: String {
        let c = components
        return "\(c.seconds * 1000 + c.attoseconds / 1_000_000_000_000_000)ms"
    }
}

/// An active IPv4 subnet on a local Personal Hotspot interface (`bridge100`, `ap1`).
/// Used to recognize Mac candidates sitting on this iPhone's hotspot and keep
/// unrelated private addresses off cellular (Discord: flydreamu2).
struct Ipv4Subnet: Sendable, Equatable, Hashable {
    let iface: String
    let address: String
    let prefixLength: Int

    func contains(_ host: String) -> Bool {
        guard (1...32).contains(prefixLength),
              let net = Self.parseIpv4(address),
              let target = Self.parseIpv4(host) else { return false }
        let mask: UInt32 = prefixLength == 32 ? UInt32.max : (UInt32.max << UInt32(32 - prefixLength))
        return (net & mask) == (target & mask)
    }

    static func isHotspotInterfaceName(_ name: String) -> Bool {
        guard let r = name.range(of: #"^(bridge\d+|ap\d+)$"#, options: [.regularExpression, .caseInsensitive]) else { return false }
        return r == name.startIndex..<name.endIndex
    }

    static func parseIpv4(_ host: String) -> UInt32? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var out: UInt32 = 0
        for p in parts {
            guard !p.isEmpty, p.count <= 3, let n = UInt32(p), n <= 255 else { return nil }
            out = (out << 8) | n
        }
        return out
    }

    static func isPrivateIpv4(_ ip: UInt32) -> Bool {
        let a = (ip >> 24) & 0xff
        let b = (ip >> 16) & 0xff
        return a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168)
    }

    static func activeHotspotSubnets() -> [Ipv4Subnet] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [] }
        defer { freeifaddrs(first) }
        var out: [Ipv4Subnet] = []
        var cur: UnsafeMutablePointer<ifaddrs>? = first
        while let ptr = cur {
            defer { cur = ptr.pointee.ifa_next }
            let flags = Int32(ptr.pointee.ifa_flags)
            guard (flags & (IFF_UP | IFF_RUNNING)) == (IFF_UP | IFF_RUNNING),
                  (flags & IFF_LOOPBACK) == 0,
                  let namePtr = ptr.pointee.ifa_name,
                  let addrPtr = ptr.pointee.ifa_addr,
                  addrPtr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let name = String(cString: namePtr)
            guard isHotspotInterfaceName(name) else { continue }
            let sinAddr = addrPtr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
            let ip = UInt32(bigEndian: sinAddr)
            guard isPrivateIpv4(ip) else { continue }
            let ipStr = "\((ip >> 24) & 0xff).\((ip >> 16) & 0xff).\((ip >> 8) & 0xff).\(ip & 0xff)"
            var prefix = 24
            if let maskPtr = ptr.pointee.ifa_netmask, maskPtr.pointee.sa_family == UInt8(AF_INET) {
                let maskNet = maskPtr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
                let maskHost = UInt32(bigEndian: maskNet)
                prefix = maskHost.nonzeroBitCount
            }
            if (8...30).contains(prefix) {
                out.append(Ipv4Subnet(iface: name, address: ipStr, prefixLength: prefix))
            }
        }
        out.sort { ($0.iface, $0.address, $0.prefixLength) < ($1.iface, $1.address, $1.prefixLength) }
        return out
    }
}

/// The phone's current network, as far as LAN-direct cares.
struct NetworkSnapshot: Sendable, Equatable, CustomStringConvertible {
    /// The Mac may be reachable directly: the path runs over Wi-Fi or wired
    /// Ethernet, through a VPN on the phone (Surge, Clash, Tailscale, a
    /// WireGuard tunnel; its `.other` interface sits on the path), or while
    /// Personal Hotspot is serving a local bridge (`bridge100`). Cellular
    /// alone never is.
    let local: Bool
    /// Through a VPN with no Wi-Fi/Ethernet or hotspot under it: the direct
    /// road, if any, rides cellular, so its sockets must be allowed onto it.
    let tunnelOnly: Bool
    /// Active Personal Hotspot IPv4 subnets on this phone.
    let hotspotSubnets: [Ipv4Subnet]
    /// Personal Hotspot is the only local LAN (no Wi-Fi/Ethernet or VPN).
    let hotspotOnly: Bool
    /// No Wi-Fi/Ethernet STA interface is on the path, so direct sockets
    /// (VPN-on-cellular, hotspot-on-cellular, or split-tunnel tailnet) must
    /// not set `allowsCellularAccess = false` / prohibit `.cellular`.
    let allowsCellularDirect: Bool
    /// Tells one network from another: the local interfaces and their
    /// gateways. SSIDs need an entitlement; a gateway change is close enough.
    let key: String
    /// Online at all.
    let online: Bool

    var hotspot: Bool { !hotspotSubnets.isEmpty }

    func matchesHotspot(_ host: String) -> Bool {
        hotspotSubnets.contains { $0.contains(host) }
    }

    func hotspotCandidates(_ c: LanCandidates) -> [String] {
        hotspotSubnets.isEmpty ? [] : c.hosts.filter { matchesHotspot($0) }
    }

    /// Online, but neither on Wi-Fi/Ethernet nor behind a VPN or hotspot:
    /// only the Mac's tailnet addresses can still answer. Tailscale with no
    /// exit node is a split tunnel that carries 100.64.0.0/10 alone, so the
    /// path stays plain cellular and never reads as `local`; away from home
    /// the phone kept the relay and never tried the tailnet (Discord: jym).
    var tailnetOnly: Bool { online && !local }

    init(_ path: NWPath) {
        self.init(
            satisfied: path.status == .satisfied,
            interfaces: path.availableInterfaces.map { ($0.type, $0.name) },
            usesLan: path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet),
            usesTunnel: path.usesInterfaceType(.other),
            gateways: path.gateways.map { "\($0)" },
            hotspotSubnets: Ipv4Subnet.activeHotspotSubnets()
        )
    }

    init(satisfied: Bool, interfaces: [(NWInterface.InterfaceType, String)], usesLan: Bool, usesTunnel: Bool, gateways: [String], hotspotSubnets: [Ipv4Subnet] = []) {
        let lan = interfaces.filter { $0.0 == .wifi || $0.0 == .wiredEthernet }.map(\.1)
        let hs = satisfied ? hotspotSubnets : []
        let hasHotspot = !hs.isEmpty
        online = satisfied
        self.hotspotSubnets = hs
        hotspotOnly = satisfied && hasHotspot && lan.isEmpty && !usesLan && !usesTunnel
        tunnelOnly = satisfied && usesTunnel && lan.isEmpty && !hasHotspot
        local = satisfied && (usesLan || usesTunnel || hasHotspot)
        allowsCellularDirect = satisfied && ((lan.isEmpty && !usesLan) && (usesTunnel || hasHotspot || !local))
        if !satisfied {
            key = "offline"
        } else if hasHotspot && lan.isEmpty && !usesLan {
            let hsKeys = ["hotspot"] + hs.map { "\($0.iface),\($0.address)/\($0.prefixLength)" }
            if usesTunnel {
                key = (hsKeys + ["tunnel"] + interfaces.filter { $0.0 == .other }.map(\.1)).joined(separator: ",")
            } else {
                key = hsKeys.joined(separator: ",")
            }
        } else if tunnelOnly {
            key = (["tunnel"] + interfaces.filter { $0.0 == .other }.map(\.1)).joined(separator: ",")
        } else {
            key = (lan + ["gw"] + gateways.sorted()).joined(separator: ",")
        }
    }

    var description: String { "\(local ? "local" : "not local")\(hotspot ? " (hotspot)" : "") [\(key)]" }
}

/// NWPathMonitor behind a lock: the latest snapshot is readable from any
/// actor, and changes go to one handler.
final class NetworkWatch: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    private var latest: NetworkSnapshot?
    private var lastPath: NWPath?
    private var handler: (@Sendable (NetworkSnapshot) -> Void)?

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let snap = NetworkSnapshot(path)
            self.update(snap, path: path)
        }
        monitor.start(queue: DispatchQueue(label: "biny.network-watch", qos: .utility))
    }

    deinit { monitor.cancel() }

    func onChange(_ h: @escaping @Sendable (NetworkSnapshot) -> Void) {
        lock.lock(); handler = h; lock.unlock()
    }

    var current: NetworkSnapshot? { lock.lock(); defer { lock.unlock() }; return latest }

    /// Re-reads Personal Hotspot interfaces (`getifaddrs`): turning hotspot on
    /// or a Mac joining it does not fire `NWPathMonitor` because the upstream
    /// default route stays cellular.
    @discardableResult
    func refresh() -> NetworkSnapshot? {
        lock.lock()
        let path = lastPath
        let cur = latest
        lock.unlock()
        guard let path else { return cur }
        let snap = NetworkSnapshot(path)
        update(snap, path: path)
        return snap
    }

    /// The monitor's first answer lands a few milliseconds after start; a
    /// connect right at launch waits that long rather than guessing.
    func current(waitingUpTo limit: Duration) async -> NetworkSnapshot? {
        let deadline = ContinuousClock.now + limit
        while ContinuousClock.now < deadline {
            if let s = current { return s }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return current
    }

    private func update(_ s: NetworkSnapshot, path: NWPath) {
        lock.lock()
        lastPath = path
        let changed = latest != s
        latest = s
        let h = handler
        lock.unlock()
        if changed { h?(s) }
    }
}

/// The candidate that answered, and whether it is across the internet (the
/// Mac's tailnet or public address) rather than on this LAN.
struct LanReach: Sendable, Equatable {
    let host: String
    let tailnet: Bool
}

/// LAN hosts always win over the relay. A tailnet address is a road through
/// the internet, often relayed by Tailscale's DERP far from home, and can be
/// slower than Biny's relay: it is taken only when its round trip (the
/// handshake's hi → hi, the same measure the relay's dial gives) is no
/// slower than the relay's, and left again only when the relay is clearly
/// faster, so two close roads don't flap.
enum RouteChoice {
    /// The tailnet must be this much slower than the relay before the tunnel leaves it.
    static let switchBackMargin = 1.3

    /// Take the tailnet over the relay? Unmeasured relay: yes, as before
    /// (the check on the tailnet road measures it and moves if it must).
    static func preferTailnet(tailnetRTT: Duration, relayRTT: Duration?) -> Bool {
        guard let relayRTT else { return true }
        return tailnetRTT <= relayRTT
    }

    /// On the tailnet: is the relay faster by more than the margin?
    static func relayClearlyFaster(directRTT: Duration, relayRTT: Duration) -> Bool {
        directRTT > relayRTT * switchBackMargin
    }
}

/// What a direct check probes on a network.
struct DirectProbePlan: Equatable {
    let candidates: LanCandidates
    /// The probe and the handshake may ride cellular (a VPN on cellular, or
    /// the tailnet from cellular).
    let overCellular: Bool
    let lanOnly: Bool

    /// nil: nothing worth probing here. On Wi-Fi/Ethernet or a VPN, every
    /// candidate (the tailnet unless it was slower than the relay a moment
    /// ago); otherwise only the tailnet ones, which a split-tunnel Tailscale
    /// routes over cellular.
    static func make(_ net: NetworkSnapshot, _ c: LanCandidates, tailnetSlow: Bool) -> DirectProbePlan? {
        if net.hotspotOnly {
            let matched = net.hotspotCandidates(c)
            if !matched.isEmpty {
                return DirectProbePlan(
                    candidates: LanCandidates(port: c.port, hosts: matched, tailnet: c.tailnet, publicHosts: c.publicHosts),
                    overCellular: true,
                    lanOnly: tailnetSlow
                )
            }
            guard !tailnetSlow, !c.remote.isEmpty else { return nil }
            return DirectProbePlan(candidates: c.remoteOnly, overCellular: true, lanOnly: false)
        }
        if net.local { return DirectProbePlan(candidates: c, overCellular: net.allowsCellularDirect, lanOnly: tailnetSlow) }
        guard net.tailnetOnly, !tailnetSlow, !c.remote.isEmpty else { return nil }
        return DirectProbePlan(candidates: c.remoteOnly, overCellular: true, lanOnly: false)
    }
}

extension DirectProbePlan {
    /// The relay failed on a connect that raced no direct dial: what to try
    /// before giving up. The memories that kept the direct road out of the
    /// race (the relay was the road last time, direct failed a moment ago,
    /// the tailnet was slower than the relay) choose between two roads; with
    /// the relay down only one is left. Only the Settings switches count.
    /// Before this a relay that failed at once (X: tokensflow, "relay failed
    /// in 28ms") ended the connect without the tailnet ever being tried.
    static func afterRelayFailure(_ net: NetworkSnapshot, _ c: LanCandidates, allowsTailnet: Bool) -> DirectProbePlan? {
        guard let plan = make(net, allowsTailnet ? c : c.withoutTailnet(), tailnetSlow: false) else { return nil }
        return plan.candidates.hosts.isEmpty && plan.candidates.remote.isEmpty ? nil : plan
    }
}

enum LanProbe {
    /// The first candidate host that accepts a TCP connection within
    /// `timeout`, all tried at once. A host on another network, a Mac that
    /// is off and a denied Local Network permission all come back nil.
    /// `overCellular`: the phone reaches its LAN only through a VPN riding
    /// cellular, so the probe may use it.
    /// A LAN host that answers wins over a `tailnet` one.
    static func firstReachable(_ c: LanCandidates, timeout: Duration, overCellular: Bool = false) async -> String? {
        await reach(c, timeout: timeout, overCellular: overCellular)?.host
    }

    /// A tailnet address is a road through the internet, often across an
    /// ocean or through Tailscale's DERP: its TCP connect can take most of a
    /// second where a LAN host answers in a few ms, so it gets its own,
    /// longer wait (never shorter than the LAN one).
    static let tailnetProbeTimeout: Duration = .milliseconds(2500)

    static func tailnetTimeout(lan timeout: Duration) -> Duration {
        max(timeout, tailnetProbeTimeout)
    }

    /// `firstReachable`, telling a LAN host from a tailnet one. `lanOnly`
    /// leaves the tailnet out (it was slower than the relay a moment ago,
    /// or the question is whether the Mac is on this very network).
    /// The tailnet is probed beside the LAN hosts, not after them, so a
    /// phone away from home doesn't wait out the LAN timeout first; a LAN
    /// host that answers within its timeout still wins.
    static func reach(_ c: LanCandidates, timeout: Duration, overCellular: Bool = false, lanOnly: Bool = false) async -> LanReach? {
        let tailnet = lanOnly ? [] : c.remote
        let tailnetWait = tailnetTimeout(lan: timeout)
        return await withTaskGroup(of: LanReach.self) { group in
            var lanPending = !c.hosts.isEmpty
            if lanPending {
                group.addTask {
                    // A miss is reported too (an empty host), so the wait on the tailnet can end.
                    await firstReachable(c.hosts, port: c.port, timeout: timeout, overCellular: overCellular)
                        .map { LanReach(host: $0, tailnet: false) } ?? LanReach(host: "", tailnet: false)
                }
            }
            if !tailnet.isEmpty {
                group.addTask {
                    await firstReachable(tailnet, port: c.port, timeout: tailnetWait, overCellular: overCellular)
                        .map { LanReach(host: $0, tailnet: true) } ?? LanReach(host: "", tailnet: true)
                }
            }
            var tailnetHit: LanReach?
            for await r in group {
                if !r.tailnet {
                    lanPending = false
                    if !r.host.isEmpty { group.cancelAll(); return r }
                    if let tailnetHit { group.cancelAll(); return tailnetHit }
                } else if !r.host.isEmpty {
                    if !lanPending { group.cancelAll(); return r }
                    tailnetHit = r
                }
            }
            return tailnetHit
        }
    }

    private static func firstReachable(_ hosts: [String], port: Int, timeout: Duration, overCellular: Bool) async -> String? {
        await withTaskGroup(of: String?.self) { group in
            for host in hosts {
                group.addTask { await reachable(host: host, port: port, timeout: timeout, overCellular: overCellular) ? host : nil }
            }
            for await result in group {
                if let result {
                    group.cancelAll()
                    return result
                }
            }
            return nil
        }
    }

    private static func reachable(host: String, port: Int, timeout: Duration, overCellular: Bool) async -> Bool {
        guard let nwPort = NWEndpoint.Port(rawValue: UInt16(port)) else { return false }
        let params = NWParameters.tcp
        // A private address must never wander out over bare cellular; under
        // a VPN on cellular the VPN routes it.
        if !overCellular { params.prohibitedInterfaceTypes = [.cellular] }
        let connection = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: params)
        let once = Once()
        let queue = DispatchQueue(label: "biny.lan-probe", qos: .userInitiated)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
                let finish: @Sendable (Bool) -> Void = { ok in
                    guard once.claim() else { return }
                    connection.cancel()
                    c.resume(returning: ok)
                }
                connection.stateUpdateHandler = { state in
                    switch state {
                    case .ready: finish(true)
                    // `.waiting` is the stack retrying something already
                    // refused (no route, denied permission): not reachable now.
                    case .waiting, .failed, .cancelled: finish(false)
                    default: break
                    }
                }
                connection.start(queue: queue)
                queue.asyncAfter(deadline: .now() + .milliseconds(Int(timeout / .milliseconds(1)))) { finish(false) }
            }
        } onCancel: {
            connection.cancel()
        }
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func claim() -> Bool {
            lock.lock(); defer { lock.unlock() }
            if done { return false }
            done = true
            return true
        }
    }
}

/// A window during which a tunnel close is the tunnel changing roads on
/// purpose, readable synchronously from the main actor so a socket that ends
/// in that window doesn't flash a "Reconnecting…" banner.
final class RouteSwitchMarker: @unchecked Sendable {
    private let lock = NSLock()
    private var until: ContinuousClock.Instant?

    func mark(for d: Duration) {
        lock.lock(); until = .now + d; lock.unlock()
    }

    var active: Bool {
        lock.lock(); defer { lock.unlock() }
        guard let until else { return false }
        return ContinuousClock.now < until
    }
}
