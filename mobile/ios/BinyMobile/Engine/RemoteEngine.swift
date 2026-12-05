import Foundation
import SwiftUI
import WebKit

enum EngineEvent {
    case connected(hostName: String?, relayHost: String, link: String, attachmentThumbnails: Bool, screenRtc: Bool, direct: Bool)
    case lan(JSONValue?)
    case closed(reason: String?)
    case update(view: RemoteView, event: String?)
    case turn(sessionId: String, turn: TimelineTurn)
    case screen(JSONValue)
    case running([RunningTask])
}

struct EngineError: LocalizedError {
    let message: String
    var superseded = false
    var outcomeUnknown = false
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
                                attachmentThumbnails: value["attachmentThumbnails"]?.bool == true, screenRtc: value["screenRtc"]?.bool == true,
                                direct: value["route"]?.string == "direct"))
        case "lan":
            let candidates = value["candidates"]
            onEvent?(.lan(candidates == .null ? nil : candidates))
        case "closed":
            onEvent?(.closed(reason: value["reason"]?.string))
        case "update":
            if let view = try? value["view"]?.decode(RemoteView.self) { onEvent?(.update(view: view, event: value["event"]?.string)) }
        case "turn":
            if let sessionId = value["sessionId"]?.string, let turn = try? value["turn"]?.decode(TimelineTurn.self) { onEvent?(.turn(sessionId: sessionId, turn: turn)) }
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
