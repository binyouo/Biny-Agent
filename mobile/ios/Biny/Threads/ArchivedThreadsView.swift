// Archived: chats archived on the computer (`metadata.gtdStatus`
// "archived"). The desktop keeps them off Chats and Projects; so does the
// list here, and they are all on this page, newest first, to open or bring
// back (Discord: Shrimp). GTD lists them under its Archived section too.

import SwiftUI

struct ArchivedThreadsView: View {
    @AppEnvironment private var app
    @State private var query = ""

    private var chats: [ChatThread] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return app.threads
            .filter(\.isArchived)
            .filter { t in
                q.isEmpty || t.displayTitle.localizedCaseInsensitiveContains(q)
                    || (app.workspace(for: t)?.displayName.localizedCaseInsensitiveContains(q) ?? false)
            }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    var body: some View {
        List {
            if chats.isEmpty {
                ContentUnavailableView(query.isEmpty ? "No archived chats" : "No results",
                                       systemImage: query.isEmpty ? "archivebox" : "magnifyingglass",
                                       description: query.isEmpty ? nil : Text("Try another search."))
                    .listRowBackground(Color.clear)
            } else {
                Section {
                    ForEach(chats) { t in
                        NavigationLink(value: t.id) {
                            ThreadRow(thread: t, project: app.workspace(for: t)?.displayName, favoritePending: app.pendingFavorites[t.id])
                        }
                        .listRowInsets(EdgeInsets(top: 9, leading: Theme.Spacing.gutter, bottom: 9, trailing: Theme.Spacing.gutter))
                        .contextMenu {
                            Button { unarchive(t) } label: { Label("Unarchive", systemImage: "tray.and.arrow.up") }
                            Button(role: .destructive) { Task { await app.deleteThread(t.id) } } label: { Label("Delete", systemImage: "trash") }
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                            Button { unarchive(t) } label: { Label("Unarchive", systemImage: "tray.and.arrow.up") }
                                .tint(Theme.Swipe.pin)
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped.ignoresSafeArea())
        .searchable(text: $query, prompt: "Search")
        .navigationTitle("Archived")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func unarchive(_ t: ChatThread) {
        Haptics.selection()
        Task { await app.unarchiveThread(t.id) }
    }
}
