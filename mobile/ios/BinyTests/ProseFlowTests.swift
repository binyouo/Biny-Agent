@testable import Biny
import SwiftUI
import XCTest

@MainActor
final class ProseFlowTests: XCTestCase {
    private let para = "流畅的关键不是某一个技巧，而是每一帧到底做了多少事。把一行字排好以后就不再动它。"

    /// A reply arriving `every` seconds, `chars` at a time; calls `each` on
    /// every frame.
    private func play(_ text: String, chars: Int, every: Double, _ each: (ProseFlow, Double) -> Void = { _, _ in }) -> ProseFlow {
        let f = ProseFlow()
        var t = 100.0, sent = 0, next = t
        f.set("", streaming: true, whole: false, native: true, typeSize: .large, now: t)
        while true {
            if sent < text.count, t >= next {
                sent = min(text.count, sent + chars)
                f.set(String(text.prefix(sent)), streaming: sent < text.count, whole: false, native: true, typeSize: .large, now: t)
                next += every
            }
            t += 1.0 / 60
            f.tick(1.0 / 60, now: t)
            each(f, t)
            if f.settled || t > 160 { return f }
        }
    }

    func testAReplyComesOutWholeAndSettles() {
        let text = "\(para)\n\n- one\n- two **bold**\n\n```swift\nlet a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend."
        let f = play(text, chars: 7, every: 0.1)
        XCTAssertTrue(f.settled)
        XCTAssertEqual(f.rows.map(\.block.text), MarkdownSplitter.split(text).map(\.text))
        XCTAssertTrue(f.rows.allSatisfy { $0.show == .done })
    }

    // MARK: links

    /// What is out of a block drawn by us.
    private func out(_ live: ProseLive) -> String { String(decoding: Array(live.doc.string.utf16).prefix(Int(live.ink.front.rounded(.up))), as: UTF16.self) }

    /// Wherever the chunks end, what shows only ever gets longer: a link is
    /// not seen as its source first, nor gets its icon once it is out.
    func testALinkIsNeverSeenHalfWritten() {
        for text in ["改动写在[发布说明](https://one.invalid/notes)里，细节看 [the ledger notes](https://two.invalid/wiki/Foo_(bar) \"a title\")，还有 https://one.invalid/a 和 <https://two.invalid/b>。",
                     "[Biny](https://one.invalid) first, **[bold](https://two.invalid/x)** after.",
                     "- [one](https://one.invalid/1)：第一条\n- [two](https://two.invalid/2)：第二条"] {
            for chars in 1...17 {
                var last = "", seen = 0
                let f = play(text, chars: chars, every: 0.05) { f, _ in
                    for row in f.rows where row.block.id == 0 {
                        guard let live = row.prose else {
                            if case .cut(let shown, _) = row.show { XCTFail("\(chars) at a time: the old way at \(shown.debugDescription)") }
                            continue
                        }
                        seen += 1
                        let now = self.out(live)
                        if !now.hasPrefix(last) { XCTFail("\(chars) at a time: \(last.debugDescription) went to \(now.debugDescription)") }
                        last = now
                    }
                }
                XCTAssertTrue(f.settled)
                XCTAssertGreaterThan(seen, 10)
            }
        }
    }

    func testWhatLooksLikeALinkComesOutWhenTheReplyEnds() {
        let f = ProseFlow()
        f.set("see [the not", streaming: true, whole: false, native: true, typeSize: .large, now: 0)
        for i in 1...60 { f.tick(1.0 / 60, now: Double(i) / 60) }
        XCTAssertEqual(f.liveBlock(0).map(out), "see")
        f.set("see [the not", streaming: false, whole: false, native: true, typeSize: .large, now: 1)
        XCTAssertEqual(f.liveBlock(0)?.doc.string, "see [the not")
        for i in 61...180 { f.tick(1.0 / 60, now: Double(i) / 60) }
        XCTAssertTrue(f.settled)
    }

    /// Every finished reply scrolled in has one of these: it does nothing.
    func testAReplyThatStandsHasNoFlowUntilItGoesOn() {
        let f = ProseFlow()
        f.start(para, streaming: false, whole: true, native: true, typeSize: .large)
        XCTAssertFalse(f.started)
        XCTAssertTrue(f.rows.isEmpty)
        // It goes on after all: what stood stands, and nothing comes in twice.
        f.start(para, streaming: true, whole: true, native: true, typeSize: .large)
        XCTAssertTrue(f.started)
        XCTAssertEqual(f.out, para.count)
        XCTAssertEqual(f.rows.map(\.block.text), [para])
        // One that just arrived whole still flows in.
        let g = ProseFlow()
        g.start(para, streaming: false, whole: false, native: true, typeSize: .large)
        XCTAssertTrue(g.started)
        XCTAssertFalse(g.settled)
    }

    func testTheFrontNeverGoesBackNorJumps() {
        var last = 0, biggest = 0
        _ = play(String(repeating: para, count: 6), chars: 12, every: 0.1) { f, _ in
            XCTAssertGreaterThanOrEqual(f.out, last)
            biggest = max(biggest, f.out - last)
            last = f.out
        }
        XCTAssertLessThanOrEqual(biggest, 5)
    }

    func testItMovesOnEveryFrameBetweenArrivals() {
        var fronts: [Double] = []
        _ = play(String(repeating: para, count: 6), chars: 20, every: 0.25) { f, _ in
            if let live = f.liveBlock(0) { fronts.append(live.ink.front) }
        }
        let middle = fronts.dropFirst(60).dropLast(60)
        let still = zip(middle, middle.dropFirst()).filter { $0 == $1 }.count
        XCTAssertLessThan(Double(still) / Double(middle.count), 0.1)
    }

    /// The translate mark under a paragraph comes with the block after it:
    /// a moment later it would push that one down.
    func testABlockIsWrittenAsSoonAsTheNextShows() {
        var most = 0
        _ = play("\(para)\n\n\(para)\n\n```swift\nlet a = 1\n```\n\nend.", chars: 9, every: 0.1) { f, _ in
            most = max(most, f.rows.count)
            XCTAssertTrue(f.rows.dropLast().allSatisfy(\.written))
            // Its text still coming up, nothing goes under it.
            if let last = f.rows.last, let live = last.prose, live.ink.front < Double(live.doc.units) { XCTAssertFalse(last.written) }
        }
        XCTAssertEqual(most, 4)
    }

    func testAWholeReplyIsOutAtOnceWhenItWasThere() {
        let f = ProseFlow()
        f.set("\(para)\n\nsecond", streaming: false, whole: true, native: true, typeSize: .large, now: 1)
        XCTAssertTrue(f.settled)
        XCTAssertEqual(f.rows.count, 2)
    }

    func testAReplyThatLandsWholeFlowsInQuickly() {
        let f = ProseFlow()
        f.set(String(repeating: para + "\n\n", count: 40), streaming: false, whole: false, native: true, typeSize: .large, now: 1)
        XCTAssertFalse(f.settled)
        var t = 1.0
        while !f.settled, t < 5 { t += 1.0 / 60; f.tick(1.0 / 60, now: t) }
        XCTAssertTrue(f.settled)
        XCTAssertLessThan(t, 2.0)
        XCTAssertEqual(f.rows.count, 40)
    }

    func testAReplyThatGoesOnAfterItStoodKeepsWhatIsOut() {
        let f = ProseFlow()
        f.set(para, streaming: false, whole: true, native: true, typeSize: .large, now: 1)
        XCTAssertTrue(f.settled)
        f.set(para + "再来一句。", streaming: false, whole: false, native: true, typeSize: .large, now: 2)
        XCTAssertFalse(f.settled)
        XCTAssertGreaterThanOrEqual(f.out, para.count)
        XCTAssertLessThan(f.out, para.count + 5)
    }

    func testTheEndComesUpWhenNothingFollows() {
        let f = ProseFlow()
        f.set("", streaming: true, whole: false, native: true, typeSize: .large, now: 1)
        f.set(para, streaming: true, whole: false, native: true, typeSize: .large, now: 1)
        var t = 1.0
        for _ in 0..<150 { t += 1.0 / 60; f.tick(1.0 / 60, now: t) }
        XCTAssertEqual(f.liveBlock(0)?.ink.whole, true)
        XCTAssertFalse(f.settled)
        XCTAssertFalse(f.busy)
        // More of it: what stood stays whole, the new part fades.
        f.set(para + para, streaming: true, whole: false, native: true, typeSize: .large, now: t)
        for _ in 0..<6 { t += 1.0 / 60; f.tick(1.0 / 60, now: t) }
        let ink = f.liveBlock(0)!.ink
        XCTAssertEqual(ink.alpha(Double(para.utf16.count) - 1), 1)
        XCTAssertGreaterThan(ink.front, Double(para.utf16.count))
        XCTAssertLessThan(ink.alpha(ink.front - 1), 0.1)
    }

    func testAParagraphThatTurnsIntoATableGoesOnFromWhereItWas() {
        let f = ProseFlow()
        var t = 1.0
        f.set("| name | value |\n|---", streaming: true, whole: true, native: true, typeSize: .large, now: t)
        XCTAssertNotNil(f.liveBlock(0))
        f.set("| name | value |\n|---|---|\n| a | b |", streaming: true, whole: false, native: true, typeSize: .large, now: t)
        XCTAssertNil(f.liveBlock(0))
        XCTAssertGreaterThan(f.out, 15)
        for _ in 0..<120 { t += 1.0 / 60; f.tick(1.0 / 60, now: t) }
        XCTAssertEqual(f.rows.last?.shown.text, "| name | value |\n|---|---|\n| a | b |")
    }

    func testClosingBoldMarksKeepTheFrontInsideTheText() {
        let f = ProseFlow()
        f.set("see **bold", streaming: true, whole: true, native: true, typeSize: .large, now: 1)
        f.set("see **bold**", streaming: true, whole: false, native: true, typeSize: .large, now: 1.1)
        XCTAssertEqual(f.liveBlock(0)?.doc.string, "see bold")
        XCTAssertEqual(f.liveBlock(0)?.ink.front, 8)
    }

    func testTheInkOnlyEverDarkens() {
        var ink = ProseInk()
        var last = [Double](repeating: 0, count: 60)
        func check() {
            for u in 0..<60 {
                let a = ink.alpha(Double(u))
                XCTAssertGreaterThanOrEqual(a, last[u] - 1e-9, "unit \(u)")
                last[u] = a
            }
        }
        for i in 1...40 { ink.move(to: Double(i)); check() }
        for _ in 0..<8 { ink.close(1.0 / 60); check() }
        for i in 41...55 { ink.move(to: Double(i)); ink.close(1.0 / 60); check() }
        for _ in 0..<40 { ink.close(1.0 / 60); check() }
        XCTAssertTrue(ink.whole)
        XCTAssertEqual(ink.alpha(54), 1)
    }

    func testThePaceSpreadsTextUntilTheNext() {
        var p = ProsePace(), t = 0.0, pending = 0.0
        var longest = 0.0, still = 0.0
        for i in 0..<600 {
            if i % 12 == 0 { p.arrived(at: t); pending += 10 }
            let n = p.step(1.0 / 60, at: t, pending: pending)
            pending -= n
            t += 1.0 / 60
            if i > 120 { still = n < 0.05 ? still + 1 : 0; longest = max(longest, still) }
        }
        XCTAssertLessThan(longest, 3)
        XCTAssertLessThan(pending, 14)
    }
}
