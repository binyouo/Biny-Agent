import SwiftUI

/// Startup recovery resumes an interrupted turn with a role:user message
/// the user never wrote: an envelope for the model, with the last tool
/// calls' JSON in it. It is never drawn as a bubble; one compaction-style
/// chip stands in its place. Mirrors shared/lib/recoveryMessage.ts.
enum RecoveryMessage {
    /// RECOVERY_TEXT_PREFIXES: rows from before the mark carry only these.
    static let prefixes = [
        "[System: The app was restarted while you were in the middle of a task",
        "[System: The app was restarted mid-task",
    ]

    static func isText(_ s: String) -> Bool { prefixes.contains { s.hasPrefix($0) } }

    /// The ids of recoveries that follow another one: a run of them (a
    /// restart that also hit the resumed turn) is one chip, the first.
    static func repeats(_ messages: [ChatMessage]) -> Set<String> {
        var out: Set<String> = []
        var prev = false
        for m in messages {
            let r = m.isRecoveryInjected
            if r, prev { out.insert(m.id) }
            prev = r
        }
        return out
    }
}

extension ChatMessage {
    /// The mark (0.4.1278+), `source: "recovery"` (2026-09+), or, for rows
    /// from before either, the envelope.
    var isRecoveryInjected: Bool {
        guard role == .user else { return false }
        if metadata.raw["isRecoveryInjected"]?.bool == true || metadata.raw["source"]?.string == "recovery" { return true }
        guard let first = parts.first(where: { $0.kind == .text }) else { return false }
        return RecoveryMessage.isText(first.text)
    }
}

/// The compaction seam's twin (CompactionRow): "Picked up where it left off",
/// a line of explanation on tap, never the injected text.
struct RecoveryRow: View {
    @State private var open = false

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                seam
                Button {
                    Haptics.selection()
                    withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)) { open.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.counterclockwise")
                            .font(.caption.weight(.medium))
                        Text("Picked up where it left off")
                            .font(.caption.weight(.semibold))
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .rotationEffect(.degrees(open ? 180 : 0))
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Theme.Surface.code, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("recovery-chip")
                // Never held wider than the row: that widened the whole thread (Discord: Been).
                .layoutPriority(1)
                seam
            }
            if open {
                Text("Biny restarted while this task was running, so it continued from where it stopped. Nothing you need to do.")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Theme.Surface.code.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .frame(maxWidth: 420)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Theme.Spacing.gutter)
    }

    private var seam: some View {
        Rectangle()
            .fill(Theme.Surface.separator)
            .frame(height: 1)
            .frame(maxWidth: .infinity)
    }
}
