import XCTest

/// On iOS 17.0–17.1 a hosting view torn down while a `PhaseAnimator` runs
/// crashes the app: the animator, told its animation was removed, starts
/// its next phase on the graph being destroyed (exclusivity violation in
/// GraphHost). A navigation bar rebuilds its title's hosting view when the
/// phone turns, so the waiting dot in an agent's title crashed an iPhone on
/// 17.1.1 as the computer's screen over it was turned sideways (Discord:
/// jym, build 202611241624). Loop with Core Animation (`PulseRing`,
/// `BreathingDot`) or a plain `repeatForever` instead.
final class PhaseAnimatorTrapTests: XCTestCase {
    func testNoPhaseAnimators() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny")
        var offenders: [String] = []
        var scanned = 0
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        while let url = files?.nextObject() as? URL {
            guard url.pathExtension == "swift", let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            scanned += 1
            for (n, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? ""
                if code.contains("PhaseAnimator(") || code.contains(".phaseAnimator(") {
                    offenders.append("\(url.lastPathComponent):\(n + 1): \(line.trimmingCharacters(in: .whitespaces))")
                }
            }
        }
        XCTAssertGreaterThan(scanned, 50, "the app's sources weren't found at \(sources.path)")
        XCTAssertEqual(offenders, [], "PhaseAnimator crashes iOS 17.0–17.1 when its hosting view goes")
    }
}
