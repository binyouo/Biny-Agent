import SwiftUI
import UIKit

/// The wake a finger leaves as it slides over the chat: the page lies under a
/// thin sheet of water, and the finger drags through it. The water is a
/// small wave simulation over the window (a height per 6pt cell): where the
/// finger passes it is pushed down, and from there swells spread, run into
/// each other into a wake behind the finger, and settle. The swell shows
/// twice: the text under it bends with the surface (`TouchRippleLeaf`, on
/// the same text and bubble leaves the send's wave passes through, so no
/// scroller, table or web view ever sits under a layer effect), and a faint
/// shade of the surface lies over the page (`TouchRippleSurface`). The
/// finger is read off the scroll view's own pan, never a gesture of ours,
/// so the scroll is exactly as it was. Reduce Motion: none of it.
@Observable
@MainActor
final class TouchRipples {
    /// The surface as the shaders read it: heights in an image's alpha, one
    /// pixel per cell. nil while the water is still.
    struct State {
        var heights: Image?
        var grid = CGSize(width: 1, height: 1)
        /// Where the water moves, in window points (with the cells a slope
        /// reads either side): a line outside it is drawn as it is, with no
        /// layer effect. Every line on screen through a layer effect at
        /// every tick dropped frames while a finger scrolled (Discord:
        /// testForCat); the wake covers a few lines.
        var wet: CGRect = .null
    }

    private(set) var state = State()

    // Keep in step with TouchRipple.metal and TouchRipple.kt.
    static let cell: CGFloat = 6
    static let maxShift: CGFloat = 3
    /// Steps a second, whatever the display runs at.
    static let rate: Double = 120
    /// pt/s a swell runs.
    static let speed: Float = 130
    /// How fast the water calms, per second (on its motion and its height).
    static let damping: Float = 1.4
    /// pt, the finger's width in the water.
    static let radius: Float = 12
    /// How deep the finger pushes, per pt it slides.
    static let push: Float = 0.0045

    @ObservationIgnored private var cols = 0
    @ObservationIgnored private var rows = 0
    @ObservationIgnored private var height: [Float] = []
    @ObservationIgnored private var before: [Float] = []
    @ObservationIgnored private var after: [Float] = []
    @ObservationIgnored private var pixels: [UInt8] = []
    @ObservationIgnored private var finger: CGPoint?
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var lastTick: CFTimeInterval = 0
    @ObservationIgnored private var owed: Double = 0
    @ObservationIgnored private var peak: Float = 0
    @ObservationIgnored private var lastPublish: CFTimeInterval = 0
    /// How often the surface the shaders read changes while a finger is in
    /// the water (at 30 the swell trailed visibly behind the finger), and
    /// once it lifts. Not every frame: each change re-runs the body of every
    /// line on screen, inside its list cell, and at a 120 Hz panel that took
    /// the main thread from the scroll under the finger (postmortem 371).
    /// The wave always steps at `rate`.
    static let fingerPublishRate: Double = 60
    static let calmPublishRate: Double = 30
    private static let colorSpace = CGColorSpaceCreateDeviceRGB()
    #if DEBUG
    @ObservationIgnored private var stroke: (from: CGPoint, to: CGPoint, at: CFTimeInterval)?
    #endif

    /// The window the water covers, in points.
    func cover(_ size: CGSize) {
        let c = Int((size.width / Self.cell).rounded(.up)) + 2
        let r = Int((size.height / Self.cell).rounded(.up)) + 2
        guard c != cols || r != rows, c > 2, r > 2 else { return }
        cols = c
        rows = r
        height = Array(repeating: 0, count: c * r)
        before = height
        after = height
        pixels = Array(repeating: 0, count: c * r * 4)
        calm()
    }

    /// One step of the scroll view's pan, in window space.
    func track(_ pan: UIPanGestureRecognizer) {
        let at = pan.location(in: nil)
        switch pan.state {
        case .began:
            finger = at
        case .changed:
            if let from = finger { press(from, at) }
            finger = at
            wake()
        default:
            if let from = finger { press(from, at) }
            finger = nil
        }
    }

    #if DEBUG
    /// The water last laid over a chat, for ScrollStress's finger.
    static weak var devLatest: TouchRipples?

    /// A finger the scroll benchmark slides (nil lifts it), as `track` reads a real one.
    func devFinger(_ at: CGPoint?) {
        if let at {
            if let from = finger { press(from, at) }
            finger = at
            wake()
        } else {
            finger = nil
        }
    }

    /// `BINY_DEV_TOUCH_RIPPLE=<seconds>`: a finger sliding across the middle
    /// of the window on that beat, to film the wake on a still page.
    func devStroke(across bounds: CGRect) {
        let y = bounds.minY + bounds.height * 0.42
        stroke = (CGPoint(x: bounds.width * 0.12, y: y), CGPoint(x: bounds.width * 0.88, y: y), CACurrentMediaTime())
        finger = stroke?.from
        wake()
    }
    #endif

    /// Pushes the water down along the finger's path from `a` to `b`.
    private func press(_ a: CGPoint, _ b: CGPoint) {
        guard cols > 0 else { return }
        let ax = Float(a.x), ay = Float(a.y), bx = Float(b.x), by = Float(b.y)
        let length = hypot(bx - ax, by - ay)
        guard length > 0, length.isFinite else { return }
        let cell = Float(Self.cell), r = Self.radius
        let reach = Int((3 * r / cell).rounded(.up))
        let n = max(1, Int((length / 2).rounded(.up)))
        let depth = Self.push * length / Float(n)
        let spread = 1 / (2 * r * r)
        height.withUnsafeMutableBufferPointer { h in
            for s in 1...n {
                let f = Float(s) / Float(n)
                let cx = ax + (bx - ax) * f, cy = ay + (by - ay) * f
                guard cx.isFinite, cy.isFinite else { continue }
                // A finger past the water (a window that turned before the
                // water did, a pan that left the screen) presses nothing:
                // a range whose ends cross traps.
                let gx = Int(max(-1e6, min(cx / cell, 1e6))), gy = Int(max(-1e6, min(cy / cell, 1e6)))
                let y0 = max(1, gy - reach), y1 = min(rows - 2, gy + reach + 1)
                let x0 = max(1, gx - reach), x1 = min(cols - 2, gx + reach + 1)
                guard y0 <= y1, x0 <= x1 else { continue }
                for y in y0...y1 {
                    let dy = Float(y) * cell - cy
                    for x in x0...x1 {
                        let dx = Float(x) * cell - cx
                        h[y * cols + x] -= depth * exp(-(dx * dx + dy * dy) * spread)
                    }
                }
            }
        }
    }

    private func wake() {
        guard link == nil, cols > 0 else { return }
        lastTick = CACurrentMediaTime()
        owed = 0
        let l = CADisplayLink(target: Tick(self), selector: #selector(Tick.fire))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }

    fileprivate func tick() {
        let now = CACurrentMediaTime()
        #if DEBUG
        if let s = stroke {
            let t = CGFloat(now - s.at) * 500 / max(1, s.to.x - s.from.x)
            let at = CGPoint(x: s.from.x + (s.to.x - s.from.x) * min(1, t), y: s.from.y)
            if let from = finger { press(from, at) }
            finger = at
            if t >= 1 { stroke = nil; finger = nil }
        }
        #endif
        owed += min(0.05, now - lastTick)
        lastTick = now
        let dt = 1 / Self.rate
        var steps = 0
        while owed >= dt && steps < 4 {
            step()
            owed -= dt
            steps += 1
        }
        if finger == nil && peak < 0.004 {
            calm()
        } else if now - lastPublish >= 1 / (finger != nil ? Self.fingerPublishRate : Self.calmPublishRate) - 0.002 {
            lastPublish = now
            publish()
        }
    }

    /// One step of the wave equation, the border held still.
    private func step() {
        let c2 = pow(Self.speed / Float(Self.rate) / Float(Self.cell), 2)
        let keep = exp(-Self.damping / Float(Self.rate))
        let cols = cols, rows = rows
        var top: Float = 0
        height.withUnsafeBufferPointer { h in
            before.withUnsafeBufferPointer { p in
                after.withUnsafeMutableBufferPointer { n in
                    for y in 1..<(rows - 1) {
                        for x in 1..<(cols - 1) {
                            let i = y * cols + x
                            let here = h[i]
                            let around = h[i - 1] + h[i + 1] + h[i - cols] + h[i + cols] - 4 * here
                            let v = (here + (here - p[i]) * keep + c2 * around) * keep
                            n[i] = v
                            top = max(top, abs(v))
                        }
                    }
                }
            }
        }
        peak = top
        swap(&before, &height)
        swap(&height, &after)
    }

    private func publish() {
        let count = cols * rows
        let cols = cols
        // Below this a cell's alpha is within a level of still water.
        let dry: Float = 0.006
        var x0 = Int.max, y0 = Int.max, x1 = -1, y1 = -1
        height.withUnsafeBufferPointer { h in
            pixels.withUnsafeMutableBufferPointer { px in
                for i in 0..<count {
                    let v = h[i]
                    px[i * 4 + 3] = UInt8(min(1, max(0, 0.5 + v * 0.5)) * 255 + 0.5)
                    if abs(v) > dry {
                        let x = i % cols, y = i / cols
                        x0 = min(x0, x); x1 = max(x1, x)
                        y0 = min(y0, y); y1 = max(y1, y)
                    }
                }
            }
        }
        let c = Self.cell
        let wet = x1 < 0 ? CGRect.null
            : CGRect(x: CGFloat(x0 - 2) * c, y: CGFloat(y0 - 2) * c,
                     width: CGFloat(x1 - x0 + 5) * c, height: CGFloat(y1 - y0 + 5) * c)
        // Black with the height in its alpha: no colour to manage, the
        // alpha reaches the shader as it is.
        guard let provider = CGDataProvider(data: Data(pixels) as CFData),
              let image = CGImage(width: cols, height: rows, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: cols * 4,
                                  space: Self.colorSpace,
                                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                                  provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        else { return }
        state = State(heights: Image(decorative: image, scale: 1), grid: CGSize(width: cols, height: rows), wet: wet)
    }

    private func calm() {
        link?.invalidate()
        link = nil
        for i in height.indices { height[i] = 0; before[i] = 0; after[i] = 0 }
        peak = 0
        if state.heights != nil { state = State() }
    }

    /// CADisplayLink holds its target strongly; this holds the ripples
    /// weakly. The link runs on the main run loop.
    @MainActor
    private final class Tick: NSObject {
        weak var owner: TouchRipples?
        init(_ owner: TouchRipples) { self.owner = owner }
        @objc func fire() { owner?.tick() }
    }
}

extension EnvironmentValues {
    @Entry var touchRipples: TouchRipples? = nil
}

extension View {
    /// The chat's scroll view: a finger sliding over it leaves a wake in the
    /// water over its page. The list listens to its own pan and stirs it.
    func touchRippleHost(_ ripples: TouchRipples) -> some View {
        environment(\.touchRipples, ripples)
            .overlay { TouchRippleSurface(ripples: ripples) }
            #if DEBUG
            .modifier(DevStrokes(ripples: ripples))
            #endif
    }
}

/// The water's own shade over the page, only while it moves.
private struct TouchRippleSurface: View {
    let ripples: TouchRipples

    var body: some View {
        let state = ripples.state
        if let heights = state.heights {
            let grid = state.grid
            Rectangle()
                .fill(.white)
                .visualEffect { surface, proxy in
                    let origin = proxy.frame(in: .global).origin
                    return surface.colorEffect(ShaderLibrary.touchRippleShade(
                        .float2(origin), .float(TouchRipples.cell), .float2(grid), .image(heights)))
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

/// How tall a line may be and still draw through a layer effect. The effect
/// renders the line into one GPU texture, whose side is capped in pixels
/// (8192): past it the line drew blank, its text gone and only the water's
/// smear left (X: @Simonli0618, a pasted terminal output). Counted in pixels
/// with the sampling margin, so on a 3x screen the limit is ~2700pt.
enum RippleLeafLimit {
    static let pixels: CGFloat = 8192

    static func fits(_ frame: CGRect, scale: CGFloat, margin: CGFloat) -> Bool {
        let s = max(scale, 1)
        return (frame.height + 2 * margin) * s < pixels && (frame.width + 2 * margin) * s < pixels
    }
}

/// Text the finger's wake bends (applied by `sendRippleLeaf()`).
struct TouchRippleLeaf: ViewModifier {
    @Environment(\.touchRipples) private var ripples
    @Environment(\.displayScale) private var scale

    func body(content: Content) -> some View {
        // Read here, so only the leaves redraw on each tick, never the chat.
        let state = ripples?.state ?? TouchRipples.State()
        let heights = state.heights
        let grid = state.grid
        let wet = state.wet
        #if DEBUG
        let _ = heights.map { _ in Self.devBodies += 1 }
        #endif
        let scale = scale
        content.visualEffect { line, proxy in
            let frame = proxy.frame(in: .global)
            // Past a GPU texture's side the text would draw blank.
            let on = heights != nil
                && frame.insetBy(dx: -TouchRipples.maxShift, dy: -TouchRipples.maxShift).intersects(wet)
                && RippleLeafLimit.fits(frame, scale: scale, margin: TouchRipples.maxShift)
            return line.layerEffect(
                ShaderLibrary.touchRipple(.float2(frame.origin), .float(TouchRipples.cell), .float2(grid),
                                          .image(heights ?? TouchRippleLeaf.still)),
                maxSampleOffset: CGSize(width: TouchRipples.maxShift, height: TouchRipples.maxShift),
                isEnabled: on)
        }
    }

    #if DEBUG
    /// Lines drawn with water under them, for ScrollStress.
    nonisolated(unsafe) static var devBodies = 0
    #endif

    /// Stands in while the water is still (the effect is off then).
    private static let still: Image = {
        let context = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        return Image(decorative: context.makeImage()!, scale: 1)
    }()
}

#if DEBUG
/// BINY_DEV_TOUCH_RIPPLE=<seconds>: a finger sliding across the page, over
/// and over.
private struct DevStrokes: ViewModifier {
    let ripples: TouchRipples

    func body(content: Content) -> some View {
        content.task {
            guard let beat = ProcessInfo.processInfo.environment["BINY_DEV_TOUCH_RIPPLE"].flatMap(Double.init) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(beat))
                let scene = UIApplication.shared.connectedScenes.first { $0.activationState == .foregroundActive } as? UIWindowScene
                guard !Task.isCancelled, let window = scene?.keyWindow else { continue }
                ripples.cover(window.bounds.size)
                ripples.devStroke(across: window.bounds)
            }
        }
    }
}
#endif
