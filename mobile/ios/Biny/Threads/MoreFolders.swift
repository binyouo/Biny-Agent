// More folders: besides its own folder (the working directory), a project
// or an agent workspace may span others — a backend and a frontend repo, a
// shared library — and every agent working there is handed them
// (--add-dir). The folders are on the computer, not the phone: typed as a
// path (`~/` is fine), or picked by walking the computer's folders.

import SwiftUI

/// The folders as rows (swipe one away) over a field that adds one. The
/// field's button walks the computer's folders while it is empty, and adds
/// what is typed once it isn't.
struct MoreFoldersSection: View {
    let folders: [String]
    @Binding var typed: String
    /// A header over the rows, where the sheet's title doesn't say it.
    var header: LocalizedStringKey? = nil
    var busy = false
    let onAdd: (String) -> Void
    let onRemove: (String) -> Void
    /// Walks the computer's folders; nil where they can't be walked (a
    /// project on another host).
    var onBrowse: (() -> Void)? = nil

    @FocusState private var focused: Bool

    var body: some View {
        Section {
            ForEach(folders, id: \.self) { f in
                Label {
                    Text(MoreFolders.short(f))
                        .font(.body.monospaced())
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                        .truncationMode(.head)
                } icon: {
                    Image(systemName: "folder").foregroundStyle(Theme.Text.secondary)
                }
                .accessibilityIdentifier("moreFolders.row")
            }
            .onDelete { idx in
                guard !busy else { return }
                for i in idx { onRemove(folders[i]) }
            }
            HStack(spacing: 12) {
                TextField("Add Folder", text: $typed, prompt: Text(verbatim: "~/projects/lib"))
                    .font(.body.monospaced())
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .submitLabel(.done)
                    .focused($focused)
                    .onSubmit(add)
                    .accessibilityIdentifier("moreFolders.field")
                let empty = typed.trimmingCharacters(in: .whitespaces).isEmpty
                if busy {
                    ProgressView().controlSize(.small)
                } else if !empty {
                    Button(action: add) {
                        Image(systemName: "plus.circle.fill").font(.title3)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Add Folder")
                } else if let onBrowse {
                    Button {
                        focused = false
                        onBrowse()
                    } label: {
                        Image(systemName: "folder.badge.plus").foregroundStyle(Theme.Text.secondary)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Choose on Computer")
                }
            }
        } header: {
            if let header { Text(header) }
        }
    }

    private func add() {
        let p = typed.trimmingCharacters(in: .whitespaces)
        guard !p.isEmpty, !busy else { return }
        Haptics.selection()
        onAdd(p)
    }
}

enum MoreFolders {
    /// The home folder as `~`, as the computer's own terminal shows it.
    static func short(_ path: String) -> String {
        path.replacing(/^\/Users\/[^\/]+/, with: "~")
    }

    /// `folders` with `path` added at the end, unless already there.
    static func adding(_ path: String, to folders: [String]) -> [String] {
        folders.contains(path) ? folders : folders + [path]
    }
}

/// A sheet editing the more folders of one project or workspace. Each
/// change is saved at once; the computer's answer (repeats and the main
/// folder dropped, paths made absolute) replaces the list. Done takes a
/// path still in the field as if it had been added.
struct MoreFoldersSheet: View {
    let title: String
    let initial: [String]
    /// The computer walked for Choose on Computer (nil: the one on
    /// screen); `browsable` false hides it.
    var api: BinyAPI?
    var browsable: Bool
    /// Saves the whole list; the list as the computer kept it.
    let save: ([String]) async throws -> [String]

    init(title: String, initial: [String], api: BinyAPI? = nil, browsable: Bool = true, save: @escaping ([String]) async throws -> [String]) {
        self.title = title
        self.initial = initial
        self.api = api
        self.browsable = browsable
        self.save = save
        _folders = State(initialValue: initial)
    }

    @Environment(\.dismiss) private var dismiss
    @State private var folders: [String]
    @State private var typed = ""
    @State private var saving = false
    @State private var error: String?
    @State private var browse: [String] = []
    @State private var detent: PresentationDetent = .medium
    @AppStorage("newProject.showHidden") private var showHidden = false

    var body: some View {
        NavigationStack(path: $browse) {
            Form {
                MoreFoldersSection(
                    folders: folders, typed: $typed, header: "More Folders", busy: saving,
                    onAdd: { p in commit(MoreFolders.adding(p, to: folders), clearsField: true) },
                    onRemove: { p in commit(folders.filter { $0 != p }) },
                    onBrowse: browsable ? { browse = ["~"] } : nil
                )
                if let error {
                    Section { Text(error).foregroundStyle(Theme.Text.destructive) }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", action: finish).fontWeight(.semibold).disabled(saving)
                }
            }
            .navigationDestination(for: String.self) { p in
                ComputerFolderPage(
                    api: api,
                    path: p, isRoot: p == browse.first, showHidden: $showHidden, busy: false,
                    pickTitle: { _ in "Add Folder" },
                    mark: { folders.contains($0) ? "Added" : nil },
                    onUp: { listing in
                        guard let parent = listing.parent, !browse.isEmpty else { return }
                        Haptics.selection()
                        browse[0] = parent
                    },
                    onHome: {
                        Haptics.selection()
                        browse = ["~"]
                    },
                    onPick: { p in
                        browse = []
                        commit(MoreFolders.adding(p, to: folders))
                    },
                    onOpen: { browse.append($0) }
                )
                .id(p)
            }
        }
        .tint(Theme.accent)
        .interactiveDismissDisabled(saving)
        .onChange(of: browse.isEmpty) { _, empty in
            if !empty { detent = .large }
        }
        .presentationDetents([.medium, .large], selection: $detent)
    }

    private func commit(_ next: [String], clearsField: Bool = false, thenDismiss: Bool = false) {
        guard !saving, next != folders || thenDismiss else { return }
        let before = folders
        saving = true
        withAnimation(Motion.snappy) {
            folders = next
            error = nil
        }
        Task {
            defer { saving = false }
            do {
                let saved = try await save(next)
                withAnimation(Motion.snappy) { folders = saved }
                if clearsField { typed = "" }
                if thenDismiss { dismiss() }
            } catch {
                Haptics.notify(.error)
                withAnimation(Motion.snappy) {
                    folders = before
                    self.error = error.localizedDescription
                }
            }
        }
    }

    private func finish() {
        let p = typed.trimmingCharacters(in: .whitespaces)
        if p.isEmpty || folders.contains(p) {
            dismiss()
        } else {
            commit(MoreFolders.adding(p, to: folders), clearsField: true, thenDismiss: true)
        }
    }
}
