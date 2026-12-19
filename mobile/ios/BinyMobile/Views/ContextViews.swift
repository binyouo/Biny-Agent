import SwiftUI

/// 思考强度的档位名，与电脑端一致。
enum ThinkingLevel {
    static func title(_ level: String) -> String {
        level == "xhigh" ? "XHigh" : level.prefix(1).uppercased() + level.dropFirst()
    }
}

/// 选择思考强度；只影响当前对话。放在菜单里时显示为一组可勾选的档位。
struct ThinkingPicker: View {
    let session: SessionModel
    let context: SessionContext

    var body: some View {
        Picker("思考强度", selection: Binding(get: { context.thinking }, set: { level in Task { await session.setThinking(level) } })) {
            ForEach(context.levels, id: \.self) { Text(ThinkingLevel.title($0)).tag($0) }
        }
    }
}

extension SessionContext.Usage {
    /// 「62% · 12.4万 / 20万」；上限不确定时只有用量。
    var summary: String {
        let count = { (value: Int) in value.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(Locale(identifier: "zh_CN"))) }
        guard let window, let fraction else { return "已用 \(count(used))" }
        return "\(fraction.formatted(.percent.precision(.fractionLength(0)))) · \(count(used)) / \(count(window))"
    }
}

/// 上下文用量圆环：过 80% 变黄，过 95% 变红。
struct UsageRing: View {
    let fraction: Double

    private var tint: Color { fraction >= 0.95 ? Palette.red : fraction >= 0.8 ? Palette.orange : Palette.secondary }

    var body: some View {
        ZStack {
            Circle().stroke(Palette.hairline, lineWidth: 2.5)
            Circle().trim(from: 0, to: fraction).stroke(tint, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90))
        }
        .frame(width: 18, height: 18)
        .animation(.liquid, value: fraction)
    }
}
