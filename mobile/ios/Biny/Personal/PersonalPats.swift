// "你拍了拍 Biny": a double tap on her face leaves a small centered line in
// the conversation, where it happened, as a messenger does (Discord: Alex,
// "拍一拍biny后立刻在对话中用小字居中显示拍了biny，模仿微信"). The pats are
// kept per conversation in UserDefaults and on the Mac (metadata.pats,
// POST /api/threads/:id/pat), so a pat on one phone shows on the others
// ("拍了拍biny的小字提醒也要实现多端同步").

import SwiftUI

@MainActor @Observable
final class PersonalPats {
    static let shared = PersonalPats()

    private static let key = "personal.pats"
    /// Older ones scroll out of reach long before this many pile up.
    private static let cap = 40

    private(set) var byThread: [String: [Date]]

    private init() {
        let raw = UserDefaults.standard.dictionary(forKey: Self.key) as? [String: [Double]] ?? [:]
        byThread = raw.mapValues { $0.map(Date.init(timeIntervalSince1970:)) }
    }

    func dates(_ thread: String) -> [Date] { byThread[thread] ?? [] }

    /// A pat on her face, now. Taps a moment apart are one pat.
    func add(_ thread: String, at now: Date = Date()) {
        var list = byThread[thread] ?? []
        if let last = list.last, now.timeIntervalSince(last) < 3 { return }
        list.append(now)
        byThread[thread] = Array(list.suffix(Self.cap))
        save()
    }

    /// The pats the Mac keeps for the thread (epoch ms), from another
    /// device or this one, joined with this phone's: a pat within a moment
    /// of one already here is that one.
    func merge(_ thread: String, ms: [Double]) {
        guard !ms.isEmpty else { return }
        let joined = Self.joined(byThread[thread] ?? [], ms.map { Date(timeIntervalSince1970: $0 / 1000) })
        guard joined != byThread[thread] ?? [] else { return }
        byThread[thread] = Array(joined.suffix(Self.cap))
        save()
    }

    nonisolated static func joined(_ mine: [Date], _ theirs: [Date]) -> [Date] {
        var out = mine.sorted()
        for d in theirs where !out.contains(where: { abs($0.timeIntervalSince(d)) < 3 }) {
            out.append(d)
        }
        return out.sorted()
    }

    private func save() {
        UserDefaults.standard.set(byThread.mapValues { $0.map(\.timeIntervalSince1970) }, forKey: Self.key)
    }

    /// Where the pats go: each above the first message after it that draws
    /// something, or after the last one. A pat from before the first message
    /// at hand belongs to a page not loaded, and is left out.
    struct Placed: Sendable {
        var above: [String: [Date]] = [:]
        var tail: [Date] = []
        static let none = Placed()
        func lines(above id: String) -> [Date] { above[id] ?? [] }
    }

    nonisolated static func placed(_ messages: some Collection<ChatMessage>, pats: [Date]) -> Placed {
        guard !pats.isEmpty else { return .none }
        let drawn = messages.filter { !$0.metadata.isCompactionSummary && !$0.isSilentReply && !$0.isHiddenRepeat && !$0.isBlankInPersonalChat }
        guard let first = drawn.first else { return Placed(tail: pats) }
        var above: [String: [Date]] = [:]
        var tail: [Date] = []
        var i = drawn.startIndex
        for p in pats.sorted() where p >= first.createdAt {
            while i < drawn.endIndex, drawn[i].createdAt <= p { i = drawn.index(after: i) }
            if i < drawn.endIndex { above[drawn[i].id, default: []].append(p) } else { tail.append(p) }
        }
        return Placed(above: above, tail: tail)
    }
}

/// A run of pat lines.
struct PersonalPatLines: View {
    let count: Int
    var body: some View {
        ForEach(0..<count, id: \.self) { _ in PersonalPatLine() }
    }
}

/// The line itself: small and centered, like the time stamps.
struct PersonalPatLine: View {
    var body: some View {
        Text("You patted Biny")
            .font(.caption)
            .foregroundStyle(Theme.Personal.mutedOnPage)
            .frame(maxWidth: .infinity)
            .accessibilityAddTraits(.isStaticText)
    }
}
