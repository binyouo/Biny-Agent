import XCTest
@testable import Biny

final class NativeHighlighterTests: XCTestCase {
    func testHighlightsMainstreamLanguagesAndColorsTokens() {
        let ts = """
        // Comment line
        export async function fetchUser(id: number): Promise<User> {
            const label = "hello world";
            return { id, name: label };
        }
        """
        let dark = NativeHighlighter.highlight(ts, language: "typescript", dark: true)
        XCTAssertNotNil(dark)
        XCTAssertEqual(String(dark!.characters), ts)
        XCTAssertGreaterThan(dark!.runs.count, 5, "expected multiple syntax-colored runs")

        let light = NativeHighlighter.highlight(ts, language: "ts", dark: false)
        XCTAssertNotNil(light)
        XCTAssertEqual(String(light!.characters), ts)

        let py = "# comment\ndef fib(n: int) -> int:\n    return 1 if n <= 1 else fib(n - 1)\n"
        XCTAssertNotNil(NativeHighlighter.highlight(py, language: "python", dark: true))

        let diff = "@@ -1,2 +1,2 @@\n-old line\n+new line\n"
        XCTAssertNotNil(NativeHighlighter.highlight(diff, language: "diff", dark: true))

        let json = "{\"ok\": true, \"count\": 42}"
        XCTAssertNotNil(NativeHighlighter.highlight(json, language: "json", dark: true))

        // Unknown exotic language returns nil so Highlightr handles fallback
        XCTAssertNil(NativeHighlighter.highlight("main = putStrLn \"hi\"", language: "haskell", dark: true))
    }

    func test20KBTypeScriptSpeed() {
        let block = """
        // Process reconciliation step
        export async function reconcile(prev: ThreadState, snap: Snapshot): Promise<number> {
            const count = 42;
            const msg = "snapshot merged";
            return prev.items.length + count;
        }
        """
        let big = String(repeating: block + "\n", count: 105) // ~20 KB
        _ = NativeHighlighter.highlight(big, language: "typescript", dark: true)
        var nativeTimes: [Double] = []
        var runs = 0
        for _ in 0..<5 {
            let t0 = CFAbsoluteTimeGetCurrent()
            let out = NativeHighlighter.highlight(big, language: "typescript", dark: true)
            nativeTimes.append((CFAbsoluteTimeGetCurrent() - t0) * 1000.0)
            runs = out?.runs.count ?? 0
            XCTAssertNotNil(out)
        }
        nativeTimes.sort()
        print(String(format: "I4b_NativeHighlighter_20KB_TS | p50=%.3f ms | runs=%d", nativeTimes[nativeTimes.count / 2], runs))
    }
}
