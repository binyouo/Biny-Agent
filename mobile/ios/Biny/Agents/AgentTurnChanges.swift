// What one finished turn changed, read from its edit tool calls. Every
// agent's edits reach the phone in Claude Code's shapes (Edit, MultiEdit,
// Write) or as Codex's apply_patch, so the transcript alone says how many
// lines a turn added and removed, from any Mac. The turn's footer shows
// "+N −M"; a tap lists the files with their diffs.

import SwiftUI

struct AgentTurnChanges: Equatable {
    struct Change: Equatable {
        var old: String
        var new: String
    }

    struct File: Equatable, Identifiable {
        var path: String
        var changes: [Change] = []
        var added = 0
        var removed = 0
        var id: String { path }
        var name: String { (path as NSString).lastPathComponent }
        var folder: String { (path as NSString).deletingLastPathComponent }
    }

    private(set) var files: [File] = []
    var added: Int { files.reduce(0) { $0 + $1.added } }
    var removed: Int { files.reduce(0) { $0 + $1.removed } }
    var isEmpty: Bool { files.isEmpty }

    /// The tool calls a turn's changes are read from: done and not failed.
    static func counts(_ tool: HerdrToolCall) -> Bool {
        tool.done && !tool.isError && ["Edit", "MultiEdit", "Write", "apply_patch"].contains(tool.name)
    }

    init(_ tools: [HerdrToolCall]) {
        for tool in tools where Self.counts(tool) {
            switch tool.name {
            case "Edit":
                record(tool.string("file_path"), old: tool.string("old_string") ?? "", new: tool.string("new_string") ?? "")
            case "MultiEdit":
                for e in tool.input["edits"]?.array ?? [] {
                    record(e["file_path"]?.string ?? tool.string("file_path"), old: e["old_string"]?.string ?? "", new: e["new_string"]?.string ?? "")
                }
            case "Write":
                record(tool.string("file_path"), old: "", new: tool.string("content") ?? "")
            case "apply_patch":
                for hunk in Self.patch(tool.string("patch") ?? "") { record(hunk.path, old: hunk.old, new: hunk.new) }
            default:
                break
            }
        }
    }

    private mutating func record(_ path: String?, old: String, new: String) {
        guard let path, !path.isEmpty, old != new else { return }
        let c = LineDiff.counts(old, new)
        let i = files.firstIndex { $0.path == path } ?? {
            files.append(File(path: path))
            return files.count - 1
        }()
        files[i].changes.append(Change(old: old, new: new))
        files[i].added += c.added
        files[i].removed += c.removed
    }

    /// Codex's patch format: `*** Add File: p`, `*** Update File: p` and
    /// `*** Delete File: p` headers, hunks after `@@`, lines marked ` `, `-`
    /// or `+`. Each hunk as the old and new text it swaps.
    static func patch(_ text: String) -> [(path: String, old: String, new: String)] {
        var out: [(path: String, old: String, new: String)] = []
        var path: String?
        var old: [Substring] = [], new: [Substring] = []
        func flush() {
            if let path, !(old.isEmpty && new.isEmpty) {
                out.append((path, old.joined(separator: "\n"), new.joined(separator: "\n")))
            }
            old = []; new = []
        }
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.hasPrefix("*** ") {
                flush()
                for header in ["*** Add File: ", "*** Update File: ", "*** Delete File: "] where line.hasPrefix(header) {
                    path = String(line.dropFirst(header.count)).trimmingCharacters(in: .whitespaces)
                }
                if line.hasPrefix("*** Move to: ") {
                    path = String(line.dropFirst("*** Move to: ".count)).trimmingCharacters(in: .whitespaces)
                }
                continue
            }
            guard path != nil else { continue }
            if line.hasPrefix("@@") { flush(); continue }
            if line.hasPrefix("+") { new.append(line.dropFirst()) }
            else if line.hasPrefix("-") { old.append(line.dropFirst()) }
            else {
                let context = line.hasPrefix(" ") ? line.dropFirst() : line
                old.append(context); new.append(context)
            }
        }
        flush()
        return out
    }

    /// Turns already read, by their tool calls: a finished turn never
    /// changes, and the transcript redraws on every streamed token.
    @MainActor private static var cache: [String: AgentTurnChanges] = [:]

    @MainActor static func of(_ tools: [HerdrToolCall]) -> AgentTurnChanges {
        let key = tools.map(\.id).joined(separator: "|")
        if let hit = cache[key] { return hit }
        if cache.count > 400 { cache.removeAll() }
        let changes = AgentTurnChanges(tools)
        cache[key] = changes
        return changes
    }
}

/// "+N −M ›" at the end of a turn's footer, opening the turn's changes.
/// The footer presents the sheet, outside its caption font and tertiary
/// colour, which a sheet would otherwise inherit.
struct AgentTurnChangesButton: View {
    let changes: AgentTurnChanges
    @Binding var showing: Bool

    var body: some View {
        Button {
            showing = true
        } label: {
            HStack(spacing: 4) {
                DiffCount(added: changes.added, removed: changes.removed)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Theme.Text.tertiary)
            }
            .frame(minHeight: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Changes"))
        .accessibilityValue(Text(verbatim: "+\(changes.added) −\(changes.removed)"))
    }
}

struct AgentTurnChangesSheet: View {
    let changes: AgentTurnChanges
    @Environment(\.dismiss) private var dismiss
    @State private var open: Set<String>

    init(changes: AgentTurnChanges) {
        self.changes = changes
        // Every file starts folded: the list first, a diff a tap away.
        _open = State(initialValue: [])
    }

    /// Lines drawn per change; past it a line says how many more.
    private static let rowCap = 400

    var body: some View {
        NavigationStack {
            ScrollView {
                // An open file's name stays pinned at the top while its diff
                // scrolls under it, until the next file's name pushes it off:
                // deep in a long diff, which file it is stays in sight.
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    ForEach(changes.files) { file in
                        Section {
                            if open.contains(file.id) {
                                VStack(alignment: .leading, spacing: 8) {
                                    ForEach(Array(file.changes.enumerated()), id: \.offset) { _, change in
                                        diff(change, path: file.path)
                                    }
                                }
                                .padding(.bottom, 8)
                            }
                        } header: {
                            header(file)
                                .padding(.vertical, 8)
                                // Opaque, so the diff passing under it is hidden.
                                .background(Theme.Surface.background)
                        }
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, 4)
                .readableColumn()
            }
            .background(Theme.Surface.background.ignoresSafeArea())
            .navigationTitle("Changes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text("Changes").font(.headline)
                        DiffCount(added: changes.added, removed: changes.removed).font(.caption)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func header(_ file: AgentTurnChanges.File) -> some View {
        Button {
            withAnimation(Motion.snappy) {
                if open.contains(file.id) { open.remove(file.id) } else { open.insert(file.id) }
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Theme.Text.tertiary)
                    .rotationEffect(.degrees(open.contains(file.id) ? 90 : 0))
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.Text.primary).lineLimit(1)
                    if !file.folder.isEmpty {
                        PathLine(file.folder).font(.caption).foregroundStyle(Theme.Text.secondary)
                    }
                }
                Spacer(minLength: 8)
                DiffCount(added: file.added, removed: file.removed).font(.footnote)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func diff(_ change: AgentTurnChanges.Change, path: String) -> some View {
        TurnChangeDiff(change: change, path: path, rowCap: Self.rowCap)
    }
}

/// One change's diff, worked out off the main thread: diffed in the
/// sheet's body, a big edit held the main thread on every redraw while the
/// sheet was open (Discord: tuantuantrader).
private struct TurnChangeDiff: View {
    let change: AgentTurnChanges.Change
    let path: String
    let rowCap: Int
    @State private var rows: (key: Int, rows: [LineDiff.Row], total: Int)?

    private var key: Int {
        var h = Hasher()
        h.combine(change.old); h.combine(change.new)
        return h.finalize()
    }

    var body: some View {
        let key = key
        Group {
            if let rows, rows.key == key {
                DiffView(rows: rows.rows, path: path, old: change.old, new: change.new)
                if rows.total > rowCap {
                    Text("\(rows.total - rowCap) more lines")
                        .font(.caption)
                        .foregroundStyle(Theme.Text.tertiary)
                }
            } else {
                ProgressView()
                    .controlSize(.small)
                    .frame(maxWidth: .infinity, minHeight: 48)
            }
        }
        .task(id: key) {
            if rows?.key == key { return }
            let old = change.old, new = change.new, cap = rowCap
            let out = await Task.detached(priority: .userInitiated) { () -> ([LineDiff.Row], Int) in
                let all = LineDiff.rows(LineDiff.diff(old, new))
                return (Array(all.prefix(cap)), all.count)
            }.value
            guard !Task.isCancelled else { return }
            rows = (key, out.0, out.1)
        }
    }
}
