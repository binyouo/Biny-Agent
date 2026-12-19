import SwiftUI

/// 主页「关于你」只列正在使用的记忆。设置里保留搜索和归档管理。
/// 内容只留在这一页里，不缓存也不写到手机上。
struct MemoryView: View {
    private enum Scope: String, CaseIterable, Identifiable {
        case active = "使用中", archived = "已归档"
        var id: String { rawValue }
    }
    private enum Editor: Identifiable {
        case add, item(MemoryItem)
        var id: String { if case .item(let item) = self { item.id } else { "" } }
    }
    private struct Query: Equatable { let scope: Scope, text: String, connection: Int }

    @Environment(AppModel.self) private var app
    var overview = false
    @State private var clearing = false
    /// 跳到来源对话前先关掉当前页面。
    let onLeave: () -> Void
    @State private var scope = Scope.active
    @State private var query = ""
    @State private var items: [MemoryItem]?
    @State private var total = 0
    @State private var loadingMore = false
    @State private var failure: String?
    @State private var editor: Editor?
    @State private var deleting: MemoryItem?

    private var text: String { query.trimmingCharacters(in: .whitespaces) }
    private var online: Bool { app.phase == .connected }

    var body: some View {
        List {
            if let failure { Text(failure).font(.footnote).foregroundStyle(Palette.red).listRowBackground(Color.clear) }
            ForEach(items ?? []) { item in
                HStack(spacing: 8) {
                    Button { editor = .item(item) } label: { row(item) }.buttonStyle(.plain)
                    if overview {
                        Button("编辑", systemImage: "pencil") { editor = .item(item) }
                            .disabled(item.redacted == true || !online)
                        Button("删除", systemImage: "trash", role: .destructive) { deleting = item }.disabled(!online)
                    }
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                    .swipeActions(allowsFullSwipe: false) { archiveButton(item).tint(Palette.indigo) }
                    .contextMenu {
                        if let session = item.session { Button("打开来源对话", systemImage: "bubble.left") { open(session, item) } }
                        Button("拷贝", systemImage: "doc.on.doc") { UIPasteboard.general.string = item.content }
                        archiveButton(item)
                        Divider()
                        Button("删除", systemImage: "trash", role: .destructive) { deleting = item }
                    }
                    .onAppear { if item.id == items?.last?.id { Task { await more() } } }
                    .listRowBackground(Color.clear)
            }
            if loadingMore { ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear).listRowSeparator(.hidden) }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.background.ignoresSafeArea())
        .overlay { placeholder }
        .topBar {
            if overview {
                HStack {
                    Text("记忆列表").font(.headline)
                    Spacer()
                    Button("刷新", systemImage: "arrow.clockwise") { Task { await load() } }.labelStyle(.iconOnly)
                    if app.supports(.memoryClear) {
                        Button("清空全部", role: .destructive) { clearing = true }.disabled(!online)
                    }
                }.padding(.horizontal, 18).padding(.bottom, 10)
            } else {
                Picker("范围", selection: $scope) { ForEach(Scope.allCases) { Text($0.rawValue).tag($0) } }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16).padding(.bottom, 8)
                // 搜索只找使用中的记忆。
                .disabled(!text.isEmpty)
            }
        }
        .modifier(MemorySearch(enabled: !overview, query: $query))
        .navigationTitle(overview ? "关于你" : "记忆")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !overview {
                ToolbarItem(placement: .primaryAction) { Button("添加记忆", systemImage: "plus") { editor = .add }.disabled(!online) }
            }
        }
        .confirmationDialog("永久清空电脑上的全部记忆？", isPresented: $clearing, titleVisibility: .visible) {
            Button("清空全部", role: .destructive) {
                Task {
                    do {
                        try await app.perform(["method": "memory.clear", "confirmed": true])
                        await load()
                    } catch { failure = error.localizedDescription }
                }
            }
        } message: {
            Text("所有对话共享的记忆和归档都会删除，无法恢复。")
        }
        .task(id: Query(scope: scope, text: text, connection: app.connectionGeneration)) {
            if !text.isEmpty { guard (try? await Task.sleep(for: .milliseconds(350))) != nil else { return } }
            await load()
        }
        .onChange(of: scope) { _, _ in items = nil }
        .sheet(item: $editor) { target in
            switch target {
            case .add: MemoryEditor(item: nil) { _ in await load() }
            case .item(let item):
                MemoryEditor(item: item, onOpen: { session in editor = nil; open(session, item) }) { removed in
                    if removed { remove(item) } else { await load() }
                }
            }
        }
        .confirmationDialog("删除这条记忆？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { item in
            Button("删除", role: .destructive) { change("delete", item) }
        } message: { _ in Text("电脑上的也会删除，不能恢复。") }
    }

    private func row(_ item: MemoryItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            SearchText.marked(item.content, text)
                .font(.body).foregroundStyle(Palette.text).lineLimit(4).multilineTextAlignment(.leading)
            if overview {
                HStack {
                    Text(item.manual ? "手动" : "自动").foregroundStyle(Palette.indigo)
                    Text(item.temporary ? "临时" : "长期")
                    Text(RelativeTime.text(item.updatedAt))
                }.font(.caption).foregroundStyle(Palette.secondary)
            } else {
                Text(item.detail).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    private func archiveButton(_ item: MemoryItem) -> some View {
        let archived = item.archived == true
        return Button(archived ? "恢复" : "归档", systemImage: archived ? "tray.and.arrow.up" : "archivebox") { change(archived ? "restore" : "archive", item) }
    }

    @ViewBuilder private var placeholder: some View {
        if items == nil && failure == nil {
            ProgressView()
        } else if items?.isEmpty == true && failure == nil {
            if !text.isEmpty { ContentUnavailableView.search(text: text) }
            else if scope == .archived { ContentUnavailableView("没有归档的记忆", systemImage: "archivebox") }
            else { ContentUnavailableView("还没有记忆", systemImage: "brain", description: Text("Biny 会从对话里记下有用的事，你也可以自己添加。")) }
        }
    }

    private func load() async {
        guard online else { failure = "没有连接电脑。"; return }
        do {
            let page = text.isEmpty ? try await app.memories(archived: scope == .archived, offset: 0) : MemoryPage(items: try await app.searchMemories(text), total: nil)
            guard !Task.isCancelled else { return }
            items = page.items
            total = page.total ?? page.items.count
            failure = nil
        } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    private func more() async {
        guard text.isEmpty, !loadingMore, let current = items, current.count < total else { return }
        loadingMore = true
        defer { loadingMore = false }
        let asked = scope
        guard let page = try? await app.memories(archived: scope == .archived, offset: current.count), asked == scope, text.isEmpty, items?.count == current.count else { return }
        let known = Set(current.map(\.id))
        items = current + page.items.filter { !known.contains($0.id) }
        total = page.total ?? total
    }

    private func change(_ action: String, _ item: MemoryItem) {
        Task {
            do {
                try await app.changeMemory(action, id: item.id)
                Haptic.impact(.medium)
                remove(item)
                failure = nil
            } catch {
                Haptic.error()
                await load()
                failure = error.localizedDescription
            }
        }
    }

    private func remove(_ item: MemoryItem) {
        withAnimation(.liquid) { items?.removeAll { $0.id == item.id } }
        total = max(0, total - 1)
    }

    private func open(_ session: RemoteSession, _ item: MemoryItem) {
        onLeave()
        app.open(session, at: item.messageId.map { SearchJump(sessionId: session.id, messageId: $0, reply: false, query: "") })
    }
}

private struct MemorySearch: ViewModifier {
    let enabled: Bool
    @Binding var query: String

    func body(content: Content) -> some View {
        if enabled {
            content.searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索记忆")
        } else { content }
    }
}

private extension MemoryItem {
    var detail: String {
        [manual ? "手动添加" : session.map { "来自「\($0.title)」" } ?? "自动记下", temporary ? "临时" : nil, RelativeTime.text(updatedAt)].compactMap { $0 }.joined(separator: " · ")
    }
}

/// 看全文、修改或新增一条记忆。
private struct MemoryEditor: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let item: MemoryItem?
    var onOpen: (RemoteSession) -> Void = { _ in }
    /// 改完后通知列表；参数表示这条已经从当前列表移走。
    let onChange: (Bool) async -> Void
    @State private var content = ""
    @State private var saving = false
    @State private var failure: String?
    @State private var confirming = false
    @FocusState private var focused: Bool
    /// 与电脑端的上限一致。
    private static let maxLength = 4_000

    private var trimmed: String { content.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var archived: Bool { item?.archived == true }
    private var locked: Bool { item?.redacted == true || archived }
    private var canSave: Bool { !locked && !saving && !trimmed.isEmpty && trimmed != item?.content && trimmed.utf16.count <= Self.maxLength && app.phase == .connected }

    var body: some View {
        NavigationStack {
            GroupedForm {
                Section {
                    if locked {
                        Text(content).textSelection(.enabled)
                    } else {
                        TextField("比如：回答尽量简短", text: $content, axis: .vertical).lineLimit(4...14).focused($focused)
                    }
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Palette.red) }
                    else if item?.redacted == true { Text("里面有密钥之类的内容被遮住了，请在电脑上修改。") }
                    else if archived { Text("已归档的记忆不再使用，恢复后才能修改。") }
                    else if trimmed.utf16.count > Self.maxLength { Text("最多 \(Self.maxLength) 个字。").foregroundStyle(Palette.red) }
                }
                if let item {
                    Section {
                        LabeledContent("来源", value: item.manual ? "手动添加" : "自动记下")
                        LabeledContent("更新", value: RelativeTime.text(item.updatedAt))
                        if let session = item.session {
                            Button { onOpen(session) } label: {
                                HStack {
                                    Text("打开「\(session.title)」").lineLimit(1)
                                    Spacer(minLength: 8)
                                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.tertiary)
                                }
                            }
                        }
                    }
                    Section {
                        Button(archived ? "恢复" : "归档") { Task { await run(archived ? "restore" : "archive", removes: true) } }
                        Button("删除", role: .destructive) { confirming = true }
                            .confirmationDialog("删除这条记忆？", isPresented: $confirming, titleVisibility: .visible) {
                                Button("删除", role: .destructive) { Task { await run("delete", removes: true) } }
                            } message: { Text("电脑上的也会删除，不能恢复。") }
                    }
                    .disabled(saving || app.phase != .connected)
                }
            }
            .navigationTitle(item == nil ? "添加记忆" : "记忆")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { SheetCloseButton() }
                if !locked {
                    ToolbarItem(placement: .confirmationAction) {
                        if saving { ProgressView() } else {
                            Button("保存") { Task { await run(item == nil ? "add" : "update", content: trimmed, removes: false) } }.fontWeight(.semibold).disabled(!canSave)
                        }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(canSave)
        .onAppear { content = item?.content ?? ""; focused = item == nil }
    }

    private func run(_ action: String, content: String? = nil, removes: Bool) async {
        saving = true
        failure = nil
        defer { saving = false }
        do {
            try await app.changeMemory(action, id: item?.id, content: content)
            Haptic.success()
            await onChange(removes)
            dismiss()
        } catch { Haptic.error(); failure = error.localizedDescription }
    }
}
