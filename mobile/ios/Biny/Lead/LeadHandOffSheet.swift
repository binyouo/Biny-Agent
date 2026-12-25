// Hand off…: a conversation goes on with another agent, on this computer
// or another (docs/lead.md, Clients 4). The server starts the target with
// a brief made from this chat and the note, and the new conversation opens.

import SwiftUI

struct LeadHandOffSheet: View {
    @AppEnvironment private var app
    let context: LeadContext
    /// The conversation it went to; the sheet goes first.
    let handedOff: (LeadLinkRef) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var targets: LeadTargets?
    @State private var loadError: String?
    @State private var agent = ""
    /// Nil: the computer the chat is on.
    @State private var computer: String?
    @State private var folder = ""
    @State private var note = ""
    @State private var advanced = false
    @State private var sending = false
    @State private var sendError: String?
    @State private var probedComputers: Set<String> = []

    var body: some View {
        NavigationStack {
            Group {
                if let targets {
                    form(targets)
                } else if let loadError {
                    ContentUnavailableView {
                        Label(String(localized: "lead.handoff.unavailable", defaultValue: "Can't hand off from here"), systemImage: "arrow.triangle.branch")
                    } description: {
                        Text(loadError)
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(Theme.Surface.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if sending {
                        ProgressView()
                    } else {
                        Button(String(localized: "lead.handoff.go", defaultValue: "Hand Off")) { Task { await send() } }
                            .fontWeight(.semibold)
                            .disabled(targets == nil || agent.isEmpty)
                            .accessibilityIdentifier("leadHandOffGo")
                    }
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task { await load() }
        .onChange(of: computer) { _, next in
            guard let t = targets else { return }
            agent = t.reconciledAgent(current: agent, for: next)
            if let id = next, t.computers.first(where: { $0.id == id })?.agents == nil, !probedComputers.contains(id) {
                probedComputers.insert(id)
                Task { await probeComputer(id) }
            }
        }
    }

    private func form(_ t: LeadTargets) -> some View {
        Form {
            Section {
                ForEach(t.installedAgents(for: computer)) { a in
                    Button {
                        Haptics.selection()
                        agent = a.id
                    } label: {
                        HStack(spacing: 12) {
                            LeadAgentMark(agent: a.id, size: 16)
                            Text(a.label).foregroundStyle(Theme.Text.primary)
                            Spacer(minLength: 0)
                            if agent == a.id {
                                Image(systemName: "checkmark")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(Theme.Text.primary)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(agent == a.id ? .isSelected : [])
                }
            } header: {
                Text(String(localized: "lead.handoff.agent", defaultValue: "Agent"))
            }
            let shownAgents = t.installedAgents(for: computer)
            let hasCoding = shownAgents.contains { $0.id != "biny" }
            let others = otherComputers(t)
            // Another computer runs coding agents; a Biny chat runs on the
            // chat's own (Discord: jym). Keep Computer visible when no coding
            // agent is installed on the chosen computer so the user can switch.
            if !others.isEmpty && (agent != "biny" || !hasCoding) {

                Section {
                    Picker(String(localized: "lead.handoff.computer", defaultValue: "Computer"), selection: $computer) {
                        Text(hereTitle).tag(String?.none)
                        ForEach(others) { c in
                            Text(c.isOffline ? "\(c.label) · " + String(localized: "lead.offline", defaultValue: "offline") : c.label)
                                .tag(Optional(c.id))
                        }
                    }
                    .tint(Theme.Text.secondary)
                }
            }
            Section {
                TextField(String(localized: "lead.handoff.note", defaultValue: "Note for the next agent"), text: $note, axis: .vertical)
                    .lineLimit(3...8)
            }
            if agent != "biny" {
                Section {
                    DisclosureGroup(String(localized: "Advanced"), isExpanded: $advanced) {
                        TextField(String(localized: "lead.handoff.folder", defaultValue: "Folder"), text: $folder)
                            .font(.callout.monospaced())
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    .tint(Theme.Text.secondary)
                }
            }
            if let sendError {
                Section {
                    Text(sendError).font(.footnote).foregroundStyle(Theme.Text.secondary)
                }
            }
        }
        .scrollContentBackground(.hidden)
    }

    /// The computer the chat is on, by name.
    private var hereTitle: String {
        if let scope = context.scope, let p = app.peerPairings.first(where: { $0.id == scope }) { return p.title }
        return app.pairing?.title ?? String(localized: "lead.thisComputer", defaultValue: "This computer")
    }

    /// The paired computers but the chat's own.
    private func otherComputers(_ t: LeadTargets) -> [LeadTargets.Computer] {
        let own: String? = {
            if let scope = context.scope { return app.peerPairings.first { $0.id == scope }?.pushKey }
            return app.pairing?.pushKey
        }()
        return t.computers.filter { $0.id != own }
    }

    private func load() async {
        guard targets == nil, let backend = app.backend(on: context.scope) else {
            if app.backend(on: context.scope) == nil { loadError = RelayError.notConnected.localizedDescription }
            return
        }
        do {
            let t = try await LeadAPI(backend: backend).targets(ref: context.ref)
            let installed = t.installedAgents(for: computer)
            agent = installed.contains { $0.id == t.defaultAgent } ? t.defaultAgent : installed.first?.id ?? ""
            folder = t.cwd ?? ""
            targets = t
        } catch {
            loadError = error.localizedDescription
        }
    }

    private func probeComputer(_ id: String) async {
        guard let backend = app.backend(on: context.scope) else { return }
        guard let fresh = try? await LeadAPI(backend: backend).targets(ref: context.ref, computer: id),
              let current = targets else { return }
        let updated = current.mergingAgents(from: fresh, for: id)
        targets = updated
        if computer == id {
            agent = updated.reconciledAgent(current: agent, for: id)
        }
    }

    private func send() async {
        guard let t = targets, let backend = app.backend(on: context.scope) else { return }
        sending = true
        defer { sending = false }
        let coding = agent != "biny"
        let cwd = folder.trimmingCharacters(in: .whitespacesAndNewlines)
        let to = LeadHandoffTarget(agent: agent, computer: agent == "biny" ? nil : computer, cwd: coding && !cwd.isEmpty ? cwd : nil,
                                   projectId: coding ? nil : t.projectId)
        do {
            let out = try await LeadAPI(backend: backend).handoff(from: context.ref, to: to,
                                                                  note: note.trimmingCharacters(in: .whitespacesAndNewlines))
            Haptics.notify(.success)
            handedOff(out.target)
            dismiss()
        } catch {
            sendError = error.localizedDescription
        }
    }
}

extension View {
    /// Hand off… for a chat: the sheet, and the new conversation opened
    /// once it has gone.
    func leadHandOff(context: LeadContext?, isPresented: Binding<Bool>) -> some View {
        modifier(LeadHandOffHost(context: context, isPresented: isPresented))
    }
}

private struct LeadHandOffHost: ViewModifier {
    @AppEnvironment private var app
    let context: LeadContext?
    @Binding var isPresented: Bool
    @State private var target: LeadLinkRef?
    @State private var openError: String?

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $isPresented, onDismiss: {
                guard let t = target else { return }
                target = nil
                if let reason = Lead.open(t.open, context: context?.scope, app: app) { openError = reason }
            }) {
                if let context {
                    LeadHandOffSheet(context: context) { target = $0 }
                        .presentationDetents([.large])
                        .swarmFormSizing()
                }
            }
            .alert(String(localized: "lead.cantOpen", defaultValue: "Couldn't open it"),
                   isPresented: Binding(get: { openError != nil }, set: { if !$0 { openError = nil } })) {
                Button(String(localized: "OK"), role: .cancel) { openError = nil }
            } message: {
                Text(openError ?? "")
            }
            #if DEBUG
            .task {
                guard context != nil, DevLeadFixture.autoOpen == "handoff" else { return }
                try? await Task.sleep(for: .milliseconds(900))
                isPresented = true
            }
            #endif
    }
}
