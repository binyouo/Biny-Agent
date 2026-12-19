import SwiftUI

/// 对话页：系统导航栏（可侧滑返回）显示标题与项目，右侧看电脑画面；模型和附件在输入框下面一行。
struct ChatView: View {
    @Environment(AppModel.self) private var app
    @State private var model: SessionModel
    @State private var showModels = false
    @State private var showComputer = false
    @State private var showWorkspace = false
    @State private var showDetails = false
    /// 画面从「正在操作电脑」条展开时为 true；从导航栏打开时没有对应来源，保持默认弹出。
    @State private var computerFromBar = false
    @State private var finding = false
    @State private var findQuery = ""
    @State private var reveal: TimelineReveal?
    @Namespace private var sheetZoom

    init(route: ChatRoute, app: AppModel) {
        _model = State(initialValue: SessionModel(route: route, app: app))
    }

    private var running: Bool { model.runningRunId != nil }
    private var operatingComputer: Bool {
        guard let last = model.turns?.last, last.isRunning else { return false }
        return last.tools.contains { $0.tool.hasPrefix("Computer") }
    }
    private var title: String {
        if let renamed = model.renamed { return renamed }
        guard model.route.title == "新对话", let first = model.turns?.first?.user, !first.isEmpty else { return model.route.title }
        return first
    }

    var body: some View {
        SessionTimeline(model: model, topInset: 8, showsRail: true, reveal: reveal) {
            if findQuery.isEmpty { model.error = "没找到这条消息，可能已经不在这条对话里。" } else { find(findQuery) }
        }
        .overlay(alignment: .top) { ConnectionPill().padding(.top, 8) }
        .bottomBar {
            if finding {
                FindBar(model: model, query: findQuery, onReveal: { reveal = $0 }, onClose: { finding = false; findQuery = ""; reveal = nil })
                    .transition(.opacity)
            } else {
                VStack(spacing: 6) {
                    // 断线时顶部连接胶囊已经在说明情况，这里不重复报错。
                    if let error = model.error, app.phase == .connected {
                        HStack {
                            Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Palette.red)
                            Spacer()
                            Button("刷新") { model.error = nil; Task { try? await model.refresh() } }.font(.footnote).foregroundStyle(Palette.accent)
                        }
                        .padding(.horizontal, 24)
                    }
                    if model.tidying { TidyingRow().transition(.opacity) }
                    AttentionBanner(excluding: model.sessionId)
                    if let queued = model.view?.queued, !queued.isEmpty { QueuedMessagesView(items: queued, model: model) }
                    if !model.unconfirmed.isEmpty { UnconfirmedSendsView(model: model) }
                    if operatingComputer {
                        Button { computerFromBar = true; showComputer = true } label: {
                            HStack(spacing: 10) {
                                Circle().fill(Palette.indigo).frame(width: 8, height: 8)
                                Text("Biny 正在操作电脑").font(.subheadline).foregroundStyle(Palette.text)
                                Spacer()
                                Text("看画面").font(.subheadline).foregroundStyle(Palette.secondary)
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.tertiary)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 44)
                        }
                        .buttonStyle(GlassButtonStyle(shape: RoundedRectangle(cornerRadius: 16, style: .continuous)))
                        .sheetZoomSource("computer", in: sheetZoom, cornerRadius: 16)
                        .padding(.horizontal, 16)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                    VoiceComposer(running: running, busy: model.busy || app.phase != .connected, modelLabel: model.view?.model ?? "选择模型",
                                  draftRequest: model.draftRequest, sheetZoom: sheetZoom, session: model,
                                  onSend: { await model.send($0, includeAttachments: true, queue: $1) }, onModel: { showModels = true },
                                  onStop: { Task { await model.cancel() } },
                                  onUsage: { showDetails = true })
                }
                .animation(.liquid, value: operatingComputer)
                .animation(.liquid, value: model.view?.queued)
                .animation(.liquid, value: model.unconfirmed)
                .animation(.liquid, value: model.error)
                .animation(.liquid, value: model.tidying)
            }
        }
        .background(Palette.background.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                let opens = app.supports(.search) || app.supports(.sessionMeta)
                Button { showDetails = true } label: {
                    VStack(spacing: 1) {
                        Text(title).font(.headline).foregroundStyle(Palette.text).lineLimit(1)
                        Text(model.route.projectName).font(.caption).foregroundStyle(Palette.secondary).lineLimit(1)
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                }
                .buttonStyle(GlassButtonStyle(shape: Capsule()))
                .allowsHitTesting(opens)
                .accessibilityElement(children: .combine)
                .accessibilityHint(opens ? "改名、查找、模型和压缩上下文" : "")
            }
            ToolbarItem(placement: .topBarTrailing) {
                if app.supports(.files) {
                    Button("工作区", systemImage: "folder") { showWorkspace = true }
                        .disabled(app.phase != .connected)
                } else {
                    Button("电脑画面", systemImage: "desktopcomputer") { computerFromBar = false; showComputer = true }
                        .disabled(app.phase != .connected)
                }
            }
        }
        .task { await model.load() }
        .onDisappear { model.detach() }
        .onAppear {
            guard let jump = app.jump, jump.sessionId == model.sessionId else { return }
            app.jump = nil
            findQuery = jump.query
            if let messageId = jump.messageId { reveal = TimelineReveal(turn: messageId, reply: jump.reply) } else { find(jump.query) }
        }
        .sheet(isPresented: $showDetails) {
            ConversationSheet(model: model, title: title) { find("") }
        }
        .sheet(isPresented: $showWorkspace) { WorkspaceSheet(session: model, app: app) }
        .sheet(isPresented: $showModels) { ModelSheet(session: model).sheetZoom("model", in: sheetZoom, enabled: true) }
        .sheet(isPresented: $showComputer) {
            ComputerPanel(target: .agent, session: model, app: app).sheetZoom("computer", in: sheetZoom, enabled: computerFromBar)
        }
    }

    private func find(_ query: String) {
        findQuery = query
        withAnimation(.liquid) { finding = true }
    }
}

/// 电脑正在压缩这条对话的上下文；这期间发不出消息。
struct TidyingRow: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.mini).tint(Palette.secondary)
            Text("正在整理这条对话…").font(.footnote).foregroundStyle(Palette.secondary)
        }
        .frame(minHeight: 28)
    }
}

/// 会话时间线：内容不满一屏时从顶部排起，超过一屏后打开即停在最新处，跟随底部时新内容到达会自动滚到底。
/// 对话页与主页的主对话共用。用户亲手往上滑离开底部后暂停跟随，右下角出现回到底部箭头；回到底部或点箭头后收起、恢复跟随。
/// 自己发出的一轮停在顶部，回复往下长，不追着底部跑（见 pinSent）。
struct SessionTimeline: View {
    let model: SessionModel
    let topInset: CGFloat
    var showsRail = false
    /// 查找时要翻到的一处。
    var reveal: TimelineReveal?
    /// 要翻到的一处不在这条对话里。
    var onMissing: () -> Void = {}
    @State private var revealed: String?
    @State private var following = true
    @State private var atBottom = true
    /// 停在顶部的那条消息；这一轮至少撑满一屏，短回复也不会被拉回底部。
    @State private var pinnedMessage: String?
    /// 正在守着停在顶部的那一轮：回复变长时位置不动，直到用户自己滚到底或点箭头。
    @State private var holding = false
    /// 停到顶部之后用户还没有动过；键盘和输入框高度变化时才重新对齐。
    @State private var aligned = false
    @State private var reading: String?
    @State private var railFinger: CGFloat?
    /// 扣掉导航栏、输入栏和键盘之后能看到的范围。
    @State private var size = CGSize.zero
    /// 停在顶部的那一轮自己的高度，不含撑满一屏的留白。
    @State private var pinnedHeight: CGFloat = 0
    /// 首次拿到时间线后才置位：首屏整体淡入一次，之后新到的回合才逐个带过渡出现。
    @State private var loaded = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    if model.hasEarlier { earlierRow }
                    ForEach(model.turns ?? []) { turn in
                        TurnView(turn: turn, model: model) { messageId in
                            Task { if !(await show(TimelineReveal(turn: messageId), proxy)) { model.error = "当前对话里找不到原消息。" } }
                        }
                            .background {
                                RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.accent.opacity(revealed == turn.id ? 0.12 : 0)).padding(-8)
                            }
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if isPinned(turn) { pinnedHeight = $0 } }
                            .frame(minHeight: isPinned(turn) ? pinnedRoom : nil, alignment: .top)
                            .onGeometryChange(for: Bool.self) { proxy in
                                guard showsRail else { return false }
                                let frame = proxy.frame(in: .scrollView)
                                return frame.minY <= Self.readingLine && frame.maxY > Self.readingLine
                            } action: { if showsRail && $0 && reading != turn.id { reading = turn.id } }
                            .transition(.messageAppear)
                    }
                    Color.clear.frame(height: 1).id("bottom")
                        .modifier(BottomMarker(following: $following, atBottom: $atBottom, holding: holding))
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .readableWidth()
                .animation(loaded ? .easeOut(duration: 0.3) : nil, value: model.turns?.last?.id)
            }
            .opacity(loaded ? 1 : 0)
            .onAppear { if model.turns != nil { loaded = true } }
            .onChange(of: model.turns == nil) { _, missing in
                guard !missing, !loaded else { return }
                // 上次离开后又有新回复：停在第一条新回复的开头，从头读起，而不是直接落到底部。
                if let landing = model.unseenReplyTurnId {
                    following = false
                    DispatchQueue.main.async { proxy.scrollTo(landing, anchor: .top) }
                } else {
                    settle(proxy)
                }
                withAnimation(.easeOut(duration: 0.25)) { loaded = true }
            }
            .contentMargins(.top, topInset, for: .scrollContent)
            .scrollDismissesKeyboard(.interactively)
            .modifier(TimelineScrolling(following: $following, atBottom: $atBottom, holding: $holding, aligned: $aligned))
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
            .modifier(RailScrubbing(marks: marks, size: size, finger: $railFinger) { id in
                following = false
                holding = false
                aligned = false
                withAnimation(.page) { proxy.scrollTo(id, anchor: .top) }
            })
            .task(id: reveal) { if let reveal, !(await show(reveal, proxy)) { onMissing() } }
            .onChange(of: model.turns?.last) { old, new in
                guard following else { return }
                if old?.id == new?.id {
                    // 流式增量期间直接跟到底部，避免每 150ms 互相打断 200ms 动画。
                    proxy.scrollTo("bottom", anchor: .bottom)
                } else {
                    withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) }
                }
            }
            // 自己发出消息后总是回到最新处，哪怕之前往上翻过；这一轮出现后停到顶部。
            // 排队的消息要等前一轮结束才出现，这期间照常跟随底部。
            .onChange(of: model.sentCount) { _, _ in
                following = true
                holding = false
                aligned = false
                if !pinSent(proxy) { withAnimation(.page) { proxy.scrollTo("bottom", anchor: .bottom) } }
            }
            .onChange(of: model.turns?.last?.userMessageId) { _, _ in if following { _ = pinSent(proxy) } }
            // 键盘弹出收起、输入框变高变矮时，跟随中的继续露出最新内容，停在顶部的那一轮重新对齐。
            .onChange(of: size.height) { _, _ in
                DispatchQueue.main.async {
                    if following { proxy.scrollTo("bottom", anchor: .bottom) }
                    else if aligned, let turn = model.turns?.last(where: isPinned) { proxy.scrollTo(turn.id, anchor: .top) }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if !following && !showsLatest {
                        Button {
                            Haptic.selection()
                            following = true
                            holding = false
                            aligned = false
                            withAnimation(.page) { proxy.scrollTo("bottom", anchor: .bottom) }
                        } label: {
                            Image(systemName: "arrow.down").font(.headline).foregroundStyle(Palette.text)
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(GlassButtonStyle(shape: Circle()))
                        .padding(.trailing, 16)
                        .padding(.bottom, 12)
                        .accessibilityLabel("回到底部")
                        .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.liquid, value: !following && !showsLatest)
            }
            .overlay {
                if showsRail && marks.count > 1 {
                    TurnRailView(marks: marks, current: showsLatest ? marks.last?.id : reading, finger: railFinger)
                }
            }
        }
        .overlay {
            if model.turns == nil {
                ProgressView()
            } else if model.turns?.isEmpty == true {
                ContentUnavailableView { Label("新对话", systemImage: "bubble.left.and.bubble.right") } description: { Text("向你的电脑问任何事。") }
            }
        }
    }
}

extension SessionTimeline {
    /// 压在这条水平线上的算正在看的一轮；要低于导航栏，停在顶部的那一轮才算得进来。
    private static let readingLine: CGFloat = 200
    /// 最后一轮之后还有的间距、底部锚点和留白；撑满一屏时要扣掉，最大滚动位置才正好让这一轮贴着顶部。
    private static let tail: CGFloat = 18 + 1 + 12

    /// 懒加载先按估计的高度定位，各轮排出真实高度的几百毫秒里内容会变长、停的位置会偏上，
    /// 这段时间反复对齐到底部；用户往上滑就停。
    private func settle(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            for _ in 0..<10 {
                try? await Task.sleep(for: .milliseconds(80))
                guard following else { return }
                if !atBottom { proxy.scrollTo("bottom", anchor: .bottom) }
            }
        }
    }

    /// 翻到指定的一轮并短暂标出来；还没加载到就一直往前读，找不到返回 false。
    private func show(_ target: TimelineReveal, _ proxy: ScrollViewProxy) async -> Bool {
        following = false
        holding = false
        aligned = false
        while !Task.isCancelled {
            if let turn = model.turns?.first(where: { $0.matches(target.turn) }) {
                // 懒加载按估计的高度定位，刚读进来一大段时会偏出很多；先反复对齐到这一轮，排出来后再对准其中的那一段。
                let step = target.step ?? (target.reply ? "\(turn.id)-final" : nil)
                for pass in 0..<8 {
                    // 首次打开时内容先落在底部，会重新变成跟随，这里每次都放开。
                    following = false
                    if pass > 4, let step { proxy.scrollTo(step, anchor: .center) } else { proxy.scrollTo(turn.id, anchor: .top) }
                    try? await Task.sleep(for: .milliseconds(60))
                    guard !Task.isCancelled else { return true }
                }
                withAnimation(.quick) { revealed = turn.id }
                try? await Task.sleep(for: .seconds(1.2))
                withAnimation(.easeOut(duration: 0.4)) { if revealed == turn.id { revealed = nil } }
                return true
            }
            if model.turns == nil || model.loadingEarlier { try? await Task.sleep(for: .milliseconds(100)); continue }
            guard model.hasEarlier else { return false }
            let oldest = model.turns?.first?.id
            await model.loadEarlier(30)
            if model.turns?.first?.id == oldest { return false }
        }
        return true
    }

    /// 停在顶部的那一轮可用的高度。
    private var pinnedRoom: CGFloat { max(0, size.height - topInset - Self.tail) }

    /// 最新内容是否都露在外面。懒加载的内容变短后滚动几何回调不一定再来，所以停在顶部期间按这一轮的高度判断。
    private var showsLatest: Bool { aligned ? pinnedHeight <= pinnedRoom : atBottom }

    private func isPinned(_ turn: TimelineTurn) -> Bool {
        pinnedMessage != nil && turn.userMessageId == pinnedMessage && turn.id == model.turns?.last?.id
    }

    /// 刚发出的消息已经成为最后一轮时，让它停在顶部；还没出现或已经停过就什么都不做。
    private func pinSent(_ proxy: ScrollViewProxy) -> Bool {
        guard let id = model.lastSentId, id != pinnedMessage, let turn = model.turns?.last, turn.userMessageId == id else { return false }
        pinnedMessage = id
        holding = true
        aligned = true
        following = false
        // 等这一轮按一屏的高度排好再滚动。
        DispatchQueue.main.async { withAnimation(.page) { proxy.scrollTo(turn.id, anchor: .top) } }
        return true
    }

    /// 短线只标你说过话的轮次；定时触发和后台贴回的结论不算。
    private var marks: [TurnRail.Mark] {
        guard showsRail else { return [] }
        return (model.turns ?? []).compactMap { turn in
            guard turn.automated != true, turn.notice == nil else { return nil }
            let text = MessageQuote.split(turn.user).body
            return TurnRail.Mark(id: turn.id, text: text.isEmpty ? "附件" : String(text.prefix(200)))
        }
    }

    /// 时间线顶部：往上翻到这里时自动读取更早一页；内容不满一屏、无法上翻时也可以轻点读取。
    /// 插入后保持阅读位置依赖滚动视图在内容变化时锚定底部（见 TimelineScrolling）。
    var earlierRow: some View {
        Button(action: loadEarlier) {
            ZStack {
                if model.loadingEarlier { ProgressView().controlSize(.small) } else { Text("更早的消息").font(.footnote).foregroundStyle(Palette.secondary) }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(PressButtonStyle())
        .disabled(model.loadingEarlier)
        // 打开时停在底部，首屏布局可能先排出顶部；只有用户离开底部后滚到这里才自动读取。
        .onAppear { if loaded && !following { loadEarlier() } }
    }

    /// 往上插入内容要靠底部锚点保持阅读位置，所以先结束「停在顶部」。
    private func loadEarlier() {
        holding = false
        aligned = false
        Task { await model.loadEarlier() }
    }
}

/// 别的对话等你授权或回答时浮在输入框上方，轻点进入那条对话处理；当前页面的对话不重复提醒。
struct AttentionBanner: View {
    @Environment(AppModel.self) private var app
    let excluding: String?

    var body: some View {
        let item = app.attention(excluding: excluding)
        ZStack {
            if let item {
                Button { app.path.append(.chat(item.route)) } label: {
                    HStack(spacing: 10) {
                        Image(systemName: item.waitingPermission ? "hand.raised.fill" : "questionmark.bubble.fill")
                            .font(.subheadline)
                            .foregroundStyle(Palette.orange)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.title).font(.subheadline.weight(.medium)).foregroundStyle(Palette.text).lineLimit(1)
                            Text("\(item.projectName) · \(item.status)").font(.footnote).foregroundStyle(Palette.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        Text("去处理").font(.subheadline.weight(.medium)).foregroundStyle(Palette.amber)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.tertiary)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 52)
                }
                .buttonStyle(GlassButtonStyle(shape: RoundedRectangle(cornerRadius: 18, style: .continuous)))
                .padding(.horizontal, 16)
                .accessibilityHint("打开这条对话处理")
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.liquid, value: item?.id)
        .sensoryFeedback(.warning, trigger: item?.id) { _, new in new != nil }
    }
}

/// 没收到电脑回复的消息：核对中显示进度；确认没发出去时可以重发或移除。确认送达的直接出现在对话里，不在这里提示。
struct UnconfirmedSendsView: View {
    let model: SessionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.unconfirmed) { item in
                HStack(spacing: 8) {
                    if item.state == .checking {
                        ProgressView().controlSize(.mini).tint(Palette.secondary)
                    } else {
                        Image(systemName: "exclamationmark.circle").font(.footnote).foregroundStyle(Palette.orange)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.text.isEmpty ? "\(item.attachments.count) 个附件" : MessageQuote.split(item.text).body).font(.subheadline).foregroundStyle(Palette.text).lineLimit(1)
                        Text(item.state == .checking ? "正在确认是否送达" : "没有发出去").font(.caption).foregroundStyle(Palette.secondary)
                    }
                    Spacer(minLength: 4)
                    if item.state == .notSent {
                        // 附件不能放回输入框，带附件的只能原样重发或移除。
                        if item.attachments.isEmpty {
                            Button { model.edit(item) } label: { Text("编辑").tapTarget() }
                                .font(.subheadline)
                                .foregroundStyle(Palette.secondary)
                        }
                        Button { Task { await model.resend(item) } } label: { Text("重发").tapTarget() }
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Palette.accent)
                            .disabled(model.busy)
                        Button { model.discard(item) } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Palette.tertiary).tapTarget()
                        }
                        .accessibilityLabel("移除这条消息")
                    }
                }
            }
        }
        .buttonStyle(PressButtonStyle())
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .glassSurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 16)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

/// 排在当前回合之后的消息，回合结束后由主机依次发送；可以提前插进去、修改或移除。旧版电脑只能看。
struct QueuedMessagesView: View {
    @Environment(AppModel.self) private var app
    let items: [QueuedMessage]
    let model: SessionModel

    var body: some View {
        let editable = model.canSteer
        VStack(alignment: .leading, spacing: editable ? 0 : 6) {
            ForEach(items) { item in
                let text = MessageQuote.split(item.content).body
                HStack(spacing: 8) {
                    Button { model.requestDraft(item.content, .queued(messageId: item.messageId)) } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "clock").font(.caption).foregroundStyle(Palette.tertiary)
                            Text(text.isEmpty ? "附件" : text).font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: editable ? 44 : nil)
                        .contentShape(Rectangle())
                    }
                    // 只有附件的消息没有文字可改。
                    .allowsHitTesting(editable && !text.isEmpty)
                    .accessibilityLabel("排队中：\(text.isEmpty ? "附件" : text)")
                    .accessibilityHint(editable ? "修改这条消息" : "")
                    if editable {
                        Button { Haptic.impact(.light); Task { await model.sendQueuedNow(item) } } label: { Text("立即发送").tapTarget() }
                            .font(.subheadline.weight(.medium)).foregroundStyle(Palette.accent)
                        Button { Task { await model.removeQueued(item) } } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Palette.tertiary).tapTarget()
                        }
                        .accessibilityLabel("移除这条消息")
                    } else {
                        Text("排队中").font(.caption).foregroundStyle(Palette.tertiary)
                    }
                }
            }
        }
        .buttonStyle(PressButtonStyle())
        .disabled(model.busy || app.phase != .connected)
        .padding(.leading, 14)
        .padding(.trailing, editable ? 4 : 14)
        .padding(.vertical, editable ? 2 : 10)
        .glassSurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 16)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

/// 时间线的滚动锚点与「跟随底部」。
/// 内容不满一屏时贴顶排列，满屏后打开停在底部、内容增长时保持底部位置。
/// 只有手指拖动或甩动让内容往回走、且离底部超过 40pt 才暂停跟随；加载、键盘、懒加载重新测量引起的偏移变化不算离开。
/// 离底部不到 24pt 即恢复跟随、箭头收起；显示与收起都只看这一个距离，不再混用锚点可见性。
private struct TimelineScrolling: ViewModifier {
    @Binding var following: Bool
    @Binding var atBottom: Bool
    @Binding var holding: Bool
    @Binding var aligned: Bool
    @State private var userScrolling = false

    private struct Spot: Equatable {
        var offset: CGFloat
        var distance: CGFloat
    }

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .defaultScrollAnchor(.top, for: .alignment)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                // 守着停在顶部的那一轮时，内容变长也不动；其余时候锚定底部，往上加载更早的消息才不会跳。
                .defaultScrollAnchor(holding ? .top : .bottom, for: .sizeChanges)
                .onScrollPhaseChange { _, phase in
                    userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                }
                .onScrollGeometryChange(for: Spot.self) { geometry in
                    // visibleRect 包含被输入栏、键盘遮住的区域，用它会在最后一段还压在输入栏下面时就判为到底；
                    // 这里按内容边距扣掉底部遮挡，算的是真正露出来的底边。
                    let visibleBottom = geometry.contentOffset.y + geometry.containerSize.height - geometry.contentInsets.bottom
                    return Spot(offset: geometry.contentOffset.y, distance: geometry.contentSize.height - visibleBottom)
                } action: { old, new in
                    if aligned, userScrolling, new.offset != old.offset { aligned = false }
                    let bottom = new.distance <= 24
                    if atBottom != bottom { atBottom = bottom }
                    if bottom {
                        // 回复还没长过一屏时本来就在底部；只有用户自己滚下来才算想继续跟随。
                        if holding, userScrolling, new.offset > old.offset + 0.5 { holding = false }
                        if !following && !holding { following = true }
                    } else if following, userScrolling, new.offset < old.offset - 0.5, new.distance > 40 {
                        following = false
                    }
                }
        } else {
            // iOS 17 没有分角色的滚动锚点，内容不满一屏时仍贴底。
            content.defaultScrollAnchor(.bottom)
        }
    }
}

/// iOS 17 没有滚动几何回调，退回按时间线末尾锚点是否出现判断是否在底部。
private struct BottomMarker: ViewModifier {
    @Binding var following: Bool
    @Binding var atBottom: Bool
    let holding: Bool

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
        } else {
            content
                .onAppear { atBottom = true; if !holding { following = true } }
                .onDisappear { atBottom = false; following = false }
        }
    }
}

/// 按住右边缘的短线拖动；iOS 17 没有能和滚动共存的手势接口，短线只作位置提示。
private struct RailScrubbing: ViewModifier {
    let marks: [TurnRail.Mark]
    let size: CGSize
    @Binding var finger: CGFloat?
    let onPick: (String) -> Void

    @ViewBuilder func body(content: Content) -> some View {
        // 只按系统版本分支：按轮数分支会让滚动视图在第二轮出现时重建，丢掉滚动位置。
        if #available(iOS 18.0, *) {
            content.gesture(TurnRailGesture(count: marks.count, size: size) { y in
                guard !marks.isEmpty else { return }
                let next = TurnRail.index(at: y, count: marks.count, height: size.height)
                if finger.map({ TurnRail.index(at: $0, count: marks.count, height: size.height) }) != next { Haptic.selection() }
                finger = y
            } onEnd: { y in
                finger = nil
                guard let y, !marks.isEmpty else { return }
                onPick(marks[TurnRail.index(at: y, count: marks.count, height: size.height)].id)
            })
        } else {
            content
        }
    }
}
