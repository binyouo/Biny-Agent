import SwiftUI
import UIKit

/// A small mark that moves for as long as it is on screen (an agent at work,
/// a spinner), played by the render server. In a `TimelineView` each frame is
/// the app's: its main thread runs the hosting graph of the row the mark
/// stands in, 10 to 25 times a second for hours, beside the scroll and the
/// page switches it competes with (postmortem 331, 371, 399). Here the frames
/// are drawn once and handed over, and the app sleeps.
///
/// The frames hold shape only: the colour is the foreground style around the
/// mark, laid under them, so light and dark and a tint need no new frames.
struct FrameLoop: View {
    /// What to play. Marks of one clip and size share their frames.
    struct Clip {
        let name: String
        let side: CGFloat
        let count: Int
        /// Seconds for one pass.
        let period: Double
        /// Draws a frame's shape in a box `side` points wide.
        let draw: @MainActor (CGContext, _ frame: Int) -> Void
    }

    let clip: Clip

    var body: some View {
        Rectangle()
            .fill(.foreground)
            .frame(width: clip.side, height: clip.side)
            .mask { Player(clip: clip) }
    }

    private struct Player: UIViewRepresentable {
        let clip: Clip
        @Environment(\.displayScale) private var scale

        func makeUIView(context: Context) -> LoopView { LoopView() }
        func updateUIView(_ view: LoopView, context: Context) { view.play(clip, scale: scale) }
        func sizeThatFits(_ proposal: ProposedViewSize, uiView: LoopView, context: Context) -> CGSize? {
            CGSize(width: clip.side, height: clip.side)
        }
    }

    final class LoopView: UIView {
        static let key = "loop"
        private var clip: Clip?
        private var scale: CGFloat = 0

        func play(_ clip: Clip, scale: CGFloat) {
            guard clip.name != self.clip?.name || clip.side != self.clip?.side || scale != self.scale else { return }
            self.clip = clip
            self.scale = scale
            isUserInteractionEnabled = false
            sync()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            sync()
        }

        private func sync() {
            layer.removeAnimation(forKey: Self.key)
            guard let clip, scale > 0, window != nil else { return }
            let frames = FrameLoop.frames(clip, scale: scale)
            layer.contentsScale = scale
            layer.contents = frames.first
            let a = CAKeyframeAnimation(keyPath: "contents")
            a.values = frames
            a.calculationMode = .discrete
            a.duration = clip.period
            a.repeatCount = .infinity
            // On the wall clock, as every other mark: a column of them moves
            // in step whenever each came on screen.
            let now = CACurrentMediaTime()
            a.beginTime = layer.convertTime(now - Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: clip.period), from: nil)
            // No faster than its frames change: the panel stays slow for it.
            let rate = Float(Double(clip.count) / clip.period)
            a.preferredFrameRateRange = CAFrameRateRange(minimum: min(rate, 10), maximum: max(30, rate), preferred: rate)
            a.isRemovedOnCompletion = false
            layer.add(a, forKey: Self.key)
        }

        #if DEBUG
        var isPlaying: Bool { layer.animation(forKey: Self.key) != nil }
        #endif
    }

    private static var drawn: [String: [CGImage]] = [:]

    /// The clip's frames, drawn the first time they're asked for.
    static func frames(_ clip: Clip, scale: CGFloat) -> [CGImage] {
        let key = "\(clip.name) \(clip.side) \(scale)"
        if let done = drawn[key] { return done }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        format.preferredRange = .standard
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: clip.side, height: clip.side), format: format)
        let made = (0..<clip.count).compactMap { i in renderer.image { clip.draw($0.cgContext, i) }.cgImage }
        drawn[key] = made
        return made
    }
}
