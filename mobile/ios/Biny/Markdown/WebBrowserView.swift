// A link opened in the app: the page fills the whole screen, with only a
// band the page's own colour behind the status bar, and the few controls a
// reader needs floating at the bottom, out of the way while scrolling down.
// It was a Safari view, whose bar of its own took the top of the screen
// and could not be put away (Discord: EC).

import SwiftUI
import UIKit
import WebKit

@MainActor
@Observable
final class WebBrowserModel: NSObject, WKNavigationDelegate, WKUIDelegate {
    @ObservationIgnored let webView: WKWebView
    var canGoBack = false
    var canGoForward = false
    var progress = 0.0
    var loading = false
    var url: URL
    /// The controls at the bottom: put away as the page scrolls down,
    /// back as it scrolls up or reaches its top.
    var chromeShown = true
    /// What sits behind the status bar: the page's theme colour, else the
    /// colour past its edges.
    var band: UIColor = .systemBackground

    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var lastOffset: CGFloat = 0
    @ObservationIgnored private var travel: CGFloat = 0

    init(url: URL) {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: config)
        self.url = url
        super.init()
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        let sync: @Sendable (WKWebView) -> Void = { [weak self] _ in
            MainActor.assumeIsolated { self?.sync() }
        }
        observations = [
            webView.observe(\.canGoBack) { w, _ in sync(w) },
            webView.observe(\.canGoForward) { w, _ in sync(w) },
            webView.observe(\.estimatedProgress) { w, _ in sync(w) },
            webView.observe(\.isLoading) { w, _ in sync(w) },
            webView.observe(\.url) { w, _ in sync(w) },
            webView.observe(\.themeColor) { w, _ in sync(w) },
            webView.observe(\.underPageBackgroundColor) { w, _ in sync(w) },
            webView.scrollView.observe(\.contentOffset) { [weak self] _, _ in
                MainActor.assumeIsolated { self?.scrolled() }
            },
        ]
        webView.load(URLRequest(url: url))
    }

    private func sync() {
        if canGoBack != webView.canGoBack { canGoBack = webView.canGoBack }
        if canGoForward != webView.canGoForward { canGoForward = webView.canGoForward }
        if progress != webView.estimatedProgress { progress = webView.estimatedProgress }
        if loading != webView.isLoading { loading = webView.isLoading }
        if let u = webView.url, u != url { url = u }
        let b = webView.themeColor ?? pageColor ?? webView.underPageBackgroundColor ?? .systemBackground
        if b != band { band = b }
    }

    /// The page's own background, read once it has loaded: most pages set
    /// no theme colour, and the colour past their edges is often white
    /// over a page that is not.
    @ObservationIgnored private var pageColor: UIColor?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let js = """
        (() => { const t = c => c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent';
          const b = getComputedStyle(document.body || document.documentElement).backgroundColor;
          const h = getComputedStyle(document.documentElement).backgroundColor;
          return t(b) ? b : (t(h) ? h : ''); })()
        """
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.pageColor = (value as? String).flatMap(UIColor.init(css:))
                self.sync()
            }
        }
    }

    /// Down a screenful's worth of a finger's travel puts the controls
    /// away; a little back up brings them back.
    private func scrolled() {
        let s = webView.scrollView
        let y = s.contentOffset.y
        defer { lastOffset = y }
        if y <= -s.adjustedContentInset.top + 4 {
            show(true)
            travel = 0
            return
        }
        // The bounce past either end is not the reader's scrolling.
        let maxY = s.contentSize.height - s.bounds.height + s.adjustedContentInset.bottom
        guard s.isTracking || s.isDecelerating, y <= maxY else { return }
        let dy = y - lastOffset
        travel = (travel >= 0) == (dy >= 0) ? travel + dy : dy
        if travel > 24 { show(false) } else if travel < -24 { show(true) }
    }

    private func show(_ shown: Bool) {
        guard chromeShown != shown else { return }
        withAnimation(Motion.snappy) { chromeShown = shown }
    }

    // MARK: WKNavigationDelegate

    /// Links to mail, the phone, the App Store or another app go to the
    /// system; the page stays where it was.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let u = action.request.url, let scheme = u.scheme?.lowercased(),
              !["http", "https", "about", "data", "blob", "file", "javascript"].contains(scheme) else {
            decisionHandler(.allow)
            return
        }
        UIApplication.shared.open(u, options: [:], completionHandler: nil)
        decisionHandler(.cancel)
    }

    // MARK: WKUIDelegate

    /// A link that would open a new window opens here.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil { webView.load(action.request) }
        return nil
    }
}

struct WebBrowserView: View {
    @State var model: WebBrowserModel
    let close: () -> Void
    var onBand: (UIColor) -> Void = { _ in }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .top) {
            WebViewHost(webView: model.webView)
                .ignoresSafeArea()
            // The status bar over the page's own colour, as in Safari, and
            // under it a hairline while the page loads.
            VStack(spacing: 0) {
                Color(uiColor: model.band)
                    .frame(height: 0)
                    .ignoresSafeArea(edges: .top)
                progressLine
                Spacer(minLength: 0)
            }
            .allowsHitTesting(false)
        }
        .overlay(alignment: .bottom) { controls }
        .background(Color(uiColor: model.band).ignoresSafeArea())
        .onChange(of: model.band, initial: true) { _, b in onBand(b) }
    }

    /// A hairline that fills while the page loads.
    private var progressLine: some View {
        GeometryReader { g in
            Theme.Text.primary.opacity(0.5)
                .frame(width: g.size.width * model.progress, height: 2)
        }
        .frame(height: 2)
        .opacity(model.loading && model.progress < 1 ? 1 : 0)
        .animation(.linear(duration: 0.2), value: model.progress)
        .animation(.easeOut(duration: 0.2), value: model.loading)
    }

    private var controls: some View {
        HStack(spacing: 10) {
            circle("xmark", "Close", id: "inAppBrowserClose") { close() }
            Spacer(minLength: 0)
            if model.canGoBack {
                circle("chevron.backward", "Back", id: "inAppBrowserBack") { model.webView.goBack() }
                    .transition(.scale(scale: 0.9).combined(with: .opacity))
            }
            if model.canGoForward {
                circle("chevron.forward", "Forward", id: "inAppBrowserForward") { model.webView.goForward() }
                    .transition(.scale(scale: 0.9).combined(with: .opacity))
            }
            Menu {
                Button("Reload", systemImage: "arrow.clockwise") { model.webView.reload() }
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = model.url }
                ShareLink(item: model.url) { Label("Share", systemImage: "square.and.arrow.up") }
                Button("Open in Safari", systemImage: "safari") { UIApplication.shared.open(model.url) }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(width: 44, height: 44)
                    .floatingChrome(Circle())
            }
            .accessibilityLabel("More")
            .accessibilityIdentifier("inAppBrowserMore")
        }
        .animation(Motion.snappy, value: model.canGoBack)
        .animation(Motion.snappy, value: model.canGoForward)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .offset(y: model.chromeShown || reduceMotion ? 0 : 24)
        .opacity(model.chromeShown ? 1 : 0)
        .allowsHitTesting(model.chromeShown)
        .accessibilityHidden(!model.chromeShown)
    }

    private func circle(_ symbol: String, _ label: LocalizedStringKey, id: String,
                        action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: 44, height: 44)
                .floatingChrome(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

private struct WebViewHost: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// Holds the browser full screen, its status bar dark or light to read
/// against the band behind it.
final class WebBrowserHost: UIHostingController<AnyView> {
    var darkBand = false {
        didSet { if darkBand != oldValue { setNeedsStatusBarAppearanceUpdate() } }
    }
    override var preferredStatusBarStyle: UIStatusBarStyle { darkBand ? .lightContent : .darkContent }
}

extension UIColor {
    /// Whether light text reads better on it.
    var readsDark: Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard getRed(&r, green: &g, blue: &b, alpha: &a) else { return false }
        return 0.299 * r + 0.587 * g + 0.114 * b < 0.55
    }
}

extension UIColor {
    /// A computed CSS colour, `rgb(r, g, b)` or `rgba(r, g, b, a)`; nil for
    /// anything else or a see-through one.
    convenience init?(css: String) {
        guard let open = css.firstIndex(of: "("), let close = css.lastIndex(of: ")") else { return nil }
        let parts = css[css.index(after: open)..<close].split(whereSeparator: { $0 == "," || $0 == " " || $0 == "/" })
            .compactMap { Double($0) }
        guard parts.count >= 3 else { return nil }
        let alpha = parts.count >= 4 ? parts[3] : 1
        guard alpha > 0.9 else { return nil }
        self.init(red: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255, alpha: 1)
    }
}
