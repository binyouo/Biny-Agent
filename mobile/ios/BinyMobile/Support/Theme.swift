import SwiftUI
import UIKit

/// 深色界面的颜色与常用控件。中性色统一取同一冷灰色相，按层级逐级提亮：
/// 页面底色 → 浮层/代码块 → Sheet → 控件 → 选中态；语义色只用于状态，不做装饰。
enum Palette {
    // 中性层级
    static let background = Color(hex: 0x111317)
    static let raised = Color(hex: 0x191C21)
    static let pageSheet = Color(hex: 0x1D2025)
    static let modelSheet = Color(hex: 0x23262C)
    static let control = Color(hex: 0x262A30)
    static let card = Color(hex: 0x262A30)
    static let bubble = Color(hex: 0x262A30)
    static let controlActive = Color(hex: 0x3A3E47)
    static let listSegmentTrack = Color(hex: 0x23262C)
    static let listSegmentOn = Color(hex: 0x474B54)
    static let traceLine = Color(hex: 0x2A2D33)
    static let controlBorder = Color.white.opacity(0.08)
    static let hairline = Color.white.opacity(0.08)
    // 文字
    static let text = Color(hex: 0xF2F3F5)
    static let secondary = Color(hex: 0x8E929A)
    static let tertiary = Color(hex: 0x5F636B)
    // 语义色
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

/// 44pt 圆形按钮：主页、列表与对话页顶栏共用。
struct RoundButton: View {
    let systemImage: String
    var label: String
    var size: CGFloat = 44
    var badge = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: size * 0.42, weight: .regular))
                .foregroundStyle(Palette.text)
                .frame(width: size, height: size)
                .background(Circle().fill(Palette.control))
                .overlay(Circle().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
                .overlay(alignment: .topTrailing) {
                    if badge { Circle().fill(Palette.blue).frame(width: 8, height: 8).offset(x: -3, y: 3) }
                }
                .shadow(color: .black.opacity(0.35), radius: 9, y: 6)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// Sheet 顶部的胶囊按钮（完成）与圆形关闭按钮。
struct DonePill: View {
    let action: () -> Void
    var body: some View {
        Button("完成", action: action)
            .font(.system(size: 17, weight: .medium))
            .foregroundStyle(Palette.text)
            .padding(.horizontal, 18)
            .frame(height: 41)
            .background(Capsule().fill(Palette.raised))
            .overlay(Capsule().strokeBorder(Palette.controlBorder, lineWidth: 0.75))
            .buttonStyle(.plain)
    }
}

/// Biny 白兔头像；空闲时偶尔眨眼，系统减少动态效果时保持睁眼。
struct BunnyAvatar: View {
    var size: CGFloat = 72
    var blinks = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var closed = false

    var body: some View {
        Image(uiImage: UIImage(named: closed ? "bunny-blink" : "bunny") ?? UIImage())
            .resizable()
            .scaledToFill()
            .scaleEffect(1.26)
            .frame(width: size, height: size)
            .background(Palette.control)
            .clipShape(Circle())
            .accessibilityHidden(true)
            .task(id: blinks && !reduceMotion) {
                guard blinks, !reduceMotion else { closed = false; return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(4.2))
                    closed = true
                    try? await Task.sleep(for: .milliseconds(160))
                    closed = false
                }
            }
    }
}

/// 主机返回的 ISO 时间转成「3 周前」这样的相对时间。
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

    static func text(_ iso: String, now: Date = .now) -> String {
        guard let date = precise.date(from: iso) ?? plain.date(from: iso) else { return "" }
        if now.timeIntervalSince(date) < 60 { return "刚刚" }
        return relative.localizedString(for: date, relativeTo: now)
    }
}
