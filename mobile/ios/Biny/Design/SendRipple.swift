import SwiftUI

/// The wave a sent message sends up through the chat: from the top of the
/// composer, each row it reaches swells and settles as the ring passes, and
/// in light mode a soft light blooms where it left. The rows stay live under
/// it (each is its own layer effect), so the new message and the scroll to it
/// are never a frozen picture. Reduce Motion keeps only the light (in dark
/// mode, nothing).
///
/// Dark mode is the wave alone. Its veil (a quarter black over the chat
/// only) stopped hard at the header and the composer, so for most of a
/// second the transcript was a dimmed panel with the composer a bright
/// island in it, coming back in visible one-level steps; and a white light
/// at a few percent over near-black is a muddy grey dome with banding
/// rings, half of it bent into the composer's glass.
struct SendRipple: Equatable {
    /// Bumped on each send; zero never ran.
    var id = 0
    /// The top centre of the composer, in global space.
    var origin: CGPoint = .zero

    // Read off the reference recording frame by frame: the front crosses
    // a phone in about half a second, and every line it reaches keeps
    // rocking two or three times (lifted up to ~1.3x, squeezed, tilted)
    // for another half second before it settles.
    static let duration = 1.4
    static let amplitude: Float = 14
    static let frequency: Float = 34
    static let decay: Float = 5.5
    static let speed: Float = 1800
}

extension EnvironmentValues {
    @Entry var sendRipple = SendRipple()
}

extension View {
    /// Where the chat's rows are: sends `ripple` down to every row with
    /// `sendRippleLeaves` and lights its origin.
    func sendRippleHost(_ ripple: SendRipple) -> some View {
        modifier(SendRippleHost(ripple: ripple))
    }

    /// Text the wave swells, in a row with `sendRippleLeaves`. Only text: a layer
    /// effect draws a UIKit view (a scroller, a web view, a field) blank or
    /// as a "no entry" sign even while it is off, so the effect sits on the
    /// paragraphs and bubbles, never on a row that holds a table or code.
    ///
    /// Text under the water is never selectable: selectable text inside a
    /// layer effect (even one switched off) keeps a long press for itself
    /// and then lifts nothing, so its row's menu (Copy, Select Text) never
    /// came. `selectable` text selects as before wherever the water is off.
    func sendRippleLeaf(selectable: Bool = false) -> some View {
        modifier(SendRippleLeaf(selectable: selectable))
    }
}

extension EnvironmentValues {
    /// In a row the wave passes; nowhere else does text carry its effect.
    @Entry var sendRippleLeaves = false
}

private struct SendRippleHost: ViewModifier {
    let ripple: SendRipple
    @Environment(\.colorScheme) private var scheme
    /// Visual effects or Chat water off (or Reduce Motion): the chat has no send wave, no
    /// finger wake and no light, and its text selects as anywhere else.
    @StillWater private var plain

    func body(content: Content) -> some View {
        content
            .environment(\.sendRipple, ripple)
            .overlay {
                if !plain {
                GeometryReader { proxy in
                    let frame = proxy.frame(in: .global)
                    let at = CGPoint(x: ripple.origin.x - frame.minX, y: ripple.origin.y - frame.minY)
                    if scheme != .dark {
                        ZStack {
                            // The screen dims a touch while the wave runs.
                            Rectangle().fill(.black)
                                .keyframeAnimator(initialValue: 0.0, trigger: ripple.id) { veil, v in
                                    veil.opacity(v * 0.09)
                                } keyframes: { _ in
                                    MoveKeyframe(0)
                                    CubicKeyframe(1, duration: 0.18)
                                    LinearKeyframe(1, duration: 0.6)
                                    CubicKeyframe(0, duration: 0.6)
                                }
                            // A wide flare of light off the composer's top, rising as it fades.
                            // A picture of the light, made once: drawn as a
                            // gradient it was painted again on every frame of
                            // its rise, on the main thread (about 40% of it
                            // while a send's words were in flight), and the
                            // words stalled; a picture only moves.
                            Image(uiImage: Self.light)
                                .resizable()
                                .frame(width: max(frame.width, 320) * 1.3, height: 420)
                                .keyframeAnimator(initialValue: Bloom(), trigger: ripple.id) { glow, bloom in
                                    glow.scaleEffect(bloom.scale).opacity(bloom.opacity).offset(y: bloom.rise)
                                } keyframes: { _ in
                                    KeyframeTrack(\.opacity) {
                                        MoveKeyframe(0)
                                        CubicKeyframe(1, duration: 0.1)
                                        CubicKeyframe(0, duration: 0.55)
                                    }
                                    KeyframeTrack(\.scale) {
                                        MoveKeyframe(0.55)
                                        CubicKeyframe(1.15, duration: 0.65)
                                    }
                                    KeyframeTrack(\.rise) {
                                        MoveKeyframe(0)
                                        CubicKeyframe(-90, duration: 0.65)
                                    }
                                }
                                .position(at)
                        }
                        .opacity(ripple.id == 0 ? 0 : 1)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                }
            }
    }

    /// The flare: white at the centre, fading out by the edge of its
    /// ellipse (stretched to it), as the gradient it replaces did.
    static let light: UIImage = {
        let side: CGFloat = 256
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            let white = UIColor.white
            let colors = [white.withAlphaComponent(0.95).cgColor, white.withAlphaComponent(0.45).cgColor, white.withAlphaComponent(0).cgColor] as CFArray
            guard let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 0.5, 1]) else { return }
            let centre = CGPoint(x: side / 2, y: side / 2)
            context.cgContext.drawRadialGradient(gradient, startCenter: centre, startRadius: 0, endCenter: centre, endRadius: side / 2, options: [])
        }
    }()

    struct Bloom {
        var opacity = 0.0
        var scale = 1.0
        var rise = 0.0
    }
}

private struct SendRippleLeaf: ViewModifier {
    let selectable: Bool
    @Environment(\.sendRipple) private var ripple
    @Environment(\.sendRippleLeaves) private var leaves
    @Environment(\.displayScale) private var scale
    @StillWater private var plain
    /// Too tall for one GPU texture (RippleLeafLimit): no effect at all.
    @State private var tall = false

    func body(content: Content) -> some View {
        let scale = scale
        lines(content)
            // The effects even switched off drew a line this tall blank (a
            // paste of a terminal's output: X: @Simonli0618), so past the
            // limit the line goes without them, a branch taken by its size
            // alone: never on a send, and the effects change no size.
            .onGeometryChange(for: Bool.self) { proxy in
                !RippleLeafLimit.fits(CGRect(origin: .zero, size: proxy.size), scale: scale, margin: CGFloat(SendRipple.amplitude))
            } action: { tall = $0 }
    }

    @ViewBuilder
    private func lines(_ content: Content) -> some View {
        // Whether it ripples is the row's for good (never a branch taken on
        // a send, which would rebuild the text): off is no effect at all.
        if leaves && !plain && !tall {
            let origin = ripple.origin
            let idle = ripple.id == 0
            let scale = scale
            content
                .textSelection(.disabled)
                // A finger on the chat stirs the water here too (TouchRipple.swift).
                .modifier(TouchRippleLeaf())
                .keyframeAnimator(initialValue: SendRipple.duration, trigger: ripple.id) { line, time in
                    line.visualEffect { line, proxy in
                        let frame = proxy.frame(in: .global)
                        let reach = CGFloat(SendRipple.speed) * time + 40
                        let gap = hypot(max(0, abs(origin.x - frame.midX) - frame.width / 2),
                                        max(0, abs(origin.y - frame.midY) - frame.height / 2))
                        // Past a GPU texture's side the text would draw blank.
                        let on = !idle && time > 0 && time < SendRipple.duration && RippleLeafLimit.fits(frame, scale: scale, margin: CGFloat(SendRipple.amplitude)) && gap < reach
                        return line.layerEffect(
                            ShaderLibrary.sendRipple(.float2(origin.x - frame.minX, origin.y - frame.minY), .float(time),
                                                     .float(SendRipple.amplitude), .float(SendRipple.frequency),
                                                     .float(SendRipple.decay), .float(SendRipple.speed)),
                            maxSampleOffset: CGSize(width: CGFloat(SendRipple.amplitude), height: CGFloat(SendRipple.amplitude)),
                            isEnabled: on)
                    }
                } keyframes: { _ in
                    MoveKeyframe(0)
                    LinearKeyframe(SendRipple.duration, duration: SendRipple.duration)
                    // Rest well clear of the wave: an animation may settle a
                    // hair under its last value, and `time < duration` then
                    // held the effect on for good.
                    MoveKeyframe(-1)
                }
        } else if selectable {
            content.textSelection(.enabled)
        } else {
            content
        }
    }
}

extension View {
    /// DEBUG: `BINY_DEV_RIPPLE=<seconds>` sets the wave off on that beat, to
    /// film it frame by frame without sending anything.
    @ViewBuilder
    func devRippleTimer(_ fire: @escaping @MainActor () -> Void) -> some View {
        #if DEBUG
        task {
            guard let beat = ProcessInfo.processInfo.environment["BINY_DEV_RIPPLE"].flatMap(Double.init) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(beat))
                fire()
            }
        }
        #else
        self
        #endif
    }
}
