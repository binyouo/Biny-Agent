import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

/// 右上角文件夹打开的面板：按电脑公布的能力显示各个工作区页面。
/// 文件只读；内容只留在当前页面里，关掉就没有了，不写到手机上。
struct WorkspaceSheet: View {
    enum Tab: String, CaseIterable, Identifiable {
        case files = "文件", browser = "浏览器", screen = "屏幕", terminal = "终端", changes = "Diff"
        var id: String { rawValue }
    }

    enum Page: Hashable {
        case directory(String)
        case file(String)
        case diff(FileChange)
    }

    @Environment(\.dismiss) private var dismiss
    let session: SessionModel
    let app: AppModel
    @State private var tab = Tab.files
    @State private var full = false

    private var available: [Tab] {
        Tab.allCases.filter {
            switch $0 {
            case .browser: app.supports(.browser)
            case .terminal: app.supports(.terminal)
            case .screen: app.supports(.sessionScreen) || app.hostScreenRtc
            default: true
            }
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                switch tab {
                case .files: DirectoryView(session: session, path: ".")
                case .changes: ChangesView(session: session)
                case .browser: WorkspaceBrowser(session: session, full: $full)
                case .terminal: WorkspaceTerminal(session: session, full: $full)
                case .screen: ComputerView(target: .agent, session: session, app: app)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.background.ignoresSafeArea())
            .navigationTitle(session.route.projectName)
            .navigationBarTitleDisplayMode(.inline)
            .topBar {
                if !full {
                    Picker("分类", selection: $tab) { ForEach(available) { Text($0.rawValue).tag($0) } }
                        .pickerStyle(.segmented)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 8)
                }
            }
            .toolbar(full ? .hidden : .visible, for: .navigationBar)
            .onChange(of: available) { _, tabs in
                if !tabs.contains(tab) { tab = .files; full = false }
            }
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
            .navigationDestination(for: Page.self) { page in
                switch page {
                case .directory(let path): DirectoryView(session: session, path: path).navigationTitle(FilePath.name(path)).navigationBarTitleDisplayMode(.inline)
                case .file(let path): FileView(session: session, path: path, onQuote: quote)
                case .diff(let change):
                    DiffPage(session: session, change: change, onQuote: quote) { snippet in
                        dismiss()
                        session.requestDraft(snippet + "\n\n", .append)
                    }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func quote(_ path: String) {
        dismiss()
        session.requestDraft("`\(path)` ", .append)
    }
}

enum FilePath {
    static func name(_ path: String) -> String { path.split(separator: "/").last.map(String.init) ?? path }
    static func parent(_ path: String) -> String { path.split(separator: "/").dropLast().joined(separator: "/") }
    static func symbol(_ path: String) -> String {
        switch path.split(separator: ".").last?.lowercased() {
        case "png", "jpg", "jpeg", "gif", "webp", "heic", "svg": "photo"
        case "md", "txt", "log", "rst": "doc.text"
        case "json", "yml", "yaml", "toml", "xml", "plist": "curlybraces"
        case "zip", "gz", "tar", "dmg": "doc.zipper"
        case "mp4", "mov", "mp3", "m4a", "wav": "play.rectangle"
        case "swift", "ts", "tsx", "js", "jsx", "mjs", "py", "go", "rs", "c", "h", "cpp", "java", "kt", "rb", "sh", "css", "html", "sql": "chevron.left.forwardslash.chevron.right"
        default: "doc"
        }
    }
}

/// 读取一页内容：第一次显示进度，之后保留旧内容；重新连上电脑并选中这条对话后自动再读。
private struct Loading<Value, Content: View>: View {
    @Environment(AppModel.self) private var app
    let session: SessionModel
    /// 变化时重读。
    var refresh: String = ""
    let load: () async throws -> Value
    @ViewBuilder let content: (Value) -> Content
    @State private var value: Value?
    @State private var failure: String?

    var body: some View {
        Group {
            if let value {
                content(value)
            } else if let failure {
                ContentUnavailableView { Label("看不了", systemImage: "exclamationmark.triangle") } description: { Text(failure) } actions: {
                    Button("重试") { Task { await read() } }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Palette.background.ignoresSafeArea())
        .task(id: "\(session.openGeneration)-\(refresh)") { await read() }
        .refreshable { await read() }
    }

    private func read() async {
        guard app.phase == .connected else {
            if value == nil { failure = "与电脑的连接已断开，连上后会自动读取。" }
            return
        }
        do {
            let next = try await load()
            guard !Task.isCancelled else { return }
            value = next
            failure = nil
        } catch {
            if !Task.isCancelled, value == nil { failure = error.localizedDescription }
        }
    }
}

private struct DirectoryView: View {
    let session: SessionModel
    let path: String

    @AppStorage("workspace.hidden") private var hidden = false
    @State private var revision = 0

    var body: some View {
        Loading(session: session, refresh: "\(revision)-\(hidden)", load: { try await session.directory(path, showHidden: hidden) }) { directory in
            let entries = directory.entries.filter { hidden || !$0.name.hasPrefix(".") }
            if entries.isEmpty {
                ContentUnavailableView("空文件夹", systemImage: "folder")
            } else {
                List {
                    ForEach(entries) { entry in
                        NavigationLink(value: entry.directory ? WorkspaceSheet.Page.directory(entry.path) : .file(entry.path)) {
                            HStack(spacing: 12) {
                                Image(systemName: entry.directory ? "folder.fill" : FilePath.symbol(entry.name))
                                    .foregroundStyle(entry.directory ? Palette.accent : Palette.secondary).frame(width: 26)
                                Text(entry.name).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
                                if let size = entry.size {
                                    Spacer()
                                    Text(Int64(size).formatted(.byteCount(style: .file))).font(.caption).foregroundStyle(Palette.tertiary)
                                }
                            }
                            .frame(minHeight: 32)
                        }
                        .listRowBackground(Palette.background)
                    }
                    if directory.truncated {
                        Text("只显示前 \(directory.entries.count) 项，其余请在电脑上查看。").font(.footnote).foregroundStyle(Palette.secondary).listRowBackground(Palette.background)
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("刷新", systemImage: "arrow.clockwise") { revision += 1 }
                    Toggle("显示隐藏文件", systemImage: "eye", isOn: $hidden)
                } label: { Label("目录选项", systemImage: "ellipsis") }
            }
        }
    }
}

private struct ChangesView: View {
    let session: SessionModel

    var body: some View {
        // 一轮开始或结束时重读；进行中可以下拉刷新。
        Loading(session: session, refresh: session.runningRunId ?? "", load: { try await session.changes() }) { changes in
            if changes.items.isEmpty {
                ScrollView {
                    ContentUnavailableView("还没有改动", systemImage: "plus.forwardslash.minus", description: Text("Biny 在这条对话里写过或编辑过的文件会列在这里。"))
                        .containerRelativeFrame(.vertical)
                }
            } else {
                List {
                    Section {
                        ForEach(changes.items) { change in
                            NavigationLink(value: WorkspaceSheet.Page.diff(change)) { ChangeRow(change: change) }.listRowBackground(Palette.background)
                        }
                    } header: {
                        HStack {
                            Text("\(changes.total) 个文件")
                            Spacer()
                            ChangeCounts(added: changes.items.reduce(0) { $0 + $1.added }, removed: changes.items.reduce(0) { $0 + $1.removed })
                        }
                        .textCase(nil)
                    } footer: {
                        if changes.total > changes.items.count { Text("只显示最近改动的 \(changes.items.count) 个。") }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
    }
}

struct ChangeCounts: View {
    let added: Int
    let removed: Int

    var body: some View {
        HStack(spacing: 6) {
            Text("+\(added)").foregroundStyle(Palette.moss)
            Text("−\(removed)").foregroundStyle(Palette.red)
        }
        .font(.footnote.monospacedDigit())
        .accessibilityElement()
        .accessibilityLabel("增加 \(added) 行，删除 \(removed) 行")
    }
}

private struct ChangeRow: View {
    let change: FileChange

    private var kind: (String, String, Color) {
        switch change.operation {
        case "create": ("plus.square", "新建", Palette.moss)
        case "delete": ("minus.square", "删除", Palette.red)
        case "move": ("arrow.right.square", "移动", Palette.indigo)
        default: ("pencil.line", "修改", Palette.amber)
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: kind.0).foregroundStyle(kind.2).frame(width: 26).accessibilityLabel(kind.1)
            VStack(alignment: .leading, spacing: 2) {
                Text(FilePath.name(change.path)).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
                let place = change.from.map { "原来在 \($0)" } ?? FilePath.parent(change.path)
                if change.writing || !place.isEmpty {
                    Text(change.writing ? "正在写入…" : place).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(1).truncationMode(.head)
                }
            }
            Spacer(minLength: 8)
            ChangeCounts(added: change.added, removed: change.removed)
        }
        .frame(minHeight: 40)
    }
}

/// 分享时才生成的文件；内容直接从内存给出，不在手机上留临时文件。
private struct SharedText: Transferable {
    let name: String
    let text: String

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .utf8PlainText) { Data($0.text.utf8) }.suggestedFileName { $0.name }
    }
}

private struct FileActions: View {
    let session: SessionModel
    let path: String
    let text: String?
    let onQuote: (String) -> Void
    var onOpen: (() -> Void)?
    @Binding var notice: String?

    var body: some View {
        Menu {
            if let onOpen { Button("查看整个文件", systemImage: "doc.text", action: onOpen) }
            Button("拷贝路径", systemImage: "link") { UIPasteboard.general.string = path; notice = "已拷贝路径" }
            Button("引用到对话", systemImage: "quote.bubble") { onQuote(path) }
            if let text {
                Button("拷贝内容", systemImage: "doc.on.doc") { UIPasteboard.general.string = text; Haptic.success(); notice = "已拷贝" }
                ShareLink(item: SharedText(name: FilePath.name(path), text: text), preview: SharePreview(FilePath.name(path))) { Label("分享", systemImage: "square.and.arrow.up") }
            }
            if session.canRevealFiles {
                Button("在电脑上显示", systemImage: "desktopcomputer") {
                    Task {
                        do { try await session.revealFile(path); Haptic.success(); notice = "已在电脑上选中这个文件" }
                        catch { Haptic.error(); notice = error.localizedDescription }
                    }
                }
            }
        } label: { Image(systemName: "ellipsis") }
            .accessibilityLabel("文件操作")
    }
}

/// 操作结果的一句话，两秒后收起。
private struct NoticeBar: ViewModifier {
    @Binding var notice: String?

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let notice {
                Text(notice).font(.subheadline).foregroundStyle(Palette.text).padding(.horizontal, 16).frame(minHeight: 40)
                    .glassSurface(Capsule()).padding(.bottom, 12).transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.liquid, value: notice)
        .task(id: notice) {
            guard notice != nil, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            notice = nil
        }
    }
}

private struct FileView: View {
    let session: SessionModel
    let path: String
    let onQuote: (String) -> Void
    @State private var text: String?
    @State private var preview = true
    private var markdown: Bool { ["md", "markdown"].contains((path as NSString).pathExtension.lowercased()) }
    @State private var notice: String?

    var body: some View {
        Loading(session: session, load: {
            let file = try await session.file(path)
            text = file.content
            return file
        }) { file in
            if let content = file.content {
                if content.isEmpty {
                    ContentUnavailableView("空文件", systemImage: "doc")
                } else if markdown && preview {
                    ScrollView { AssistantMarkdown(text: content).padding().textSelection(.enabled) }
                } else { CodeLines(text: content) }
            } else {
                ContentUnavailableView {
                    Label(FilePath.name(path), systemImage: FilePath.symbol(path))
                } description: {
                    Text("\(Int64(file.size).formatted(.byteCount(style: .file))) · \(file.reason == "large" ? "文件太大，请在电脑上查看。" : "不是文本文件，请在电脑上查看。")")
                }
            }
        }
        .navigationTitle(FilePath.name(path))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if markdown && text != nil { Button(preview ? "源码" : "预览") { preview.toggle() } }
                FileActions(session: session, path: path, text: text, onQuote: onQuote, notice: $notice)
            }
        }
        .modifier(NoticeBar(notice: $notice))
    }
}

private struct DiffPage: View {
    let session: SessionModel
    let change: FileChange
    let onQuote: (String) -> Void
    let onSnippet: (String) -> Void
    @State private var showFile = false
    @State private var notice: String?

    var body: some View {
        Loading(session: session, load: { try await session.diff(of: change.path) }) { diff in
            if diff.isEmpty {
                ContentUnavailableView("没有可显示的内容", systemImage: "plus.forwardslash.minus", description: Text("这次改动没有记录具体的行。"))
            } else {
                DiffLines(change: change, diff: WorkspaceDiff(diff), onQuote: onSnippet).id(diff)
            }
        }
        .navigationTitle(FilePath.name(change.path))
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $showFile) { FileView(session: session, path: change.path, onQuote: onQuote) }
        .toolbar {
            // 删掉的文件和项目外面的文件打不开，只能看改动。
            if change.operation != "delete", !change.path.hasPrefix("/") {
                ToolbarItem(placement: .topBarTrailing) {
                    FileActions(session: session, path: change.path, text: nil, onQuote: onQuote, onOpen: { showFile = true }, notice: $notice)
                }
            }
        }
        .modifier(NoticeBar(notice: $notice))
    }
}

/// 按行懒加载的等宽文本，长行折行显示；手机上横向来回拖着看更费劲。
struct CodeLines: View {
    let lines: [Substring]

    init(text: String) {
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        if lines.last?.isEmpty == true { lines.removeLast() }
        self.lines = lines
    }

    var body: some View {
        let digits = String(lines.count).count
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(lines.indices, id: \.self) { index in
                    let line = lines[index]
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(String(repeating: " ", count: digits - String(index + 1).count) + "\(index + 1)").foregroundStyle(Palette.tertiary).accessibilityHidden(true)
                        Text(line.isEmpty ? " " : String(line)).foregroundStyle(Palette.text).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 1)
                }
            }
            .font(.caption.monospaced())
            .padding(.vertical, 12)
        }
    }
}
