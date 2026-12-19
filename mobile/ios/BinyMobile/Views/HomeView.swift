import SwiftUI

/// 主页：居中的 Biny 人物与「对话 / 今日 / 例行任务」分段；左侧进入会话，右侧打开工作区、任务和「关于你」。
struct HomeView: View {
    enum Segment: String, CaseIterable, Identifiable {
        case chat = "对话", today = "今日", routine = "例行任务"
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var app
    @State private var segment = Segment.chat
    @State private var showRunning = false
    @State private var showWorkspace = false
    @State private var reveal: TimelineReveal?
    @State private var showMemory = false
    @State private var showModels = false
    @Namespace private var sheetZoom
    @State private var main: SessionModel?
    @State private var mainError: String?
    @State private var listening = false
    @State private var avatarTaps = 0

    /// 头像上移到导航栏那一行，与两侧按钮大致居中对齐；分段控件仍落在导航栏下方，不被导航栏挡住点击。
    private static let avatarLift: CGFloat = 48
    /// 导航栏下方被头像与分段占据的高度；时间线从它下面开始。
    private static let headerInset: CGFloat = 72

    var body: some View {
        ZStack(alignment: .top) {
            Palette.background.ignoresSafeArea()
            if segment == .chat {
                // 底栏跟对话分支一起挂载：iOS 26 的 safeAreaBar 内做带动画的条件显隐会累计漂移其 bounds 原点。
                conversation
                    .bottomBar {
                        VStack(spacing: 6) {
                            AttentionBanner(excluding: main?.sessionId)
                            if main?.tidying == true { TidyingRow().transition(.opacity) }
                            if let text = app.shortcuts.first { ShortcutRow(text: text) { main?.requestDraft(text, .append) } }
                            if let main, let queued = main.view?.queued, !queued.isEmpty { QueuedMessagesView(items: queued, model: main) }
                            if let main, !main.unconfirmed.isEmpty { UnconfirmedSendsView(model: main) }
                            // 断线时连接胶囊已经在说明情况，这里不重复报错。
                            if let error = main?.error ?? mainError, app.phase == .connected {
                                Text(error).font(.footnote).foregroundStyle(Palette.red).padding(.horizontal, 24)
                            }
                            VoiceComposer(layout: .split, running: main?.runningRunId != nil, busy: main == nil || main?.busy == true || app.phase != .connected,
                                          modelLabel: main?.view?.model ?? "选择模型",
                                          draftRequest: main?.draftRequest, sheetZoom: sheetZoom, session: main,
                                          onSend: { text, queue in await main?.send(text, includeAttachments: true, queue: queue) ?? false },
                                          onModel: { if main != nil { showModels = true } },
                                          onListening: { listening = $0 },
                                          onStop: { Task { await main?.cancel() } })
                        }
                        .animation(.liquid, value: main?.view?.queued)
                        .animation(.liquid, value: main?.unconfirmed)
                        .animation(.liquid, value: app.shortcuts)
                    }
            } else if segment == .today {
                PersonalTodayView(topInset: Self.headerInset) { segment = .chat }
            } else {
                PersonalRoutinesView(topInset: Self.headerInset) {
                    segment = .chat
                    main?.requestDraft("帮我建一个例行任务：每天 ", .fill)
                }
            }
            header
        }
        .navigationTitle("主页")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // 主页不显示标题文字，头像就是标题；「主页」只用于返回按钮和读屏。
            // 头像大半在导航栏范围内，点击会被导航栏接走，所以点击区域放在标题位置。
            ToolbarItem(placement: .principal) {
                Color.clear.frame(width: 72, height: 44).contentShape(Rectangle())
                    .onTapGesture { avatarTaps += 1 }
                    .accessibilityElement()
                    .accessibilityLabel(avatarState.text.isEmpty ? "Biny" : "Biny，\(avatarState.text)")
                    .accessibilityAddTraits(.isImage)
            }
            if #available(iOS 26, *) {
                ToolbarItem(placement: .topBarLeading) { sessionsButton }.sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .topBarTrailing) { homeActions }.sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .topBarLeading) { sessionsButton }
                ToolbarItem(placement: .topBarTrailing) { homeActions }
            }
        }
        // 头像区自带渐隐，导航栏不再叠一层底色。
        .toolbarBackground(.hidden, for: .navigationBar)
        .task(id: [app.connectionGeneration, app.personalRevision]) { await loadMain() }
        // 没做成的结果在主页停留几秒就算看过。
        .task(id: avatarState.act == .fail && app.foreground && app.path.isEmpty) {
            guard avatarState.act == .fail, app.foreground, app.path.isEmpty, (try? await Task.sleep(for: .seconds(6))) != nil else { return }
            await app.loadPersonalPresence(seen: true)
        }
        // 从会话列表或其它对话返回时，主机的会话选择已经被那一页占用，需要重新打开主对话。
        .onAppear { if let main, app.activeSession !== main { Task { await main.load() } } }
        .onChange(of: app.jump, initial: true) { _, jump in
            guard let jump, jump.sessionId == app.personalSessionId else { return }
            app.jump = nil
            segment = .chat
            reveal = jump.messageId.map { TimelineReveal(turn: $0, reply: jump.reply) }
        }
        // 快捷指令交来的话：主对话读好后依次发出；电脑明确拒绝时放进输入框，说明显示在上面。
        .task(id: ShortcutTurn(count: app.shortcuts.count, ready: app.phase == .connected && app.activeSession === main && main?.turns != nil && main?.busy == false)) {
            guard !app.shortcuts.isEmpty else { return }
            segment = .chat
            guard app.phase == .connected, let main, app.activeSession === main, main.turns != nil, !main.busy, let text = app.takeShortcut() else { return }
            // 另起任务：取走一条后上面的 id 会变，不能让正在发的这条被取消。
            Task { if !(await main.send(text)) { main.requestDraft(text, .append) } }
        }
        .sheet(isPresented: $showRunning) { RunningSheet() }
        .sheet(isPresented: $showWorkspace) { if let main { WorkspaceSheet(session: main, app: app) } }
        .navigationDestination(isPresented: $showMemory) {
            if app.supports(.memory) {
                MemoryView(overview: true) { showMemory = false }
            } else {
                ContentUnavailableView("无法查看记忆", systemImage: "brain", description: Text("请连接支持记忆的电脑端。"))
                    .navigationTitle("关于你")
            }
        }
        .sheet(isPresented: $showModels) { ModelSheet(session: main).sheetZoom("model", in: sheetZoom, enabled: true) }
    }

    @ViewBuilder private var conversation: some View {
        if let main {
            SessionTimeline(model: main, topInset: Self.headerInset, reveal: reveal) { main.error = "没找到这条消息，可能已经不在这条对话里。" }
        } else if mainError == nil && app.phase == .connected {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            empty.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var sessionsButton: some View {
        Button("会话列表", systemImage: "bubble.left.and.bubble.right") { app.path.append(.sessions) }
            .labelStyle(.iconOnly)
    }

    private var homeActions: some View {
        HStack(spacing: 0) {
            if app.supports(.files) {
                Button("工作区", systemImage: "folder") { showWorkspace = true }
                    .disabled(main == nil || app.phase != .connected)
            }
            Button("运行中的任务", systemImage: "rays") { showRunning = true }
                .symbolEffect(.pulse, isActive: app.personalOverview?.runs.contains { $0.active } == true)
            Button("关于你", systemImage: "person") { showMemory = true }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(HomeActionStyle())
    }

    private var header: some View {
        VStack(spacing: 18) {
            VStack(spacing: 3) {
                BinyAvatar(state: avatarState, taps: avatarTaps, full: true)
                    .overlay {
                        Circle().stroke(AngularGradient(colors: [Palette.indigo, Palette.accent, .mint, Palette.indigo], center: .center), lineWidth: 1.5)
                            .shadow(color: Palette.indigo.opacity(0.45), radius: 5)
                    }
                segmentPill.zIndex(1)
            }
            ConnectionPill()
        }
        .padding(.top, -Self.avatarLift)
        .frame(maxWidth: .infinity)
        .background(alignment: .top) {
            // 一直盖到分段控件下沿再渐隐，滚上去的文字不会从头像和分段后面透出来；上半截伸进状态栏。
            VStack(spacing: 0) {
                Palette.background.frame(height: 300)
                LinearGradient(colors: [Palette.background, Palette.background.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 28)
            }
            .frame(height: Self.headerInset + 8, alignment: .bottom)
            .allowsHitTesting(false)
        }
    }

    /// 电脑给的状态，加上只有手机知道的两样：连不上电脑、正在对着它说话或打字。
    private var avatarState: PersonalPresence {
        if case .disconnected = app.phase { return .offline }
        if app.phase == .connecting && app.recovering { return .offline }
        var state = app.personalPresence
        if listening && segment == .chat && [.idle, .music, .done, .fail].contains(state.act) { state.act = .listen }
        return state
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

private struct ShortcutTurn: Equatable { let count: Int, ready: Bool }

/// 快捷指令交来、还没发出去的一句话；可以放进输入框改，或者不发了。
private struct ShortcutRow: View {
    @Environment(AppModel.self) private var app
    let text: String
    let onEdit: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "clock").font(.footnote.weight(.semibold)).foregroundStyle(Palette.orange)
            VStack(alignment: .leading, spacing: 1) {
                Text("连上电脑后发出").font(.footnote.weight(.semibold)).foregroundStyle(Palette.text)
                Text(text).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            Menu {
                Button("放进输入框", systemImage: "pencil") { _ = app.takeShortcut(); onEdit() }
                Button("不发了", systemImage: "trash", role: .destructive) { _ = app.takeShortcut() }
            } label: {
                Image(systemName: "ellipsis").foregroundStyle(Palette.secondary).tapTarget()
            }
            .accessibilityLabel("处理这句话")
        }
        .padding(.leading, 16).padding(.trailing, 4)
        .glassSurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .padding(.horizontal, 16)
        .readableWidth()
        .transition(.opacity)
    }
}

private struct HomeActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(width: 38, height: 44).contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}
