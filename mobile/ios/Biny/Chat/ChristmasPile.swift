// The snow that settles along a composer's top edge while it snows over the
// chat: the desktop's piling-rounded snow (cvSnowAccumulation), with its
// shapes and colours. It lies still, drawn once for a width.

import SwiftUI
import UIKit

/// The snow on a composer of corner `radius`: laid over the card, it takes
/// the card's width and none of its touches.
struct ChristmasPile: View {
    var model: ThreadModel?
    /// A herdr chat's. Read here and not on the page, whose every step would
    /// make the composer again (PM-433).
    var chat: AgentChatModel?
    var radius: CGFloat

    var body: some View {
        ChristmasWhile(model: model, greeted: chat?.greeting.said == true) { SnowPile(radius: radius) }
            .frame(height: SnowPileView.size.height)
            .padding(.horizontal, -SnowPileView.size.width)
            .offset(y: -SnowPileView.above)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct SnowPile: UIViewRepresentable {
    var radius: CGFloat
    @Environment(\.colorScheme) private var scheme

    func makeUIView(context: Context) -> SnowPileView { SnowPileView() }
    func updateUIView(_ view: SnowPileView, context: Context) {
        view.radius = radius
        view.dark = scheme == .dark
    }
}

/// How high the snow lies and how far its front hangs, a point at a time:
/// cvSnowDrifts, laid out once for the widest composer. A composer shows as
/// much as it is wide, so one that turns or narrows keeps its drifts.
struct SnowDrifts {
    /// Every composer's, so another chat's looks the same.
    static let shared = SnowDrifts()
    static let reach = 1200

    private let heights: [Double]
    private let fronts: [Double]
    /// Glints: where along, and where between the top and the front.
    let glints: [(x: Double, y: Double, radius: Double)]

    init() {
        func rnd() -> Double { .random(in: 0..<1) }
        typealias Bump = (c: Double, w: Double, h: Double)
        let reach = Double(Self.reach)
        // Drifts of different sizes, one to each stretch of 65.
        let drifts: [Bump] = stride(from: 0, to: reach, by: 65).map { ($0 + rnd() * 65, 28 + rnd() * 72, 1.5 + rnd() * 4.5) }
        // Lumps: narrow, of uneven size and spacing, some in clusters.
        var lumps: [Bump] = []
        var x = rnd() * 12
        while x < reach {
            lumps.append((x, 2.5 + rnd() * 4, 0.3 + rnd() * 0.9))
            x += 5 + rnd() * rnd() * 30
        }
        let drips: [Bump] = stride(from: 0, to: reach, by: 75).map { ($0 + rnd() * 75, 6 + rnd() * 10, 0.5 + rnd() * 0.7) }
        // Value noise: random heights on a lattice, eased in between.
        func noise(_ step: Double) -> (Double) -> Double {
            let v = (0..<Int(reach / step) + 3).map { _ in rnd() * 2 - 1 }
            return { x in
                let f = x / step, i = Int(f), t = f - Double(i), e = t * t * (3 - 2 * t)
                return v[i] * (1 - e) + v[i + 1] * e
            }
        }
        func sum(_ bumps: [Bump], _ x: Double) -> Double {
            bumps.reduce(0) { s, b in
                let u = (x - b.c) / b.w
                return abs(u) < 3 ? s + b.h * exp(-u * u) : s
            }
        }
        let coarse = noise(16), front = noise(8)
        heights = (0...Self.reach).map { i in
            let x = Double(i)
            return 2.6 + 0.6 * coarse(x) + sum(drifts, x) + sum(lumps, x)
        }
        // The front just covers the edge; where the snow lies thick (`at`)
        // it bulges a little over it, or it reads as sliding off.
        fronts = (0...Self.reach).map { sum(drips, Double($0)) + 0.1 * front(Double($0)) }
        glints = stride(from: 0, to: reach, by: 32).map { ($0 + rnd() * 32, rnd(), 0.3 + rnd() * 0.25) }
    }

    /// The snow's height and its front's overhang at `x` of an edge `span`
    /// long: 2 thick at both ends, where it rolls on over the corners.
    func at(_ x: Double, of span: Double) -> (top: Double, lip: Double) {
        func read(_ a: [Double]) -> Double {
            let f = min(max(x, 0), Double(Self.reach)), i = min(Int(f), Self.reach - 1)
            return a[i] + (a[i + 1] - a[i]) * (f - Double(i))
        }
        let e = min(max(min(x, span - x) / 56, 0), 1), t = e * e * (3 - 2 * e)
        // Past 7 a drift eases toward 10 instead of being sheared flat.
        var top = 2 + (max(read(heights), 1.2) - 2) * t
        if top > 7 { top = 7 + 3 * (1 - exp(-(top - 7) / 3)) }
        let thick = min(max((top - 3) / 4, 0), 1)
        return (top, (0.3 + read(fronts) * thick) * t)
    }
}

final class SnowPileView: UIView {
    /// How far the picture reaches past the card at each side, and its height.
    static let size = CGSize(width: 4, height: 42)
    /// How much of it is above the card's edge.
    static let above: CGFloat = 14

    var radius: CGFloat = 22 { didSet { if radius != oldValue { setNeedsDisplay() } } }
    var dark = false { didSet { if dark != oldValue { setNeedsDisplay() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func draw(_ rect: CGRect) {
        guard let c = UIGraphicsGetCurrentContext(), bounds.width > 40 else { return }
        let top = Self.above, side = Self.size.width
        let br = min(radius, (bounds.width - 2 * side) / 2)
        let left = side + br, right = bounds.width - side - br
        let span = right - left, n = max(Int((span / 2).rounded(.up)), 2)
        let drifts = SnowDrifts.shared
        let edge = (0...n).map { i in
            let x = span * CGFloat(i) / CGFloat(n), d = drifts.at(x, of: span)
            return (x: left + x, top: top - d.top, lip: top + d.lip)
        }
        /// Between two lines along the edge, both softened.
        func band(_ upper: [CGPoint], _ lower: [CGPoint]) -> CGPath {
            let p = CGMutablePath()
            func run(_ q: [CGPoint]) {
                for i in 1..<n {
                    p.addQuadCurve(to: CGPoint(x: (q[i].x + q[i + 1].x) / 2, y: (q[i].y + q[i + 1].y) / 2), control: q[i])
                }
                p.addLine(to: q[n])
            }
            p.move(to: upper[0])
            run(upper)
            p.addLine(to: lower[n])
            run(lower.reversed())
            p.closeSubpath()
            return p
        }
        let lips = edge.map { CGPoint(x: $0.x, y: $0.lip) }
        let body = band(edge.map { CGPoint(x: $0.x, y: $0.top) }, lips)
        // The body a hair taller (its rim, which keeps white snow visible on
        // a light page) and a little lower (its shadow on the card).
        let rim = band(edge.map { CGPoint(x: $0.x, y: $0.top - 0.5) }, lips.map { CGPoint(x: $0.x, y: $0.y + 0.7) })
        // Lit from above: a third of the way down, the snow curves away into
        // a cool shade, thinning to nothing at the ends.
        let shade = band(edge.map {
            let e = min(min($0.x - left, right - $0.x) / 28, 1), t = max(e * e * (3 - 2 * e), 0)
            return CGPoint(x: $0.x, y: $0.lip + ($0.top + (top - $0.top) * 0.35 - $0.lip) * t)
        }, lips)
        // Over each corner it rolls down as a crescent, 2 thick at the top
        // and nothing at the side; its rim is a hair more.
        func crescents(_ by: CGFloat) -> CGPath {
            let p = CGMutablePath()
            for (x, out, end) in [(left, CGFloat(1), CGFloat.pi), (right, -1, 0)] {
                let up = out > 0 ? CGFloat.pi * 1.5 : -.pi / 2
                p.move(to: CGPoint(x: x + out * by, y: top - 2 * by))
                p.addArc(center: CGPoint(x: x + out * by, y: top + br - by), radius: br + by, startAngle: up, endAngle: end, clockwise: out > 0)
                p.addArc(center: CGPoint(x: x, y: top + br), radius: br, startAngle: end, endAngle: up, clockwise: out < 0)
                p.closeSubpath()
            }
            return p
        }
        let drapes = crescents(1)

        let look = dark ? Look.dark : Look.light
        c.saveGState()
        c.translateBy(x: 0, y: 1)
        c.addPath(body)
        c.setFillColor(Look.under)
        c.fillPath()
        c.restoreGState()
        c.setFillColor(look.shadow)
        for path in [rim, crescents(1.25)] {
            c.addPath(path)
            c.fillPath()
        }
        fill(body, look.body, in: c)
        fill(drapes, look.body, in: c)
        fill(shade, look.shade, in: c)
        // White points in the shaded front, where it shows.
        c.setFillColor(UIColor.white.withAlphaComponent(0.9).cgColor)
        for g in drifts.glints where g.x < span {
            let d = drifts.at(g.x, of: span)
            guard d.top >= 3 else { continue }
            let y = top - d.top * 0.45 + (d.lip + d.top * 0.45) * g.y * 0.6
            c.fillEllipse(in: CGRect(x: left + g.x - g.radius, y: y - g.radius, width: g.radius * 2, height: g.radius * 2))
        }
    }

    /// `path` filled from its top to its bottom.
    private func fill(_ path: CGPath, _ gradient: CGGradient, in c: CGContext) {
        let box = path.boundingBoxOfPath
        c.saveGState()
        c.addPath(path)
        c.clip()
        c.drawLinearGradient(gradient, start: CGPoint(x: 0, y: box.minY), end: CGPoint(x: 0, y: box.maxY), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        c.restoreGState()
    }

    @MainActor
    private struct Look {
        let shadow: CGColor
        let body: CGGradient
        let shade: CGGradient

        static func rgb(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
            CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: a)
        }

        private static func gradient(_ stops: [(CGColor, CGFloat)]) -> CGGradient {
            CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: stops.map(\.0) as CFArray, locations: stops.map(\.1))!
        }

        static let under = rgb(180, 200, 220, 0.25)
        static let dark = Look(
            shadow: rgb(0, 0, 0, 0.3),
            body: gradient([(rgb(250, 252, 255), 0), (rgb(246, 249, 253), 0.5), (rgb(240, 245, 251), 0.85), (rgb(236, 242, 250), 1)]),
            shade: gradient([(rgb(196, 210, 232, 0), 0), (rgb(178, 196, 226), 1)]))
        static let light = Look(
            shadow: rgb(128, 150, 186, 0.2),
            body: gradient([(rgb(255, 255, 255), 0), (rgb(255, 255, 255), 0.5), (rgb(251, 252, 255), 0.85), (rgb(247, 250, 254), 1)]),
            shade: gradient([(rgb(214, 225, 241, 0), 0), (rgb(200, 214, 236), 1)]))
    }
}
