import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @Namespace private var chatZoom
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    var body: some View {
        @Bindable var app = app
        ZStack {
            if let engine = app.loadedEngine {
                EngineHostView(webView: engine.webView)
                    .frame(width: 1, height: 1)
                    .opacity(0.01)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            if app.hasHost {
                NavigationStack(path: $app.path) {
                    HomeView()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .sessions: SessionsView(chatZoom: chatZoom)
                            case .chat(let chat): ChatView(route: chat, app: app).id(chat.sessionId).chatZoomDestination(chat, in: chatZoom)
                            }
                        }
                }
            } else {
                WelcomeView()
            }
        }
        .onAppear { appearance.apply() }
        .onChange(of: appearance) { _, next in next.apply() }
        .tint(Palette.accent)
        .task { await app.start() }
        .onOpenURL { url in
            guard url.absoluteString.hasPrefix("biny://connect") else { return }
            Task { await app.connect(url.absoluteString) }
        }
        .onChange(of: scenePhase) { _, phase in
            app.foreground = phase == .active
            if phase == .active { app.notifier.endBackground(); app.resumeIfNeeded() }
            if phase == .background { app.notifier.enterBackground() }
        }
    }
}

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
                        Image(systemName: "wifi.slash").font(.footnote.weight(.semibold)).foregroundStyle(Palette.orange)
                    }
                    Text(title).fontWeight(.medium).foregroundStyle(Palette.text)
                    Text("·").foregroundStyle(Palette.tertiary)
                    Text(detail).foregroundStyle(Palette.secondary).lineLimit(1)
                }
                .font(.subheadline)
                .padding(.horizontal, 14)
                .frame(height: 32)
            }
            .buttonStyle(GlassButtonStyle(shape: Capsule()))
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
