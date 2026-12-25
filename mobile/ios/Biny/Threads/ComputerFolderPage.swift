// A folder on the paired computer, walked from the phone (GET
// /api/fs/browse, folders only): its subfolders to step into, and a button
// at the foot that picks it. Used wherever the phone needs a folder on the
// computer — a new project, a new agent workspace — so nobody has to type a
// path on a phone keyboard.

import SwiftUI

struct ComputerFolderPage: View {
    @AppEnvironment private var app
    /// The computer walked: nil for the one on screen.
    var api: BinyAPI? = nil
    /// Nil: the computer's home folder.
    let path: String?
    /// The first page of the walk: "Enclosing Folder" replaces it, as there
    /// is no back button above it.
    let isRoot: Bool
    @Binding var showHidden: Bool
    let busy: Bool
    /// The pick button's title for the folder on screen.
    var pickTitle: (String) -> LocalizedStringKey = { _ in "Use This Folder" }
    /// A folder to set apart in the list (a project, the one already chosen), with its tag.
    var mark: (String) -> LocalizedStringKey? = { _ in nil }
    var onUp: (FolderListing) -> Void
    var onHome: () -> Void
    var onPick: (String) -> Void
    /// Steps into a folder (one just made): the host pushes it.
    var onOpen: (String) -> Void = { _ in }

    @State private var listing: FolderListing?
    @State private var error: String?
    @State private var naming = false
    @State private var newName = ""
    @State private var making = false
    @State private var makeError: String?

    /// Shown as on the computer's own terminal: home as `~`.
    private func display(_ p: String, home: String) -> String {
        if p == home { return "~" }
        if p.hasPrefix(home + "/") { return "~" + p.dropFirst(home.count) }
        return p
    }

    private var title: String {
        guard let listing else { return path.map { ($0 as NSString).lastPathComponent } ?? String(localized: "Home") }
        if listing.path == listing.home { return String(localized: "Home") }
        let last = (listing.path as NSString).lastPathComponent
        return last.isEmpty ? listing.path : last
    }

    var body: some View {
        List {
            if let listing {
                Section {
                    if listing.entries.isEmpty {
                        Text(showHidden ? "No folders inside." : "No folders inside. Hidden folders aren't shown.")
                            .font(.subheadline)
                            .foregroundStyle(Theme.Text.secondary)
                            .listRowBackground(Theme.Surface.cell)
                    }
                    ForEach(listing.entries) { e in
                        NavigationLink(value: e.path) {
                            FolderRow(name: e.name, tag: mark(e.path))
                        }
                        .listRowBackground(Theme.Surface.cell)
                    }
                } header: {
                    Text(display(listing.path, home: listing.home))
                        .font(.footnote.monospaced())
                        .textCase(nil)
                        .lineLimit(2)
                        .truncationMode(.head)
                } footer: {
                    if listing.truncated { Text("Only the first \(listing.entries.count) folders are shown.") }
                }
            } else if let error {
                ContentUnavailableView {
                    Label("Can't open this folder", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("Try Again") { Task { await load() } }
                    if path != nil { Button("Home") { onHome() } }
                }
                .listRowBackground(Color.clear)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    newName = ""
                    naming = true
                } label: {
                    Image(systemName: "folder.badge.plus")
                }
                .accessibilityLabel("New Folder")
                .disabled(listing == nil || listing?.drives == true || making)
            }
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    if isRoot, let listing, listing.parent != nil {
                        Button { onUp(listing) } label: { Label("Enclosing Folder", systemImage: "arrow.up") }
                    }
                    Button { onHome() } label: { Label("Home", systemImage: "house") }
                    Toggle(isOn: $showHidden) { Label("Show Hidden Folders", systemImage: "eye") }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Options")
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let listing {
                Button {
                    onPick(listing.path)
                } label: {
                    Group {
                        if busy {
                            ProgressView().tint(.white)
                        } else {
                            Text(pickTitle(listing.path))
                        }
                    }
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent).foregroundStyle(Theme.Palette.primaryForeground)
                .disabled(busy)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.bottom, 8)
                .padding(.top, 8)
                .frame(maxWidth: .infinity)
                .background(Theme.Surface.grouped.ignoresSafeArea(edges: .bottom))
            }
        }
        .task(id: showHidden) { await load() }
        .alert("New Folder", isPresented: $naming) {
            TextField("Name", text: $newName)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button("Create") { Task { await makeFolder() } }
                .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .alert("Couldn't create the folder", isPresented: Binding(get: { makeError != nil }, set: { if !$0 { makeError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(makeError ?? "")
        }
    }

    /// Makes the folder named in the alert here, then steps into it: a new
    /// folder is made to be picked.
    private func makeFolder() async {
        let name = newName.trimmingCharacters(in: .whitespaces)
        guard let api = api ?? app.api, let here = listing?.path, !name.isEmpty, !making else { return }
        making = true
        defer { making = false }
        do {
            let made = try await api.createFolder(in: here, name: name)
            Haptics.selection()
            await load()
            onOpen(made)
        } catch {
            makeError = error.localizedDescription
        }
    }

    private func load() async {
        guard let api = api ?? app.api else {
            error = String(localized: "Not connected to your computer.")
            return
        }
        error = nil
        do {
            let l = try await api.browseFolders(listing?.path ?? path, showHidden: showHidden)
            listing = l
        } catch {
            if error.isCancellation { return }
            if listing == nil { self.error = error.localizedDescription }
        }
    }
}

private struct FolderRow: View {
    let name: String
    let tag: LocalizedStringKey?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: tag != nil ? "folder.fill" : "folder")
                .font(.system(size: 15))
                .foregroundStyle(tag != nil ? Theme.accent : Theme.Text.secondary)
                .frame(width: 22)
            Text(name)
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let tag {
                Text(tag)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
            }
        }
    }
}
