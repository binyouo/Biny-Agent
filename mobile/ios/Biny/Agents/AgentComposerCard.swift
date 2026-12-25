import SwiftUI

/// An agent's composer, the same card Biny's own conversations have: the
/// field on top at full width, the tools and send in a row under it. The
/// loose +, brain, field and send it had squeezed the words into a narrow
/// column between them (Discord: 许浩然). A card at every length, so no
/// button moves while one types (X: @Alex540545947).
struct AgentComposerCard<Content: View>: View {
    /// The chat it writes to, for the snow on it at Christmas.
    var chat: AgentChatModel?
    /// A tap on the card itself is a tap on the field.
    var onTap: () -> Void
    /// The field first, then the tools (`ComposerBarLayout`'s keys say which
    /// side each is on).
    @ViewBuilder var content: () -> Content
    @Namespace private var glassSpace

    private static var radius: CGFloat { 22 }
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: Self.radius, style: .continuous) }

    var body: some View {
        ComposerBarLayout(card: true) { content() }
            .composerGlassContainer(spacing: 4)
            .padding(8)
            // No minHeight here: on a short page it let the card be squashed
            // to that, under its own field and buttons, which hung out.
            // Not interactive glass: it would swell under an open menu and
            // take the taps on its lowest row (see AttachMenuButton).
            .composerGlassPiece(shape, id: "bar", in: glassSpace)
            .contentShape(shape)
            .onTapGesture(perform: onTap)
            .overlay(alignment: .top) { ChristmasPile(chat: chat, radius: Self.radius) }
            .padding(.horizontal, Theme.Spacing.gutter)
    }
}

/// The card's +.
struct AgentAttachButton: View {
    var disabled = false
    var items: () -> [AttachMenuItem]
    @State private var open = false
    @State private var pressed = false

    var body: some View {
        Image(systemName: "plus")
            .font(.system(size: 19, weight: .regular))
            .foregroundStyle(Theme.Personal.ink.opacity(disabled ? 0.35 : 1))
            .frame(width: ComposerTools.size, height: ComposerTools.size)
            .scaleEffect(pressed ? 0.96 : 1)
            .opacity(pressed ? 0.85 : 1)
            .accessibilityHidden(true)
            .overlay {
                if !disabled {
                    AttachMenuButton(label: String(localized: "Attach"), identifier: "Attach",
                                     items: items, open: $open, pressed: $pressed)
                }
            }
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
    }
}

/// More: what the chat can do beyond a message.
struct AgentMoreButton: View {
    var items: () -> [AttachMenuItem]
    @State private var open = false

    var body: some View {
        ComposerMoreButton(items: items, open: $open)
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
    }
}

/// How hard the agent thinks. Short of room it gives up its word before
/// the model's name is cut.
struct AgentEffortButton: View {
    let state: AgentPickerState
    var onEffort: (_ level: String) -> Void
    @State private var open = false

    var body: some View {
        ComposerEffortButton(levels: state.efforts, selection: state.effort, unset: state.effortName, open: $open, onSelect: onEffort)
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
            .layoutValue(key: ComposerBarLayout.Yields.self, value: true)
    }
}

/// The model of an agent Biny has no picker for, by name; a tap opens the
/// agent's own list, which shows as its question.
struct AgentOwnModelButton: View {
    let model: String?
    var onSwitch: (() -> Void)?
    @State private var open = false
    @State private var pressed = false

    private var title: String { model.map(HerdrAgentSettings.displayName) ?? String(localized: "Model") }

    var body: some View {
        ComposerModelFace(modelID: model, title: title)
            .opacity(pressed ? 0.7 : 1)
            .accessibilityHidden(true)
            .overlay {
                if let onSwitch {
                    AttachMenuButton(label: String(localized: "Model, \(title)"), identifier: "agentPicker",
                                     items: { [AttachMenuItem(title: String(localized: "Switch model…"), image: "cpu", action: onSwitch)] },
                                     open: $open, pressed: $pressed)
                }
            }
            .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
            .layoutValue(key: ComposerBarLayout.Flexible.self, value: true)
    }
}

/// Send, as Biny's own composer draws it.
struct AgentSendButton: View {
    let canSend: Bool
    var sending = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.up")
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(Theme.Personal.onPrimary)
                .symbolEffect(.pulse, isActive: sending)
                .frame(width: ComposerTools.sendSize, height: ComposerTools.sendSize)
                .background(Theme.Personal.primary, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .opacity(canSend ? 1 : 0.35)
        .disabled(!canSend)
        .accessibilityLabel("Send")
    }
}

/// How much of the context the agent has in use, as of its latest reply: the
/// ring where the computer knows the window's size, else the count alone
/// (Claude's transcript never says the size, and a guess would be wrong for
/// a 1M session). A tap says the numbers and offers `onCompact`.
struct AgentContextButton: View {
    let settings: HerdrAgentSettings
    var onCompact: (() -> Void)?
    @State private var open = false
    @State private var pressed = false

    var body: some View {
        if let tokens = settings.contextTokens {
            if let window = settings.contextWindow {
                ComposerContextRing(usage: ContextUsage(percent: Double(tokens) * 100 / Double(window), totalTokens: tokens, contextWindow: window),
                                    onCompact: onCompact)
            } else {
                let said = String(localized: "Context: \(ContextUsage.tokens(tokens)) tokens")
                ToolFace {
                    Text(ContextUsage.brief(tokens))
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(Theme.Personal.ink.opacity(0.6))
                }
                .fixedSize()
                .opacity(pressed ? 0.7 : 1)
                .accessibilityHidden(true)
                .overlay {
                    AttachMenuButton(label: said, identifier: "agentContext", items: { [onCompact] in
                        guard let onCompact else { return [AttachMenuItem(title: said, disabled: true)] }
                        return [AttachMenuItem(title: String(localized: "Compact context"), image: "rectangle.compress.vertical",
                                               startsGroup: true, groupTitle: said, action: onCompact)]
                    }, open: $open, pressed: $pressed)
                }
            }
        }
    }
}
