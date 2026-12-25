// Live bot avatars, after Bloub (github.com/meowsora/bloub, MIT), as on
// desktop (desktop-native/internal/app/bots_avatar_live.go): the face is a
// blob that morphs with what the bot is doing. Its outline is a radial
// profile, 72 radii at equal angles around a centre, so two poses morph by
// easing each radius; it draws as a closed Catmull-Rom curve. At rest the
// shape's own path draws, so an idle face is exactly the `f:<shape>:<expr>`
// one.
//
//   - idle: the face.
//   - thinking: the body draws in to a dot between two more, pulsing in turn.
//   - notify: a blue badge pops at the top right, cut out of the body, and
//     the eyes look up at it.
//   - error: the body becomes an exclamation mark that shakes, then stays.
//   - sleep: the body shrinks to a small dot bobbing slowly.
//
// Everything is in the 32×32 space the shapes are drawn in.

import SwiftUI

enum BotMood: Int, Sendable {
    case idle, thinking, notify, error, sleep
}

struct BotBlob: Sendable {
    var x: CGFloat = 0, y: CGFloat = 0, r: CGFloat = 0, a: CGFloat = 0
}

struct BotPose: Sendable {
    var r: [CGFloat]
    var cx: CGFloat = 0, cy: CGFloat = 0
    var alpha: CGFloat = 1
    var danger: CGFloat = 0
    var eyes: CGFloat = 0
    var gx: CGFloat = 0, gy: CGFloat = 0
    var dots: [BotBlob] = [BotBlob(), BotBlob()]
    var badge = BotBlob()
    var mark = BotBlob()
}

typealias BotRGB = (r: Double, g: Double, b: Double)

enum BotLive {
    static let dangerLight: BotRGB = (r: 0xd6 / 255.0, g: 0x45 / 255.0, b: 0x45 / 255.0)
    static let ink = Color(red: 0x1f / 255.0, green: 0x1f / 255.0, blue: 0x23 / 255.0)
    static let paper = Color(red: 0xfa / 255.0, green: 0xf9 / 255.0, blue: 0xf6 / 255.0)
    static let badge = Color(red: BotLive.badgeRGB.r, green: BotLive.badgeRGB.g, blue: BotLive.badgeRGB.b)
    static let dangerDark: BotRGB = (r: 0xf2 / 255.0, g: 0x8b / 255.0, b: 0x82 / 255.0)

    static let inkRGB: BotRGB = (r: 0x1f / 255.0, g: 0x1f / 255.0, b: 0x23 / 255.0)
    static let paperRGB: BotRGB = (r: 0xfa / 255.0, g: 0xf9 / 255.0, b: 0xf6 / 255.0)
    /// How far a rimmed body's dots lean toward the rim's ink.
    static let rimInk = 0.4

    /// a toward b by k.
    static func mixRGB(_ a: BotRGB, _ b: BotRGB, _ k: Double) -> BotRGB {
        let r = a.r + (b.r - a.r) * k
        let g = a.g + (b.g - a.g) * k
        let bl = a.b + (b.b - a.b) * k
        return (r: r, g: g, b: bl)
    }

    static func color(_ c: BotRGB) -> Color { Color(red: c.r, green: c.g, blue: c.b) }

    /// a toward b by k, as a colour.
    static func mix(_ a: BotRGB, _ b: BotRGB, _ k: Double) -> Color { color(mixRGB(a, b, k)) }

    static let n = 72
    static let blobR: CGFloat = 12.4
    static let morphSec: Double = 0.45
    static let dotX: [CGFloat] = [-0.557, -0.013, 0.532]
    static let dotR: CGFloat = 0.2 * blobR
    static let badgeR: CGFloat = 0.2 * blobR
    static let badgeGap: CGFloat = 1.1
    static let badgeAngle: Double = -42 * .pi / 180
    static let markScale: CGFloat = 14
    static let sleepR: CGFloat = 0.21 * blobR
    static let badgeRGB = (r: 0x24 / 255.0, g: 0x96 / 255.0, b: 0xe8 / 255.0)

    static func angle(_ k: Int) -> Double { Double(k) * 2 * .pi / Double(n) }

    static let shapeProfiles: [[CGFloat]] = BotAvatarShape.allCases.map {
        rayProfile(flatten($0.makePath()), c: CGPoint(x: 16, y: 16))
    }

    static let markProfile: [CGFloat] = {
        let s = markScale
        let cy = -0.1875 * s
        var pts: [CGPoint] = []
        for c in [(0.0, -0.505 * s, 0.132 * s), (0.0, 0.13 * s, 0.075 * s)] {
            for i in 0..<48 {
                let a = Double(i) * 2 * .pi / 48
                pts.append(CGPoint(x: c.0 + c.2 * cos(a), y: c.1 - cy + c.2 * sin(a)))
            }
        }
        return rayProfile(convexHull(pts), c: .zero)
    }()

    static func flatten(_ path: Path) -> [CGPoint] {
        var pts: [CGPoint] = []
        var cur = CGPoint.zero
        path.forEach { (el: Path.Element) -> Void in
            switch el {
            case .move(let to), .line(let to):
                cur = to
                pts.append(to)
            case .quadCurve(let to, let c):
                for i in 1...24 {
                    let t = CGFloat(i) / 24, u = 1 - t
                    let a: CGFloat = u * u, b: CGFloat = 2 * u * t, d: CGFloat = t * t
                    let x: CGFloat = a * cur.x + b * c.x + d * to.x
                    let y: CGFloat = a * cur.y + b * c.y + d * to.y
                    pts.append(CGPoint(x: x, y: y))
                }
                cur = to
            case .curve(let to, let c1, let c2):
                for i in 1...24 {
                    let t = CGFloat(i) / 24, u = 1 - t
                    let a: CGFloat = u * u * u, b: CGFloat = 3 * u * u * t, c: CGFloat = 3 * u * t * t, d: CGFloat = t * t * t
                    let x: CGFloat = a * cur.x + b * c1.x + c * c2.x + d * to.x
                    let y: CGFloat = a * cur.y + b * c1.y + c * c2.y + d * to.y
                    pts.append(CGPoint(x: x, y: y))
                }
                cur = to
            case .closeSubpath:
                break
            }
        }
        return pts
    }

    /// Casts n rays from c and keeps how far each meets the closed polygon
    /// at its farthest.
    static func rayProfile(_ poly: [CGPoint], c: CGPoint) -> [CGFloat] {
        var out = [CGFloat](repeating: 0, count: n)
        let m = poly.count
        guard m > 1 else { return out }
        for k in 0..<n {
            let a = angle(k)
            let dx = CGFloat(cos(a)), dy = CGFloat(sin(a))
            var best: CGFloat = 0
            for i in 0..<m {
                let p = poly[i], q = poly[(i + 1) % m]
                let ex = q.x - p.x, ey = q.y - p.y
                let den = dx * ey - dy * ex
                if den == 0 { continue }
                let wx = p.x - c.x, wy = p.y - c.y
                let t = (wx * ey - wy * ex) / den
                let s = (wx * dy - wy * dx) / den
                if t > best && s >= -1e-4 && s <= 1 + 1e-4 { best = t }
            }
            out[k] = best
        }
        return out
    }

    static func convexHull(_ pts: [CGPoint]) -> [CGPoint] {
        let p = pts.sorted { $0.x < $1.x || ($0.x == $1.x && $0.y < $1.y) }
        func cross(_ o: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
            (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
        }
        var h: [CGPoint] = []
        for pt in p {
            while h.count >= 2 && cross(h[h.count - 2], h[h.count - 1], pt) <= 0 { h.removeLast() }
            h.append(pt)
        }
        let lo = h.count + 1
        for pt in p.dropLast().reversed() {
            while h.count >= lo && cross(h[h.count - 2], h[h.count - 1], pt) <= 0 { h.removeLast() }
            h.append(pt)
        }
        return Array(h.dropLast())
    }

    static func profileAt(_ r: [CGFloat], _ a: Double) -> CGFloat {
        var f = a / (2 * .pi) * Double(n)
        f -= floor(f / Double(n)) * Double(n)
        let i = Int(f)
        let t = CGFloat(f - Double(i))
        return r[i % n] * (1 - t) + r[(i + 1) % n] * t
    }

    static func clamp01(_ x: Double) -> Double { min(max(x, 0), 1) }
    static func easeOutQuint(_ t: Double) -> Double { let u = 1 - t; return 1 - u * u * u * u * u }
    static func easeOutCubic(_ t: Double) -> Double { let u = 1 - t; return 1 - u * u * u }

    /// Bloub's: each dot swells for half of a 1.5s cycle, 0.5s after the
    /// one before it.
    static func dotPulse(_ t: Double, _ i: Int) -> CGFloat {
        var p = (t - Double(i) * 0.5) / 1.5
        if p < 0 { return 0 }
        p -= floor(p)
        if p >= 0.5 { return 0 }
        return CGFloat(0.5 - 0.5 * cos(p * 4 * .pi))
    }

    static func popCurve(_ t: Double) -> CGFloat {
        let p = clamp01(t / 0.45)
        return CGFloat(1 + 0.14 * sin(p * .pi) * (1 - 0.35 * p))
    }

    static func circle(_ r: CGFloat) -> [CGFloat] { [CGFloat](repeating: r, count: n) }

    /// The pose of mood t seconds after it began; still freezes what moves.
    static func pose(_ mood: BotMood, shape: Int, t tIn: Double, still: Bool) -> BotPose {
        let shape = shapeProfiles.indices.contains(shape) ? shape : 0
        let t = still ? 10 : tIn
        var ps = BotPose(r: shapeProfiles[shape])
        switch mood {
        case .thinking:
            var k: [CGFloat] = [0, 0, 0]
            if !still { for i in 0..<3 { k[i] = dotPulse(t, i) } }
            ps.r = circle(dotR * (1 + 0.25 * k[1]))
            ps.cx = dotX[1] * blobR
            ps.alpha = still ? 1 : 0.55 + 0.45 * k[1]
            let grow = CGFloat(easeOutCubic(clamp01(t / 0.3)))
            for (j, i) in [0, 2].enumerated() {
                ps.dots[j] = BotBlob(x: 16 + dotX[i] * blobR, y: 16,
                                     r: dotR * (1 + 0.25 * k[i]) * (0.3 + 0.7 * grow),
                                     a: still ? 1 : 0.55 + 0.45 * k[i])
            }
        case .notify:
            let d = profileAt(ps.r, badgeAngle) * 0.93
            let bx = 16 + d * CGFloat(cos(badgeAngle)), by = 16 + d * CGFloat(sin(badgeAngle))
            cutNotch(&ps.r, bx - 16, by - 16, badgeR + badgeGap)
            ps.badge = BotBlob(x: bx, y: by, r: badgeR * popCurve(t), a: 1)
            ps.eyes = 1
            ps.gx = 0.9
            ps.gy = -0.8
        case .error:
            ps.r = markProfile
            ps.cy = -0.1875 * markScale
            ps.danger = 1
            ps.mark = BotBlob(x: 16 - 0.012 * markScale, y: 16 + 0.526 * markScale, r: 0.113 * markScale, a: 1)
            if t < 0.6 {
                let dx = CGFloat(sin(t * 2 * .pi * 6) * 1.4 * (1 - t / 0.6))
                ps.cx += dx
                ps.mark.x += dx
            }
        case .sleep:
            ps.r = circle(sleepR)
            ps.alpha = 0.8
            // Lowered, and still: a bob went on at 60 frames a second for
            // as long as a bot was off, redrawing its row in the list with
            // nothing new to say (postmortem 331, 371).
            ps.cy = still ? 0 : 0.06 * blobR
        case .idle:
            ps.eyes = 1
        }
        return ps
    }

    static func cutNotch(_ prof: inout [CGFloat], _ bx: CGFloat, _ by: CGFloat, _ r: CGFloat) {
        for k in 0..<n {
            let a = angle(k)
            let dx = CGFloat(cos(a)), dy = CGFloat(sin(a))
            let b = dx * bx + dy * by
            let c = bx * bx + by * by - r * r
            let disc = b * b - c
            if disc <= 0 { continue }
            let t = b - disc.squareRoot()
            if t > 0 && t < prof[k] { prof[k] = max(t, 0.5) }
        }
    }

    static func lerp(_ a: BotBlob, _ b: BotBlob, _ e: CGFloat) -> BotBlob {
        if a.a == 0 && b.a == 0 { return BotBlob() }
        if a.a == 0 { return BotBlob(x: b.x, y: b.y, r: b.r * e, a: b.a * e) }
        if b.a == 0 { return BotBlob(x: a.x, y: a.y, r: a.r * (1 - e), a: a.a * (1 - e)) }
        func l(_ x: CGFloat, _ y: CGFloat) -> CGFloat { x + (y - x) * e }
        return BotBlob(x: l(a.x, b.x), y: l(a.y, b.y), r: l(a.r, b.r), a: l(a.a, b.a))
    }

    static func lerp(_ a: BotPose, _ b: BotPose, _ e: CGFloat) -> BotPose {
        func l(_ x: CGFloat, _ y: CGFloat) -> CGFloat { x + (y - x) * e }
        var o = BotPose(r: (0..<n).map { l(a.r[$0], b.r[$0]) })
        o.cx = l(a.cx, b.cx); o.cy = l(a.cy, b.cy)
        o.alpha = l(a.alpha, b.alpha); o.danger = l(a.danger, b.danger); o.eyes = l(a.eyes, b.eyes)
        o.gx = l(a.gx, b.gx); o.gy = l(a.gy, b.gy)
        o.dots = [lerp(a.dots[0], b.dots[0], e), lerp(a.dots[1], b.dots[1], e)]
        o.badge = lerp(a.badge, b.badge, e)
        o.mark = lerp(a.mark, b.mark, e)
        return o
    }

    /// The closed Catmull-Rom curve (tension 1/6) through the pose's profile.
    static func profilePath(_ ps: BotPose) -> Path {
        let p: [CGPoint] = (0..<n).map { k in
            let a = angle(k)
            return CGPoint(x: 16 + ps.cx + ps.r[k] * CGFloat(cos(a)), y: 16 + ps.cy + ps.r[k] * CGFloat(sin(a)))
        }
        var path = Path()
        path.move(to: p[0])
        for k in 0..<n {
            let p0 = p[(k + n - 1) % n], p1 = p[k], p2 = p[(k + 1) % n], p3 = p[(k + 2) % n]
            path.addCurve(to: p2,
                          control1: CGPoint(x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6),
                          control2: CGPoint(x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6))
        }
        path.closeSubpath()
        return path
    }
}

/// What a live avatar keeps between frames: its mood, since when, and the
/// pose it morphs from.
struct BotLiveAnim {
    var mood: BotMood
    var since: Date
    var from: BotPose?

    func pose(shape: Int, at now: Date, still: Bool) -> (BotPose, Bool) {
        let t = now.timeIntervalSince(since)
        let target = BotLive.pose(mood, shape: shape, t: t, still: still)
        guard let from, !still, t < BotLive.morphSec else { return (target, false) }
        return (BotLive.lerp(from, target, CGFloat(BotLive.easeOutQuint(BotLive.clamp01(t / BotLive.morphSec)))), true)
    }

    /// Whether frames must keep coming at now: while a change plays, and
    /// for as long as it thinks (its dots pulse). Asleep it holds still.
    func moving(at now: Date) -> Bool {
        if mood == .thinking { return true }
        return now.timeIntervalSince(since) < 0.62
    }

    /// How often: a change plays at 60, the thinking dots at 30 (a pulse
    /// of a second and a half needs no more, and it may go on for minutes
    /// in a list row).
    func frameInterval(at now: Date) -> Double {
        mood == .thinking && now.timeIntervalSince(since) >= 0.62 ? 1.0 / 30 : 1.0 / 60
    }
}

/// Draws expression expr of shape (blink: shut) looking (gx, gy) off centre,
/// in the 32×32 space ctx is scaled to.
func botDrawEyes(_ ctx: GraphicsContext, shape: BotAvatarShape, expr: BotAvatarExpr, blink: Bool, gx: CGFloat = 0, gy: CGFloat = 0, color eyeColor: Color) {
    var ctx = ctx
    ctx.translateBy(x: 16 + gx, y: shape.eyeY + gy)
    ctx.scaleBy(x: shape.eyeScale, y: shape.eyeScale)
    func fillPill(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) {
        ctx.fill(Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r), with: .color(eyeColor))
    }
    func fillDot(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) {
        ctx.fill(Path(ellipseIn: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)), with: .color(eyeColor))
    }
    func strokeArc(_ x0: CGFloat, _ y0: CGFloat, _ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat, _ y2: CGFloat, _ x3: CGFloat, _ y3: CGFloat, _ w: CGFloat) {
        var a = Path()
        a.move(to: CGPoint(x: x0, y: y0))
        a.addCurve(to: CGPoint(x: x3, y: y3), control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
        ctx.stroke(a, with: .color(eyeColor), style: StrokeStyle(lineWidth: w, lineCap: .round))
    }
    if blink {
        fillPill(-6.0, -0.65, 3.8, 1.3, 0.65)
        fillPill(2.2, -0.65, 3.8, 1.3, 0.65)
        return
    }
    switch expr {
    case .calm:
        fillPill(-5.55, -3.1, 2.7, 6.2, 1.35)
        fillPill(2.85, -3.1, 2.7, 6.2, 1.35)
    case .happy:
        strokeArc(-6.4, 1.1, -5.4, -1.9, -3.0, -1.9, -2.0, 1.1, 2.4)
        strokeArc(2.0, 1.1, 3.0, -1.9, 5.4, -1.9, 6.4, 1.1, 2.4)
    case .wink:
        fillPill(-5.55, -3.1, 2.7, 6.2, 1.35)
        strokeArc(2.0, 1.0, 3.0, -1.9, 5.4, -1.9, 6.4, 1.0, 2.4)
    case .keen:
        fillPill(-4.15, -4.1, 2.7, 6.6, 1.35)
        fillPill(3.95, -4.1, 2.7, 6.6, 1.35)
    case .focus:
        fillPill(-6.4, -1.15, 4.4, 2.3, 1.15)
        fillPill(2.0, -1.15, 4.4, 2.3, 1.15)
    case .wow:
        fillDot(-4.45, 0, 2.55)
        fillDot(4.45, 0, 2.55)
    case .doze:
        strokeArc(-6.4, -0.4, -5.3, 2.0, -3.1, 2.0, -2.0, -0.4, 2.2)
        strokeArc(2.0, -0.4, 3.1, 2.0, 5.3, 2.0, 6.4, -0.4, 2.2)
    case .curio:
        fillPill(-5.6, -3.8, 2.7, 7.2, 1.35)
        fillDot(4.35, 0.4, 1.95)
    }
}

/// A face whose pose follows mood, morphing when it changes.
struct BotLiveFace: View {
    let shape: BotAvatarShape
    let expr: BotAvatarExpr
    let rgb: (r: Double, g: Double, b: Double)
    let size: CGFloat
    let mood: BotMood

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var anim: BotLiveAnim?
    @State private var settle = 0

    var body: some View {
        let still = reduceMotion
        // Shown already in its mood: nothing to play (lists build rows anew
        // as they scroll).
        let a = anim ?? BotLiveAnim(mood: mood, since: .distantPast)
        let _ = settle
        Group {
            if !still && a.moving(at: .now) {
                TimelineView(.animation(minimumInterval: a.frameInterval(at: .now))) { tl in
                    canvas(a, at: tl.date, still: still)
                }
            } else {
                canvas(a, at: .now, still: still)
            }
        }
        .frame(width: size, height: size)
        .onChange(of: mood) { old, new in
            let now = Date.now
            let cur = anim ?? BotLiveAnim(mood: old, since: .distantPast)
            let (from, _) = cur.pose(shape: shapeIndex, at: now, still: still)
            anim = BotLiveAnim(mood: new, since: now, from: still ? nil : from)
            // Frames stop (or, thinking, slow to 30) once the change has
            // played: look again then.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(700))
                settle &+= 1
            }
        }
    }

    private var shapeIndex: Int { BotAvatarShape.allCases.firstIndex(of: shape) ?? 0 }

    private func canvas(_ a: BotLiveAnim, at now: Date, still: Bool) -> some View {
        let dark = scheme == .dark
        let shape = shape, expr = expr, rgb = rgb, si = shapeIndex
        let (ps, morphing) = a.pose(shape: si, at: now, still: still)
        let settled = a.mood == .idle && !morphing
        return Canvas { ctx, sz in
            let s = min(sz.width, sz.height) / 32
            ctx.scaleBy(x: s, y: s)
            let lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b
            // A body that needs a rim to stand off the page drops it as it
            // shrinks to dots (a ring round a dot reads as a hole) and takes
            // on some of the rim's ink instead, so the dots still show.
            let rimInk: BotRGB? = !dark && lum > 0.80 ? BotLive.inkRGB : dark && lum < 0.22 ? BotLive.paperRGB : nil
            let fill: BotRGB = rimInk.map { BotLive.mixRGB(rgb, $0, (1 - Double(ps.eyes)) * BotLive.rimInk) } ?? rgb
            let dr: BotRGB = dark ? BotLive.dangerDark : BotLive.dangerLight
            let bodyColor = BotLive.mix(fill, dr, Double(ps.danger))
            let path = settled ? shape.makePath() : BotLive.profilePath(ps)
            ctx.fill(path, with: .color(bodyColor.opacity(Double(ps.alpha))))
            if ps.danger < 1, let ink = rimInk {
                let rim = Double(ps.alpha * (1 - ps.danger) * ps.eyes) * (dark ? 0.34 : 0.22)
                ctx.stroke(path, with: .color(BotLive.color(ink).opacity(rim)), lineWidth: 1.2)
            }
            if ps.eyes > 0.02 {
                let eye: Color = lum > 0.62 ? BotLive.ink : BotLive.paper
                botDrawEyes(ctx, shape: shape, expr: expr, blink: false, gx: ps.gx, gy: ps.gy, color: eye.opacity(Double(ps.eyes)))
            }
            func blob(_ b: BotBlob, _ c: Color) {
                guard b.a > 0.01, b.r > 0.05 else { return }
                ctx.fill(Path(ellipseIn: CGRect(x: b.x - b.r, y: b.y - b.r, width: b.r * 2, height: b.r * 2)), with: .color(c.opacity(Double(b.a))))
            }
            let plain = BotLive.color(fill)
            for d in ps.dots { blob(d, plain) }
            blob(ps.mark, bodyColor)
            blob(ps.badge, BotLive.badge)
        }
    }
}

extension AppModel {
    /// What a bot is doing, as its avatar shows it: asleep while turned
    /// off; thinking while it replies, in its 1:1 chat or in a room; failed
    /// while its last 1:1 reply failed unseen; with news while that chat
    /// has unread replies; else idle. As desktop's botMoodOf.
    func botMood(_ bot: BotProfile) -> BotMood {
        if !bot.enabled { return .sleep }
        if let dm = bot.dmThreadId, generatingIds.contains(dm) { return .thinking }
        if bots.speakingByThread.contains(where: { $0.value.botId == bot.id && generatingIds.contains($0.key) }) {
            return .thinking
        }
        guard let dm = bot.dmThreadId, visibleThread?.threadId != dm, unseenReplies[dm] != nil,
              !shouldSuppressLeadChildUnread(dm) else { return .idle }
        return failedReplies.contains(dm) ? .error : .notify
    }
}

/// A room member's: thinking while it has the floor, asleep while the room
/// is paused or the member muted.
func botMemberMood(room: BotRoom, member: BotRoomMember, speaking: Bool) -> BotMood {
    if speaking { return .thinking }
    if room.paused || member.muted { return .sleep }
    return .idle
}
