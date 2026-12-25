import SwiftUI
import UIKit

/// How often the marks that only say something is at work are drawn. They run
/// for as long as the work does, so the panel stays slow for them: left
/// unsaid, Core Animation plays each at the screen's rate, up to 120
/// (postmortem 432; Android's `Ambient`, 431).
extension CAFrameRateRange {
    /// What only fades: a breath over a second or more.
    static let ambientFade = CAFrameRateRange(minimum: 10, maximum: 30, preferred: 30)
    /// What moves: a spinner, a sweep, a running title.
    static let ambientMove = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
}

extension CAAnimation {
    /// Plays for as long as the layer is there: over and over, at `rate`, and
    /// kept when the app goes to the background.
    func endless(_ rate: CAFrameRateRange) {
        repeatCount = .infinity
        isRemovedOnCompletion = false
        preferredFrameRateRange = rate
    }
}

/// A view that plays one endless animation while it is on screen, on the
/// render server: the app sleeps through it.
class AmbientView: UIView {
    static let key = "ambient"

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// The layer that moves and what it does; nil to stand still.
    func motion() -> (layer: CALayer, animation: CAAnimation)? { nil }

    private weak var playing: CALayer?

    final func play() {
        playing?.removeAnimation(forKey: Self.key)
        playing = nil
        guard window != nil, let (layer, animation) = motion() else { return }
        layer.add(animation, forKey: Self.key)
        playing = layer
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        play()
    }

    #if DEBUG
    var isPlaying: Bool { playing?.animation(forKey: Self.key) != nil }
    #endif
}

extension View {
    /// The view breathes between full and `low`, `period` seconds each way.
    /// The breath is a mask of its own, so nothing under it is drawn again.
    func breathing(_ breathing: Bool = true, low: Float, period: Double) -> some View {
        mask { BreathingMask(breathing: breathing, low: low, period: period) }
    }
}

struct BreathingMask: UIViewRepresentable {
    var breathing: Bool
    var low: Float
    var period: Double

    func makeUIView(context: Context) -> BreathView { BreathView() }
    func updateUIView(_ view: BreathView, context: Context) { view.set(breathing: breathing, low: low, period: period) }

    final class BreathView: AmbientView {
        private var breathing = false
        private var low: Float = 1
        private var period: Double = 1

        func set(breathing: Bool, low: Float, period: Double) {
            backgroundColor = .black
            guard breathing != self.breathing || low != self.low || period != self.period else { return }
            (self.breathing, self.low, self.period) = (breathing, low, period)
            play()
        }

        override func motion() -> (layer: CALayer, animation: CAAnimation)? {
            guard breathing else { return nil }
            let a = CABasicAnimation(keyPath: "opacity")
            a.fromValue = 1
            a.toValue = low
            a.duration = period
            a.autoreverses = true
            a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            a.endless(.ambientFade)
            return (layer, a)
        }
    }
}

/// An open ring that turns once every 0.8 s; `still` (Reduce Motion), it
/// breathes instead.
struct RingSpinner: UIViewRepresentable {
    var color: Color
    var still: Bool

    func makeUIView(context: Context) -> RingView { RingView() }

    func updateUIView(_ view: RingView, context: Context) {
        view.ring.strokeColor = color.resolve(in: context.environment).cgColor
        view.still = still
    }

    final class RingView: AmbientView {
        let ring = CAShapeLayer()
        var still = false {
            didSet { if still != oldValue { play() } }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            ring.fillColor = nil
            ring.lineWidth = 2
            ring.lineCap = .round
            ring.strokeStart = 0.12
            ring.strokeEnd = 0.88
            layer.addSublayer(ring)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            let side = min(bounds.width, bounds.height)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            ring.bounds = CGRect(x: 0, y: 0, width: side, height: side)
            ring.position = CGPoint(x: bounds.midX, y: bounds.midY)
            ring.path = CGPath(ellipseIn: ring.bounds, transform: nil)
            CATransaction.commit()
        }

        override func motion() -> (layer: CALayer, animation: CAAnimation)? {
            let a = CABasicAnimation(keyPath: still ? "opacity" : "transform.rotation.z")
            a.fromValue = still ? 1 : 0
            a.toValue = still ? 0.4 : 2 * Double.pi
            a.duration = 0.8
            a.autoreverses = still
            a.timingFunction = CAMediaTimingFunction(name: still ? .easeInEaseOut : .linear)
            a.endless(still ? .ambientFade : .ambientMove)
            return (ring, a)
        }
    }
}

/// A short line that sweeps across, left to right, over and over: a page is
/// loading.
struct SweepLine: UIViewRepresentable {
    var color: Color
    /// The line's length, and where its start begins and ends, as parts of
    /// the width.
    var share: CGFloat = 0.35
    var from: CGFloat = -0.4
    var to: CGFloat = 1.05
    var period: Double = 1.1

    func makeUIView(context: Context) -> SweepView { SweepView(self) }

    func updateUIView(_ view: SweepView, context: Context) {
        view.line.backgroundColor = color.resolve(in: context.environment).cgColor
    }

    final class SweepView: AmbientView {
        let line = CALayer()
        private let sweep: SweepLine
        private var laidOut = CGSize.zero

        init(_ sweep: SweepLine) {
            self.sweep = sweep
            super.init(frame: .zero)
            clipsToBounds = true
            layer.addSublayer(line)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.size != laidOut else { return }
            laidOut = bounds.size
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            line.anchorPoint = .zero
            line.bounds = CGRect(x: 0, y: 0, width: bounds.width * sweep.share, height: bounds.height)
            line.position = CGPoint(x: sweep.from * bounds.width, y: 0)
            line.cornerRadius = min(line.bounds.width, line.bounds.height) / 2
            CATransaction.commit()
            play()
        }

        override func motion() -> (layer: CALayer, animation: CAAnimation)? {
            guard bounds.width > 0 else { return nil }
            let a = CABasicAnimation(keyPath: "position.x")
            a.fromValue = sweep.from * bounds.width
            a.toValue = sweep.to * bounds.width
            a.duration = sweep.period
            a.timingFunction = CAMediaTimingFunction(name: .linear)
            a.endless(.ambientMove)
            return (line, a)
        }
    }
}

/// The breath round a working member's dot: a disc that swells `swell` points
/// past `size` as it fades, and comes back, 1.6 s in all. On the wall clock,
/// so dots that came at different moments keep their places in the wave.
struct HaloPulse: UIViewRepresentable {
    var color: Color
    var size: CGFloat
    /// Where in the breath it is, in breaths.
    var phase: Double = 0

    static let swell: CGFloat = 6
    static let period = 1.6

    func makeUIView(context: Context) -> HaloView { HaloView() }

    func updateUIView(_ view: HaloView, context: Context) {
        view.disc.backgroundColor = color.resolve(in: context.environment).cgColor
        view.set(size: size, phase: phase)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: HaloView, context: Context) -> CGSize? {
        CGSize(width: size, height: size)
    }

    final class HaloView: AmbientView {
        let disc = CALayer()
        private var size: CGFloat = 0
        private var phase: Double = 0

        override init(frame: CGRect) {
            super.init(frame: frame)
            layer.addSublayer(disc)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        func set(size: CGFloat, phase: Double) {
            guard size != self.size || phase != self.phase else { return }
            (self.size, self.phase) = (size, phase)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            // Drawn at its largest and scaled down, so it stays sharp.
            let most = size + HaloPulse.swell
            disc.bounds = CGRect(x: 0, y: 0, width: most, height: most)
            disc.cornerRadius = most / 2
            disc.position = CGPoint(x: size / 2, y: size / 2)
            disc.opacity = 0
            CATransaction.commit()
            play()
        }

        override func motion() -> (layer: CALayer, animation: CAAnimation)? {
            guard size > 0 else { return nil }
            let grow = CABasicAnimation(keyPath: "transform.scale")
            grow.fromValue = size / (size + HaloPulse.swell)
            grow.toValue = 1
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 0.2
            fade.toValue = 0
            let g = CAAnimationGroup()
            g.animations = [grow, fade]
            g.duration = HaloPulse.period / 2
            g.autoreverses = true
            g.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            let now = Date.now.timeIntervalSinceReferenceDate / HaloPulse.period + phase
            g.beginTime = disc.convertTime(CACurrentMediaTime(), from: nil) - now.truncatingRemainder(dividingBy: 1) * HaloPulse.period
            g.endless(.ambientFade)
            return (disc, g)
        }
    }
}
