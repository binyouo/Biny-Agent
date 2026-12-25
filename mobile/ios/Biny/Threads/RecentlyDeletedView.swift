// Recently Deleted: chats deleted on the list stay on the Mac for 30 days
// (GET /api/trash/threads), to restore or delete for good before then.
// Reached from the last row of the chat list.

import SwiftUI

/// One entry of GET /api/trash/threads.
struct DeletedThread: Identifiable, Equatable {
    let id: String
    let title: String
    let deletedAt: Date
    let expiresAt: Date

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        title = j["title"]?.string ?? ""
        deletedAt = Date.fromISO(j["deletedAt"]?.string) ?? .now
        expiresAt = Date.fromISO(j["expiresAt"]?.string) ?? deletedAt.addingTimeInterval(Self.keptFor)
    }

    static let keptFor: TimeInterval = 30 * 86_400

    var displayTitle: String { ChatThread.displayTitle(title) }

    /// Whole days until it goes, rounded up: one deleted just now has 30,
    /// one going within the day has 1.
    func daysLeft(now: Date = .now) -> Int {
        max(1, Int((expiresAt.timeIntervalSince(now) / 86_400).rounded(.up)))
    }

    static func remaining(_ days: Int) -> String {
        days == 1 ? String(localized: "1 day left") : String(localized: "\(days) days left")
    }
}

struct RecentlyDeletedView: View {
    @AppEnvironment private var app

    private enum Load: Equatable {
        case loading
        case loaded([DeletedThread])
        /// The Mac's Biny predates Recently Deleted.
        case unsupported
        case failed(String)
    }

    @State private var load: Load = .loading
    /// The chat a restore or delete is on its way for.
    @State private var busy: String?
    /// Tapped: what to do with it.
    @State private var picked: DeletedThread?
    /// Delete Now, waiting on the alert.
    @State private var purging: DeletedThread?
    @State private var failure: (title: String, message: String)?

    private var entries: [DeletedThread] {
        if case .loaded(let list) = load { return list }
        return []
    }

    var body: some View {
        List {
            ForEach(entries) { t in
                row(t)
            }
        }
        .listStyle(.insetGrouped)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped.ignoresSafeArea())
        .overlay { placeholder }
        .animation(Motion.snappy, value: entries)
        .navigationTitle("Recently Deleted")
        .navigationBarTitleDisplayMode(.inline)
        // Again whenever a chat is deleted, here or on the Mac.
        .task(id: app.deletedTick) { await reload() }
        .refreshable { await reload() }
        .alert("Delete Now?", isPresented: Binding(get: { purging != nil }, set: { if !$0 { purging = nil } }), presenting: purging) { t in
            Button("Delete", role: .destructive) { purge(t) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("This chat will be deleted for good. This can't be undone.")
        }
        .alert(failure?.title ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure?.message ?? "")
        }
    }

    @ViewBuilder
    private var placeholder: some View {
        switch load {
        case .loading:
            ProgressView()
        case .loaded(let list) where list.isEmpty:
            ContentUnavailableView("No Recently Deleted Chats", systemImage: "trash")
        case .unsupported:
            ContentUnavailableView("No Recently Deleted Chats", systemImage: "trash",
                                   description: Text("Update Biny on the computer to keep deleted chats for 30 days."))
        case .failed(let message):
            ContentUnavailableView("Couldn't Load Recently Deleted", systemImage: "exclamationmark.triangle",
                                   description: Text(message))
        default:
            EmptyView()
        }
    }

    private func row(_ t: DeletedThread) -> some View {
        Button {
            Haptics.selection()
            picked = t
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(t.displayTitle)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    Text(DeletedThread.remaining(t.daysLeft()))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if busy == t.id {
                    ProgressView().controlSize(.small)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy != nil)
        .listRowInsets(EdgeInsets(top: 9, leading: Theme.Spacing.gutter, bottom: 9, trailing: Theme.Spacing.gutter))
        // A tapped chat can't be opened while deleted: restore it or let it
        // go. The sheet's red button is its own confirmation.
        .confirmationDialog(t.displayTitle, isPresented: Binding(get: { picked?.id == t.id }, set: { if !$0 { picked = nil } }),
                            titleVisibility: .visible) {
            Button("Restore") { restore(t) }
            Button("Delete Now", role: .destructive) { purge(t) }
            Button("Cancel", role: .cancel) {}
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button("Restore", systemImage: "arrow.uturn.backward") { restore(t) }
                .tint(Theme.Swipe.neutral)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Delete Now", systemImage: "trash") { purging = t }
                .tint(Theme.Swipe.destructive)
        }
        .contextMenu {
            Button("Restore", systemImage: "arrow.uturn.backward") { restore(t) }
            Button("Delete Now", systemImage: "trash", role: .destructive) { purging = t }
        }
    }

    private func reload() async {
        guard let api = app.api else {
            load = .failed(String(localized: "Not connected to the computer."))
            return
        }
        do {
            load = try await api.deletedThreads().map(Load.loaded) ?? .unsupported
        } catch {
            // A pull let go of mid-read, or a blip with the list on show:
            // keep what is there.
            if Task.isCancelled || error.isCancellation { return }
            if case .loaded = load { return }
            load = .failed(error.localizedDescription)
        }
    }

    private func drop(_ id: String) {
        if case .loaded(let list) = load { load = .loaded(list.filter { $0.id != id }) }
    }

    private func restore(_ t: DeletedThread) {
        guard busy == nil else { return }
        busy = t.id
        Task {
            defer { busy = nil }
            do {
                try await app.restoreThread(t.id)
                Haptics.notify(.success)
                drop(t.id)
            } catch {
                Haptics.notify(.error)
                // Already gone from Recently Deleted (restored elsewhere, or
                // its 30 days just ran out): the list catches up.
                if (error as? APIError)?.status == 404 { await reload() }
                failure = (String(localized: "Couldn't Restore the Chat"), error.localizedDescription)
            }
        }
    }

    private func purge(_ t: DeletedThread) {
        guard busy == nil, let api = app.api else { return }
        busy = t.id
        Task {
            defer { busy = nil }
            do {
                try await api.purgeThread(t.id)
                Haptics.impact(.medium)
                drop(t.id)
            } catch {
                if (error as? APIError)?.status == 404 {
                    drop(t.id)
                    return
                }
                Haptics.notify(.error)
                failure = (String(localized: "Couldn't Delete the Chat"), error.localizedDescription)
            }
        }
    }
}
