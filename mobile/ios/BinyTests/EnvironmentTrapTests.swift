import XCTest

/// `@Environment(SomeModel.self) var x` force-unwraps the object, and SwiftUI
/// can update a view in a hosting context the environment hasn't reached:
/// an iPad going to the Home Screen resizes the window for its snapshot, and
/// a bar's hosting view (safeAreaBar, the navigation bar) updates first. The
/// app crashed in the background that way twice (AppModel, build
/// 202611051829; ThreadModel in TurnStatusCapsules, 2026-11-19). Read an
/// object as optional, use `@AppEnvironment`, or hand it in.
final class EnvironmentTrapTests: XCTestCase {
    func testNoForceUnwrappedEnvironmentObjects() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny")
        let pattern = try NSRegularExpression(pattern: #"@Environment\(\s*[A-Z][A-Za-z0-9_.]*\.self\s*\)\s*(?:private\s+|fileprivate\s+)?var\s+\w+\s*(?::\s*([^\n=]+))?"#)
        var offenders: [String] = []
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        var scanned = 0
        while let url = files?.nextObject() as? URL {
            guard url.pathExtension == "swift", let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            scanned += 1
            for (n, line) in text.components(separatedBy: "\n").enumerated() {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                guard !trimmed.hasPrefix("//") else { continue }
                let range = NSRange(line.startIndex..., in: line)
                guard let m = pattern.firstMatch(in: line, range: range) else { continue }
                let type = Range(m.range(at: 1), in: line).map { line[$0].trimmingCharacters(in: .whitespaces) } ?? ""
                if !type.hasSuffix("?") {
                    offenders.append("\(url.lastPathComponent):\(n + 1): \(trimmed)")
                }
            }
        }
        XCTAssertGreaterThan(scanned, 50, "the app's sources weren't found at \(sources.path)")
        XCTAssertEqual(offenders, [], "force-unwrapped environment objects")
    }
}
