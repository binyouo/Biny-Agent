// A ```mermaid fence drawn as its diagram: mermaid.js (the bundle's Mermaid
// folder) renders it in a web view sized to the picture. While the fence is
// still streaming, or if mermaid cannot parse it, the code shows instead.
// A tap opens the diagram full screen, where it pans and pinches.

import SwiftUI
import UIKit
import WebKit

extension CodeBlockView {
    /// The fence's language, as CodeBlockView reads it.
    static func language(of source: String) -> String {
        guard let first = source.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first else { return "" }
        return first.drop(while: { $0 == "`" || $0 == "~" || $0 == " " }).trimmingCharacters(in: .whitespaces).lowercased()
    }

    /// The code inside a fence.
    static func body(of source: String) -> String {
        var lines = source.split(separator: "\n", omittingEmptySubsequences: false)
        guard !lines.isEmpty else { return "" }
        lines.removeFirst()
        if let last = lines.last, !last.isEmpty, last.trimmingCharacters(in: .whitespaces).allSatisfy({ $0 == "`" || $0 == "~" }) { lines.removeLast() }
        return lines.joined(separator: "\n")
    }
}

@MainActor
private final class MermaidCache {
    static let shared = MermaidCache()
    /// Last measured height, so a row scrolled back into view keeps its size.
    var heights: [String: CGFloat] = [:]
    var failed: Set<String> = []
    static func key(_ code: String, dark: Bool) -> String { "\(dark ? "d" : "l")\(code.hashValue)" }
}

struct MermaidBlockView: View {
    let source: String
    @Environment(\.colorScheme) private var scheme
    @State private var height: CGFloat = 0
    @State private var failed = false
    @State private var showCode = false
    @State private var full = false
    @State private var copied = false
    @State private var copiedAt: Date?
    @State private var copyTask: Task<Void, Never>?

    private var code: String { CodeBlockView.body(of: source) }
    private var key: String { MermaidCache.key(code, dark: scheme == .dark) }

    var body: some View {
        if failed || MermaidCache.shared.failed.contains(key) {
            CodeBlockView(source: source)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                header
                Divider()
                if showCode {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HighlightedCode(code: code, language: "mermaid", streaming: false).padding(12)
                    }
                    .copySweep(triggeredAt: copiedAt)
                } else {
                    diagram
                        .copySweep(triggeredAt: copiedAt)
                }
            }
            .background(Theme.Surface.code)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous).strokeBorder(Theme.Surface.separator.opacity(0.5)))
            .fullScreenCover(isPresented: $full) {
                MermaidFullView(code: code, dark: scheme == .dark)
            }
        }
    }

    private var header: some View {
        HStack(spacing: 2) {
            Text("mermaid")
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            Spacer()
            headerButton(showCode ? "point.3.connected.trianglepath.dotted" : "chevron.left.forwardslash.chevron.right") {
                showCode.toggle()
            }
            headerButton(copied ? "checkmark" : "doc.on.doc", tint: copied ? Motion.copiedTint(scheme) : nil) {
                UIPasteboard.general.string = code
                Haptics.impact(.light)
                copyTask?.cancel()
                copiedAt = .now
                withAnimation(Motion.pop) { copied = true }
                copyTask = Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    guard !Task.isCancelled else { return }
                    withAnimation(Motion.enter) { copied = false }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Theme.Surface.code.opacity(0.6))
    }

    private func headerButton(_ icon: String, tint: Color? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.caption.weight(.semibold))
                .foregroundStyle(tint ?? Color.secondary)
                .contentTransition(.symbolEffect(.replace))
                .animation(Motion.pop, value: icon)
                .frame(width: 28, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(scale: 0.92, dim: 0.75))
    }

    private var diagram: some View {
        MermaidWebView(code: code, dark: scheme == .dark, full: false) { message in
            switch message["type"] as? String {
            case "size":
                guard let h = (message["height"] as? NSNumber)?.doubleValue, h > 0 else { return }
                let next = ceil(CGFloat(h))
                guard abs(next - height) >= 1 else { return }
                height = next
                MermaidCache.shared.heights[key] = next
            case "error":
                MermaidCache.shared.failed.insert(key)
                failed = true
            default:
                break
            }
        }
        // The page draws the picture; taps belong to the row, so the chat
        // scrolls through it and a tap opens it full screen.
        .allowsHitTesting(false)
        .frame(height: height > 0 ? height : 120)
        .opacity(height > 0 ? 1 : 0)
        .overlay { if height == 0 { ProgressView() } }
        .contentShape(Rectangle())
        .onTapGesture { full = true }
        .onAppear { if height == 0 { height = MermaidCache.shared.heights[key] ?? 0 } }
        .accessibilityElement()
        .accessibilityLabel("Diagram")
        .accessibilityAddTraits(.isButton)
    }
}

private struct MermaidFullView: View {
    let code: String
    let dark: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Theme.Surface.code.ignoresSafeArea()
            MermaidWebView(code: code, dark: dark, full: true) { _ in }
                .ignoresSafeArea(edges: .bottom)
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .frame(width: 26, height: 26)
            }
            .glassButton(.circle)
            .padding(16)
            .accessibilityLabel("Close")
        }
    }
}

struct MermaidWebView: UIViewRepresentable {
    let code: String
    let dark: Bool
    let full: Bool
    let onMessage: ([String: Any]) -> Void

    static let folder = Bundle.main.url(forResource: "Mermaid", withExtension: nil)

    func makeCoordinator() -> Coordinator { Coordinator(onMessage: onMessage) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "mermaid")
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = full
        web.scrollView.bounces = full
        web.scrollView.contentInsetAdjustmentBehavior = full ? .automatic : .never
        load(web, context: context)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.onMessage = onMessage
        load(web, context: context)
    }

    private func load(_ web: WKWebView, context: Context) {
        let sig = "\(dark)\(full)\(code)"
        guard context.coordinator.loaded != sig, let folder = Self.folder else {
            if Self.folder == nil { onMessage(["type": "error"]) }
            return
        }
        context.coordinator.loaded = sig
        let cfg: [String: Any] = ["code": code, "dark": dark, "full": full]
        let json = (try? JSONSerialization.data(withJSONObject: cfg)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        let controller = web.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: "window.__binyMermaid = \(json);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web.loadFileURL(folder.appendingPathComponent("index.html"), allowingReadAccessTo: folder)
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "mermaid")
    }

    final class Coordinator: NSObject, WKScriptMessageHandler {
        var onMessage: ([String: Any]) -> Void
        var loaded: String?

        init(onMessage: @escaping ([String: Any]) -> Void) { self.onMessage = onMessage }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            MainActor.assumeIsolated { onMessage(body) }
        }
    }
}
