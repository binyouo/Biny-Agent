import SwiftUI

/// The chat being renamed and the name being typed. Set both at once
/// (see `begin`) so the field opens already holding the current name.
struct RenameDraft {
    var threadId: String?
    var text = ""

    mutating func begin(_ id: String, title: String) {
        let t = title.trimmingCharacters(in: .whitespaces)
        text = t == ChatThread.untitled ? "" : t
        threadId = id
    }
}

/// Rename a chat: the one sheet the list (long-press a row) and the chat
/// (long-press its title) both open. A sheet, not an alert: iOS 26 lays an
/// alert's text field out wider than the alert.
private struct RenameThreadSheet: ViewModifier {
    @Binding var draft: RenameDraft

    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { draft.threadId != nil }, set: { if !$0 { draft.threadId = nil } })) {
            RenameThreadForm(draft: $draft)
        }
    }
}

private struct RenameThreadForm: View {
    @AppEnvironment private var app
    @Binding var draft: RenameDraft
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $draft.text)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(rename)
            }
            .navigationTitle("Rename Chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { draft.threadId = nil } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Rename", action: rename)
                        .fontWeight(.semibold)
                        .disabled(trimmed.isEmpty)
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium])
    }

    private var trimmed: String { draft.text.trimmingCharacters(in: .whitespaces) }

    /// An empty name changes nothing.
    private func rename() {
        guard let id = draft.threadId, !trimmed.isEmpty else { return }
        let name = trimmed
        draft.threadId = nil
        Haptics.selection()
        Task { await app.renameThread(id, to: name) }
    }
}

extension View {
    func renameThreadSheet(_ draft: Binding<RenameDraft>) -> some View {
        modifier(RenameThreadSheet(draft: draft))
    }
}
