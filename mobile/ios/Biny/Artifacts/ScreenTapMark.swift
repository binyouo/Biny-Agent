// Where a touch-mode tap landed. With no pointer on the picture, a tap had
// nothing to show for itself: the finger covers the spot, and the Mac may take
// a moment to answer. A ring now blooms and fades on the very point that was
// clicked, so the user sees what the Mac was told.

import SwiftUI

struct ScreenTapMark: Identifiable {
    let id = UUID()
    /// On the Mac's display, in its points.
    let page: CGPoint
    let born = Date()
    /// A right click (long press, two-finger tap) draws a double ring.
    var secondary = false

    static let life: TimeInterval = {
        #if DEBUG
        // UI tests hold the mark long enough to photograph it.
        if let v = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_TAPMARK_LIFE"], let t = TimeInterval(v) { return t }
        #endif
        return 0.32
    }()
}

/// The rings over the stage. Drawn from a timeline, not a SwiftUI
/// animation: the stage turns animations off for everything under it.
struct ScreenTapMarks: View {
    let marks: [ScreenTapMark]
    /// Page point → stage point, across and down.
    let k: CGFloat
    var ky: CGFloat? = nil
    let offset: CGSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation) { timeline in
            Canvas { ctx, _ in
                for mark in marks {
                    let t = min(max(timeline.date.timeIntervalSince(mark.born) / ScreenTapMark.life, 0), 1)
                    // Strong ease-out: it is there at once, then settles.
                    let e = 1 - pow(1 - t, 3)
                    let c = CGPoint(x: mark.page.x * k + offset.width, y: mark.page.y * (ky ?? k) + offset.height)
                    let r = reduceMotion ? 16 : 10 + 10 * e
                    let alpha = 1 - t
                    // The centre dot, gone before the ring.
                    let d = 4.5 * (1 - t)
                    ctx.fill(Path(ellipseIn: CGRect(x: c.x - d, y: c.y - d, width: d * 2, height: d * 2)), with: .color(.white.opacity(0.9 * alpha)))
                    for ring in mark.secondary ? [r, r + 6] : [r] {
                        let rect = CGRect(x: c.x - ring, y: c.y - ring, width: ring * 2, height: ring * 2)
                        // A dark halo under the white ring keeps it seen on light and dark windows alike.
                        ctx.stroke(Path(ellipseIn: rect), with: .color(.black.opacity(0.35 * alpha)), lineWidth: 4)
                        ctx.stroke(Path(ellipseIn: rect), with: .color(.white.opacity(0.95 * alpha)), lineWidth: 2)
                    }
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
