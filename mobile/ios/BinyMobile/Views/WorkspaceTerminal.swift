import SwiftUI
import WebKit

private struct TerminalSlot: Decodable, Identifiable {
    let terminalId, slotId: String
    var id: String { terminalId }
    var title: String {
        switch slotId {
        case "preview": return "预览服务"
        case "default": return "默认终端"
        default: return (slotId.hasPrefix("mobile-") ? "手机终端 " : "终端 ") + terminalId.prefix(4)
        }
    }
}

struct WorkspaceTerminal: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    let session: SessionModel
    @Binding var full: Bool
    @State private var slots: [TerminalSlot]?
    @State private var selected: String?
    @State private var failure: String?
    @State private var loadedGeneration: Int?
    @State private var ending = false
    @State private var busy = false
    @State private var revision = 0

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 18) {
                Menu {
                    ForEach(slots ?? []) { slot in
                        Button(slot.title, systemImage: slot.id == selected ? "checkmark" : "terminal") { selected = slot.id }
                    }
                    Button("刷新列表", systemImage: "arrow.clockwise") { revision += 1 }
                    if selected != nil {
                        Button("结束终端", systemImage: "trash", role: .destructive) { ending = true }
                    }
                } label: {
                    Label(slots?.first { $0.id == selected }?.title ?? "终端", systemImage: "chevron.down")
                }
                Spacer()
                Button("新建终端", systemImage: "plus") { create() }.labelStyle(.iconOnly).disabled(slots == nil || busy)
                Button(full ? "退出全屏" : "全屏", systemImage: full ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") { full.toggle() }.labelStyle(.iconOnly)
            }
            .padding(.horizontal, 16)
            if let failure {
                ContentUnavailableView { Label("无法连接终端", systemImage: "terminal") }
                description: { Text(failure) } actions: { Button("重新连接") { revision += 1 } }
            } else if let selected, phase == .active, loadedGeneration == session.openGeneration, app.phase == .connected {
                TerminalConsole(session: session, id: selected, failure: $failure)
                    .id("\(selected)-\(session.openGeneration)-\(revision)")
            } else if slots?.isEmpty == true {
                ContentUnavailableView { Label("没有运行中的终端", systemImage: "terminal") }
                description: { Text("在电脑上打开项目目录。离开此页后，终端会继续运行。") }
                actions: { Button("新建终端") { create() }.disabled(busy) }
            } else { ProgressView("连接项目终端，请在电脑上允许访问").frame(maxHeight: .infinity) }
        }
        .confirmationDialog("在电脑上结束这个终端和里面的进程？", isPresented: $ending, titleVisibility: .visible, presenting: selected) { id in
            Button("结束终端", role: .destructive) {
                Task {
                    do {
                        try await app.perform(session.workspaceRequest("terminal", ["type": "close", "terminalId": id]))
                        revision += 1
                    } catch { failure = error.localizedDescription }
                }
            }
        }
        .task(id: "\(session.openGeneration)-\(revision)-\(phase == .active)") {
            guard phase == .active else { loadedGeneration = nil; return }
            failure = nil
            do {
                struct ListReply: Decodable { let items: [TerminalSlot] }
                let reply = try await app.request(session.workspaceRequest("terminal", ["type": "list"]), as: ListReply.self)
                try Task.checkCancellation()
                loadedGeneration = session.openGeneration
                slots = reply.items
                if !reply.items.contains(where: { $0.id == selected }) { selected = reply.items.first?.id }
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }

    private func create() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let slot = try await app.request(session.workspaceRequest("terminal", ["type": "create", "cols": 48, "rows": 24]), as: TerminalSlot.self)
                slots?.append(slot)
                selected = slot.id
                failure = nil
            } catch { failure = error.localizedDescription }
        }
    }
}

private struct TerminalConsole: View {
    let session: SessionModel
    let id: String
    @Binding var failure: String?
    @Environment(AppModel.self) private var app
    @State private var web: WKWebView?
    @State private var pending: Task<Void, Never>?
    @State private var active = false
    private let keys = ["Esc", "Tab", "Ctrl C", "←", "↑", "↓", "→"]
    private let codes = ["\u{1b}", "\t", "\u{03}", "\u{1b}[D", "\u{1b}[A", "\u{1b}[B", "\u{1b}[C"]

    var body: some View {
        VStack(spacing: 4) {
            TerminalWebView { view, message in
                if message["ready"] != nil { web = view }
                if let data = message["data"] as? String { write(data) }
                if let cols = message["cols"] as? Int, let rows = message["rows"] as? Int, cols >= 10 && rows >= 2 {
                    send(["type": "resize", "cols": min(400, cols), "rows": min(200, rows)])
                }
            }
            HStack(spacing: 4) {
                ForEach(keys.indices, id: \.self) { index in
                    Button(keys[index]) { write(codes[index]) }
                        .font(.system(size: 14, weight: .medium, design: .monospaced))
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background(Palette.control, in: RoundedRectangle(cornerRadius: 8))
                }
            }.padding(.horizontal, 8)
        }
        .onAppear { active = true }
        .onDisappear { active = false; pending?.cancel(); web = nil }
        .task(id: web != nil) {
            guard let web else { return }
            struct Output: Decodable { let reset: Bool, data: String, sequence: Int }
            var sequence: Int?
            do {
                while !Task.isCancelled {
                    var cmd: [String: Any] = ["type": "read", "terminalId": id]
                    cmd["sequence"] = sequence
                    let output = try await app.request(session.workspaceRequest("terminal", cmd), as: Output.self)
                    try Task.checkCancellation()
                    if output.reset || !output.data.isEmpty {
                        _ = try await web.callAsyncJavaScript("window.receive(reset, data)", arguments: ["reset": output.reset, "data": output.data], in: nil, contentWorld: .page)
                    }
                    sequence = output.sequence
                    try await Task.sleep(for: .milliseconds(180))
                }
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }

    private func write(_ data: String) {
        guard !data.isEmpty else { return }
        guard data.utf16.count <= 16_384 else { failure = "粘贴内容过长，未发送。请分段粘贴。"; return }
        send(["type": "write", "data": data])
    }

    private func send(_ fields: [String: Any]) {
        let previous = pending
        let generation = app.connectionGeneration
        var command = fields
        command["terminalId"] = id
        pending = Task {
            await previous?.value
            guard active, failure == nil, generation == app.connectionGeneration, !Task.isCancelled else { return }
            do { try await app.perform(session.workspaceRequest("terminal", command)) }
            catch { if active { failure = error.localizedDescription } }
        }
    }
}

private struct TerminalWebView: UIViewRepresentable {
    let onMessage: (WKWebView, [String: Any]) -> Void

    final class Bridge: NSObject, WKScriptMessageHandler {
        let parent: TerminalWebView
        init(_ parent: TerminalWebView) { self.parent = parent }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.frameInfo.isMainFrame, let view = message.webView, let body = message.body as? [String: Any] {
                parent.onMessage(view, body)
            }
        }
    }

    func makeCoordinator() -> Bridge { Bridge(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "terminal")
        let view = WKWebView(frame: .zero, configuration: config)
        view.scrollView.isScrollEnabled = false
        view.isOpaque = false
        if let url = Bundle.main.url(forResource: "terminal", withExtension: "html") { view.loadFileURL(url, allowingReadAccessTo: url) }
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Bridge) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "terminal")
    }
}
