// The legion on the phone (Discord: jym): the operations in progress and
// the squads, reached from the agents page like the boards. An operation
// opens its commander's chat with the battle sheet; a squad starts a new
// operation from a task typed here. Building squads stays on the Mac.

import SwiftUI

/// A squad as the list shows it.
struct LegionSquadRow: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let cwd: String
    let members: Int
    /// The operation in progress, if any.
    let activeOp: String?
    let activeLead: String?
    let lastTask: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, !id.isEmpty else { return nil }
        self.id = id
        name = j["name"]?.string ?? id
        cwd = j["cwd"]?.string ?? ""
        members = (j["slots"]?.array ?? []).filter { $0["unitId"]?.string?.isEmpty == false || $0["unit"]?["id"]?.string != nil }.count
        let active = j["activeOp"]
        activeOp = active?["id"]?.string
        activeLead = active?["lead"]?.string
        lastTask = j["lastOp"]?["task"]?.string
    }

    /// The folder's own name.
    var folder: String { (cwd as NSString).lastPathComponent }
}

extension LegionAPI {
    /// Every operation in progress.
    func active() async throws -> [LegionOpView] {
        let j = try LeadAPI.check(try await backend.get("/api/legion/active"))
        return (j["ops"]?.array ?? []).compactMap(LegionOpView.init)
    }

    /// Every squad; nil from a Biny without the legion.
    func squads() async throws -> [LegionSquadRow]? {
        let r = try await backend.get("/api/legion/squads")
        if r.status == 404 { return nil }
        return (try LeadAPI.check(r)["squads"]?.array ?? []).compactMap(LegionSquadRow.init)
    }

    /// Starts an operation; answers the commander's ref and the op's id.
    func deploy(squad: String, task: String) async throws -> (lead: String, op: String?) {
        let j = try LeadAPI.check(try await backend.post("/api/legion/deploy", json: ["squad": .string(squad), "task": .string(task)]))
        return (j["lead"]?.string ?? "", j["op"]?["id"]?.string)
    }
}

struct LegionHomeView: View {
    @AppEnvironment private var app
    @State private var ops: [LegionOpView] = []
    @State private var squads: [LegionSquadRow] = []
    @State private var loaded = false
    @State private var loadError: String?
    @State private var deploying: LegionSquadRow?
    @State private var openError: String?

    var body: some View {
        List {
            if !ops.isEmpty {
                Section(String(localized: "legion.home.active", defaultValue: "In operation")) {
                    ForEach(ops, id: \.id) { op in
                        Button { open(lead: op.lead, op: op.id) } label: { opRow(op) }
                            .buttonStyle(.pressableRow)
                            .accessibilityIdentifier("legionOp-\(op.id)")
                    }
                }
            }
            if !squads.isEmpty {
                Section(String(localized: "legion.home.squads", defaultValue: "Squads")) {
                    ForEach(squads) { s in
                        Button {
                            if let lead = s.activeLead { open(lead: lead, op: s.activeOp) } else { deploying = s }
                        } label: { squadRow(s) }
                            .buttonStyle(.pressableRow)
                            .accessibilityIdentifier("legionSquad-\(s.id)")
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background.ignoresSafeArea())
        .overlay { emptyState }
        .routeTitle(String(localized: "legion.home.title", defaultValue: "Legion"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: "\(app.connectionGeneration)|\(app.legionTick)") { await load() }
        .sheet(item: $deploying) { s in
            LegionDeploySheet(squad: s) { lead, op in open(lead: lead, op: op) }
                .presentationDetents([.medium, .large])
        }
        .alert(String(localized: "lead.cantOpen", defaultValue: "Couldn't open it"),
               isPresented: Binding(get: { openError != nil }, set: { if !$0 { openError = nil } })) {
            Button(String(localized: "OK"), role: .cancel) { openError = nil }
        } message: {
            Text(openError ?? "")
        }
    }

    @ViewBuilder private var emptyState: some View {
        if loaded, ops.isEmpty, squads.isEmpty {
            if let loadError {
                ContentUnavailableView {
                    Label(String(localized: "legion.home.loadFailed", defaultValue: "Couldn't load the legion"), systemImage: "exclamationmark.triangle")
                } description: { Text(loadError) } actions: {
                    Button(String(localized: "Retry")) { Task { await load() } }.buttonStyle(.bordered)
                }
            } else {
                ContentUnavailableView(String(localized: "legion.home.empty", defaultValue: "No squads yet"), systemImage: "person.2",
                                       description: Text(String(localized: "legion.home.emptyHint", defaultValue: "Build a squad in Legion on your computer; it shows up here.")))
            }
        } else if !loaded {
            ProgressView()
        }
    }

    private func opRow(_ op: LegionOpView) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(op.squadName.isEmpty ? String(localized: "legion.squad", defaultValue: "Squad") : op.squadName)
                    .font(.body.weight(.medium)).foregroundStyle(Theme.Text.primary)
                Spacer(minLength: 0)
                Text(status(op)).font(.footnote).fontWeight(op.needsYou > 0 ? .semibold : .regular).foregroundStyle(op.needsYou > 0 ? Theme.accent : Theme.Text.secondary)
            }
            if !op.task.isEmpty {
                Text(op.task).font(.subheadline).foregroundStyle(Theme.Text.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func status(_ op: LegionOpView) -> String {
        if op.paused { return String(localized: "legion.paused", defaultValue: "Paused") }
        if op.isBriefing { return String(localized: "legion.briefing", defaultValue: "Briefing") }
        if op.needsYou > 0 { return String(localized: "lead.state.needsYou", defaultValue: "Needs you") }
        return String(localized: "legion.nWorking", defaultValue: "\(op.working) working")
    }

    private func squadRow(_ s: LegionSquadRow) -> some View {
        HStack(spacing: 12) {
            ListLinkTile(systemImage: "person.2")
            VStack(alignment: .leading, spacing: 2) {
                Text(s.name).foregroundStyle(Theme.Text.primary)
                Text(s.folder.isEmpty ? String(localized: "legion.home.members", defaultValue: "\(s.members) members") : "\(s.folder) · " + String(localized: "legion.home.members", defaultValue: "\(s.members) members"))
                    .font(.footnote).foregroundStyle(Theme.Text.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if s.activeOp != nil {
                Text(String(localized: "legion.home.inOperation", defaultValue: "In operation")).font(.footnote).foregroundStyle(Theme.Text.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func load() async {
        guard let b = app.backend(on: nil) else { return }
        let api = LegionAPI(backend: b)
        do {
            async let a = api.active()
            async let s = api.squads()
            let (gotOps, gotSquads) = try await (a, s)
            ops = gotOps
            squads = gotSquads ?? []
            loadError = nil
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
        if !Task.isCancelled { loaded = true }
    }

    /// The commander's chat, with the battle sheet up.
    private func open(lead: String, op: String?) {
        guard let o = Legion.open(ref: lead) else { return }
        if let op { app.requestedLegion = LegionRequest(op: op, at: .now) }
        if let reason = Lead.open(o, context: nil, app: app) { openError = reason }
    }
}

/// A new operation for a squad: the task, then go.
struct LegionDeploySheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let squad: LegionSquadRow
    let started: (String, String?) -> Void
    @State private var task = ""
    @State private var sending = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(String(localized: "legion.deploy.task", defaultValue: "What should the squad do?"), text: $task, axis: .vertical)
                        .lineLimit(4...10)
                        .focused($focused)
                        .accessibilityIdentifier("legionDeployTask")
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle(squad.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "legion.go", defaultValue: "Go")) { go() }
                        .disabled(sending || task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("legionDeployGo")
                }
            }
            .onAppear { focused = true }
        }
    }

    private func go() {
        guard let b = app.backend(on: nil) else { return }
        let text = task.trimmingCharacters(in: .whitespacesAndNewlines)
        sending = true
        error = nil
        Task {
            defer { sending = false }
            do {
                let r = try await LegionAPI(backend: b).deploy(squad: squad.id, task: text)
                dismiss()
                if !r.lead.isEmpty { started(r.lead, r.op) }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
