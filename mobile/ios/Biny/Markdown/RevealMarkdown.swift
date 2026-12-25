// A reply that lands whole, or in big chunks, flows in instead of popping
// in: the text shows at a pace that clears what is pending within
// `catchUp` (and never slower than `minRate`), and the last few characters
// written are still fading in, so the end of the reply reads as ink
// settling. The desktop's markdown reveal does the same, a word at a time
// (mygo ui/markdown reveal.go); here the fade runs over the characters.

import SwiftUI

struct RevealMarkdown: View {
    let text: String
    /// The reply is still being written.
    var streaming = false
    var fromStart = true

    init(text: String, streaming: Bool = false, fromStart: Bool = true) {
        self.text = text
        self.streaming = streaming
        self.fromStart = fromStart
    }

    @PlainEffects private var plain

    var body: some View {
        if ProseFlow.enabled, !plain {
            FlowingMarkdown(text: text, streaming: streaming, fromStart: fromStart)
        } else {
            Reveal(text: text, streaming: streaming, fromStart: fromStart) { shown, live, tail in
                MarkdownText(text: shown, streaming: live, tail: tail)
            }
        }
    }
}

/// The pace of RevealMarkdown for any text view: `content` draws the part
/// shown so far (`live` while it is still being written or revealed) with
/// its last `tail` characters fading in (StreamTail). The thinking a reply
/// streams flows in through it too: DeepSeek sends it in bursts of a few
/// characters at uneven gaps, which popped in as they came.
struct Reveal<Content: View>: View {
    let text: String
    /// The text is still being written.
    var streaming = false
    let content: (_ shown: String, _ live: Bool, _ tail: Double) -> Content

    /// Visual effects off (or Reduce Motion): the text as it comes, no fade.
    @PlainEffects private var plain
    @State private var pace: Pace
    @State private var settled: Bool
    @State private var charCount: Int
    @State private var utf8Count: Int
    /// Caught up with a reply still being written: until more text comes
    /// every frame is the same one, so the clock stops (it ran at the
    /// display's rate, re-laying the whole reply, for as long as it streamed).
    @State private var idle = false

    typealias Pace = RevealPace

    /// `fromStart`: the reply just arrived and all of it flows in; else
    /// what is there shows and only what comes after flows.
    init(text: String, streaming: Bool = false, fromStart: Bool = true,
         @ViewBuilder content: @escaping (_ shown: String, _ live: Bool, _ tail: Double) -> Content) {
        self.text = text
        self.streaming = streaming
        self.content = content
        let count = text.count
        let n = Double(count)
        _charCount = State(initialValue: count)
        _utf8Count = State(initialValue: text.utf8.count)
        _pace = State(initialValue: .from(fromStart ? 0 : n, total: n, at: .now))
        _settled = State(initialValue: !fromStart && !streaming)
    }

    private static func slice(_ text: String, count limit: Int, cachedCount: Int, cachedUTF8: Int) -> String {
        if limit <= 0 { return "" }
        if limit >= cachedCount && text.utf8.count == cachedUTF8 { return text }
        guard let end = text.index(text.startIndex, offsetBy: limit, limitedBy: text.endIndex) else {
            return text
        }
        return end == text.endIndex ? text : String(text[..<end])
    }

    var body: some View {
        if plain {
            content(text, streaming, 0)
        } else {
            // StreamPacer.holding (the user types, or the main thread is
            // loaded): the reply shows as it stands, no clock, no fade.
            let hold = streaming && StreamPacer.holding
            TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: settled || idle || hold)) { ctx in
                // Caught up: all of what the pace knew. Not `text.count`: new
                // text is drawn once before onChange restarts the pace, and
                // would flash in whole for that frame.
                let total = Double(charCount)
                let shown: String = if settled {
                    text
                } else {
                    Self.slice(
                        text,
                        count: Int(idle || hold ? min(pace.total, total) : pace.shown(at: ctx.date)),
                        cachedCount: charCount,
                        cachedUTF8: utf8Count
                    )
                }
                #if DEBUG
                let _ = DevPerf.reveal(settled ? charCount : shown.count)
                #endif
                content(shown, streaming || !settled,
                        settled || hold ? 0 : RevealMarkdown.tail(pace, streaming: streaming, at: ctx.date))
            }
            .onChange(of: text) { _, new in
                let now = Date.now
                let count = new.count
                charCount = count
                utf8Count = new.utf8.count
                pace = .from(settled ? pace.total : pace.shown(at: now), total: Double(count), at: now)
                settled = false
                idle = false
            }
            .task(id: [pace.total, pace.rate, streaming ? 1 : 0]) {
                idle = false
                guard !streaming else {
                    let wait = pace.doneAt.timeIntervalSinceNow
                    if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                    if !Task.isCancelled { idle = true }
                    return
                }
                let wait = pace.doneAt.timeIntervalSinceNow + RevealMarkdown.settle
                if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                if !Task.isCancelled { settled = true }
            }
        }
    }
}

extension RevealMarkdown {
    static let catchUp = 0.38
    static let minRate = 240.0
    static let tail = 24.0
    static let settle = 0.3

    typealias Pace = RevealPace

    /// How many characters are still fading in at `t`: a full tail while
    /// the reply is written or revealed, closing over `settle` once done.
    static func tail(_ pace: Pace, streaming: Bool, at t: Date) -> Double {
        if streaming || t < pace.doneAt { return tail }
        return tail * max(0, 1 - t.timeIntervalSince(pace.doneAt) / settle)
    }
}

/// Where the reveal stood at `at`, and how fast it goes from there.
struct RevealPace: Equatable {
    var shown: Double
    var at: Date
    var rate: Double
    var total: Double

    func shown(at t: Date) -> Double { min(total, shown + max(0, t.timeIntervalSince(at)) * rate) }
    var doneAt: Date { at.addingTimeInterval(rate > 0 ? max(0, total - shown) / rate : 0) }

    /// A reveal of `total` characters from `shown`, at `t`.
    static func from(_ shown: Double, total: Double, at t: Date) -> RevealPace {
        RevealPace(shown: shown, at: t, rate: max(RevealMarkdown.minRate, (total - shown) / RevealMarkdown.catchUp), total: total)
    }
}

/// Fades in the last `tail` characters of a text, the newest faintest.
struct StreamTail: ViewModifier {
    let tail: Double

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *), tail > 0.5 {
            content.textRenderer(StreamTailRenderer(tail: tail))
        } else {
            content
        }
    }
}

@available(iOS 18.0, *)
struct StreamTailRenderer: TextRenderer {
    var tail: Double

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        var total = 0
        for line in layout { for run in line { total += run.count } }
        let from = Double(total) - tail
        var k = 0
        for line in layout {
            for run in line {
                if Double(k + run.count) <= from {
                    ctx.draw(run)
                    k += run.count
                    continue
                }
                for i in run.indices {
                    // 1 for the newest character, `tail` for the oldest still fading.
                    let d = Double(total - k)
                    let o = min(1, d / (tail + 1))
                    var c = ctx
                    c.opacity = o * o
                    c.draw(run[i])
                    k += 1
                }
            }
        }
    }
}
