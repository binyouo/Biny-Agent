import SwiftUI

/// 会话列表：「最近」与「置顶」跨项目读取；「项目」把每个项目显示成文件夹，就地展开它的会话。
/// 用系统导航栏：标题菜单切换或添加电脑。搜索和新建放在底部，单手够得到；搜索在电脑上查全部对话的标题和消息，旧版电脑只过滤已经读到的标题和项目名。
struct SessionsView: View {
    enum Tab: String, CaseIterable, Identifiable {
        case recent = "最近", projects = "项目", pinned = "置顶"
        var id: String { rawValue }
    }

    /// 一个项目已读到的会话分页；第一次展开文件夹时才读取。
    struct Folder {
        var items: [RemoteSession] = []
        var cursor: String?
        var loaded = false
        var loading = false
        var error: String?
    }

    @Environment(AppModel.self) private var app
    let chatZoom: Namespace.ID
    /// 分段控件的选中项；`tab` 落后一拍跟上，决定显示哪一页。
    @State private var picked = Tab.recent
    @State private var tab = Tab.recent
    /// 「最近」「置顶」各自缓存，切换时先显示上次读到的内容，再在后台重读。
    @State private var lists: [Tab: [RemoteSession]] = [:]
    @State private var projects: [RemoteProject]?
    @State private var expanded: Set<String> = []
    @State private var folders: [String: Folder] = [:]
    @State private var error: String?
    @State private var query = ""
    @FocusState private var searching: Bool
    @State private var deleting: RemoteSession?
    @State private var renaming: RemoteSession?
    @State private var newName = ""
    /// 刚归档的一条，几秒内可以撤销。
    @State private var archivedJustNow: RemoteSession?
    @State private var showArchived = false
    @State private var results: SearchResults?
    @State private var searchFailure: String?
    @State private var showSettings = false
    @State private var addSheet: ConnectSheet?
    @State private var creating = false
    @State private var showComputer = false
    /// 各对话上次看过的时间；回到列表时重读，标出之后有更新的对话。
    @State private var readAt: [String: Date] = [:]
    @State private var readSince = Date.distantFuture

    private var sessions: [RemoteSession]? { lists[tab] }

    private var search: String { query.trimmingCharacters(in: .whitespaces) }
    private var searchHint: String { app.supports(.search) ? "搜索对话和消息" : "搜索对话和项目" }
    private var searchesComputer: Bool { !search.isEmpty && app.supports(.search) }

    private var filtered: [RemoteSession] {
        guard !search.isEmpty else { return sessions ?? [] }
        return (sessions ?? []).filter { $0.title.localizedCaseInsensitiveContains(search) || $0.projectName.localizedCaseInsensitiveContains(search) }
    }

    /// 项目名命中时整个文件夹照常显示；否则只留标题命中的会话，没有命中的文件夹隐藏。
    private func visibleSessions(in project: RemoteProject) -> [RemoteSession] {
        let items = folders[project.id]?.items ?? []
        guard !search.isEmpty, !project.name.localizedCaseInsensitiveContains(search) else { return items }
        return items.filter { $0.title.localizedCaseInsensitiveContains(search) }
    }

    private var visibleProjects: [RemoteProject] {
        guard !search.isEmpty else { return projects ?? [] }
        return (projects ?? []).filter { $0.name.localizedCaseInsensitiveContains(search) || !visibleSessions(in: $0).isEmpty }
    }

    var body: some View {
        content
            .scrollContentBackground(.hidden)
            .background(Palette.background.ignoresSafeArea())
            .topBar {
                Picker("分类", selection: $picked) {
                    ForEach(Tab.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
            }
            // 分段控件在松手那一刻自己播放滑块动画；同一次更新里整页换列表会占满主线程，把这段动画吞掉。
            // 所以先让控件更新，下一轮再换内容。
            .onChange(of: picked) { _, value in
                DispatchQueue.main.async { tab = value }
            }
            .overlay(alignment: .top) { ConnectionPill().padding(.top, 48) }
            .scrollDismissesKeyboard(.interactively)
            .bottomBar {
                VStack(spacing: 8) {
                    if let session = archivedJustNow { undoBar(session) }
                    AttentionBanner(excluding: nil)
                    searchBar
                }
                .padding(.bottom, 8)
                .animation(.liquid, value: archivedJustNow)
            }
            .navigationTitle(app.current?.name ?? "对话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarTitleMenu {
                DeviceMenuItems(addSheet: $addSheet)
                if app.supports(.sessionMeta) { Button("已归档的对话", systemImage: "archivebox") { showArchived = true } }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("设置", systemImage: "gearshape") { showSettings = true }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("电脑画面", systemImage: "desktopcomputer") { showComputer = true }
                        .disabled(app.phase != .connected)
                }
            }
            .task(id: "\(app.connectionGeneration)-\(tab.rawValue)") { await load() }
            .task(id: "\(app.connectionGeneration)-\(search)") { await searchComputer() }
            .task(id: archivedJustNow) {
                guard archivedJustNow != nil, (try? await Task.sleep(for: .seconds(5))) != nil else { return }
                archivedJustNow = nil
            }
            .onAppear {
                guard let id = app.currentId else { return }
                readAt = LocalState.readAt(computerId: id)
                readSince = LocalState.readSince(computerId: id)
            }
            .sheet(isPresented: $showSettings) { SettingsSheet() }
            .sheet(isPresented: $showComputer) { ComputerPanel(target: .agent, session: nil, app: app) }
            .sheet(isPresented: $showArchived, onDismiss: { Task { await load() } }) { ArchivedSheet() }
            .connectSheets($addSheet)
            .alert("重命名", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { session in
                TextField("对话名称", text: $newName)
                Button("取消", role: .cancel) {}
                Button("保存") { Task { await rename(session) } }.disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .confirmationDialog("删除这个对话？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { session in
                Button("删除", role: .destructive) { Task { await remove(session) } }
            } message: { session in
                Text("「\(session.title)」会从电脑上永久删除，无法恢复。")
            }
    }

    @ViewBuilder private var content: some View {
        if searchesComputer {
            searchResults
        } else if tab == .projects {
            List {
                ForEach(visibleProjects) { project in
                    DisclosureGroup(isExpanded: expansion(of: project)) {
                        folderContents(project)
                    } label: {
                        folderLabel(project)
                    }
                    .listRowBackground(Palette.background)
                }
            }
            .listStyle(.plain)
            .overlay { status(empty: projects?.isEmpty == true, emptyText: "电脑上还没有项目", loading: projects == nil) }
            .refreshable { await load() }
            .sensoryFeedback(.selection, trigger: expanded)
        } else {
            let fresh = tab == .recent ? filtered.filter(unread) : []
            List {
                if fresh.isEmpty {
                    rows(filtered)
                } else {
                    Section { rows(fresh) } header: { sectionTitle("新回复", count: fresh.count) }
                    let rest = filtered.filter { !unread($0) }
                    if !rest.isEmpty { Section { rows(rest) } header: { sectionTitle("更早") } }
                }
            }
            .listStyle(.plain)
            .overlay { status(empty: sessions?.isEmpty == true, emptyText: tab == .pinned ? "还没有置顶的对话" : "还没有对话", loading: sessions == nil) }
            .refreshable { await load() }
        }
    }

    private var searchResults: some View {
        List {
            if let results {
                if !results.sessions.isEmpty { Section { rows(results.sessions) } header: { sectionTitle("对话") } }
                if !results.messages.isEmpty {
                    Section {
                        ForEach(results.messages, id: \.self) { match in
                            Button { searching = false; app.open(match, query: search) } label: { MatchRow(match: match, query: search) }
                                .listRowBackground(Palette.background)
                        }
                    } header: { sectionTitle("消息") }
                }
            }
        }
        .listStyle(.plain)
        .overlay {
            if let searchFailure, app.phase == .connected {
                ContentUnavailableView { Label("没能搜索", systemImage: "exclamationmark.triangle") } description: { Text(searchFailure) } actions: {
                    Button("重试") { Task { await searchComputer() } }
                }
            } else if let results {
                if results.sessions.isEmpty && results.messages.isEmpty { ContentUnavailableView.search(text: search) }
            } else if app.phase == .connected {
                ProgressView()
            }
        }
    }

    private func undoBar(_ session: RemoteSession) -> some View {
        HStack(spacing: 8) {
            Text("已归档「\(session.title)」").font(.subheadline).foregroundStyle(Palette.text).lineLimit(1)
            Spacer(minLength: 4)
            Button { archivedJustNow = nil; Task { await unarchive(session) } } label: { Text("撤销").tapTarget() }
                .font(.subheadline.weight(.medium)).foregroundStyle(Palette.accent)
        }
        .buttonStyle(PressButtonStyle())
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .glassSurface(Capsule())
        .padding(.horizontal, 16)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    private func rows(_ items: [RemoteSession]) -> some View {
        ForEach(items) { session in
            sessionRow(session, subtitle: "\(session.projectName) · \(RelativeTime.text(session.updatedAt))")
        }
    }

    private func sectionTitle(_ title: String, count: Int? = nil) -> some View {
        HStack(spacing: 6) {
            Text(title).foregroundStyle(Palette.secondary)
            if let count { Text("\(count)").foregroundStyle(Palette.accent) }
        }
        .font(.footnote.weight(.semibold))
        .textCase(nil)
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Palette.secondary)
                TextField(searchHint, text: $query, prompt: Text(searchHint).foregroundStyle(Palette.tertiary))
                    .focused($searching)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .foregroundStyle(Palette.text)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .contentShape(Capsule())
            .onTapGesture { searching = true }
            .glassSurface(Capsule())
            if searching || !query.isEmpty {
                Button { query = ""; searching = false } label: {
                    Image(systemName: "xmark").font(.headline).foregroundStyle(Palette.text).frame(width: 48, height: 48)
                }
                .buttonStyle(GlassButtonStyle(shape: Circle()))
                .accessibilityLabel("结束搜索")
                .transition(.opacity)
            } else {
                let ready = !creating && app.phase == .connected
                Button { Task { await create(in: nil) } } label: {
                    Image(systemName: "square.and.pencil").font(.headline).foregroundStyle(ready ? Palette.text : Palette.tertiary).frame(width: 48, height: 48)
                }
                .buttonStyle(GlassButtonStyle(shape: Circle()))
                .disabled(!ready)
                .accessibilityLabel("新建对话")
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 16)
        .animation(.quick, value: searching || !query.isEmpty)
    }

    /// 会话行：轻点进入；右滑标为已读或置顶，左滑归档，长按还可以重命名和永久删除（需确认）。旧版电脑不支持归档，左滑仍是删除。
    private func sessionRow(_ session: RemoteSession, subtitle: String) -> some View {
        NavigationLink(value: Route.chat(route(for: session))) {
            SessionRow(title: session.title, subtitle: subtitle, unread: unread(session))
        }
        .chatZoomSource(session.id, in: chatZoom)
        .listRowBackground(Palette.background)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if app.supports(.sessionMeta) {
                Button { Task { await archive(session) } } label: { Label("归档", systemImage: "archivebox") }.tint(Palette.indigo)
            } else {
                // 不用 destructive 角色：它会先把行划走，而删除还要等确认。
                Button { Haptic.impact(.medium); deleting = session } label: { Label("删除", systemImage: "trash") }.tint(Palette.destructive)
            }
        }
        .swipeActions(edge: .leading) {
            if unread(session) {
                Button { markRead(session) } label: { Label("已读", systemImage: "checkmark.message") }.tint(Palette.tertiary)
            }
            Button { Task { await togglePin(session) } } label: {
                Label(session.pinned ? "取消置顶" : "置顶", systemImage: session.pinned ? "pin.slash" : "pin")
            }
            .tint(Palette.orange)
        }
        .contextMenu {
            if unread(session) {
                Button { markRead(session) } label: { Label("标为已读", systemImage: "checkmark.message") }
            }
            Button { Task { await togglePin(session) } } label: {
                Label(session.pinned ? "取消置顶" : "置顶", systemImage: session.pinned ? "pin.slash" : "pin")
            }
            if app.supports(.sessionMeta) {
                Button { newName = session.title; renaming = session } label: { Label("重命名", systemImage: "pencil") }
                Button { Task { await archive(session) } } label: { Label("归档", systemImage: "archivebox") }
            }
            Button(role: .destructive) { deleting = session } label: { Label("永久删除", systemImage: "trash") }
        }
    }

    /// 上次看过之后电脑上又有更新；从没打开过的对话以第一次在这台手机上使用这台电脑的时间为准。在电脑上看过的也算看过。
    private func unread(_ session: RemoteSession) -> Bool {
        guard session.unread != false, let updated = RelativeTime.date(session.updatedAt) else { return false }
        return updated > (readAt[session.id] ?? readSince)
    }

    /// 电脑的时钟可能比手机快，所以至少记到这条对话的更新时间。
    private func markRead(_ session: RemoteSession) {
        guard let id = app.currentId else { return }
        Haptic.selection()
        LocalState.markRead(computerId: id, sessionId: session.id, at: max(.now, RelativeTime.date(session.updatedAt) ?? .now))
        withAnimation(.liquid) { readAt = LocalState.readAt(computerId: id) }
        app.syncRead(projectId: session.projectId, sessionId: session.id)
    }

    private func expansion(of project: RemoteProject) -> Binding<Bool> {
        Binding(get: { expanded.contains(project.id) }, set: { open in
            guard open != expanded.contains(project.id) else { return }
            withAnimation(.liquid) {
                if open { expanded.insert(project.id) } else { expanded.remove(project.id) }
            }
            if open { Task { await loadFolder(project.id, after: nil) } }
        })
    }

    /// 文件夹行只显示项目名，不显示路径；展开与收起交给系统的展开箭头。
    private func folderLabel(_ project: RemoteProject) -> some View {
        let open = expanded.contains(project.id)
        return HStack(spacing: 12) {
            Image(systemName: open ? "folder.fill" : "folder")
                .foregroundStyle(open ? Palette.accent : Palette.secondary)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 26)
            Text(project.name).fontWeight(.medium).foregroundStyle(Palette.text).lineLimit(1)
            Spacer(minLength: 0)
            if open && folders[project.id]?.loading == true {
                ProgressView().controlSize(.small)
            }
        }
        .padding(.vertical, 4)
    }

    /// 展开后的文件夹：先是「新建对话」，再是会话、读取状态与「加载更多」，由系统缩进到文件夹下。
    @ViewBuilder private func folderContents(_ project: RemoteProject) -> some View {
        let folder = folders[project.id] ?? Folder()
        Button { Task { await create(in: project) } } label: {
            Label("新建对话", systemImage: "square.and.pencil").foregroundStyle(.tint)
        }
        .listRowBackground(Palette.background)
        .disabled(creating || app.phase != .connected)
        .accessibilityLabel("在「\(project.name)」里新建对话")
        ForEach(visibleSessions(in: project)) { session in
            sessionRow(session, subtitle: RelativeTime.text(session.updatedAt))
        }
        if let message = folder.error, app.phase == .connected {
            HStack {
                Text(message).font(.footnote).foregroundStyle(Palette.red).lineLimit(2)
                Spacer()
                Button("重试") { Task { await loadFolder(project.id, after: nil) } }.font(.footnote)
            }
            .listRowBackground(Palette.background)
        } else if folder.loaded && folder.items.isEmpty {
            Text("这个项目还没有对话").font(.subheadline).foregroundStyle(Palette.secondary).listRowBackground(Palette.background)
        }
        if let cursor = folder.cursor, folder.error == nil {
            Button("加载更多") { Task { await loadFolder(project.id, after: cursor) } }
                .disabled(folder.loading)
                .listRowBackground(Palette.background)
        }
    }

    /// 断线时连接胶囊已经在说明情况，读取错误不再重复显示。
    @ViewBuilder private func status(empty: Bool, emptyText: String, loading: Bool) -> some View {
        if let error, app.phase == .connected {
            ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: {
                Button("重试") { Task { await load() } }
            }
        } else if loading && app.phase == .connected {
            ProgressView()
        } else if !search.isEmpty && (tab == .projects ? visibleProjects.isEmpty : filtered.isEmpty) && !empty {
            ContentUnavailableView.search(text: search)
        } else if empty {
            ContentUnavailableView(emptyText, systemImage: tab == .pinned ? "pin" : "bubble.left.and.bubble.right")
        }
    }

    /// 停下输入才查，换了字就放弃上一次；没有可用连接时等重连后再查。
    private func searchComputer() async {
        let text = search
        searchFailure = nil
        guard searchesComputer, app.phase == .connected else { results = nil; return }
        guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
        do {
            let found = try await app.search(text)
            if !Task.isCancelled { results = found }
        } catch {
            if !Task.isCancelled { results = nil; searchFailure = error.localizedDescription }
        }
    }

    private func load() async {
        // 自动重连用尽后，下拉刷新也会立即重连；重连成功后这一页按连接代次重新读取。
        guard app.phase == .connected else { app.resumeIfNeeded(); return }
        do {
            switch tab {
            case .projects:
                let items = try await app.request(["method": "projects"], as: ProjectList.self).items
                withAnimation(.liquid) {
                    projects = items
                    expanded.formIntersection(items.map(\.id))
                }
                // 回到这一页或下拉刷新时，已展开的文件夹先显示缓存，再重读第一页。
                for id in expanded { await loadFolder(id, after: nil) }
            case .recent, .pinned:
                let target = tab
                let items = try await app.recent(pinned: target == .pinned)
                // 第一次读到时直接显示；之后的重读才做增删动画。
                if lists[target] == nil { lists[target] = items } else { withAnimation(.liquid) { lists[target] = items } }
            }
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    /// 读取一个项目的会话页；`after` 为空时重读第一页并替换，否则追加并按 ID 去重。
    /// 翻页期间列表有更新时游标失效，改为重读第一页。同一文件夹不并发读取。
    private func loadFolder(_ id: String, after next: String?) async {
        guard app.phase == .connected, folders[id]?.loading != true else { return }
        folders[id, default: Folder()].loading = true
        folders[id]?.error = nil
        var body: [String: Any] = ["method": "sessions", "projectId": id]
        if let next { body["cursor"] = next }
        do {
            let page = try await app.request(body, as: SessionPage.self)
            if next != nil && page.revisionChanged == true {
                folders[id]?.loading = false
                await loadFolder(id, after: nil)
                return
            }
            withAnimation(.liquid) {
                let previous = next == nil ? [] : folders[id]?.items ?? []
                let known = Set(previous.map(\.id))
                folders[id] = Folder(items: previous + page.items.filter { !known.contains($0.id) }, cursor: page.nextCursor, loaded: true)
            }
        } catch {
            folders[id]?.loading = false
            folders[id]?.error = error.localizedDescription
        }
    }

    private func route(for session: RemoteSession) -> ChatRoute {
        ChatRoute(projectId: session.projectId, projectName: session.projectName, sessionId: session.id, title: session.title, fromSessionRow: true)
    }

    // 置顶与删除没收到回复时不报错：重新读取列表，列表本身就显示了实际结果。
    private func togglePin(_ session: RemoteSession) async {
        Haptic.selection()
        do { try await app.setPinned(session, !session.pinned); await load() }
        catch let failure as EngineError where failure.outcomeUnknown { await load() }
        catch { self.error = error.localizedDescription }
    }

    private func archive(_ session: RemoteSession) async {
        Haptic.impact(.medium)
        do {
            try await app.setArchived(session, true)
            hide(session)
            archivedJustNow = session
        } catch let failure as EngineError where failure.outcomeUnknown { await load() }
        catch { self.error = error.localizedDescription }
    }

    private func unarchive(_ session: RemoteSession) async {
        do { try await app.setArchived(session, false) }
        catch let failure as EngineError where failure.outcomeUnknown {}
        catch { self.error = error.localizedDescription }
        await load()
        await searchComputer()
    }

    private func rename(_ session: RemoteSession) async {
        do { try await app.rename(projectId: session.projectId, sessionId: session.id, to: newName.trimmingCharacters(in: .whitespaces)) }
        catch let failure as EngineError where failure.outcomeUnknown {}
        catch { self.error = error.localizedDescription; return }
        await load()
        await searchComputer()
    }

    private func hide(_ session: RemoteSession) {
        withAnimation(.liquid) {
            for key in lists.keys { lists[key]?.removeAll { $0.id == session.id } }
            folders[session.projectId]?.items.removeAll { $0.id == session.id }
            results = results.map { SearchResults(sessions: $0.sessions.filter { $0.id != session.id }, messages: $0.messages.filter { $0.session.id != session.id }) }
        }
    }

    private func remove(_ session: RemoteSession) async {
        do {
            try await app.delete(session)
            hide(session)
        } catch let failure as EngineError where failure.outcomeUnknown {
            await load()
        } catch { self.error = error.localizedDescription }
    }

    private func create(in project: RemoteProject?) async {
        creating = true
        defer { creating = false }
        do { app.path.append(.chat(try await app.newConversation(in: project))) }
        catch { self.error = error.localizedDescription }
    }
}

/// 搜索命中的一条消息：所在的对话、谁说的和前后的文字。
private struct MatchRow: View {
    let match: MessageMatch
    let query: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(match.session.title).font(.subheadline.weight(.medium)).foregroundStyle(Palette.text).lineLimit(1)
                Spacer(minLength: 4)
                if let time = match.time { Text(RelativeTime.text(time)).font(.caption).foregroundStyle(Palette.tertiary) }
            }
            Text("\(Text(match.role == "user" ? "你：" : "Biny："))\(SearchText.marked(match.excerpt, query))")
                .font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(2).multilineTextAlignment(.leading)
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// 归档的对话：打开、恢复。永久删除在对话列表的长按菜单里。
private struct ArchivedSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var items: [RemoteSession]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                ForEach(items ?? []) { session in
                    HStack(spacing: 8) {
                        Button {
                            dismiss()
                            app.path.append(.chat(ChatRoute(projectId: session.projectId, projectName: session.projectName, sessionId: session.id, title: session.title)))
                        } label: { SessionRow(title: session.title, subtitle: "\(session.projectName) · \(RelativeTime.text(session.updatedAt))") }
                        Button("恢复") { Task { await restore(session) } }.font(.subheadline.weight(.medium)).foregroundStyle(Palette.accent).tapTarget()
                    }
                    .buttonStyle(.borderless)
                    .listRowBackground(Palette.background)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Palette.background.ignoresSafeArea())
            .overlay {
                if let error { ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) } }
                else if items == nil { ProgressView() }
                else if items?.isEmpty == true { ContentUnavailableView("没有归档的对话", systemImage: "archivebox") }
            }
            .navigationTitle("已归档的对话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .presentationDetents([.medium, .large])
        .task(id: app.connectionGeneration) { await load() }
    }

    private func load() async {
        do { items = try await app.archived(); error = nil } catch { self.error = error.localizedDescription }
    }

    private func restore(_ session: RemoteSession) async {
        do {
            try await app.setArchived(session, false)
            Haptic.success()
            withAnimation(.liquid) { items?.removeAll { $0.id == session.id } }
        } catch let failure as EngineError where failure.outcomeUnknown { await load() }
        catch { self.error = error.localizedDescription }
    }
}

/// 导航栏标题菜单：列出配对过的电脑，点选切换，或添加新电脑、打开设置。
struct DeviceMenuItems: View {
    @Environment(AppModel.self) private var app
    @Binding var addSheet: ConnectSheet?

    var body: some View {
        Section(app.phase == .connected ? "已连接" : "未连接") {
            ForEach(app.computers) { computer in
                Button { Task { await app.switchTo(computer) } } label: {
                    if computer.id == app.currentId { Label(computer.name, systemImage: "checkmark") } else { Text(computer.name) }
                }
            }
        }
        Section {
            Button("扫码添加电脑", systemImage: "qrcode.viewfinder") { addSheet = QRScannerView.isAvailable ? .scan : .paste }
            Button("粘贴配对链接", systemImage: "link") { addSheet = .paste }
        }
    }
}

/// 会话行进入对话的放大转场：iOS 18 起对话页从被点的那一行放大展开，返回时缩回原行；
/// iOS 17 和没有来源行的入口（新建对话、运行中的任务、待处理提醒）保持系统默认推入，
/// 否则系统找不到来源时会从屏幕中央放大。减少动态效果由系统改为淡入淡出。
extension View {
    @ViewBuilder func chatZoomSource(_ sessionId: String, in namespace: Namespace.ID) -> some View {
        if #available(iOS 18.0, *) {
            matchedTransitionSource(id: sessionId, in: namespace)
        } else {
            self
        }
    }

    @ViewBuilder func chatZoomDestination(_ route: ChatRoute, in namespace: Namespace.ID) -> some View {
        if #available(iOS 18.0, *), route.fromSessionRow {
            navigationTransition(.zoom(sourceID: route.sessionId, in: namespace))
        } else {
            self
        }
    }
}

/// 会话行：标题与项目、时间；放在 NavigationLink 里时由系统画右侧箭头。
struct SessionRow: View {
    let title: String
    let subtitle: String
    var unread = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                if unread {
                    Circle().fill(Palette.accent).frame(width: 8, height: 8).accessibilityLabel("有新回复")
                }
                Text(title).foregroundStyle(Palette.text).lineLimit(1)
            }
            Text(subtitle).font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(1).truncationMode(.middle)
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
    }
}
