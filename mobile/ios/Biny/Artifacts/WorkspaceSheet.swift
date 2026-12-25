// The phone's answer to the desktop artifact sidebar: a sheet over the
// chat with the project's files, the changes this thread made, and the
// Mac's browser and terminals live. Files drill down folder by folder like
// the Files app; Changes lists every path the agent touched and opens to a
// line diff; Browser streams the sidebar browser and takes taps back;
// Terminal mirrors the Mac's PTYs and takes keystrokes back; Screen shows
// the whole Mac desktop live and drives it.

import SwiftUI

struct WorkspaceSheet: View {
    @Bindable var ws: WorkspaceModel
    /// The tab on show, owned by the chat so a tap on the screen thumbnail
    /// lands on Screen (a value read in onAppear can be the stale one the
    /// sheet was built with).
    @Binding var tab: Tab
    /// Annotate & Edit for an image opened from Files: the chat uploads
    /// the marked-up copy and sends the edit as a message. The sheet has no
    /// chat of its own, so the owner supplies this (or no pencil shows).
    var onImageEdit: (@MainActor (ImageAnnotation.Result) async throws -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var path: [WorkspaceRoute] = []
    @State private var lightbox = Lightbox()
    /// Where the screen's close goes back to.
    @State private var tabBeforeScreen: Tab = .files
    @AppEnvironment private var app

    enum Tab: String, CaseIterable {
        case files, changes, browser, terminal, screen
        var label: String {
            switch self {
            case .files: String(localized: "Files")
            case .changes: String(localized: "Changes")
            case .browser: String(localized: "Browser")
            case .terminal: String(localized: "Terminal")
            case .screen: String(localized: "Screen")
            }
        }

        var feature: Feature? {
            switch self {
            case .files, .screen: nil
            case .changes: .git
            case .browser: .browser
            case .terminal: .terminal
            }
        }
    }

    /// Without the hidden ones (Settings/Features.swift), the one open kept.
    private var tabs: [Tab] {
        Tab.allCases.filter { $0 == tab || ($0.feature.map(app.settings.shows) ?? true) }
    }

    var body: some View {
        NavigationStack(path: $path) {
            ZStack {
                switch tab {
                case .files: FolderView(ws: ws, folder: nil)
                case .changes: ChangesListView(ws: ws)
                case .browser: BrowserLiveView(ws: ws)
                case .terminal: TerminalTabView(ws: ws)
                // The screen is only ever full: over the sheet (computerCover).
                case .screen: Theme.Surface.grouped.ignoresSafeArea()
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                Picker("Section", selection: $tab) {
                    ForEach(tabs, id: \.self) { t in
                        Text(t == .changes && !ws.groups.isEmpty ? "\(t.label) · \(ws.groups.count)" : t.label).tag(t)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 6)
                .padding(.bottom, 8)
                .background(Theme.Surface.background)
            }
            .navigationTitle(ws.workspace?.displayName ?? String(localized: "Workspace"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Toggle("Show Hidden Files", isOn: $ws.showHidden)
                        Button {
                            Task { await ws.loadAll() }
                        } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }.fontWeight(.semibold)
                }
            }
            .navigationDestination(for: WorkspaceRoute.self) { route in
                switch route {
                case .folder(let p): FolderView(ws: ws, folder: p).id(p)
                case .file(let p): FilePreviewView(ws: ws, path: p).id(p)
                case .changes(let p): FileChangesView(ws: ws, filePath: p).id(p)
                }
            }
        }
        .tint(Theme.accent)
        .environment(lightbox)
        .environment(\.openPageInBrowser, { p in
            // The desktop's "Open in built-in browser": the computer's Biny
            // browser loads the page, and the sheet shows it on Browser.
            try await ws.openPageInBrowser(p)
            path = []
            tab = .browser
        })
        .computerCover(isPresented: Binding(get: { tab == .screen },
                                            set: { if !$0, tab == .screen { tab = tabBeforeScreen } })) {
            ScreenLiveView(live: ws.screen) { tab = tabBeforeScreen }
        }
        .fullScreenCover(item: $lightbox.item) { item in
            ImageLightboxView(item: item, dismiss: { lightbox.item = nil }, onEdit: onImageEdit)
                .presentationBackground(.clear)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.hidden)
        .onChange(of: tab) { old, new in
            Haptics.selection()
            if new == .screen, old != .screen { tabBeforeScreen = old }
            if !path.isEmpty { path = [] }
        }
        .onChange(of: path) { _, next in
            let clean = WorkspaceNavigation.dedupedConsecutive(next)
            if clean != next { path = clean }
        }
        .onAppear { consumeOpenRequest() }
        .onChange(of: ws.openRequest) { _, _ in consumeOpenRequest() }
        .task(id: ws.workspaceId) {
            // Re-runs if the thread's workspace arrives after the sheet opened.
            ws.connect()
            await ws.loadAll()
        }
        .onDisappear { ws.disconnect() }
    }

    /// A tool row asked for a specific file: land on it directly.
    private func consumeOpenRequest() {
        guard let route = ws.openRequest else { return }
        ws.openRequest = nil
        if case .changes = route { tab = .changes } else { tab = .files }
        path = [route]
    }
}

extension EnvironmentValues {
    /// Set by the workspace sheet: opens a workspace HTML page (relative
    /// path) in the computer's Biny browser and switches to Browser.
    @Entry var openPageInBrowser: (@MainActor (String) async throws -> Void)? = nil
}

// MARK: - Files

struct FolderView<Route: Hashable>: View {
    let ws: any FileSource
    /// nil = workspace root.
    let folder: String?
    let route: (WorkspaceRoute) -> Route

    init(ws: any FileSource, folder: String?, route: @escaping (WorkspaceRoute) -> Route) {
        self.ws = ws
        self.folder = folder
        self.route = route
    }

    private var nodes: [FileNode] { ws.children(of: folder) }

    /// Long press → Select: several files at once, then Copy (as files, to
    /// paste into WeChat or DingTalk) or Share. Folders aren't picked.
    @State private var selecting = false
    @State private var selected = Set<String>()
    @State private var exporting = false
    @State private var exportError: String?
    @State private var shared: ExportedFiles?
    @State private var copied = false
    /// An agent's folder (AgentDockSheet): Add to Chat puts the path in
    /// the pane's composer. nil in a chat's project, and where the pane has
    /// no chat to take it.
    @Environment(\.herdrFileQuote) private var toChat

    var body: some View {
        Group {
            if ws.hasNoFolder {
                ContentUnavailableView("No project", systemImage: "folder.badge.questionmark",
                                       description: Text("This chat isn't in a project, so there are no files to browse."))
            } else if !ws.folderLoaded(folder) {
                List {
                    ForEach(0..<8, id: \.self) { _ in FileRowSkeleton() }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            } else if let err = ws.folderError(folder) {
                ContentUnavailableView {
                    Label("Couldn't load files", systemImage: "exclamationmark.triangle")
                } description: { Text(err) } actions: {
                    Button("Try Again") {
                        if let folder, !folder.isEmpty { ws.retryFolder(folder) } else { Task { await ws.loadFiles() } }
                    }
                }
            } else if nodes.isEmpty {
                ContentUnavailableView("Empty folder", systemImage: "folder", description: Text("Nothing here yet."))
            } else if selecting {
                List(nodes, selection: $selected) { n in
                    FileRow(node: n)
                        .opacity(n.isDirectory ? 0.4 : 1)
                        .selectionDisabled(n.isDirectory)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .environment(\.editMode, .constant(.active))
                .refreshable { await ws.loadFiles() }
            } else {
                List(nodes) { n in
                    NavigationLink(value: route(n.isDirectory ? .folder(n.path) : .file(n.path))) {
                        FileRow(node: n)
                    }
                    .contextMenu {
                        if let toChat {
                            Button("Add to Chat", systemImage: "at") { toChat(AgentFileQuote.mention(path: n.path, isDirectory: n.isDirectory)) }
                        }
                        if !n.isDirectory {
                            Button("Copy", systemImage: "doc.on.doc") { Task { await export([n.path], share: false) } }
                            Button("Share", systemImage: "square.and.arrow.up") { Task { await export([n.path], share: true) } }
                            Button("Select", systemImage: "checkmark.circle") {
                                selected = [n.path]
                                withAnimation(Motion.snappy) { selecting = true }
                            }
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .refreshable { await ws.loadFiles() }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if selecting { selectionBar }
        }
        // A folder read as it opens, and again after a fresh read of the top.
        .task(id: "\(folder ?? "")|\(ws.folderGeneration)|\(ws.folderError(folder) == nil)") {
            if let folder, !folder.isEmpty, ws.folderError(folder) == nil { await ws.loadFolder(folder) }
        }
        .sheet(item: $shared) { ActivitySheet(urls: $0.urls).presentationDetents([.medium, .large]) }
        .alert("Couldn't get the files", isPresented: Binding(get: { exportError != nil }, set: { if !$0 { exportError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(exportError ?? "") }
        .onChange(of: folder) { _, _ in endSelecting() }
        #if DEBUG
        .onAppear {
            if ProcessInfo.processInfo.environment["BINY_DEV_FILES_SELECT"] == "1", folder == nil {
                selected = Set(nodes.filter { !$0.isDirectory }.prefix(2).map(\.path))
                selecting = true
            }
        }
        #endif
        .background(Theme.Surface.background.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .modifier(FolderTitle(title: folder.map { ($0 as NSString).lastPathComponent }))
    }

    private var selectionBar: some View {
        HStack(spacing: 12) {
            Button("Cancel") { endSelecting() }
            Spacer(minLength: 0)
            if exporting {
                ProgressView()
            } else {
                Text(selected.isEmpty ? String(localized: "Select Files") : String(localized: "\(selected.count) selected"))
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Button { Task { await export(selectedPaths, share: false) } } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
            }
            .contentTransition(.symbolEffect(.replace))
            .accessibilityLabel("Copy")
            Button { Task { await export(selectedPaths, share: true) } } label: {
                Image(systemName: "square.and.arrow.up")
            }
            .accessibilityLabel("Share")
        }
        .disabled(exporting)
        .font(.body.weight(.medium))
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, 12)
        .background(.bar)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    /// In list order, so the files paste in the order they're shown.
    private var selectedPaths: [String] {
        nodes.filter { !$0.isDirectory && selected.contains($0.path) }.map(\.path)
    }

    private func endSelecting() {
        withAnimation(Motion.snappy) { selecting = false }
        selected = []
    }

    private func export(_ paths: [String], share: Bool) async {
        guard !paths.isEmpty, !exporting else { return }
        exporting = true
        defer { exporting = false }
        do {
            let urls = try await FileExport.download(ws, paths)
            if share {
                shared = ExportedFiles(urls: urls)
            } else {
                FileExport.copy(urls)
                Haptics.impact(.light)
                copied = true
                Task { try? await Task.sleep(for: .seconds(1.2)); copied = false }
            }
        } catch {
            exportError = error.localizedDescription
        }
    }
}

extension FolderView where Route == WorkspaceRoute {
    init(ws: any FileSource, folder: String?) {
        self.init(ws: ws, folder: folder, route: { $0 })
    }
}

/// The root keeps the sheet's own title (the workspace name); subfolders
/// take theirs. Applying an empty title would blank the root's.
private struct FolderTitle: ViewModifier {
    let title: String?
    func body(content: Content) -> some View {
        if let title { content.navigationTitle(title) } else { content }
    }
}

struct FileRow: View {
    let node: FileNode

    private var kind: FileKind { .of(name: node.name, isDirectory: node.isDirectory) }

    var body: some View {
        HStack(spacing: 12) {
            FileGlyph(kind: kind)
            VStack(alignment: .leading, spacing: 2) {
                Text(node.name)
                    .font(.body)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if node.isDirectory {
                    Text(node.children.isEmpty ? "Empty" : "\(node.children.count) item\(node.children.count == 1 ? "" : "s")")
                        .font(.footnote).foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 6) {
                        if let s = node.size { Text(ByteCountFormatter.string(fromByteCount: Int64(s), countStyle: .file)) }
                        if let d = node.modifiedAt {
                            Text("·")
                            Text(d, format: .relative(presentation: .named))
                        }
                    }
                    .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
    }
}

/// A 28pt tile with the file's symbol; folders read in the accent, files stay quiet.
struct FileGlyph: View {
    let kind: FileKind
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(kind == .folder ? Theme.accent.opacity(0.14) : Theme.Surface.code)
            Image(systemName: kind.symbol)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(kind == .folder ? Theme.accent : .secondary)
        }
        .frame(width: 28, height: 28)
    }
}

struct FileRowSkeleton: View {
    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 7, style: .continuous).fill(Theme.Surface.code).frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 6) {
                RoundedRectangle(cornerRadius: 4).fill(Theme.Surface.code).frame(width: 160, height: 13)
                RoundedRectangle(cornerRadius: 4).fill(Theme.Surface.code).frame(width: 70, height: 10)
            }
        }
        .padding(.vertical, 6)
        .redacted(reason: .placeholder)
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}

// MARK: - Changes

struct ChangesListView: View {
    let ws: WorkspaceModel

    var body: some View {
        Group {
            if !ws.changesLoaded {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if ws.groups.isEmpty {
                ContentUnavailableView("No changes yet", systemImage: "pencil.line",
                                       description: Text("Files the agent writes or edits in this chat will show up here."))
            } else {
                List {
                    let groups = ws.groups
                    HStack(spacing: 8) {
                        DiffCount(added: groups.reduce(0) { $0 + $1.added }, removed: groups.reduce(0) { $0 + $1.removed })
                        Text("in \(groups.count) file\(groups.count == 1 ? "" : "s")")
                            .foregroundStyle(.secondary)
                    }
                    .font(.footnote)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: Theme.Spacing.gutter, bottom: 6, trailing: Theme.Spacing.gutter))
                    ForEach(groups) { g in
                        NavigationLink(value: WorkspaceRoute.changes(g.filePath)) {
                            ChangeRow(group: g)
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .refreshable { await ws.loadChanges() }
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
    }
}

struct ChangeRow: View {
    let group: FileChangeGroup

    var body: some View {
        HStack(spacing: 12) {
            FileGlyph(kind: .of(name: group.name, isDirectory: false))
            VStack(alignment: .leading, spacing: 2) {
                Text(group.name).font(.body).lineLimit(1).truncationMode(.middle)
                HStack(spacing: 6) {
                    if !group.folder.isEmpty {
                        PathLine(group.folder)
                    }
                    if group.writes.count > 1 {
                        if !group.folder.isEmpty { Text("·") }
                        Text("\(group.writes.count) changes").lineLimit(1).fixedSize()
                    }
                }
                .font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            DiffCount(added: group.added, removed: group.removed)
                .font(.footnote)
        }
        .padding(.vertical, 6)
    }
}

/// "+12 −3" in the conventional colours, digits monospaced so columns line up.
struct DiffCount: View {
    let added: Int
    let removed: Int
    var body: some View {
        HStack(spacing: 6) {
            Text("+\(added)").foregroundStyle(Diff.addedText)
            Text("−\(removed)").foregroundStyle(Diff.removedText)
        }
        .monospacedDigit()
        .fontWeight(.medium)
    }
}

enum Diff {
    static let addedText = Theme.dyn(0x1f7a3e, 0x98c379)
    static let removedText = Theme.dyn(0xb4373b, 0xe06c75)
    static let addedFill = Theme.dyn(0x2ea043, 0x98c379).opacity(0.14)
    static let removedFill = Theme.dyn(0xd73a49, 0xe06c75).opacity(0.14)
}
