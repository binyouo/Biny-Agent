// Under a request the Mac's personal agent posted into the main
// conversation that waits for the user's OK: Approve / Decline. (The run
// it is about opens from the PersonalSessionChip above it.) The message
// says in one line what is held; the whole call opens from Details. Once
// decided, the Mac rewrites the notice's metadata and the buttons become a
// one-line status.

import SwiftUI

struct PersonalNoticeBar: View {
    @AppEnvironment private var app
    let notice: PersonalNotice
    @State private var busy = false
    @State private var failed: String?
    @State private var showsAction: Bool

    init(notice: PersonalNotice, showsAction: Bool = false) {
        self.notice = notice
        _showsAction = State(initialValue: showsAction)
    }

    private static let runLinkRe = try! NSRegularExpression(pattern: #"\s*@\[[^\]\n]{1,200}\]\(biny://thread/[^\s()]+\)"#)

    static func stripRunLink(_ text: String) -> String {
        guard text.contains("](biny://thread/") else { return text }
        return runLinkRe.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let action = notice.action {
                details(action)
            }
            if notice.isPendingApproval {
                HStack(spacing: 8) {
                    pill("Approve", primary: true) { decide(true) }
                    pill("Decline", primary: false) { decide(false) }
                }
            }
            if let status = settled {
                Text(status).font(.footnote).foregroundStyle(Theme.Text.secondary)
            }
            if let failed {
                Text(failed).font(.footnote).foregroundStyle(Theme.Text.destructive)
            }
        }
    }

    private func details(_ action: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                Haptics.impact(.light)
                withAnimation(Motion.snappy) { showsAction.toggle() }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(showsAction ? 90 : 0))
                    Text("Details").font(.footnote)
                }
                .foregroundStyle(Theme.Text.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(showsAction ? Text("Expanded") : Text("Collapsed"))
            if showsAction {
                Text(action)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.Personal.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .personalChip(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .padding(.trailing, 40)
                    .transition(.opacity)
            }
        }
    }

    private var settled: String? {
        guard notice.type == "approval", let s = notice.status, s != "pending" else { return nil }
        switch s {
        case "approved": return String(localized: "Approved. The run is continuing.")
        case "denied": return String(localized: "Declined.")
        default: return String(localized: "This request expired.")
        }
    }

    private func pill(_ title: LocalizedStringKey, primary: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(primary ? Theme.Personal.onPrimary : Theme.Text.primary)
                .padding(.horizontal, 14)
                .frame(height: 34)
                .background(primary ? AnyShapeStyle(Theme.Personal.primary) : AnyShapeStyle(Theme.Surface.code), in: Capsule())
        }
        .buttonStyle(.pressable)
        .disabled(busy || !app.status.isOnline)
    }

    private func decide(_ approve: Bool) {
        guard let id = notice.approvalId, let api = app.api else { return }
        Haptics.impact(.light)
        busy = true
        failed = nil
        Task {
            do { try await api.decidePersonal(id, approve: approve) } catch {
                failed = error.localizedDescription
                Haptics.notify(.error)
            }
            busy = false
        }
    }
}
