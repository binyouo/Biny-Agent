// The Christmas egg, as on desktop (chatview_christmas.go): from 18:30 on
// Christmas Eve the computer asks the model to begin its answer to a
// greeting with a marker. Where the marker is, a stocking hangs; and while
// it is Christmas it snows over that chat. A herdr agent isn't Biny's to ask
// for a marker: there, someone saying Merry Christmas does it (hdc_xmas.go).
// The music is ChristmasMusic's.

import SwiftUI
import UIKit

enum Christmas {
    /// Whether the snow falls, on this phone.
    static let snowKey = "christmas-effect-enabled"

    /// The tag computers ask for since 0.4.3014, and the arrow older ones do.
    nonisolated(unsafe) private static let marker = /<span\s+christmas\s*\/?>(?:\s*<\/span>)?|<!?--\s*christmas\s*-->/.ignoresCase()

    /// Where a text's stocking hangs.
    enum Place { case above, below }

    static func place(_ text: String) -> Place? {
        guard text.contains("hristmas"), let m = text.firstMatch(of: marker) else { return nil }
        return text[..<m.range.lowerBound].allSatisfy(\.isWhitespace) ? .above : .below
    }

    /// A reply's text without the marker, or the start of one still being
    /// written: it opens the reply. That one is looked for at Christmas only,
    /// as a whole answer may be "<".
    static func words(_ text: String, near: @autoclosure () -> Bool = Christmas.isNear()) -> String {
        if text.contains("hristmas"), text.firstMatch(of: marker) != nil {
            return text.replacing(marker, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return opens(text) && near() ? "" : text
    }

    private static func opens(_ text: String) -> Bool {
        guard text.utf8.count < 24, text.contains("<") else { return false }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return !t.isEmpty && ["<span christmas>", "<--christmas-->"].contains { $0.hasPrefix(t) }
    }

    static func marked(_ message: ChatMessage) -> Bool {
        message.role == .assistant && message.parts.contains { place($0.kind == .text ? $0.text : $0.completionResult ?? "") != nil }
    }

    /// Christmas Eve from 18:30, and Christmas Day, where the reader is.
    static func isOn(_ now: Date = Christmas.now, calendar: Calendar = .current) -> Bool {
        let c = calendar.dateComponents([.month, .day, .hour, .minute], from: now)
        guard c.month == 12 else { return false }
        return c.day == 25 || c.day == 24 && ((c.hour ?? 0) * 60 + (c.minute ?? 0)) >= 18 * 60 + 30
    }

    /// The days a chat is watched for the marker: one open since the
    /// morning still snows in the evening.
    static func isNear(_ now: Date = Christmas.now, calendar: Calendar = .current) -> Bool {
        let c = calendar.dateComponents([.month, .day], from: now)
        return c.month == 12 && (c.day == 24 || c.day == 25)
    }

    static var now: Date {
        #if DEBUG
        if let at = DevFlags.christmas { return at }
        #endif
        return Date()
    }

    /// Whether a chat has the marker, looked through again only when its
    /// messages change; once found it stays found.
    @MainActor
    final class Scan {
        private var thread: String?
        private var signature = 0
        private var found = false

        func finds(_ messages: [ChatMessage], thread: String) -> Bool {
            if thread != self.thread { (self.thread, signature, found) = (thread, 0, false) }
            if found { return true }
            let s = (messages.last?.parts ?? []).reduce(messages.count) { $0 &* 31 &+ $1.text.utf8.count }
            guard s != signature else { return false }
            signature = s
            found = messages.contains(where: Christmas.marked)
            return found
        }
    }

    /// Whether one of Biny's chats has the marker, or a herdr one a greeting.
    @MainActor
    static func found(_ model: ThreadModel?, _ greeted: Bool) -> Bool {
        greeted || model.map { $0.christmas.finds($0.messages, thread: $0.threadId) } == true
    }

    // MARK: Herdr chats

    /// A Christmas greeting, in the languages Biny speaks and a few more: the
    /// desktop's hdcXmasGreetRe.
    private static let greeting = try! NSRegularExpression(
        pattern: #"(?<![a-z0-9_])(merry|happy)\s+(christmas|xmas|x-mas)(?![a-z0-9_])|圣诞快乐|聖誕快樂|聖诞快乐|メリー\s*クリスマス|メリクリ|메리\s*크리스마스|feliz\s+navidad|joyeux\s+no[eë]l|frohe\s+weihnachten|buon\s+natale|feliz\s+natal|<!?--\s*christmas\s*-->|<span\s+christmas\s*/?>"#,
        options: .caseInsensitive)

    static func greets(_ text: String) -> Bool {
        greeting.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) != nil
    }

    /// What a herdr chat has of Christmas: whether the person or the agent
    /// said it, and the first reply from there on, which the stocking hangs
    /// under.
    struct Greeting: Equatable {
        var said = false
        var reply: String?
    }

    /// Looks a herdr chat through again only when it changes, and then reads
    /// only the words that are new: a long chat's agent writes all day.
    @MainActor
    final class GreetingScan {
        private var pane = ""
        private var items: [HerdrChatItem] = []
        private var sending: [HerdrChatItem] = []
        private var greeting = Greeting()
        private var read: [String: (length: Int, greets: Bool)] = [:]

        func find(_ items: [HerdrChatItem], sending: [HerdrChatItem] = [], pane: String) -> Greeting {
            if pane != self.pane {
                read = [:]
            } else if items == self.items, sending == self.sending {
                return greeting
            }
            (self.pane, self.items, self.sending) = (pane, items, sending)
            greeting = Greeting()
            for item in items where take(item) { return greeting }
            for item in sending where take(item) { break }
            return greeting
        }

        /// True once there is nothing more to look for.
        private func take(_ item: HerdrChatItem) -> Bool {
            guard item.kind == .user || item.kind == .assistant, let text = item.text else { return false }
            if !greeting.said { greeting.said = greets(item.id, text) }
            guard greeting.said, item.kind == .assistant, !text.allSatisfy(\.isWhitespace) else { return false }
            greeting.reply = item.id
            return true
        }

        private func greets(_ id: String, _ text: String) -> Bool {
            let length = text.utf8.count
            if let known = read[id], known.length == length { return known.greets }
            let found = Christmas.greets(text)
            read[id] = (length, found)
            return found
        }
    }
}

/// The stocking, and the switches for the snow and the music.
struct ChristmasStocking: View {
    @AppStorage(Christmas.snowKey) private var snow = true
    @PlainEffects private var plain

    var body: some View {
        HStack(spacing: 10) {
            Image("ChristmasStocking")
                .resizable()
                .frame(width: 48 * 37 / 56, height: 48)
                .shadow(color: .black.opacity(0.18), radius: 2, x: 1, y: 2)
                .accessibilityHidden(true)
            Text(verbatim: "Merry Christmas")
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Theme.Text.primary)
            // Once Christmas is over there is nothing to switch.
            if Christmas.isOn() {
                HStack(spacing: 0) {
                    // Nothing falls with Reduce Motion.
                    if !plain {
                        toggle("Snow", on: snow, Snowflake()) { snow.toggle() }
                    }
                    let music = ChristmasMusic.shared
                    toggle("Christmas music", on: music.isOn, ChristmasSpeaker(muted: !music.isOn)) { music.toggle() }
                }
                .padding(.leading, -12)
            }
        }
        .frame(height: 48)
    }

    private func toggle(_ label: LocalizedStringKey, on: Bool, _ icon: some Shape, act: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            act()
        } label: {
            icon
                .stroke(Theme.Text.secondary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                .frame(width: 15, height: 15)
                .opacity(on ? 1 : 0.45)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(scale: 0.97))
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The desktop's snow icon: four lines through a 24-point square.
private struct Snowflake: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        for (a, b) in [((12, 2), (12, 22)), ((2, 12), (22, 12)), ((6, 6), (18, 18)), ((18, 6), (6, 18))] as [((CGFloat, CGFloat), (CGFloat, CGFloat))] {
            p.move(to: CGPoint(x: rect.minX + a.0 / 24 * rect.width, y: rect.minY + a.1 / 24 * rect.height))
            p.addLine(to: CGPoint(x: rect.minX + b.0 / 24 * rect.width, y: rect.minY + b.1 / 24 * rect.height))
        }
        return p
    }
}

/// The snow over a chat with a stocking in it, while it is Christmas, and
/// the music. It takes no touches.
struct ChristmasSnow: View {
    var model: ThreadModel?
    var greeted = false
    @Environment(\.chatOnShow) private var onShow
    /// Read, not asked, as in ChristmasWhile.
    @Environment(\.scenePhase) private var phase

    private var hears: Bool {
        _ = phase
        return onShow && Christmas.isNear() && Christmas.found(model, greeted)
    }

    var body: some View {
        ChristmasWhile(model: model, greeted: greeted) { Snowfall() }
            .background { ChristmasEar(hears: hears).frame(width: 1, height: 1) }
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// What is there only while it snows over a chat: the flakes, and what has
/// settled on the composer (ChristmasPile).
struct ChristmasWhile<Content: View>: View {
    /// One of Biny's chats, or in a herdr one whether someone said it.
    var model: ThreadModel?
    var greeted = false
    @ViewBuilder var content: Content
    @AppStorage(Christmas.snowKey) private var snow = true
    @PlainEffects private var plain
    /// Read, not asked: coming back to the app looks at the clock again, and
    /// a chat held by UIKit is told .background all along.
    @Environment(\.scenePhase) private var phase

    private var falls: Bool {
        _ = phase
        guard snow, !plain, Christmas.isNear() else { return false }
        // The messages first: read, they bring this back when a reply lands.
        return Christmas.found(model, greeted) && Christmas.isOn()
    }

    var body: some View {
        let falls = falls
        ZStack {
            if falls {
                content.transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.25), value: falls)
    }
}

private struct Snowfall: UIViewRepresentable {
    @Environment(\.colorScheme) private var scheme

    func makeUIView(context: Context) -> SnowfallView { SnowfallView() }
    func updateUIView(_ view: SnowfallView, context: Context) { view.dark = scheme == .dark }
}

/// Every flake is a layer with one shared picture, falling on the render
/// server: the app sleeps through the snow.
final class SnowfallView: UIView {
    /// White on the dark page; on the light one more of them, and bluer.
    var dark = false {
        didSet { if dark != oldValue { fill() } }
    }

    private(set) var flakes: [CALayer] = []
    private var filled = CGSize.zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        fill()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != filled { fill() }
    }

    private func fill() {
        flakes.forEach { $0.removeFromSuperlayer() }
        flakes = []
        filled = bounds.size
        guard window != nil, bounds.width > 0, bounds.height > 0 else { return }
        // As many to a phone's screen; an iPad's gets more, up to twice.
        let area = min(2, max(0.5, bounds.width * bounds.height / (400 * 850)))
        let picture = Self.picture(dark: dark).cgImage
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for _ in 0..<Int((dark ? 55 : 80) * area) {
            let flake = flake(picture)
            layer.addSublayer(flake)
            flakes.append(flake)
        }
        CATransaction.commit()
    }

    /// One flake with the desktop's numbers (cvNewFlake): the larger it is
    /// the faster it falls, drifting a little and swaying as it goes.
    private func flake(_ picture: CGImage?) -> CALayer {
        let near = CGFloat.random(in: 0..<1)
        let radius = CGFloat.random(in: 0..<1) < 0.7 ? near * 2 + 1 : near * 3 + 2
        let speed = (radius * 0.4 + .random(in: 0..<0.5)) * 60
        let side = radius * 2 * Self.pictureSide / (Self.pictureRadius * 2)
        let fall = Double((bounds.height + 2 * side) / speed)
        let x = CGFloat.random(in: -20...(bounds.width + 20))

        let l = CALayer()
        l.contents = picture
        l.contentsScale = traitCollection.displayScale
        l.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        l.position = CGPoint(x: x, y: -side)
        l.opacity = .random(in: 0.5...1)

        let down = CABasicAnimation(keyPath: "position")
        down.fromValue = CGPoint(x: x, y: -side)
        down.toValue = CGPoint(x: x + .random(in: -20...20), y: bounds.height + side)
        down.duration = fall
        down.timeOffset = .random(in: 0..<fall)
        down.endless(.ambientMove)
        l.add(down, forKey: "fall")

        let sway = CABasicAnimation(keyPath: "transform.translation.x")
        let reach = CGFloat.random(in: 4...14)
        sway.fromValue = -reach
        sway.toValue = reach
        sway.duration = .random(in: 2.4...4.8)
        sway.autoreverses = true
        sway.timeOffset = .random(in: 0..<sway.duration * 2)
        sway.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        sway.endless(.ambientMove)
        l.add(sway, forKey: "sway")
        return l
    }

    private static let pictureSide: CGFloat = 14
    private static let pictureRadius: CGFloat = 5

    private static func picture(dark: Bool) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: pictureSide, height: pictureSide)).image { r in
            let c = r.cgContext
            if dark {
                c.setFillColor(UIColor.white.cgColor)
            } else {
                c.setShadow(offset: CGSize(width: 0, height: 0.5), blur: 1.5, color: UIColor(red: 80 / 255, green: 110 / 255, blue: 150 / 255, alpha: 0.6).cgColor)
                c.setFillColor(UIColor(red: 225 / 255, green: 236 / 255, blue: 250 / 255, alpha: 1).cgColor)
            }
            let mid = pictureSide / 2
            c.fillEllipse(in: CGRect(x: mid - pictureRadius, y: mid - pictureRadius, width: pictureRadius * 2, height: pictureRadius * 2))
        }
    }
}
