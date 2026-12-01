import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        @Bindable var app = app
        ZStack {
            // 协议引擎所在的 WebView 留在视图层级里但不可见，避免系统挂起它的网络连接。
            EngineHostView(webView: app.engine.webView)
                .frame(width: 1, height: 1)
                .opacity(0.01)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            if app.hasHost {
                NavigationStack(path: $app.path) {
                    HomeView()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .sessions: SessionsView()
                            case .project(let project): ProjectSessionsView(project: project)
                            case .chat(let chat): ChatView(route: chat, app: app)
                            }
                        }
                }
            } else {
                WelcomeView()
            }
        }
        .preferredColorScheme(.dark)
        .tint(Palette.blue)
        .task { await app.start() }
        .onOpenURL { url in
            guard url.absoluteString.hasPrefix("biny://connect") else { return }
            Task { await app.connect(url.absoluteString) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { app.resumeIfNeeded() }
        }
    }
}

/// 连接状态胶囊：首次连接、断线重连时浮在各页顶部控件下方，轻点立即重连。
/// 自动重连只重建通道，不重发未完成的操作；自动重连用尽后在胶囊下方说明原因。
struct ConnectionPill: View {
    @Environment(AppModel.self) private var app

    private enum Status: Equatable {
        case connecting(String)
        case reconnecting
        case offline(String)
    }

    private var status: Status? {
        guard app.hasHost else { return nil }
        switch app.phase {
        case .connecting: return app.recovering ? .reconnecting : .connecting(app.current?.name ?? "电脑")
        case .disconnected(let reason): return app.autoRetrying ? .reconnecting : .offline(reason)
        case .connected, .idle: return nil
        }
    }

    var body: some View {
        ZStack {
            if let status { pill(status).transition(.move(edge: .top).combined(with: .opacity)) }
        }
        .animation(.spring(duration: 0.3), value: status)
    }

    private func pill(_ status: Status) -> some View {
        let (title, detail, spinning): (String, String, Bool) = switch status {
        case .connecting(let name): ("正在连接", name, true)
        case .reconnecting: ("连接已断开", "正在重连", true)
        case .offline: ("连接已断开", "轻点重连", false)
        }
        return VStack(spacing: 8) {
            Button { Task { await app.reconnect() } } label: {
                HStack(spacing: 8) {
                    if spinning {
                        ProgressView().controlSize(.small).tint(Palette.secondary)
                    } else {
                        Image(systemName: "wifi.slash").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.amber)
                    }
                    Text(title).fontWeight(.medium).foregroundStyle(Palette.text)
                    Text("·").foregroundStyle(Palette.tertiary)
                    Text(detail).foregroundStyle(Palette.secondary).lineLimit(1)
                }
                .font(.system(size: 15))
                .padding(.horizontal, 14)
                .frame(height: 32)
                .background(Capsule().fill(Palette.control))
                .overlay(Capsule().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
                .shadow(color: .black.opacity(0.35), radius: 10, y: 6)
            }
            .buttonStyle(.plain)
            // 正在连接时不响应轻点，但保持原样显示，不做禁用变灰。
            .allowsHitTesting(app.phase != .connecting)
            .accessibilityLabel("\(title)，\(detail)")
            .accessibilityHint("未完成的操作不会自动重发。")
            if case .offline(let reason) = status {
                Text("\(reason) 未完成的操作不会自动重发。")
                    .font(.footnote)
                    .foregroundStyle(Palette.secondary)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
                    .padding(.horizontal, 32)
            }
        }
    }
}
