import SwiftUI

/// The tools row under a conversation's field, as on the desktop: +, More,
/// reasoning effort, the model, then the context ring beside send
/// (Discord: Alex). Each is a quiet glyph or a short label; only send is
/// filled.
enum ComposerTools {
    /// The row's buttons; send is a little larger.
    static let size: CGFloat = 32
    static let sendSize: CGFloat = 38
}

/// A tools-row button's face: a glyph or a short label, ink at rest.
struct ToolFace<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        HStack(spacing: 5) { content }
            .font(.footnote.weight(.medium))
            .foregroundStyle(Theme.Personal.ink.opacity(0.75))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .frame(minWidth: ComposerTools.size, minHeight: ComposerTools.size)
            .contentShape(Capsule())
    }
}

/// More: what the conversation can do beyond a message, as the desktop's ⋯.
/// A UIKit menu over the face, like +: it hangs above the button, so a
/// second tap closes it (X: @iamforu_).
struct ComposerMoreButton: View {
    var items: () -> [AttachMenuItem]
    @Binding var open: Bool
    @State private var pressed = false

    var body: some View {
        ToolFace { Image(systemName: "ellipsis").font(.system(size: 16, weight: .semibold)) }
            .opacity(pressed ? 0.7 : 1)
            .accessibilityHidden(true)
            .overlay {
                AttachMenuButton(label: String(localized: "More"), identifier: "composerMore",
                                 items: items, open: $open, pressed: $pressed)
            }
    }
}

/// How hard the model thinks: the level in use, a menu of the model's levels.
struct ComposerEffortButton: View {
    let levels: [String]
    /// The level checked; nil: none picked, and `unset` is what to call it.
    let selection: String?
    var unset = String(localized: "Default")
    @Binding var open: Bool
    let onSelect: (String) -> Void
    @State private var pressed = false

    private var level: String { selection.map(ModelPickerView.label) ?? unset }

    var body: some View {
        // Short of room (a long model name beside it), the glyph alone;
        // the menu still says the level (ComposerBarLayout.Yields).
        ToolFace {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 5) {
                    Image(systemName: "brain").font(.system(size: 13, weight: .medium))
                    Text(level)
                }
                Image(systemName: "brain").font(.system(size: 13, weight: .medium))
            }
        }
        .opacity(pressed ? 0.7 : 1)
        .accessibilityHidden(true)
        .overlay {
            AttachMenuButton(label: String(localized: "Reasoning effort, \(level)"),
                             identifier: "composerEffort",
                             items: { [levels, selection, onSelect] in
                                 levels.reversed().map { level in
                                     AttachMenuItem(title: ModelPickerView.label(level), image: nil, checked: level == selection) {
                                         Haptics.selection()
                                         onSelect(level)
                                     }
                                 }
                             },
                             open: $open, pressed: $pressed)
        }
    }
}

/// The model in use; a tap opens the picker. It stays in the tools row:
/// a name too long for it wraps to a second line, after effort has given
/// up its words (`ComposerBarLayout.Flexible`), and only past that ends in
/// an ellipsis in the middle, so a router's long names keep both ends (X:
/// @iamforu_). Under the name only what tells two of one name apart (the
/// id, `detail`); where a model comes from is the picker's to say — a
/// "routing group" under the name, on a line of its own above the row,
/// read as a stray.
struct ComposerModelButton: View {
    let modelID: String?
    let title: String
    var detail: String? = nil
    var identifier = "composerModel"
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            ComposerModelFace(modelID: modelID, title: title, detail: detail)
        }
        .buttonStyle(PressableStyle(scale: 0.97, dim: 0.7))
        .accessibilityLabel(String(localized: "Model, \([title, detail].compactMap { $0 }.joined(separator: ", "))"))
        .accessibilityIdentifier(identifier)
    }
}

/// The model button's face, for a sheet's button and a menu's alike.
struct ComposerModelFace: View {
    let modelID: String?
    let title: String
    var detail: String? = nil

    var body: some View {
        ToolFace {
            ModelMark(modelID: modelID)
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .lineLimit(detail == nil ? 2 : 1)
                    .truncationMode(.middle)
                if let detail {
                    Text(detail)
                        .font(.caption2)
                        .foregroundStyle(Theme.Personal.ink.opacity(0.45))
                        .truncationMode(.middle)
                }
            }
            Image(systemName: "chevron.down")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(Theme.Personal.ink.opacity(0.4))
        }
    }
}

/// How full the context window is: a ring, and the figure beside it once
/// the window nears its end (as on the desktop). A tap says the numbers.
struct ComposerContextRing: View {
    let usage: ContextUsage
    /// Compacts the conversation, offered under the numbers.
    var onCompact: (() -> Void)? = nil
    @State private var showsDetail = false

    private var tint: Color {
        switch usage.percent {
        case 90...: Theme.Status.failed
        case 70..<90: Theme.Status.waiting
        default: Theme.Personal.ink.opacity(0.6)
        }
    }

    var body: some View {
        Button { showsDetail = true } label: {
            HStack(spacing: 4) {
                ZStack {
                    Circle().stroke(tint.opacity(0.2), lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: min(max(usage.percent, 0), 100) / 100)
                        .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 14, height: 14)
                if usage.shown >= 70 {
                    Text("\(usage.shown)%")
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(tint)
                }
            }
            .padding(.horizontal, 6)
            .frame(minWidth: ComposerTools.size, minHeight: ComposerTools.size)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showsDetail) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Context: \(ContextUsage.tokens(usage.totalTokens)) / \(ContextUsage.tokens(usage.contextWindow)) tokens (\(usage.shown)%)")
                    .monospacedDigit()
                if let onCompact {
                    Button("Compact context") {
                        showsDetail = false
                        onCompact()
                    }
                    .fontWeight(.medium)
                }
            }
            .font(.footnote)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .presentationCompactAdaptation(.popover)
        }
        .accessibilityLabel(String(localized: "Context \(usage.shown)% full"))
        .accessibilityIdentifier("composerContext")
    }
}
