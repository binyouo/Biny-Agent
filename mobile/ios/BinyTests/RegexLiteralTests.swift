import XCTest
@testable import Biny

/// Every `try! NSRegularExpression(pattern: #"…"#)` in the app is a launch
/// crash waiting for its first use when ICU rejects the pattern. Swift's
/// `Regex` reads `\u{1B}`; ICU wants `\x{1B}`. Moving `stripANSI` from one to
/// the other kept the Swift spelling, and any thread whose user message held
/// pasted terminal colours crashed the app as it opened (X: @Alex540545947).
final class RegexLiteralTests: XCTestCase {
    func testEveryLiteralPatternCompiles() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny")
        let literal = try NSRegularExpression(pattern: #"NSRegularExpression\(\s*pattern:\s*(#+)"(.*?)"\1"#)
        var bad: [String] = []
        var checked = 0
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        while let url = files?.nextObject() as? URL {
            guard url.pathExtension == "swift", let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            let ns = text as NSString
            for m in literal.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                let pattern = ns.substring(with: m.range(at: 2))
                checked += 1
                if (try? NSRegularExpression(pattern: pattern)) == nil {
                    let line = ns.substring(to: m.range.location).filter { $0 == "\n" }.count + 1
                    bad.append("\(url.lastPathComponent):\(line) \(pattern)")
                }
            }
        }
        XCTAssertGreaterThan(checked, 30, "the app's regex literals weren't found under \(sources.path)")
        XCTAssertEqual(bad, [], "ICU rejects these patterns, so their try! crashes")
    }

    func testStripANSI() {
        XCTAssertEqual(MessageText.stripANSI("\u{1B}[31mred\u{1B}[0m plain"), "red plain")
        XCTAssertEqual(MessageText.stripANSI("no codes"), "no codes")
    }
}
