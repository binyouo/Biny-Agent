// An HTML or SVG file from the workspace, rendered the way a browser would.
// Both used to open as highlighted source only, so an agent's generated
// page or chart could not be seen on the phone (Discord report). The page
// loads from a private `biny-ws://` origin whose every request is answered
// with the workspace file at that path, read from the Mac through the same
// files-binary endpoint the preview already uses, so relative stylesheets,
// scripts and images resolve the way they do in the desktop preview. Same
// design as Android's HtmlPreview.

import SwiftUI
import UIKit
import WebKit

enum WorkspacePage {
    static let scheme = "biny-ws"
    static let host = "workspace"

    /// The page's URL: the workspace-relative path under the private origin.
    static func url(_ path: String) -> URL? {
        var c = URLComponents()
        c.scheme = scheme
        c.host = host
        c.path = "/" + path.drop(while: { $0 == "/" })
        return c.url
    }

    /// The workspace-relative path a request asks for, or nil for any other
    /// URL or one that climbs out of the workspace (the Mac refuses it too).
    static func workspacePath(_ url: URL) -> String? {
        guard url.scheme == scheme, url.host == host else { return nil }
        let segments = url.path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        if segments.isEmpty || segments.contains(where: { $0 == ".." || $0 == "." }) { return nil }
        return segments.joined(separator: "/")
    }

    /// What the bytes are, by extension: module scripts and stylesheets are
    /// refused under a wrong type.
    static func mimeType(_ path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html", "htm": return "text/html"
        case "js", "mjs", "cjs": return "text/javascript"
        case "css": return "text/css"
        case "json", "map": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "ico": return "image/x-icon"
        case "wasm": return "application/wasm"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        case "mp4", "m4v": return "video/mp4"
        case "webm": return "video/webm"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "txt", "md", "csv": return "text/plain"
        case "xml": return "application/xml"
        default: return "application/octet-stream"
        }
    }

    static func isTextual(_ mime: String) -> Bool {
        mime.hasPrefix("text/") || mime == "application/json" || mime == "application/xml" || mime == "image/svg+xml"
    }

    /// An SVG on its own lays out at its intrinsic size from the top-left
    /// corner, often far wider than the phone; framed in a page it fits the
    /// screen, centred, and still zooms.
    static func svgFrame(name: String) -> String {
        let src = name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name
        return """
        <!doctype html><html><head><meta charset="utf-8">\
        <meta name="viewport" content="width=device-width,initial-scale=1">\
        <style>html,body{margin:0;height:100%;background:#fff}\
        body{display:flex;align-items:center;justify-content:center}\
        img{max-width:100%;max-height:100%;object-fit:contain}</style></head>\
        <body><img src="\(src)"></body></html>
        """
    }
}

/// Answers the page's requests from the workspace. WebKit calls it on the
/// main thread, where the file source lives.
@MainActor
private final class WorkspaceSchemeHandler: NSObject, WKURLSchemeHandler {
    weak var source: (any FileSource)?
    private var live = Set<ObjectIdentifier>()

    init(source: any FileSource) { self.source = source }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        live.insert(id)
        guard let url = task.request.url, let path = WorkspacePage.workspacePath(url) else {
            respond(task, status: 403)
            return
        }
        guard let source else {
            respond(task, status: 503)
            return
        }
        Task { @MainActor in
            let result: Result<Data, Error>
            do { result = .success(try await source.fileBytes(path)) } catch { result = .failure(error) }
            guard live.remove(id) != nil else { return } // WebKit stopped it meanwhile.
            switch result {
            case .success(let data):
                let mime = WorkspacePage.mimeType(path)
                let headers = [
                    "Content-Type": WorkspacePage.isTextual(mime) ? mime + "; charset=utf-8" : mime,
                    "Content-Length": String(data.count),
                    "Cache-Control": "no-store",
                    "Access-Control-Allow-Origin": "*",
                ]
                let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
                task.didReceive(response)
                task.didReceive(data)
                task.didFinish()
            case .failure(let error):
                let status = (error as? APIError)?.status == 404 ? 404 : 502
                send(task, url: url, status: status)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }

    private func respond(_ task: any WKURLSchemeTask, status: Int) {
        guard live.remove(ObjectIdentifier(task)) != nil else { return }
        send(task, url: task.request.url ?? URL(string: "\(WorkspacePage.scheme)://\(WorkspacePage.host)/")!, status: status)
    }

    private func send(_ task: any WKURLSchemeTask, url: URL, status: Int) {
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "text/plain", "Content-Length": "0"])!
        task.didReceive(response)
        task.didReceive(Data())
        task.didFinish()
    }
}

/// `path` rendered as a page. The caller swaps identity (`.id`) when the
/// Mac reports the file rewritten, and the page loads again.
struct WorkspacePageView: UIViewRepresentable {
    let source: any FileSource
    let path: String
    /// Laid out as on a computer: a desktop browser's user agent and a
    /// 1280-point-wide viewport whatever the page's own viewport tag asks,
    /// fitted to the screen and zoomable (Discord: EC, a generated page
    /// was only wanted the way the PC shows it).
    var desktop = false

    /// Replaces the page's viewport tag, or adds one, once it has parsed.
    static let desktopViewport = """
    (function(){var m=document.querySelector('meta[name="viewport"]');\
    if(!m){m=document.createElement('meta');m.name='viewport';(document.head||document.documentElement).appendChild(m);}\
    m.setAttribute('content','width=1280');})();
    """

    final class Coordinator: NSObject, WKNavigationDelegate {
        /// Links between the workspace's own pages stay in the preview;
        /// anything else (an external site, mailto:) leaves for the app
        /// that opens it.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.cancel) }
            if url.scheme == WorkspacePage.scheme || url.scheme == "about" || url.scheme == "data" || url.scheme == "blob" {
                return decisionHandler(.allow)
            }
            if action.targetFrame?.isMainFrame != false, action.navigationType == .linkActivated {
                UIApplication.shared.open(url)
                return decisionHandler(.cancel)
            }
            decisionHandler(.allow)
        }

        /// The web content process died (memory pressure, or the page
        /// crashed it): load the page again instead of leaving it blank.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(WorkspaceSchemeHandler(source: source), forURLScheme: WorkspacePage.scheme)
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        if desktop {
            config.defaultWebpagePreferences.preferredContentMode = .desktop
            config.userContentController.addUserScript(WKUserScript(source: Self.desktopViewport, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        // A page with no background of its own is drawn on white, as in a browser.
        view.isOpaque = true
        view.backgroundColor = .white
        view.scrollView.backgroundColor = .white
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        if FileKind.isSVG(path) {
            let dir = (path as NSString).deletingLastPathComponent
            let base = WorkspacePage.url(dir.isEmpty ? "" : dir + "/")
            view.loadHTMLString(WorkspacePage.svgFrame(name: (path as NSString).lastPathComponent), baseURL: base)
        } else if let url = WorkspacePage.url(path) {
            view.load(URLRequest(url: url))
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
