import Foundation
import Observation
import UIKit
import WebRTC

/// 正在看时改清晰度、画面尺寸或电脑声音只调整画面，不重新征求电脑上的同意。
@MainActor
@Observable
final class ScreenModel {
    enum Target: String { case agent, desktop }

    enum Quality: String, CaseIterable, Identifiable {
        case original, hd, smooth
        var id: String { rawValue }
        var title: String {
            switch self {
            case .original: return "原画"
            case .hd: return "1080p"
            case .smooth: return "流畅优先"
            }
        }
        var detail: String {
            switch self {
            case .original: return "最高 4K · 30 帧"
            case .hd: return "30 帧"
            case .smooth: return "720p · 60 帧"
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

    /// 电脑上编码器的实际状况，约两秒一次。
    struct LiveStats: Equatable {
        let codec: String
        let fps: Int
        let kbps: Int
        let rttMs: Int
        let width: Int
        let height: Int
    }

    private(set) var phase: Phase = .idle
    private(set) var target: Target
    private(set) var quality = Quality(rawValue: UserDefaults.standard.string(forKey: "screen.quality") ?? "") ?? .hd
    private(set) var image: UIImage?
    private(set) var label = ""
    private(set) var bytes = 0
    private(set) var framesPerSecond = 0.0
    /// 实时画面（WebRTC）的视频轨；连通后取代逐帧截图，断开时回到截图。
    private(set) var liveTrack: RTCVideoTrack?
    private(set) var live = false
    private(set) var liveStats: LiveStats?
    /// 电脑经数据通道报回的操作失败原因；界面显示后清空。
    var notice: String?
    /// 实时画面带上电脑声音。
    private(set) var liveAudio = UserDefaults.standard.bool(forKey: "screen.audio")
    @ObservationIgnored private let receiver = RtcReceiver()
    @ObservationIgnored private var frameTimes: [Date] = []
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var request = 0
    /// 画面在手机上实际占用的像素（含放大）；电脑按它决定实时画面的分辨率。
    @ObservationIgnored private var view: (w: Int, h: Int)?
    @ObservationIgnored private var viewUpdate: Task<Void, Never>?
    /// 没有数据通道时光标移动经加密通道发送，约每 50 毫秒最多一次，只发最新位置。
    @ObservationIgnored private var pendingMove: [String: Any]?
    @ObservationIgnored private var moveFlush: Task<Void, Never>?
    @ObservationIgnored private var latestFrameSeq: Double = -1

    private let sessionId: String?
    private let projectId: String?

    init(target: Target, app: AppModel, session: SessionModel? = nil) {
        sessionId = session?.sessionId
        projectId = session?.projectId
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

    /// 画面有内容可以显示（截图或实时画面）。
    var hasPicture: Bool { image != nil || (live && liveTrack != nil) }

    var controlling: Bool { target == .desktop && phase == .streaming }

    private var watching: Bool { phase == .streaming }

    /// 切换是否带电脑声音；电脑重新采集，期间先看逐帧画面。
    func setLiveAudio(_ enabled: Bool) async {
        guard enabled != liveAudio else { return }
        liveAudio = enabled
        UserDefaults.standard.set(enabled, forKey: "screen.audio")
        guard watching, app?.hostScreenRtc == true else { return }
        endLive()
        try? await app?.perform(["method": "screen.update", "audio": enabled])
    }

    func setQuality(_ next: Quality) async {
        guard next != quality else { return }
        quality = next
        UserDefaults.standard.set(next.rawValue, forKey: "screen.quality")
        guard watching else { return }
        try? await app?.perform(["method": "screen.update", "quality": next.rawValue])
    }

    /// 画面显示尺寸变了（旋转、全屏、放大）：停下来 0.4 秒后再告诉电脑，免得捏合过程中反复调整。
    func setView(pixels: CGSize) {
        let next = (w: max(1, Int(pixels.width.rounded())), h: max(1, Int(pixels.height.rounded())))
        if let view, view.w == next.w, view.h == next.h { return }
        view = next
        viewUpdate?.cancel()
        guard watching, live || app?.hostScreenRtc == true else { return }
        viewUpdate = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let self, self.watching else { return }
            try? await self.app?.perform(["method": "screen.update", "view": ["w": next.w, "h": next.h]])
        }
    }

    private func endLive() {
        receiver.close()
        live = false
        liveTrack = nil
        liveStats = nil
    }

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
            if target == .agent, app.supports(.sessionScreen), let sessionId, let projectId {
                body["sessionId"] = sessionId
                body["projectId"] = projectId
            }
            if let view { body["view"] = ["w": view.w, "h": view.h] }
            // 电脑支持时先发截图帧，同时在后台建立实时画面，连通后自动换过去。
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

    /// 切到后台时画面暂停的说明；回到前台时据此判断要不要接着看。
    static let pausedReason = "切到后台时画面已暂停。"

    /// 关闭面板或切到后台时调用；主机随即撤掉电脑上的提示。带原因时面板显示为已结束，可以重新开始。
    func stop(reason: String? = nil) async {
        request += 1
        if app?.activeScreen === self { app?.activeScreen = nil }
        endLive()
        let active = phase == .streaming || phase == .starting || phase == .waitingConsent
        image = nil
        if let reason { phase = .ended(reason) } else { phase = .idle }
        if active { try? await app?.perform(["method": "screen.stop"]) }
    }

    /// 回到前台：后台暂停的「Biny 正在用的窗口」只能看，直接接着看；整个桌面要电脑上重新允许，留给用户点「重新开始」。
    func resume() async {
        guard target == .agent, phase == .ended(Self.pausedReason) else { return }
        await start()
    }

    func connectionClosed() {
        request += 1
        endLive()
        image = nil
        if phase == .streaming || phase == .starting || phase == .waitingConsent { phase = .ended("与电脑的连接断开了。") }
    }

    func receive(_ push: JSONValue) {
        switch push["t"]?.string {
        case "screen":
            guard let seq = push["seq"]?.number, let base64 = push["image"]?["dataBase64"]?.string else { return }
            let nextLabel = push["label"]?.string
            let currentRequest = request
            latestFrameSeq = seq
            Task { [weak self] in
                let decoded = await Task.detached(priority: .userInitiated) { () -> (UIImage, Int)? in
                    guard let data = Data(base64Encoded: base64), let image = UIImage(data: data) else { return nil }
                    return (image, data.count)
                }.value
                guard let self, self.request == currentRequest, seq >= self.latestFrameSeq, let (decodedImage, byteCount) = decoded else { return }
                self.image = decodedImage
                self.label = nextLabel ?? self.label
                self.bytes += byteCount
                let now = Date()
                self.frameTimes = (self.frameTimes + [now]).filter { now.timeIntervalSince($0) < 5 }
                self.framesPerSecond = Double(self.frameTimes.count) / 5
                if self.phase != .streaming { self.phase = .streaming }
                try? await self.app?.perform(["method": "screen.ack", "seq": Int(seq)])
            }
        case "screen.end":
            request += 1
            endLive()
            image = nil
            phase = .ended(Self.endText(push["reason"]?.string))
        case "screen.notice":
            notice = push["message"]?.string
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
                    // 实时画面建不起来时继续看截图帧；电脑那边超时后也会自行放弃。
                    if mine == request { endLive() }
                }
            }
        case "state":
            // 电脑放弃实时画面（没连通、采集停止）：回到截图帧，电脑随即恢复发送。
            if push["state"]?.string == "closed" || push["state"]?.string == "failed" { endLive() }
        case "stats":
            guard live, let stats = push["stats"] else { return }
            let int = { (key: String) in Int(stats[key]?.number ?? 0) }
            liveStats = LiveStats(codec: stats["codec"]?.string ?? "", fps: int("fps"), kbps: int("kbps"), rttMs: int("rttMs"), width: int("width"), height: int("height"))
        default:
            break
        }
    }

    /// 发送一次操作；失败时返回给界面显示的原因。实时画面连通时走数据通道（失败原因稍后以提示推回），
    /// 否则走加密通道并等电脑回复。motion 为光标移动：丢一次无妨，只要最新位置。
    func send(_ event: [String: Any], motion: Bool = false) async -> String? {
        guard let app, controlling else { return "只有在远程控制整台电脑时才能操作。" }
        if live, receiver.send(event, motion: motion) { return nil }
        if motion {
            pendingMove = event
            if moveFlush == nil {
                moveFlush = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(50))
                    guard let self else { return }
                    self.moveFlush = nil
                    guard let move = self.pendingMove else { return }
                    self.pendingMove = nil
                    let failure = await self.relay(move, app: app)
                    if let failure { self.notice = failure }
                }
            }
            return nil
        }
        return await relay(event, app: app)
    }

    private func relay(_ event: [String: Any], app: AppModel) async -> String? {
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
