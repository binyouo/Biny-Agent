import SwiftUI

/// One emoji the user put on a message: `metadata.reactions` on the Mac
/// (shared/lib/messageReactions.ts holds the rules both sides follow).
struct MessageReaction: Sendable, Equatable {
    let emoji: String
    let reactedAt: String

    init(emoji: String, reactedAt: String) {
        self.emoji = emoji
        self.reactedAt = reactedAt
    }

    init?(_ j: JSONValue) {
        guard let e = j["emoji"]?.string, !e.isEmpty else { return nil }
        emoji = e
        reactedAt = j["reactedAt"]?.string ?? ""
    }

    var json: JSONValue { .object(["emoji": .string(emoji), "reactedAt": .string(reactedAt)]) }

    /// The quick row in the long-press menu, same as the desktop's.
    static let quick = ["👍", "❤️", "😂", "🎉", "🔥", "👀"]
    /// Distinct emoji the Mac accepts on one message.
    static let maxPerMessage = 12

    static func list(_ raw: JSONValue?) -> [MessageReaction] {
        var seen = Set<String>()
        return (raw?.array ?? []).compactMap(MessageReaction.init).filter { seen.insert($0.emoji).inserted }
    }
}

/// The emoji under a bubble. Tapping one takes it back off.
struct ReactionChips: View {
    let message: ChatMessage
    let alignment: HorizontalAlignment
    @Environment(ThreadModel.self) private var thread: ThreadModel?

    var body: some View {
        let reactions = message.metadata.reactions
        if !reactions.isEmpty {
            HStack(spacing: 4) {
                ForEach(reactions, id: \.emoji) { r in
                    Button {
                        Haptics.selection()
                        Task { await thread?.toggleReaction(message.id, emoji: r.emoji) }
                    } label: {
                        Text(r.emoji)
                            .font(.system(size: 15))
                            .padding(.horizontal, 8)
                            .frame(height: 26)
                            .background(Capsule().fill(Color.accentColor.opacity(0.12)))
                            .overlay(Capsule().strokeBorder(Color.accentColor.opacity(0.3), lineWidth: 0.5))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove \(r.emoji)")
                }
            }
            .frame(maxWidth: .infinity, alignment: alignment == .trailing ? .trailing : .leading)
        }
    }
}

/// The emoji row at the top of a message's long-press menu. It lives inside
/// the existing context menu, so long press keeps exactly one meaning and
/// nothing competes with Edit / Retry / Copy for the gesture.
struct ReactionPalette: View {
    let message: ChatMessage
    let thread: ThreadModel

    var body: some View {
        let active = Set(message.metadata.reactions.map(\.emoji))
        ControlGroup {
            ForEach(MessageReaction.quick, id: \.self) { emoji in
                Toggle(isOn: Binding(
                    get: { active.contains(emoji) },
                    set: { _ in
                        Haptics.selection()
                        Task { await thread.toggleReaction(message.id, emoji: emoji) }
                    }
                )) {
                    Text(emoji)
                }
                .accessibilityLabel(active.contains(emoji) ? "Remove \(emoji)" : "React with \(emoji)")
            }
        }
        .controlGroupStyle(.palette)
    }
}
