import SwiftUI

/// 主页：居中的白兔头像与「对话 / 今日 / 例行任务」分段；左上进会话列表，右上看运行中的任务和设置。
/// 「对话」就是个人助手的主对话：它不属于任何项目，在这里说话或打字都发给它，不会新建会话或跳进某个项目。
struct HomeView: View {
    enum Segment: String, CaseIterable, Identifiable {
        case chat = "对话", today = "今日", routine = "例行任务"
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var app
    @State private var segment = Segment.chat
    @State private var showRunning = false
    @State private var showSettings = false
    @State private var showModels = false
    @State private var main: SessionModel?
    @State private var mainError: String?

    /// 头像、分段与连接胶囊占据的顶部高度；时间线从它下面开始。
    private static let headerInset: CGFloat = 128

    var body: some View {
        ZStack(alignment: .top) {
            Palette.background.ignoresSafeArea()
            if segment == .chat {
                conversation
            } else {
                empty.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            header
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if segment == .chat {
                VStack(spacing: 6) {
                    if let error = main?.error ?? mainError {
                        Text(error).font(.footnote).foregroundStyle(Palette.red).padding(.horizontal, 24)
                    }
                    VoiceComposer(running: main?.runningRunId != nil, busy: main == nil || main?.busy == true || app.phase != .connected,
                                  modelLabel: main?.view?.model ?? "选择模型",
                                  onSend: { text in await main?.send(text) ?? false },
                                  onModel: { if main != nil { showModels = true } },
                                  onStop: { Task { await main?.cancel() } })
                }
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .task(id: app.connectionGeneration) { await loadMain() }
        // 从会话列表或其它对话返回时，主机的会话选择已经被那一页占用，需要重新打开主对话。
        .onAppear { if let main, app.activeSession !== main { Task { await main.load() } } }
        .sheet(isPresented: $showRunning) { RunningSheet() }
        .sheet(isPresented: $showSettings) { SettingsSheet() }
        .sheet(isPresented: $showModels) { ModelSheet(session: main) }
    }

    @ViewBuilder private var conversation: some View {
        if let main {
            SessionTimeline(model: main, topInset: Self.headerInset)
        } else if mainError == nil && app.phase == .connected {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            empty.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var header: some View {
        ZStack(alignment: .top) {
            HStack(alignment: .top) {
                RoundButton(systemImage: "bubble.left.and.bubble.right", label: "会话列表") { app.path.append(.sessions) }
                Spacer()
                Button { showRunning = true } label: {
                    Image(systemName: "rays").font(.system(size: 19)).foregroundStyle(Palette.text).frame(width: 36, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("运行中的任务")
                RoundButton(systemImage: "person", label: "设置") { showSettings = true }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            VStack(spacing: 22) {
                VStack(spacing: -4) {
                    BunnyAvatar(size: 72)
                    segmentPill.zIndex(1)
                }
                ConnectionPill()
            }
            .padding(.top, 2)
        }
        .background(alignment: .top) {
            // 时间线从头像下方滚过时淡出，避免文字压在分段控件后面。
            LinearGradient(colors: [Palette.background, Palette.background, Palette.background.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: Self.headerInset + 16)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private var segmentPill: some View {
        HStack(spacing: 0) {
            ForEach(Segment.allCases) { item in
                Button { segment = item } label: {
                    Text(item.rawValue)
                        .font(.system(size: 15, weight: segment == item ? .medium : .regular))
                        .foregroundStyle(segment == item ? Palette.text : Palette.secondary)
                        .padding(.horizontal, 14)
                        .frame(height: 29)
                        .background(Capsule().fill(segment == item ? Palette.controlActive : .clear))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(Capsule().fill(Palette.control))
        .overlay(Capsule().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
        .shadow(color: .black.opacity(0.4), radius: 11, y: 8)
    }

    /// 「今日」「例行任务」下一阶段接入每日记忆笔记与自动化，首版只说明会显示什么。
    private var empty: some View {
        let (icon, text): (String, String) = switch segment {
        case .chat: ("bubble.left.and.bubble.right", "向你的电脑问任何事。")
        case .today: ("sun.max", "今天的记忆笔记会显示在这里。")
        case .routine: ("repeat", "定时运行的自动化会显示在这里。")
        }
        return VStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 30)).foregroundStyle(Palette.tertiary)
            Text(text).font(.system(size: 15)).foregroundStyle(Palette.secondary)
        }
    }

    /// 每条新连接都向主机确认主对话的位置；主对话被删除后主机会新建一条，这里随之切换。
    private func loadMain() async {
        guard app.phase == .connected else { return }
        do {
            let info = try await app.request(["method": "personal"], as: PersonalMain.self)
            if main?.sessionId != info.sessionId {
                main?.detach()
                main = SessionModel(route: ChatRoute(projectId: info.projectId, projectName: info.title, sessionId: info.sessionId, title: info.title),
                                    app: app, remembersProject: false)
            }
            mainError = nil
            // 重连时 AppModel 会让当前活动会话自己重新打开；只有主页在最上层且还没持有选择时才在这里打开。
            if let main, app.path.isEmpty, app.activeSession !== main { await main.load() }
        } catch {
            let message = error.localizedDescription
            mainError = message.contains("personal assistant") ? "这台电脑上的 Biny 还不支持个人助手，请先更新电脑端。" : message
        }
    }
}
