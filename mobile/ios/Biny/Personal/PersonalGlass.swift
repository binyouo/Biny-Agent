// The personal look's one material, Magpie's card: solid white on the grey
// page, a hairline for its edge, no shadow. Cards, the header controls and
// the composer all wear it; the reader's own bubble is a pill.

import SwiftUI

enum GlassWeight {
    /// Cards, controls, the composer.
    case regular
    /// The reader's own bubble: quieter than what Biny hands over.
    case light
}

private struct PersonalGlass<S: InsettableShape>: ViewModifier {
    let shape: S
    let weight: GlassWeight
    var shadow = true

    func body(content: Content) -> some View {
        content.background {
            // Magpie's card: solid, a hairline for its edge, no shadow. The
            // reader's own bubble is a pill, with no edge.
            if weight == .regular {
                shape.fill(Theme.Personal.glass)
                    .overlay { shape.strokeBorder(Theme.Personal.glassEdge, lineWidth: 0.5) }
            } else {
                shape.fill(Theme.Personal.glassLight)
            }
        }
    }
}

/// Whether the composer's bar can be pieces of glass that flow together.
enum ComposerGlass {
    static let available: Bool = {
        if #available(iOS 26.1, *) { return true }
        return false
    }()
}

extension View {
    func personalGlass<S: InsettableShape>(_ shape: S, _ weight: GlassWeight = .regular, shadow: Bool = true) -> some View {
        modifier(PersonalGlass(shape: shape, weight: weight, shadow: shadow))
    }

    /// One piece of the composer's glass, worn by the view it holds: the
    /// field, +, send, or the whole bar as a card. Under a
    /// `composerGlassContainer` glass is drawn over anything that is not
    /// its own content, so it goes on the view itself, never a background.
    /// Off, the glass is `.identity`: no glass, the same view (a TextField
    /// keeps its focus as the bar turns from pieces to a card). Pieces
    /// with the same `id` morph into each other; a tint fills it (the live
    /// send). Before 26.1 it is Magpie's card, and only ever `on` or off
    /// for good (the bar is never pieces there).
    func composerGlassPiece<S: InsettableShape>(_ shape: S, id: String, in space: Namespace.ID,
                                                tint: Color? = nil, interactive: Bool = false,
                                                on: Bool = true) -> AnyView {
        if #available(iOS 26.1, *) {
            var glass: Glass = on ? .regular : .identity
            if on, let tint { glass = glass.tint(tint) }
            if on, interactive { glass = glass.interactive() }
            return AnyView(glassEffect(glass, in: shape).glassEffectID(id, in: space))
        }
        return on ? AnyView(personalGlass(shape)) : AnyView(self)
    }

    /// Where the composer's glass pieces blend: closer than `spacing`,
    /// two pieces join by a neck of glass. Only on iOS 26.1+.
    func composerGlassContainer(spacing: CGFloat) -> AnyView {
        if #available(iOS 26.1, *) {
            return AnyView(GlassEffectContainer(spacing: spacing) { self })
        }
        return AnyView(self)
    }

    /// The raised white chip: a selected segment, an action's verb.
    func personalChip<S: Shape>(_ shape: S) -> some View {
        background {
            shape.fill(Theme.Personal.chip)
                .overlay { shape.stroke(Theme.Personal.chipEdge, lineWidth: 0.5) }
        }
    }
}

/// A 44pt frosted circle holding one symbol: the header's controls.
struct GlassCircleButton: View {
    let symbol: String
    let label: LocalizedStringKey
    var badge = false
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.Personal.ink)
                .frame(width: 44, height: 44)
                .personalGlass(Circle())
                .overlay(alignment: .topTrailing) {
                    if badge { Circle().fill(Theme.Status.waiting).frame(width: 8, height: 8).offset(x: -6, y: 6) }
                }
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
    }
}

/// A small coloured disc with a white glyph: what a panel or card is about.
struct PersonalDot: View {
    let symbol: String
    let tint: Color
    var size: CGFloat = 22

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.5, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(tint, in: Circle())
            .accessibilityHidden(true)
    }
}

/// The larger rounded tile a routine wears.
struct PersonalTile: View {
    let symbol: String
    let tint: Color

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 38, height: 38)
            .background(tint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// A sentence in two tones: the fact in ink, the rest quieter. The page's
/// headline and every panel's summary are written this way.
struct TwoTone: View {
    let lead: String
    let rest: String
    var size: CGFloat = 22
    var restColor: Color = Theme.Personal.mutedOnPage
    var restWeight: Font.Weight = .semibold

    /// Full-width CJK punctuation already carries its own space.
    private var separator: String {
        guard let last = lead.unicodeScalars.last else { return " " }
        return (0x3000...0x303F).contains(last.value) || (0xFF00...0xFFEF).contains(last.value) ? "" : " "
    }

    var body: some View {
        (Text(lead).foregroundColor(Theme.Personal.ink)
            + Text(rest.isEmpty ? "" : separator + rest).foregroundColor(restColor).fontWeight(restWeight))
            .font(.system(size: size, weight: .semibold))
            .tracking(size >= 20 ? -0.4 : -0.1)
            .lineSpacing(size * 0.08)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
