// A tool call waiting on the user's OK (a Bash command, say), answered
// from the phone: Deny, Allow in Chat, Allow. Shown under the step that
// asked, while the server still holds the request; afterwards the step's
// own row says what happened.

import SwiftUI

struct ApprovalCards: View {
    let parts: [Part]
    @AppEnvironment private var app

    var body: some View {
        if let a = app.pendingApproval(forToolCalls: parts.compactMap(\.toolCallId)) {
            ApprovalCard(request: a)
        }
    }
}

struct ApprovalCard: View {
    let request: PendingApproval
    @AppEnvironment private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sending = false
    @State private var chosenAction: String?
    @State private var typed = ""

    /// A high-risk call is allowed only by the typed word, as on the computer.
    private var mayAllow: Bool { !request.needsTypedYes || confirmation == "yes" }
    private var confirmation: String { typed.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "hand.raised.fill").foregroundStyle(request.danger ? Theme.Text.destructive : Theme.Status.waiting)
                // The server words it in English; a known title reads in the app's language.
                Text(LocalizedStringKey(request.title.isEmpty ? "Allow Bash Command?" : request.title))
                    .font(.subheadline.weight(.semibold))
            }
            if let c = request.command, !c.isEmpty {
                Text(c)
                    .font(.system(.footnote, design: .monospaced))
                    .lineLimit(6)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.Text.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            if let d = request.description, !d.isEmpty {
                Text(d).font(.footnote).foregroundStyle(Theme.Text.secondary)
            }
            if request.needsTypedYes {
                TextField("Type yes to allow this high-risk action", text: $typed)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.subheadline)
                    .padding(10)
                    .background(Theme.Text.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityIdentifier("approval.confirm")
            }
            HStack(spacing: 8) {
                button("Deny", action: "deny", filled: false)
                if request.canRemember, !request.needsTypedYes {
                    button("Allow in Chat", action: "allow_always", filled: false)
                }
                button("Allow", action: "allow_once", filled: true)
                    .disabled(!mayAllow)
                    .opacity(mayAllow ? 1 : 0.4)
            }
            .disabled(sending)
        }
        .padding(14)
        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(chosenAction != nil ? Theme.Text.primary.opacity(0.28) : Theme.Status.waiting.opacity(0.35), lineWidth: 1)
        )
    }

    private func button(_ title: LocalizedStringKey, action: String, filled: Bool) -> some View {
        let picked = chosenAction == action
        return Button {
            guard !sending else { return }
            sending = true
            chosenAction = action
            Haptics.impact(filled ? .rigid : .light)
            Task {
                await Hitstop.commit(reduceMotion: reduceMotion)
                await app.answerApproval(request, action: action, confirmation: request.needsTypedYes ? confirmation : nil)
                sending = false
                chosenAction = nil
            }
        } label: {
            Text(title)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(filled ? Theme.Surface.background : Theme.Text.primary)
                .frame(maxWidth: .infinity)
                .frame(height: 38)
                .background(filled ? AnyShapeStyle(Theme.Text.primary) : AnyShapeStyle(Theme.Text.primary.opacity(picked ? 0.18 : 0.08)), in: Capsule())
                .scaleEffect(picked && !reduceMotion ? 0.96 : 1)
                .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
    }
}
