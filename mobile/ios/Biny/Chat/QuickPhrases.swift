import SwiftUI
import UIKit

/// Short replies picked with one gesture: hold Send, slide up to a phrase,
/// let go and it fills the message, which Send then sends (X: @iamforu_);
/// with Send Right Away on it goes out at once (Discord: Alex). Kept on
/// this phone, one per line.
enum QuickPhrases {
    static let key = "composer.quickPhrases"
    /// On: a picked phrase is sent at once rather than put in the field.
    static let sendsKey = "composer.quickPhrases.sends"
    /// More than this and the arc outgrows a phone's height.
    static let limit = 8

    static var defaults: [String] {
        [String(localized: "Continue"),
         String(localized: "OK, go ahead"),
         String(localized: "Commit and push"),
         String(localized: "Explain that again, simpler"),
         String(localized: "Stop, don't change anything yet"),
         String(localized: "Thanks!")]
    }

    static func decode(_ raw: String?) -> [String] {
        guard let raw else { return defaults }
        return raw.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    static func encode(_ phrases: [String]) -> String {
        phrases.map { $0.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    // MARK: The arc's geometry, kept apart so it can be tested.

    static let rowHeight: CGFloat = 44
    /// How far the finger moves before the first phrase lights up.
    static let deadZone: CGFloat = 12
    /// A phrase moves two rows for every row the finger travels: a short
    /// slide reaches the whole list (Alex: 1:2).
    static let gearing: CGFloat = 2
    /// How far the arc bows to the left at its middle, following a thumb
    /// pivoting from the phone's lower corner.
    static let bow: CGFloat = 34

    /// The phrase under the finger, `rise` points above where it went down
    /// (positive is up), among `count`; nil in the dead zone (let go there
    /// and nothing is sent).
    static func index(rise: CGFloat, count: Int) -> Int? {
        guard count > 0, rise > deadZone else { return nil }
        let i = Int(((rise - deadZone) * gearing) / rowHeight)
        return min(i, count - 1)
    }

    /// Leftward offset of row `i` of `count` (row 0 nearest the button).
    static func bowOffset(_ i: Int, count: Int) -> CGFloat {
        guard count > 1 else { return 0 }
        return -bow * sin(.pi * CGFloat(i + 1) / CGFloat(count + 1))
    }
}

/// Send, which a hold turns into the quick-phrase arc. A tap is Send; held,
/// the phrases rise from the button along the thumb's arc; sliding up picks
/// one (two rows per row moved), letting go hands it to `onPhrase`, and
/// letting go back at the button picks nothing.
struct PhraseSendButton<Label: View>: View {
    var phrases: [String]
    var onTap: () -> Void
    var onPhrase: (String) -> Void
    /// How tall the label is: the arc rises 8pt above it.
    var size: CGFloat = 36
    @ViewBuilder var label: () -> Label

    @GestureState private var pressing = false
    @State private var pressedAt: Date?
    @State private var holdTimer: Task<Void, Never>?
    @State private var open = false
    @State private var selected: Int?
    @State private var pressed = false
    /// How far the button's right edge is from the window's left: a phrase
    /// longer than that room is cut short rather than run off the screen
    /// (Discord: Been).
    @State private var reach: CGFloat = 320
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shown: [String] { Array(phrases.prefix(QuickPhrases.limit)) }

    var body: some View {
        label()
            .scaleEffect(pressed && !open ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: pressed)
            .contentShape(Circle())
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxX } action: { reach = $0 }
            .gesture(press)
            .onChange(of: pressing) { _, down in
                guard !down else { return }
                // A touch the system took (an alert, the app leaving) never
                // reaches onEnded: close without sending.
                Task { @MainActor in
                    guard pressedAt != nil else { return }
                    reset()
                }
            }
            .overlay(alignment: .bottomTrailing) {
                arc
                    .allowsHitTesting(false)
                    .offset(y: -(size + 8))
            }
            #if DEBUG
            // BINY_DEV_PHRASES_OPEN=i: the arc held open with row i lit,
            // for screenshots (a test can't pause mid-drag).
            .onAppear {
                if let i = Int(ProcessInfo.processInfo.environment["BINY_DEV_PHRASES_OPEN"] ?? ""), !shown.isEmpty {
                    open = true
                    selected = i
                }
            }
            #endif
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { onTap() }
            .accessibilityActions {
                ForEach(shown, id: \.self) { p in
                    Button(p) { onPhrase(p) }
                }
            }
    }

    private var arc: some View {
        let n = shown.count
        return VStack(alignment: .trailing, spacing: 0) {
            ForEach(Array(shown.enumerated().reversed()), id: \.offset) { i, p in
                if open {
                    PhraseChip(text: p, lit: selected == i, maxWidth: chipWidth)
                        .frame(height: QuickPhrases.rowHeight)
                        .offset(x: QuickPhrases.bowOffset(i, count: n))
                        .transition(reduceMotion
                            ? .opacity
                            : .asymmetric(
                                insertion: .scale(scale: 0.92, anchor: .bottomTrailing).combined(with: .opacity)
                                    .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.22).delay(Double(min(i, 12)) * 0.025)),
                                removal: .opacity.animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.12))))
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: chipWidth + QuickPhrases.bow, alignment: .trailing)
        .animation(.easeOut(duration: 0.1), value: selected)
    }

    /// The widest a phrase may be: the room left of the button's right edge,
    /// less the bow and a margin at the window's edge.
    private var chipWidth: CGFloat { max(120, reach - QuickPhrases.bow - 16) }

    private var press: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($pressing) { _, state, _ in state = true }
            .onChanged { value in
                if pressedAt == nil {
                    pressedAt = Date()
                    pressed = true
                    guard !shown.isEmpty else { return }
                    holdTimer = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(320))
                        guard !Task.isCancelled, pressedAt != nil else { return }
                        Haptics.impact(.medium)
                        open = true
                    }
                    return
                }
                guard open else { return }
                let i = QuickPhrases.index(rise: -value.translation.height, count: shown.count)
                if i != selected {
                    selected = i
                    if i != nil { Haptics.selection() }
                }
            }
            .onEnded { value in
                let wasOpen = open
                let pick = selected.flatMap { shown.indices.contains($0) ? shown[$0] : nil }
                let moved = hypot(value.translation.width, value.translation.height)
                reset()
                if wasOpen {
                    if let pick { onPhrase(pick) }
                } else if moved < 24 {
                    onTap()
                }
            }
    }

    private func reset() {
        holdTimer?.cancel()
        holdTimer = nil
        pressedAt = nil
        pressed = false
        open = false
        selected = nil
    }
}

private struct PhraseChip: View {
    let text: String
    let lit: Bool
    var maxWidth: CGFloat = .infinity

    var body: some View {
        Text(text)
            .font(.callout.weight(lit ? .semibold : .regular))
            .foregroundStyle(lit ? Theme.Personal.onPrimary : Theme.Personal.ink)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 14)
            .frame(height: 36)
            .background {
                if lit {
                    Capsule().fill(Theme.Personal.primary)
                } else {
                    // Solid, not glass: the chat runs under the arc and
                    // would show through the words.
                    Capsule().fill(Theme.Personal.chip)
                        .overlay(Capsule().strokeBorder(Theme.Personal.chipEdge, lineWidth: 0.5))
                }
            }
            .scaleEffect(lit ? 1.06 : 1, anchor: .trailing)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: maxWidth, alignment: .trailing)
    }
}

/// Settings → Advanced → Quick Phrases: the list the hold on Send offers.
struct QuickPhrasesEditor: View {
    @AppStorage(QuickPhrases.key) private var raw: String?
    @AppStorage(QuickPhrases.sendsKey) private var sends = false
    @State private var phrases: [String] = []
    @State private var draft = ""
    @FocusState private var adding: Bool

    var body: some View {
        List {
            Section {
                ForEach(Array(phrases.enumerated()), id: \.offset) { i, p in
                    TextField("", text: Binding(get: { phrases.indices.contains(i) ? phrases[i] : p },
                                                set: { if phrases.indices.contains(i) { phrases[i] = $0; save() } }))
                }
                .onDelete { phrases.remove(atOffsets: $0); save() }
                .onMove { phrases.move(fromOffsets: $0, toOffset: $1); save() }
                if phrases.count < QuickPhrases.limit {
                    TextField("Add a phrase", text: $draft)
                        .focused($adding)
                        .submitLabel(.done)
                        .onSubmit(add)
                }
            } footer: {
                Text(sends ? "Hold Send, slide up to a phrase and let go to send it."
                           : "Hold Send, slide up to a phrase and let go to put it in the message.")
            }
            Section {
                Toggle("Send Right Away", isOn: $sends)
                    .toggleStyle(.binySwitch)
            }
            if raw != nil {
                Section {
                    Button("Restore Defaults") {
                        raw = nil
                        phrases = QuickPhrases.defaults
                    }
                }
            }
        }
        .navigationTitle("Quick Phrases")
        .toolbar { EditButton() }
        .onAppear { phrases = QuickPhrases.decode(raw) }
    }

    private func add() {
        let t = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        phrases.append(t)
        draft = ""
        save()
        adding = phrases.count < QuickPhrases.limit
    }

    private func save() { raw = QuickPhrases.encode(phrases) }
}
