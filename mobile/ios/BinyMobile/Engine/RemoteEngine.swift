import Foundation
import SwiftUI
import WebKit

enum EngineEvent {
    /// attachmentThumbnails：电脑能为历史附件图片生成缩略图；旧版电脑收到未知请求会断开通道，不支持时不能请求。
    /// screenRtc：电脑能用 WebRTC 发送实时画面与声音。direct：这条连接直连电脑，没有经过中继。
    /// 引擎从中继换到直连时会再发一次 connected，与重连一样需要重新打开会话。
    /// personalPages：电脑提供个人助手的「今日」「例行任务」；personalPresence：电脑提供头像状态。旧版电脑收到这些请求会断开通道。
    /// features：电脑声明的其它能力，见 HostFeature。
    case connected(hostName: String?, relayHost: String, link: String, features: Set<String>, attachmentThumbnails: Bool, screenRtc: Bool, personalPages: Bool, personalPresence: Bool, direct: Bool)
    /// 电脑报来的局域网直连地址；按电脑保存，下次连接时交回引擎。nil 表示电脑没有开放直连。
    case lan(JSONValue?)
    case closed(reason: String?)
    case update(view: RemoteView, event: String?)
    case turn(sessionId: String, turn: TimelineTurn)
    /// 当前会话里一条消息的表情变了；reactions 是这条消息现在的完整列表。
    case reactions(sessionId: String, messageId: String, reactions: [MessageReaction])
    /// 「电脑」面板的画面推送（一帧或结束），原样交给 ScreenModel 解析。
    case screen(JSONValue)
    /// 主机推送的整份运行中列表。
    case personalChanged
    case personalPresence(PersonalPresence)
    case personalNotice(projectId: String, sessionId: String, runId: String)
    case running([RunningTask])
}

struct EngineError: LocalizedError {
    let message: String
    /// 这次连接请求已被更新的连接请求取代；它的结果不代表当前连接状态。
    var superseded = false
    /// 请求已发出但没有收到回复（超时或连接中断），主机可能执行了也可能没有。
    var outcomeUnknown = false
    /// 电脑已换用新配对码，旧链接不会再连上；需要重新扫码配对。
    var pairingReplaced = false
    var errorDescription: String? { message }
}

@MainActor
final class RemoteEngine: NSObject {
    let webView: WKWebView
    var onEvent: ((EngineEvent) -> Void)?
    private var pending: [String: CheckedContinuation<JSONValue, Error>] = [:]
    private var loaded = false
    private var loadWaiters: [CheckedContinuation<Void, Never>] = []

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
        super.init()
        configuration.userContentController.add(WeakMessageHandler(self), name: "binyEngine")
        webView.navigationDelegate = self
        load()
    }

    private func load() {
        loaded = false
        guard let url = Bundle.main.url(forResource: "engine", withExtension: "js"),
              let script = try? String(contentsOf: url, encoding: .utf8) else {
            assertionFailure("engine.js 未打包：先运行 npm run build:engine")
            return
        }
        let safeScript = script.replacingOccurrences(of: "</script", with: "<\\/script")
        let html = """
        <!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src wss: ws:">
        <script>\(safeScript)</script>
        """
        webView.loadHTMLString(html, baseURL: URL(string: "http://localhost/"))
    }

    private func waitUntilLoaded() async {
        if loaded { return }
        await withCheckedContinuation { loadWaiters.append($0) }
    }

    func send(_ command: [String: Any]) async throws -> JSONValue {
        await waitUntilLoaded()
        let id = UUID().uuidString
        var payload = command
        payload["id"] = id
        return try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            webView.callAsyncJavaScript("window.binyEngine.handle(command)", arguments: ["command": payload], in: nil, in: .page) { [weak self] result in
                guard case .failure(let error) = result else { return }
                Task { @MainActor in self?.pending.removeValue(forKey: id)?.resume(throwing: error) }
            }
        }
    }

    /// 确认当前通道仍能收到主机回复；不可用时引擎会关闭连接并发出 closed。
    func probe(timeout: Duration) async -> Bool {
        (try? await send(["type": "probe", "timeoutMs": Int(timeout.components.seconds * 1000)]))?.bool ?? false
    }

    fileprivate func receive(_ body: Any) {
        guard let value = try? JSONValue.from(foundation: body), let type = value["type"]?.string else { return }
        switch type {
        case "reply":
            guard let id = value["id"]?.string, let continuation = pending.removeValue(forKey: id) else { return }
            if value["ok"]?.bool == true { continuation.resume(returning: value["result"] ?? .null) }
            else { continuation.resume(throwing: EngineError(message: value["error"]?.string ?? "操作失败。", superseded: value["superseded"]?.bool == true,
                                                          outcomeUnknown: value["unknown"]?.bool == true, pairingReplaced: value["replaced"]?.bool == true)) }
        case "connected":
            onEvent?(.connected(hostName: value["hostName"]?.string, relayHost: value["relayHost"]?.string ?? "", link: value["link"]?.string ?? "",
                                features: Set((try? value["features"]?.decode([String].self)) ?? []),
                                attachmentThumbnails: value["attachmentThumbnails"]?.bool == true, screenRtc: value["screenRtc"]?.bool == true,
                                personalPages: value["personalPages"]?.bool == true, personalPresence: value["personalPresence"]?.bool == true, direct: value["route"]?.string == "direct"))
        case "lan":
            let candidates = value["candidates"]
            onEvent?(.lan(candidates == .null ? nil : candidates))
        case "closed":
            onEvent?(.closed(reason: value["reason"]?.string))
        case "update":
            if let view = try? value["view"]?.decode(RemoteView.self) { onEvent?(.update(view: view, event: value["event"]?.string)) }
        case "turn":
            if let sessionId = value["sessionId"]?.string, let turn = try? value["turn"]?.decode(TimelineTurn.self) { onEvent?(.turn(sessionId: sessionId, turn: turn)) }
        case "personal.notice":
            if let project = value["projectId"]?.string, let session = value["sessionId"]?.string, let run = value["runId"]?.string {
                onEvent?(.personalNotice(projectId: project, sessionId: session, runId: run))
            }
        case "personal.changed": onEvent?(.personalChanged)
        case "personal.presence":
            if let presence = try? value["presence"]?.decode(PersonalPresence.self) { onEvent?(.personalPresence(presence)) }
        case "reactions":
            if let sessionId = value["sessionId"]?.string, let messageId = value["messageId"]?.string,
               let reactions = try? value["reactions"]?.decode([MessageReaction].self) {
                onEvent?(.reactions(sessionId: sessionId, messageId: messageId, reactions: reactions))
            }
        case "screen":
            if let push = value["push"] { onEvent?(.screen(push)) }
        case "running":
            if let items = try? value["items"]?.decode([RunningTask].self) { onEvent?(.running(items)) }
        default:
            break
        }
    }
}

extension RemoteEngine: WKNavigationDelegate {
    nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task { @MainActor in
            self.loaded = true
            let waiters = self.loadWaiters
            self.loadWaiters.removeAll()
            waiters.forEach { $0.resume() }
        }
    }

    nonisolated func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Task { @MainActor in
            let failed = self.pending
            self.pending.removeAll()
            failed.values.forEach { $0.resume(throwing: EngineError(message: "连接已中断。", outcomeUnknown: true)) }
            self.onEvent?(.closed(reason: "连接已中断。"))
            self.load()
        }
    }
}

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var engine: RemoteEngine?
    init(_ engine: RemoteEngine) { self.engine = engine }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body
        MainActor.assumeIsolated { engine?.receive(body) }
    }
}

struct EngineHostView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
