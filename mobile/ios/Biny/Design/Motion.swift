// Motion and chrome primitives. Springs are critically damped by default
// (nothing overshoots unless the user flung it), every control answers on
// touch-down, and floating chrome is Liquid Glass on iOS 26 with a
// material fallback on 17 — always one translucent layer, never two.

import SwiftUI

enum Motion {
    /// Instant touch-down feedback on buttons and pressable chrome.
    static let press = Animation.spring(response: 0.18, dampingFraction: 0.92)
    /// Interactive hand-off spring after a finger drag or flick.
    static let interactive = Animation.interactiveSpring(response: 0.24, dampingFraction: 0.86, blendDuration: 0.08)
    /// Default for state changes: settles fast, no overshoot.
    static let snappy = Animation.spring(response: 0.28, dampingFraction: 1.0)
    /// Layout/size changes that should feel weighty but still not bounce.
    static let settle = Animation.spring(response: 0.36, dampingFraction: 1.0)
    /// Only after a flick or drag hand-off, where momentum is expected.
    static let bouncy = Animation.spring(response: 0.4, dampingFraction: 0.8)
    /// Small stateful confirmations (copy checkmarks, icon morphs), synced with desktop mcSpringPop.
    static let pop = Animation.spring(response: 0.30, dampingFraction: 0.86)
    /// Front-loaded ease-out matching cubic-bezier(0.23, 1, 0.32, 1).
    static let enter = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.18)

    /// Restrained desaturated sage matching desktop msgGreen (#62846d / #8db19a).
    static func copiedTint(_ scheme: ColorScheme) -> Color {
        scheme == .dark
            ? Color(red: 0x8d / 255.0, green: 0xb1 / 255.0, blue: 0x9a / 255.0)
            : Color(red: 0x62 / 255.0, green: 0x84 / 255.0, blue: 0x6d / 255.0)
    }

    static let sweepCascade = 0.34
    static let sweepLineFade = 0.11
    static let sweepHold = 0.20
    static let sweepOut = 0.42
    static let sweepTotal = sweepCascade + sweepHold + sweepOut
    static let sweepReduceTotal = 0.32
    static let sweepMaxBands = 48

    /// Normalized opacity [0, 1] for horizontal line band `index` of `count`
    /// at `elapsed` seconds after copying, matching desktop mcCopySweepAlpha.
    static func copySweepAlpha(elapsed: TimeInterval, index: Int, count: Int, reduce: Bool) -> Double {
        guard elapsed >= 0, count > 0 else { return 0 }
        let easeOut: (Double) -> Double = { t in
            let u = 1 - min(max(t, 0), 1)
            return 1 - u * u * u
        }
        if reduce {
            guard elapsed < sweepReduceTotal else { return 0 }
            return 0.55 * (1 - easeOut(elapsed / sweepReduceTotal))
        }
        guard elapsed < sweepTotal else { return 0 }
        let inWindow = sweepCascade - sweepLineFade
        let start = count > 1 ? inWindow * Double(index) / Double(count - 1) : 0
        guard elapsed > start else { return 0 }
        let fadeIn = elapsed < start + sweepLineFade ? easeOut((elapsed - start) / sweepLineFade) : 1
        let fadeStart = sweepCascade + sweepHold
        if elapsed <= fadeStart { return fadeIn }
        return fadeIn * (1 - easeOut((elapsed - fadeStart) / sweepOut))
    }
}

/// Touch-down feedback for any tappable surface: a small scale + dim that
/// starts the instant the finger lands and releases symmetrically.
struct PressableStyle: ButtonStyle {
    var scale: CGFloat = 0.96
    var dim: Double = 0.85
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? scale : 1)
            .opacity(configuration.isPressed ? dim : 1)
            .animation(reduceMotion ? .easeOut(duration: 0.12) : Motion.press, value: configuration.isPressed)
    }
}

/// A soft, jelly-like press for cards: the card squashes a little
/// wider than tall on touch-down and wobbles back on release.
struct JellyStyle: ButtonStyle {
    /// Visual effects off (or Reduce Motion): no wobble.
    @PlainEffects private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed && !reduceMotion
        configuration.label
            .scaleEffect(x: pressed ? 0.97 : 1, y: pressed ? 0.93 : 1, anchor: .bottom)
            .animation(
                pressed ? .spring(response: 0.18, dampingFraction: 0.7) : .spring(response: 0.45, dampingFraction: 0.45),
                value: configuration.isPressed
            )
    }
}

extension ButtonStyle where Self == JellyStyle {
    static var jelly: JellyStyle { JellyStyle() }
}

extension ButtonStyle where Self == PressableStyle {
    static var pressable: PressableStyle { PressableStyle() }
    /// For rows and cells: no scale, just a quiet dim.
    static var pressableRow: PressableStyle { PressableStyle(scale: 1, dim: 0.7) }
}

/// Floating chrome that content scrolls under. Glass on iOS 26, a single
/// material layer before that.
struct FloatingChrome<S: Shape>: ViewModifier {
    let shape: S
    var tint: Color? = nil
    /// Glass that swells and lights under the finger. It tracks the touch
    /// itself: what it covers acts by a tap gesture with no press of its own
    /// (TitleCapsule), never as a Button's label, inside which the glass
    /// swells late. Small buttons use `glassButton` instead.
    var interactive = true
    var enabled = true
    /// The clear glass: what is under it stays readable (a bar over a
    /// picture), the thin material before glass.
    var clear = false
    /// Visual effects off (or Reduce Motion): the same glass, still under
    /// the finger. Its swell and wobble made some dizzy (X: @jiejiejohnny).
    @PlainEffects private var plain

    // Concrete return type on purpose: an opaque `some View` whose underlying
    // type depends on `#available` crashes in swift_getOpaqueTypeMetadata on
    // the iOS 26.0 runtime when built with a newer SDK. Even behind AnyView,
    // 26.0 still faults resolving glassEffect's own result type, so glass
    // starts at 26.1 and 26.0 keeps the material.
    func body(content: Content) -> AnyView {
        if !enabled { return AnyView(content) }
        if #available(iOS 26.1, *) {
            var glass: Glass = clear ? .clear : .regular
            if let tint { glass = glass.tint(tint) }
            if interactive, !plain { glass = glass.interactive() }
            return AnyView(content.glassEffect(glass, in: shape))
        }
        if clear {
            return AnyView(content.background(.ultraThinMaterial, in: shape))
        }
        if let tint {
            return AnyView(content.background(tint, in: shape))
        }
        return AnyView(content.background(.regularMaterial, in: shape))
    }
}

extension View {
    func floatingChrome<S: Shape>(_ shape: S, tint: Color? = nil, interactive: Bool = true, clear: Bool = false,
                                  when enabled: Bool = true) -> some View {
        modifier(FloatingChrome(shape: shape, tint: tint, interactive: interactive, enabled: enabled, clear: clear))
    }

    /// A Liquid Glass button: the system glass style, so the glass's press
    /// and the button's tap are one control and every tap that presses
    /// also acts. A tint fills the glass (prominent); none leaves it clear.
    /// The style pads the label by `GlassButton.inset` on each side
    /// (circles; a capsule adds `GlassButton.capsuleInset` across), so a
    /// 36pt circle takes a 26pt label. Before iOS 26.1 it is `.pressable`
    /// over the same material `floatingChrome` uses.
    func glassButton(_ shape: GlassButton.Shape, tint: Color? = nil) -> some View {
        modifier(GlassButtonLook(shape: shape, tint: tint))
    }

    /// No edge effect: a strip that scrolls sideways inside a page would
    /// otherwise draw its own frosted band behind what it holds.
    @ViewBuilder
    func noScrollEdges() -> some View {
        if #available(iOS 26, *) {
            self.scrollEdgeEffectHidden(true, for: .all)
        } else {
            self
        }
    }

    /// A band pinned over the top of a scroll view. On iOS 26 it is a bar:
    /// the scroll edge effect runs under it the way it does under the
    /// toolbar, so rows blur out behind it instead of showing through.
    /// (AnyView and 26.1 for the reason FloatingChrome gives.)
    func topBand<Band: View>(@ViewBuilder _ band: () -> Band) -> AnyView {
        if #available(iOS 26.1, *) {
            return AnyView(safeAreaBar(edge: .top, spacing: 0, content: band))
        }
        return AnyView(safeAreaInset(edge: .top, spacing: 0, content: band))
    }

    /// The composer pinned under a scroll view: rows fade out as they pass
    /// behind it, the way they do under the top bar, rather than showing
    /// through the glass and crowding what is being typed or dictated.
    /// With `page`, the colour the scroll view sits on, the fade is the
    /// top's own on iOS 26.1+: the system's scroll edge effect under a
    /// bar, so both ends come from one renderer (a gradient painted in the
    /// page colour only ever read as a flat wash next to the top's blur).
    /// Before 26.1 the rows fade into the page, over a short run. Without
    /// `page`, glass that thickens downward (`BottomGlassFade`), drawn by
    /// us on 26.1+ too. (The chat's list hides the 26.1+ edge effect at its
    /// bottom: the composer sits on the rows.)
    func bottomBand<Band: View>(page: Color? = nil, @ViewBuilder _ band: () -> Band) -> some View {
        modifier(BottomBand(page: page, band: band()))
    }

    /// Soft scroll-edge fade under floating chrome instead of a hard line.
    @ViewBuilder
    func softScrollEdges() -> some View {
        if #available(iOS 26, *) {
            self.scrollEdgeEffectStyle(.soft, for: .all)
        } else {
            self
        }
    }

    /// Reports whether the content has scrolled up past `distance` from its
    /// top. Nothing before iOS 18, which cannot tell.
    @ViewBuilder
    func onScrolledPast(_ distance: CGFloat, _ action: @escaping (Bool) -> Void) -> some View {
        if #available(iOS 18, *) {
            self.onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > distance } action: { _, past in action(past) }
        } else {
            self
        }
    }

    /// Reports whether the scroll view is moving (finger, fling or a
    /// programmatic scroll). Nothing before iOS 18, which cannot tell.
    @ViewBuilder
    func onScrollMovement(_ action: @escaping (Bool) -> Void) -> some View {
        if #available(iOS 18, *) {
            self.onScrollPhaseChange { _, phase in action(phase != .idle) }
        } else {
            self
        }
    }

    /// Reports a finger, trackpad or mouse wheel taking hold of the scroll
    /// view (true) and the scroll coming to rest after it (false). Nothing
    /// before iOS 18.
    @ViewBuilder
    func onScrollDrag(_ action: @escaping (Bool) -> Void) -> some View {
        if #available(iOS 18, *) {
            self.onScrollPhaseChange { old, new in
                if let held = ScrollDragPhase.transition(old: old, new: new) {
                    action(held)
                }
            }
        } else {
            self
        }
    }

    /// A conversation opens at its end; a short one starts at the top, as a
    /// page does, rather than sitting on the composer under an empty screen.
    /// When rows grow it keeps the end in place only while following, so
    /// a reader scrolled up stays on what they are reading.
    @ViewBuilder
    func chatScrollAnchor(following: Bool) -> some View {
        if #available(iOS 18, *) {
            self.defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.top, for: .alignment)
                .defaultScrollAnchor(following ? .bottom : .top, for: .sizeChanges)
        } else {
            self.defaultScrollAnchor(.bottom)
        }
    }

    /// A terminal's screen: it opens at its last line and keeps it in view
    /// as lines come, but a screen shorter than the page (a new shell's one
    /// prompt) starts at the top, as in a terminal, not at the foot under an
    /// empty page (Discord: XYenon).
    @ViewBuilder
    func terminalScrollAnchor() -> some View {
        if #available(iOS 18, *) {
            self.defaultScrollAnchor(.bottomLeading, for: .initialOffset)
                .defaultScrollAnchor(.topLeading, for: .alignment)
                .defaultScrollAnchor(.bottomLeading, for: .sizeChanges)
        } else {
            self.defaultScrollAnchor(.bottomLeading)
        }
    }

    /// Calls `action` when the scroll view rests past the end of its
    /// content: rows that shrank, or a shorter session, leave the offset
    /// where nothing is drawn, and the page reads blank until scrolled.
    @ViewBuilder
    func onRestPastEnd(_ action: @escaping () -> Void) -> some View {
        if #available(iOS 18, *) {
            self.modifier(PastEndWatch(action: action))
        } else {
            self
        }
    }
}

/// Maps `ScrollPhase` transitions to user-scroll start (`true`) and rest
/// (`false`). Touch drags and trackpad swipes enter `.interacting`; on iPadOS
/// a discrete mouse scroll wheel can enter `.decelerating` directly from
/// `.idle` or `.tracking`, so that transition also counts as user scrolling.
@available(iOS 18, *)
enum ScrollDragPhase {
    static func transition(old: ScrollPhase, new: ScrollPhase) -> Bool? {
        if new == .interacting { return true }
        if new == .decelerating, old != .interacting, old != .animating { return true }
        if new == .idle, old == .interacting || old == .decelerating { return false }
        return nil
    }
}

@available(iOS 18, *)
extension ScrollGeometry {
    /// The offset at which the content's end sits on the bottom inset.
    /// `containerSize` is the frame less the content insets (a safe-area
    /// bar, the header), so it can't stand in for the viewport here: the
    /// end it gave was both insets lower than the real one, and a page
    /// resting at its end still read as above it (the agent chat's ↓
    /// that never went). `visibleRect` runs from the offset to the
    /// frame's bottom edge, so its far edge gives the whole frame.
    var endOffsetY: CGFloat {
        let viewport = visibleRect.maxY - contentOffset.y
        return max(contentSize.height + contentInsets.bottom - viewport, -contentInsets.top)
    }
}

@available(iOS 18, *)
private struct PastEndWatch: ViewModifier {
    let action: () -> Void
    @State private var past = false
    @State private var idle = true

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y > g.endOffsetY + 1
            } action: { _, now in
                past = now
                // Never scroll from inside this callback: it runs in the
                // layout pass, and on iOS 27.0 a scrollTo there re-enters
                // that pass for good (the launch hang of 6ecd05be). The next
                // main-actor turn is after the commit.
                if now && idle {
                    Task { @MainActor in if past && idle { action() } }
                }
            }
            // A pull past the end while dragging is the reader's bounce.
            .onScrollPhaseChange { _, phase in
                idle = phase == .idle
                if idle && past { Task { @MainActor in if past && idle { action() } } }
            }
    }
}

enum GlassButton {
    enum Shape { case circle, capsule }
    /// What the system glass style adds around a small circle's label.
    static let inset: CGFloat = 5
    /// What it adds across and down a regular capsule's label.
    static let capsuleInset: CGFloat = 12
    static let capsuleVertical: CGFloat = 7
}

/// `glassButton`'s style. With Visual effects off (or Reduce Motion) the
/// system glass style's press, which swells and bounces the glass, gives
/// way to the same glass held still (`StillGlassStyle`).
private struct GlassButtonLook: ViewModifier {
    let shape: GlassButton.Shape
    let tint: Color?
    @PlainEffects private var plain

    func body(content: Content) -> AnyView {
        let pad = shape == .circle ? EdgeInsets(top: GlassButton.inset, leading: GlassButton.inset, bottom: GlassButton.inset, trailing: GlassButton.inset)
            : EdgeInsets(top: GlassButton.capsuleVertical, leading: GlassButton.capsuleInset, bottom: GlassButton.capsuleVertical, trailing: GlassButton.capsuleInset)
        if #available(iOS 26.1, *) {
            if plain {
                return AnyView(content.buttonStyle(StillGlassStyle(shape: shape, tint: tint, pad: pad)))
            }
            let border: ButtonBorderShape = shape == .circle ? .circle : .capsule
            let size: ControlSize = shape == .circle ? .small : .regular
            if let tint {
                return AnyView(content.buttonStyle(.glassProminent).buttonBorderShape(border).controlSize(size).tint(tint))
            }
            return AnyView(content.buttonStyle(.glass).buttonBorderShape(border).controlSize(size))
        }
        return AnyView(content.buttonStyle(GlassFallbackStyle(shape: shape, tint: tint, pad: pad)))
    }
}

/// `glassButton` with Visual effects off: the label padded as the glass
/// style pads it, on glass that is not interactive (a tint fills it, as
/// the prominent style's does). A press only dims it.
@available(iOS 26.1, *)
private struct StillGlassStyle: ButtonStyle {
    let shape: GlassButton.Shape
    let tint: Color?
    let pad: EdgeInsets
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> AnyView {
        var glass = Glass.regular
        if let tint { glass = glass.tint(tint.opacity(isEnabled ? 1 : 0.4)) }
        let label = configuration.label.padding(pad).opacity(configuration.isPressed ? 0.6 : 1)
        if shape == .circle {
            return AnyView(label.glassEffect(glass, in: Circle()).contentShape(Circle()))
        }
        return AnyView(label.glassEffect(glass, in: Capsule()).contentShape(Capsule()))
    }
}

/// `glassButton` before iOS 26.1: the label padded as the glass style
/// pads it, on material (or the tint), pressed like `.pressable`.
private struct GlassFallbackStyle: ButtonStyle {
    let shape: GlassButton.Shape
    let tint: Color?
    let pad: EdgeInsets
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let label = configuration.label.padding(pad)
        Group {
            if shape == .circle {
                label.background { fill(Circle()) }.contentShape(Circle())
            } else {
                label.background { fill(Capsule()) }.contentShape(Capsule())
            }
        }
        .modifier(PressLook(pressed: configuration.isPressed))
    }

    @ViewBuilder
    private func fill<S: SwiftUI.Shape>(_ s: S) -> some View {
        if let tint { s.fill(tint.opacity(isEnabled ? 1 : 0.4)) } else { s.fill(.regularMaterial) }
    }
}

private struct PressLook: ViewModifier {
    let pressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content
            .scaleEffect(pressed && !reduceMotion ? 0.96 : 1)
            .opacity(pressed ? 0.85 : 1)
            .animation(reduceMotion ? .easeOut(duration: 0.12) : Motion.press, value: pressed)
    }
}

/// `bottomBand`. The edge effect is drawn under a bar and shaped by what
/// the bar holds (an empty or clear bar gets none), so the band itself
/// is the bar, as the header is at the top. Inside a bar the composer's
/// FocusState never turns true; it reads UIKit's editing instead (see
/// `FieldEditingProbe`).
private struct BottomBand<Band: View>: ViewModifier {
    let page: Color?
    let band: Band
    /// Visual effects off (or Reduce Motion): the page's own colour under
    /// the band instead of the blur, which the GPU redrew each time the
    /// rows behind it moved (a live terminal: all the time).
    @PlainEffects private var plain

    // AnyView and 26.1 for the reason FloatingChrome gives.
    func body(content: Content) -> AnyView {
        if #available(iOS 26.1, *) {
            if page != nil {
                return AnyView(content.safeAreaBar(edge: .bottom, spacing: 0) { band })
            }
            // Our own glass, not the system's edge effect (the chat's
            // list hides that), which lifted
            // the dark page to a flat grey under the composer.
            return AnyView(content.safeAreaBar(edge: .bottom, spacing: 0) {
                band.background(alignment: .top) {
                    if plain { BottomPageFade(page: BottomGlassFade.page) } else { BottomGlassFade() }
                }
            })
        }
        return AnyView(content.safeAreaInset(edge: .bottom, spacing: 0) {
            band.background(alignment: .top) {
                if let page { BottomPageFade(page: page) } else if plain { BottomPageFade(page: BottomGlassFade.page) } else { BottomGlassFade() }
            }
        })
    }
}

/// Behind a bottom band: the rows blur progressively, more the lower they
/// go (`ProgressiveBlur`, no tint of its own), and a light veil of the
/// page's colour eases in over them, so the band is the page's own glass:
/// see-through, frosted, never grey.
/// History, all on a device: a material lifted the dark page to grey; a
/// sheen read as a column of light; a page-colour veil near opaque hid
/// the rows; and a material faded to 60% left the rows sharp — a mask
/// crossfades a material, it doesn't thin its blur; then a weak blur
/// (9pt) under a flat veil smeared the rows into a sharp-plus-ghost
/// double image just above the bars; a strong blur (22pt) reached within
/// 80pt under a 0.42 veil cut a line in half where it met the band, and
/// 16pt under a 0.28 veil still read as a frosted white slab. Now it is
/// clear glass, as Liquid Glass is: a light 5pt blur over a long 140pt
/// ramp and no veil, so the rows show through, softened, all the way
/// down (2026-11-25). The blur starts at the band's top edge, never
/// above it: the message text above stays sharp.
private struct BottomGlassFade: View {
    static let page = Theme.Surface.background
    /// Past the band's bottom edge, a fixed overhang as well as
    /// `ignoresSafeArea`: on a device the safe area below the composer
    /// (the home indicator's strip) wasn't always given to the background,
    /// and the rows scrolled through that strip bare, under the glass.
    static let overhang: CGFloat = 60

    struct Look {
        /// Above the band: where the blur starts. 0: the scroll view's
        /// bottom inset ends at the band's top, so a transcript at rest sits
        /// wholly above it, and anything blurred above that edge is the
        /// last lines of the last message (28 blurred them on a device).
        var lead: CGFloat = 0
        /// From that start, the points it takes to reach full strength.
        var ramp: CGFloat = 140
        /// Full strength, in points.
        var radius: CGFloat = 5
        /// The page's colour over the band at its thickest.
        var veil: Double = 0
    }

    static let look: Look = {
        var look = Look()
        #if DEBUG
        // BINY_DEV_GLASS="radius,lead,ramp,veil" to compare looks.
        let parts = (ProcessInfo.processInfo.environment["BINY_DEV_GLASS"] ?? "")
            .split(separator: ",").compactMap { Double($0) }
        if parts.count == 4 {
            look = Look(lead: parts[1], ramp: parts[2], radius: parts[0], veil: parts[3])
        }
        #endif
        return look
    }()

    var body: some View {
        let look = Self.look
        ZStack {
            ProgressiveBlur(radius: look.radius, ramp: look.ramp)
            // The veil follows the blur's own ease, so where the rows are
            // only slightly soft they are only slightly dimmed: the sharp
            // ghost of a weak blur never stands out against the page.
            VStack(spacing: 0) {
                LinearGradient(stops: (0...8).map { i in
                    let t = Double(i) / 8
                    return .init(color: Self.page.opacity(look.veil * t * t * (3 - 2 * t)), location: t)
                }, startPoint: .top, endPoint: .bottom)
                .frame(height: look.ramp)
                Self.page.opacity(look.veil)
            }
        }
        .padding(.top, -look.lead)
        .padding(.bottom, -Self.overhang)
        // Sideways (a Duo's rail on the right, an iPhone's sensor
        // housing on either side) the window keeps horizontal insets:
        // stopping at them left a hard vertical seam against the bare
        // page beside it.
        .ignoresSafeArea(edges: [.bottom, .horizontal])
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Behind a bottom band before iOS 26.1, which has no edge effect: the
/// page itself where the band is, fading out above it.
private struct BottomPageFade: View {
    let page: Color
    /// How far above the band the fade starts, and how long it runs: fixed
    /// lengths, so a taller band (the hold-to-talk card) doesn't stretch it.
    static let lead: CGFloat = 8
    static let run: CGFloat = 40

    var body: some View {
        VStack(spacing: 0) {
            // Eased, not linear: a straight ramp shows a line where it starts.
            LinearGradient(stops: [
                .init(color: page.opacity(0), location: 0),
                .init(color: page.opacity(0.3), location: 0.3),
                .init(color: page.opacity(0.7), location: 0.6),
                .init(color: page.opacity(0.92), location: 0.82),
                .init(color: page, location: 1),
            ], startPoint: .top, endPoint: .bottom)
            .frame(height: Self.run)
            page
        }
        .padding(.top, -Self.lead)
        // Sideways (a Duo's rail on the right, an iPhone's sensor
        // housing on either side) the window keeps horizontal insets:
        // stopping at them left a hard vertical seam against the bare
        // page beside it.
        .ignoresSafeArea(edges: [.bottom, .horizontal])
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Flat monochrome top-to-bottom line cascade confirming a code block copy.
/// Driven only for `Motion.sweepTotal` after `triggeredAt` changes (zero idle
/// frames once finished) and never uses `PhaseAnimator`.
private struct CopySweepOverlay: ViewModifier {
    let triggeredAt: Date?
    var padY: CGFloat = 10
    var linePitch: CGFloat = 20

    @PlainEffects private var plain
    @Environment(\.colorScheme) private var scheme
    @State private var active = false

    func body(content: Content) -> some View {
        content
            .overlay {
                if active, let origin = triggeredAt {
                    TimelineView(.animation(paused: !active)) { ctx in
                        Canvas { g, size in
                            let elapsed = ctx.date.timeIntervalSince(origin)
                            let peak = scheme == .dark ? 0.125 : 0.105
                            if plain {
                                let a = Motion.copySweepAlpha(elapsed: elapsed, index: 0, count: 1, reduce: true)
                                if a > 0.004 {
                                    g.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color.primary.opacity(peak * a)))
                                }
                                return
                            }
                            let hasInset = size.height - 2 * padY >= 12
                            let usableH = hasInset ? size.height - 2 * padY : size.height
                            let top = hasInset ? padY : 0
                            let pitch = max(linePitch, 16)
                            let count = min(Motion.sweepMaxBands, max(1, Int(ceil(usableH / pitch))))
                            let bandH = usableH / CGFloat(count)
                            let padX = min(8, size.width * 0.04)
                            let w = size.width - 2 * padX
                            let gap: CGFloat = bandH > 6 ? 1 : 0
                            for i in 0..<count {
                                let a = Motion.copySweepAlpha(elapsed: elapsed, index: i, count: count, reduce: false)
                                if a <= 0.004 { continue }
                                let y = top + CGFloat(i) * bandH
                                let h = min(bandH - gap, top + usableH - y)
                                if h <= 0 { continue }
                                let rect = CGRect(x: padX, y: y, width: w, height: h)
                                g.fill(Path(roundedRect: rect, cornerRadius: 4, style: .continuous), with: .color(Color.primary.opacity(peak * a)))
                            }
                        }
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
            .task(id: triggeredAt) {
                guard let origin = triggeredAt else {
                    active = false
                    return
                }
                let limit = plain ? Motion.sweepReduceTotal : Motion.sweepTotal
                let remaining = limit - Date.now.timeIntervalSince(origin)
                guard remaining > 0 else {
                    active = false
                    return
                }
                active = true
                try? await Task.sleep(for: .seconds(remaining))
                if !Task.isCancelled { active = false }
            }
    }
}

extension View {
    func copySweep(triggeredAt: Date?, padY: CGFloat = 10, linePitch: CGFloat = 20) -> some View {
        modifier(CopySweepOverlay(triggeredAt: triggeredAt, padY: padY, linePitch: linePitch))
    }
}
