import SwiftUI
import UIKit

/// 右边缘的轮次短线：每条对应一轮对话，长的是正在看的那一轮。按住后上下拖，旁边显示那一轮你说了什么，松开跳过去。
/// 手势挂在时间线上而不是短线上，所以在这里快速滑动仍然是普通滚动。
enum TurnRail {
    struct Mark: Equatable {
        let id: String
        let text: String
    }

    static let spacing: CGFloat = 15
    /// 从右边缘起这么宽的范围内按住才算抓住短线。
    static let gripWidth: CGFloat = 24
    static let pressDuration: TimeInterval = 0.15

    /// 轮次太多时压缩间距，整条短线始终放得下。
    static func step(count: Int, height: CGFloat) -> CGFloat {
        min(spacing, max(height - 160, 40) / CGFloat(max(count - 1, 1)))
    }

    static func top(count: Int, height: CGFloat) -> CGFloat {
        (height - step(count: count, height: height) * CGFloat(count - 1)) / 2
    }

    static func index(at y: CGFloat, count: Int, height: CGFloat) -> Int {
        let raw = (y - top(count: count, height: height)) / step(count: count, height: height)
        return min(max(Int(raw.rounded()), 0), count - 1)
    }

    /// 只有落在短线附近才抓住，其余位置留给内容。
    static func grips(_ point: CGPoint, count: Int, size: CGSize) -> Bool {
        let start = top(count: count, height: size.height)
        return count > 1 && point.x >= size.width - gripWidth && point.y >= start - 22 && point.y <= size.height - start + 22
    }
}

struct TurnRailView: View {
    let marks: [TurnRail.Mark]
    let current: String?
    /// 手指所在的高度；没有抓住时为 nil。
    let finger: CGFloat?

    var body: some View {
        GeometryReader { proxy in
            let height = proxy.size.height
            let step = TurnRail.step(count: marks.count, height: height)
            let top = TurnRail.top(count: marks.count, height: height)
            let picked = finger.map { TurnRail.index(at: $0, count: marks.count, height: height) }
            let lit = picked ?? marks.firstIndex { $0.id == current }
            ZStack(alignment: .topTrailing) {
                ForEach(marks.indices, id: \.self) { index in
                    let y = top + step * CGFloat(index)
                    let swell = finger.map { exp(-pow(($0 - y) / 26, 2)) } ?? 0
                    Capsule()
                        .fill(Palette.text.opacity(index == lit ? 0.95 : 0.28 + 0.5 * swell))
                        .frame(width: (index == lit ? 11 : 6) + 18 * swell, height: step < 5 ? 1.5 : 2)
                        .offset(y: y - 1)
                }
                if let picked {
                    preview(picked)
                        .offset(y: min(max(top + step * CGFloat(picked) - 44, 8), max(height - 104, 8)))
                        .padding(.trailing, 33)
                        .transition(.opacity)
                }
            }
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
            .animation(.quick, value: lit)
            .animation(.quick, value: finger == nil)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func preview(_ index: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(index + 1) / \(marks.count)").font(.caption.monospacedDigit()).foregroundStyle(Palette.secondary)
            Text(marks[index].text).font(.subheadline).foregroundStyle(Palette.text).lineLimit(3)
        }
        .padding(14)
        .frame(maxWidth: 280, alignment: .leading)
        .glassSurface(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// 抓住短线的长按：按住片刻才开始，先动起来的就是滚动。
@available(iOS 18.0, *)
struct TurnRailGesture: UIGestureRecognizerRepresentable {
    let count: Int
    let size: CGSize
    let onMove: (CGFloat) -> Void
    /// 松手时给出高度；被系统打断时为 nil，不跳转。
    let onEnd: (CGFloat?) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        let converter: CoordinateSpaceConverter
        var count = 0
        var size = CGSize.zero

        init(converter: CoordinateSpaceConverter) { self.converter = converter }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            TurnRail.grips(converter.localLocation, count: count, size: size)
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(converter: converter) }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = TurnRail.pressDuration
        recognizer.delegate = context.coordinator
        context.coordinator.count = count
        context.coordinator.size = size
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        context.coordinator.count = count
        context.coordinator.size = size
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        let y = context.converter.localLocation.y
        switch recognizer.state {
        case .began, .changed: onMove(y)
        case .ended: onEnd(y)
        case .cancelled, .failed: onEnd(nil)
        default: break
        }
    }
}
