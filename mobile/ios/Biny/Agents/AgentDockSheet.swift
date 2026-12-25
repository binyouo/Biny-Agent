// The herdr chat's dock (AgentDockModel) as a sheet, laid out as a thread's
// WorkspaceSheet: a segmented picker over Files · Changes · Git · Terminal
// · Outputs.

import SwiftUI

enum AgentDockRoute: Hashable {
    /// A file's diff in git, staged or not.
    case git(GitFile)
    /// The edits the chat (or a subagent, by its call's id) made to a file,
    /// by its path on the computer.
    case changes(path: String, subagent: String?)
}

enum AgentDockPath: Hashable {
    case workspace(WorkspaceRoute)
    case dock(AgentDockRoute)
}

extension GitFile: Hashable {
    func hash(into h: inout Hasher) { h.combine(id) }
}

struct AgentDockSheet: View {
    @Bindable var model: AgentDockModel
    /// The folder's name, for the title.
    let title: String
    @State var tab: Tab = .files
    @Environment(\.dismiss) private var dismiss
    @State private var path: [AgentDockPath] = []
    @State private var lightbox = Lightbox()
    @AppEnvironment private var app

    enum Tab: String, CaseIterable {
        case files, changes, git, terminal, outputs
        var label: String {
            switch self {
            case .files: String(localized: "Files")
            case .changes: String(localized: "Changes")
            case .git: String(localized: "Git")
            case .terminal: String(localized: "Terminal")
            case .outputs: String(localized: "Outputs")
            }
        }

        var feature: Feature? {
            switch self {
            case .files: nil
            case .changes, .git: .git
            case .terminal: .terminal
            case .outputs: .outputs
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
                case .files: AgentDockFiles(model: model)
                case .changes: AgentDockChanges(model: model)
                case .git: AgentDockGit(model: model)
                case .terminal: AgentDockTerminal(model: model)
                case .outputs: AgentDockOutputs(model: model)
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                Picker("Section", selection: $tab) {
                    ForEach(tabs, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 6)
                .padding(.bottom, 8)
                .background(Theme.Surface.background)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        if tab == .files {
                            Toggle("Show Hidden Files", isOn: Bindable(model.files).showHidden)
                        }
                        Button {
                            Task { await refresh() }
                        } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }.fontWeight(.semibold)
                }
            }
            .navigationDestination(for: AgentDockPath.self) { dest in
                switch dest {
                case .workspace(.folder(let p)):
                    FolderView(ws: model.files, folder: p, route: AgentDockPath.workspace).id(p)
                case .workspace(.file(let p)), .workspace(.changes(let p)):
                    FilePreviewView(ws: model.files, path: p).id(p)
                case .dock(.git(let f)):
                    AgentDockGitDiff(model: model, file: f).id(f.id)
                case .dock(.changes(let p, let sub)):
                    AgentDockFileChanges(model: model, path: p, subagent: sub).id("\(p)|\(sub ?? "")")
                }
            }
        }
        .tint(Theme.accent)
        .environment(lightbox)
        .fullScreenCover(item: $lightbox.item) { item in
            ImageLightboxView(item: item, dismiss: { lightbox.item = nil })
                .presentationBackground(.clear)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.hidden)
        .onChange(of: tab) { _, _ in
            Haptics.selection()
            if !path.isEmpty { path = [] }
        }
        .onChange(of: path) { _, next in
            let clean = WorkspaceNavigation.dedupedConsecutive(next)
            if clean != next { path = clean }
        }
        .task { await model.resolve() }
        .task { await model.loadHistory() }
        .task { await model.files.loadFiles() }
        .alert("Couldn't do that", isPresented: Binding(get: { model.failure != nil }, set: { if !$0 { model.failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.failure ?? "")
        }
    }

    private func refresh() async {
        switch tab {
        case .files: await model.files.loadFiles()
        case .changes, .outputs: await model.loadHistory()
        case .git:
            await model.resolve()
            await model.refreshGit()
        case .terminal:
            await model.resolve()
            await model.loadTerminals()
        }
    }
}

// MARK: - Files

private struct AgentDockFiles: View {
    let model: AgentDockModel

    var body: some View {
        FolderView(ws: model.files, folder: nil, route: AgentDockPath.workspace)
    }
}

// MARK: - Changes

/// Every edit the chat made, by file, in the order made (PM-209: an op
/// log, never one write per path).
private struct AgentDockChanges: View {
    let model: AgentDockModel

    var body: some View {
        let changes = model.changes(model.items)
        Group {
            if changes.isEmpty && !model.historyLoaded {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if changes.isEmpty {
                ContentUnavailableView("No changes yet", systemImage: "pencil.line",
                                       description: Text("Files the agent writes or edits in this chat will show up here."))
            } else {
                List {
                    let files = changes.files
                    HStack(spacing: 8) {
                        DiffCount(added: changes.added, removed: changes.removed)
                        Text("in \(files.count) file\(files.count == 1 ? "" : "s")")
                            .foregroundStyle(.secondary)
                    }
                    .font(.footnote)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: Theme.Spacing.gutter, bottom: 6, trailing: Theme.Spacing.gutter))
                    // Newest first, as the desktop lists them.
                    ForEach(files.reversed()) { file in
                        NavigationLink(value: AgentDockPath.dock(.changes(path: AgentDockPaths.resolve(file.path, cwd: model.cwd), subagent: nil))) {
                            AgentDockFileRow(name: file.name,
                                             folder: AgentDockPaths.relative(AgentDockPaths.resolve(file.folder, cwd: model.cwd), to: model.cwd),
                                             detail: file.changes.count > 1 ? String(localized: "\(file.changes.count) changes") : nil) {
                                DiffCount(added: file.added, removed: file.removed).font(.footnote)
                            }
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .refreshable { await model.loadHistory() }
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
    }
}

/// A file's row: its glyph, name and folder, with `trailing` at the end.
private struct AgentDockFileRow<Trailing: View>: View {
    let name: String
    let folder: String
    var detail: String? = nil
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 12) {
            FileGlyph(kind: .of(name: name, isDirectory: false))
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.body).lineLimit(1).truncationMode(.middle)
                if !folder.isEmpty || detail != nil {
                    HStack(spacing: 6) {
                        if !folder.isEmpty { PathLine(folder) }
                        if let detail {
                            if !folder.isEmpty { Text(verbatim: "·") }
                            Text(detail).lineLimit(1).fixedSize()
                        }
                    }
                    .font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            trailing()
        }
        .padding(.vertical, 6)
    }
}

/// One file's edits, each as its own diff, oldest first.
private struct AgentDockFileChanges: View {
    let model: AgentDockModel
    let path: String
    let subagent: String?

    /// Lines drawn per change; past it a line says how many more.
    private static let rowCap = 400

    private var file: AgentTurnChanges.File? {
        let items = subagent == nil ? model.items : (model.subagent?.items ?? [])
        let changes = subagent == nil ? model.changes(items) : AgentTurnChanges(items.compactMap(\.tool))
        return changes.files.first { AgentDockPaths.resolve($0.path, cwd: model.cwd) == path }
    }

    var body: some View {
        let file = self.file
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let file {
                    ForEach(Array(file.changes.enumerated()), id: \.offset) { _, change in
                        let rows = LineDiff.rows(LineDiff.diff(change.old, change.new))
                        DiffView(rows: Array(rows.prefix(Self.rowCap)), path: file.path, old: change.old, new: change.new)
                        if rows.count > Self.rowCap {
                            Text("\(rows.count - Self.rowCap) more lines")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 12)
            .readableColumn()
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .navigationTitle(HerdrSent.name(path))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let file {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text(HerdrSent.name(path)).font(.headline).lineLimit(1)
                        DiffCount(added: file.added, removed: file.removed).font(.caption)
                    }
                }
            }
            if AgentDockPaths.isInside(path, model.cwd) {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: AgentDockPath.workspace(.file(AgentDockPaths.relative(path, to: model.cwd)))) {
                        Image(systemName: "doc.text")
                    }
                    .accessibilityLabel("Open File")
                }
            }
        }
    }
}

// MARK: - Git

private struct AgentDockGit: View {
    @Bindable var model: AgentDockModel
    @State private var discarding: GitFile?
    @FocusState private var messageFocused: Bool

    var body: some View {
        Group {
            if !model.resolved {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.workspaceMissing {
                ContentUnavailableView("No folder", systemImage: "folder.badge.questionmark",
                                       description: Text("This agent's folder isn't on the computer."))
            } else if let status = model.status {
                if status.isRepo {
                    list(status)
                } else {
                    ContentUnavailableView("Not a git repository", systemImage: "arrow.triangle.branch")
                }
            } else if let error = model.statusError {
                ContentUnavailableView("Couldn't read git", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .task(id: model.workspaceId) {
            // As the desktop's Commit tab: read again every 5s while shown.
            while !Task.isCancelled, model.workspaceId != nil {
                await model.refreshGit()
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .confirmationDialog(discarding.map { String(localized: "Discard changes to \($0.name)?") } ?? "",
                            isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } }),
                            titleVisibility: .visible, presenting: discarding) { f in
            Button("Discard Changes", role: .destructive) {
                Haptics.notify(.warning)
                Task { await model.discard(f) }
            }
        } message: { f in
            Text(f.status == .untracked ? "The file will be deleted. This can't be undone." : "This can't be undone.")
        }
    }

    // Calm at a glance (the user, of the first cut: "这个页面太丑了"): the
    // branch on one quiet line, the commit field only once something is
    // staged — a composer with its button inside, never a wall of disabled
    // controls — and the files as single lines led by git's letter.
    private func list(_ status: GitStatus) -> some View {
        List {
            branchRow(status)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 4, trailing: Theme.Spacing.gutter))
            if !status.staged.isEmpty || !model.message.isEmpty {
                commitBox(status)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: Theme.Spacing.gutter, bottom: 8, trailing: Theme.Spacing.gutter))
                    .transition(.opacity)
            }
            if status.isClean {
                Label("No uncommitted changes", systemImage: "checkmark.circle")
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 28)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            if !status.conflicted.isEmpty {
                section("Conflicts", status.conflicted, all: nil)
            }
            if !status.staged.isEmpty {
                section("Staged Changes", status.staged, all: ("Unstage All", { await model.unstageAll() }))
            }
            if !status.unstaged.isEmpty {
                section("Changes", status.unstaged, all: ("Stage All", { await model.stageAll() }))
            }
            if !model.commits.isEmpty {
                Section {
                    ForEach(model.commits) { c in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(c.subject).font(.subheadline).lineLimit(1)
                            Spacer(minLength: 8)
                            if let d = c.date {
                                Text(d, format: .relative(presentation: .named))
                                    .font(.caption)
                                    .foregroundStyle(Theme.Text.tertiary)
                                    .lineLimit(1)
                                    .fixedSize()
                            }
                            Text(c.shortHash)
                                .font(.caption.monospaced())
                                .foregroundStyle(Theme.Text.tertiary)
                                .fixedSize()
                        }
                        .frame(minHeight: 36)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                    }
                } header: {
                    header("Commits")
                }
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(0)
        .environment(\.defaultMinListHeaderHeight, 0)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await model.refreshGit() }
        .animation(.easeOut(duration: 0.2), value: status.staged.isEmpty)
    }

    private func header(_ title: LocalizedStringKey, count: Int? = nil) -> some View {
        HStack(spacing: 6) {
            Text(title)
            if let count { Text("\(count)").monospacedDigit().foregroundStyle(Theme.Text.tertiary) }
        }
        .font(.footnote.weight(.semibold))
        .foregroundStyle(Theme.Text.secondary)
        .textCase(nil)
    }

    private func section(_ title: LocalizedStringKey, _ files: [GitFile], all: (LocalizedStringKey, () async -> Void)?) -> some View {
        Section {
            ForEach(files) { f in
                GitFileLine(file: f, busy: model.busy.contains(f.id))
                    // The row opens the diff; a hidden link keeps the
                    // chevron out of every line.
                    .background(NavigationLink(value: AgentDockPath.dock(.git(f))) { EmptyView() }.opacity(0))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if f.staged {
                            Button("Unstage", systemImage: "minus") { Task { await model.unstage(f) } }.tint(.orange)
                        } else {
                            Button("Stage", systemImage: "plus") { Task { await model.stage(f) } }.tint(.green)
                        }
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if !f.staged {
                            Button("Discard", systemImage: "arrow.uturn.backward", role: .destructive) { discarding = f }
                        }
                    }
                    .contextMenu {
                        if f.staged {
                            Button("Unstage", systemImage: "minus") { Task { await model.unstage(f) } }
                        } else {
                            Button("Stage", systemImage: "plus") { Task { await model.stage(f) } }
                            Button("Discard Changes", systemImage: "arrow.uturn.backward", role: .destructive) { discarding = f }
                        }
                    }
            }
        } header: {
            HStack {
                header(title, count: files.count)
                Spacer()
                if let all {
                    Button(all.0) {
                        Haptics.selection()
                        Task { await all.1() }
                    }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.accent)
                    .disabled(model.busy.contains("all"))
                }
            }
            .padding(.top, 10)
            .padding(.bottom, 2)
        }
    }

    private func branchRow(_ status: GitStatus) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.triangle.branch")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
            Text(status.branch ?? String(localized: "No branch"))
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .truncationMode(.middle)
            if status.ahead > 0 || status.behind > 0 {
                HStack(spacing: 4) {
                    if status.ahead > 0 { Text(verbatim: "↑\(status.ahead)") }
                    if status.behind > 0 { Text(verbatim: "↓\(status.behind)") }
                }
                .font(.caption.monospacedDigit())
                .foregroundStyle(Theme.Text.tertiary)
            }
            Spacer(minLength: 8)
            if model.busy.contains("push") || model.busy.contains("pull") || model.busy.contains("fetch") {
                Spinner(size: .small)
            } else if status.behind > 0 {
                syncButton("Pull", "arrow.down") { await model.pull() }
            } else if status.ahead > 0 || (status.upstream == nil && status.branch != nil && !model.commits.isEmpty) {
                syncButton("Push", "arrow.up") { await model.push() }
            }
            Menu {
                Button("Pull", systemImage: "arrow.down") { Task { await model.pull() } }
                Button(status.upstream == nil ? "Push and Set Upstream" : "Push", systemImage: "arrow.up") { Task { await model.push() } }
                Button("Fetch", systemImage: "arrow.triangle.2.circlepath") { Task { await model.fetch() } }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Sync")
        }
        .frame(minHeight: 32)
    }

    /// Pull or Push, as a small tinted capsule: what the branch needs next.
    private func syncButton(_ title: LocalizedStringKey, _ symbol: String, _ action: @escaping () async -> Void) -> some View {
        Button {
            Haptics.selection()
            Task { await action() }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.caption.weight(.bold))
                Text(title).font(.footnote.weight(.semibold))
            }
            .foregroundStyle(Theme.accent)
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(Theme.accent.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func commitBox(_ status: GitStatus) -> some View {
        let generating = model.busy.contains("generate")
        let committing = model.busy.contains("commit")
        let staged = !status.staged.isEmpty
        return HStack(alignment: .bottom, spacing: 4) {
            TextField("Commit message", text: $model.message, axis: .vertical)
                .lineLimit(1...6)
                .font(.subheadline)
                .focused($messageFocused)
                .disabled(generating || committing)
                .opacity(generating ? 0.5 : 1)
                .padding(.vertical, 7)
            Button {
                Haptics.selection()
                Task { await model.generateMessage() }
            } label: {
                Group {
                    if generating { Spinner(size: .small) } else { Image(systemName: "sparkles") }
                }
                .font(.subheadline.weight(.medium))
                .frame(width: 32, height: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(staged ? Theme.accent : Theme.Text.tertiary)
            .disabled(!staged || generating || committing)
            .accessibilityLabel("Generate commit message with AI")
            Button {
                messageFocused = false
                Task {
                    if await model.commit() { Haptics.notify(.success) }
                }
            } label: {
                Group {
                    if committing { Spinner(size: .mini, tint: Theme.Palette.primaryForeground) } else { Image(systemName: "checkmark") }
                }
                .font(.footnote.weight(.bold))
                .foregroundStyle(model.canCommit || committing ? Theme.Palette.primaryForeground : Theme.Text.tertiary)
                .frame(width: 32, height: 32)
                .background(model.canCommit || committing ? Theme.accent : Theme.Surface.separator.opacity(0.6), in: Circle())
                .animation(.easeOut(duration: 0.15), value: model.canCommit)
            }
            .buttonStyle(.plain)
            .disabled(!model.canCommit)
            .accessibilityLabel("Commit")
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(Theme.Surface.composer, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// One changed file on one line: git's letter, the name, then its folder.
private struct GitFileLine: View {
    let file: GitFile
    let busy: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Group {
                if busy { Spinner(size: .mini) } else { GitStatusLetter(file: file) }
            }
            .frame(width: 16)
            Text(file.name)
                .font(.subheadline)
                .lineLimit(1)
                .truncationMode(.middle)
                .layoutPriority(1)
            if !file.folder.isEmpty {
                Text(file.folder)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.tertiary)
                    .lineLimit(1)
                    .truncationMode(.head)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 40)
        .contentShape(Rectangle())
    }
}

/// git's one letter for what happened to the file, in its colour.
private struct GitStatusLetter: View {
    let file: GitFile

    var body: some View {
        Text(file.letter)
            .font(.footnote.weight(.semibold).monospaced())
            .foregroundStyle(color)
            .frame(minWidth: 16)
    }

    private var color: Color {
        switch file.status {
        case .added, .untracked: Diff.addedText
        case .deleted: Diff.removedText
        case .renamed, .copied: Theme.accent
        case .modified: Theme.Status.waiting
        }
    }
}

/// A file's diff in git, with staging at hand.
private struct AgentDockGitDiff: View {
    let model: AgentDockModel
    let file: GitFile
    @Environment(\.dismiss) private var dismiss
    @State private var rows: [LineDiff.Row]?
    @State private var error: String?
    @State private var discarding = false

    private static let rowCap = 2000

    var body: some View {
        Group {
            if let rows, !rows.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        DiffView(rows: Array(rows.prefix(Self.rowCap)), path: file.path)
                        if rows.count > Self.rowCap {
                            Text("\(rows.count - Self.rowCap) more lines")
                                .font(.caption)
                                .foregroundStyle(Theme.Text.tertiary)
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, 12)
                    .readableColumn()
                }
            } else if rows != nil {
                ContentUnavailableView("No changes to show", systemImage: "doc", description: Text("It may be a binary file."))
            } else if let error {
                ContentUnavailableView("Couldn't load the diff", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .navigationTitle(file.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if file.staged {
                    Button("Unstage") {
                        Task { await model.unstage(file); dismiss() }
                    }
                } else {
                    Menu {
                        Button("Stage", systemImage: "plus") { Task { await model.stage(file); dismiss() } }
                        Button("Discard Changes", systemImage: "arrow.uturn.backward", role: .destructive) { discarding = true }
                    } label: {
                        Text("Stage")
                    } primaryAction: {
                        Task { await model.stage(file); dismiss() }
                    }
                }
            }
        }
        .confirmationDialog(String(localized: "Discard changes to \(file.name)?"), isPresented: $discarding, titleVisibility: .visible) {
            Button("Discard Changes", role: .destructive) {
                Haptics.notify(.warning)
                Task { await model.discard(file); dismiss() }
            }
        } message: {
            Text(file.status == .untracked ? "The file will be deleted. This can't be undone." : "This can't be undone.")
        }
        .task(id: file.id) {
            do {
                let text = try await model.diff(file)
                rows = UnifiedDiff.rows(text)
            } catch {
                if !error.isCancellation { self.error = error.localizedDescription }
            }
        }
    }
}

// MARK: - Terminal

private struct AgentDockTerminal: View {
    let model: AgentDockModel

    var body: some View {
        if model.resolved {
            TerminalTabView(ws: model)
        } else {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.Surface.background)
        }
    }
}

// MARK: - Outputs

/// The files the chat made, by day, and a picker for a subagent's own.
private struct AgentDockOutputs: View {
    @Bindable var model: AgentDockModel

    var body: some View {
        let main = model.outputs(model.items)
        let picked = main.subagents.first { $0.id == model.pickedSubagent }
        let files = picked == nil ? main.files : HerdrOutputs(model.subagent?.items ?? [], cwd: model.cwd).files
        List {
            if files.isEmpty {
                empty(picked)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            } else {
                ForEach(HerdrOutputs.days(files), id: \.day) { group in
                    Section {
                        ForEach(group.files) { f in row(f, subagent: picked?.id) }
                    } header: {
                        dayTitle(group.day)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .textCase(nil)
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        // Above the list rather than a row of it: a List row takes a Menu's
        // taps as its own, and the transcript growing redraws the rows.
        .safeAreaInset(edge: .top, spacing: 0) {
            if !main.subagents.isEmpty {
                HStack {
                    picker(main.subagents, picked: picked)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 2)
                .padding(.bottom, 4)
                .background(Theme.Surface.background)
            }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .refreshable { await model.loadHistory() }
        .task(id: model.pickedSubagent) {
            guard model.pickedSubagent != nil, let sub = model.subagent else { return }
            await sub.run(model.backend)
        }
    }

    @ViewBuilder private func dayTitle(_ day: Date?) -> some View {
        if let day {
            if Calendar.current.isDateInToday(day) {
                Text("Today")
            } else if Calendar.current.isDateInYesterday(day) {
                Text("Yesterday")
            } else {
                Text(day, format: .dateTime.weekday(.wide).month().day())
            }
        } else {
            Text("Earlier")
        }
    }

    @ViewBuilder private func empty(_ picked: HerdrOutputs.Subagent?) -> some View {
        if let picked, let sub = model.subagent, sub.phase == .loading, sub.items.isEmpty {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40)
        } else if let picked, picked.tool.done, let result = picked.tool.result, !result.isEmpty {
            // A subagent that wrote nothing: its answer is what it made.
            Text(result)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        } else if !model.historyLoaded && picked == nil {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40)
        } else {
            ContentUnavailableView("No files yet", systemImage: "tray",
                                   description: Text("Files the agent writes, edits or sends show up here."))
        }
    }

    private func picker(_ subs: [HerdrOutputs.Subagent], picked: HerdrOutputs.Subagent?) -> some View {
        Menu {
            Picker("Show outputs of", selection: Binding(get: { model.pickedSubagent }, set: { model.pick($0) })) {
                Text("Main").tag(String?.none)
                ForEach(subs) { s in
                    Label {
                        Text(s.title)
                        if let kind = s.kind { Text(kind) }
                    } icon: {
                        Image(systemName: s.running ? "circle.dotted" : s.failed ? "xmark.circle" : "person.crop.circle")
                    }
                    .tag(Optional(s.id))
                }
            }
        } label: {
            HStack(spacing: 6) {
                if picked?.running == true { ProgressView().controlSize(.mini) }
                Text(picked?.title ?? String(localized: "Main"))
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .accessibilityHidden(true)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Text.primary)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background(Theme.Surface.composer, in: Capsule())
        }
        .accessibilityIdentifier("dock.outputs.picker")
    }

    @ViewBuilder private func row(_ f: HerdrOutputs.File, subagent: String?) -> some View {
        let folder = AgentDockPaths.relative((f.path as NSString).deletingLastPathComponent, to: model.cwd)
        Group {
            if AgentDockPaths.isInside(f.path, model.cwd) {
                NavigationLink(value: AgentDockPath.workspace(.file(AgentDockPaths.relative(f.path, to: model.cwd)))) {
                    AgentDockFileRow(name: f.name, folder: folder) { trailing(f) }
                }
            } else if f.sent {
                SentFileCard(name: f.name, route: HerdrSent.url(pane: model.paneID, path: f.path), detail: folder.isEmpty ? nil : folder, row: true)
                    .padding(.vertical, 6)
            } else if f.changed {
                NavigationLink(value: AgentDockPath.dock(.changes(path: f.path, subagent: subagent))) {
                    AgentDockFileRow(name: f.name, folder: folder) { trailing(f) }
                }
            } else {
                AgentDockFileRow(name: f.name, folder: folder) { trailing(f) }
            }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.gutter, bottom: 0, trailing: Theme.Spacing.gutter))
    }

    @ViewBuilder private func trailing(_ f: HerdrOutputs.File) -> some View {
        if f.changed && (f.added > 0 || f.removed > 0) {
            DiffCount(added: f.added, removed: f.removed).font(.footnote)
        } else if f.sent {
            Image(systemName: "paperplane").font(.footnote).foregroundStyle(Theme.Text.tertiary)
        }
    }
}
