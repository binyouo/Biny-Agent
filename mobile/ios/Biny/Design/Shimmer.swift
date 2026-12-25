import SwiftUI
import UIKit

/// A highlight that sweeps across the text, like the desktop's
/// `.shimmer-text`: a band that travels from fully off the leading edge to
/// fully off the trailing one, lighting the text's own pixels.
///
/// The band is a gradient the render server moves, laid over the text and
/// kept to what the text covers (source atop). The text is there once: the
/// band used to be masked by a second copy of it, and whenever the two were
/// laid out apart (a command changing under an ancestor's animation, a row
/// resizing) the label showed a blurred double. Then a shader lit the pixels
/// under a `TimelineView`, sixty times a second on the main thread for as
/// long as an agent worked: more than half of what its open chat cost at
/// rest (postmortem 400).
private struct Shimmer: ViewModifier {
    let active: Bool
    let translucent: Bool
    /// Visual effects off (or Reduce Motion): the label stays as it is.
    @PlainEffects private var plain

    func body(content: Content) -> some View {
        if !active || plain {
            content
        } else if translucent {
            ShaderShimmer(content: content)
        } else {
            content
                .overlay {
                    ShimmerSweep()
                        .blendMode(.sourceAtop)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                .compositingGroup()
        }
    }
}

/// The sweep, on the wall clock: every label's band is at the same place in
/// its text, whenever each came on screen.
struct ShimmerSweep: UIViewRepresentable {
    /// Seconds per sweep, the desktop's `shimmerTextSweep` period.
    static let period: Double = 2
    /// The band's colour in its middle.
    static let light = Color.primary.opacity(0.75)

    static func band(_ width: CGFloat) -> CGFloat { max(width * 0.4, 32) }

    func makeUIView(context: Context) -> SweepView { SweepView() }
    func updateUIView(_ view: SweepView, context: Context) {
        view.light = Self.light.resolve(in: context.environment).cgColor
    }

    final class SweepView: UIView {
        static let key = "sweep"
        private let gradient = CAGradientLayer()

        var light: CGColor? {
            didSet {
                guard let light, light != oldValue, let clear = light.copy(alpha: 0) else { return }
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                gradient.colors = [clear, light, clear]
                CATransaction.commit()
            }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            clipsToBounds = true
            gradient.startPoint = CGPoint(x: 0, y: 0.5)
            gradient.endPoint = CGPoint(x: 1, y: 0.5)
            layer.addSublayer(gradient)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            let band = ShimmerSweep.band(bounds.width)
            let size = CGSize(width: band, height: bounds.height)
            guard gradient.bounds.size != size else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            // Not `frame`, which moves with the transform.
            gradient.bounds = CGRect(origin: .zero, size: size)
            gradient.position = CGPoint(x: -band / 2, y: size.height / 2)
            CATransaction.commit()
            sync()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            sync()
        }

        private func sync() {
            gradient.removeAnimation(forKey: Self.key)
            guard window != nil, bounds.width > 0 else { return }
            let a = CABasicAnimation(keyPath: "transform.translation.x")
            a.fromValue = 0
            a.toValue = bounds.width + ShimmerSweep.band(bounds.width)
            a.duration = ShimmerSweep.period
            a.repeatCount = .infinity
            a.timingFunction = CAMediaTimingFunction(name: .linear)
            let now = CACurrentMediaTime()
            a.beginTime = gradient.convertTime(now - Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: ShimmerSweep.period), from: nil)
            // At 30 the band stepped ~7pt a frame and read as a stutter; the
            // eye needs no more than 60.
            a.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
            a.isRemovedOnCompletion = false
            gradient.add(a, forKey: Self.key)
        }

        #if DEBUG
        var isSweeping: Bool { gradient.animation(forKey: Self.key) != nil }
        /// Stops the band where it is at `phase` of a sweep.
        func hold(at phase: Double) {
            gradient.removeAnimation(forKey: Self.key)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            gradient.setAffineTransform(CGAffineTransform(translationX: phase * (bounds.width + ShimmerSweep.band(bounds.width)), y: 0))
            CATransaction.commit()
        }
        #endif
    }
}

/// The same band by a shader, a frame at a time on the main thread. For text
/// that is see-through (the original under a translation on its way): the
/// band has to add cover there, and source atop only recolours.
struct ShaderShimmer<Content: View>: View {
    let content: Content

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60)) { timeline in
            let phase = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: ShimmerSweep.period) / ShimmerSweep.period
            content.modifier(ShimmerBand(phase: phase))
        }
    }
}

/// One frame of it.
struct ShimmerBand: ViewModifier {
    let phase: Double

    func body(content: Content) -> some View {
        content.visualEffect { [phase] view, proxy in
            let width = proxy.size.width
            let band = ShimmerSweep.band(width)
            return view.colorEffect(ShaderLibrary.shimmerBand(
                .float(-band / 2 + phase * (width + band)),
                .float(band / 2),
                .color(Color.primary.opacity(0.75))
            ))
        }
    }
}

extension View {
    /// `translucent`: the text's colour is see-through.
    func shimmer(active: Bool, translucent: Bool = false) -> some View {
        modifier(Shimmer(active: active, translucent: translucent))
    }
}
