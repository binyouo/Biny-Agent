import SwiftUI
import UIKit

/// 每种颜色都有浅色和深色两个值，随界面外观切换。界面本身只用中性灰，彩色留给状态：绿是完成，橙是等待处理，红是失败和删除。
enum Palette {
    static let background = Color(light: 0xFFFFFF, dark: 0x1A1A1E)
    /// 设置一类分组列表的底色，行用 `raised`。
    static let grouped = Color(light: 0xF4F4F6, dark: 0x1A1A1E)
    /// 助手回复的气泡和分组列表的行；气泡在浅色下与页面同色，靠描边区分。
    static let raised = Color(light: 0xFFFFFF, dark: 0x232327)
    static let card = Color(light: 0xF4F4F6, dark: 0x232327)
    /// 卡片里面的一块：选项、命令。
    static let inset = Color(light: 0xFFFFFF, dark: 0x2D2D33)
    static let control = Color(light: 0xF1F1F4, dark: 0x2D2D33)
    static let bubble = Color(light: 0xF1F1F4, dark: 0x2D2D33)
    static let controlActive = Color(light: 0xE9E9EE, dark: 0x36363D)
    /// 分段控件选中块，叠在 `card` 轨道上。
    static let segmentOn = Color(light: 0xFFFFFF, dark: 0x36363D)
    static let code = Color(light: 0xF9F9FB, dark: 0x1F1F23)
    static let traceLine = Color(light: 0xECECF0, dark: 0x2C2C32)
    static let controlBorder = Color(light: 0x1D1D1F, dark: 0xFFFFFF, lightAlpha: 0.075, darkAlpha: 0.11)
    static let hairline = Color(light: 0xE3E3E8, dark: 0x333339)
    static let text = Color(light: 0x1C1C21, dark: 0xEDEDF1)
    static let secondary = Color(light: 0x4B4B53, dark: 0xB9B9C1)
    /// 提示文字与辅助图标。
    static let tertiary = Color(light: 0x85858D, dark: 0x8B8B94)
    /// 不可用的图标。
    static let disabled = Color(light: 0x3C3C43, dark: 0xEBEBF5, lightAlpha: 0.3, darkAlpha: 0.3)
    /// 主要操作、选中和未读；填充时上面的文字和图标用 `onAccent`。
    static let accent = Color(light: 0x45474E, dark: 0xC6C8CE)
    static let onAccent = Color(light: 0xFFFFFF, dark: 0x17181B)
    static let green = Color(light: 0x34C759, dark: 0x30D158)
    /// 完成和新增的文字；图标和开关用更亮的 `green`。
    static let moss = Color(light: 0x5F9A6C, dark: 0x87AE8D)
    static let orange = Color(light: 0xFF9500, dark: 0xFF9F0A)
    /// 等待处理的文字；图标用更亮的 `orange`。
    static let amber = Color(light: 0xB07A22, dark: 0xD6A458)
    static let red = Color(light: 0xD64545, dark: 0xF28B82)
    /// 白字的红色填充和录音指示；错误文字用 `red`。
    static let destructive = Color(light: 0xFF3B30, dark: 0xFF453A)
    static let indigo = Color(light: 0x5856D6, dark: 0x5E5CE6)
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }

    init(light: UInt32, dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) {
        let lightColor = UIColor(Color(hex: light).opacity(lightAlpha)), darkColor = UIColor(Color(hex: dark).opacity(darkAlpha))
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .light ? lightColor : darkColor })
    }
}

/// 设置一类的分组表单：页面和行用 `Palette` 的颜色，不用系统的分组底色。
struct GroupedForm<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        Form { Group(content: content).listRowBackground(Palette.raised) }
            .scrollContentBackground(.hidden)
            .background(Palette.grouped.ignoresSafeArea())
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
    // 三档弹簧都不回弹，按变化范围选：小控件、卡片与展开、整页滚动。
    static let quick = Animation.spring(response: 0.22, dampingFraction: 1)
    static let liquid = Animation.spring(response: 0.32, dampingFraction: 1)
    static let page = Animation.spring(response: 0.42, dampingFraction: 1)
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
            .pressFeedback(configuration.isPressed)
    }
}

/// 没有玻璃表面的按钮：按下时略微缩小变淡。
struct PressButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(Rectangle()).pressFeedback(configuration.isPressed)
    }
}

extension View {
    fileprivate func pressFeedback(_ pressed: Bool) -> some View {
        scaleEffect(pressed ? 0.96 : 1).opacity(pressed ? 0.85 : 1).animation(.quick, value: pressed)
    }

    /// 图标保持原来的大小，可点范围扩到至少 44×44。
    func tapTarget(alignment: Alignment = .center) -> some View {
        frame(minWidth: 44, minHeight: 44, alignment: alignment).contentShape(Rectangle())
    }
}

/// 操作的震动反馈，同一类操作各处一致。
@MainActor
enum Haptic {
    /// 切换选项、标为已读、回到底部、换图片。
    static func selection() { UISelectionFeedbackGenerator().selectionChanged() }
    /// 轻：发送、提交回答；中：开始录音、停止、拒绝、删除；硬：拖进「取消」或「编辑」。
    static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) { UIImpactFeedbackGenerator(style: style).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func error() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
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
                Button { withAnimation(.quick) { selection = item } } label: {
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
        .background(Palette.card, in: Capsule())
        .glassSurface(Capsule())
        .sensoryFeedback(.selection, trigger: selection)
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

    static func text(_ iso: String, now: Date = .now) -> String { date(iso).map { text($0, now: now) } ?? "" }

    static func text(_ date: Date, now: Date = .now) -> String {
        if now.timeIntervalSince(date) < 60 { return "刚刚" }
        return relative.localizedString(for: date, relativeTo: now)
    }
}

// 对话页的动态效果：进行中的文字微光、运行时输入框的流光描边与新内容淡入。
// 系统开启「减弱动态效果」时，微光不显示，流光描边静止。

extension Palette {
    /// 运行中输入框的流光色带，首尾同色以便旋转时无缝衔接。
    static let glow: [Color] = [accent, accent.opacity(0.1), accent.opacity(0.6), accent.opacity(0.1), accent]
}

extension AnyTransition {
    /// 时间线新出现的内容：淡入并从略低处升起。
    static let messageAppear = AnyTransition.asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity)
}

extension View {
    /// 文字上扫过一道高光，用于「思考中」「运行中」等进行状态；文字本身应使用次要色，高光才看得出来。
    func shimmering(_ active: Bool) -> some View { modifier(Shimmer(active: active)) }

    /// 运行中在控件外缘绕一圈缓慢旋转的光晕；放在表面修饰之后，光晕位于表面下方、只从边缘透出。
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
                TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { context in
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
                    TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion)) { context in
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
