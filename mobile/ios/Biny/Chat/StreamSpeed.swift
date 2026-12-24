import Foundation

/// How fast the running reply is coming in, for the Working capsule
/// (Discord: ɴᴇᴋᴏ). The server counts tokens only when a step ends, so
/// while it streams this estimates them from the text and thinking that
/// arrive: a CJK character is about one token, other text about four
/// characters to one. The rate is over the last few seconds; with nothing
/// streamed in that time (a tool running, waiting on the model) there is
/// none, and the capsule shows only the elapsed time.
struct StreamSpeed {
    static let window: TimeInterval = 3

    private var samples: [(at: Date, tokens: Double)] = []
    /// When the current burst of text began: a rate is never taken over
    /// time before the first token of it.
    private var burstStart: Date?

    mutating func note(_ text: String, at now: Date = Date()) {
        let n = Self.tokens(in: text)
        guard n > 0 else { return }
        if let last = samples.last, now.timeIntervalSince(last.at) > Self.window {
            samples.removeAll()
            burstStart = nil
        }
        if burstStart == nil { burstStart = now }
        samples.append((now, n))
        let cut = now.addingTimeInterval(-Self.window)
        if let i = samples.firstIndex(where: { $0.at >= cut }), i > 0 { samples.removeFirst(i) }
    }

    mutating func reset() {
        samples.removeAll()
        burstStart = nil
    }

    /// Tokens a second at `now`; nil when nothing came in the last window,
    /// or the burst is too young to say.
    func rate(at now: Date = Date()) -> Double? {
        guard let start = burstStart, let last = samples.last, now.timeIntervalSince(last.at) <= Self.window else { return nil }
        let from = max(start, now.addingTimeInterval(-Self.window))
        let span = now.timeIntervalSince(from)
        guard span >= 0.5 else { return nil }
        let sum = samples.reduce(0.0) { $1.at >= from ? $0 + $1.tokens : $0 }
        return sum / span
    }

    static func tokens(in text: String) -> Double {
        var n = 0.0
        for s in text.unicodeScalars {
            switch s.value {
            case 0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0x20000...0x2FFFF:
                n += 1
            default:
                n += 0.25
            }
        }
        return n
    }
}
