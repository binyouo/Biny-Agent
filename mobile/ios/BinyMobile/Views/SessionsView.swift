import SwiftUI

/// 会话列表：「最近」与「置顶」跨项目读取，「项目」进入单个项目的会话页。
/// 顶部标题点开切换电脑，底部搜索只过滤已经读到的会话标题。
struct SessionsView: View {
    enum Tab: String, CaseIterable, Identifiable {
        case recent = "最近", projects = "项目", pinned = "置顶"
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var app
    @State private var tab = Tab.recent
    @State private var sessions: [RemoteSession]?
    @State private var projects: [RemoteProject]?
    @State private var error: String?
    @State private var query = ""
    @State private var deleting: RemoteSession?
    @State private var showSettings = false
    @State private var addSheet: ConnectSheet?
    @State private var creating = false
    @State private var showComputer = false

    private var filtered: [RemoteSession] {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return sessions ?? [] }
        return (sessions ?? []).filter { $0.title.localizedCaseInsensitiveContains(text) || $0.projectName.localizedCaseInsensitiveContains(text) }
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            tabs.padding(.horizontal, 16).padding(.top, 13).padding(.bottom, 4)
            content.overlay(alignment: .top) { ConnectionPill().padding(.top, 10) }
        }
        .background(Palette.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        .toolbar(.hidden, for: .navigationBar)
        .task(id: "\(app.connectionGeneration)-\(tab.rawValue)") { await load() }
        .sheet(isPresented: $showSettings) { SettingsSheet() }
        .sheet(isPresented: $showComputer) { ComputerPanel(target: .agent, session: nil, app: app) }
        .connectSheets($addSheet)
        .confirmationDialog("删除这个对话？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { session in
            Button("删除", role: .destructive) { Task { await remove(session) } }
        } message: { session in
            Text("「\(session.title)」会从电脑上永久删除，无法恢复。")
        }
    }

    private var topBar: some View {
        ZStack {
            HStack(spacing: 12) {
                RoundButton(systemImage: "chevron.left", label: "返回主页") { app.path.removeLast() }
                RoundButton(systemImage: "gearshape", label: "设置") { showSettings = true }
                Spacer()
                RoundButton(systemImage: "desktopcomputer", label: "电脑画面") { showComputer = true }
                    .disabled(app.phase != .connected)
                // 记忆在下一阶段接入，先保留位置。
                RoundButton(systemImage: "brain.head.profile", label: "记忆") {}.disabled(true).opacity(0.45)
            }
            DeviceMenu(addSheet: $addSheet)
        }
        .padding(.horizontal, 16)
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(Tab.allCases) { item in
                Button { tab = item } label: {
                    Text(item.rawValue)
                        .font(.system(size: 15, weight: tab == item ? .medium : .regular))
                        .foregroundStyle(Palette.text)
                        .frame(maxWidth: .infinity, minHeight: 28)
                        .background(Capsule().fill(tab == item ? Palette.listSegmentOn : .clear))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(Capsule().fill(Palette.listSegmentTrack))
    }

    @ViewBuilder private var content: some View {
        if tab == .projects {
            List(projects ?? []) { project in
                Button { app.path.append(.project(project)) } label: {
                    SessionRow(title: project.name, subtitle: project.path)
                }
                .styledRow()
            }
            .styledList()
            .overlay { status(empty: projects?.isEmpty == true, emptyText: "电脑上还没有项目", loading: projects == nil) }
            .refreshable { await load() }
        } else {
            List(filtered) { session in
                Button { open(session) } label: {
                    SessionRow(title: session.title, subtitle: "\(session.projectName) · \(RelativeTime.text(session.updatedAt))")
                }
                .styledRow()
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button { deleting = session } label: { Label("删除", systemImage: "trash.fill") }.tint(Palette.blue)
                    Button { Task { await togglePin(session) } } label: {
                        Label(session.pinned ? "取消置顶" : "置顶", systemImage: session.pinned ? "pin.slash.fill" : "pin.fill")
                    }
                    .tint(Palette.purple)
                }
            }
            .styledList()
            .overlay { status(empty: sessions?.isEmpty == true, emptyText: tab == .pinned ? "还没有置顶的对话" : "还没有对话", loading: sessions == nil) }
            .refreshable { await load() }
        }
    }

    @ViewBuilder private func status(empty: Bool, emptyText: String, loading: Bool) -> some View {
        if let error {
            ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: {
                Button("重试") { Task { await load() } }
            }
        } else if loading && app.phase == .connected {
            ProgressView()
        } else if empty {
            Text(emptyText).font(.system(size: 15)).foregroundStyle(Palette.secondary)
        }
    }

    private var bottomBar: some View {
        HStack(spacing: 13) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 18)).foregroundStyle(Palette.secondary)
                TextField("搜索", text: $query).font(.system(size: 17)).foregroundStyle(Palette.text)
            }
            .padding(.horizontal, 18)
            .frame(height: 46)
            .background(Capsule().fill(Palette.control.opacity(0.92)))
            .overlay(Capsule().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
            .shadow(color: .black.opacity(0.4), radius: 12, y: 8)
            RoundButton(systemImage: "square.and.pencil", label: "新建对话", size: 48) { Task { await create() } }
                .disabled(creating || app.phase != .connected)
        }
        .padding(.horizontal, 28)
        .padding(.bottom, 8)
    }

    private func load() async {
        guard app.phase == .connected else { return }
        do {
            switch tab {
            case .projects: projects = try await app.request(["method": "projects"], as: ProjectList.self).items
            case .recent: sessions = try await app.recent(pinned: false)
            case .pinned: sessions = try await app.recent(pinned: true)
            }
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func open(_ session: RemoteSession) {
        app.path.append(.chat(ChatRoute(projectId: session.projectId, projectName: session.projectName, sessionId: session.id, title: session.title)))
    }

    private func togglePin(_ session: RemoteSession) async {
        do { try await app.setPinned(session, !session.pinned); await load() }
        catch { self.error = error.localizedDescription }
    }

    private func remove(_ session: RemoteSession) async {
        do { try await app.delete(session); sessions?.removeAll { $0.id == session.id } }
        catch { self.error = error.localizedDescription }
    }

    private func create() async {
        creating = true
        defer { creating = false }
        do { app.path.append(.chat(try await app.newConversation())) }
        catch { self.error = error.localizedDescription }
    }
}

/// 单个项目的会话页，按更新时间分页读取。
struct ProjectSessionsView: View {
    @Environment(AppModel.self) private var app
    let project: RemoteProject
    @State private var sessions: [RemoteSession]?
    @State private var cursor: String?
    @State private var error: String?
    @State private var creating = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                HStack {
                    RoundButton(systemImage: "chevron.left", label: "返回") { app.path.removeLast() }
                    Spacer()
                    RoundButton(systemImage: "square.and.pencil", label: "在这个项目里新建对话") { Task { await create() } }
                        .disabled(creating || app.phase != .connected)
                }
                Text(project.name).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).padding(.horizontal, 64)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            List {
                ForEach(sessions ?? []) { session in
                    Button {
                        app.path.append(.chat(ChatRoute(projectId: project.id, projectName: project.name, sessionId: session.id, title: session.title)))
                    } label: {
                        SessionRow(title: session.title, subtitle: RelativeTime.text(session.updatedAt))
                    }
                    .styledRow()
                }
                if let cursor {
                    Button("加载更多") { Task { await load(after: cursor) } }.styledRow().foregroundStyle(Palette.blue)
                }
            }
            .styledList()
            .overlay {
                if let error, sessions == nil {
                    ContentUnavailableView { Label("无法读取会话", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: {
                        Button("重试") { Task { await load(after: nil) } }
                    }
                } else if sessions == nil && app.phase == .connected {
                    ProgressView()
                } else if sessions?.isEmpty == true {
                    Text("这个项目还没有对话").font(.system(size: 15)).foregroundStyle(Palette.secondary)
                }
            }
            .refreshable { await load(after: nil) }
            .overlay(alignment: .top) { ConnectionPill().padding(.top, 10) }
        }
        .background(Palette.background.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .task(id: app.connectionGeneration) { await load(after: nil) }
    }

    private func load(after next: String?) async {
        guard app.phase == .connected else { return }
        var body: [String: Any] = ["method": "sessions", "projectId": project.id]
        if let next { body["cursor"] = next }
        do {
            let page = try await app.request(body, as: SessionPage.self)
            let previous = next == nil ? [] : sessions ?? []
            let known = Set(previous.map(\.id))
            sessions = previous + page.items.filter { !known.contains($0.id) }
            cursor = page.nextCursor
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func create() async {
        creating = true
        defer { creating = false }
        do { app.path.append(.chat(try await app.newConversation(in: project))) }
        catch { self.error = error.localizedDescription }
    }
}

/// 顶部「对话 ⌄」：列出配对过的电脑，点选切换，或添加新电脑。
struct DeviceMenu: View {
    @Environment(AppModel.self) private var app
    @Binding var addSheet: ConnectSheet?

    var body: some View {
        Menu {
            ForEach(app.computers) { computer in
                Button { Task { await app.switchTo(computer) } } label: {
                    if computer.id == app.currentId { Label(computer.name, systemImage: "checkmark") } else { Text(computer.name) }
                }
            }
            Divider()
            Button("扫码添加电脑", systemImage: "qrcode.viewfinder") { addSheet = QRScannerView.isAvailable ? .scan : .paste }
            Button("粘贴配对链接", systemImage: "link") { addSheet = .paste }
        } label: {
            HStack(spacing: 6) {
                Text("对话").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
                Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.secondary)
                Image(systemName: app.phase == .connected ? "wifi" : "wifi.slash").font(.system(size: 14)).foregroundStyle(Palette.secondary).padding(.leading, 6)
            }
            .frame(height: 44)
        }
        .accessibilityLabel("切换电脑")
    }
}

struct SessionRow: View {
    let title: String
    let subtitle: String

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(.system(size: 17)).foregroundStyle(Palette.text).lineLimit(1)
                Text(subtitle).font(.system(size: 15)).foregroundStyle(Palette.secondary).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.tertiary)
        }
        .frame(minHeight: 50)
        .contentShape(Rectangle())
    }
}

extension View {
    func styledRow() -> some View {
        buttonStyle(.plain)
            .listRowBackground(Palette.background)
            .listRowSeparatorTint(Palette.hairline)
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
    }

    func styledList() -> some View {
        listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Palette.background)
    }
}
