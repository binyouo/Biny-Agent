// The two indexes behind the agents home: every workspace on the Mac, and
// every agent across them, sorted by what it needs from you.

import SwiftUI

/// Every workspace, with how many tabs and agents it holds and the most
/// pressing state among them. A tap opens the workspace's tabs.
struct SpacesView: View {
    @AppEnvironment private var app
    @AppStorage("agents.sortSpaces") private var spaceSort = AgentSort.herdr
    @State private var editMode = EditMode.inactive

    var body: some View {
        // Every paired computer's workspaces, each computer's together.
        let fleet = app.agentFleet()
        let snapshot = fleet?.snapshot ?? .empty
        let sorted = snapshot.workspaces(sortedBy: spaceSort)
        let spaces = fleet?.byComputer(sorted) ?? sorted
        // herdr's order is each computer's own: reordering is for one.
        let single = fleet?.many == true ? nil : fleet?.single
        List {
            ForEach(spaces) { ws in
                NavigationLink(value: AgentRoute.workspace(ws.id)) { SpaceRow(snapshot: snapshot, workspace: ws, fleet: fleet) }
            }
            // Drag to reorder, in herdr's own order only.
            .onMove(perform: spaceSort == .herdr && single != nil ? { from, to in
                guard let agents = single?.model, let i = from.first else { return }
                Haptics.impact(.light)
                Task { try? await agents.move(spaces[i], to: to) }
            } : nil)
        }
        .environment(\.editMode, $editMode)
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background.ignoresSafeArea())
        .animation(Motion.snappy, value: snapshot)
        .navigationTitle("Spaces")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if editMode.isEditing {
                    Button("Done") { withAnimation(Motion.snappy) { editMode = .inactive } }
                } else if spaces.count > 1, single != nil {
                    Button("Reorder", systemImage: "line.3.horizontal") {
                        spaceSort = .herdr
                        withAnimation(Motion.snappy) { editMode = .active }
                    }
                }
            }
        }
        .refreshable { fleet?.kick() }
        .overlay {
            if snapshot.workspaces.isEmpty {
                ContentUnavailableView("No workspaces", systemImage: "square.stack", description: Text("Open a folder on your computer to start an agent in it."))
            }
        }
    }
}

private struct SpaceRow: View {
    let snapshot: HerdrSnapshot
    let workspace: HerdrWorkspace
    let fleet: AgentFleet?

    var body: some View {
        let panes = snapshot.panes.filter { $0.workspaceID == workspace.id }
        let agents = panes.filter { $0.agent != nil }
        // The state that most needs a look: an agent waiting beats one at work.
        let top = agents.map { fleet?.shownStatus($0) ?? $0.agentStatus }.min()
        HStack(spacing: 12) {
            ListLinkTile(systemImage: "folder")
            VStack(alignment: .leading, spacing: 2) {
                Text(workspace.label)
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Text(summary(tabs: snapshot.tabs(in: workspace).count, agents: agents.count, folder: workspace.shortFolder ?? panes.first?.shortCwd, computer: fleet?.machine(of: workspace, in: snapshot) ?? workspace.machine))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            if let top, top != .unknown, top != .idle {
                StatusAccessory(status: top)
                    .id(top)
                    .transition(.blurReplace)
            }
        }
    }

    private func summary(tabs: Int, agents: Int, folder: String?, computer: String?) -> String {
        var parts = computer.map { [$0] } ?? []
        parts += [tabs == 1 ? String(localized: "1 tab") : String(localized: "\(tabs) tabs")]
        if agents > 0 { parts.append(agents == 1 ? String(localized: "1 agent") : String(localized: "\(agents) agents")) }
        if let folder { parts.append(folder) }
        return parts.joined(separator: " · ")
    }
}

/// Every agent on the Mac, grouped by what it needs: waiting on you first,
/// then at work, finished, and idle.
struct AllAgentsView: View {
    @AppEnvironment private var app

    private static let groups: [(AgentStatus, String)] = [
        (.blocked, "Needs Input"),
        (.working, "Working"),
        (.done, "Done"),
        (.idle, "Idle"),
        (.unknown, "Other"),
    ]

    var body: some View {
        let fleet = app.agentFleet()
        let snapshot = fleet?.snapshot ?? .empty
        let agents = snapshot.panes.filter { $0.agent != nil }
        List {
            ForEach(Self.groups, id: \.0) { status, title in
                let members = agents.filter { $0.agentStatus == status }
                if !members.isEmpty {
                    Section(LocalizedStringKey(title)) {
                        ForEach(members) { pane in
                            NavigationLink(value: AgentRoute.pane(pane.id)) { AgentRow(snapshot: snapshot, pane: pane, fleet: fleet) }
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background.ignoresSafeArea())
        .animation(Motion.snappy, value: snapshot)
        .navigationTitle("Agents")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { fleet?.kick() }
        .overlay {
            if agents.isEmpty {
                ContentUnavailableView("No agents", systemImage: "sparkle", description: Text("Agents running in herdr on your computer show up here."))
            }
        }
    }
}

private struct AgentRow: View {
    let snapshot: HerdrSnapshot
    let pane: HerdrPane
    let fleet: AgentFleet?

    private var status: AgentStatus { fleet?.shownStatus(pane) ?? pane.agentStatus }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(snapshot.name(of: pane))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    if pane.sleeping { SleepLeaf() }
                    if let mode = pane.effectivePermissionMode { PermissionMark(mode: mode) }
                }
                HStack(spacing: 4) {
                    AgentGlyph(agent: pane.agent)
                    Text([snapshot.workspace(pane.workspaceID).flatMap { fleet?.machine(of: $0, in: snapshot) ?? $0.machine } ?? fleet?.computer(of: pane.id), snapshot.workspace(pane.workspaceID)?.label, pane.shortCwd].compactMap { $0 }.joined(separator: " · "))
                        .lineLimit(1)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            StatusAccessory(status: status)
                .id(status)
                .transition(.blurReplace)
        }
    }
}

/// The small green leaf after an asleep chat's title: the Mac quit its idle
/// agent and kept the tab, and the first message wakes it (as the desktop
/// sidebar's leaf, and a browser's sleeping tab).
struct SleepLeaf: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Image(systemName: "leaf.fill")
            .font(.caption2)
            .foregroundStyle(scheme == .dark ? Color(red: 0x87 / 255, green: 0xAE / 255, blue: 0x8D / 255) : Color(red: 0x5F / 255, green: 0x9A / 255, blue: 0x6C / 255))
            .accessibilityLabel("Asleep")
    }
}

/// Quiet per-pane permission badge beside a chat's title: desaturated warm
/// amber shield-slash for full access (`bypass`), muted slate-blue half shield
/// for Claude auto mode (`auto`), muted checkmark-shield for confirm-each-time
/// (`ask`).
struct PermissionMark: View {
    let mode: String
    @Environment(\.colorScheme) private var scheme

    static func symbol(for mode: String) -> String {
        switch mode {
        case "bypass": return "shield.slash"
        case "auto": return "shield.lefthalf.filled"
        default: return "checkmark.shield"
        }
    }

    private var tint: Color {
        switch mode {
        case "bypass":
            return scheme == .dark ? Color(red: 0xC8 / 255, green: 0x8A / 255, blue: 0x3B / 255) : Color(red: 0xA6 / 255, green: 0x6A / 255, blue: 0x20 / 255)
        case "auto":
            return scheme == .dark ? Color(red: 0x74 / 255, green: 0xAE / 255, blue: 0xE0 / 255) : Color(red: 0x38 / 255, green: 0x72 / 255, blue: 0xAC / 255)
        default:
            return Theme.Text.tertiary
        }
    }

    private var label: String {
        switch mode {
        case "bypass": return String(localized: "Full access")
        case "auto": return String(localized: "Auto mode")
        default: return String(localized: "Ask every time")
        }
    }

    var body: some View {
        Image(systemName: Self.symbol(for: mode))
            .font(.caption2)
            .foregroundStyle(tint)
            .accessibilityLabel(label)
    }
}

/// A small monochrome mark for the agent in a pane, set before a row's
/// subtitle in the subtitle's own colour: a terminal for a plain shell,
/// nothing for agents without a mark.
struct AgentGlyph: View {
    let agent: String?
    @ScaledMetric(relativeTo: .footnote) private var size: CGFloat = 11

    var body: some View {
        switch agent {
        case let name? where AgentKind(rawValue: name) != nil:
            let kind = AgentKind(rawValue: name)!
            Image(kind.image)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
                .accessibilityLabel(kind.title)
        case nil:
            Image(systemName: "terminal")
                .font(.system(size: size - 1, weight: .medium))
                .frame(width: size, height: size)
                .accessibilityLabel("Terminal")
        default:
            EmptyView()
        }
    }
}
