import SwiftUI

/// A chat's model, by name in the composer's row: a new chat's, picked for
/// its start (WorktreeCreatingView), and a running one's, switched with
/// `/model` (AgentComposer). The check sits on what runs: a pick, else what
/// the agent starts on with no flags. A short list is the button's own
/// menu; a long one (pi and omp list hundreds, by provider) opens the
/// searchable sheet.
struct AgentModelButton: View {
    let state: AgentPickerState
    var onModel: (_ model: String?, _ custom: Bool) -> Void
    /// Bumped to open the list from elsewhere (a bare `/model`).
    var request = 0
    @State private var choosingModel = false
    @State private var typing = false
    @State private var typed = ""
    @State private var open = false
    @State private var pressed = false

    /// The models fit in a menu: a short list in one group.
    private var inline: Bool {
        state.launch.models.count <= 10 && state.launch.sections.count <= 1
    }

    private var modelID: String? { state.model ?? state.unlisted }

    var body: some View {
        if state.showsModel {
            button
                .onChange(of: request) { choosingModel = true }
                .sheet(isPresented: $choosingModel) {
                    AgentModelSheet(state: state, onModel: onModel)
                }
                .alert("Custom model", isPresented: $typing) {
                    TextField("Model ID", text: $typed)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Use") { onModel(HerdrAgentSettings.customModel(typed), true) }
                        .disabled(HerdrAgentSettings.customModel(typed).map(AgentLaunch.validModel) != true)
                    Button("Cancel", role: .cancel) {}
                } message: {
                    if let note = state.customNote { Text(note) }
                }
                .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                .layoutValue(key: ComposerBarLayout.Flexible.self, value: true)
                #if DEBUG
                .onAppear {
                    if ProcessInfo.processInfo.environment["BINY_DEV_LAUNCH_MODELS"] != nil { choosingModel = true }
                }
                #endif
        }
    }

    @ViewBuilder
    private var button: some View {
        if inline {
            ComposerModelFace(modelID: modelID, title: state.modelName)
                .opacity(pressed ? 0.7 : 1)
                .accessibilityHidden(true)
                .overlay {
                    AttachMenuButton(label: String(localized: "Model, \(state.modelName)"), identifier: "agentPicker",
                                     items: { rows }, open: $open, pressed: $pressed)
                }
        } else {
            ComposerModelButton(modelID: modelID, title: state.modelName, identifier: "agentPicker") { choosingModel = true }
        }
    }

    private var rows: [AttachMenuItem] {
        var rows: [AttachMenuItem] = []
        // A model in use that the list doesn't hold stays where it can be seen.
        if let m = state.unlisted {
            rows.append(AttachMenuItem(title: HerdrAgentSettings.displayName(m), checked: true))
        }
        // Only a computer too old to name its default keeps the row.
        if state.offersDefault {
            rows.append(AttachMenuItem(title: state.defaultModelRow, checked: state.model == nil && state.unlisted == nil) { onModel(nil, false) })
        }
        for m in state.launch.models {
            rows.append(AttachMenuItem(title: m.name, checked: m.id == state.model) { onModel(m.id, false) })
        }
        rows.append(AttachMenuItem(title: String(localized: "Custom model…")) {
            typed = ""
            typing = true
        })
        if state.stale {
            rows.append(AttachMenuItem(title: String(localized: "Update Biny on the computer to see which is in use"),
                                       disabled: true, startsGroup: true))
        }
        return rows
    }
}

/// The models a chat can start on or switch to: the agent's default (a
/// new chat), then each provider's, searchable once the list is long.
/// Typing an id the host doesn't list offers it as is.
struct AgentModelSheet: View {
    let state: AgentPickerState
    var onModel: (_ model: String?, _ custom: Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var typing = false
    @State private var typed = ""

    private var launch: AgentLaunch { state.launch }
    private var long: Bool { launch.models.count > 12 }
    private var picked: String? { state.model }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                list
                    .onAppear {
                        // A long list opens where the pick is; a short one from its top.
                        if long, let picked = picked ?? state.unlisted { proxy.scrollTo(picked, anchor: .center) }
                    }
            }
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Close")
                }
            }
        }
        .presentationDetents(long ? [.large] : [.medium, .large])
        .presentationContentInteraction(.resizes)
        .presentationDragIndicator(.visible)
        .alert("Custom model", isPresented: $typing) {
            TextField("Model ID", text: $typed)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Use") { choose(HerdrAgentSettings.customModel(typed), custom: true) }
                .disabled(HerdrAgentSettings.customModel(typed).map(AgentLaunch.validModel) != true)
            Button("Cancel", role: .cancel) {}
        } message: {
            if let note = state.customNote { Text(note) }
        }
    }

    @ViewBuilder
    private var list: some View {
        let q = query.trimmingCharacters(in: .whitespaces)
        let sections = launch.sections.compactMap { s -> (group: String?, models: [AgentLaunchModel])? in
            let ms = s.models.filter { AgentLaunch.matches($0, q) }
            return ms.isEmpty ? nil : (s.group, ms)
        }
        let typedID = q.isEmpty || launch.model(q) != nil || !AgentLaunch.validModel(q) ? nil : q
        let rows = List {
            if q.isEmpty, state.offersDefault || state.unlisted != nil {
                Section {
                    if state.offersDefault {
                        row(state.defaultModelRow, id: nil, description: nil, checked: picked == nil && state.unlisted == nil) { choose(nil) }
                    }
                    // A model in use, or typed, that the host doesn't list stays where it can be seen.
                    if let m = state.unlisted {
                        let name = HerdrAgentSettings.displayName(m)
                        row(name, id: name == m ? nil : m, description: nil, checked: true, mono: name == m) { dismiss() }
                            .id(m)
                    }
                }
            }
            ForEach(sections, id: \.group) { s in
                Section {
                    ForEach(s.models) { m in
                        row(m.name, id: m.label == nil || m.label == m.id ? nil : m.id, description: m.description, checked: m.id == picked) { choose(m.id) }
                            .id(m.id)
                    }
                } header: {
                    if let g = s.group {
                        Text(g)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                            .textCase(nil)
                    }
                }
            }
            if let typedID {
                Section {
                    row(String(localized: "Use “\(typedID)”"), id: nil, description: nil, checked: false) { choose(typedID, custom: true) }
                }
            } else if !long {
                Section {
                    row(String(localized: "Custom model…"), id: nil, description: nil, checked: false) {
                        typed = ""
                        typing = true
                    }
                }
            }
            if state.stale, q.isEmpty {
                Section {
                    Text("Update Biny on the computer to see which is in use")
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .padding(.horizontal, 14)
                        .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.background)
        .contentMargins(.top, 4, for: .scrollContent)
        if long {
            rows.searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search models")
        } else {
            rows
        }
    }

    private func choose(_ model: String?, custom: Bool = false) {
        onModel(model, custom)
        dismiss()
    }

    /// A model: its name, its id in mono where the name isn't it, and what
    /// its catalog says; a check on the one picked.
    private func row(_ name: String, id: String?, description: String?, checked: Bool, mono: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name)
                        .font(mono ? .body.monospaced() : .body)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if let id {
                        Text(id)
                            .font(.caption.monospaced())
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    if let description {
                        Text(description)
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                if checked {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .transition(.opacity)
                }
            }
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 14)
        .listRowInsets(EdgeInsets(top: 1, leading: 8, bottom: 1, trailing: 8))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .accessibilityAddTraits(checked ? .isSelected : [])
    }
}
