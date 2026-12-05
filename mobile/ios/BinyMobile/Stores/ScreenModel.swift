import Foundation
import Observation
import UIKit
import WebRTC

@MainActor
@Observable
final class ScreenModel {
    enum Target: String { case agent, desktop }

    enum Quality: String, CaseIterable, Identifiable {
        case low, balanced, high
        var id: String { rawValue }
        var title: String {
            switch self {
            case .low: return "省流量"
            case .balanced: return "均衡"
            case .high: return "清晰"
            }
        }
        var detail: String {
            switch self {
            case .low: return "960 · 约 2 帧/秒"
            case .balanced: return "1280 · 约 3 帧/秒"
            case .high: return "1920 · 约 2 帧/秒"
            }
        }
    }

    enum Phase: Equatable {
        case idle
        case starting
        case waitingConsent
        case streaming
        case ended(String)
        case failed(String)
    }

    private(set) var phase: Phase = .idle
    private(set) var target: Target
    private(set) var quality: Quality = .balanced
    private(set) var image: UIImage?
    private(set) var label = ""
    private(set) var bytes = 0
    private(set) var framesPerSecond = 0.0
    private(set) var liveTrack: RTCVideoTrack?
    private(set) var live = false
    var liveSize: CGSize = .zero
    private(set) var liveAudio = UserDefaults.standard.bool(forKey: "screen.audio")
    @ObservationIgnored private let receiver = RtcReceiver()
    @ObservationIgnored private var frameTimes: [Date] = []
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var request = 0

    init(target: Target, app: AppModel) {
        self.target = target
        self.app = app
        receiver.onTrack = { [weak self] track in self?.liveTrack = track }
        receiver.onState = { [weak self] state in
            guard let self else { return }
            if state == .connected { self.live = true; if self.phase != .streaming { self.phase = .streaming } }
            if state == .failed { self.endLive() }
        }
        receiver.onCandidate = { [weak self] candidate in
            Task { try? await self?.app?.perform(["method": "screen.rtc.ice", "candidate": candidate]) }
        }
    }

    var hasPicture: Bool { image != nil || (live && liveTrack != nil) }

    func setLiveAudio(_ enabled: Bool) async {
        guard enabled != liveAudio else { return }
        liveAudio = enabled
        UserDefaults.standard.set(enabled, forKey: "screen.audio")
        if phase == .streaming { await start() }
    }

    private func endLive() {
        receiver.close()
        live = false
        liveTrack = nil
        liveSize = .zero
    }

    var controlling: Bool { target == .desktop && phase == .streaming }

    func start() async {
        guard let app else { return }
        request += 1
        let mine = request
        app.activeScreen = self
        endLive()
        image = nil
        frameTimes = []
        framesPerSecond = 0
        phase = target == .desktop ? .waitingConsent : .starting
        do {
            struct Started: Decodable { let label: String }
            var body: [String: Any] = ["method": "screen.start", "target": target.rawValue, "quality": quality.rawValue]
            if app.hostScreenRtc { body["rtc"] = ["audio": liveAudio] }
            let started = try await app.request(body, as: Started.self)
            guard mine == request else { return }
            label = started.label
            if phase != .streaming { phase = .streaming }
        } catch {
            guard mine == request else { return }
            phase = .failed(error.localizedDescription)
        }
    }

    func switchTarget(_ next: Target) async {
        guard next != target || phase != .streaming else { return }
        target = next
        await start()
    }

    func setQuality(_ next: Quality) async {
        guard next != quality else { return }
        quality = next
        await start()
    }

    static let pausedReason = "切到后台时画面已暂停。"

    func stop(reason: String? = nil) async {
        request += 1
        if app?.activeScreen === self { app?.activeScreen = nil }
        endLive()
        let active = phase == .streaming || phase == .starting || phase == .waitingConsent
        if let reason { phase = .ended(reason) } else { phase = .idle }
        if active { try? await app?.perform(["method": "screen.stop"]) }
    }

    func resume() async {
        guard target == .agent, phase == .ended(Self.pausedReason) else { return }
        await start()
    }

    func connectionClosed() {
        request += 1
        endLive()
        if phase == .streaming || phase == .starting || phase == .waitingConsent { phase = .ended("与电脑的连接断开了。") }
    }

    func receive(_ push: JSONValue) {
        switch push["t"]?.string {
        case "screen":
            guard let seq = push["seq"]?.number, let base64 = push["image"]?["dataBase64"]?.string, let data = Data(base64Encoded: base64), let decoded = UIImage(data: data) else { return }
            image = decoded
            label = push["label"]?.string ?? label
            bytes += data.count
            let now = Date()
            frameTimes = (frameTimes + [now]).filter { now.timeIntervalSince($0) < 5 }
            framesPerSecond = Double(frameTimes.count) / 5
            if phase != .streaming { phase = .streaming }
            Task { try? await app?.perform(["method": "screen.ack", "seq": Int(seq)]) }
        case "screen.end":
            request += 1
            endLive()
            phase = .ended(Self.endText(push["reason"]?.string))
        case "rtc":
            receiveRtc(push)
        default:
            break
        }
    }

    private func receiveRtc(_ push: JSONValue) {
        switch push["kind"]?.string {
        case "offer":
            guard let sdp = push["sdp"]?.string else { return }
            let servers = (push["iceServers"]?.foundationValue as? [[String: Any]]) ?? []
            let mine = request
            Task {
                do {
                    let answer = try await receiver.answer(offer: sdp, iceServers: servers)
                    guard mine == request else { return }
                    try await app?.perform(["method": "screen.rtc.answer", "sdp": answer])
                } catch {
                    if mine == request { endLive() }
                }
            }
        case "state":
            if push["state"]?.string == "closed" || push["state"]?.string == "failed" { endLive() }
        default:
            break
        }
    }

    func send(_ event: [String: Any]) async -> String? {
        guard let app, controlling else { return "只有在远程控制整台电脑时才能操作。" }
        do { try await app.perform(["method": "screen.input", "event": event]); return nil }
        catch { return error.localizedDescription }
    }

    private static func endText(_ reason: String?) -> String {
        switch reason {
        case "stopped_on_computer": return "电脑上点了停止。"
        case "phone_inactive": return "手机长时间没有响应，已结束。"
        case "agent_window_gone": return "Biny 已经不再操作这个窗口。"
        case "capture_failed": return "电脑上截取不了画面，请检查「屏幕录制」授权。"
        default: return "画面已结束。"
        }
    }
}
