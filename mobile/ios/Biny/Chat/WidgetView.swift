// Generative-UI widgets (the widgetRenderer tool: flowcharts, charts, small
// interactive pages). The phone has no copy of the widget stylesheet, so it
// asks the Mac for the same self-contained document the desktop renders a
// finished widget in, and shows it in a web view sized to its content.

import SwiftUI
import UIKit
import WebKit

extension Part {
    /// A finished widgetRenderer call with markup to show.
    var widgetHTML: String? {
        guard isTool, toolName == "widgetRenderer", state != "input-streaming",
              let html = input["html"]?.string, !html.isEmpty else { return nil }
        return html
    }
}

@MainActor
private final class WidgetDocumentCache {
    static let shared = WidgetDocumentCache()
    var documents: [String: String] = [:]
    /// Last measured height, so a row scrolled back into view keeps its size.
    var heights: [String: CGFloat] = [:]
    /// Keys the backend could not render (an older Mac without the endpoint).
    var unsupported: Set<String> = []

    static func key(_ html: String, dark: Bool) -> String { "\(dark ? "d" : "l")\(html.hashValue)" }
}

struct WidgetView: View {
    /// The widgetRenderer call, shown as its tool row on a Mac that can't
    /// render widgets; nil for a page a herdr agent sent (AgentSentWidget).
    var part: Part? = nil
    let html: String
    /// Takes the page's sendPrompt; nil, the chat's thread does.
    var onPrompt: ((String) -> Void)? = nil
    /// Told when the Mac can't render widgets, for a stand-in of the caller's.
    var onUnsupported: (() -> Void)? = nil
    @AppEnvironment private var app
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @Environment(\.colorScheme) private var scheme
    @State private var document: String?
    @State private var height: CGFloat = 0
    @State private var unsupported = false

    private var key: String { WidgetDocumentCache.key(html, dark: scheme == .dark) }

    var body: some View {
        Group {
            if unsupported {
                if let part { ToolGroupRow(parts: [part]) }
            } else if let document {
                WidgetWebView(document: document) { message in
                    handle(message)
                }
                .frame(height: max(height, 1))
                .opacity(height > 0 ? 1 : 0)
                .overlay { if height == 0 { placeholder } }
            } else {
                placeholder
            }
        }
        .task(id: key) { await load() }
    }

    private var placeholder: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(Theme.Surface.code)
            .frame(maxWidth: .infinity)
            .frame(height: 120)
            .overlay { ProgressView() }
    }

    private func load() async {
        let cache = WidgetDocumentCache.shared
        if cache.unsupported.contains(key) { unsupported = true; onUnsupported?(); return }
        height = cache.heights[key] ?? 0
        if let doc = cache.documents[key] { document = doc; return }
        guard let api = app.api else { return }
        let body: JSONValue = .object(["html": .string(html), "isDark": .bool(scheme == .dark)])
        do {
            let r = try await api.backend.post("/api/generative-ui/document", json: body)
            guard r.isOK, let doc = r.json?["document"]?.string else {
                // 404 = a Mac from before the endpoint existed: keep the plain tool row.
                if r.status == 404 { cache.unsupported.insert(key); unsupported = true; onUnsupported?() }
                return
            }
            cache.documents[key] = doc
            document = doc
        } catch {
            // Tunnel hiccup: leave the placeholder; the task reruns when the row returns.
        }
    }

    private func handle(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "widget-resize":
            guard let h = (message["height"] as? NSNumber)?.doubleValue, h > 0 else { return }
            let next = ceil(CGFloat(h))
            guard abs(next - height) >= 1 else { return }
            height = next
            WidgetDocumentCache.shared.heights[key] = next
        case "open-link":
            guard let s = message["url"] as? String, let url = URL(string: s),
                  ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
            UIApplication.shared.open(url)
        case "send-prompt":
            guard let text = message["text"] as? String, !text.isEmpty else { return }
            if let onPrompt {
                Haptics.impact(.light)
                onPrompt(text)
                return
            }
            guard let thread else { return }
            Haptics.impact(.light)
            Task { await thread.send(text: text, files: []) }
        default:
            break
        }
    }
}

/// The widget document posts to `window.parent`; at the top level that is the
/// page itself, so a listener relays those messages to the app.
private struct WidgetWebView: UIViewRepresentable {
    let document: String
    let onMessage: ([String: Any]) -> Void

    static let bridge = """
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (d && typeof d === 'object' && typeof d.type === 'string') {
        try { window.webkit.messageHandlers.widget.postMessage(d); } catch (err) { /* handler gone during teardown */ }
      }
    });
    """

    /// A widget is tapped, not hovered: no grey tap box over the hit area,
    /// and a `:hover` look holds only for a pointer (`@media (hover: hover)`),
    /// so a tapped button doesn't keep its hover colour until the next tap.
    /// `:active` stays, and an empty touch listener makes WebKit apply it.
    static let touch = """
    (function () {
      var st = document.createElement('style');
      st.textContent = 'html{-webkit-tap-highlight-color:transparent}';
      (document.head || document.documentElement).appendChild(st);
      document.addEventListener('touchstart', function () {}, { passive: true });
      function gate(rules, owner) {
        for (var i = rules.length - 1; i >= 0; i--) {
          var r = rules[i];
          if (r.type === 1 && r.selectorText && r.selectorText.indexOf(':hover') >= 0) {
            var sel = r.selectorText, body = r.cssText.slice(r.cssText.indexOf('{'));
            var parts = sel.indexOf('(') < 0 ? sel.split(',') : [sel];
            var hover = parts.filter(function (p) { return p.indexOf(':hover') >= 0; });
            var rest = parts.filter(function (p) { return p.indexOf(':hover') < 0; });
            try {
              owner.deleteRule(i);
              owner.insertRule('@media (hover: hover){' + hover.join(',') + body + '}', i);
              if (rest.length) owner.insertRule(rest.join(',') + body, i);
            } catch (e) {}
          } else if ((r.type === 4 && !/hover/.test(r.conditionText || (r.media && r.media.mediaText) || '')) || r.type === 12) {
            gate(r.cssRules, r);
          }
        }
      }
      function run() {
        for (var k = 0; k < document.styleSheets.length; k++) {
          try { gate(document.styleSheets[k].cssRules, document.styleSheets[k]); } catch (e) {}
        }
      }
      document.addEventListener('DOMContentLoaded', run);
      window.addEventListener('load', run);
    })();
    """

    func makeCoordinator() -> Coordinator { Coordinator(onMessage: onMessage) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.addUserScript(WKUserScript(source: Self.touch, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(context.coordinator, name: "widget")
        config.userContentController = controller
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = context.coordinator
        web.loadHTMLString(document, baseURL: nil)
        context.coordinator.loaded = document
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.onMessage = onMessage
        if context.coordinator.loaded != document {
            context.coordinator.loaded = document
            web.loadHTMLString(document, baseURL: nil)
        }
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "widget")
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var onMessage: ([String: Any]) -> Void
        var loaded: String?

        init(onMessage: @escaping ([String: Any]) -> Void) { self.onMessage = onMessage }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            MainActor.assumeIsolated { onMessage(body) }
        }

        /// Plain link taps leave the widget for the system browser; the document itself never navigates.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if action.navigationType == .linkActivated, let url = action.request.url {
                if ["http", "https"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }
    }
}
