// The iPhone Duo half-folded like a laptop: hinge across the middle, the
// top half standing up, the bottom half flat on the table. The full-screen
// computer page becomes one: the computer's screen fills the top half, the
// bottom half is its keyboard with a trackpad below, and nothing sits in
// the hinge.
//
// The posture comes from the system, not the screen's shape: SwiftUI's
// `onHingeChange` (DeviceHinge.Status .partiallyOpen, iOS 27.1) says the
// phone is half open, and the `.division` reserved region
// (GeometryProxy.reservedRegions, iOS 27.1) says where the hinge runs and
// how much room it takes. A hinge running across (wider than tall) is the
// laptop; one running down is the book, which stays as it is.

import SwiftUI

// MARK: - Posture

enum ScreenLaptopPosture {
    /// The hinge's status, as far as the layout cares.
    enum Hinge: Equatable { case unknown, closed, partiallyOpen, fullyOpen }

    /// The hinge's angle (180° flat) at which folding starts to count, and
    /// the one at which the top half stands like a laptop's lid.
    static let flatAngle = 174.0
    static let lidAngle = 122.0
    /// With the angle known, the laptop counts once the lid is half up and
    /// holds until it is most of the way back down: a hand resting part way
    /// flips nothing.
    static let enterAt = 0.5
    static let leaveAt = 0.3

    /// How far the hinge has folded toward the laptop: 0 flat, 1 a lid.
    static func progress(angle: Double) -> Double {
        min(max((flatAngle - angle) / (flatAngle - lidAngle), 0), 1)
    }

    /// The hinge runs across the screen. The division region says which
    /// way it runs; without one (a system that reports no region), a
    /// clamshell's hinge runs across a screen taller than wide.
    static func across(divisions: [CGRect], size: CGSize) -> Bool {
        if let d = divisions.first(where: { $0.width > 0 && $0.height > 0 }) {
            return d.width > d.height
        }
        return size.height > size.width
    }

    /// Half open with the hinge across, and, when the hinge says how far,
    /// folded far enough (`was`: the laptop already).
    static func isLaptop(hinge: Hinge?, divisions: [CGRect], size: CGSize,
                         progress: Double? = nil, was: Bool = false) -> Bool {
        guard hinge == .partiallyOpen, across(divisions: divisions, size: size) else { return false }
        guard let progress else { return true }
        return progress >= (was ? leaveAt : enterAt)
    }

    /// The hinge's division regions in the proxy's space (empty before iOS 27.1).
    static func divisions(in g: GeometryProxy) -> [CGRect] {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            return g.reservedRegions(kind: .division).filter(\.isActive).map(\.frame)
        }
        #endif
        return []
    }
}

#if compiler(>=6.4)
@available(iOS 27.1, *)
extension ScreenLaptopPosture.Hinge {
    init?(_ hinge: DeviceHinge?) {
        guard let hinge else { return nil }
        switch hinge.status {
        case .closed: self = .closed
        case .partiallyOpen: self = .partiallyOpen
        case .fullyOpen: self = .fullyOpen
        default: self = .unknown
        }
    }
}
#endif

/// Reports whether the device is in the laptop posture, as it changes, and
/// how far the hand has folded it on the way (when the hinge reports its
/// angle). The posture counts once it has held for `settle`: a wobble about
/// the threshold (in, out, in) moves nothing.
private struct ScreenLaptopPostureReader: ViewModifier {
    let onChange: (Bool) -> Void
    let onHand: ((Double) -> Void)?

    @State private var hinge: ScreenLaptopPosture.Hinge?
    @State private var angle: Double?
    @State private var geometry = Geometry()
    /// What was last reported (nil before the first report).
    @State private var reported: Bool?
    @State private var lastSample = Date.distantPast
    #if DEBUG
    @State private var devFold = ScreenLaptopDevFold.shared
    #endif

    struct Geometry: Equatable {
        var size: CGSize = .zero
        var divisions: [CGRect] = []
    }

    private var source: (hinge: ScreenLaptopPosture.Hinge?, angle: Double?) {
        #if DEBUG
        if devFold.running { return (devFold.hinge, devFold.angle) }
        #endif
        return (hinge, angle)
    }

    /// How far toward the laptop the hinge is, while it runs across and
    /// says its angle.
    private var hand: Double? {
        let s = source
        guard let a = s.angle, s.hinge == .partiallyOpen || s.hinge == .fullyOpen,
              ScreenLaptopPosture.across(divisions: geometry.divisions, size: geometry.size) else { return nil }
        return ScreenLaptopPosture.progress(angle: a)
    }

    private var laptop: Bool {
        ScreenLaptopPosture.isLaptop(hinge: source.hinge, divisions: geometry.divisions, size: geometry.size,
                                     progress: hand, was: reported == true)
    }

    func body(content: Content) -> some View {
        observingHinge(content)
            // Measured under the keyboard: the hinge stays where it is when
            // the keyboard comes up. Measured above it, the room left
            // (466×373 on a Duo) had no hinge in it and was wider than
            // tall, so a fold with the keyboard up never made the laptop.
            .background {
                Color.clear
                    .onGeometryChange(for: Geometry.self) { g in
                        Geometry(size: g.size, divisions: ScreenLaptopPosture.divisions(in: g))
                    } action: { geometry = $0 }
                    .ignoresSafeArea(.keyboard)
            }
            // The first answer at once (the page opens as the phone is),
            // every later one once it has held.
            .onChange(of: laptop, initial: true) { _, now in
                guard reported == nil else { return }
                reported = now
                onChange(now)
            }
            .task(id: laptop) {
                let now = laptop
                guard let last = reported, last != now else { return }
                try? await Task.sleep(for: ScreenLaptopMotion.settle)
                guard !Task.isCancelled, reported != now, laptop == now else { return }
                reported = now
                onChange(now)
            }
            .onChange(of: hand) { _, p in
                guard let p, let onHand else { return }
                let now = Date()
                Log.view.debug("hinge p=\(String(format: "%.3f", p)) dt=\(Int(now.timeIntervalSince(lastSample) * 1000))ms")
                lastSample = now
                onHand(p)
            }
            #if DEBUG
            .onAppear { devFold.startIfAsked() }
            #endif
    }

    @ViewBuilder private func observingHinge(_ content: Content) -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            content.onHingeChange { _, new in
                hinge = ScreenLaptopPosture.Hinge(new.hinge)
                angle = new.hinge?.angle.degrees
            }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

extension View {
    /// Called with true when the device is half folded with its hinge
    /// across (the laptop posture), false when it leaves it; `hand`, with
    /// how far toward it (0 flat, 1 a lid) each time the hinge moves.
    func onScreenLaptopPosture(_ action: @escaping (Bool) -> Void,
                               hand: ((Double) -> Void)? = nil) -> some View {
        modifier(ScreenLaptopPostureReader(onChange: action, onHand: hand))
    }
}

#if DEBUG
/// BINY_DEV_SCREEN_FOLD_CYCLE=1: a stand-in hinge for a simulator (which has
/// none), for recording the motion. 2s after the first page that watches it
/// opens, it folds from flat to 115° over 0.6s as a hand would, holds 3s,
/// opens back over 0.6s, and goes round again. `=timed` sends only the
/// status, no angle: the hinge of a system that doesn't say how far.
@MainActor @Observable final class ScreenLaptopDevFold {
    static let shared = ScreenLaptopDevFold()
    private(set) var running = false
    private(set) var hinge: ScreenLaptopPosture.Hinge? = .fullyOpen
    private(set) var angle: Double? = 180

    func startIfAsked() {
        let mode = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_FOLD_CYCLE"]
        guard !running, mode == "1" || mode == "timed" || mode == "fast" || mode == "jitter" || mode == "wobble"
                || mode == "lid"
        else { return }
        running = true
        if mode == "lid" {
            // `=lid`: 4s flat, folded to 118° as a hand would and left 3s
            // to land, then the lid tilted back and forth between 112° and
            // 152° (never back toward flat) for 10s, a quick move then a
            // moment still; then held at 140°.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(4))
                await sweep(from: 180, to: 118, withAngle: true)
                try? await Task.sleep(for: .seconds(3))
                let start = Date()
                var back = true
                while Date().timeIntervalSince(start) < 10 {
                    await sweep(from: angle ?? 118, to: back ? 152 : 112, over: 0.25)
                    back.toggle()
                    try? await Task.sleep(for: .milliseconds(350))
                }
                await sweep(from: angle ?? 118, to: 140, over: 0.25)
            }
            return
        }
        if mode == "wobble" {
            // `=wobble`: an open Duo held in a hand or propped part way: its
            // angle swings between about 158° and 167° (never the lid's
            // 148°), a quick move then a moment still, as a real hinge
            // reports, for 12s after 4s flat; then held at 163°.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(4))
                let start = Date()
                var high = true
                while Date().timeIntervalSince(start) < 12 {
                    high.toggle()
                    await sweep(from: angle ?? 167, to: high ? 158 : 167, over: 0.15)
                    try? await Task.sleep(for: .milliseconds(450))
                }
                angle = 163
            }
            return
        }
        if mode == "jitter" {
            // `=jitter`: a phone lying open a few degrees short of flat, its
            // angle wandering 169.5–171.5° twenty times a second, for 10s
            // after 4s flat; then flat.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(4))
                let start = Date()
                var i = 0
                while Date().timeIntervalSince(start) < 10 {
                    i += 1
                    hinge = .partiallyOpen
                    angle = 170.5 + sin(Double(i) * 1.7) + 0.4 * sin(Double(i) * 0.31)
                    try? await Task.sleep(for: .milliseconds(50))
                }
                hinge = .fullyOpen
                angle = 180
            }
            return
        }
        let withAngle = mode != "timed"
        if !withAngle { angle = nil }
        // `=fast`: 12s flat (the picture comes), a fold held 8s, then a
        // hand folding and opening it five times over, a second at each
        // end; then folded, held.
        let fast = mode == "fast"
        Task { @MainActor in
            if fast {
                try? await Task.sleep(for: .seconds(12))
                await sweep(from: 180, to: 115, withAngle: true)
                try? await Task.sleep(for: .seconds(8))
                for _ in 0..<5 {
                    await sweep(from: 115, to: 180, withAngle: true)
                    try? await Task.sleep(for: .seconds(1))
                    await sweep(from: 180, to: 115, withAngle: true)
                    try? await Task.sleep(for: .seconds(1))
                }
                return
            }
            for _ in 0..<4 {
                try? await Task.sleep(for: .seconds(2))
                await sweep(from: 180, to: 115, withAngle: withAngle)
                try? await Task.sleep(for: .seconds(3))
                await sweep(from: 115, to: 180, withAngle: withAngle)
            }
        }
    }

    private func sweep(from a: Double, to b: Double, over seconds: Double) async {
        let start = Date()
        while true {
            let x = min(Date().timeIntervalSince(start) / seconds, 1)
            angle = a + (b - a) * x
            hinge = .partiallyOpen
            if x >= 1 { break }
            try? await Task.sleep(for: .milliseconds(16))
        }
    }

    private func sweep(from a: Double, to b: Double, withAngle: Bool) async {
        guard withAngle else {
            hinge = b < 170 ? .partiallyOpen : .fullyOpen
            return
        }
        let start = Date()
        while true {
            let x = min(Date().timeIntervalSince(start) / 0.6, 1)
            // A hand: gathering speed, then slowing as it arrives.
            let e = x < 0.5 ? 2 * x * x : 1 - pow(2 - 2 * x, 2) / 2
            let now = a + (b - a) * e
            angle = now
            hinge = now < 178 ? .partiallyOpen : .fullyOpen
            if x >= 1 { break }
            try? await Task.sleep(for: .milliseconds(16))
        }
    }
}
#endif

// MARK: - Split

/// The page cut at the hinge: the screen above, the keys below, the hinge
/// band between left empty.
struct ScreenLaptopSplit: Equatable {
    var top: CGFloat
    var gap: CGFloat
    var bottom: CGFloat

    /// The seam left between the halves when there is no hinge to avoid
    /// (the layout forced on by hand).
    static let seam: CGFloat = 10

    /// `divisions` in the same space as `height`; `middle` is where the
    /// physical screen's middle falls, for when there is no region.
    static func make(height: CGFloat, divisions: [CGRect], middle: CGFloat?) -> ScreenLaptopSplit {
        guard height > 0 else { return ScreenLaptopSplit(top: 0, gap: 0, bottom: 0) }
        if let d = divisions.first(where: { $0.width > $0.height && $0.minY > 0 && $0.maxY < height }) {
            return ScreenLaptopSplit(top: d.minY, gap: d.height, bottom: height - d.maxY)
        }
        let mid = min(max(middle ?? height / 2, height * 0.3), height * 0.7)
        let top = (mid - seam / 2).rounded()
        return ScreenLaptopSplit(top: top, gap: seam, bottom: height - top - seam)
    }
}

// MARK: - Motion

/// How the page folds into the laptop and back, as the device itself does.
/// The fold is one number, `progress`: 0 the flat page, 1 the laptop. The
/// hand sets it while it folds the phone (from the hinge's angle); when it
/// lets go, or when the hinge only says where it ended up, it runs to the
/// end on its own. The picture goes with it into the lid, anchored at the
/// top, its bottom edge rising to the hinge; the keys light up on the deck
/// below once the picture has cleared them, row by row from the hinge.
/// Unfolding: the keys go dark together, then the picture grows back.
enum ScreenLaptopMotion {
    /// How long a change of posture has to hold before it counts.
    static let settle: Duration = .milliseconds(150)
    /// No new angle for this long: the hand has let go.
    static let handIdle: Duration = .milliseconds(120)

    /// Moving on screen: strong ease-in-out.
    static let move = Curve(0.77, 0, 0.175, 1)
    /// Entering, leaving, and finishing what the hand started: strong ease-out.
    static let enter = Curve(0.23, 1, 0.32, 1)

    /// The fold on its own: the picture into the lid.
    static let fold = 0.42
    /// The keys go dark together, then the picture grows back.
    static let darkOut = 0.13
    static let unfoldDelay = 0.09
    static let unfold = 0.28
    /// Each row lighting, the next one `rowStagger` behind.
    static let lightIn = 0.24
    static let rowStagger = 0.022
    /// The earliest the keys light, however small the picture: the lid is
    /// under way first.
    static let lightFloor = 0.35
    /// The hand let go part way: the rest, quickly, from where it is.
    static func finish(_ distance: Double) -> Double { min(max(0.12 + 0.3 * distance, 0.16), 0.32) }
    /// Opened from the Screen tab: the black behind is in by this far.
    static let backdropReach = 0.45
    /// Reduce Motion: a crossfade, nothing moves.
    static let fade = 0.2

    struct Curve: Equatable {
        let x1, y1, x2, y2: Double
        init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {
            (self.x1, self.y1, self.x2, self.y2) = (x1, y1, x2, y2)
        }

        func animation(_ duration: Double, delay: Double = 0) -> Animation {
            .timingCurve(x1, y1, x2, y2, duration: duration).delay(delay)
        }

        private func bez(_ t: Double, _ a: Double, _ b: Double) -> Double {
            let u = 1 - t
            return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t
        }

        /// Progress (0...1) at time fraction `x`, as the animation draws it.
        func value(at x: Double) -> Double {
            let x = min(max(x, 0), 1)
            // x(t) only grows: bisect for the t that gives x.
            var lo = 0.0, hi = 1.0
            for _ in 0..<40 {
                let mid = (lo + hi) / 2
                if bez(mid, x1, x2) < x { lo = mid } else { hi = mid }
            }
            return bez((lo + hi) / 2, y1, y2)
        }

        /// The time fraction at which the animation reaches `y`.
        func time(at y: Double) -> Double {
            let y = min(max(y, 0), 1)
            var lo = 0.0, hi = 1.0
            for _ in 0..<40 {
                let mid = (lo + hi) / 2
                if value(at: mid) < y { lo = mid } else { hi = mid }
            }
            return (lo + hi) / 2
        }
    }

    static func lerp(_ a: CGRect, _ b: CGRect, _ t: CGFloat) -> CGRect {
        CGRect(x: a.minX + (b.minX - a.minX) * t, y: a.minY + (b.minY - a.minY) * t,
               width: a.width + (b.width - a.width) * t, height: a.height + (b.height - a.height) * t)
    }
}

/// Draws the picture, laid out at `laid`, a fraction `progress` of the way
/// from `from` to `to`. Transform alone, worked out afresh on every frame
/// of an animation: the live picture is laid out once and never rebuilt.
private struct ScreenLaptopLid: ViewModifier, Animatable {
    var progress: Double
    /// The screen's frame, and the picture in it, as laid out.
    let size: CGSize
    let laid: CGRect
    let from: CGRect
    let to: CGRect

    nonisolated var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        let drawn = ScreenLaptopMotion.lerp(from, to, progress)
        let scale = laid.width > 0 ? drawn.width / laid.width : 1
        return content
            .scaleEffect(scale, anchor: UnitPoint(x: size.width > 0 ? laid.midX / size.width : 0.5,
                                                  y: size.height > 0 ? laid.midY / size.height : 0.5))
            .offset(x: drawn.midX - laid.midX, y: drawn.midY - laid.midY)
    }
}

/// What fades with the fold: opaque from `reach` on (0: always).
struct ScreenLaptopReach: ViewModifier, Animatable {
    var progress: Double
    let reach: Double

    nonisolated var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        content.opacity(reach > 0 ? min(max(progress / reach, 0), 1) : 1)
    }
}

/// Where the picture is, the layout reports up: on the whole room now
/// (global), and how far into the fold it has cleared the keys.
struct ScreenLaptopRooms: Equatable {
    var full: CGRect = .zero
    var clearAt: Double = 0.5
}

// MARK: - Layout

/// The laptop: `screen` (the picture, or what stands in for it) above the
/// hinge, the keyboard and trackpad below. Unfolded, `screen` has the whole
/// room. The screen keeps its place in the tree either way, so the live
/// picture in it is never rebuilt (a rebuilt video view shows black).
/// The band across the lid's top edge that holds the page's bar, folded.
enum ScreenLidBand {
    /// The least band: a 30-point button and 7 above and below. Content
    /// that needs more (a larger text size) widens it, so the picture
    /// loses only what the bar takes.
    static let least: CGFloat = 44
    static let margin: CGFloat = 6
    static func height(content: CGFloat) -> CGFloat {
        max(least, (content + 2 * margin).rounded(.up))
    }
    /// The bar's ends from the lid's sides, clear of the screen's rounded
    /// corners (the band is the screen's top edge).
    static let edge: CGFloat = 20
    /// Kept clear at the lid's top-right corner when the lid reaches the
    /// window's edge: on a Duo the status (clock, Wi-Fi) is a pill there,
    /// 74 wide, while the simulator gives it a column as a safe-area inset
    /// (and the lid stops short of it).
    static let statusCorner: CGFloat = 84
}

/// `bar` is the page's bar on the laptop: a band across the lid's top edge,
/// in the black above the picture (the status bar's row), the picture
/// aspect-fit below it down to the hinge; the deck keeps only the keys and
/// the trackpad (photo, a Duo half folded, 2026-11-30 15:25).
struct ScreenLaptopLayout<Screen: View, Bar: View>: View {
    let live: ScreenLiveModel
    /// Laid out as the laptop, the screen in the top half: only once the
    /// fold is at rest there. On the way, the screen keeps the whole room
    /// and is drawn smaller, so it is never drawn larger than laid out.
    let folded: Bool
    /// How far into the lid the picture is drawn: 0 its room (or `origin`),
    /// 1 the top half.
    let progress: Double
    /// Where the picture starts (global), when not where its room puts it:
    /// the Screen tab's, or where it was as the fold began.
    let origin: CGRect?
    /// The keys are there (dark or lit): from the fold's start to its end.
    let deckShown: Bool
    /// Build the keys ahead, unseen (a hinge that may fold): put up only
    /// as the fold starts, they would cost the hand its first frames.
    var deckReady = false
    let lit: Bool
    /// The picture's zoom (it widens the box the picture shows through);
    /// the deck's zoom pad and trackpad pinch change it.
    @Binding var zoom: PageZoom
    /// Unfolded, the picture's room is the whole page under the top bar,
    /// edge to edge: the keys bar floats over its bottom as glass, and the
    /// picture keeps above where the bar rests (`restBottom`).
    var fills = false
    /// Where a bar floating over the bottom starts (global), as ScreenStage
    /// takes it.
    var underTop: CGFloat? = nil
    /// Where the picture's room ends with the keyboard down (global), as
    /// ScreenStage takes it.
    var restBottom: CGFloat? = nil
    /// The page's bar is in the lid's top band (`bar`), folded.
    var barInLid = false
    var onRooms: (ScreenLaptopRooms) -> Void = { _ in }
    /// The deck's settings menu: back to the page's own layout, or close it.
    var onLeave: () -> Void = {}
    var onClose: () -> Void = {}
    @ViewBuilder let screen: () -> Screen
    @ViewBuilder let bar: () -> Bar

    /// Holds the phone's keyboard claim, so no bar under this page raises
    /// the software keyboard over these keys.
    @State private var owner = UUID()
    /// The home indicator's inset as it was while folded: the bar coming
    /// back on unfolding must not resize the keys.
    @State private var deckInset: CGFloat = 0
    /// The room the stage lays its picture out in, kept as ScreenStage
    /// keeps it: a keyboard bar taking the bottom doesn't move the picture.
    @State private var steady: CGSize = .zero
    /// The bottom of the page's safe area (global): above the keyboard
    /// bar, and above the keyboard when it is up.
    @State private var visibleBottom: CGFloat?
    /// The lid bar's own height, its buttons and status, without the band's
    /// margins.
    @State private var barContent: CGFloat = 30
    /// The window's right edge (global): a lid that reaches it has the
    /// Duo's status pill over its top-right corner.
    @State private var windowMaxX: CGFloat = 0
    /// The height of a status bar spanning the window's whole top (an
    /// iPhone's), else 0.
    @State private var windowTop: CGFloat = 0

    var body: some View {
        GeometryReader { g in
            // Read the proxy here, in the body, never in an action closure:
            // an onChange that runs as the page turns (or under a sheet)
            // finds the proxy's graph gone and SwiftUI faults on it
            // (Discord: jym, Control sideways).
            let global = g.frame(in: .global)
            let size = g.size
            let insets = g.safeAreaInsets
            let split = ScreenLaptopSplit.make(height: g.size.height,
                                               divisions: ScreenLaptopPosture.divisions(in: g),
                                               middle: global.maxY / 2 - global.minY)
            // Filling, the reader already stops at the keyboard when it is
            // up (only the container's safe area is ignored).
            let fullRoom = CGSize(width: g.size.width, height: fills && !folded ? g.size.height : Self.fullRoomHeight(
                size: g.size.height, bottomInset: g.safeAreaInsets.bottom, top: global.minY, visibleBottom: visibleBottom))
            // The lid and the keys under it, as the page's picture area
            // has them (the lid from the top bar's bottom edge).
            // A status bar across the whole top (an iPhone's) keeps its row:
            // the band starts under it. A status that only takes a corner
            // (the Duo's pill) or a column leaves the top edge to the band,
            // and a lid reaching the window's right edge keeps the corner clear.
            let barTop = folded && barInLid ? max(0, windowTop - global.minY) : 0
            let corner = barTop == 0 && windowMaxX > 0 && windowMaxX - global.maxX < 1 ? ScreenLidBand.statusCorner : 0
            let band = folded && barInLid ? barTop + ScreenLidBand.height(content: barContent) : 0
            let area = ScreenPictureArea.lid(page: g.size, split: split, top: band)
            let lidRoom = area.picture.size
            let deck = area.below ?? .zero
            let room = folded ? lidRoom : fullRoom
            let follows = folded || deckShown
            let stageSteady = follows || steady.width != room.width || room.height > steady.height ? room : steady
            let rest = follows ? nil : restBottom
            let open = ScreenStage.rested(ScreenStage.open(room, maxY: global.minY + room.height, underTop: folded ? nil : underTop),
                                          top: global.minY, restBottom: rest)
            let laid = Self.picture(aspect, room: open, steady: ScreenStage.rested(stageSteady, top: global.minY, restBottom: rest),
                                    zoom: zoom.scale, width: room.width)
            let full = folded ? Self.picture(aspect, room: fullRoom, steady: fullRoom, zoom: zoom.scale) : laid
            let lid = Self.picture(aspect, room: lidRoom, steady: lidRoom, zoom: zoom.scale).offsetBy(dx: 0, dy: area.picture.minY)
            let lidFit = ScreenStage.layout(aspect, room: lidRoom, steady: lidRoom, scale: 1).fit
            let from = origin.map { $0.offsetBy(dx: -global.minX, dy: -global.minY) } ?? full
            let metrics = ScreenLaptopMetrics(size: deck.size)
            let keysTop = deck.minY + metrics.top + (metrics.strip > 0 ? metrics.strip + metrics.gap : 0)
            let deckBottom = folded ? g.safeAreaInsets.bottom : deckInset
            let clear = from.maxY <= keysTop || from.maxY <= lid.maxY
                ? 0 : (from.maxY - keysTop) / (from.maxY - lid.maxY)
            let rooms = ScreenLaptopRooms(full: full.offsetBy(dx: global.minX, dy: global.minY),
                                          clearAt: min(max(Double(clear), ScreenLaptopMotion.lightFloor), 0.9))
            ZStack(alignment: .top) {
                #if DEBUG
                // The lid the picture fills, top bar to hinge, for a UI test
                // to measure it against (the stage inside is moved there).
                // The element is the lid's size: one the page's size lay
                // over the keys and took XCUITest's taps on them.
                if folded {
                    Color.black.opacity(0.01)
                        .frame(width: area.picture.width, height: area.picture.height)
                        .accessibilityElement()
                        .accessibilityLabel(Text(verbatim: "room"))
                        .accessibilityIdentifier("screen.room")
                        .allowsHitTesting(false)
                        .offset(x: area.picture.minX, y: area.picture.minY)
                        .frame(width: g.size.width, height: g.size.height, alignment: .topLeading)
                        .allowsHitTesting(false)
                }
                #endif
                if deckShown || deckReady {
                    ScreenLaptopDeck(live: live, picture: lidFit, bottomInset: deckBottom,
                                     lit: lit && deckShown, zoom: $zoom, lidRoom: lidRoom, aspect: aspect,
                                     onLeave: onLeave, onClose: onClose)
                        .frame(width: deck.width, height: deck.height)
                        .offset(x: deck.minX, y: deck.minY)
                        .opacity(deckShown ? 1 : 0)
                        .accessibilityHidden(!deckShown)
                }
                // Not clipped: on the way the picture is drawn outside its
                // room (the Screen tab's place).
                screen()
                    .frame(width: g.size.width, height: room.height)
                    .modifier(ScreenLaptopLid(progress: progress, size: CGSize(width: g.size.width, height: room.height), laid: laid, from: from, to: lid))
                // Over the screen, as the top bar is: whatever the picture
                // draws past its room on the way stays under the bar.
                if barInLid {
                    bar()
                        .fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { barContent = $0 }
                        .padding(.leading, ScreenLidBand.edge)
                        .padding(.trailing, ScreenLidBand.edge + corner)
                        .frame(width: g.size.width, height: max(band - barTop, ScreenLidBand.least))
                        .contentShape(Rectangle())
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("screen.topBar")
                        .padding(.top, barTop)
                }
            }
            .frame(width: g.size.width, height: g.size.height, alignment: .top)
            .onChange(of: room, initial: true) { _, now in
                if follows || steady.width != now.width || now.height > steady.height { steady = now }
                if folded { Log.view.info("screen picture area: lid \(ScreenFullView.text(area.picture)) keys \(ScreenFullView.text(deck)) in \(VideoLog.text(size))") }
                Log.view.info("screen full room: \(VideoLog.text(now)) in \(VideoLog.text(size)) at y \(String(format: "%.1f", global.minY)) visible to \(visibleBottom.map { String(format: "%.1f", $0) } ?? "-") insets top \(String(format: "%.1f", insets.top)) bottom \(String(format: "%.1f", insets.bottom))\(folded ? " folded" : "")")
            }
            .onChange(of: rooms, initial: true) { _, now in onRooms(now) }
            .onChange(of: band, initial: true) { _, now in
                if now > 0 { Log.view.info("screen lid bar: band \(String(format: "%.0f", now)) corner \(String(format: "%.0f", corner)) lid \(ScreenFullView.text(area.picture)) window right \(String(format: "%.0f", windowMaxX)) status top \(String(format: "%.0f", windowTop)) insets top \(String(format: "%.1f", insets.top)) trailing \(String(format: "%.1f", insets.trailing))") }
            }
            .onChange(of: insets.bottom, initial: true) { _, inset in if folded { deckInset = inset } }
            .onChange(of: deckShown, initial: true) { [bottom = insets.bottom] _, now in if now { deckInset = bottom } }
        }
        // The deck reaches the bottom edge and keeps its keys clear of the
        // home indicator itself; the screen's middle is the window's. The
        // top is the top bar's (the page puts this under it), so there is
        // no safe area left there to ignore.
        .ignoresSafeArea(.container, edges: fills && !folded ? .all : [.top, .bottom])
        // Where the page's safe area ends: above the keyboard bar and the
        // keyboard, whatever the reader above makes of them.
        .background {
            Color.clear
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { visibleBottom = $0 }
        }
        .background {
            // The window's own width, from UIKit: a view stretched past the
            // safe area stops at the page's edge, short of the simulator's
            // status column, and read as reaching the window.
            Color.clear
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _ in
                    let window = ScreenFullView.keyWindow
                    windowMaxX = window?.bounds.width ?? 0
                    let status = window?.windowScene?.statusBarManager?.statusBarFrame ?? .zero
                    windowTop = status.width >= windowMaxX - 1 && windowMaxX > 0 && status.minY < 1 && status.height >= 20 ? status.maxY : 0
                }
        }
        .onChange(of: folded, initial: true) { _, now in
            if now {
                live.claimKeyboard(owner)
                live.keyboardShown = false
            } else {
                live.releaseKeyboard(owner)
            }
        }
        .onDisappear { live.releaseKeyboard(owner) }
    }

    private var aspect: CGFloat { ScreenStage.aspect(of: live) }

    /// How tall the picture's room is, unfolded: the reader's height less
    /// its bottom inset, and never less than the page's safe area reaches.
    /// With the keyboard up, the reader (out of the keyboard's way) already
    /// stops at the keyboard, yet its bottom inset still counts the
    /// keyboard, so it came off twice: an iPad keyboard 518 tall over a
    /// reader 432 tall left the picture a room 0 tall, and the page went
    /// black above the keys until the keyboard went down (Discord: Crispin,
    /// iPad, full screen).
    nonisolated static func fullRoomHeight(size: CGFloat, bottomInset: CGFloat, top: CGFloat,
                                           visibleBottom: CGFloat?) -> CGFloat {
        let own = max(0, size - bottomInset)
        guard let visibleBottom else { return own }
        return min(size, max(own, visibleBottom - top))
    }

    /// The picture in a room the stage fills, as the stage lays it out
    /// (`steady` its kept room): in the room's space.
    static func picture(_ aspect: CGFloat, room: CGSize, steady: CGSize, zoom: CGFloat, width: CGFloat? = nil) -> CGRect {
        let l = ScreenStage.layout(aspect, room: room, steady: steady, scale: zoom)
        let v = l.viewport
        return CGRect(x: ((width ?? room.width) - v.width) / 2, y: l.top, width: v.width, height: v.height)
    }
}

/// One row of the deck lighting up (strong ease-out from a touch smaller,
/// `order` rows behind the first) or going dark (all together, quicker).
/// With Reduce Motion it only fades.
struct ScreenLaptopBacklight: ViewModifier {
    let lit: Bool
    let order: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        typealias M = ScreenLaptopMotion
        let animation: Animation = reduceMotion
            ? M.enter.animation(M.fade)
            : lit ? M.enter.animation(M.lightIn, delay: Double(order) * M.rowStagger) : M.enter.animation(M.darkOut)
        return content
            .opacity(lit ? 1 : 0)
            .scaleEffect(lit || reduceMotion ? 1 : 0.96)
            .animation(animation, value: lit)
    }
}

// MARK: - Trackpad

/// The palm rest's trackpad: the picture's mouse mode, on its own strip.
/// One finger moves the pointer, a tap clicks, two fingers tap a
/// right-click and slide to scroll, hold then slide drags.
struct ScreenLaptopTrackpad: View {
    let live: ScreenLiveModel
    /// The picture as laid out above at 1×: the pad moves the pointer as
    /// far as the same stroke on the picture would.
    let picture: CGSize
    /// The lid's zoom: a pinch on the pad zooms the picture.
    var zoom: Binding<PageZoom> = .constant(PageZoom())
    /// What the pad does, faintly, in its middle.
    var hint: String?
    /// Two fingers sliding, in place of a scroll (the zoom pad).
    var onScroll: ((CGVector) -> Void)?
    /// Back to 1×, offered while zoomed in.
    var onReset: (() -> Void)?

    var body: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(Theme.Deck.pad)
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Theme.Deck.padEdge, lineWidth: 1)
            }
            .overlay {
                if let hint {
                    Text(hint)
                        .font(.footnote)
                        .foregroundStyle(Theme.Deck.hint)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                        .allowsHitTesting(false)
                }
            }
            .overlay {
                GeometryReader { g in
                    PageTouchSurface(size: picture, pageSize: live.displaySize, zoom: zoom,
                                     viewport: g.size, longPress: true, pointer: { live.cursor }, anchorDrag: true) { event in
                        if case .scroll(_, let by) = event, let onScroll {
                            onScroll(by)
                        } else {
                            Self.handle(event, live: live)
                        }
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if let onReset {
                    Button(action: onReset) {
                        Text(verbatim: "1×")
                            .font(.footnote.weight(.semibold).monospacedDigit())
                            .foregroundStyle(Theme.Deck.legend)
                            .padding(.horizontal, 12)
                            .frame(height: 28)
                            .background(Theme.Deck.control, in: Capsule())
                    }
                    .buttonStyle(.pressable)
                    .padding(.bottom, 10)
                    .accessibilityLabel("Actual Size")
                    .accessibilityIdentifier("laptop.zoomReset")
                }
            }
            .overlay(alignment: .trailing) {
                if picture.width > 0, onScroll == nil {
                    ScreenScrollStrip(live: live, k: live.displaySize.width / picture.width)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Trackpad")
            .accessibilityIdentifier("screen.trackpad")
    }

    @MainActor static func handle(_ event: PageTouchSurface.Event, live: ScreenLiveModel) {
        switch event {
        case .tap(let p):
            Haptics.impact(.light)
            live.click(at: p)
        case .longPress(let p):
            live.rightClick(at: p)
        case .secondaryTap(let p):
            Haptics.impact(.medium)
            live.rightClick(at: p)
        case .scroll(let at, let by):
            live.scroll(at: at, by: by)
        case .move(let p):
            live.move(to: p)
        case .holdArmed:
            Haptics.impact(.medium)
        case .press(let p):
            live.pointerDown(at: p)
        case .release(let p):
            live.pointerUp(at: p)
        case .selectStart(let p):
            live.pointerDown(at: p, fresh: true)
        }
    }
}
