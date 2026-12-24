import SwiftUI
import UIKit
import WebKit

/// Firewood is shapiro500's own game, played where it lives: their page
/// (screen.toys/firewood) in a web view, nothing of it copied into Biny.
/// Links out of it (the author, more toys, the App Store) open outside.
struct FirewoodWeb: View {
    static let original = URL(string: "https://screen.toys/firewood/")!

    private var keeper = FirewoodKeeper.shared

    var body: some View {
        ZStack {
            FirewoodPage()
                .opacity(keeper.state == .ready ? 1 : 0)
            switch keeper.state {
            case .loading:
                ProgressView()
                    .controlSize(.regular)
                    .tint(Theme.Text.secondary)
            case .failed:
                VStack(spacing: 10) {
                    Text("Couldn't load")
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                    Button {
                        Haptics.selection()
                        keeper.retry()
                    } label: {
                        Text("Try Again")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.Text.primary)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 7)
                            .background(Theme.Text.primary.opacity(0.07), in: Capsule())
                    }
                    .buttonStyle(.pressable)
                    .accessibilityIdentifier("firewoodRetry")
                }
            case .ready:
                EmptyView()
            }
            #if DEBUG
            // How many times the page has been loaded: the UI test checks
            // that switching games doesn't load it again.
            Text(verbatim: "firewood loads \(keeper.loads)")
                .font(.system(size: 8))
                .foregroundStyle(.clear)
                .allowsHitTesting(false)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.Text.primary.opacity(0.04))
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: keeper.state)
    }
}

/// One page for the life of the app, so the pile of split wood is still
/// there after another game, or after the sheet was closed. The page keeps
/// no save of its own, so it can't outlive the app. While it is off screen
/// its sound is held (the page's background music loops) and WebKit stops
/// drawing it; on a memory warning an off-screen page is let go.
@MainActor @Observable
final class FirewoodKeeper: NSObject, WKNavigationDelegate, WKUIDelegate {
    static let shared = FirewoodKeeper()

    enum State { case loading, ready, failed }

    private(set) var state = State.loading
    /// Read by the debug label; set while SwiftUI makes the view, so not observed.
    @ObservationIgnored private(set) var loads = ""
    @ObservationIgnored private var web: WKWebView?
    @ObservationIgnored private var memoryObserver: (any NSObjectProtocol)?

    /// Holds the page's Web Audio while it is off screen. Ours, around
    /// their page: it only remembers each AudioContext the page makes.
    private static let soundHold = """
    (() => {
      const all = []; let held = false;
      for (const k of ['AudioContext', 'webkitAudioContext']) {
        const C = window[k]; if (!C) continue;
        window[k] = class extends C { constructor(...a) { super(...a); all.push(this); if (held) this.suspend(); } };
      }
      window.__binyHold = h => { held = h; for (const c of all) { try { h ? c.suspend() : c.resume(); } catch (e) {} } };
    })();
    """

    private override init() {
        super.init()
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { FirewoodKeeper.shared.letGoIfHidden() }
        }
    }

    /// The page, made and loaded the first time it is asked for.
    func page() -> WKWebView {
        if let web { return web }
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.addUserScript(
            WKUserScript(source: Self.soundHold, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.accessibilityIdentifier = "firewoodPage"
        self.web = web
        load("f")
        return web
    }

    func retry() {
        state = .loading
        load("r")
    }

    /// why: f first, r Try Again, c after a crash (the debug label lists them).
    private func load(_ why: String) {
        loads += why
        web?.load(URLRequest(url: FirewoodWeb.original, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 20))
    }

    func shown() { web?.evaluateJavaScript("window.__binyHold && __binyHold(false)") }
    func hidden() { web?.evaluateJavaScript("window.__binyHold && __binyHold(true)") }

    private func letGoIfHidden() {
        guard let web, web.window == nil else { return }
        web.stopLoading()
        // Stops its sound and frees the GL context now, not when ARC gets to it.
        web.loadHTMLString("", baseURL: nil)
        self.web = nil
        state = .loading
    }

    /// The game's own page stays here; anything else opens outside.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == "about" { return decisionHandler(.allow) }
        let own = url.host == FirewoodWeb.original.host && url.path.hasPrefix("/firewood")
        if action.targetFrame?.isMainFrame == false || (own && action.navigationType != .linkActivated) {
            return decisionHandler(.allow)
        }
        if ["http", "https", "itms-apps"].contains(url.scheme ?? "") { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    /// target=_blank: out to Safari or the App Store.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }
        return nil
    }

    /// Shown as soon as its page is here: the page then counts its own
    /// 3D assets in (its window load waits for all of them).
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === web, webView.url?.host == FirewoodWeb.original.host { state = .ready }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled || webView !== web { return }
        state = .failed
    }

    /// A crashed page comes back by itself (its pile is gone with it).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web else { return }
        state = .loading
        load("c")
    }
}

/// Where the kept page is shown. Drags that start on it are the game's (it
/// turns the round), so they don't pull the sheet down.
struct FirewoodPage: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let box = UIView()
        box.clipsToBounds = true
        let hold = UIPanGestureRecognizer(target: nil, action: nil)
        hold.cancelsTouchesInView = false
        hold.delaysTouchesEnded = false
        box.addGestureRecognizer(hold)

        let keeper = FirewoodKeeper.shared
        let web = keeper.page()
        web.removeFromSuperview()
        box.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            web.topAnchor.constraint(equalTo: box.topAnchor),
            web.bottomAnchor.constraint(equalTo: box.bottomAnchor),
        ])
        keeper.shown()
        return box
    }

    func updateUIView(_ box: UIView, context: Context) {}

    /// Taken off screen, not thrown away: another game or a closed sheet
    /// leaves the pile where it was.
    static func dismantleUIView(_ box: UIView, coordinator: ()) {
        for case let web as WKWebView in box.subviews {
            web.removeFromSuperview()
            FirewoodKeeper.shared.hidden()
        }
    }
}
