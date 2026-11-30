import SwiftUI

/// 对话页：悬浮的返回、双行标题胶囊与文件按钮；时间线从底部开始，输入胶囊浮在最下方。
struct ChatView: View {
    @Environment(AppModel.self) private var app
    @State private var model: SessionModel
    @State private var showModels = false
    @State private var showComputer = false

    init(route: ChatRoute, app: AppModel) {
        _model = State(initialValue: SessionModel(route: route, app: app))
    }

    private var running: Bool { model.runningRunId != nil }
    /// 当前回合正在用电脑操作工具时，在输入框上方给出「看画面」入口。
    private var operatingComputer: Bool {
        guard let last = model.turns?.last, last.isRunning else { return false }
        return last.tools.contains { $0.tool.hasPrefix("Computer") }
    }
    /// 刚新建的对话还没有标题，用第一条消息代替。
    private var title: String {
        guard model.route.title == "新对话", let first = model.turns?.first?.user, !first.isEmpty else { return model.route.title }
        return first
    }

    var body: some View {
        SessionTimeline(model: model, topInset: 62)
        .overlay(alignment: .top) { topBar }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 6) {
                if let error = model.error {
                    HStack {
                        Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Palette.red)
                        Spacer()
                        Button("刷新") { model.error = nil; Task { try? await model.refresh() } }.font(.footnote).foregroundStyle(Palette.blue)
                    }
                    .padding(.horizontal, 24)
                }
                if operatingComputer {
                    Button { showComputer = true } label: {
                        HStack(spacing: 10) {
                            Circle().fill(Palette.purple).frame(width: 8, height: 8)
                            Text("Biny 正在操作电脑").font(.system(size: 15)).foregroundStyle(Palette.text)
                            Spacer()
                            Text("看画面").font(.system(size: 14)).foregroundStyle(Palette.secondary)
                            Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.tertiary)
                        }
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.raised))
                        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.controlBorder, lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16)
                }
                VoiceComposer(running: running, busy: model.busy || app.phase != .connected, modelLabel: model.view?.model ?? "选择模型",
                              onSend: { await model.send($0) }, onModel: { showModels = true },
                              onStop: { Task { await model.cancel() } })
            }
        }
        .background(Palette.background.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .task { await model.load() }
        .onDisappear { model.detach() }
        .sheet(isPresented: $showModels) { ModelSheet(session: model) }
        .sheet(isPresented: $showComputer) { ComputerPanel(target: .agent, session: model, app: app) }
    }

    private var topBar: some View {
        VStack(spacing: 12) {
            topBarRow
            ConnectionPill()
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 10)
        .background(alignment: .top) {
            LinearGradient(colors: [Palette.background, Palette.background.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: 90)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private var topBarRow: some View {
        HStack(spacing: 12) {
            RoundButton(systemImage: "chevron.left", label: "返回") { app.path.removeLast() }
            VStack(spacing: 1) {
                Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
                HStack(spacing: 5) {
                    Image(systemName: "folder.fill").font(.system(size: 10))
                    Text(model.route.projectName).lineLimit(1)
                    if let label = model.view?.model {
                        Image(systemName: "sparkle").font(.system(size: 10))
                        Text(label).lineLimit(1)
                    }
                }
                .font(.system(size: 12))
                .foregroundStyle(Palette.secondary)
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Capsule().fill(Palette.control))
            .overlay(Capsule().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
            // 工作区文件浏览下一阶段接入，先保留位置。
            RoundButton(systemImage: "folder", label: "工作区文件") {}.disabled(true).opacity(0.45)
        }
    }
}

/// 会话时间线：从底部开始，停在底部时跟随新回合；离开底部时给出回到底部按钮。对话页与主页的主对话共用。
struct SessionTimeline: View {
    let model: SessionModel
    let topInset: CGFloat
    @State private var atBottom = true

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    ForEach(model.turns ?? []) { turn in
                        TurnView(turn: turn, model: model)
                    }
                    Color.clear.frame(height: 1).id("bottom")
                        .onAppear { atBottom = true }
                        .onDisappear { atBottom = false }
                }
                .padding(.horizontal, 16)
                .padding(.top, topInset)
                .padding(.bottom, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.turns?.last) { _, _ in
                if atBottom { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) } }
            }
            .overlay(alignment: .bottomTrailing) {
                if !atBottom {
                    Button { withAnimation { proxy.scrollTo("bottom", anchor: .bottom) } } label: {
                        Image(systemName: "arrow.down").font(.system(size: 16, weight: .medium)).foregroundStyle(Palette.text)
                            .frame(width: 36, height: 36)
                            .background(Circle().fill(Palette.control))
                            .overlay(Circle().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 16)
                    .padding(.bottom, 14)
                    .accessibilityLabel("滚到底部")
                }
            }
        }
        .overlay {
            if model.turns == nil {
                ProgressView()
            } else if model.turns?.isEmpty == true {
                VStack(spacing: 10) {
                    Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 30)).foregroundStyle(Palette.tertiary)
                    Text("向你的电脑问任何事。").font(.system(size: 15)).foregroundStyle(Palette.secondary)
                }
            }
        }
    }
}
