// New project from the phone: walk the computer's folders (GET
// /api/fs/browse, folders only) starting at its home folder, and make the
// one on screen a project (POST /api/workspaces). A folder that already is
// a project just opens it.

import SwiftUI

struct NewProjectSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    /// The project made (or found), once it is in the list.
    var onCreated: (Workspace) -> Void

    /// The folder the stack starts from: home at first, its parent after
    /// "Enclosing Folder" (above the start there is no back button).
    @State private var root: String? = {
        #if DEBUG
        // Headless screenshots: start somewhere other than home.
        if let p = ProcessInfo.processInfo.environment["BINY_DEV_NEWPROJECT_PATH"], !p.isEmpty { return p }
        #endif
        return nil
    }()
    @State private var stack: [String] = []
    @AppStorage("newProject.showHidden") private var showHidden = false
    @State private var creating = false
    @State private var error: String?

    var body: some View {
        NavigationStack(path: $stack) {
            page(root, isRoot: true)
                .id(root ?? "~")
                .navigationDestination(for: String.self) { p in page(p, isRoot: false) }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                }
        }
        .tint(Theme.accent)
        .interactiveDismissDisabled(creating)
        .alert("Couldn't create the project", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(error ?? "")
        }
    }

    /// One folder; an existing project is tagged, and picking it just opens it
    /// (the server hands it back).
    private func page(_ path: String?, isRoot: Bool) -> some View {
        ComputerFolderPage(
            path: path, isRoot: isRoot, showHidden: $showHidden, busy: creating,
            pickTitle: { p in isProject(p) ? "Open Project" : "Use This Folder" },
            mark: { p in isProject(p) ? "Project" : nil },
            onUp: goUp, onHome: goHome, onPick: create,
            onOpen: { stack.append($0) }
        )
    }

    private func isProject(_ path: String) -> Bool {
        app.projectWorkspaces.contains { $0.path == path }
    }

    private func goUp(from listing: FolderListing) {
        guard let parent = listing.parent else { return }
        Haptics.selection()
        if stack.isEmpty {
            root = parent
        } else {
            stack.removeLast()
        }
    }

    private func goHome() {
        Haptics.selection()
        stack = []
        root = nil
    }

    private func create(_ path: String) {
        guard !creating else { return }
        creating = true
        Task {
            defer { creating = false }
            do {
                let ws = try await app.createProject(path: path)
                Haptics.notify(.success)
                dismiss()
                onCreated(ws)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
