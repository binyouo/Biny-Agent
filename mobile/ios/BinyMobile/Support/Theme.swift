import SwiftUI
import UIKit

enum Palette {
    static let background = Color(hex: 0x111317)
    static let raised = Color(hex: 0x191C21)
    static let control = Color(hex: 0x262A30)
    static let card = Color(hex: 0x262A30)
    static let bubble = Color(hex: 0x262A30)
    static let controlActive = Color(hex: 0x3A3E47)
    static let segmentOn = Color.white.opacity(0.16)
    static let traceLine = Color(hex: 0x2A2D33)
    static let controlBorder = Color.white.opacity(0.08)
    static let hairline = Color.white.opacity(0.08)
    static let text = Color(hex: 0xF2F3F5)
    static let secondary = Color(hex: 0x8E929A)
    static let tertiary = Color(hex: 0x5F636B)
    static let blue = Color(hex: 0x5BA4EA)
    static let green = Color(hex: 0x4CC38A)
    static let amber = Color(hex: 0xF5A623)
    static let red = Color(hex: 0xF2575A)
    static let toolError = Color(hex: 0xC77478)
    static let purple = Color(hex: 0x8A86F4)
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

struct SheetDoneButton: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        Button("完成") { dismiss() }.fontWeight(.semibold)
    }
}

struct SheetCloseButton: View {
    @Environment(\.dismiss) private var dismiss
    @ViewBuilder var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            Button(role: .close) { dismiss() }
        } else {
            Button("取消") { dismiss() }
        }
        #else
        Button("取消") { dismiss() }
        #endif
    }
}

extension View {
    @ViewBuilder func sheetZoomSource(_ id: String, in namespace: Namespace.ID?, cornerRadius: CGFloat) -> some View {
        if #available(iOS 18.0, *), let namespace {
            matchedTransitionSource(id: id, in: namespace) { $0.clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)) }
        } else {
            self
        }
    }

    @ViewBuilder func sheetZoom(_ id: String, in namespace: Namespace.ID, enabled: Bool) -> some View {
        if #available(iOS 18.0, *), enabled {
            navigationTransition(.zoom(sourceID: id, in: namespace))
        } else {
            self
        }
    }
}

extension Animation {
    static let liquid = Animation.spring(response: 0.38, dampingFraction: 0.8)
}

extension View {
    @ViewBuilder func glassSurface<S: InsettableShape>(_ shape: S) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            glassEffect(.regular, in: shape)
        } else {
            solidSurface(shape)
        }
        #else
        solidSurface(shape)
        #endif
    }

    fileprivate func solidSurface<S: InsettableShape>(_ shape: S) -> some View {
        background(shape.fill(Palette.control))
            .overlay(shape.strokeBorder(Palette.controlBorder, lineWidth: 0.75))
            .shadow(color: .black.opacity(0.35), radius: 10, y: 6)
    }
}

extension View {
    @ViewBuilder func topBar<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            safeAreaBar(edge: .top, spacing: 0, content: content)
        } else {
            safeAreaInset(edge: .top, spacing: 0) { content().background(Palette.background) }
        }
        #else
        safeAreaInset(edge: .top, spacing: 0) { content().background(Palette.background) }
        #endif
    }

    @ViewBuilder func bottomBar<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            safeAreaBar(edge: .bottom, spacing: 0, content: content)
        } else {
            safeAreaInset(edge: .bottom, spacing: 0, content: content)
        }
        #else
        safeAreaInset(edge: .bottom, spacing: 0, content: content)
        #endif
    }
}

struct GlassButtonStyle<S: InsettableShape>: ButtonStyle {
    let shape: S

    @ViewBuilder func makeBody(configuration: Configuration) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            configuration.label.contentShape(shape).glassEffect(.regular.interactive(), in: shape)
        } else {
            pressed(configuration)
        }
        #else
        pressed(configuration)
        #endif
    }

    private func pressed(_ configuration: Configuration) -> some View {
        configuration.label
            .contentShape(shape)
            .solidSurface(shape)
            .scaleEffect(configuration.isPressed ? 0.93 : 1)
            .animation(.spring(response: 0.28, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

struct GlassSegments<Item: Identifiable & Hashable>: View {
    let items: [Item]
    @Binding var selection: Item
    var fills = false
    let title: (Item) -> String
    @Namespace private var indicator

    var body: some View {
        HStack(spacing: 0) {
            ForEach(items) { item in
                let on = item == selection
                Button { withAnimation(.liquid) { selection = item } } label: {
                    Text(title(item))
                        .font(.subheadline.weight(on ? .medium : .regular))
                        .foregroundStyle(on ? Palette.text : Palette.secondary)
                        .padding(.horizontal, 14)
                        .frame(maxWidth: fills ? .infinity : nil, minHeight: 29)
                        .background {
                            if on { Capsule().fill(Palette.segmentOn).matchedGeometryEffect(id: "on", in: indicator) }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .glassSurface(Capsule())
        .sensoryFeedback(.selection, trigger: selection)
    }
}

struct BinyAvatar: View {
    var size: CGFloat = 72

    var body: some View {
        Image(uiImage: UIImage(named: "avatar") ?? UIImage())
            .resizable()
            .scaledToFill()
            .scaleEffect(1.26)
            .frame(width: size, height: size)
            .background(Palette.control)
            .clipShape(Circle())
            .accessibilityHidden(true)
    }
}

enum RelativeTime {
    private static let precise: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private static let plain = ISO8601DateFormatter()
    private static let relative: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.unitsStyle = .full
        return formatter
    }()

    static func date(_ iso: String) -> Date? { precise.date(from: iso) ?? plain.date(from: iso) }

    static func clock(_ iso: String, now: Date = .now) -> String {
        guard let date = precise.date(from: iso) ?? plain.date(from: iso) else { return "" }
        return date.formatted(Calendar.current.isDate(date, inSameDayAs: now) ? .dateTime.hour().minute() : .dateTime.month().day().hour().minute())
    }

    static func text(_ iso: String, now: Date = .now) -> String {
        guard let date = precise.date(from: iso) ?? plain.date(from: iso) else { return "" }
        if now.timeIntervalSince(date) < 60 { return "刚刚" }
        return relative.localizedString(for: date, relativeTo: now)
    }
}

extension Palette {
    static let userBubble = LinearGradient(colors: [blue.opacity(0.22), purple.opacity(0.16)], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let glow: [Color] = [blue, purple, Color(hex: 0xE46FC0), amber, blue]
}

extension AnyTransition {
    static let messageAppear = AnyTransition.asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity)
}

extension View {
    func shimmering(_ active: Bool) -> some View { modifier(Shimmer(active: active)) }

    func intelligenceGlow<S: Shape>(_ active: Bool, in shape: S) -> some View { modifier(IntelligenceGlow(active: active, shape: shape)) }

    func readableWidth() -> some View { frame(maxWidth: 760).frame(maxWidth: .infinity) }
}

private struct Shimmer: ViewModifier {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let period = 1.8

    func body(content: Content) -> some View {
        content.overlay {
            if active && !reduceMotion {
                TimelineView(.animation) { context in
                    let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Self.period) / Self.period
                    let center = phase * 2 - 0.5
                    LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: Palette.text, location: 0.5), .init(color: .clear, location: 1)],
                                   startPoint: UnitPoint(x: center - 0.35, y: 0.5), endPoint: UnitPoint(x: center + 0.35, y: 0.5))
                }
                .mask { content }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
    }
}

private let glowPeriod = 4.0

private struct IntelligenceGlow<S: Shape>: ViewModifier {
    let active: Bool
    let shape: S
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.background {
            ZStack {
                if active {
                    TimelineView(.animation(minimumInterval: nil, paused: reduceMotion)) { context in
                        let turns = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: glowPeriod) / glowPeriod
                        let gradient = AngularGradient(colors: Palette.glow, center: .center, angle: .degrees(turns * 360))
                        ZStack {
                            shape.stroke(gradient, lineWidth: 8).blur(radius: 14).opacity(0.75)
                            shape.stroke(gradient, lineWidth: 1.5).blur(radius: 1.5)
                        }
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                    .transition(.opacity)
                }
            }
            .animation(.easeInOut(duration: 0.45), value: active)
        }
    }
}
