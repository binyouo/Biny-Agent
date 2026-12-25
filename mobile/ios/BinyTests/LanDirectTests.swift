import Network
import XCTest
@testable import Biny

final class LanDirectTests: XCTestCase {
    private func snap(_ interfaces: [(NWInterface.InterfaceType, String)], lan: Bool, tunnel: Bool, satisfied: Bool = true) -> NetworkSnapshot {
        NetworkSnapshot(satisfied: satisfied, interfaces: interfaces, usesLan: lan, usesTunnel: tunnel, gateways: ["192.168.1.1"])
    }

    func testCellularAloneNeverTriesDirect() {
        let s = snap([(.cellular, "pdp_ip0")], lan: false, tunnel: false)
        XCTAssertFalse(s.local)
        XCTAssertFalse(s.tunnelOnly)
    }

    func testTailnetIsProbedFromBareCellular() {
        // Tailscale with no exit node: a split tunnel, the path stays cellular.
        let cell = snap([(.other, "utun5"), (.cellular, "pdp_ip0")], lan: false, tunnel: false)
        XCTAssertTrue(cell.tailnetOnly)
        let c = LanCandidates(port: 23019, hosts: ["mac.local", "192.168.1.5"], tailnet: ["100.101.1.2"])
        let plan = DirectProbePlan.make(cell, c, tailnetSlow: false)
        XCTAssertEqual(plan?.candidates.hosts, [])
        XCTAssertEqual(plan?.candidates.tailnet, ["100.101.1.2"])
        XCTAssertEqual(plan?.overCellular, true)
        XCTAssertNil(DirectProbePlan.make(cell, c, tailnetSlow: true), "a tailnet slower than the relay is left alone")
        XCTAssertNil(DirectProbePlan.make(cell, LanCandidates(port: 23019, hosts: ["mac.local"]), tailnetSlow: false), "no tailnet, nothing to probe")
        let offline = snap([(.cellular, "pdp_ip0")], lan: false, tunnel: false, satisfied: false)
        XCTAssertNil(DirectProbePlan.make(offline, c, tailnetSlow: false))
    }

    func testWiFiPlanProbesEverything() {
        let wifi = snap([(.wifi, "en0")], lan: true, tunnel: false)
        XCTAssertFalse(wifi.tailnetOnly)
        let c = LanCandidates(port: 23019, hosts: ["mac.local"], tailnet: ["100.101.1.2"])
        XCTAssertEqual(DirectProbePlan.make(wifi, c, tailnetSlow: false), DirectProbePlan(candidates: c, overCellular: false, lanOnly: false))
        XCTAssertEqual(DirectProbePlan.make(wifi, c, tailnetSlow: true)?.lanOnly, true)
    }

    func testVPNOnCellularTriesDirectOverCellular() {
        // Surge / WireGuard on cellular, routing to the Mac's network.
        let s = snap([(.other, "utun4"), (.cellular, "pdp_ip0")], lan: false, tunnel: true)
        XCTAssertTrue(s.local)
        XCTAssertTrue(s.tunnelOnly)
        XCTAssertEqual(s.key, "tunnel,utun4")
    }

    func testVPNOverWiFiIsTheWiFi() {
        let wifi = snap([(.wifi, "en0")], lan: true, tunnel: false)
        let vpn = snap([(.other, "utun4"), (.wifi, "en0")], lan: false, tunnel: true)
        XCTAssertTrue(wifi.local)
        XCTAssertTrue(vpn.local)
        XCTAssertFalse(vpn.tunnelOnly, "under the VPN the phone is still on the Wi-Fi")
        XCTAssertEqual(vpn.key, wifi.key, "switching the VPN on at home is not a new network")
    }

    func testOffline() {
        let s = snap([(.other, "utun4")], lan: false, tunnel: true, satisfied: false)
        XCTAssertFalse(s.local)
        XCTAssertFalse(s.tunnelOnly)
        XCTAssertEqual(s.key, "offline")
    }

    func testTailnetIsReadApartFromTheHosts() throws {
        let c = try XCTUnwrap(LanCandidates(json: ["port": 23019, "hosts": ["mac.local", "192.168.1.9"], "tailnet": ["100.101.7.3", "", 3]]))
        XCTAssertEqual(c.hosts, ["mac.local", "192.168.1.9"])
        XCTAssertEqual(c.tailnet, ["100.101.7.3"])
        XCTAssertEqual(try JSONDecoder().decode(LanCandidates.self, from: JSONEncoder().encode(c)), c)
        // Saved by a build before the tailnet, or sent by an older Mac.
        let old = try JSONDecoder().decode(LanCandidates.self, from: Data(#"{"port":23019,"hosts":["mac.local"]}"#.utf8))
        XCTAssertEqual(old.tailnet, [])
        XCTAssertEqual(LanCandidates(json: ["port": 23019, "hosts": ["mac.local"]])?.tailnet, [])
    }

    func testTailnetIsTriedOnlyWhenNoLanHostAnswers() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { $0.cancel() }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let port = try XCTUnwrap(listener.port?.rawValue)
        let away = LanCandidates(port: Int(port), hosts: ["192.0.2.1"], tailnet: ["127.0.0.1"])
        let found = await LanProbe.firstReachable(away, timeout: .milliseconds(400))
        XCTAssertEqual(found, "127.0.0.1", "away from home the tailnet answers")
        let home = LanCandidates(port: Int(port), hosts: ["localhost"], tailnet: ["127.0.0.1"])
        let atHome = await LanProbe.firstReachable(home, timeout: .milliseconds(400))
        XCTAssertEqual(atHome, "localhost", "at home the LAN host wins")
    }
    func testTailnetIsTakenOnlyWhenNoSlowerThanTheRelay() {
        // Phone in China, Mac and self-hosted relay at home in Japan: Tailscale on DERP.
        XCTAssertFalse(RouteChoice.preferTailnet(tailnetRTT: .milliseconds(420), relayRTT: .milliseconds(90)))
        XCTAssertTrue(RouteChoice.preferTailnet(tailnetRTT: .milliseconds(40), relayRTT: .milliseconds(90)))
        XCTAssertTrue(RouteChoice.preferTailnet(tailnetRTT: .milliseconds(90), relayRTT: .milliseconds(90)), "a tie goes to the direct road")
        XCTAssertTrue(RouteChoice.preferTailnet(tailnetRTT: .milliseconds(420), relayRTT: nil), "relay unmeasured: try direct, as before")
    }

    func testTheTailnetIsLeftOnlyForAClearlyFasterRelay() {
        XCTAssertTrue(RouteChoice.relayClearlyFaster(directRTT: .milliseconds(420), relayRTT: .milliseconds(90)))
        XCTAssertFalse(RouteChoice.relayClearlyFaster(directRTT: .milliseconds(110), relayRTT: .milliseconds(90)), "within the margin: no flap")
        XCTAssertFalse(RouteChoice.relayClearlyFaster(directRTT: .milliseconds(116), relayRTT: .milliseconds(90)))
        XCTAssertTrue(RouteChoice.relayClearlyFaster(directRTT: .milliseconds(118), relayRTT: .milliseconds(90)))
        // Between taking the tailnet (≤ relay) and leaving it (> 1.3× relay)
        // lies a band where the road stays whichever it is on.
        let tailnet = Duration.milliseconds(100), relay = Duration.milliseconds(90)
        XCTAssertFalse(RouteChoice.preferTailnet(tailnetRTT: tailnet, relayRTT: relay))
        XCTAssertFalse(RouteChoice.relayClearlyFaster(directRTT: tailnet, relayRTT: relay))
    }

    func testReachTellsTheTailnetApart() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { $0.cancel() }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let port = Int(try XCTUnwrap(listener.port?.rawValue))
        let away = LanCandidates(port: port, hosts: ["192.0.2.1"], tailnet: ["127.0.0.1"])
        let reach = await LanProbe.reach(away, timeout: .milliseconds(400))
        XCTAssertEqual(reach, LanReach(host: "127.0.0.1", tailnet: true))
        let lanOnly = await LanProbe.reach(away, timeout: .milliseconds(400), lanOnly: true)
        XCTAssertNil(lanOnly, "a tailnet found slower is left out")
        let home = await LanProbe.reach(LanCandidates(port: port, hosts: ["localhost"], tailnet: ["127.0.0.1"]), timeout: .milliseconds(400))
        XCTAssertEqual(home, LanReach(host: "localhost", tailnet: false))
    }

    func testARelayFailureFallsBackToDirect() {
        // X: tokensflow — the relay was the road last time on this network, so
        // the connect dialed it alone; it failed in 28ms and the tailnet,
        // which answered, was never tried.
        let c = LanCandidates(port: 23019, hosts: ["mac.local"], tailnet: ["100.101.1.2"])
        let wifi = snap([(.wifi, "en0")], lan: true, tunnel: false)
        XCTAssertEqual(DirectProbePlan.afterRelayFailure(wifi, c, allowsTailnet: true), DirectProbePlan(candidates: c, overCellular: false, lanOnly: false))
        XCTAssertEqual(DirectProbePlan.afterRelayFailure(wifi, c, allowsTailnet: false)?.candidates.tailnet, [], "Settings: skip Tailscale")
        XCTAssertNil(DirectProbePlan.afterRelayFailure(wifi, LanCandidates(port: 23019, hosts: [], tailnet: ["100.101.1.2"]), allowsTailnet: false), "nothing left to try")

        let cell = snap([(.other, "utun5"), (.cellular, "pdp_ip0")], lan: false, tunnel: false)
        let away = DirectProbePlan.afterRelayFailure(cell, c, allowsTailnet: true)
        XCTAssertEqual(away?.candidates.hosts, [], "away from home only the tailnet can answer")
        XCTAssertEqual(away?.candidates.tailnet, ["100.101.1.2"])
        XCTAssertEqual(away?.overCellular, true)
        XCTAssertNil(DirectProbePlan.afterRelayFailure(cell, c, allowsTailnet: false))
        XCTAssertNil(DirectProbePlan.afterRelayFailure(cell, LanCandidates(port: 23019, hosts: ["mac.local"]), allowsTailnet: true))

        let vpn = snap([(.other, "utun3"), (.cellular, "pdp_ip0")], lan: false, tunnel: true)
        XCTAssertEqual(DirectProbePlan.afterRelayFailure(vpn, c, allowsTailnet: true)?.overCellular, true)
        let offline = snap([(.cellular, "pdp_ip0")], lan: false, tunnel: false, satisfied: false)
        XCTAssertNil(DirectProbePlan.afterRelayFailure(offline, c, allowsTailnet: true))
    }

    func testTheTailnetGetsLongerWaits() {
        XCTAssertEqual(LanProbe.tailnetTimeout(lan: .milliseconds(700)), .milliseconds(2500))
        XCTAssertEqual(LanProbe.tailnetTimeout(lan: .seconds(4)), .seconds(4), "never shorter than the LAN wait")
        let wifi = snap([(.wifi, "en0")], lan: true, tunnel: false)
        XCTAssertEqual(RelayTunnel.handshakeTimeout(wifi, tailnet: false), .seconds(3))
        XCTAssertEqual(RelayTunnel.handshakeTimeout(wifi, tailnet: true), .seconds(6), "a tailnet from Wi-Fi still crosses the internet")
        let cell = snap([(.other, "utun5"), (.cellular, "pdp_ip0")], lan: false, tunnel: false)
        XCTAssertEqual(RelayTunnel.handshakeTimeout(cell, tailnet: true), .seconds(6))
    }

    func testTheTailnetIsProbedBesideTheLan() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { $0.cancel() }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let port = Int(try XCTUnwrap(listener.port?.rawValue))
        // Both answer: the LAN host wins even when the tailnet is listed first.
        let both = await LanProbe.reach(LanCandidates(port: port, hosts: ["localhost"], tailnet: ["127.0.0.1"]), timeout: .milliseconds(400))
        XCTAssertEqual(both, LanReach(host: "localhost", tailnet: false))
        // No LAN host to wait for: the tailnet answer is taken at once.
        let started = ContinuousClock.now
        let tailnetOnly = await LanProbe.reach(LanCandidates(port: port, hosts: [], tailnet: ["127.0.0.1"]), timeout: .milliseconds(400))
        XCTAssertEqual(tailnetOnly, LanReach(host: "127.0.0.1", tailnet: true))
        XCTAssertLessThan(ContinuousClock.now - started, .milliseconds(350))
        // The LAN host never answers: the tailnet, probed meanwhile, is taken
        // once the LAN wait is over, not after a second probe round.
        let away = LanCandidates(port: port, hosts: ["192.0.2.1"], tailnet: ["127.0.0.1"])
        let t0 = ContinuousClock.now
        let reach = await LanProbe.reach(away, timeout: .milliseconds(400))
        XCTAssertEqual(reach, LanReach(host: "127.0.0.1", tailnet: true))
        XCTAssertLessThan(ContinuousClock.now - t0, .milliseconds(1200))
    }

    // MARK: RouteMemory

    func testRouteMemoryKeepsTheLastRoadPerNetwork() {
        let code = "route-memory-test-\(UUID().uuidString)"
        let home = "wifi:en0 gw 192.168.1.1", cafe = "wifi:en0 gw 10.0.0.1"
        XCTAssertNil(RouteMemory.last(code: code, network: home))
        RouteMemory.remember(code: code, network: home, route: .direct, host: "192.168.1.5")
        RouteMemory.remember(code: code, network: cafe, route: .relay, host: "ignored")
        XCTAssertEqual(RouteMemory.last(code: code, network: home)?.route, .direct)
        XCTAssertEqual(RouteMemory.last(code: code, network: home)?.host, "192.168.1.5")
        XCTAssertEqual(RouteMemory.last(code: code, network: cafe)?.route, .relay)
        XCTAssertNil(RouteMemory.last(code: code, network: cafe)?.host, "a relay entry keeps no host")
        // Another pairing never sees this one's roads.
        XCTAssertNil(RouteMemory.last(code: code + "-other", network: home))
        RouteMemory.forget(code: code, network: home)
        XCTAssertNil(RouteMemory.last(code: code, network: home))
        XCTAssertNotNil(RouteMemory.last(code: code, network: cafe))
        RouteMemory.forget(code: code, network: cafe)
    }

    func testRouteMemoryExpires() {
        let code = "route-memory-test-\(UUID().uuidString)"
        let then = Date(timeIntervalSinceNow: -RouteMemory.maxAge - 60)
        RouteMemory.remember(code: code, network: "n", route: .direct, host: "10.0.0.2", now: then)
        XCTAssertNil(RouteMemory.last(code: code, network: "n"))
        XCTAssertNotNil(RouteMemory.last(code: code, network: "n", now: then))
        RouteMemory.forget(code: code, network: "n")
    }

    func testRouteMemoryKeepsTheNewestNetworks() {
        let code = "route-memory-test-\(UUID().uuidString)"
        let base = Date()
        for i in 0..<(RouteMemory.maxNetworks + 4) {
            RouteMemory.remember(code: code, network: "n\(i)", route: .relay, host: nil, now: base.addingTimeInterval(Double(i)))
        }
        XCTAssertNil(RouteMemory.last(code: code, network: "n0", now: base))
        XCTAssertNotNil(RouteMemory.last(code: code, network: "n\(RouteMemory.maxNetworks + 3)", now: base))
        for i in 0..<(RouteMemory.maxNetworks + 4) { RouteMemory.forget(code: code, network: "n\(i)") }
    }

    /// Behind a proxy VPN (Shadowrocket's Tailscale node) a LAN address
    /// takes the probe away from home and fails the handshake: the tailnet
    /// is tried next instead of giving up (Discord: Kayphoon).
    func testTailnetIsTriedAfterALanHostFailsItsHandshake() {
        let c = LanCandidates(port: 23019, hosts: ["mac.local", "192.168.1.5"], tailnet: ["100.101.1.2"])
        XCTAssertEqual(c.tailnetRetry(after: LanReach(host: "192.168.1.5", tailnet: false), tailnetLeftOut: false),
                       LanCandidates(port: 23019, hosts: [], tailnet: ["100.101.1.2"]))
        // Not after the tailnet itself failed, nor when it is left out (Settings, benched, slow).
        XCTAssertNil(c.tailnetRetry(after: LanReach(host: "100.101.1.2", tailnet: true), tailnetLeftOut: false))
        XCTAssertNil(c.tailnetRetry(after: LanReach(host: "192.168.1.5", tailnet: false), tailnetLeftOut: true))
        // Nor with no tailnet address known.
        XCTAssertNil(LanCandidates(port: 23019, hosts: ["mac.local"]).tailnetRetry(after: LanReach(host: "mac.local", tailnet: false), tailnetLeftOut: false))
    }

    // MARK: The public road

    func testPublicAddressesAreRead() throws {
        let c = try XCTUnwrap(LanCandidates(json: ["port": 23019, "hosts": ["mac.local"], "tailnet": ["100.101.7.3"], "public": ["203.0.113.9", "2408:8207::5", ""]]))
        XCTAssertEqual(c.publicHosts, ["203.0.113.9", "2408:8207::5"])
        XCTAssertEqual(c.remote, ["100.101.7.3", "203.0.113.9", "2408:8207::5"])
        XCTAssertEqual(c.allHosts, ["mac.local", "100.101.7.3", "203.0.113.9", "2408:8207::5"])
        XCTAssertEqual(try JSONDecoder().decode(LanCandidates.self, from: JSONEncoder().encode(c)), c)
        let wire = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(c)) as? [String: Any])
        XCTAssertEqual(wire["public"] as? [String], ["203.0.113.9", "2408:8207::5"], "saved under the Mac's own key")
        XCTAssertEqual(LanCandidates(json: ["port": 23019, "hosts": ["mac.local"]])?.publicHosts, [])
        XCTAssertEqual(c.roadLabel("2408:8207::5"), "public")
        XCTAssertEqual(c.roadLabel("100.101.7.3"), "tailnet")
        XCTAssertEqual(c.roadLabel("mac.local"), "")
    }

    func testIPv6HostsAreBracketed() {
        let c = LanCandidates(port: 23019, hosts: ["mac.local"])
        XCTAssertEqual(c.url(host: "2408:8207::5")?.absoluteString, "ws://[2408:8207::5]:23019/__biny_e2e__")
        XCTAssertEqual(c.url(host: "203.0.113.9")?.absoluteString, "ws://203.0.113.9:23019/__biny_e2e__")
        XCTAssertEqual(c.url(host: "mac.local")?.absoluteString, "ws://mac.local:23019/__biny_e2e__")
        XCTAssertNil(c.url(host: "::1]/x"))
    }

    func testThePublicRoadIsTakenLikeTheTailnet() {
        let c = LanCandidates(port: 23019, hosts: ["mac.local"], publicHosts: ["2408:8207::5"])
        let cell = snap([(.cellular, "pdp_ip0")], lan: false, tunnel: false)
        // Away from home on bare cellular, the public address is worth a probe.
        let plan = DirectProbePlan.make(cell, c, tailnetSlow: false)
        XCTAssertEqual(plan?.candidates, LanCandidates(port: 23019, hosts: [], publicHosts: ["2408:8207::5"]))
        XCTAssertEqual(plan?.overCellular, true)
        XCTAssertNil(DirectProbePlan.make(cell, c, tailnetSlow: true), "slower than the relay a moment ago")
        // "Skip Tailscale" leaves the public road in.
        let both = LanCandidates(port: 23019, hosts: ["mac.local"], tailnet: ["100.101.1.2"], publicHosts: ["203.0.113.9"])
        XCTAssertEqual(DirectProbePlan.afterRelayFailure(cell, both, allowsTailnet: false)?.candidates.remote, ["203.0.113.9"])
        XCTAssertEqual(both.withoutTailnet(), LanCandidates(port: 23019, hosts: ["mac.local"], publicHosts: ["203.0.113.9"]))
        // A LAN host that took the probe but not the handshake: the public road next.
        XCTAssertEqual(c.tailnetRetry(after: LanReach(host: "mac.local", tailnet: false), tailnetLeftOut: false),
                       LanCandidates(port: 23019, hosts: [], publicHosts: ["2408:8207::5"]))
    }

    func testThePublicAddressIsProbedAsTheInternetRoad() async throws {
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { $0.cancel() }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let port = Int(try XCTUnwrap(listener.port?.rawValue))
        let away = LanCandidates(port: port, hosts: ["192.0.2.1"], publicHosts: ["127.0.0.1"])
        let reach = await LanProbe.reach(away, timeout: .milliseconds(400))
        XCTAssertEqual(reach, LanReach(host: "127.0.0.1", tailnet: true))
        let lanOnly = await LanProbe.reach(away, timeout: .milliseconds(400), lanOnly: true)
        XCTAssertNil(lanOnly)
    }

    func testDurationMillisecondsForTheLog() {
        XCTAssertEqual(Duration.milliseconds(1500).ms, "1500ms")
        XCTAssertEqual(Duration.seconds(2).ms, "2000ms")
    }

    func testPersonalHotspotOnCellularProbesMatchedSubnetOverCellular() {
        let bridge = Ipv4Subnet(iface: "bridge100", address: "172.20.10.1", prefixLength: 28)
        XCTAssertTrue(bridge.contains("172.20.10.2"))
        XCTAssertTrue(bridge.contains("172.20.10.14"))
        XCTAssertFalse(bridge.contains("172.20.10.16"))
        XCTAssertFalse(bridge.contains("192.168.1.5"))
        XCTAssertFalse(bridge.contains("mac.local"))
        XCTAssertTrue(Ipv4Subnet.isHotspotInterfaceName("bridge100"))
        XCTAssertTrue(Ipv4Subnet.isHotspotInterfaceName("ap1"))
        XCTAssertFalse(Ipv4Subnet.isHotspotInterfaceName("pdp_ip0"))
        XCTAssertFalse(Ipv4Subnet.isHotspotInterfaceName("en0"))
        XCTAssertFalse(Ipv4Subnet.isHotspotInterfaceName("utun4"))

        let hs = NetworkSnapshot(
            satisfied: true,
            interfaces: [(.cellular, "pdp_ip0")],
            usesLan: false,
            usesTunnel: false,
            gateways: ["10.0.0.1"],
            hotspotSubnets: [bridge]
        )
        XCTAssertTrue(hs.local)
        XCTAssertTrue(hs.hotspot)
        XCTAssertTrue(hs.hotspotOnly)
        XCTAssertFalse(hs.tunnelOnly)
        XCTAssertTrue(hs.allowsCellularDirect)
        XCTAssertEqual(hs.key, "hotspot,bridge100,172.20.10.1/28")

        // Mac joined the iPhone's hotspot: probe only the matched hotspot IP (with overCellular: true so URLSession/NWConnection doesn't reject on cellular default route).
        let onHotspot = LanCandidates(port: 23019, hosts: ["mac.local", "192.168.1.5", "172.20.10.2"], tailnet: ["100.101.1.2"])
        let plan = DirectProbePlan.make(hs, onHotspot, tailnetSlow: false)
        XCTAssertEqual(plan, DirectProbePlan(
            candidates: LanCandidates(port: 23019, hosts: ["172.20.10.2"], tailnet: ["100.101.1.2"]),
            overCellular: true,
            lanOnly: false
        ))

        // Mac is NOT on the hotspot subnet: stale private LAN IPs are never probed; only remote/tailnet if present.
        let notOnHotspot = LanCandidates(port: 23019, hosts: ["mac.local", "192.168.1.5"])
        XCTAssertNil(DirectProbePlan.make(hs, notOnHotspot, tailnetSlow: false))
        let remoteOnly = LanCandidates(port: 23019, hosts: ["mac.local", "192.168.1.5"], tailnet: ["100.101.1.2"])
        XCTAssertEqual(
            DirectProbePlan.make(hs, remoteOnly, tailnetSlow: false),
            DirectProbePlan(candidates: remoteOnly.remoteOnly, overCellular: true, lanOnly: false)
        )
    }
}
