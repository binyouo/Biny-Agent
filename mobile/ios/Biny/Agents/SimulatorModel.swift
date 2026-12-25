// An iOS Simulator or Android emulator on the computer, on the phone: its
// screen edge to edge and the phone's finger as its finger, so app work can
// go on away from the desk. Talks to `/ws/simulator/<udid>` (simulator-live.ts): a `status`
// (booting, live, gone), JPEG `frame`s each time the simulator's screen
// changes until a WebRTC upgrade carries them as video, and `touch`,
// `button`, `key` and `text` going up. Positions are fractions (0…1) of the
// simulator's screen.

import Foundation
import Observation
import SwiftUI
import WebRTC

/// One simulator the Mac can run (`GET /api/simulators`).
struct SimulatorDevice: Identifiable, Hashable, Sendable {
    let udid: String
    let name: String
    let state: String
    let runtime: String
    let family: String

    var id: String { udid }
    var booted: Bool { state == "Booted" }
    /// Android emulators come as `android:<avd>` and take Back, not Siri or Shake.
    var android: Bool { udid.hasPrefix("android:") }
    var symbol: String { android ? "smartphone" : family == "iPad" ? "ipad" : "iphone" }

    init?(_ json: JSONValue) {
        guard let udid = json["udid"]?.string, let name = json["name"]?.string else { return nil }
        self.udid = udid
        self.name = name
        state = json["state"]?.string ?? ""
        runtime = json["runtime"]?.string ?? ""
        family = json["family"]?.string ?? "other"
    }
}

enum SimulatorAPI {
    static func list(_ backend: any Backend) async throws -> [SimulatorDevice] {
        let r = try await backend.get("/api/simulators")
        guard r.isOK, let devices = r.json?["devices"]?.array else {
            throw NSError(domain: "Simulator", code: r.status, userInfo: [NSLocalizedDescriptionKey: r.json?["error"]?.string ?? "The computer has no simulators"])
        }
        return devices.compactMap(SimulatorDevice.init)
    }

    static func shutdown(_ backend: any Backend, udid: String) async throws {
        _ = try await backend.post("/api/simulators/\(udid)/shutdown", json: [:])
    }
}

@MainActor @Observable
final class SimulatorLiveModel {
    private unowned let app: AppModel
    let device: SimulatorDevice

    /// "connecting", "booting", "waiting" (booted, no screen yet), "live", "gone", "error".
    private(set) var state = "connecting"
    private(set) var frame: UIImage?
    /// The simulator's screen in frame pixels: the coordinate space of input.
    private(set) var screenSize: CGSize = .zero
    private(set) var lastError: String?
    /// Frames drawn over the last second.
    private(set) var fps = 0

    private(set) var videoTrack: RTCVideoTrack?
    private(set) var rtcState = "idle"
    var videoReady = false
    var rtcActive: Bool { rtcState == "connected" && videoTrack != nil && videoReady }
    var hasPicture: Bool { frame != nil || rtcActive }

    @ObservationIgnored private var rtc: BrowserRTC?
    @ObservationIgnored private var rtcAttempts = 0
    @ObservationIgnored private var videoWatchdog: Task<Void, Never>?
    @ObservationIgnored private var socket: (any BackendSocket)?
    @ObservationIgnored private var socketLoop: Task<Void, Never>?
    @ObservationIgnored private var decoding = false
    @ObservationIgnored private var pendingFrame: String?
    @ObservationIgnored private var framesThisSecond = 0
    @ObservationIgnored private var fpsTimer: Task<Void, Never>?
    @ObservationIgnored private var lastMoveAt: TimeInterval = 0
    @ObservationIgnored private var redial: UUID?
    @ObservationIgnored private var backoff: Task<Void, Never>?
    @ObservationIgnored private var redialedAt: Date = .distantPast

    init(app: AppModel, device: SimulatorDevice) {
        self.app = app
        self.device = device
    }

    // MARK: - Lifetime

    func start() {
        guard socketLoop == nil, let backend = app.api?.backend else { return }
        lastError = nil
        redial = app.onRedial { [weak self] in self?.tunnelMoved() }
        socketLoop = Task { [weak self, udid = device.udid] in
            var attempt = 0
            while !Task.isCancelled {
                guard let self else { return }
                do {
                    let s = try await backend.socket(path: "/ws/simulator/\(udid)")
                    socket = s
                    attempt = 0
                    for await m in s.messages {
                        guard case .text(let text) = m, let json = JSONValue.parse(text) else { continue }
                        handle(json)
                    }
                } catch {
                    lastError = error.localizedDescription
                }
                guard !Task.isCancelled else { return }
                socket = nil
                stopRTC(state: "closed")
                rtcAttempts = 0
                if state == "gone" { return }
                state = "connecting"
                // A socket closed by the tunnel moving redials straight away.
                if Date.now.timeIntervalSince(redialedAt) < 3 {
                    redialedAt = .distantPast
                    attempt = 0
                    continue
                }
                attempt += 1
                let delay = min(8.0, pow(1.6, Double(attempt - 1)))
                let wait = Task { _ = try? await Task.sleep(for: .seconds(delay)) }
                backoff = wait
                await wait.value
                backoff = nil
            }
        }
        fpsTimer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self else { return }
                fps = rtcActive ? (rtcStats ?? fps) : framesThisSecond
                framesThisSecond = 0
            }
        }
    }

    /// The tunnel came back or moved between the relay and the LAN: a socket
    /// waiting out its backoff dials now.
    private func tunnelMoved() {
        redialedAt = .now
        backoff?.cancel()
    }

    func stop() {
        if let redial { app.removeRedial(redial) }
        redial = nil
        backoff?.cancel()
        socketLoop?.cancel()
        socketLoop = nil
        fpsTimer?.cancel()
        fpsTimer = nil
        stopRTC(state: "closed")
        if let s = socket { Task { await s.close() } }
        socket = nil
    }

    func reconnect() {
        stop()
        state = "connecting"
        start()
    }

    @ObservationIgnored private var rtcStats: Int?

    private func handle(_ json: JSONValue) {
        switch json["type"]?.string {
        case "status":
            state = json["state"]?.string ?? state
            if let err = json["error"]?.string { lastError = err } else if state == "live" { lastError = nil }
            if state == "live" { requestRTC() }
        case "viewport":
            if let w = json["width"]?.double, let h = json["height"]?.double, w > 0, h > 0 {
                screenSize = CGSize(width: w, height: h)
            }
        case "frame":
            guard let b64 = json["data"]?.string, !b64.isEmpty else { return }
            enqueue(b64)
        case "rtc_offer":
            guard let sdp = json["sdp"]?.string, let rtc else { return }
            rtc.accept(offer: sdp, iceServers: json["iceServers"], relayOnly: DevFlags.rtcRelayOnly)
        case "rtc_ice":
            if let c = json["candidate"] { rtc?.add(ice: c) }
        case "rtc":
            let s = json["state"]?.string ?? ""
            if s == "failed" || s == "closed" || s == "unavailable" { stopRTC(state: s) }
        case "rtc_stats":
            rtcStats = json["fps"]?.int
        case "error":
            lastError = json["message"]?.string
        default:
            break
        }
    }

    // MARK: - WebRTC upgrade (the relay can't carry 60 JPEGs a second)

    private func requestRTC() {
        guard !DevFlags.rtcDisabled, rtc == nil, socket != nil, rtcAttempts < 3 else { return }
        rtcAttempts += 1
        videoReady = false
        rtcState = "connecting"
        rtc = BrowserRTC { [weak self] event in
            guard let self else { return }
            switch event {
            case .answer(let sdp):
                sendOnSocket(["type": "rtc_answer", "sdp": .string(sdp)])
            case .ice(let c):
                sendOnSocket(["type": "rtc_ice", "candidate": c])
            case .state(let s):
                rtcState = s
                if s == "connected" { watchForVideo() }
                if s == "failed" || s == "closed" { stopRTC(state: s) }
            case .track(let track):
                videoTrack = track
            case .audio:
                break
            case .inputChannelOpen:
                break
            }
        }
        sendOnSocket(["type": "rtc_start", "relayOnly": .bool(DevFlags.rtcRelayOnly)])
    }

    /// No first video frame soon after connecting: stay on stills.
    private func watchForVideo() {
        videoWatchdog?.cancel()
        videoWatchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard let self, !Task.isCancelled, rtcState == "connected", !videoReady else { return }
            rtcAttempts = 3
            stopRTC(state: "failed")
        }
    }

    private func stopRTC(state s: String) {
        videoWatchdog?.cancel()
        videoWatchdog = nil
        let had = rtc != nil
        rtc?.close()
        rtc = nil
        videoTrack = nil
        videoReady = false
        rtcStats = nil
        rtcState = had ? s : "idle"
        if had { sendOnSocket(["type": "rtc_stop"]) }
    }

    // MARK: - Frames

    private func enqueue(_ base64: String) {
        pendingFrame = base64
        guard !decoding else { return }
        decoding = true
        Task { await drainFrames() }
    }

    private func drainFrames() async {
        while let b64 = pendingFrame {
            pendingFrame = nil
            let image = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                guard let data = Data(base64Encoded: b64), let img = UIImage(data: data) else { return nil }
                return img.preparingForDisplay() ?? img
            }.value
            if let image {
                frame = image
                framesThisSecond += 1
                if screenSize == .zero { screenSize = image.size }
                if state != "live" { state = "live" }
            }
        }
        decoding = false
    }

    // MARK: - Input

    private func send(_ msg: JSONValue) {
        if let rtc, rtcState == "connected", rtc.send(msg) { return }
        sendOnSocket(msg)
    }

    private func sendOnSocket(_ msg: JSONValue) {
        guard let socket else { return }
        Task { try? await socket.send(text: msg.text) }
    }

    private static func round4(_ v: CGFloat) -> JSONValue {
        let f = Double(min(max(v, 0), 1))
        return .number((f * 10_000).rounded() / 10_000)
    }

    /// A finger at `p`, a fraction (0…1) of the simulator's screen, and a
    /// second one at `p2` for a pinch. Moves go at most 60 a second: the
    /// simulator draws no faster.
    func touch(_ phase: String, at p: CGPoint, and p2: CGPoint? = nil) {
        if phase == "move" {
            let now = ProcessInfo.processInfo.systemUptime
            guard now - lastMoveAt >= 1.0 / 60 else { return }
            lastMoveAt = now
        }
        var msg: [String: JSONValue] = ["type": "touch", "phase": .string(phase), "x": Self.round4(p.x), "y": Self.round4(p.y)]
        if let p2 {
            msg["x2"] = Self.round4(p2.x)
            msg["y2"] = Self.round4(p2.y)
        }
        send(.object(msg))
    }

    func button(_ name: String) {
        send(["type": "button", "name": .string(name)])
    }

    /// Typed text goes in by pasting, so the simulator's own input method
    /// (pinyin, say) never rewrites what the phone's keyboard produced.
    func type(_ text: String) {
        guard !text.isEmpty else { return }
        send(["type": "text", "text": .string(text)])
    }

    /// A key by its HID usage (40 Return, 42 Delete, 43 Tab, 79…82 arrows).
    func key(_ usage: Int, mods: [Int] = []) {
        send(["type": "key", "usage": .number(Double(usage)), "mods": .array(mods.map { .number(Double($0)) })])
    }

    func appearance(dark: Bool) {
        send(["type": "appearance", "value": .string(dark ? "dark" : "light")])
    }

    /// A quarter turn to the left; the picture comes back turned, its viewport too.
    func rotate() {
        send(["type": "rotate", "dir": "left"])
    }

    func shake() {
        send(["type": "shake"])
    }
}
