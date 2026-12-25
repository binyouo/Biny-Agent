// Minimalist geometric bot avatar system (12 shapes × 8 expressions + blink,
// 12 quiet low-saturation colors). Stored in the existing `avatar` field as
// `f:<shape>:<expr>` (<= 16 ASCII bytes); any non-`f:` value renders as a
// custom emoji or glyph inside a restrained monochrome circle.

import SwiftUI

enum BotAvatarShape: String, CaseIterable, Identifiable, Sendable {
    case orb, squircle, pebble, pill, bean, dome, egg, drop, cloud, hex, diamond, shield

    var id: String { rawValue }

    var labelKey: LocalizedStringKey {
        switch self {
        case .orb: "Orb"
        case .squircle: "Squircle"
        case .pebble: "Pebble"
        case .pill: "Pill"
        case .bean: "Bean"
        case .dome: "Dome"
        case .egg: "Egg"
        case .drop: "Drop"
        case .cloud: "Cloud"
        case .hex: "Hex"
        case .diamond: "Diamond"
        case .shield: "Shield"
        }
    }

    var eyeY: CGFloat {
        switch self {
        case .orb, .squircle, .bean, .hex, .diamond: 16.0
        case .pebble: 16.8
        case .pill: 15.0
        case .dome: 17.6
        case .egg: 17.3
        case .drop: 19.1
        case .cloud: 18.0
        case .shield: 14.8
        }
    }

    var eyeScale: CGFloat {
        switch self {
        case .orb, .squircle, .pebble: 1.0
        case .pill, .egg: 0.94
        case .bean, .hex, .shield: 0.96
        case .dome: 0.98
        case .drop: 0.90
        case .cloud: 0.92
        case .diamond: 0.88
        }
    }

    /// Vector silhouette in a 32×32 coordinate space (matching Desktop and Android).
    func makePath() -> Path {
        var p = Path()
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        switch self {
        case .orb:
            p.move(to: pt(16, 3.6))
            p.addCurve(to: pt(28.4, 16), control1: pt(22.85, 3.6), control2: pt(28.4, 9.15))
            p.addCurve(to: pt(16, 28.4), control1: pt(28.4, 22.85), control2: pt(22.85, 28.4))
            p.addCurve(to: pt(3.6, 16), control1: pt(9.15, 28.4), control2: pt(3.6, 22.85))
            p.addCurve(to: pt(16, 3.6), control1: pt(3.6, 9.15), control2: pt(9.15, 3.6))
        case .squircle:
            p.move(to: pt(16, 3.8))
            p.addCurve(to: pt(28.2, 16), control1: pt(24.8, 3.8), control2: pt(28.2, 7.2))
            p.addCurve(to: pt(16, 28.2), control1: pt(28.2, 24.8), control2: pt(24.8, 28.2))
            p.addCurve(to: pt(3.8, 16), control1: pt(7.2, 28.2), control2: pt(3.8, 24.8))
            p.addCurve(to: pt(16, 3.8), control1: pt(3.8, 7.2), control2: pt(7.2, 3.8))
        case .pebble:
            p.move(to: pt(16, 5.6))
            p.addCurve(to: pt(29.4, 17.0), control1: pt(23.6, 5.6), control2: pt(29.4, 10.2))
            p.addCurve(to: pt(16, 27.2), control1: pt(29.4, 23.4), control2: pt(24.8, 27.2))
            p.addCurve(to: pt(2.6, 17.0), control1: pt(7.2, 27.2), control2: pt(2.6, 23.4))
            p.addCurve(to: pt(16, 5.6), control1: pt(2.6, 10.2), control2: pt(8.4, 5.6))
        case .pill:
            p.move(to: pt(16, 3.0))
            p.addCurve(to: pt(25.8, 12.8), control1: pt(21.41, 3.0), control2: pt(25.8, 7.39))
            p.addLine(to: pt(25.8, 19.2))
            p.addCurve(to: pt(16, 29.0), control1: pt(25.8, 24.61), control2: pt(21.41, 29.0))
            p.addCurve(to: pt(6.2, 19.2), control1: pt(10.59, 29.0), control2: pt(6.2, 24.61))
            p.addLine(to: pt(6.2, 12.8))
            p.addCurve(to: pt(16, 3.0), control1: pt(6.2, 7.39), control2: pt(10.59, 3.0))
        case .bean:
            p.move(to: pt(12.4, 6.6))
            p.addLine(to: pt(19.6, 6.6))
            p.addCurve(to: pt(29.0, 16.0), control1: pt(24.8, 6.6), control2: pt(29.0, 10.8))
            p.addCurve(to: pt(19.6, 25.4), control1: pt(29.0, 21.2), control2: pt(24.8, 25.4))
            p.addLine(to: pt(12.4, 25.4))
            p.addCurve(to: pt(3.0, 16.0), control1: pt(7.2, 25.4), control2: pt(3.0, 21.2))
            p.addCurve(to: pt(12.4, 6.6), control1: pt(3.0, 10.8), control2: pt(7.2, 6.6))
        case .dome:
            p.move(to: pt(16, 3.8))
            p.addCurve(to: pt(28.4, 16.2), control1: pt(22.96, 3.8), control2: pt(28.4, 9.24))
            p.addLine(to: pt(28.4, 23.4))
            p.addCurve(to: pt(23.4, 28.2), control1: pt(28.4, 26.2), control2: pt(26.2, 28.2))
            p.addLine(to: pt(8.6, 28.2))
            p.addCurve(to: pt(3.6, 23.4), control1: pt(5.8, 28.2), control2: pt(3.6, 26.2))
            p.addLine(to: pt(3.6, 16.2))
            p.addCurve(to: pt(16, 3.8), control1: pt(3.6, 9.24), control2: pt(9.04, 3.8))
        case .egg:
            p.move(to: pt(16, 3.2))
            p.addCurve(to: pt(27.0, 18.2), control1: pt(21.8, 3.2), control2: pt(27.0, 10.6))
            p.addCurve(to: pt(16, 28.8), control1: pt(27.0, 24.6), control2: pt(22.4, 28.8))
            p.addCurve(to: pt(5.0, 18.2), control1: pt(9.6, 28.8), control2: pt(5.0, 24.6))
            p.addCurve(to: pt(16, 3.2), control1: pt(5.0, 10.6), control2: pt(10.2, 3.2))
        case .drop:
            p.move(to: pt(16, 3.6))
            p.addCurve(to: pt(27.2, 19.2), control1: pt(17.8, 3.6), control2: pt(27.2, 12.4))
            p.addCurve(to: pt(16, 28.8), control1: pt(27.2, 24.9), control2: pt(22.4, 28.8))
            p.addCurve(to: pt(4.8, 19.2), control1: pt(9.6, 28.8), control2: pt(4.8, 24.9))
            p.addCurve(to: pt(16, 3.6), control1: pt(4.8, 12.4), control2: pt(14.2, 3.6))
        case .cloud:
            p.move(to: pt(16, 5.8))
            p.addCurve(to: pt(23.4, 12.0), control1: pt(19.9, 5.8), control2: pt(22.9, 8.4))
            p.addCurve(to: pt(29.2, 18.4), control1: pt(26.8, 12.3), control2: pt(29.2, 14.9))
            p.addCurve(to: pt(22.0, 25.4), control1: pt(29.2, 22.4), control2: pt(26.2, 25.4))
            p.addLine(to: pt(10.0, 25.4))
            p.addCurve(to: pt(2.8, 18.4), control1: pt(5.8, 25.4), control2: pt(2.8, 22.4))
            p.addCurve(to: pt(8.6, 12.0), control1: pt(2.8, 14.9), control2: pt(5.2, 12.3))
            p.addCurve(to: pt(16, 5.8), control1: pt(9.1, 8.4), control2: pt(12.1, 5.8))
        case .hex:
            p.move(to: pt(13.6, 4.2))
            p.addCurve(to: pt(18.4, 4.2), control1: pt(15.1, 3.3), control2: pt(16.9, 3.3))
            p.addLine(to: pt(25.6, 8.4))
            p.addCurve(to: pt(28.0, 12.6), control1: pt(27.1, 9.3), control2: pt(28.0, 10.9))
            p.addLine(to: pt(28.0, 19.4))
            p.addCurve(to: pt(25.6, 23.6), control1: pt(28.0, 21.1), control2: pt(27.1, 22.7))
            p.addLine(to: pt(18.4, 27.8))
            p.addCurve(to: pt(13.6, 27.8), control1: pt(16.9, 28.7), control2: pt(15.1, 28.7))
            p.addLine(to: pt(6.4, 23.6))
            p.addCurve(to: pt(4.0, 19.4), control1: pt(4.9, 22.7), control2: pt(4.0, 21.1))
            p.addLine(to: pt(4.0, 12.6))
            p.addCurve(to: pt(6.4, 8.4), control1: pt(4.0, 10.9), control2: pt(4.9, 9.3))
        case .diamond:
            p.move(to: pt(16, 3.4))
            p.addCurve(to: pt(28.6, 16.0), control1: pt(19.6, 3.4), control2: pt(28.6, 12.4))
            p.addCurve(to: pt(16.0, 28.6), control1: pt(28.6, 19.6), control2: pt(19.6, 28.6))
            p.addCurve(to: pt(3.4, 16.0), control1: pt(12.4, 28.6), control2: pt(3.4, 19.6))
            p.addCurve(to: pt(16, 3.4), control1: pt(3.4, 12.4), control2: pt(12.4, 3.4))
        case .shield:
            p.move(to: pt(16, 3.6))
            p.addCurve(to: pt(26.8, 5.6), control1: pt(20.8, 3.6), control2: pt(25.0, 4.6))
            p.addCurve(to: pt(28.2, 8.4), control1: pt(27.8, 6.2), control2: pt(28.2, 7.2))
            p.addLine(to: pt(28.2, 15.4))
            p.addCurve(to: pt(17.6, 28.4), control1: pt(28.2, 22.2), control2: pt(22.8, 26.8))
            p.addCurve(to: pt(14.4, 28.4), control1: pt(16.6, 28.7), control2: pt(15.4, 28.7))
            p.addCurve(to: pt(3.8, 15.4), control1: pt(9.2, 26.8), control2: pt(3.8, 22.2))
            p.addLine(to: pt(3.8, 8.4))
            p.addCurve(to: pt(5.2, 5.6), control1: pt(3.8, 7.2), control2: pt(4.2, 6.2))
            p.addCurve(to: pt(16, 3.6), control1: pt(7.0, 4.6), control2: pt(11.2, 3.6))
        }
        p.closeSubpath()
        return p
    }
}

enum BotAvatarExpr: String, CaseIterable, Identifiable, Sendable {
    case calm, happy, wink, keen, focus, wow, doze, curio

    var id: String { rawValue }

    var labelKey: LocalizedStringKey {
        switch self {
        case .calm: "Calm"
        case .happy: "Happy"
        case .wink: "Wink"
        case .keen: "Keen"
        case .focus: "Focus"
        case .wow: "Wide"
        case .doze: "Sleepy"
        case .curio: "Curious"
        }
    }
}

struct BotAvatarColor: Identifiable, Sendable {
    let id: String
    let hex: String

    static let defaultHex = "#52647a"

    static let palette: [BotAvatarColor] = [
        .init(id: "ink", hex: "#1f1f23"),
        .init(id: "stone", hex: "#6b6b70"),
        .init(id: "cream", hex: "#eceae4"),
        .init(id: "slate", hex: "#52647a"),
        .init(id: "indigo", hex: "#565e8a"),
        .init(id: "sage", hex: "#527966"),
        .init(id: "teal", hex: "#447478"),
        .init(id: "ochre", hex: "#a8844c"),
        .init(id: "terra", hex: "#a86452"),
        .init(id: "rose", hex: "#9a6374"),
        .init(id: "plum", hex: "#735f84"),
        .init(id: "umber", hex: "#7c6352"),
    ]
}

struct BotAvatarSpec: Equatable, Sendable {
    var shape: BotAvatarShape
    var expr: BotAvatarExpr
    var custom: String

    var isFace: Bool { custom.isEmpty }

    var token: String {
        isFace ? "f:\(shape.rawValue):\(expr.rawValue)" : custom
    }

    static func fnv1a(_ s: String) -> UInt32 {
        var h: UInt32 = 2_166_136_261
        for b in s.utf8 {
            h ^= UInt32(b)
            h &*= 16_777_619
        }
        return h
    }

    static func defaultShape(seed: String) -> BotAvatarShape {
        let all = BotAvatarShape.allCases
        guard !seed.isEmpty else { return .orb }
        return all[Int(fnv1a(seed) % UInt32(all.count))]
    }

    static func defaultToken(seed: String) -> String {
        "f:\(defaultShape(seed: seed).rawValue):calm"
    }

    static func isFaceToken(_ raw: String?) -> Bool {
        (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("f:")
    }

    static func resolve(avatar: String?, seed: String) -> BotAvatarSpec {
        let s = (avatar ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty {
            return BotAvatarSpec(shape: defaultShape(seed: seed), expr: .calm, custom: "")
        }
        if s.hasPrefix("f:") {
            let parts = s.dropFirst(2).split(separator: ":", omittingEmptySubsequences: false)
            let sh = parts.first.flatMap { BotAvatarShape(rawValue: String($0)) } ?? defaultShape(seed: seed)
            let ex = parts.count >= 2 ? (BotAvatarExpr(rawValue: String(parts[1])) ?? .calm) : .calm
            return BotAvatarSpec(shape: sh, expr: ex, custom: "")
        }
        return BotAvatarSpec(shape: .orb, expr: .calm, custom: s)
    }
}

private func botAvatarRGB(_ hex: String?) -> (r: Double, g: Double, b: Double)? {
    guard var h = hex?.trimmingCharacters(in: .whitespacesAndNewlines), !h.isEmpty else { return nil }
    if h.hasPrefix("#") { h.removeFirst() }
    if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
    if h.count == 8 { h = String(h.prefix(6)) }
    guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
    return (Double((v >> 16) & 0xff) / 255, Double((v >> 8) & 0xff) / 255, Double(v & 0xff) / 255)
}

private func botAvatarLuminance(_ rgb: (r: Double, g: Double, b: Double)) -> Double {
    0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b
}

/// Contrast-safe tint for text labels, pills, and spinners on the active theme.
func botReadableTint(_ hex: String?, dark: Bool) -> Color {
    guard let rgb = botAvatarRGB(hex) else { return Theme.Text.primary }
    let lum = botAvatarLuminance(rgb)
    if dark && lum < 0.30 { return Theme.Text.primary }
    if !dark && lum > 0.72 { return Theme.Text.primary }
    return Color(red: rgb.r, green: rgb.g, blue: rgb.b)
}

func botFaceBodyRGB(_ hex: String?) -> (r: Double, g: Double, b: Double) {
    botAvatarRGB(hex) ?? botAvatarRGB(BotAvatarColor.defaultHex)!
}

private struct BotFaceCanvas: View {
    let shape: BotAvatarShape
    let expr: BotAvatarExpr
    let blink: Bool
    let colorHex: String?
    let size: CGFloat
    let dark: Bool

    var body: some View {
        Canvas { ctx, sz in
            let side = min(sz.width, sz.height)
            let s = side / 32.0
            ctx.scaleBy(x: s, y: s)

            let rgb = botFaceBodyRGB(colorHex)
            let bodyColor = Color(red: rgb.r, green: rgb.g, blue: rgb.b)
            let lum = botAvatarLuminance(rgb)
            let bodyPath = shape.makePath()
            ctx.fill(bodyPath, with: .color(bodyColor))

            if !dark && lum > 0.80 {
                ctx.stroke(bodyPath, with: .color(Color(red: 0x1f / 255, green: 0x1f / 255, blue: 0x23 / 255, opacity: 0.22)), lineWidth: 1.2)
            } else if dark && lum < 0.22 {
                ctx.stroke(bodyPath, with: .color(Color(red: 0xfa / 255, green: 0xf9 / 255, blue: 0xf6 / 255, opacity: 0.34)), lineWidth: 1.2)
            }

            let eyeColor: Color = lum > 0.62
                ? Color(red: 0x1f / 255, green: 0x1f / 255, blue: 0x23 / 255)
                : Color(red: 0xfa / 255, green: 0xf9 / 255, blue: 0xf6 / 255)
            botDrawEyes(ctx, shape: shape, expr: expr, blink: blink, color: eyeColor)
        }
        .frame(width: size, height: size)
    }
}

struct BotAvatarCircle: View {
    let avatar: String?
    var fallback: String = ""
    let colorHex: String?
    var size: CGFloat = 24
    var speaking: Bool = false
    var forceBlink: Bool = false
    /// What the bot is doing (BotAvatarLive.swift); speaking alone reads as
    /// thinking.
    var mood: BotMood? = nil

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let spec = BotAvatarSpec.resolve(avatar: avatar, seed: fallback)
        if !spec.isFace {
            Text(spec.custom)
                .font(.system(size: max(9, size * 0.56), weight: .semibold))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: size, height: size)
                .background(Color.primary.opacity(0.06), in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.75))
        } else if forceBlink {
            BotFaceCanvas(shape: spec.shape, expr: spec.expr, blink: true, colorHex: colorHex, size: size, dark: scheme == .dark)
        } else {
            BotLiveFace(shape: spec.shape, expr: spec.expr, rgb: botFaceBodyRGB(colorHex), size: size,
                        mood: mood ?? (speaking ? .thinking : .idle))
        }
    }
}

struct BotAvatarPickerView: View {
    @Binding var avatar: String
    @Binding var color: String
    let seed: String

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var initialized = false
    @State private var emojiMode = false
    @State private var lastShape: BotAvatarShape = .orb
    @State private var lastExpr: BotAvatarExpr = .calm
    @State private var lastEmoji = ""
    @State private var blinking = false
    @State private var popScale: CGFloat = 1.0
    @State private var blinkTask: Task<Void, Never>?

    private var activeColorHex: String {
        let c = color.trimmingCharacters(in: .whitespacesAndNewlines)
        return c.isEmpty ? BotAvatarColor.defaultHex : c
    }

    var body: some View {
        let spec = BotAvatarSpec.resolve(avatar: avatar, seed: seed)
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Button {
                    Haptics.selection()
                    triggerBlink()
                } label: {
                    BotAvatarCircle(avatar: avatar, fallback: seed, colorHex: activeColorHex, size: 42, forceBlink: blinking)
                        .scaleEffect(popScale)
                        .frame(width: 56, height: 56)
                        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.Surface.separator, lineWidth: 0.75))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Avatar")

                VStack(alignment: .leading, spacing: 8) {
                    Picker("Avatar", selection: $emojiMode) {
                        Text("Geometric").tag(false)
                        Text("Emoji").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: emojiMode) { _, isEmoji in
                        guard initialized else { return }
                        Haptics.selection()
                        if isEmoji {
                            avatar = lastEmoji
                        } else {
                            avatar = "f:\(lastShape.rawValue):\(lastExpr.rawValue)"
                        }
                    }

                    Button {
                        Haptics.selection()
                        let sh = BotAvatarShape.allCases.randomElement() ?? .orb
                        let ex = BotAvatarExpr.allCases.randomElement() ?? .calm
                        let col = BotAvatarColor.palette.randomElement() ?? BotAvatarColor.palette[0]
                        emojiMode = false
                        lastShape = sh
                        lastExpr = ex
                        avatar = "f:\(sh.rawValue):\(ex.rawValue)"
                        color = col.hex
                        triggerBlink()
                    } label: {
                        Label("Randomize", systemImage: "shuffle")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }
            }

            if !emojiMode {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Shape")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 6), spacing: 6) {
                        ForEach(BotAvatarShape.allCases) { sh in
                            let selected = spec.isFace && spec.shape == sh
                            Button {
                                Haptics.selection()
                                lastShape = sh
                                avatar = "f:\(sh.rawValue):\(lastExpr.rawValue)"
                            } label: {
                                BotFaceCanvas(shape: sh, expr: lastExpr, blink: false, colorHex: activeColorHex, size: 24, dark: scheme == .dark)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 36)
                                    .background(
                                        selected ? Color.primary.opacity(0.08) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                                            .strokeBorder(selected ? Color.primary.opacity(0.6) : Theme.Surface.separator, lineWidth: selected ? 1.25 : 0.75)
                                    )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(sh.labelKey)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Expression")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 8), spacing: 5) {
                        ForEach(BotAvatarExpr.allCases) { ex in
                            let selected = spec.isFace && spec.expr == ex
                            Button {
                                Haptics.selection()
                                lastExpr = ex
                                avatar = "f:\(lastShape.rawValue):\(ex.rawValue)"
                            } label: {
                                BotFaceCanvas(shape: lastShape, expr: ex, blink: false, colorHex: activeColorHex, size: 22, dark: scheme == .dark)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 34)
                                    .background(
                                        selected ? Color.primary.opacity(0.08) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .strokeBorder(selected ? Color.primary.opacity(0.6) : Theme.Surface.separator, lineWidth: selected ? 1.25 : 0.75)
                                    )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(ex.labelKey)
                        }
                    }
                }
            } else {
                TextField("Custom emoji (optional)", text: Binding(
                    get: { avatar },
                    set: {
                        avatar = $0
                        lastEmoji = $0
                    }
                ))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Color")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 6), spacing: 8) {
                    ForEach(BotAvatarColor.palette) { sw in
                        let selected = activeColorHex.caseInsensitiveCompare(sw.hex) == .orderedSame
                        let rgb = botFaceBodyRGB(sw.hex)
                        let lum = botAvatarLuminance(rgb)
                        let needsRim = (scheme != .dark && lum > 0.80) || (scheme == .dark && lum < 0.22)
                        Button {
                            Haptics.selection()
                            color = sw.hex
                        } label: {
                            ZStack {
                                if selected {
                                    Circle()
                                        .strokeBorder(Color.primary, lineWidth: 1.5)
                                        .frame(width: 28, height: 28)
                                }
                                Circle()
                                    .fill(Color(red: rgb.r, green: rgb.g, blue: rgb.b))
                                    .frame(width: 21, height: 21)
                                    .overlay {
                                        if needsRim {
                                            Circle().strokeBorder(Color.primary.opacity(0.24), lineWidth: 0.75)
                                        }
                                    }
                            }
                            .frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(sw.id)
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .onAppear {
            guard !initialized else { return }
            let trimmed = avatar.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || BotAvatarSpec.isFaceToken(trimmed) {
                let resolved = BotAvatarSpec.resolve(avatar: trimmed, seed: seed)
                emojiMode = false
                lastShape = resolved.shape
                lastExpr = resolved.expr
            } else {
                emojiMode = true
                lastShape = BotAvatarSpec.defaultShape(seed: seed)
                lastExpr = .calm
                lastEmoji = trimmed
            }
            if color.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                color = BotAvatarColor.defaultHex
            }
            initialized = true
        }
        .onDisappear {
            blinkTask?.cancel()
            blinkTask = nil
        }
    }

    private func triggerBlink() {
        blinkTask?.cancel()
        guard !reduceMotion else { return }
        blinking = true
        withAnimation(.spring(response: 0.18, dampingFraction: 0.55)) {
            popScale = 0.92
        }
        blinkTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(90))
            guard !Task.isCancelled else { return }
            withAnimation(.spring(response: 0.24, dampingFraction: 0.5)) {
                popScale = 1.0
            }
            try? await Task.sleep(for: .milliseconds(60))
            guard !Task.isCancelled else { return }
            blinking = false
        }
    }
}
