import SwiftUI
import UIKit

enum Palette {
    static let background = Color(hex: 0x111317)
    static let raised = Color(hex: 0x191C21)
    static let control = Color(hex: 0x262A30)
    static let card = Color(hex: 0x262A30)
    static let bubble = Color(hex: 0x262A30)
    static let controlActive = Color(hex: 0x3A3E47)
    /// 分段控件选中块；叠在玻璃或实色轨道上都保持同一亮度差。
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

/// Sheet 导航栏右侧的「完成」，放在 `.confirmationAction`，由系统按平台绘制（iOS 26 是玻璃按钮）。
struct SheetDoneButton: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        Button("完成") { dismiss() }.fontWeight(.semibold)
    }
}

/// Sheet 导航栏左侧的关闭，放在 `.cancellationAction`：iOS 26 是系统的关闭（×）按钮，更早的系统是「取消」。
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

/// 从输入区控件弹出的面板：iOS 18 起面板从来源控件放大展开，关闭或下拉时缩回原处，减少动态效果时系统改为淡入淡出。
/// iOS 17 和从导航栏菜单打开时保持系统默认的底部弹出；系统找不到来源时会从屏幕中央放大，所以只在确有来源时开启。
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
    /// 界面切换、展开与按压共用的弹簧：略带回弹，不拖尾。
    static let liquid = Animation.spring(response: 0.38, dampingFraction: 0.8)
}

// 浮在内容上的控件用液态玻璃：iOS 26 交给系统 glassEffect（会折射下方内容，按压时形变并随手指高光）；
// 更早的系统保留原来的实色填充、描边和投影，按压时用弹簧缩放。用 Xcode 26 之前的 SDK 编译时同样只走后者。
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
    /// 顶部常驻栏（分段控件）：iOS 26 用 `safeAreaBar`，列表滚到它下面时有系统的边缘渐隐；
    /// 更早的系统用 `safeAreaInset` 并铺页面底色，避免列表行从控件后面透出来。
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

    /// 底部常驻栏（输入框、提醒）：iOS 26 用 `safeAreaBar`，滚动内容经过时有系统的边缘渐隐；更早的系统用 `safeAreaInset`。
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

/// 玻璃按钮：标签只负责内容和尺寸，表面与按压反馈由这里统一提供。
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

/// 玻璃轨道上的分段选择：选中块在选项之间弹簧滑动。`fills` 为 true 时各段等分整行宽度。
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

/// Biny 角色头像，静态图。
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

    /// 当天只显示时刻，其它日子带上日期。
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

// 对话页的动态效果：进行中的文字微光、运行时输入框的流光描边、用户气泡的强调色渐变与新内容淡入。
// 系统开启「减弱动态效果」时，微光不显示，流光描边静止。

extension Palette {
    /// 用户气泡：叠在浮层色上的低饱和蓝紫渐变，和助手的无底色正文区分开。
    static let userBubble = LinearGradient(colors: [blue.opacity(0.22), purple.opacity(0.16)], startPoint: .topLeading, endPoint: .bottomTrailing)
    /// 运行中输入框的流光色带，首尾同色以便旋转时无缝衔接。
    static let glow: [Color] = [blue, purple, Color(hex: 0xE46FC0), amber, blue]
}

extension AnyTransition {
    /// 时间线新出现的内容：淡入并从略低处升起。
    static let messageAppear = AnyTransition.asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity)
}

extension View {
    /// 文字上扫过一道高光，用于「思考中」「运行中」等进行状态；文字本身应使用次要色，高光才看得出来。
    func shimmering(_ active: Bool) -> some View { modifier(Shimmer(active: active)) }

    /// 运行中在控件外缘绕一圈缓慢旋转的彩色光晕；放在表面修饰之后，光晕位于表面下方、只从边缘透出。
    func intelligenceGlow<S: Shape>(_ active: Bool, in shape: S) -> some View { modifier(IntelligenceGlow(active: active, shape: shape)) }

    /// iPad 等宽屏上把对话内容收成居中的阅读宽度，手机上不受影响。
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
                    // 高光中心从左侧外 0.5 扫到右侧外 1.5，两端都完全移出文字再循环。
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

/// 泛型类型不能有静态存储属性，旋转周期放在文件级。
private let glowPeriod = 4.0

private struct IntelligenceGlow<S: Shape>: ViewModifier {
    let active: Bool
    let shape: S
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.background {
            // 动画只作用于光晕的出现与消失，不改变控件内部按钮的过渡节奏。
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
