// Archived chats: tabs the user archived, kept to open again with the same
// agent session (electron/herdr/archive.ts). The Mac never archives a chat
// by itself (postmortem/356): an idle one goes to sleep and keeps its tab.

import SwiftUI

/// What GET /api/herdr/archive answers.
struct HerdrArchive: Equatable {
    /// Newest first.
    var chats: [HerdrArchivedChat]

    init?(_ j: JSONValue?) {
        guard let list = j?["chats"]?.array else { return nil }
        chats = list.compactMap(HerdrArchivedChat.init)
    }
}

struct HerdrArchivedChat: Identifiable, Equatable {
    let id: String
    let archivedAt: Date
    /// The herdr workspace it was in, and that workspace's label.
    let workspaceID: String
    let workspace: String
    let tab: String
    let title: String
    let agent: String

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        archivedAt = Date(timeIntervalSince1970: (j["archived_at"]?.double ?? 0) / 1000)
        workspaceID = j["workspace_id"]?.string ?? ""
        workspace = j["workspace"]?.string ?? ""
        tab = j["tab"]?.string ?? ""
        title = j["title"]?.string ?? ""
        agent = j["agent"]?.string ?? ""
    }

    /// What the chat was about, else its tab's label, else its agent.
    var displayTitle: String {
        if !title.isEmpty { return title }
        if !tab.isEmpty { return tab }
        return AgentKind(rawValue: agent)?.title ?? agent
    }

    /// Whether it was in `ws`: by id, or by label when herdr no longer has
    /// that id.
    func isIn(_ ws: HerdrWorkspace, of snapshot: HerdrSnapshot) -> Bool {
        if !workspaceID.isEmpty, ws.ids.contains(workspaceID) { return true }
        return !workspace.isEmpty && workspace == ws.label
            && (workspaceID.isEmpty || snapshot.workspace(workspaceID) == nil)
    }

    /// The agents whose sessions open again, and so can be archived.
    static func canArchive(_ agent: String?) -> Bool {
        ["claude", "codex", "pi", "omp", "agy"].contains(agent ?? "")
    }
}

/// The archived chats, newest first: a tap opens one again.
struct ArchivedChatsView: View {
    /// Only this workspace's chats; nil is every workspace's, each under
    /// its own heading.
    var workspaceID: String? = nil
    @AppEnvironment private var app
    /// The paired computer whose archive this is; nil for the one on screen.
    @Environment(\.herdrComputer) private var computer
    @State private var reopening: String?
    @State private var failure: (title: String, message: String)?
    @State private var confirmForgetAll = false

    var body: some View {
        let agents = app.agents(on: computer)
        let archive = agents?.archive
        let snapshot = agents?.snapshot ?? .empty
        let space = workspaceID.flatMap { snapshot.workspace($0) }
        let groups = archive.map { Self.groups($0.chats, in: space, snapshot: snapshot) } ?? []
        let listed = groups.flatMap(\.chats)
        List {
            if archive == nil {
                Section { ProgressView().frame(maxWidth: .infinity) }
            } else if groups.isEmpty {
                Section { Text("No archived chats").foregroundStyle(.secondary) }
            }
            ForEach(groups, id: \.key) { group in
                Section {
                    ForEach(group.chats) { chat in
                        Button { reopen(chat) } label: {
                            ArchivedChatRow(chat: chat, reopening: reopening == chat.id)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(reopening != nil)
                        .swipeActions(edge: .trailing) {
                            Button("Forget", systemImage: "trash") { forget(chat) }
                                .tint(Theme.Swipe.destructive)
                        }
                        .swipeActions(edge: .leading) {
                            Button("Reopen", systemImage: "arrow.uturn.backward") { reopen(chat) }
                                .tint(Theme.Swipe.neutral)
                        }
                        .contextMenu {
                            Button("Reopen", systemImage: "arrow.uturn.backward") { reopen(chat) }
                            Button("Forget", systemImage: "trash", role: .destructive) { forget(chat) }
                        }
                    }
                } header: {
                    if space == nil { Text(group.label) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background.ignoresSafeArea())
        .animation(Motion.snappy, value: archive)
        .navigationTitle(space?.title ?? String(localized: "Archived"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // Every chat the page lists at once, after asking (Discord: 许浩然).
            if !groups.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Forget All", systemImage: "trash") { confirmForgetAll = true }
                        .disabled(reopening != nil)
                }
            }
        }
        .confirmationDialog(
            Text("Forget \(listed.count) archived chats?"),
            isPresented: $confirmForgetAll,
            titleVisibility: .visible
        ) {
            Button("Forget All", role: .destructive) { forgetAll(listed) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Their sessions stay on the computer.")
        }
        .task { await agents?.loadArchive() }
        .refreshable { await agents?.loadArchive() }
        .onAppear { agents?.archiveShown += 1 }
        .onDisappear { agents?.archiveShown -= 1 }
        .alert(failure?.title ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure?.message ?? "")
        }
    }

    struct Group {
        var key: String
        var label: String
        var chats: [HerdrArchivedChat]
    }

    /// The list as it shows: only `space`'s chats when it is set, else every
    /// chat under its workspace, in the Mac's workspace order (workspaces
    /// herdr no longer has last), newest first within each.
    static func groups(_ chats: [HerdrArchivedChat], in space: HerdrWorkspace?, snapshot: HerdrSnapshot) -> [Group] {
        if let space {
            let mine = chats.filter { $0.isIn(space, of: snapshot) }
            return mine.isEmpty ? [] : [Group(key: "id:" + space.id, label: space.title, chats: mine)]
        }
        var out = snapshot.workspaces.map { Group(key: "id:" + $0.id, label: $0.title, chats: []) }
        var at = Dictionary(uniqueKeysWithValues: out.enumerated().map { ($1.key, $0) })
        for chat in chats {
            var key = "id:" + (snapshot.workspace(chat.workspaceID)?.id ?? chat.workspaceID)
            if chat.workspaceID.isEmpty || at[key] == nil { key = "label:" + chat.workspace }
            if at[key] == nil {
                at[key] = out.count
                out.append(Group(key: key, label: chat.workspace.isEmpty ? String(localized: "Other") : chat.workspace, chats: []))
            }
            out[at[key]!].chats.append(chat)
        }
        // The Mac's workspaces in its order, then the ones it no longer has by name.
        let known = snapshot.workspaces.count
        let gone = out[known...].sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
        return (Array(out[..<known]) + gone).filter { !$0.chats.isEmpty }
    }

    private func reopen(_ chat: HerdrArchivedChat) {
        guard let agents = app.agents(on: computer), reopening == nil else { return }
        Haptics.selection()
        reopening = chat.id
        Task {
            do {
                let pane = try await agents.reopen(chat)
                reopening = nil
                if let pane { app.requestedThreadId = AgentRoute.pane(HerdrScope.scoped(pane, computer)) }
            } catch {
                reopening = nil
                Haptics.notify(.error)
                failure = (String(localized: "Couldn't open the chat again"), error.localizedDescription)
            }
        }
    }

    private func forgetAll(_ chats: [HerdrArchivedChat]) {
        guard let agents = app.agents(on: computer) else { return }
        Haptics.selection()
        Task {
            do { try await agents.forgetAll(chats) } catch {
                Haptics.notify(.error)
                failure = (String(localized: "Couldn't forget the chats"), error.localizedDescription)
            }
        }
    }

    private func forget(_ chat: HerdrArchivedChat) {
        guard let agents = app.agents(on: computer) else { return }
        Haptics.selection()
        Task {
            do { try await agents.forget(chat) } catch {
                Haptics.notify(.error)
                failure = (String(localized: "Couldn't forget the chat"), error.localizedDescription)
            }
        }
    }
}

private struct ArchivedChatRow: View {
    let chat: HerdrArchivedChat
    let reopening: Bool

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(chat.displayTitle)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    AgentGlyph(agent: chat.agent)
                    // The workspace is the section's heading, or the page's.
                    Text(chat.archivedAt.formatted(.relative(presentation: .named)))
                        .lineLimit(1)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if reopening {
                ProgressView().controlSize(.small)
            }
        }
    }
}
