import SwiftUI

/// The words of a send fly from the composer to where their bubble lands,
/// as one piece of text (ChatGPT does this): the composer clears, the same
/// glyphs lift off, the bubble's pill grows in around them on the way, and
/// they settle exactly where the real bubble is drawn, which then takes
/// their place in the same frame. Nothing fades in, nothing jumps.
///
/// It only draws (`SendFlightLayer`, over the whole chat, composer
/// included); the row stays where layout puts it, hidden while the words
/// fly (`sendFlightTarget`), and reports where it is on every frame, so
/// the flight follows the pin's scroll and the keyboard going down.
///
/// A flight that never finds its bubble (an edit, a send that didn't add
/// a row, a chat closed mid-way) lands on its own: the words never hang.
@MainActor
@Observable
final class SendFlight {
    struct Launch: Equatable {
        let id: Int
        let text: String
        /// The composer's text box, in global coordinates.
        let from: CGRect
    }

    private(set) var launch: Launch?
    /// The row the words land in, hidden until they do.
    private(set) var key: String?
    /// Where that row's bubble is now, in global coordinates.
    private(set) var target: CGRect?
    @ObservationIgnored private var seq = 0

    nonisolated init() {}

    /// Words worth flying: typed, not a paste of pages.
    static func flies(_ text: String) -> Bool {
        !text.isEmpty && text.count <= 600 && !UIAccessibility.isReduceMotionEnabled
    }

    /// The composer is sending `text` from `from`. The send then claims it
    /// for its row (`claim`) in the same turn the row is added.
    func start(text: String, from: CGRect) {
        guard Self.flies(text), from.width > 1 else { return land() }
        seq &+= 1
        let id = seq
        launch = Launch(id: id, text: text, from: from)
        key = nil
        target = nil
        Task { @MainActor [weak self] in
            // No bubble to fly to: drop the words rather than leave them.
            try? await Task.sleep(for: .milliseconds(450))
            guard let self, self.launch?.id == id else { return }
            if self.target == nil { return self.land(id) }
            try? await Task.sleep(for: .milliseconds(1550))
            self.land(id)
        }
    }

    /// The row `key` shows these words.
    func claim(_ key: String, text: String) {
        guard let launch, self.key == nil, launch.text == text else { return }
        self.key = key
    }

    func hides(_ key: String) -> Bool { launch != nil && self.key == key }

    func report(_ key: String, frame: CGRect) {
        guard launch != nil, key == self.key, frame.width > 1, frame != target else { return }
        target = frame
    }

    /// The row went away mid-flight (the real message replaced the shown
    /// one): the words go with it.
    func vanished(_ key: String) {
        if launch != nil, key == self.key { land() }
    }

    /// The words are down: the row shows in the same frame they go.
    func land(_ id: Int? = nil) {
        guard launch != nil, id == nil || launch?.id == id else { return }
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) {
            launch = nil
            key = nil
            target = nil
        }
    }
}

/// The flight's bubble: what the row draws around its words.
struct SendFlightBubble {
    var inset: CGSize
    var radius: CGFloat
    var fill: Color
}

extension View {
    /// A sent bubble the words fly into: hidden while they do, and telling
    /// the flight where it is.
    func sendFlightTarget(_ key: String) -> some View {
        modifier(SendFlightTarget(key: key))
    }
}

private struct SendFlightTarget: ViewModifier {
    let key: String
    @Environment(SendFlight.self) private var flight: SendFlight?

    func body(content: Content) -> some View {
        let hidden = flight?.hides(key) == true
        content
            // Never a branch: the row's text stays the same view.
            .opacity(hidden ? 0 : 1)
            .onGeometryChange(for: CGRect.self) { hidden ? $0.frame(in: .global) : .zero } action: { frame in
                if hidden { flight?.report(key, frame: frame) }
            }
            .onDisappear { flight?.vanished(key) }
    }
}

/// Draws the flight over the chat. Put it over the view that holds both
/// the conversation and the composer.
struct SendFlightLayer<Words: View>: View {
    let flight: SendFlight
    let bubble: SendFlightBubble
    let words: (String) -> Words
    @State private var origin: CGPoint = .zero

    init(flight: SendFlight, bubble: SendFlightBubble, @ViewBuilder words: @escaping (String) -> Words) {
        self.flight = flight
        self.bubble = bubble
        self.words = words
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            if let launch = flight.launch {
                SendFlightWords(from: launch.from.offsetBy(dx: -origin.x, dy: -origin.y),
                                target: flight.target.map { $0.offsetBy(dx: -origin.x, dy: -origin.y) },
                                bubble: bubble,
                                words: words(launch.text)) { [flight] in flight.land(launch.id) }
                    .id(launch.id)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onGeometryChange(for: CGPoint.self) { $0.frame(in: .global).origin } action: { origin = $0 }
        .onDisappear { flight.land() }
    }
}

private struct SendFlightWords<Words: View>: View {
    let from: CGRect
    let target: CGRect?
    let bubble: SendFlightBubble
    let words: Words
    let landed: () -> Void
    @State private var clock = SendFlightClock()

    var body: some View {
        // Driven by the frame clock, not by an animation: an animation
        // started from here only got going a quarter of a second later on
        // the busy frames right after a send (the row laying out, the
        // keyboard going down), so the words sat in the emptied field. The
        // clock moves them from the first frame they are drawn.
        TimelineView(.animation) { context in
            let now = context.date.timeIntervalSinceReferenceDate
            let (p, j) = clock.tick(now, found: target != nil)
            SendFlightFrame(progress: p, joined: j, from: from, target: target, bubble: bubble, words: words)
                .onChange(of: p >= 1 && j >= 1) { _, done in
                    if done { landed() }
                }
        }
    }
}

/// The flight's time, a frame at a time. It keeps to the clock through
/// the long frames right after a send (the keyboard going down holds the
/// main thread for most of a hundred milliseconds), so the words arrive on
/// time rather than stopping dead and starting again; only a frame longer
/// than that counts short, so a real stall never jumps them home.
final class SendFlightClock {
    private var last: TimeInterval?
    private var flown: TimeInterval = 0
    /// When the bubble was found, in flown time; nil before.
    private var foundAt: TimeInterval?
    /// The flight had barely begun when the bubble was found: no blend.
    private var foundAtStart = false

    /// Fast, without overshoot: measured off ChatGPT's recording, ~55% of
    /// the way at 100ms and ~94% at 250ms (a critically damped spring,
    /// response 0.34s).
    static func spring(_ t: TimeInterval, response: Double) -> CGFloat {
        let w = 2 * Double.pi / response * t
        return CGFloat(1 - (1 + w) * exp(-w))
    }

    func tick(_ now: TimeInterval, found: Bool) -> (progress: CGFloat, joined: CGFloat) {
        if let last { flown += min(max(now - last, 0), 0.05) }
        last = now
        var p = Self.spring(flown, response: 0.34)
        if p > 0.998 { p = 1 }
        guard found else { return (p, 0) }
        if foundAt == nil {
            foundAt = flown
            foundAtStart = p < 0.02
        }
        if foundAtStart { return (p, 1) }
        // Moving the end over in time, not at once, keeps the words' place
        // continuous when the bubble is found mid-flight.
        var j = Self.spring(flown - (foundAt ?? flown), response: 0.18)
        if j > 0.998 { j = 1 }
        return (p, j)
    }
}

private struct SendFlightFrame<Words: View>: View {
    let progress: CGFloat
    let joined: CGFloat
    let from: CGRect
    let target: CGRect?
    let bubble: SendFlightBubble
    let words: Words

    var body: some View {
        let p = min(max(progress, 0), 1)
        let inset = bubble.inset
        // The words' box at the end: the bubble less its padding, or until
        // that is known a guess straight above the field.
        let guess = from.offsetBy(dx: 0, dy: -(from.height + 96))
        let box = target.map { $0.insetBy(dx: inset.width, dy: inset.height) } ?? guess
        // Never down: a new row is first laid out at the end of the list,
        // below the field (under the keyboard), and only then scrolled up
        // into place. Aiming at it there, the words sank behind the
        // keyboard and were gone for a moment; until the row comes up past
        // the field they make for a line just above it.
        let real = CGRect(x: box.minX, y: min(box.minY, from.minY - from.height - 24), width: box.width, height: box.height)
        let j = target == nil ? 0 : min(max(joined, 0), 1)
        let end = CGRect(x: guess.minX + (real.minX - guess.minX) * j,
                         y: guess.minY + (real.minY - guess.minY) * j,
                         width: from.width + (real.width - from.width) * j,
                         height: real.height)
        // Across leads up: the words swing over to the bubble's side early,
        // then rise (as in ChatGPT's).
        let across = 1 - pow(1 - p, 3)
        let x = from.minX + (end.minX - from.minX) * across
        let y = from.minY + (end.minY - from.minY) * p
        // The pill comes in round the words once they are under way, and
        // has its full padding by the time they arrive.
        let grow = Self.smoothstep(0.3, 0.8, p)
        let shown = Self.smoothstep(0.25, 0.6, p)
        words
            .frame(width: max(1, end.width), alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, inset.width * grow)
            .padding(.vertical, inset.height * grow)
            .background(bubble.fill.opacity(shown), in: RoundedRectangle(cornerRadius: bubble.radius, style: .continuous))
            .offset(x: x - inset.width * grow, y: y - inset.height * grow)
    }

    static func smoothstep(_ a: CGFloat, _ b: CGFloat, _ x: CGFloat) -> CGFloat {
        let t = min(max((x - a) / (b - a), 0), 1)
        return t * t * (3 - 2 * t)
    }
}

/// Where a text field's words are, for a flight to start from: written on
/// every layout, read only on a send, so it never re-renders anything.
final class SendFlightOrigin {
    var rect: CGRect = .zero
}
