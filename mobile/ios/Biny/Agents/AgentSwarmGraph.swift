// The swarm's Graph tab: who talks to whom. The coordinator in the middle,
// its workers on a ring, their helpers outside beside them, the person on
// top when they took part; an edge per direction, wider for more posts and
// darker for recent ones. A new post travels its edge as a dot; Replay
// runs the board again, a post every 260 ms. The desktop's is
// hdcSwarmDrawGraph in desktop-native/internal/app/hdc_swarm.go.

import SwiftUI

private struct SwarmNode {
    var name: String
    var p: CGPoint
    var r: CGFloat
    var state: String
    var done: Bool
}

private enum SwarmGraphMath {
    static let replayStep = 0.26
    static let flight = 0.9

    static func layout(_ s: SwarmSnapshot, _ size: CGSize) -> [String: SwarmNode] {
        var nodes: [String: SwarmNode] = [:]
        let short = min(size.width, size.height)
        let r1 = short * 0.30, r2 = short * 0.45
        // On a tall phone the middle of the page would leave the person far
        // above the ring: the drawing keeps together, centred as a whole.
        let cy = min(size.height / 2 + 10, 110 + r2)
        let dy = max(0, (size.height - (cy + r2 + 40) - 20) / 2)
        let c = CGPoint(x: size.width / 2, y: cy + dy)
        var ring: [SwarmSnapshot.Member] = []
        var kids: [String: [SwarmSnapshot.Member]] = [:]
        for m in s.members where !m.isKilled {
            if m.isCoordinator {
                nodes[m.name] = SwarmNode(name: m.name, p: c, r: 21, state: m.state, done: s.info.done != nil)
            } else if m.parent.isEmpty || m.parent == Swarm.coordinator || s.member(m.parent).map({ $0.isKilled || $0.isCoordinator }) ?? true {
                ring.append(m)
            } else {
                kids[m.parent, default: []].append(m)
            }
        }
        var angle: [String: Double] = [:]
        for (i, m) in ring.enumerated() {
            var t = -Double.pi / 2 + 2 * .pi * Double(i) / Double(max(1, ring.count))
            if ring.count > 1 { t += .pi / Double(ring.count) } // the top is the person's
            angle[m.name] = t
            nodes[m.name] = SwarmNode(name: m.name, p: CGPoint(x: c.x + r1 * cos(t), y: c.y + r1 * sin(t)), r: 17, state: m.state, done: m.done)
        }
        func place(_ parent: String, _ d: Int) {
            guard d < 6, let ks = kids[parent] else { return }
            let base = angle[parent] ?? 0
            let spread = 0.42 / Double(d)
            for (i, k) in ks.enumerated() {
                let t = base + spread * (Double(i) - Double(ks.count - 1) / 2)
                angle[k.name] = t
                let rad = r2 + CGFloat(d - 2) * short * 0.1
                nodes[k.name] = SwarmNode(name: k.name, p: CGPoint(x: c.x + rad * cos(t), y: c.y + rad * sin(t)), r: 13, state: k.state, done: k.done)
                place(k.name, d + 1)
            }
        }
        for m in ring { place(m.name, 2) }
        if s.posts.contains(where: { $0.agent == Swarm.you || $0.names(Swarm.you) }) {
            nodes[Swarm.you] = SwarmNode(name: Swarm.you, p: CGPoint(x: c.x, y: 34 + dy), r: 14, state: "you", done: false)
        }
        return nodes
    }

    /// The bend an edge takes from a to b: to its left, so the two
    /// directions between a pair run apart.
    static func curve(_ a: SwarmNode, _ b: SwarmNode) -> (CGPoint, CGPoint, CGPoint) {
        let dx = b.p.x - a.p.x, dy = b.p.y - a.p.y
        let l = hypot(dx, dy)
        guard l > 0 else { return (a.p, a.p, b.p) }
        let ux = dx / l, uy = dy / l
        let p0 = CGPoint(x: a.p.x + ux * (a.r + 3), y: a.p.y + uy * (a.r + 3))
        let p1 = CGPoint(x: b.p.x - ux * (b.r + 4), y: b.p.y - uy * (b.r + 4))
        let bend = l * 0.14
        let q = CGPoint(x: (p0.x + p1.x) / 2 - uy * bend, y: (p0.y + p1.y) / 2 + ux * bend)
        return (p0, q, p1)
    }

    static func quad(_ p0: CGPoint, _ q: CGPoint, _ p1: CGPoint, _ t: CGFloat) -> CGPoint {
        let u = 1 - t
        return CGPoint(x: u * u * p0.x + 2 * u * t * q.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * q.y + t * t * p1.y)
    }
}

struct SwarmGraph: View {
    let model: SwarmModel
    let snap: SwarmSnapshot
    let open: (SwarmSnapshot.Member) -> Void
    @State private var replay: Date?
    @State private var size: CGSize = .zero
    /// Visual effects off (or Reduce Motion): no pulse, no posts in flight.
    @PlainEffects private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    private var replayEnd: Double { Double(snap.posts.count + 4) * SwarmGraphMath.replayStep }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !animating)) { tl in
            let now = tl.date
            let replaying = replay.map { now.timeIntervalSince($0) < replayEnd } ?? false
            ZStack(alignment: .bottom) {
                Canvas { ctx, size in
                    draw(&ctx, size, now: now, replay: replaying ? replay : nil)
                }
                if replaying, let replay {
                    let i = Int(now.timeIntervalSince(replay) / SwarmGraphMath.replayStep)
                    if i >= 0, i < snap.posts.count {
                        let p = snap.posts[i]
                        Text("#\(p.seq)  \(Swarm.displayName(p.agent)): \(p.text.replacingOccurrences(of: "\n", with: " "))")
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                            .padding(.horizontal, 20)
                            .padding(.bottom, 18)
                            .allowsHitTesting(false)
                    }
                }
            }
            .overlay(alignment: .topTrailing) { replayButton(replaying) }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .task(id: replay) {
            guard replay != nil else { return }
            try? await Task.sleep(for: .seconds(replayEnd))
            if !Task.isCancelled { replay = nil }
        }
        .contentShape(Rectangle())
        .gesture(SpatialTapGesture().onEnded { tap(at: $0.location) })
        .accessibilityElement(children: .contain)
    }

    /// Frames are drawn only while something moves.
    private var animating: Bool {
        if replay != nil { return true }
        if reduceMotion { return false }
        if !model.arrived.isEmpty { return true }
        return snap.members.contains { $0.state == "working" }
    }

    private func replayButton(_ replaying: Bool) -> some View {
        Button {
            Haptics.selection()
            replay = replaying ? nil : .now
        } label: {
            Label(replaying ? String(localized: "swarm.stopReplay", defaultValue: "Stop") : String(localized: "swarm.replay", defaultValue: "Replay"),
                  systemImage: replaying ? "stop.fill" : "clock.arrow.circlepath")
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .overlay { Capsule().strokeBorder(Theme.Surface.separator, lineWidth: 1) }
                .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .padding(.trailing, Theme.Spacing.gutter)
        .padding(.top, 4)
        .disabled(snap.posts.isEmpty)
    }

    private func tap(at point: CGPoint) {
        let nodes = SwarmGraphMath.layout(snap, size)
        guard let n = nodes.values.first(where: { hypot($0.p.x - point.x, $0.p.y - point.y) <= $0.r + 10 }),
              let m = snap.member(n.name) else { return }
        Haptics.selection()
        open(m)
    }

    private func draw(_ ctx: inout GraphicsContext, _ size: CGSize, now: Date, replay: Date?) {
        let s = snap
        let nodes = SwarmGraphMath.layout(s, size)
        let fg = Theme.Text.primary, accent = Theme.accent
        var edges = s.edges
        var top = s.posts.map(\.seq).max() ?? 0
        var flights: [(from: String, to: String, t: Double)] = []
        if let replay {
            let upto = Int(floor(now.timeIntervalSince(replay) / SwarmGraphMath.replayStep))
            edges = []
            var at: [String: Int] = [:]
            for (i, p) in s.posts.enumerated() where i <= upto {
                for to in p.to {
                    let k = p.agent + "\u{1}" + to
                    if let j = at[k] {
                        edges[j].count += 1
                        edges[j].last = p.seq
                    } else {
                        at[k] = edges.count
                        edges.append(.init(from: p.agent, to: to, count: 1, last: p.seq))
                    }
                }
                if i >= upto - 3 {
                    let t = (now.timeIntervalSince(replay) - Double(i) * SwarmGraphMath.replayStep) / SwarmGraphMath.flight
                    if t >= 0, t <= 1 { for to in p.to { flights.append((p.agent, to, t)) } }
                }
            }
            top = upto >= 0 && upto < s.posts.count ? s.posts[upto].seq : s.posts.last?.seq ?? 0
        } else if !reduceMotion {
            for p in s.posts {
                guard let at = model.arrived[p.seq] else { continue }
                let t = now.timeIntervalSince(at) / SwarmGraphMath.flight
                if t >= 0, t <= 1 { for to in p.to { flights.append((p.agent, to, t)) } }
            }
        }

        // Edges: wider for more posts, darker for recent ones.
        for e in edges {
            guard let a = nodes[e.from], let b = nodes[e.to], a.name != b.name else { continue }
            let rec = max(0, min(1, 1 - Double(max(0, top - e.last)) / 24))
            let you = e.from == Swarm.you || e.to == Swarm.you
            let col = you ? accent.opacity(0.18 + 0.4 * rec) : fg.opacity(0.10 + 0.32 * rec)
            let w = 1 + CGFloat(min(2.5, log2(Double(max(1, e.count))) * 0.8))
            let (p0, q, p1) = SwarmGraphMath.curve(a, b)
            var path = Path()
            path.move(to: p0)
            path.addQuadCurve(to: p1, control: q)
            ctx.stroke(path, with: .color(col), style: StrokeStyle(lineWidth: w, lineCap: .round))
            let tx = p1.x - q.x, ty = p1.y - q.y, tl = hypot(tx, ty)
            if tl > 0 {
                let ux = tx / tl, uy = ty / tl, sz = 4.5 + w
                var head = Path()
                head.move(to: p1)
                head.addLine(to: CGPoint(x: p1.x - ux * sz - uy * sz * 0.55, y: p1.y - uy * sz + ux * sz * 0.55))
                head.addLine(to: CGPoint(x: p1.x - ux * sz + uy * sz * 0.55, y: p1.y - uy * sz - ux * sz * 0.55))
                head.closeSubpath()
                ctx.fill(head, with: .color(col))
            }
        }

        // The posts on their way.
        for f in flights {
            guard let a = nodes[f.from], let b = nodes[f.to], a.name != b.name else { continue }
            let (p0, q, p1) = SwarmGraphMath.curve(a, b)
            let at = SwarmGraphMath.quad(p0, q, p1, CGFloat(1 - pow(1 - f.t, 3)))
            let col = f.to == Swarm.you ? accent : fg
            let fade = f.t > 0.85 ? (1 - f.t) / 0.15 : 1
            circle(&ctx, at, 7, col.opacity(0.14 * fade))
            circle(&ctx, at, 3.25, col.opacity(fade))
        }

        // The members.
        let disc = scheme == .dark ? Color(white: 0.2) : Color.white
        for (i, n) in nodes.values.sorted(by: { $0.name < $1.name }).enumerated() {
            var ring = Swarm.stateColor(n.state)
            var fill = disc, ink = fg
            if n.name == Swarm.you {
                fill = accent; ink = Theme.Palette.primaryForeground; ring = accent
            } else if n.name == Swarm.coordinator || snap.member(n.name)?.isCoordinator == true {
                fill = fg; ink = Theme.Surface.background
            } else if n.done {
                fill = Theme.Palette.muted; ink = Theme.Text.secondary
            }
            if n.state == "working" && !reduceMotion {
                let v = Swarm.pulse(now, Double(i) * 0.21)
                circle(&ctx, n.p, n.r + 3 + 5 * v, ring.opacity(0.16 * (1 - v)))
            }
            circle(&ctx, n.p, n.r + 1.75, ring)
            circle(&ctx, n.p, n.r, fill)
            ctx.draw(Text(Swarm.initial(n.name)).font(.system(size: n.r * 0.82, weight: .semibold)).foregroundColor(ink), at: n.p)
            let label = ctx.resolve(Text(Swarm.displayName(n.name)).font(.system(size: 11.5, weight: .medium))
                .foregroundColor(n.state == "stopped" ? Theme.Text.secondary : fg.opacity(0.8)))
            let ls = label.measure(in: CGSize(width: 160, height: 20))
            let lp = CGPoint(x: n.p.x, y: n.p.y + n.r + 5 + ls.height / 2)
            ctx.fill(Path(roundedRect: CGRect(x: lp.x - ls.width / 2 - 4, y: lp.y - ls.height / 2 - 1, width: ls.width + 8, height: ls.height + 2), cornerRadius: 5),
                     with: .color(Theme.Surface.background.opacity(0.92)))
            ctx.draw(label, at: lp)
            if n.done, n.name != Swarm.you, snap.member(n.name)?.isCoordinator != true {
                // A tick on its shoulder.
                let b = CGPoint(x: n.p.x + n.r * 0.72, y: n.p.y - n.r * 0.72)
                circle(&ctx, b, 6.5, fg)
                var tick = Path()
                tick.move(to: CGPoint(x: b.x - 2.6, y: b.y + 0.2))
                tick.addLine(to: CGPoint(x: b.x - 0.6, y: b.y + 2.2))
                tick.addLine(to: CGPoint(x: b.x + 2.8, y: b.y - 1.8))
                ctx.stroke(tick, with: .color(Theme.Surface.background), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            }
        }
        if nodes.count <= 1 {
            ctx.draw(Text(String(localized: "swarm.noGraph", defaultValue: "Mentions between members show up here"))
                .font(.subheadline).foregroundColor(Theme.Text.secondary), at: CGPoint(x: size.width / 2, y: size.height - 40))
        }
    }

    private func circle(_ ctx: inout GraphicsContext, _ c: CGPoint, _ r: CGFloat, _ color: Color) {
        ctx.fill(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)), with: .color(color))
    }
}
