import SwiftUI

/// A workspace's worktree: whether its new chats each open in a worktree of
/// their own (in a git repository), and the branch they start from. The
/// computer remembers both (PUT /api/herdr/worktree-settings).
struct WorktreeSheet: View {
    let title: String
    /// Saves the switch and the branch; the setting as the computer kept it.
    let save: (Bool, String) async throws -> WorktreeSetting

    init(title: String, initial: WorktreeSetting, save: @escaping (Bool, String) async throws -> WorktreeSetting) {
        self.title = title
        self.save = save
        _on = State(initialValue: initial.on)
        _base = State(initialValue: initial.base)
    }

    @Environment(\.dismiss) private var dismiss
    @State private var on: Bool
    @State private var base: String
    @State private var saving = false
    @State private var error: String?
    @FocusState private var baseFocused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle(isOn: $on) {
                        Label("New chats get their own worktree", systemImage: "arrow.triangle.branch")
                    }
                    .toggleStyle(.binySwitch)
                }
                Section("Base branch") {
                    TextField("Default branch", text: $base)
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .focused($baseFocused)
                        .onSubmit(finish)
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.Text.destructive) }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Save", action: finish).fontWeight(.semibold)
                    }
                }
            }
        }
        .tint(Theme.accent)
        .interactiveDismissDisabled(saving)
        .presentationDetents([.medium])
    }

    private func finish() {
        guard !saving else { return }
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                _ = try await save(on, base)
                dismiss()
            } catch {
                withAnimation(Motion.snappy) { self.error = error.localizedDescription }
            }
        }
    }
}
