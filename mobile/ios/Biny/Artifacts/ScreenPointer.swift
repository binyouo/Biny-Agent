// Mouse mode for the Mac screen: the phone as a trackpad. A fingertip
// covers a dozen of a shrunk desktop's buttons, so instead of clicking
// where it lands it moves a pointer drawn over the picture, and taps click
// wherever that pointer is (see PageTouchSurface's trackpad).

import SwiftUI

/// The pointer: a macOS arrow, its tip on the spot the next click hits.
/// It reads the model's position itself, so a moving pointer redraws only
/// this, not the stage and its video.
///
/// It is the only pointer on the picture: while the phone draws it, the
/// Mac leaves its own out of the video (showsCursor), so the two never
/// trail each other. It is drawn as big as the Mac draws its cursor, in the
/// picture's scale, so it grows and shrinks with the zoom like the picture.
struct ScreenCursor: View {
    let live: ScreenLiveModel
    /// The picture at 1× and how it is zoomed, as the stage lays it out.
    let fit: CGSize
    let zoom: PageZoom
    /// On the stage that tells the Mac its canvas (the one in front; the
    /// Screen tab's stays under the full page), for a UI test to tell
    /// the two pointers apart.
    var front = true

    var body: some View {
        let size = live.displaySize
        let k = size.width > 0 ? fit.width / size.width * zoom.scale : 0
        let at = Self.spot(live.cursor, display: size, fit: fit, zoom: zoom)
        let x = at.x, y = at.y
        Group {
            if let shape = live.cursorShape {
                // The Mac's own cursor at the Mac's size, in the picture's scale.
                let s = Self.size(k: k, zoom: zoom.scale, scale: shape.scale, height: shape.size.height)
                Image(uiImage: shape.image)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: shape.size.width * s, height: shape.size.height * s)
                    .offset(x: x - shape.hotSpot.x * s, y: y - shape.hotSpot.y * s)
                    .accessibilityIdentifier("screen.cursorShape")
                    .accessibilityValue(front ? "front" : "under")
            } else {
                // Before the Mac says, its standard arrow.
                ArrowCursor(height: ArrowShape.height * Self.size(k: k, zoom: zoom.scale, scale: 1, height: ArrowShape.height))
                    .offset(x: x, y: y)
                    .accessibilityIdentifier("screen.cursorArrow")
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(!Self.exposed)
    }

    /// Where Mac point `p` is drawn in the stage's box: its fraction of
    /// the display across and down, each on its own, of the picture as
    /// laid out — the fraction a click there sends (PageTouchSurface's
    /// perAxis). One scale both ways (the width's) drew the pointer off
    /// the spot it clicked whenever the picture wasn't the display's shape.
    nonisolated static func spot(_ p: CGPoint, display: CGSize, fit: CGSize, zoom: PageZoom) -> CGPoint {
        guard display.width > 0, display.height > 0 else { return CGPoint(x: zoom.offset.width, y: zoom.offset.height) }
        return CGPoint(x: p.x / display.width * fit.width * zoom.scale + zoom.offset.width,
                       y: p.y / display.height * fit.height * zoom.scale + zoom.offset.height)
    }

    /// Phone points per Mac point of the cursor: the picture's (`k`, its
    /// fit times the zoom) times Accessibility's pointer size on the Mac.
    ///
    /// A whole Mac shrunk onto a phone would leave its cursor a few points
    /// tall, too small to find, so at 1× it is never shorter than
    /// `minHeight`; zoomed, it grows with the picture from there.
    static func size(k: CGFloat, zoom: CGFloat, scale: CGFloat, height: CGFloat) -> CGFloat {
        let z = max(zoom, 1)
        let fit = max(k, 0) / z * max(scale, 1)
        let floor = height > 0 ? minHeight / height : 0
        return max(fit, floor) * z
    }

    /// The pointer's least height on the picture at 1×, in phone points.
    static let minHeight: CGFloat = 18

    /// UI tests find the drawn pointer (BINY_DEV_SCREEN_CURSOR_SHAPE).
    #if DEBUG
    private static let exposed = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_CURSOR_SHAPE"] == "1"
    #else
    private static let exposed = false
    #endif
}

/// The Mac's cursor as it is now, sent whenever it changes: the image at
/// 2×, with its size and hotspot in the Mac's points.
struct ScreenCursorShape {
    let id: String
    let image: UIImage
    let size: CGSize
    let hotSpot: CGPoint
    /// Accessibility's pointer size: the Mac draws it this many times its
    /// points (1 from a Mac that does not say).
    let scale: CGFloat

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.string,
              let b64 = json["png"]?.string, let data = Data(base64Encoded: b64),
              let image = UIImage(data: data, scale: 2),
              let w = json["width"]?.double, let h = json["height"]?.double, w > 0, h > 0
        else { return nil }
        self.id = id
        self.image = image
        size = CGSize(width: w, height: h)
        hotSpot = CGPoint(x: json["hot_x"]?.double ?? 0, y: json["hot_y"]?.double ?? 0)
        scale = max(1, json["scale"]?.double ?? 1)
    }
}

/// Black with a white rim and a soft shadow, as the Mac draws it: it reads
/// on light and dark windows alike. The frame's origin is the hotspot.
private struct ArrowCursor: View {
    let height: CGFloat

    var body: some View {
        let shape = ArrowShape()
        ZStack(alignment: .topLeading) {
            shape.stroke(Color.white, style: StrokeStyle(lineWidth: 2.4, lineJoin: .round))
            shape.fill(Color.black)
        }
        .frame(width: height * ArrowShape.aspect, height: height, alignment: .topLeading)
        .shadow(color: .black.opacity(0.35), radius: 1.6, x: 0, y: 1)
    }
}

/// The arrow's outline, tip at the top-left corner.
private struct ArrowShape: Shape {
    /// Width over height.
    static let aspect: CGFloat = 10.8 / 17.3
    /// The Mac's arrow is this many points tall.
    static let height: CGFloat = 17.3

    func path(in rect: CGRect) -> Path {
        let s = rect.height / 17.3
        let points: [(CGFloat, CGFloat)] = [
            (0, 0), (0, 15.4), (3.7, 12.0), (6.0, 17.3), (8.3, 16.3), (6.0, 11.1), (10.8, 11.1),
        ]
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        for (x, y) in points.dropFirst() {
            p.addLine(to: CGPoint(x: rect.minX + x * s, y: rect.minY + y * s))
        }
        p.closeSubpath()
        return p
    }
}

/// Touch or mouse: shows the mode in use, lit while it is the mouse.
struct ScreenMouseModeButton: View {
    let live: ScreenLiveModel
    /// On the full-screen page's floating chrome rather than the status line.
    var floating = false
    @AppStorage(ScreenLiveModel.padKey) private var padOn = true

    var body: some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { live.mouseMode.toggle() }
        } label: {
            Image(systemName: live.mouseMode ? "cursorarrow" : "hand.point.up.left")
                .font(.footnote.weight(floating ? .semibold : .medium))
                .foregroundStyle(live.mouseMode ? Theme.accent : Theme.Text.primary)
                .frame(width: floating ? 30 : 28, height: floating ? 30 : 28)
                .contentShape(Rectangle())
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.plain)
        .floatingChrome(Circle(), interactive: false, when: floating)
        // Long press: the gestures of the mode in use, any time.
        .contextMenu {
            Button {
                withAnimation(Motion.snappy) { live.showMouseHint() }
            } label: {
                Label("Gestures", systemImage: "hand.draw")
            }
            // The full page's pad under the picture, shut with its ×.
            if floating {
                Toggle(isOn: Binding(get: { padOn }, set: { on in withAnimation(Motion.snappy) { padOn = on } })) {
                    Label("Trackpad", systemImage: "rectangle.and.hand.point.up.left")
                }
            }
        }
        .accessibilityLabel("Mouse mode")
        .accessibilityValue(live.mouseMode ? "On" : "Off")
        .accessibilityHint("Move a pointer with your finger, like a trackpad, instead of tapping where you touch")
    }
}

/// The gestures of the mode in use: once, the first time each mode is
/// used, and again from a long press on the mode button (Discord: jym
/// could not find how to drag a window in touch).
struct ScreenMouseHint: View {
    let live: ScreenLiveModel

    private typealias Row = (symbol: String, action: LocalizedStringKey, gesture: LocalizedStringKey)

    private static let mouseRows: [Row] = [
        ("cursorarrow.motionlines", "Move", "Slide one finger"),
        ("cursorarrow.click", "Click", "Tap"),
        ("contextualmenu.and.cursorarrow", "Right-click", "Tap with two fingers"),
        ("hand.draw", "Drag", "Hold, then slide"),
        ("arrow.up.and.down", "Scroll", "Slide two fingers, or along the right edge"),
        ("plus.magnifyingglass", "Zoom", "Pinch"),
    ]

    private static let touchRows: [Row] = [
        ("hand.tap", "Click", "Tap"),
        ("hand.draw", "Drag, select", "Tap, then touch again and slide"),
        ("contextualmenu.and.cursorarrow", "Right-click", "Hold, then lift"),
        ("arrow.up.and.down", "Scroll", "Slide one finger"),
        ("plus.magnifyingglass", "Zoom", "Pinch, then slide two fingers"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: live.mouseMode ? "cursorarrow" : "hand.point.up.left")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(width: 20, height: 20)
                VStack(alignment: .leading, spacing: 2) {
                    Text(live.mouseMode ? "Mouse mode" : "Touch")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text(live.mouseMode ? "The screen is a trackpad: taps click at the pointer."
                                        : "Fingers act where they land. The hand button switches to a mouse.")
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Button {
                    Haptics.selection()
                    live.dismissMouseHint()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.Text.secondary)
                        .frame(width: 24, height: 24)
                        .background(Theme.Surface.composer, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
            }
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 7) {
                ForEach(live.mouseMode ? Self.mouseRows : Self.touchRows, id: \.symbol) { row in
                    GridRow {
                        Image(systemName: row.symbol)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(width: 20)
                        Text(row.action)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.Text.primary)
                        Text(row.gesture)
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
            }
        }
        .padding(16)
        // Nearly opaque: clear glass over a desktop split light and dark
        // reads as two cards.
        .floatingChrome(RoundedRectangle(cornerRadius: 18, style: .continuous),
                        tint: Theme.Surface.background.opacity(0.88), interactive: false)
        .frame(maxWidth: 440)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, 12)
        .accessibilityElement(children: .contain)
    }
}

/// Where the zoomed view is on the whole screen (Yosei's): the screen
/// small in a corner and the part shown outlined on it, while the zoom
/// moves and a moment after, then gone.
struct ScreenMinimap: View {
    let live: ScreenLiveModel
    let zoom: PageZoom
    let fit: CGSize
    let viewport: CGSize
    @State private var shown = false
    @State private var tick = 0

    private var zoomed: Bool {
        (zoom.scale > 1.01 || fit.width > viewport.width + 1 || fit.height > viewport.height + 1)
            && fit.width > 0 && fit.height > 0
    }

    var body: some View {
        let w: CGFloat = min(120, max(60, viewport.width * 0.28))
        let h = fit.width > 0 ? w * fit.height / fit.width : 0
        ZStack(alignment: .topLeading) {
            if let image = live.frame {
                Image(uiImage: image).resizable().interpolation(.medium)
            } else {
                Color.white.opacity(0.08)
            }
            if zoomed {
                let k = w / (fit.width * zoom.scale)
                let r = CGRect(x: -zoom.offset.width * k, y: -zoom.offset.height * k,
                               width: viewport.width * k, height: viewport.height * k)
                    .intersection(CGRect(x: 0, y: 0, width: w, height: h))
                if !r.isNull {
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .strokeBorder(Color.white, lineWidth: 1.5)
                        .frame(width: r.width, height: r.height)
                        .offset(x: r.minX, y: r.minY)
                }
            }
        }
        .frame(width: w, height: h)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Color.white.opacity(0.25), lineWidth: 0.5))
        .shadow(color: .black.opacity(0.35), radius: 8, y: 2)
        .opacity(shown && zoomed ? 1 : 0)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: shown ? 0.16 : 0.24), value: shown)
        .allowsHitTesting(false)
        .onChange(of: zoom) { _, _ in
            guard zoomed else { shown = false; return }
            shown = true
            tick += 1
        }
        .task(id: tick) {
            guard tick > 0 else { return }
            try? await Task.sleep(for: .seconds(1.2))
            guard !Task.isCancelled else { return }
            shown = false
        }
        .accessibilityHidden(!shown)
        .accessibilityElement()
        .accessibilityIdentifier("screen.minimap")
    }
}
