import SwiftUI

/// 主页：居中的 Biny 头像与「对话 / 今日 / 例行任务」分段；导航栏左侧进会话列表，右侧看运行中的任务和设置。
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
    @Namespace private var sheetZoom
    @State private var main: SessionModel?
    @State private var mainError: String?

    /// 头像上移到导航栏那一行，与两侧按钮大致居中对齐；分段控件仍落在导航栏下方，不被导航栏挡住点击。
    private static let avatarLift: CGFloat = 44
    /// 导航栏下方被头像与分段占据的高度；时间线从它下面开始。
    private static let headerInset: CGFloat = 58

    var body: some View {
        ZStack(alignment: .top) {
            Palette.background.ignoresSafeArea()
            if segment == .chat {
                // 底栏跟对话分支一起挂载：iOS 26 的 safeAreaBar 内做带动画的条件显隐会累计漂移其 bounds 原点。
                conversation
                    .bottomBar {
                        VStack(spacing: 6) {
                            AttentionBanner(excluding: main?.sessionId)
                            if let queued = main?.view?.queued, !queued.isEmpty { QueuedMessagesView(items: queued) }
                            if let main, !main.unconfirmed.isEmpty { UnconfirmedSendsView(model: main) }
                            // 断线时连接胶囊已经在说明情况，这里不重复报错。
                            if let error = main?.error ?? mainError, app.phase == .connected {
                                Text(error).font(.footnote).foregroundStyle(Palette.red).padding(.horizontal, 24)
                            }
                            VoiceComposer(running: main?.runningRunId != nil, busy: main == nil || main?.busy == true || app.phase != .connected,
                                          modelLabel: main?.view?.model ?? "选择模型",
                                          draftRequest: main?.draftRequest, sheetZoom: sheetZoom, session: main,
                                          onSend: { text in await main?.send(text, includeAttachments: true) ?? false },
                                          onModel: { if main != nil { showModels = true } },
                                          onStop: { Task { await main?.cancel() } })
                        }
                        .animation(.liquid, value: main?.view?.queued)
                        .animation(.liquid, value: main?.unconfirmed)
                    }
            } else if segment == .today {
                PersonalTodayView(topInset: Self.headerInset) { segment = .chat }
            } else {
                PersonalRoutinesView(topInset: Self.headerInset) {
                    segment = .chat
                    main?.requestDraft("帮我建一个例行任务：每天 ", quoting: false)
                }
            }
            header
        }
        .navigationTitle("主页")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // 主页不显示标题文字，头像就是标题；「主页」只用于返回按钮和读屏。
            ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
            ToolbarItem(placement: .topBarLeading) {
                Button("会话列表", systemImage: "bubble.left.and.bubble.right") { app.path.append(.sessions) }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("运行中的任务", systemImage: "rays") { showRunning = true }
                    .symbolEffect(.pulse, isActive: app.personalOverview?.runs.contains { $0.active } == true)
                Button("设置", systemImage: "person") { showSettings = true }
            }
        }
        // 头像区自带渐隐，导航栏不再叠一层底色。
        .toolbarBackground(.hidden, for: .navigationBar)
        .task(id: [app.connectionGeneration, app.personalRevision]) { await loadMain() }
        // 从会话列表或其它对话返回时，主机的会话选择已经被那一页占用，需要重新打开主对话。
        .onAppear { if let main, app.activeSession !== main { Task { await main.load() } } }
        .sheet(isPresented: $showRunning) { RunningSheet() }
        .sheet(isPresented: $showSettings) { SettingsSheet() }
        .sheet(isPresented: $showModels) { ModelSheet(session: main).sheetZoom("model", in: sheetZoom, enabled: true) }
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
        VStack(spacing: 18) {
            VStack(spacing: -4) {
                BinyAvatar(size: 64)
                segmentPill.zIndex(1)
            }
            ConnectionPill()
        }
        .padding(.top, -Self.avatarLift)
        .frame(maxWidth: .infinity)
        .background(alignment: .top) {
            LinearGradient(colors: [Palette.background, Palette.background, Palette.background.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: Self.headerInset + Self.avatarLift + 16)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private var segmentPill: some View {
        GlassSegments(items: Segment.allCases, selection: $segment) { $0.rawValue }
    }

    private var empty: some View {
        ContentUnavailableView { Label("对话", systemImage: "bubble.left.and.bubble.right") } description: { Text("向你的电脑问任何事。") }
    }

    private func loadMain() async {
        guard app.phase == .connected else { return }
        do {
            let info = try await app.request(["method": "personal"], as: PersonalMain.self)
            guard !Task.isCancelled else { return }
            app.personalSessionId = info.sessionId
            if main?.sessionId != info.sessionId || main?.projectId != info.projectId {
                main?.detach()
                main = SessionModel(route: ChatRoute(projectId: info.projectId, projectName: info.title, sessionId: info.sessionId, title: info.title),
                                    app: app, remembersProject: false)
            }
            mainError = nil
            if let main, app.path.isEmpty, app.activeSession !== main { await main.load() }
        } catch {
            let message = error.localizedDescription
            mainError = message.contains("personal assistant") ? "这台电脑上的 Biny 还不支持个人助手，请先更新电脑端。" : message
        }
    }
}
