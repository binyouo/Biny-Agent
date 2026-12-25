import SwiftUI
import UIKit
import WebKit

/// A game that is one page in the app's `AgentGames/<folder>/`, the same
/// folder Android ships, drawn in a web view: Chocolate Chips and Catch the
/// Cat. The page tells the sheet's header its score, the app keeps its save.
struct WebGame: Sendable {
    let folder: String
    let saveKey: String
    /// The DEBUG hook whose first word reaches the page as `dev`.
    let devEnv: String
    let pageID: String
    let subfolders: Set<String>

    var scheme: String { "biny-\(folder)" }

    /// The dish, the box, the cookie being worked and a melt under way.
    static let cookie = WebGame(folder: "cookie", saveKey: "agentGames.cookie.save", devEnv: "BINY_DEV_COOKIE",
                                pageID: "cookiePage", subfolders: ["a", "s"])
    /// The board under way and how many cats were caught or got away.
    static let cat = WebGame(folder: "cat", saveKey: "agentGames.cat.save", devEnv: "BINY_DEV_CAT",
                             pageID: "catPage", subfolders: [])
}

/// The page itself. Drags that start on it are the game's, so they don't
/// pull the sheet down.
struct GamePage: UIViewRepresentable {
    let game: WebGame
    @Binding var score: String
    let dark: Bool

    func makeCoordinator() -> Coordinator { Coordinator(game: game, score: $score) }

    func makeUIView(context: Context) -> UIView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(GameFiles(game: game), forURLScheme: game.scheme)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let content = WKUserContentController()
        content.add(WeakHandler(context.coordinator), name: "biny")
        content.addUserScript(Self.saveScript(game))
        config.userContentController = content

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.accessibilityIdentifier = game.pageID

        let box = UIView()
        box.clipsToBounds = true
        box.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            web.topAnchor.constraint(equalTo: box.topAnchor),
            web.bottomAnchor.constraint(equalTo: box.bottomAnchor),
        ])
        let hold = UIPanGestureRecognizer(target: nil, action: nil)
        hold.cancelsTouchesInView = false
        hold.delaysTouchesEnded = false
        box.addGestureRecognizer(hold)

        context.coordinator.web = web
        context.coordinator.dark = dark
        web.load(URLRequest(url: Self.url(game, dark: dark)))
        return box
    }

    func updateUIView(_ box: UIView, context: Context) {
        let c = context.coordinator
        guard c.dark != dark else { return }
        c.dark = dark
        c.web?.evaluateJavaScript("window.__setTheme && __setTheme('\(dark ? "dark" : "light")')")
    }

    static func dismantleUIView(_ box: UIView, coordinator: Coordinator) {
        coordinator.web?.configuration.userContentController.removeScriptMessageHandler(forName: "biny")
        // Stops its sound now, not when ARC gets to it.
        coordinator.web?.loadHTMLString("", baseURL: nil)
    }

    static func url(_ game: WebGame, dark: Bool) -> URL {
        let lang = Bundle.main.preferredLocalizations.first ?? "en"
        var q = "lang=\(lang)&theme=\(dark ? "dark" : "light")"
        #if DEBUG
        // The game's dev hook, e.g. BINY_DEV_COOKIE=fill (40 chips in the
        // dish) or BINY_DEV_CAT=mid|near|won, goes to the page as `dev`.
        if let word = ProcessInfo.processInfo.environment[game.devEnv]?.split(separator: ",").first,
           word.allSatisfy({ $0.isLetter }) {
            q += "&dev=\(word)"
        }
        #endif
        return URL(string: "\(game.scheme)://game/index.html?\(q)")!
    }

    /// The save, handed over before the page's own script runs.
    static func saveScript(_ game: WebGame) -> WKUserScript {
        let saved = UserDefaults.standard.string(forKey: game.saveKey) ?? "null"
        return WKUserScript(source: "window.__binySave = \(jsonOrNull(saved));",
                            injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    /// A stored save is passed on only if it is still a JSON object.
    static func jsonOrNull(_ s: String) -> String {
        guard let data = s.data(using: .utf8),
              (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else { return "null" }
        return s
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let game: WebGame
        @Binding var score: String
        weak var web: WKWebView?
        var dark = false
        private var lastHaptic = Date.distantPast

        init(game: WebGame, score: Binding<String>) {
            self.game = game
            _score = score
        }

        /// The page's process died (memory pressure, a while in the
        /// background): the view would stay blank. Load it again from the
        /// newest save, not the one the view was made with.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            let content = webView.configuration.userContentController
            content.removeAllUserScripts()
            content.addUserScript(GamePage.saveScript(game))
            webView.load(URLRequest(url: GamePage.url(game, dark: dark)))
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let m = message.body as? [String: Any], let t = m["t"] as? String else { return }
            switch t {
            case "score":
                if let text = m["text"] as? String, text != score { score = text }
            case "save":
                if let json = m["json"] as? String, json.count < 200_000 {
                    UserDefaults.standard.set(json, forKey: game.saveKey)
                }
            case "open":
                // A link the page offers (a credit): the browser, never the game's view.
                if let s = m["url"] as? String, let url = URL(string: s), url.scheme == "https" {
                    UIApplication.shared.open(url)
                }
            case "haptic":
                haptic((m["ms"] as? NSNumber)?.doubleValue ?? 10)
            default:
                break
            }
        }

        /// The page speaks in vibration lengths, as a browser would: the
        /// cookie's tick while working a chip loose up to a crunch when one
        /// snaps; a stone put down on the cat's board.
        private func haptic(_ ms: Double) {
            let now = Date()
            if ms < 6, now.timeIntervalSince(lastHaptic) < 0.05 { return }
            lastHaptic = now
            switch ms {
            case ..<6: UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.5)
            case ..<12: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case ..<20: UIImpactFeedbackGenerator(style: .medium).impactOccurred(intensity: 0.8)
            default: UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
            }
        }

        /// Nothing leaves the game's own files.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let s = action.request.url?.scheme
            decisionHandler(s == game.scheme || s == "about" ? .allow : .cancel)
        }
    }

    /// The content controller keeps its handler; this keeps it from keeping
    /// the coordinator (and the binding) alive after the sheet is gone.
    final class WeakHandler: NSObject, WKScriptMessageHandler {
        weak var target: WKScriptMessageHandler?
        init(_ target: WKScriptMessageHandler) { self.target = target }
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            target?.userContentController(c, didReceive: m)
        }
    }
}

/// Serves a game's folder in `AgentGames/` (the page and its subfolders,
/// e.g. the cookie's `a/` photographs and `s/` sounds) to the page under
/// its own scheme.
final class GameFiles: NSObject, WKURLSchemeHandler {
    private static let types = ["html": "text/html", "webp": "image/webp", "wav": "audio/wav", "json": "application/json"]
    let game: WebGame

    init(game: WebGame) { self.game = game }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url,
              let root = Bundle.main.resourceURL?.appendingPathComponent("AgentGames/\(game.folder)", isDirectory: true) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        // Only a file in the folder or one of its subfolders.
        let parts = url.path.split(separator: "/").map(String.init)
        let ok = (parts.count == 1 || (parts.count == 2 && game.subfolders.contains(parts[0])))
            && parts.allSatisfy { !$0.hasPrefix(".") }
        let file = parts.reduce(root) { $0.appendingPathComponent($1) }
        guard ok, let data = try? Data(contentsOf: file),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                             headerFields: ["Content-Type": Self.types[file.pathExtension] ?? "application/octet-stream",
                                                            "Content-Length": String(data.count)]) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
