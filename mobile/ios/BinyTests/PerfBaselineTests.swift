import XCTest
@testable import Biny

/// PR-0 Reproducible Performance Baseline — iOS Native (Swift)
///
/// ZERO behavior change. Measures actual `@MainActor` hot paths in production Swift
/// code (`HerdrQuote.cites`, `AgentChatGroup`, `CommandRuns`, `MarkdownSplitter`,
/// `CJKStrong`, `ANSIText`) on deterministic heavy workloads.
///
/// Run:
///   cd ios-native && xcodegen generate && \
///   TEST_RUNNER_BINY_PERF_BASELINE=1 xcodebuild test -project Biny.xcodeproj -scheme Biny \
///     -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
///     -only-testing:BinyTests/PerfBaselineTests
@MainActor
final class PerfBaselineTests: XCTestCase {

    private struct Result {
        let id: String
        let name: String
        let iters: Int
        let p50Ms: Double
        let p95Ms: Double
        let meanMs: Double
        let maxMs: Double
        let note: String
    }

    private func measureBench(_ id: String, _ name: String, warmup: Int, iters: Int, note: String = "", _ body: (Int) -> Void) -> Result {
        for i in 0..<warmup { body(-1 - i) }
        var samples: [Double] = []
        samples.reserveCapacity(iters)
        for i in 0..<iters {
            let t0 = ContinuousClock.now
            body(i)
            let dt = t0.duration(to: .now)
            let ms = Double(dt.components.seconds) * 1000.0 + Double(dt.components.attoseconds) / 1e15
            samples.append(ms)
        }
        let sorted = samples.sorted()
        let pct: (Double) -> Double = { p in sorted[min(sorted.count - 1, Int(Double(sorted.count - 1) * p))] }
        let mean = sorted.reduce(0, +) / Double(max(sorted.count, 1))
        let r3: (Double) -> Double = { ($0 * 1000.0).rounded() / 1000.0 }
        return Result(id: id, name: name, iters: iters, p50Ms: r3(pct(0.5)), p95Ms: r3(pct(0.95)), meanMs: r3(mean), maxMs: r3(sorted.last ?? 0), note: note)
    }

    func testRunIOSBaseline() throws {
        guard ProcessInfo.processInfo.environment["BINY_PERF_BASELINE"] == "1" else {
            throw XCTSkip("Set TEST_RUNNER_BINY_PERF_BASELINE=1 to run baseline")
        }

        var results: [Result] = []

        // Build 400-item Herdr transcript with 20 quoted user replies referencing an early assistant message
        let bodyPara = String(repeating: "The **reconciliation** pipeline validates every `activePath` transition against the ledger before committing to SQLite. ", count: 12)
        var items: [HerdrChatItem] = []
        items.reserveCapacity(400)
        for i in 0..<400 {
            if i % 20 == 19 {
                let quote = "unique marker phrase from assistant turn 10 about reconciliation latency"
                let text = HerdrQuote.compose(quote, message: "Can we optimize this path further?")
                items.append(HerdrChatItem(.object(["id": .string("u-\(i)"), "kind": .string("user"), "text": .string(text)]))!)
            } else {
                let extra = i == 10 ? " unique marker phrase from assistant turn 10 about reconciliation latency." : " turn=\(i)."
                items.append(HerdrChatItem(.object(["id": .string("a-\(i)"), "kind": .string("assistant"), "text": .string(bodyPara + extra)]))!)
            }
        }

        // I1a: HerdrQuote.cites cold (first pass parses SelectableText.styled(markdown)) & warm (shownCache populated, still O(N^2 * L) Cite.flat + contains)
        results.append(measureBench("I1a", "HerdrQuote.cites(400 items, 20 quotes — cold shownCache)", warmup: 0, iters: 1, note: "Runs synchronously inside AgentPaneView.body") { _ in
            let cites = HerdrQuote.cites(in: items, paneID: "pane-1")
            XCTAssertEqual(cites.count, 20)
        })
        results.append(measureBench("I1b", "HerdrQuote.cites(400 items, 20 quotes — warm shownCache)", warmup: 1, iters: 10, note: "Still O(N^2 * L) Cite.flat + contains on EVERY body redraw!") { _ in
            let cites = HerdrQuote.cites(in: items, paneID: "pane-1")
            XCTAssertEqual(cites.count, 20)
        })

        // I1c: Full AgentPaneView.transcript body computations (8 full-list passes per SwiftUI redraw!)
        let split = 340
        results.append(measureBench("I1c", "AgentPaneView.body full per-redraw compute (8 passes, 400 items)", warmup: 1, iters: 10, note: "turn + ends + held + marks + 2x grouping + CommandRuns + HerdrQuote.cites") { _ in
            let turn = AgentChatGroup.turn(items, sending: [], opening: [])
            let ends = AgentTurnEnd.ends(turn, working: true)
            let held = AgentChatGroup.held(turn, working: true)
            let marks = AgentRail.marks(items, sending: [], all: nil)
            let g1 = AgentChatGroup.grouping(items[..<split])
            let g2 = AgentChatGroup.grouping(items[split...])
            let runs = CommandRuns(items)
            let cites = HerdrQuote.cites(in: Array(items), paneID: "pane-1")
            XCTAssertGreaterThan(g1.count + g2.count + ends.count + held.count + marks.count + runs.run.count + cites.count, 0)
        })

        // I2: Streaming MarkdownSplitter.split + CJKStrong.rescue on 20 KB CJK+English reply (per delta)
        let md20k = String(repeating: "## 性能优化章节\n\n这里是**关键结论。**继续说明与 `inline_code` 和普通英文段落。\n\n```swift\nfunc compute(_ x: Int) -> Int { x * 2 }\n```\n\n", count: 160)
        results.append(measureBench("I2a", "MarkdownSplitter.split(20 KB streaming, per delta)", warmup: 3, iters: 30) { i in
            let blocks = MarkdownCache.blocks(md20k + "tok\(i)", streaming: true)
            XCTAssertFalse(blocks.isEmpty)
        })
        results.append(measureBench("I2b", "CJKStrong.rescue(20 KB CJK markdown)", warmup: 3, iters: 30) { _ in
            let out = CJKStrong.rescue(md20k)
            XCTAssertFalse(out.isEmpty)
        })

        // I3: ANSIText.parse + ANSIText.strip on a 50-line x 140-col ANSI+CJK terminal screen
        let ansiLine = "\u{1B}[38;5;75m│\u{1B}[0m \u{1B}[1m构建进度\u{1B}[0m: \u{1B}[32m✓\u{1B}[0m server-go/internal/threadshttp/search.go — \u{1B}[33m26.3ms\u{1B}[0m (83,618 allocs) ████████████░░░░\n"
        let ansiScreen = String(repeating: ansiLine, count: 50)
        results.append(measureBench("I3a", "ANSIText.parse(50x140 CJK+ANSI screen)", warmup: 2, iters: 20) { _ in
            let attr = ANSIText.parse(ansiScreen)
            XCTAssertFalse(attr.characters.isEmpty)
        })
        results.append(measureBench("I3b", "ANSIText.strip(50x140 via full AttributedString)", warmup: 2, iters: 20, note: "Builds full AttributedString just to strip escapes") { _ in
            let plain = ANSIText.strip(ansiScreen)
            XCTAssertFalse(plain.isEmpty)
        })

        print("\n=== IOS BASELINE RESULTS ===")
        for r in results {
            print("\(r.id) | \(r.name) | p50=\(r.p50Ms)ms p95=\(r.p95Ms)ms mean=\(r.meanMs)ms max=\(r.maxMs)ms | \(r.note)")
        }
    }
}
