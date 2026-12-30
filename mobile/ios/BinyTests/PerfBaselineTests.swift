import XCTest
@testable import Biny

/// PR-0 Reproducible Performance Baseline — iOS Native (Swift)
///
/// ZERO behavior change. Measures actual `@MainActor` hot paths in production Swift
/// code (`MarkdownSplitter`, `CJKStrong`) on deterministic heavy workloads.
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

        print("\n=== IOS BASELINE RESULTS ===")
        for r in results {
            print("\(r.id) | \(r.name) | p50=\(r.p50Ms)ms p95=\(r.p95Ms)ms mean=\(r.meanMs)ms max=\(r.maxMs)ms | \(r.note)")
        }
    }
}
