import Foundation
import SwiftUI
import WebKit

/// 引擎推送给原生侧的事件，对应 mobile/engine/engine.ts 的 EngineEvent。
enum EngineEvent {
    case connected(hostName: String?, relayHost: String, link: String)
    case closed(reason: String?)
    case update(view: RemoteView, event: String?)
    case turn(sessionId: String, turn: TimelineTurn)
    /// 「电脑」面板的画面推送（一帧或结束），原样交给 ScreenModel 解析。
    case screen(JSONValue)
}

struct EngineError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// 在后台 WKWebView 中运行共享的 TypeScript 协议引擎（连接、端到端加密、请求匹配），
/// 原生侧只收发 JSON 命令与事件，协议和加密不在 Swift 中重写。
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
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src wss: ws://127.0.0.1:* ws://localhost:*">
        <script>\(safeScript)</script>
        """
        // localhost 的 http 源在 WebKit 中同样是安全上下文，WebCrypto 可用；与 https 源不同，它不会被混合内容规则拦截本机调试用的 ws://loopback。
        webView.loadHTMLString(html, baseURL: URL(string: "http://localhost/"))
    }

    private func waitUntilLoaded() async {
        if loaded { return }
        await withCheckedContinuation { loadWaiters.append($0) }
    }

    /// 发送一条命令并等待引擎回复；回复携带的 result 原样返回。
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

    fileprivate func receive(_ body: Any) {
        guard let value = try? JSONValue.from(foundation: body), let type = value["type"]?.string else { return }
        switch type {
        case "reply":
            guard let id = value["id"]?.string, let continuation = pending.removeValue(forKey: id) else { return }
            if value["ok"]?.bool == true { continuation.resume(returning: value["result"] ?? .null) }
            else { continuation.resume(throwing: EngineError(message: value["error"]?.string ?? "操作失败。")) }
        case "connected":
            onEvent?(.connected(hostName: value["hostName"]?.string, relayHost: value["relayHost"]?.string ?? "", link: value["link"]?.string ?? ""))
        case "closed":
            onEvent?(.closed(reason: value["reason"]?.string))
        case "update":
            if let view = try? value["view"]?.decode(RemoteView.self) { onEvent?(.update(view: view, event: value["event"]?.string)) }
        case "turn":
            if let sessionId = value["sessionId"]?.string, let turn = try? value["turn"]?.decode(TimelineTurn.self) { onEvent?(.turn(sessionId: sessionId, turn: turn)) }
        case "screen":
            if let push = value["push"] { onEvent?(.screen(push)) }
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

    /// WebContent 进程被系统回收时连接随之消失：未完成的请求报错，重新加载引擎并通知断开。
    nonisolated func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Task { @MainActor in
            let failed = self.pending
            self.pending.removeAll()
            failed.values.forEach { $0.resume(throwing: EngineError(message: "连接已中断；操作结果未知，请刷新会话确认。")) }
            self.onEvent?(.closed(reason: "连接已中断。"))
            self.load()
        }
    }
}

/// WKUserContentController 会强引用处理者；经弱引用转发，避免引擎无法释放。
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var engine: RemoteEngine?
    init(_ engine: RemoteEngine) { self.engine = engine }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body
        MainActor.assumeIsolated { engine?.receive(body) }
    }
}

/// 引擎 WebView 需要留在视图层级中，系统才不会挂起它的计时器与网络连接。
struct EngineHostView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
