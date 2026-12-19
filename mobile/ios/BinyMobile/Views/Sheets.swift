import SwiftUI

/// 运行中的任务：汇总电脑上已在运行和这台手机打开过的项目里正在运行的对话，随主机推送实时更新；点一行进入对话。
struct RunningSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    private var items: [RunningTask]? { app.runningTasks }
    /// 个人助手的后台运行和例行任务：进行中的在前，另列最近结束的三条。
    private var personalActive: [PersonalOverview.Run] { app.personalOverview?.runs.filter(\.active) ?? [] }
    private var personalRecent: [PersonalOverview.Run] { Array((app.personalOverview?.runs.filter { !$0.active } ?? []).prefix(3)) }
    /// 后台运行在隐藏会话里，运行中列表也会列出它们；已经在上面按运行显示的不再重复。
    private var visibleItems: [RunningTask]? {
        let hidden = Set(personalActive.compactMap(\.sessionId))
        return items?.filter { !hidden.contains($0.sessionId) }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let items = visibleItems, !items.isEmpty || !personalActive.isEmpty {
                    List {
                        if !personalActive.isEmpty {
                            Section("后台运行") { ForEach(personalActive) { PersonalRunRow(run: $0) } }.listRowBackground(Palette.background)
                        }
                        if !items.isEmpty {
                            Section(personalActive.isEmpty ? "" : "对话") {
                                ForEach(items) { item in
                                    Button {
                                        dismiss()
                                        app.path.append(.chat(item.route))
                                    } label: {
                                        SessionRow(title: item.title, subtitle: "\(item.projectName) · \(item.status)")
                                    }
                                    .foregroundStyle(Palette.text)
                                    .listRowBackground(Palette.background)
                                }
                            }
                        }
                        if !personalRecent.isEmpty {
                            Section("最近") { ForEach(personalRecent) { PersonalRunRow(run: $0) } }.listRowBackground(Palette.background)
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .background(Palette.background.ignoresSafeArea())
                } else if let error {
                    ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) }
                } else if items == nil {
                    ProgressView()
                } else {
                    List {
                        ContentUnavailableView("没有在运行的任务", systemImage: "checkmark.circle",
                                               description: Text("例行任务和你交给 Biny 的工作，运行时会显示在这里。"))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Palette.background)
                        if !personalRecent.isEmpty {
                            Section("最近") { ForEach(personalRecent) { PersonalRunRow(run: $0) } }.listRowBackground(Palette.background)
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .background(Palette.background.ignoresSafeArea())
                }
            }
            .navigationTitle("运行中的任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.medium, .large])
        .task(id: app.connectionGeneration) {
            guard app.phase == .connected else { return }
            do { try await app.refreshRunning(); error = nil } catch { self.error = error.localizedDescription }
            try? await app.refreshPersonal()
        }
    }
}

struct ModelSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let session: SessionModel?
    @State private var choices: [ModelChoice]?
    @State private var error: String?
    @State private var query = ""

    private var current: String? { session?.view?.modelAlias ?? app.pendingModel?.alias }
    private struct ProviderGroup: Identifiable {
        let provider: String
        let items: [ModelChoice]
        var id: String { provider }
    }

    private var groups: [ProviderGroup] {
        let text = query.trimmingCharacters(in: .whitespaces)
        let visible = (choices ?? []).filter { text.isEmpty || $0.displayName.localizedCaseInsensitiveContains(text) || $0.alias.localizedCaseInsensitiveContains(text) }
        var order: [String] = []
        var byProvider: [String: [ModelChoice]] = [:]
        for choice in visible {
            if byProvider[choice.provider] == nil { order.append(choice.provider) }
            byProvider[choice.provider, default: []].append(choice)
        }
        return order.map { ProviderGroup(provider: $0, items: byProvider[$0] ?? []) }
    }

    var body: some View {
        NavigationStack {
            GroupedForm {
                ForEach(groups) { group in
                    Section(group.provider) {
                        ForEach(group.items) { choice in
                            Button { Task { await pick(choice) } } label: {
                                HStack {
                                    Text(choice.displayName).foregroundStyle(Palette.text).lineLimit(1)
                                    Spacer()
                                    if choice.alias == current { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint) }
                                }
                                .contentShape(Rectangle())
                            }
                            .accessibilityAddTraits(choice.alias == current ? .isSelected : [])
                        }
                    }
                }
            }
            .overlay {
                if let error {
                    ContentUnavailableView { Label("无法读取模型", systemImage: "exclamationmark.triangle") } description: { Text(error) }
                } else if choices == nil {
                    ProgressView()
                } else if groups.isEmpty && !query.isEmpty {
                    ContentUnavailableView.search(text: query)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索模型")
            .navigationTitle("模型")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { SheetCloseButton() } }
        }
        .presentationDetents([.medium, .large])
        .task { await load() }
    }

    private func load() async {
        do {
            let projectId: String
            if let session { projectId = session.projectId } else { projectId = try await app.defaultProject().id }
            choices = try await app.models(projectId: projectId)
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func pick(_ choice: ModelChoice) async {
        if let session {
            await session.switchModel(to: choice)
            if session.error == nil { dismiss() } else { error = session.error }
        } else {
            app.pendingModel = choice
            dismiss()
        }
    }
}

struct SettingsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var addSheet: ConnectSheet?
    @State private var choosingAdd = false
    @State private var forgetting = false
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    var body: some View {
        NavigationStack {
            GroupedForm {
                Section("你的设备") {
                    ForEach(app.computers) { computer in
                        Button { Task { await app.switchTo(computer) } } label: {
                            HStack(spacing: 14) {
                                Image(systemName: "desktopcomputer").font(.title3).foregroundStyle(Palette.secondary).frame(width: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(computer.name).foregroundStyle(Palette.text).lineLimit(1)
                                    Text(status(of: computer)).font(.subheadline)
                                        .foregroundStyle(computer.id == app.currentId && app.phase == .connected ? Palette.accent : Palette.secondary)
                                }
                                Spacer()
                                if computer.id == app.currentId { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint) }
                            }
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(computer.id == app.currentId ? .isSelected : [])
                    }
                    Button("添加设备", systemImage: "plus") { choosingAdd = true }
                }
                if let current = app.current {
                    Section("连接") {
                        LabeledContent("线路", value: app.phase == .connected ? (app.direct ? "同一网络直连" : "经中继") : "未连接")
                        LabeledContent("中继", value: current.relayHost)
                        LabeledContent("加密", value: "端到端")
                        if let last = app.lastDisconnect {
                            VStack(alignment: .leading, spacing: 4) {
                                LabeledContent("最近断开", value: RelativeTime.text(last.at))
                                Text(last.reason).font(.footnote).foregroundStyle(Palette.secondary)
                            }
                        }
                        LabeledContent("配对时间", value: current.pairedAt.formatted(.dateTime.year().month().day().hour().minute()))
                    }
                    Section {
                        @Bindable var app = app
                        Picker("连接方式", selection: $app.preferDirect) {
                            Text("自动").tag(true)
                            Text("仅中继").tag(false)
                        }
                    } footer: {
                        Text("自动：手机和电脑在同一网络（或同一 Tailscale 网络）时直接连到电脑，其余时候经中继。两种线路都端到端加密。")
                    }
                    Section {
                        Button("忘记此设备", role: .destructive) { forgetting = true }
                    } footer: {
                        Text("忘记后需要重新扫码配对；电脑上已经提交的任务不会停止。")
                    }
                }
                if app.supports(.memory) {
                    Section {
                        NavigationLink("记忆") { MemoryView { dismiss() } }
                    } footer: {
                        Text("Biny 长期记住的事，存在电脑上。")
                    }
                }
                Section {
                    Picker("外观", selection: $appearance) { ForEach(Appearance.allCases) { Text($0.title).tag($0) } }
                }
                if app.hostPersonalPages { PersonalSettingsSection() }
                VoiceSettingsSection()
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .confirmationDialog("添加电脑", isPresented: $choosingAdd) {
            Button("扫码连接电脑") { addSheet = QRScannerView.isAvailable ? .scan : .paste }
            Button("粘贴配对链接") { addSheet = .paste }
        }
        .confirmationDialog("忘记「\(app.current?.name ?? "")」？", isPresented: $forgetting, titleVisibility: .visible) {
            Button("忘记此设备", role: .destructive) { if let current = app.current { Task { await app.forget(current) } } }
        }
        .connectSheets($addSheet)
    }

    private func status(of computer: PairedComputer) -> String {
        guard computer.id == app.currentId else { return "点按切换" }
        switch app.phase {
        case .connected: return app.direct ? "已连接 · 同一网络" : "已连接 · 中继"
        case .connecting: return "正在连接…"
        case .disconnected: return "未连接"
        case .idle: return "未连接"
        }
    }
}

/// 设置里的「个人助手」：安静时段、回执表情和主动偏好。改动立即写回电脑。
private struct PersonalSettingsSection: View {
    @Environment(AppModel.self) private var app
    @State private var preferences: [PersonalPreference]?
    @State private var draft = ""
    @State private var error: String?
    private static let receipts = ["👀", "👍", "💪"]

    var body: some View {
        Section {
            Toggle("安静时段", isOn: Binding(get: { app.personalNotices?.quietHours != nil },
                                          set: { on in update(quietHours: .some(on ? PersonalQuietHours(start: "22:00", end: "08:00") : nil)) }))
                .tint(Palette.green)
            if let quiet = app.personalNotices?.quietHours {
                DatePicker("从", selection: clock(quiet.start) { update(quietHours: .some(PersonalQuietHours(start: $0, end: quiet.end))) }, displayedComponents: .hourAndMinute)
                DatePicker("到", selection: clock(quiet.end) { update(quietHours: .some(PersonalQuietHours(start: quiet.start, end: $0))) }, displayedComponents: .hourAndMinute)
            }
            Picker("回执表情", selection: Binding(get: { app.personalNotices?.receiptEmoji ?? "" },
                                               set: { value in update(receiptEmoji: .some(value.isEmpty ? nil : value)) })) {
                ForEach(Self.receipts, id: \.self) { Text($0).tag($0) }
                Text("不加").tag("")
            }
        } header: {
            Text("个人助手")
        } footer: {
            Text("安静时段里后台结果照常记下，手机和电脑都不弹通知。回执表情是 Biny 开始动手做你交代的事时挂在你消息上的那个。")
        }
        Section {
            ForEach(preferences ?? []) { item in
                Text(item.text)
                    .swipeActions { Button("删除", role: .destructive) { change { try await app.personalPreferences(remove: item.id) } } }
            }
            HStack {
                TextField("添加偏好", text: $draft).submitLabel(.done).onSubmit(add)
                if !draft.trimmingCharacters(in: .whitespaces).isEmpty { Button("添加", action: add) }
            }
            if let error { Text(error).font(.footnote).foregroundStyle(Palette.red) }
        } header: {
            Text("主动偏好")
        } footer: {
            Text("在对话里说「以后别提醒我…」也会记到这里。")
        }
        .task(id: app.connectionGeneration) { change { try await app.personalPreferences() } }
    }

    private func add() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        change { try await app.personalPreferences(add: text) }
    }

    private func change(_ work: @escaping () async throws -> [PersonalPreference]) {
        Task {
            do { preferences = try await work(); error = nil } catch { self.error = error.localizedDescription }
        }
    }

    private func update(quietHours: PersonalQuietHours?? = nil, receiptEmoji: String?? = nil) {
        Task {
            do { try await app.updatePersonalNotices(quietHours: quietHours, receiptEmoji: receiptEmoji); error = nil }
            catch { self.error = error.localizedDescription }
        }
    }

    /// 「22:00」这样的时钟与 DatePicker 的日期互转；只取时和分。
    private func clock(_ value: String, set: @escaping (String) -> Void) -> Binding<Date> {
        Binding(get: {
            let parts = value.split(separator: ":").compactMap { Int($0) }
            return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.last ?? 0, second: 0, of: .now) ?? .now
        }, set: { date in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            set(String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0))
        })
    }
}

/// 设置里的「语音」：按住说话的识别方式、离线模型、附带原声与朗读回复。
private struct VoiceSettingsSection: View {
    @AppStorage(DictationEngine.key) private var engine = DictationEngine.system.rawValue
    @AppStorage(VoiceSettings.keepAudioKey) private var keepAudio = false
    @AppStorage(VoiceSettings.readRepliesKey) private var readReplies = false
    private let models = SpeechModelStore.shared

    var body: some View {
        Section {
            Picker("识别方式", selection: $engine) {
                ForEach(DictationEngine.allCases) { Text($0.title).tag($0.rawValue) }
            }
            if engine == DictationEngine.offline.rawValue { modelRow }
            Toggle("附带原声", isOn: $keepAudio).tint(Palette.green)
            Toggle("朗读回复", isOn: $readReplies).tint(Palette.green)
        } header: {
            Text("语音")
        } footer: {
            Text(footer)
        }
    }

    @ViewBuilder private var modelRow: some View {
        switch models.state {
        case .ready:
            LabeledContent("离线模型", value: "已下载")
                .swipeActions { Button("删除", role: .destructive) { models.remove() } }
        case .downloading(let progress):
            HStack {
                ProgressView(value: progress)
                Text(progress.formatted(.percent.precision(.fractionLength(0)))).font(.footnote).monospacedDigit().foregroundStyle(Palette.secondary)
                Button("取消") { models.cancel() }.font(.footnote)
            }
        case .missing, .failed:
            Button("下载离线模型（\(ByteCountFormatter.string(fromByteCount: SpeechModelStore.downloadBytes, countStyle: .file))）") { models.download() }
            if case .failed(let message) = models.state { Text(message).font(.footnote).foregroundStyle(Palette.red) }
        }
    }

    private var footer: String {
        let mode: String
        switch DictationEngine(rawValue: engine) ?? .system {
        case .system: mode = "系统识别可能经 Apple 服务器处理语音。"
        case .onDevice: mode = "仅本机识别不上传语音，需要系统已准备好中文识别。"
        case .offline: mode = "离线模型支持中英日韩粤，录音只在手机上识别；模型从 Hugging Face 下载，不通时自动换镜像。"
        }
        return "\(mode)附带原声会把录音作为语音附件随消息发给电脑；朗读回复在你正在看的对话结束一轮时读出回复。"
    }
}
