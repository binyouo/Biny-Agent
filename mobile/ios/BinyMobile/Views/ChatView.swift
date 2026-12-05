import SwiftUI

struct ChatView: View {
    @Environment(AppModel.self) private var app
    @State private var model: SessionModel
    @State private var showModels = false
    @State private var showComputer = false
    @State private var modelsFromComposer = false
    @State private var computerFromBar = false
    @Namespace private var sheetZoom

    init(route: ChatRoute, app: AppModel) {
        _model = State(initialValue: SessionModel(route: route, app: app))
    }

    private var running: Bool { model.runningRunId != nil }
    private var operatingComputer: Bool {
        guard let last = model.turns?.last, last.isRunning else { return false }
        return last.tools.contains { $0.tool.hasPrefix("Computer") }
    }
    private var subtitle: String {
        [model.route.projectName, model.view?.model].compactMap { $0 }.joined(separator: " · ")
    }
    private var title: String {
        guard model.route.title == "新对话", let first = model.turns?.first?.user, !first.isEmpty else { return model.route.title }
        return first
    }

    var body: some View {
        SessionTimeline(model: model, topInset: 8)
        .overlay(alignment: .top) { ConnectionPill().padding(.top, 8) }
        .bottomBar {
            VStack(spacing: 6) {
                if let error = model.error, app.phase == .connected {
                    HStack {
                        Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(Palette.red)
                        Spacer()
                        Button("刷新") { model.error = nil; Task { try? await model.refresh() } }.font(.footnote).foregroundStyle(Palette.blue)
                    }
                    .padding(.horizontal, 24)
                }
                AttentionBanner(excluding: model.sessionId)
                if let queued = model.view?.queued, !queued.isEmpty { QueuedMessagesView(items: queued) }
                if !model.unconfirmed.isEmpty { UnconfirmedSendsView(model: model) }
                if operatingComputer {
                    Button { computerFromBar = true; showComputer = true } label: {
                        HStack(spacing: 10) {
                            Circle().fill(Palette.purple).frame(width: 8, height: 8)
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
                              onSend: { await model.send($0, includeAttachments: true) }, onModel: { modelsFromComposer = true; showModels = true },
                              onStop: { Task { await model.cancel() } })
            }
            .animation(.liquid, value: operatingComputer)
            .animation(.liquid, value: model.view?.queued)
            .animation(.liquid, value: model.unconfirmed)
            .animation(.liquid, value: model.error)
        }
        .background(Palette.background.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(title).font(.headline).foregroundStyle(Palette.text).lineLimit(1)
                    Text(subtitle).font(.caption).foregroundStyle(Palette.secondary).lineLimit(1)
                }
                .accessibilityElement(children: .combine)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu("更多", systemImage: "ellipsis") {
                    Button("切换模型", systemImage: "sparkle") { modelsFromComposer = false; showModels = true }
                    Button("看电脑画面", systemImage: "desktopcomputer") { computerFromBar = false; showComputer = true }
                        .disabled(app.phase != .connected)
                }
            }
        }
        .task { await model.load() }
        .onDisappear { model.detach() }
        .sheet(isPresented: $showModels) { ModelSheet(session: model).sheetZoom("model", in: sheetZoom, enabled: modelsFromComposer) }
        .sheet(isPresented: $showComputer) {
            ComputerPanel(target: .agent, session: model, app: app).sheetZoom("computer", in: sheetZoom, enabled: computerFromBar)
        }
    }
}

struct SessionTimeline: View {
    let model: SessionModel
    let topInset: CGFloat
    @State private var following = true
    @State private var loaded = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    if model.hasEarlier { earlierRow }
                    ForEach(model.turns ?? []) { turn in
                        TurnView(turn: turn, model: model)
                            .transition(.messageAppear)
                    }
                    Color.clear.frame(height: 1).id("bottom")
                        .modifier(BottomMarker(following: $following))
                }
                .padding(.horizontal, 16)
                .padding(.top, topInset)
                .padding(.bottom, 12)
                .readableWidth()
                .animation(loaded ? .easeOut(duration: 0.3) : nil, value: model.turns?.last?.id)
            }
            .opacity(loaded ? 1 : 0)
            .onAppear { if model.turns != nil { loaded = true } }
            .onChange(of: model.turns == nil) { _, missing in
                guard !missing, !loaded else { return }
                if let landing = model.unseenReplyTurnId {
                    following = false
                    DispatchQueue.main.async { proxy.scrollTo(landing, anchor: .top) }
                }
                withAnimation(.easeOut(duration: 0.25)) { loaded = true }
            }
            .scrollDismissesKeyboard(.interactively)
            .modifier(TimelineScrolling(following: $following))
            .onChange(of: model.turns?.last) { _, _ in
                if following { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) } }
            }
            .onChange(of: model.sentCount) { _, _ in
                following = true
                withAnimation(.liquid) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if !following {
                        Button {
                            following = true
                            withAnimation(.liquid) { proxy.scrollTo("bottom", anchor: .bottom) }
                        } label: {
                            Image(systemName: "arrow.down").font(.headline).foregroundStyle(Palette.text)
                                .frame(width: 42, height: 42)
                        }
                        .buttonStyle(GlassButtonStyle(shape: Circle()))
                        .padding(.trailing, 16)
                        .padding(.bottom, 12)
                        .accessibilityLabel("回到底部")
                        .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.liquid, value: following)
            }
            .sensoryFeedback(.impact(weight: .light), trigger: following) { old, new in !old && new }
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
    var earlierRow: some View {
        Button { Task { await model.loadEarlier() } } label: {
            ZStack {
                if model.loadingEarlier { ProgressView().controlSize(.small) } else { Text("更早的消息").font(.footnote).foregroundStyle(Palette.secondary) }
            }
            .frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.plain)
        .disabled(model.loadingEarlier)
        .onAppear { if loaded && !following { Task { await model.loadEarlier() } } }
    }
}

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
                            .foregroundStyle(Palette.amber)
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

struct UnconfirmedSendsView: View {
    let model: SessionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.unconfirmed) { item in
                HStack(spacing: 8) {
                    if item.state == .checking {
                        ProgressView().controlSize(.mini).tint(Palette.secondary)
                    } else {
                        Image(systemName: "exclamationmark.circle").font(.footnote).foregroundStyle(Palette.amber)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.text.isEmpty ? "\(item.attachments.count) 个附件" : item.text).font(.subheadline).foregroundStyle(Palette.text).lineLimit(1)
                        Text(item.state == .checking ? "正在确认是否送达" : "没有发出去").font(.caption).foregroundStyle(Palette.secondary)
                    }
                    Spacer(minLength: 4)
                    if item.state == .notSent {
                        if item.attachments.isEmpty {
                            Button("编辑") { model.edit(item) }
                                .font(.subheadline)
                                .foregroundStyle(Palette.secondary)
                        }
                        Button("重发") { Task { await model.resend(item) } }
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Palette.blue)
                            .disabled(model.busy)
                        Button { model.discard(item) } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Palette.tertiary).frame(width: 28, height: 28)
                        }
                        .accessibilityLabel("移除这条消息")
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glassSurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 16)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

struct QueuedMessagesView: View {
    let items: [QueuedMessage]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(items) { item in
                HStack(spacing: 8) {
                    Image(systemName: "clock").font(.caption).foregroundStyle(Palette.tertiary)
                    Text(item.content).font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(1)
                    Spacer(minLength: 0)
                    Text("排队中").font(.caption).foregroundStyle(Palette.tertiary)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glassSurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 16)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .accessibilityElement(children: .combine)
    }
}

private struct TimelineScrolling: ViewModifier {
    @Binding var following: Bool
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
                .defaultScrollAnchor(.bottom, for: .sizeChanges)
                .onScrollPhaseChange { _, phase in
                    userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                }
                .onScrollGeometryChange(for: Spot.self) { geometry in
                    let visibleBottom = geometry.contentOffset.y + geometry.containerSize.height - geometry.contentInsets.bottom
                    return Spot(offset: geometry.contentOffset.y, distance: geometry.contentSize.height - visibleBottom)
                } action: { old, new in
                    if new.distance <= 24 {
                        if !following { following = true }
                    } else if following, userScrolling, new.offset < old.offset - 0.5, new.distance > 40 {
                        following = false
                    }
                }
        } else {
            content.defaultScrollAnchor(.bottom)
        }
    }
}

private struct BottomMarker: ViewModifier {
    @Binding var following: Bool

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
        } else {
            content
                .onAppear { following = true }
                .onDisappear { following = false }
        }
    }
}
