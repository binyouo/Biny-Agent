import SwiftUI

/// 运行中的任务：汇总这台手机已打开过的项目里正在运行的对话；点一行进入对话。
struct RunningSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var items: [RunningTask]?
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text("运行中的任务").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
                HStack { Spacer(); DonePill { dismiss() } }
            }
            .padding(.horizontal, 15)
            .padding(.top, 16)
            .padding(.bottom, 8)
            if let items, !items.isEmpty {
                List(items) { item in
                    Button {
                        dismiss()
                        app.path.append(.chat(ChatRoute(projectId: item.projectId, projectName: item.projectName, sessionId: item.sessionId, title: item.title)))
                    } label: {
                        SessionRow(title: item.title, subtitle: item.waitingPermission ? "\(item.projectName) · 等你授权" : "\(item.projectName) · 运行中")
                    }
                    .styledRow()
                    .listRowBackground(Palette.background)
                }
                .styledList()
            } else {
                VStack(spacing: 0) {
                    if let error {
                        Text(error).font(.system(size: 14)).foregroundStyle(Palette.red).padding(.top, 38)
                    } else if items == nil {
                        ProgressView().padding(.top, 48)
                    } else {
                        Image(systemName: "checkmark.circle").font(.system(size: 27)).foregroundStyle(Palette.secondary).padding(.top, 38)
                        Text("没有在运行的任务").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text).padding(.top, 12)
                        Text("例行任务和你交给 Biny 的工作，运行时会显示在这里。").font(.system(size: 14)).foregroundStyle(Palette.secondary)
                            .multilineTextAlignment(.center).padding(.top, 8).padding(.horizontal, 32)
                    }
                    Spacer()
                }
                .frame(maxWidth: .infinity)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Palette.background)
        .presentationCornerRadius(40)
        .task(id: app.connectionGeneration) {
            guard app.phase == .connected else { return }
            do { items = try await app.running(); error = nil } catch { self.error = error.localizedDescription }
        }
    }
}

/// 模型选择：按服务商分组，底部搜索。在对话里选会立即切换该对话的模型；在主页选会用于下一次新建的对话。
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
        VStack(spacing: 0) {
            ZStack {
                Text("模型").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
                HStack {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.system(size: 18, weight: .medium)).foregroundStyle(Palette.text)
                            .frame(width: 42, height: 42).background(Circle().fill(Palette.raised))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")
                    Spacer()
                }
            }
            .padding(.horizontal, 15)
            .padding(.top, 16)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(groups) { group in
                        Text(group.provider).font(.system(size: 13.5)).foregroundStyle(Palette.secondary)
                            .frame(height: 30).padding(.horizontal, 16).padding(.top, 10)
                        ForEach(group.items) { choice in
                            Button { Task { await pick(choice) } } label: {
                                HStack {
                                    Text(choice.displayName).font(.system(size: 17)).foregroundStyle(Palette.text).lineLimit(1)
                                    Spacer()
                                    if choice.alias == current { Image(systemName: "checkmark").foregroundStyle(Palette.blue) }
                                }
                                .frame(height: 50)
                                .padding(.horizontal, 22)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.bottom, 90)
            }
            .overlay {
                if let error { Text(error).font(.footnote).foregroundStyle(Palette.red).padding() }
                else if choices == nil { ProgressView() }
            }
        }
        .overlay(alignment: .bottom) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 18)).foregroundStyle(Palette.secondary)
                TextField("搜索模型", text: $query).font(.system(size: 17)).foregroundStyle(Palette.text)
            }
            .padding(.horizontal, 18)
            .frame(height: 45)
            .background(Capsule().fill(Palette.raised))
            .shadow(color: .black.opacity(0.35), radius: 10, y: 6)
            .padding(.horizontal, 28)
            .padding(.bottom, 18)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Palette.modelSheet)
        .presentationCornerRadius(40)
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

/// 设置：配对过的电脑（点选切换）、当前连接信息与忘记此设备。
struct SettingsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var addSheet: ConnectSheet?
    @State private var choosingAdd = false
    @State private var forgetting = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text("设置").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
                HStack { Spacer(); DonePill { dismiss() } }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    sectionTitle("你的设备")
                    card {
                        ForEach(app.computers) { computer in
                            Button { Task { await app.switchTo(computer) } } label: {
                                HStack(spacing: 14) {
                                    Image(systemName: "desktopcomputer").font(.system(size: 20)).foregroundStyle(Palette.secondary).frame(width: 24)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(computer.name).font(.system(size: 17)).foregroundStyle(Palette.text).lineLimit(1)
                                        Text(status(of: computer)).font(.system(size: 14)).foregroundStyle(computer.id == app.currentId && app.phase == .connected ? Palette.blue : Palette.secondary)
                                    }
                                    Spacer()
                                    if computer.id == app.currentId { Image(systemName: "checkmark").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.blue) }
                                }
                                .frame(minHeight: 67)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            divider(inset: 54)
                        }
                        Button { choosingAdd = true } label: {
                            HStack(spacing: 14) {
                                Image(systemName: "plus").font(.system(size: 20)).foregroundStyle(Palette.secondary).frame(width: 24)
                                Text("添加设备").font(.system(size: 17)).foregroundStyle(Palette.text)
                                Spacer()
                            }
                            .frame(minHeight: 52)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }

                    if let current = app.current {
                        sectionTitle("连接")
                        card {
                            valueRow("中继", current.relayHost)
                            divider(inset: 0)
                            valueRow("加密", "端到端")
                            divider(inset: 0)
                            valueRow("配对时间", current.pairedAt.formatted(.dateTime.year().month().day().hour().minute()))
                            divider(inset: 0)
                            Button { forgetting = true } label: {
                                Text("忘记此设备").font(.system(size: 17)).foregroundStyle(Palette.red)
                                    .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                        Text("忘记后需要重新扫码配对；电脑上已经提交的任务不会停止。")
                            .font(.system(size: 14)).foregroundStyle(Palette.secondary).padding(.horizontal, 16).padding(.top, 10)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 40)
            }
        }
        .presentationDetents([.large])
        .presentationBackground(Palette.pageSheet)
        .presentationCornerRadius(38)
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
        case .connected: return "已连接 · 中继"
        case .connecting: return "正在连接…"
        case .disconnected: return "未连接"
        case .idle: return "未连接"
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
            .padding(.horizontal, 16).padding(.top, 22).padding(.bottom, 10)
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0) { content() }
            .padding(.horizontal, 16)
            .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Palette.card))
    }

    private func valueRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.system(size: 17)).foregroundStyle(Palette.text)
            Spacer(minLength: 16)
            Text(value).font(.system(size: 17)).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
        }
        .frame(minHeight: 52)
    }

    private func divider(inset: CGFloat) -> some View {
        Rectangle().fill(Palette.hairline).frame(height: 0.75).padding(.leading, inset)
    }
}
