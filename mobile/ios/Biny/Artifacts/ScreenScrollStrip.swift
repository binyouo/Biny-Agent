import SwiftUI

/// The scrollbar under the computer's pointer, as the computer reads it
/// (`scroll_info`): where it stands and how much of the content shows.
struct ScreenScrollInfo: Equatable {
    /// 0 at the top, 1 at the bottom.
    let value: Double
    /// The share of the content in view (0…1); nil when the app doesn't say.
    let visible: Double?

    init(value: Double, visible: Double?) {
        self.value = min(max(value, 0), 1)
        self.visible = visible.map { min(max($0, 0), 1) }
    }

    /// nil for `{type:'scroll_info'}` alone: no scrollbar under the pointer.
    init?(_ json: JSONValue) {
        guard let v = json["value"]?.double, v.isFinite else { return nil }
        let visible = json["visible"]?.double.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        if let visible, visible >= 0.999 { return nil }
        self.init(value: v, visible: visible)
    }
}

/// Where the strip's thumb sits for a scroller, and the value a finger
/// puts it at: the computer's scrollbar drawn on the phone's track at the
/// same proportions.
struct ScrollThumbGeometry: Equatable {
    /// The track's length the thumb travels in, in points.
    let track: CGFloat
    /// The thumb's length: the visible share of the track, never shorter
    /// than a fingertip finds.
    let thumb: CGFloat

    static let minThumb: CGFloat = 28
    /// A scroller that doesn't say how much shows: a thumb this share long.
    static let unknownShare: CGFloat = 0.12

    init(track: CGFloat, visible: Double?) {
        self.track = max(track, 0)
        let share = visible.map { CGFloat($0) } ?? Self.unknownShare
        thumb = min(max(self.track * share, Self.minThumb), self.track)
    }

    /// The room the thumb moves in.
    var travel: CGFloat { max(track - thumb, 0) }

    /// The thumb's top edge for `value`.
    func top(for value: Double) -> CGFloat { travel * CGFloat(min(max(value, 0), 1)) }

    /// `y` falls on the thumb at `value` (with a little room either side,
    /// for a thumb that is thin under a finger).
    func onThumb(_ y: CGFloat, at value: Double, slop: CGFloat = 6) -> Bool {
        let t = top(for: value)
        return y >= t - slop && y <= t + thumb + slop
    }

    /// The value that puts the thumb's top at `top`.
    func value(forTop top: CGFloat) -> Double {
        guard travel > 0 else { return 0 }
        return Double(min(max(top / travel, 0), 1))
    }

    /// Where along the thumb a finger landing at `y` holds it: where it
    /// touched, or — on the empty track — its middle, so the thumb jumps
    /// there and follows from there.
    func grab(at y: CGFloat, value: Double) -> CGFloat {
        onThumb(y, at: value) ? min(max(y - top(for: value), 0), thumb) : thumb / 2
    }

    /// The value for a finger at `y` holding the thumb `grab` from its top.
    func value(finger y: CGFloat, grab: CGFloat) -> Double { value(forTop: y - grab) }
}

/// Mouse mode's scroll strip along the picture's right edge.
///
/// Over a scroll area whose scrollbar the computer can read, it is that
/// scrollbar: the thumb as long as the share of the content in view and
/// where the content stands; drag the thumb, or touch the empty track to
/// jump there and drag on. Anywhere else it is a trackpad's edge one finger
/// slides on to scroll at the pointer. Two fingers anywhere still scroll.
struct ScreenScrollStrip: View {
    let live: ScreenLiveModel
    /// Mac points per point of finger travel at the picture's scale.
    let k: CGFloat
    /// The drag in hand: not state, so a finger's move redraws nothing
    /// but the thumb.
    @State private var drag = Drag()
    @State private var active = false
    /// The thumb's place while a finger holds it (and a moment after): the
    /// phone's own, not the computer's echo arriving behind it.
    @State private var held: Double?
    @State private var letGo: Task<Void, Never>?
    /// The computer's scrollbar shows a moment after its content moved,
    /// as an overlay scrollbar does, then fades.
    @State private var flashed = false
    @State private var fade: Task<Void, Never>?

    static let width: CGFloat = 30
    /// A short rail covers a long page: each point of travel goes this far.
    static let gain: CGFloat = 2.5
    private static let pill: CGFloat = 14
    /// From the strip's ends to the pill's.
    private static let inset: CGFloat = 12
    /// From the pill's ends to the thumb's.
    private static let thumbInset: CGFloat = 3
    private static let easeOut = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.15)

    private final class Drag {
        var last: CGFloat?
        var grab: CGFloat?
        var mirrored = false
    }

    var body: some View {
        let info = live.scrollInfo
        GeometryReader { g in
            let track = max(g.size.height - 2 * (Self.inset + Self.thumbInset), 0)
            ZStack(alignment: .top) {
                if let info {
                    mirrored(info, geometry: ScrollThumbGeometry(track: track, visible: info.visible))
                        .transition(.opacity)
                } else {
                    rail.transition(.opacity)
                }
            }
            .frame(width: Self.width, height: g.size.height)
            .contentShape(Rectangle())
            .gesture(gesture(track: track))
        }
        .frame(width: Self.width)
        .frame(maxHeight: .infinity)
        .animation(Self.easeOut, value: active)
        .animation(Self.easeOut, value: info == nil)
        .animation(Self.easeOut, value: flashed)
        .onChange(of: info?.value) { old, new in
            guard old != nil, new != nil, old != new, held == nil else { return }
            flash()
        }
        .accessibilityElement()
        .accessibilityLabel("Scroll")
        .accessibilityValue(info.map { Text("\(Int(($0.value * 100).rounded()))%") } ?? Text(""))
        .accessibilityAdjustableAction { direction in
            let down = direction == .increment
            if let info = live.scrollInfo {
                // A page, as a click on the track beside the thumb goes.
                let page = info.visible ?? 0.1
                live.scroll(to: info.value + (down ? page : -page))
            } else {
                // A notch of a wheel, as the content moving under the fingers.
                live.scroll(at: live.cursor, by: CGVector(dx: 0, dy: down ? 120 : -120))
            }
        }
        .accessibilityIdentifier("screen.scrollStrip")
    }

    /// The trackpad edge: a line on a pill, shown only while a finger is
    /// on it. Drawn all the time it read as a scrollbar stuck on every
    /// screen, a page with nothing to scroll included.
    private var rail: some View {
        Capsule()
            .fill(Color.white.opacity(0.7))
            .frame(width: 4)
            .padding(.vertical, 14)
            .frame(width: Self.pill)
            .background(Capsule().fill(Color.black.opacity(0.4)))
            .padding(.vertical, Self.inset)
            .opacity(active ? 1 : 0)
    }

    /// Shows the computer's scrollbar for a moment.
    private func flash() {
        flashed = true
        fade?.cancel()
        fade = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1200))
            guard !Task.isCancelled else { return }
            flashed = false
        }
    }

    /// The computer's scrollbar: the pill is the track. Like the rail it
    /// is hidden at rest — the pointer rests over a scroll area nearly
    /// everywhere, so drawn all the time it was a scrollbar stuck on the
    /// right edge; it shows under a finger and for a moment after the
    /// content scrolls.
    private func mirrored(_ info: ScreenScrollInfo, geometry geo: ScrollThumbGeometry) -> some View {
        let value = held ?? info.value
        return Capsule()
            .fill(Color.black.opacity(active ? 0.4 : 0.22))
            .frame(width: Self.pill)
            .overlay(alignment: .top) {
                Capsule()
                    .fill(Color.white.opacity(active ? 0.8 : 0.55))
                    .frame(width: Self.pill - 2 * Self.thumbInset, height: geo.thumb)
                    .offset(y: Self.thumbInset + geo.top(for: value))
                    // Following the computer, it glides; under the finger, it
                    // is exactly where the finger is.
                    .animation(held == nil ? Self.easeOut : nil, value: value)
                    .animation(held == nil ? Self.easeOut : nil, value: geo.thumb)
            }
            .padding(.vertical, Self.inset)
            .opacity(active || held != nil || flashed ? 1 : 0)
    }

    private func gesture(track: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { v in
                let y = v.location.y - Self.inset - Self.thumbInset
                if !active {
                    active = true
                    Haptics.selection()
                    letGo?.cancel()
                    drag.mirrored = live.scrollInfo != nil
                }
                if drag.mirrored {
                    let info = live.scrollInfo
                    let geo = ScrollThumbGeometry(track: track, visible: info?.visible)
                    let now = held ?? info?.value ?? 0
                    let grab = drag.grab ?? geo.grab(at: v.startLocation.y - Self.inset - Self.thumbInset, value: now)
                    drag.grab = grab
                    let target = geo.value(finger: y, grab: grab)
                    if target != held {
                        held = target
                        live.scroll(to: target)
                    }
                } else {
                    if let last = drag.last, y != last {
                        live.scroll(at: live.cursor, by: CGVector(dx: 0, dy: -(y - last) * k * Self.gain))
                    }
                    drag.last = y
                }
            }
            .onEnded { _ in
                drag.last = nil
                drag.grab = nil
                active = false
                // It lingers a moment after the finger, then fades.
                if drag.mirrored { flash() }
                guard held != nil else { return }
                // Hold the thumb where the finger left it until the
                // computer has caught up.
                letGo?.cancel()
                letGo = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(400))
                    guard !Task.isCancelled else { return }
                    held = nil
                }
            }
    }
}
