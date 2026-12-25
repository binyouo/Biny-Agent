// Something shared to Biny from another app (Safari, WeChat, Files,
// Photos) arrives here first: the reader picks the chat, and it lands in
// that chat's composer to add a word to and send.

import SwiftUI

/// A share on its way into one chat's composer (`ComposerView.takeShare`).
struct ShareDraft: Equatable {
    let threadId: String
    let payload: ShareInbox.Payload
}

struct ShareTargetSheet: View {
    let payload: ShareInbox.Payload
    /// nil: a new chat.
    let pick: (String?) -> Void
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var personalId: String? { PersonalThread.stored(for: app.pairing?.id) }

    private var chats: [ChatThread] {
        let q = query.trimmingCharacters(in: .whitespaces)
        let all = app.threads
            .filter { !$0.isBackgroundRun && $0.id != personalId && $0.gtdStatus != "archived" }
            .sorted { $0.updatedAt > $1.updatedAt }
        if q.isEmpty { return Array(all.prefix(40)) }
        return all.filter { $0.displayTitle.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    preview
                }
                Section {
                    if query.isEmpty {
                        row(String(localized: "New chat"), icon: "square.and.pencil") { pick(nil) }
                        if let personalId {
                            row("Biny", icon: "sparkle") { pick(personalId) }
                        }
                    }
                    ForEach(chats) { t in
                        row(t.displayTitle, icon: "bubble.left") { pick(t.id) }
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .navigationTitle("Send to")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        ShareInbox.remove(payload.id)
                        dismiss()
                    }
                }
            }
        }
        .tint(Theme.accent)
    }

    private func row(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label {
                Text(title).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            } icon: {
                Image(systemName: icon).foregroundStyle(Theme.accent)
            }
        }
        .foregroundStyle(.primary)
    }

    /// What is being shared, the way the composer will hold it.
    private var preview: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !payload.text.isEmpty {
                Text(payload.text).lineLimit(3).font(.subheadline)
            }
            ForEach(Array(payload.files.prefix(4).enumerated()), id: \.offset) { _, f in
                Label(f.name, systemImage: "doc").lineLimit(1).font(.subheadline).foregroundStyle(.secondary)
            }
            if payload.files.count > 4 {
                Text(verbatim: "+\(payload.files.count - 4)").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}
