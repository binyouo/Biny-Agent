import SwiftUI

/// 运行中的任务：汇总电脑上已在运行和这台手机打开过的项目里正在运行的对话，随主机推送实时更新；点一行进入对话。
struct RunningSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    private var items: [RunningTask]? { app.runningTasks }

    var body: some View {
        NavigationStack {
            Group {
                if let items, !items.isEmpty {
                    List(items) { item in
                        Button {
                            dismiss()
                            app.path.append(.chat(item.route))
                        } label: {
                            SessionRow(title: item.title, subtitle: "\(item.projectName) · \(item.status)")
                        }
                        .foregroundStyle(Palette.text)
                    }
                    .listStyle(.plain)
                } else if let error {
                    ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) }
                } else if items == nil {
                    ProgressView()
                } else {
                    ContentUnavailableView("没有在运行的任务", systemImage: "checkmark.circle",
                                           description: Text("例行任务和你交给 Biny 的工作，运行时会显示在这里。"))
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
            List {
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

    var body: some View {
        NavigationStack {
            Form {
                Section("你的设备") {
                    ForEach(app.computers) { computer in
                        Button { Task { await app.switchTo(computer) } } label: {
                            HStack(spacing: 14) {
                                Image(systemName: "desktopcomputer").font(.title3).foregroundStyle(Palette.secondary).frame(width: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(computer.name).foregroundStyle(Palette.text).lineLimit(1)
                                    Text(status(of: computer)).font(.subheadline)
                                        .foregroundStyle(computer.id == app.currentId && app.phase == .connected ? Palette.blue : Palette.secondary)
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
                        LabeledContent("配对时间", value: current.pairedAt.formatted(.dateTime.year().month().day().hour().minute()))
                    }
                    Section {
                        @Bindable var app = app
                        Toggle("同网时直连电脑", isOn: $app.preferDirect)
                    } footer: {
                        Text("手机和电脑在同一网络（或同一 Tailscale 网络）时不经中继，直接连到电脑；关掉后始终经中继。两种线路都端到端加密。")
                    }
                    Section {
                        Button("忘记此设备", role: .destructive) { forgetting = true }
                    } footer: {
                        Text("忘记后需要重新扫码配对；电脑上已经提交的任务不会停止。")
                    }
                }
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
            Toggle("附带原声", isOn: $keepAudio)
            Toggle("朗读回复", isOn: $readReplies)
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
