// The personal conversation reads like a messenger, not a work log:
// Biny's words sit in left bubbles and the reader's in right ones, and a
// centered time marks where the day picks up again. Like a person texting,
// she shows no work and no half-written words: a murmur by her badge while
// she's at it, then each message whole.

import SwiftUI

extension EnvironmentValues {
    /// Set by the personal home: the conversation draws in the messenger look.
    @Entry var personalChat = false
}

/// "Today 07:30" between turns that are far apart.
struct PersonalStamp: View {
    let date: Date

    /// A stamp opens the conversation and any message after a quiet half
    /// hour; the messages in between share it. Only messages that draw
    /// something count: a stamp over an empty row reads as a stray time.
    static func stamped(_ messages: some Collection<ChatMessage>) -> Set<String> {
        var out: Set<String> = []
        var last: Date?
        for m in messages where !m.metadata.isCompactionSummary && !m.isSilentReply && !m.isHiddenRepeat && !m.isBlankInPersonalChat {
            if last.map({ m.createdAt.timeIntervalSince($0) > 30 * 60 }) ?? true { out.insert(m.id) }
            last = m.createdAt
        }
        return out
    }

    static func label(_ date: Date, now: Date = Date()) -> String {
        let cal = Calendar.current
        let time = date.formatted(date: .omitted, time: .shortened)
        if cal.isDateInToday(date) { return String(localized: "Today \(time)") }
        if cal.isDateInYesterday(date) { return String(localized: "Yesterday \(time)") }
        if let d = cal.dateComponents([.day], from: date, to: now).day, d < 7 {
            return date.formatted(.dateTime.weekday(.wide)) + " " + time
        }
        return date.formatted(.dateTime.month(.abbreviated).day()) + " " + time
    }

    var body: some View {
        Text(Self.label(date))
            .font(.caption.weight(.medium))
            .foregroundStyle(Theme.Personal.mutedOnPage)
            .frame(maxWidth: .infinity)
            .padding(.top, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Biny's bubble: the regular glass, flat on the page. `fill` stretches it
/// to the column, so a card under it (a routine she just made) lines up
/// with it edge to edge.
struct PersonalBubble: ViewModifier {
    var fill = false
    /// Her speaker, in the bubble's bottom-right corner on a line of its
    /// own, so a full last line of text never runs under it. (Not in the
    /// gutter: the jump-to-bottom button floats there.)
    var accessory: AnyView?

    func body(content: Content) -> some View {
        content
            .foregroundStyle(Theme.Personal.ink)
            .padding(.bottom, accessory == nil ? 0 : 18)
            .padding(.horizontal, 15)
            .padding(.vertical, 10)
            .frame(minWidth: accessory == nil ? nil : 64, maxWidth: fill ? .infinity : nil, alignment: .leading)
            .overlay(alignment: .bottomTrailing) {
                if let accessory {
                    accessory.padding(.trailing, 6).padding(.bottom, 2)
                }
            }
            .personalGlass(RoundedRectangle(cornerRadius: 20, style: .continuous), .regular, shadow: false)
            .padding(.trailing, 40)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What she mutters while a turn is under way, in a small glass bubble at
/// the top right of her badge, so the page has one Biny, not a second one
/// typing at the bottom. Quiet for the first moment, then a word or two
/// every few seconds, never the same one twice running. Reduced motion
/// keeps her quiet; her badge already says she's thinking.
struct PersonalMurmurBubble: View {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var murmur: String?

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if let murmur {
                Text(murmur)
                    .font(.footnote)
                    .foregroundStyle(Theme.Personal.ink)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .personalGlass(Capsule(), .regular, shadow: false)
                    .id(murmur)
                    .transition(.asymmetric(insertion: .scale(scale: 0.85, anchor: .bottomLeading).combined(with: .opacity), removal: .opacity))
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25), value: murmur)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
        .task(id: active && !reduceMotion) { await mutter() }
    }

    private func mutter() async {
        murmur = nil
        guard active, !reduceMotion else { return }
        let start = Date()
        var bag = PersonalMurmurs.Bag(language: PersonalMurmurs.language())
        var next = PersonalMurmurs.firstDelay
        while !Task.isCancelled {
            let wait = next - Date().timeIntervalSince(start)
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            if Task.isCancelled { return }
            let elapsed = Date().timeIntervalSince(start)
            murmur = bag.next(late: elapsed > PersonalMurmurs.lateAfter)
            next = elapsed + PersonalMurmurs.interval(after: elapsed, seed: bag.drawn)
        }
    }
}

/// What she says to herself while she works. Short, plain, no pep talk.
enum PersonalMurmurs {
    enum Language: Equatable { case en, zh, ja }

    static let firstDelay = 2.5
    /// After this she's clearly on something longer; the lines change.
    static let lateAfter = 15.0

    static func language(_ preferred: [String] = Locale.preferredLanguages) -> Language {
        let first = preferred.first ?? "en"
        if first.hasPrefix("zh") { return .zh }
        if first.hasPrefix("ja") { return .ja }
        return .en
    }

    static func lines(_ lang: Language, late: Bool) -> [String] {
        switch (lang, late) {
        case (.zh, false): ["嗯…", "我看一下", "稍等", "想想…", "让我理一理"]
        case (.zh, true): ["还在看", "有点绕", "再确认一下", "别急，在弄", "嗯…快了"]
        case (.ja, false): ["うーん…", "ちょっと見てみる", "少し待って", "考え中…", "整理してる"]
        case (.ja, true): ["まだ見てる", "ちょっとややこしい", "もう一回確認", "もう少し", "うん…"]
        case (.en, false): ["Hmm…", "Let me look", "One sec", "Thinking…", "Sorting it out"]
        case (.en, true): ["Still on it", "Bit tricky", "Double-checking", "Hang on", "Hmm, nearly"]
        }
    }

    /// Seconds until the next line: a little quicker at first, slower once
    /// the wait is long, jittered so it never ticks like a clock.
    static func interval(after elapsed: Double, seed: Int) -> Double {
        let base = elapsed > lateAfter ? 5.5 : 3.8
        let s = sin(Double(seed) * 12.9898) * 43758.5453
        return base + 1.6 * (s - floor(s))
    }

    /// Draws every line of a set in shuffled order before any comes back,
    /// and never repeats the line just shown — not even across a reshuffle
    /// or the switch to the later lines.
    struct Bag {
        let language: Language
        private var pending: [String] = []
        private var pendingLate = false
        private(set) var last: String?
        private(set) var drawn = 0

        init(language: Language) { self.language = language }

        mutating func next(late: Bool) -> String {
            if pending.isEmpty || pendingLate != late {
                pending = PersonalMurmurs.lines(language, late: late).shuffled()
                pendingLate = late
                if pending.count > 1, pending.last == last { pending.swapAt(0, pending.count - 1) }
            }
            let line = pending.removeLast()
            last = line
            drawn += 1
            return line
        }
    }
}

/// The small time under a reply: the clock alone today, the day too
/// before that (the desktop shows the clock beside the message's
/// actions, under its day divider).
struct ReplyTime: View {
    let date: Date

    static func label(_ date: Date, now: Date = Date()) -> String {
        Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : PersonalStamp.label(date, now: now)
    }

    var body: some View {
        Text(Self.label(date))
            .font(.caption2.monospacedDigit())
            .foregroundStyle(Theme.Text.tertiary)
            .accessibilityLabel(date.formatted(date: .abbreviated, time: .shortened))
    }
}
