// Home Screen and Lock Screen Quick Chat widgets for Biny.
// Pure WidgetKit + `biny://widget/*` deep links so the widget needs no extra
// entitlements and wakes straight into a new chat, Biny's main conversation,
// hands-free voice input, or the Agents list.

import AppIntents
import SwiftUI
import WidgetKit

/// What a tap on a Small or Lock Screen widget opens.
enum QuickChatWidgetChoice: String, AppEnum, Sendable {
    case newChat
    case personalChat
    case voiceChat
    case agents

    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Action")

    static let caseDisplayRepresentations: [QuickChatWidgetChoice: DisplayRepresentation] = [
        .newChat: DisplayRepresentation(
            title: "New Chat",
            subtitle: "Start a fresh conversation",
            image: .init(systemName: "square.and.pencil")
        ),
        .personalChat: DisplayRepresentation(
            title: "Biny",
            subtitle: "Open Biny's main chat",
            image: .init(systemName: "bubble.left.and.bubble.right")
        ),
        .voiceChat: DisplayRepresentation(
            title: "Voice Chat",
            subtitle: "Open Biny ready to listen",
            image: .init(systemName: "waveform")
        ),
        .agents: DisplayRepresentation(
            title: "Agents",
            subtitle: "Check running agents",
            image: .init(systemName: "terminal")
        ),
    ]

    var action: BinyWidgetAction {
        switch self {
        case .newChat: .newChat
        case .personalChat: .personalChat
        case .voiceChat: .voiceChat
        case .agents: .agents
        }
    }

    var symbol: String {
        switch self {
        case .newChat: "square.and.pencil"
        case .personalChat: "bubble.left.and.bubble.right"
        case .voiceChat: "waveform"
        case .agents: "terminal"
        }
    }

    var badgeSymbol: String {
        switch self {
        case .newChat, .personalChat: "arrow.up.circle.fill"
        case .voiceChat: "waveform.circle.fill"
        case .agents: "chevron.right"
        }
    }

    var titleKey: LocalizedStringKey {
        switch self {
        case .newChat: "New Chat"
        case .personalChat: "Biny"
        case .voiceChat: "Voice Chat"
        case .agents: "Agents"
        }
    }

    var subtitleKey: LocalizedStringKey {
        switch self {
        case .newChat: "Start a fresh conversation"
        case .personalChat: "Open Biny's main chat"
        case .voiceChat: "Tap and speak right away"
        case .agents: "Check running agents"
        }
    }

    var promptKey: LocalizedStringKey {
        switch self {
        case .newChat: "Ask Biny…"
        case .personalChat: "Message Biny…"
        case .voiceChat: "Speak now…"
        case .agents: "View agents"
        }
    }

    var inlineKey: LocalizedStringKey {
        switch self {
        case .newChat: "Biny · New Chat"
        case .personalChat: "Biny"
        case .voiceChat: "Biny · Voice"
        case .agents: "Biny · Agents"
        }
    }
}

struct QuickChatWidgetIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Chat"
    static let description = IntentDescription("Choose what tapping the small or lock screen widget opens.")

    @Parameter(title: "Action", default: .newChat)
    var action: QuickChatWidgetChoice
}

struct QuickChatEntry: TimelineEntry {
    let date: Date
    let choice: QuickChatWidgetChoice
}

struct QuickChatProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> QuickChatEntry {
        QuickChatEntry(date: .now, choice: .newChat)
    }

    func snapshot(for configuration: QuickChatWidgetIntent, in context: Context) async -> QuickChatEntry {
        QuickChatEntry(date: .now, choice: configuration.action)
    }

    func timeline(for configuration: QuickChatWidgetIntent, in context: Context) async -> Timeline<QuickChatEntry> {
        Timeline(entries: [QuickChatEntry(date: .now, choice: configuration.action)], policy: .never)
    }
}

struct BinyQuickChatWidget: Widget {
    static let kind = "com.biny.mobile.widgets.quick-chat"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: Self.kind, intent: QuickChatWidgetIntent.self, provider: QuickChatProvider()) { entry in
            QuickChatWidgetView(entry: entry)
        }
        .configurationDisplayName("Quick Chat")
        .description("Jump straight into a new chat, Biny, voice input, or Agents.")
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline,
        ])
    }
}

/// Calm monochrome palette matching Biny's Magpie tokens (Light / Dark).
private enum WidgetPalette {
    static let canvas = dynamic(light: 0xFFFFFF, dark: 0x1A1A1E)
    static let pill = dynamic(light: 0xF1F1F4, dark: 0x2D2D33)
    static let hairline = dynamic(light: 0xE3E3E8, dark: 0x333339)
    static let ink = dynamic(light: 0x1C1C21, dark: 0xEDEDF1)
    static let muted = dynamic(light: 0x85858D, dark: 0x8B8B94)

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { tc in
            let hex = tc.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

private struct QuickChatWidgetView: View {
    let entry: QuickChatEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode

    private var isFullColor: Bool { renderingMode == .fullColor }
    private var ink: Color { isFullColor ? WidgetPalette.ink : .primary }
    private var muted: Color { isFullColor ? WidgetPalette.muted : .secondary }
    private var pillFill: Color { isFullColor ? WidgetPalette.pill : .primary.opacity(0.08) }
    private var hairline: Color { isFullColor ? WidgetPalette.hairline : .primary.opacity(0.16) }

    var body: some View {
        Group {
            switch family {
            case .systemSmall:
                smallView
            case .systemMedium:
                mediumView
            case .accessoryCircular:
                circularView
            case .accessoryRectangular:
                rectangularView
            case .accessoryInline:
                inlineView
            default:
                smallView
            }
        }
        .containerBackground(for: .widget) {
            if family == .systemSmall || family == .systemMedium {
                WidgetPalette.canvas
            } else {
                Color.clear
            }
        }
    }

    private var brandMark: some View {
        Group {
            if isFullColor {
                Image("BinyMark")
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 18, height: 18)
                    .clipShape(RoundedRectangle(cornerRadius: 4.5, style: .continuous))
            } else {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(ink)
                    .widgetAccentable()
            }
        }
    }

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                brandMark
                Text("Biny")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: entry.choice.symbol)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(muted)
                    .widgetAccentable()
            }

            Spacer(minLength: 6)

            VStack(alignment: .leading, spacing: 2) {
                Text(entry.choice.titleKey)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .widgetAccentable()
                Text(entry.choice.subtitleKey)
                    .font(.caption2)
                    .foregroundStyle(muted)
                    .lineLimit(2)
            }

            Spacer(minLength: 8)

            HStack(spacing: 6) {
                Text(entry.choice.promptKey)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(muted)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: entry.choice.badgeSymbol)
                    .font(.system(size: entry.choice == .agents ? 11 : 15, weight: .semibold))
                    .foregroundStyle(ink)
                    .widgetAccentable()
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                Capsule(style: .continuous)
                    .fill(pillFill)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(hairline, lineWidth: 0.5)
            )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(entry.choice.action.url)
    }

    private var mediumView: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                brandMark
                Text("Biny")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("Quick Chat")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(muted)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            Link(destination: BinyWidgetAction.newChat.url) {
                HStack(spacing: 8) {
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(muted)
                    Text("Ask Biny anything…")
                        .font(.subheadline)
                        .foregroundStyle(muted)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(ink)
                        .widgetAccentable()
                }
                .padding(.horizontal, 12)
                .frame(height: 42)
                .background(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(pillFill)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(hairline, lineWidth: 0.5)
                )
            }

            Spacer(minLength: 8)

            HStack(spacing: 8) {
                quickPill(title: "Biny", symbol: "bubble.left.and.bubble.right", destination: BinyWidgetAction.personalChat.url)
                quickPill(title: "Voice", symbol: "waveform", destination: BinyWidgetAction.voiceChat.url)
                quickPill(title: "Agents", symbol: "terminal", destination: BinyWidgetAction.agents.url)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(BinyWidgetAction.newChat.url)
    }

    private func quickPill(title: LocalizedStringKey, symbol: String, destination: URL) -> some View {
        Link(destination: destination) {
            HStack(spacing: 5) {
                Image(systemName: symbol)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(ink)
                    .widgetAccentable()
                Text(title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 36)
            .padding(.horizontal, 6)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(pillFill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(hairline, lineWidth: 0.5)
            )
        }
    }

    private var circularView: some View {
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: entry.choice.symbol)
                .font(.system(size: 20, weight: .semibold))
                .widgetAccentable()
        }
        .widgetURL(entry.choice.action.url)
    }

    private var rectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: entry.choice.symbol)
                    .font(.caption2.weight(.semibold))
                    .widgetAccentable()
                Text("Biny")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Text(entry.choice.titleKey)
                .font(.headline)
                .lineLimit(1)
                .widgetAccentable()
            Text(entry.choice.promptKey)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(entry.choice.action.url)
    }

    private var inlineView: some View {
        Label(entry.choice.inlineKey, systemImage: entry.choice.symbol)
            .widgetURL(entry.choice.action.url)
    }
}
