// The desktop's thinking orb, drawn natively. A dotted sphere whose bands
// scramble a quarter turn at a time and then click back solved — the
// `solving` state of the `thinking-orbs` canvas the desktop shows beside
// "Thinking…" (src/components/ui/loading-orb.tsx). Same geometry, same
// inline-size tuning (the 20px preset shown at 16), same monochrome ink:
// dark dots on light, light dots on dark, nearer dots larger and darker.
// Plain filled circles — no gradients, no blur, no shading.
//
// One pass of the loop is drawn once, off the main thread, onto one sheet,
// and the render server steps through it. In a `TimelineView` each frame was
// the app's, sixty a second for as long as a reply was being written, beside
// the scroll and the page switches it competed with (postmortem 401).

import SwiftUI
import UIKit

struct ThinkingOrb: View {
    /// Displayed size in points. The dots are tuned for 16 beside body text.
    var size: CGFloat = 16

    @Environment(\.colorScheme) private var colorScheme
    /// Visual effects off (or Reduce Motion): one still frame.
    @PlainEffects private var plain

    var body: some View {
        OrbLoop(look: .init(side: size, dark: colorScheme == .dark), still: plain)
            .frame(width: size, height: size)
            .opacity(0.8)
            .accessibilityHidden(true)
    }
}

/// Plays the orb.
struct OrbLoop: UIViewRepresentable {
    struct Look: Hashable {
        var side: CGFloat
        var dark: Bool
        var scale: CGFloat = 3
    }

    /// A pass at 60 a second, as the dots move, on a sheet of 20 by 20.
    nonisolated static let count = 399
    nonisolated static let columns = 20
    nonisolated static let period = OrbSolving.loop / OrbSolving.speed

    var look: Look
    let still: Bool
    @Environment(\.displayScale) private var scale

    func makeUIView(context: Context) -> OrbView { OrbView() }
    func updateUIView(_ view: OrbView, context: Context) {
        var look = look
        look.scale = max(scale, 1)
        view.show(look, still: still)
    }

    /// Where a frame sits on the sheet.
    nonisolated static func cell(_ frame: Int) -> CGRect {
        let rows = (count + columns - 1) / columns
        return CGRect(x: Double(frame % columns) / Double(columns), y: Double(frame / columns) / Double(rows),
                      width: 1 / Double(columns), height: 1 / Double(rows))
    }

    nonisolated static func draw(_ look: Look, times: [Double], columns: Int) -> CGImage? {
        let px = Int((look.side * look.scale).rounded()), rows = (times.count + columns - 1) / columns
        guard px > 0, let ctx = CGContext(data: nil, width: px * columns, height: px * rows, bitsPerComponent: 8, bytesPerRow: 0,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        // Top down, as the views count.
        ctx.translateBy(x: 0, y: CGFloat(px * rows))
        ctx.scaleBy(x: 1, y: -1)
        let unit = CGFloat(px) / OrbSolving.canvas
        for (i, t) in times.enumerated() {
            ctx.saveGState()
            ctx.translateBy(x: CGFloat(i % columns * px), y: CGFloat(i / columns * px))
            ctx.scaleBy(x: unit, y: unit)
            for dot in OrbSolving.frame(at: t) {
                let grey = look.dark ? 1 - dot.ink : dot.ink
                ctx.setFillColor(red: grey, green: grey, blue: grey, alpha: 1)
                ctx.fillEllipse(in: CGRect(x: dot.x - dot.r, y: dot.y - dot.r, width: dot.r * 2, height: dot.r * 2))
            }
            ctx.restoreGState()
        }
        return ctx.makeImage()
    }

    @MainActor private static var sheets: [Look: Task<CGImage?, Never>] = [:]

    /// The pass, drawn the first time it's asked for.
    @MainActor static func sheet(_ look: Look) -> Task<CGImage?, Never> {
        if let made = sheets[look] { return made }
        let task = Task.detached(priority: .userInitiated) {
            draw(look, times: (0..<count).map { Double($0) / Double(count) * OrbSolving.loop }, columns: columns)
        }
        sheets[look] = task
        return task
    }

    final class OrbView: UIView {
        static let key = "orb"
        private var look: Look?
        private var still = false
        private var waiting: Task<Void, Never>?

        func show(_ look: Look, still: Bool) {
            guard look != self.look || still != self.still else { return }
            self.look = look
            self.still = still
            isUserInteractionEnabled = false
            sync()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            sync()
        }

        private func sync() {
            waiting?.cancel()
            waiting = nil
            layer.removeAnimation(forKey: Self.key)
            guard let look, window != nil else { return }
            // One frame at once: the one Reduce Motion rests on, as on the
            // desktop, or the clock's own until the sheet is there.
            let into = Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: OrbLoop.period)
            set(OrbLoop.draw(look, times: [still ? 0.6 : into * OrbSolving.speed], columns: 1), CGRect(x: 0, y: 0, width: 1, height: 1), look.scale)
            guard !still else { return }
            waiting = Task { [weak self] in
                guard let sheet = await OrbLoop.sheet(look).value, !Task.isCancelled else { return }
                self?.play(sheet, look)
            }
        }

        private func set(_ image: CGImage?, _ rect: CGRect, _ scale: CGFloat) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer.contentsScale = scale
            layer.contents = image
            layer.contentsRect = rect
            CATransaction.commit()
        }

        private func play(_ sheet: CGImage, _ look: Look) {
            guard window != nil else { return }
            set(sheet, OrbLoop.cell(0), look.scale)
            let a = CAKeyframeAnimation(keyPath: "contentsRect")
            a.values = (0..<OrbLoop.count).map { NSValue(cgRect: OrbLoop.cell($0)) }
            a.calculationMode = .discrete
            a.duration = OrbLoop.period
            a.repeatCount = .infinity
            let now = CACurrentMediaTime()
            a.beginTime = layer.convertTime(now - Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: OrbLoop.period), from: nil)
            a.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
            a.isRemovedOnCompletion = false
            layer.add(a, forKey: Self.key)
        }

        #if DEBUG
        var isPlaying: Bool { layer.animation(forKey: Self.key) != nil }
        /// Rests on one frame of the sheet.
        func hold(_ frame: Int) {
            layer.removeAnimation(forKey: Self.key)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer.contentsRect = OrbLoop.cell(frame)
            CATransaction.commit()
        }
        #endif
    }
}

/// Pure geometry for one frame of the solving orb. Ported line for line from
/// the library's `rubik` renderer with its size-20 preset already folded in,
/// so the phone and the desktop show the same object at the same tempo.
enum OrbSolving {
    /// The library renders this state on a 20px canvas and lets CSS shrink it.
    static let canvas: Double = 20
    /// Time multiplier from the 20px preset.
    static let speed: Double = 1.95
    private static let step = 0.42, pause = 1.2
    /// One scramble, its undoing and the rest after. The whole orb repeats
    /// on it: it turns once and nods twice, within a tenth or so of the
    /// library's 0.55 and 0.9 a unit, which never came back round together.
    static let loop = 2 * Double(moveCount) * step + pause

    // 20px preset: dot counts scaled by sqrt(0.088), dot radii by 1.9.
    private static let latRings = 4
    private static let lonDensity = 12
    private static let rBase = 0.6 * 1.9
    private static let rDepth = 1.7 * 1.9
    private static let rActive = 0.3 * 1.9
    private static let rMin = 0.3
    private static let inkFar = 0.62
    private static let inkSpan = 0.54
    private static let moveCount = 14
    /// Radius scale for the canvas size: (n / 300) ^ 0.6.
    private static let radiusScale = pow(canvas / 300, 0.6)

    struct Dot {
        var x: Double
        var y: Double
        var z: Double
        var r: Double
        /// 0 = full ink, 1 = paper. Flipped for dark backgrounds by the caller.
        var ink: Double
    }

    /// One quarter-turn of a 0.5-wide slab along one axis.
    private struct Move {
        var axis: Int
        var lo: Double
        var hi: Double
        var angle: Double
    }

    /// Deterministic hash, identical to the library's so the move sequence
    /// matches the desktop's.
    private static func hash(_ a: Double, _ b: Double) -> Double {
        let s = sin(a * 12.9898 + b * 78.233) * 43758.5453
        return s - floor(s)
    }

    private static let moves: [Move] = (0..<moveCount).map { i in
        let s = Double(i)
        let axis = min(2, Int(floor(hash(s, 2.3) * 3)))
        let lo = -1 + 0.5 * Double(min(3, Int(floor(hash(s, 5.9) * 4))))
        let dir: Double = hash(s, 7.7) < 0.5 ? 1 : -1
        return Move(axis: axis, lo: lo, hi: lo + 0.5, angle: dir * .pi / 2)
    }

    /// How far each move has progressed at time `t`: scramble all fourteen in
    /// order, undo them in reverse, rest, repeat. Eased so each click lands.
    private static func progress(at t: Double) -> (amount: [Double], active: Int) {
        let n = Double(moveCount)
        let total = loop
        // Wrap into [0, total) even for a negative t: the very first frame
        // can be drawn a hair before the clock's start date is captured.
        var e = t.truncatingRemainder(dividingBy: total)
        if e < 0 { e += total }
        var amount = [Double](repeating: 0, count: moveCount)
        var active = -1
        if e < 2 * n * step {
            let l = Int(floor(e / step))
            let v = (e - Double(l) * step) / step
            let x = 1 - pow(1 - min(1, v / 0.7), 3)
            if l < moveCount {
                for g in 0..<l { amount[g] = 1 }
                amount[l] = x
                active = l
            } else {
                let g = 2 * moveCount - 1 - l
                for u in 0..<g { amount[u] = 1 }
                amount[g] = 1 - x
                active = g
            }
        }
        return (amount, active)
    }

    /// Apply every in-progress move to a point on the unit sphere. Returns
    /// whether the currently moving band carried it.
    private static func scramble(_ p: (Double, Double, Double), _ prog: (amount: [Double], active: Int)) -> (Double, Double, Double, Bool) {
        var (a, b, c) = p
        var touched = false
        for (r, m) in moves.enumerated() where prog.amount[r] > 0 {
            let v = m.axis == 0 ? a : m.axis == 1 ? b : c
            if v < m.lo || v >= m.hi { continue }
            if r == prog.active { touched = true }
            let ang = m.angle * prog.amount[r]
            let x = cos(ang), g = sin(ang)
            switch m.axis {
            case 0:
                let u = b * x - c * g
                c = b * g + c * x
                b = u
            case 1:
                let u = a * x + c * g
                c = -a * g + c * x
                a = u
            default:
                let u = a * x - b * g
                b = a * g + b * x
                a = u
            }
        }
        return (a, b, c, touched)
    }

    static func frame(at t: Double) -> [Dot] {
        let cx = canvas / 2, cy = canvas / 2
        let radius = canvas / 2 * 0.82
        let yaw = t * 2 * .pi / loop
        let tilt = 0.35 + 0.1 * sin(t * 4 * .pi / loop)
        let sy = sin(yaw), cyaw = cos(yaw), st = sin(tilt), ct = cos(tilt)
        let prog = progress(at: t)
        var dots: [Dot] = []
        dots.reserveCapacity(40)
        for k in 0...latRings {
            let lat = -Double.pi / 2 + Double(k) / Double(latRings) * .pi
            let cl = cos(lat), sl = sin(lat)
            let count = max(1, Int((abs(cl) * Double(lonDensity)).rounded()))
            for p in 0..<count {
                let lon = Double(p) / Double(count) * 2 * .pi
                let (px, py, pz, touched) = scramble((cl * cos(lon), sl, cl * sin(lon)), prog)
                // Yaw around the vertical axis, then tilt toward the viewer.
                let g = px * cyaw + pz * sy
                let u = -px * sy + pz * cyaw
                let h = py * ct - u * st
                let z = py * st + u * ct
                let depth = (z + 1) / 2
                let r = (rBase + rDepth * depth + (touched ? rActive : 0)) * radiusScale
                dots.append(Dot(x: cx + g * radius,
                                y: cy - h * radius,
                                z: z,
                                r: max(rMin, r),
                                ink: min(1, max(0, inkFar - inkSpan * depth - (touched ? 0.14 : 0)))))
            }
        }
        dots.sort { $0.z < $1.z }
        return dots
    }
}
