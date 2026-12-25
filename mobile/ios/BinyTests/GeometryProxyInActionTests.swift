import XCTest

/// A `GeometryProxy` is good only while its reader's body runs. Read from an
/// action closure (`onChange`, `onAppear`, `onDisappear`, `task`) it can be
/// read after its graph moved on: as the computer's full-screen page turned
/// sideways and its Control picker came and went, the room's `onChange`
/// logged `g.safeAreaInsets` and SwiftUI faulted inside
/// `SafeAreaInsets.mergedInsets` (Discord: jym). Copy what the closure needs
/// into a `let` in the body, or a capture list, instead.
final class GeometryProxyInActionTests: XCTestCase {
    func testNoProxyReadsInActionClosures() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Biny")
        var offenders: [String] = []
        var scanned = 0
        let files = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        while let url = files?.nextObject() as? URL {
            guard url.pathExtension == "swift", let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            scanned += 1
            offenders += Self.offenders(in: Self.stripComments(text)).map { "\(url.lastPathComponent):\($0)" }
        }
        XCTAssertGreaterThan(scanned, 50, "the app's sources weren't found at \(sources.path)")
        XCTAssertEqual(offenders, [], "a GeometryProxy read in an action closure can fault once its graph is gone")
    }

    /// The scan finds what it should, and lets the body's own reads be.
    func testScanFindsTheTrap() {
        let bad = """
        GeometryReader { g in
            Color.clear
                .onChange(of: g.size, initial: true) { _, now in
                    print(now, g.safeAreaInsets.top)
                }
        }
        """
        let good = """
        GeometryReader { g in
            let insets = g.safeAreaInsets
            Color.clear
                .frame(width: g.size.width)
                .onChange(of: g.size, initial: true) { [top = insets.top] _, now in print(now, top) }
                .onAppear { print(insets.bottom) }
        }
        """
        XCTAssertEqual(Self.offenders(in: bad), ["3: .onChange reads g"])
        XCTAssertEqual(Self.offenders(in: good), [])
    }

    private static func stripComments(_ text: String) -> String {
        // A `//` after a space or at the start: not the one in "https://".
        text.replacingOccurrences(of: #"(?m)(^|\s)//.*$"#, with: "$1", options: .regularExpression)
    }

    /// `line: .modifier reads name` for every action closure inside a
    /// `GeometryReader { name in … }` that touches `name`.
    static func offenders(in text: String) -> [String] {
        // UTF-16 throughout, as NSRange counts: braces and newlines are
        // single units, so the offsets agree with the regex's.
        let units = Array(text.utf16)
        let all = NSRange(location: 0, length: units.count)
        var found: [String] = []
        let reader = try! NSRegularExpression(pattern: #"GeometryReader\s*\{\s*(\w+)\s+in"#)
        let action = try! NSRegularExpression(pattern: #"\.(onChange|onAppear|onDisappear|task)\b[^{\n]*\{"#)
        let ns = text as NSString
        for m in reader.matches(in: text, range: all) {
            let name = ns.substring(with: m.range(at: 1))
            guard let open = (m.range.location..<units.count).first(where: { units[$0] == 0x7B }),
                  let close = matching(units, from: open) else { continue }
            let use = try! NSRegularExpression(pattern: "\\b\(name)\\.(size|safeAreaInsets|frame|bounds)")
            for a in action.matches(in: text, range: NSRange(location: open, length: close - open)) {
                let start = a.range.location + a.range.length - 1
                guard let end = matching(units, from: start) else { continue }
                // A capture list is read as the closure is made, in the body.
                let from = afterCaptures(units, from: start + 1)
                if from < end, use.firstMatch(in: text, range: NSRange(location: from, length: end - from)) != nil {
                    let line = units[..<start].filter { $0 == 0x0A }.count + 1
                    found.append("\(line): .\(ns.substring(with: a.range(at: 1))) reads \(name)")
                }
            }
        }
        return found
    }

    /// Past the `[...]` a closure body may open with.
    private static func afterCaptures(_ units: [UInt16], from i: Int) -> Int {
        var i = i
        while i < units.count, units[i] == 0x20 || units[i] == 0x0A { i += 1 }
        guard i < units.count, units[i] == 0x5B else { return i }
        var depth = 0
        while i < units.count {
            if units[i] == 0x5B { depth += 1 } else if units[i] == 0x5D {
                depth -= 1
                if depth == 0 { return i + 1 }
            }
            i += 1
        }
        return i
    }

    /// The index of the brace closing the one at `open`.
    private static func matching(_ units: [UInt16], from open: Int) -> Int? {
        var depth = 0
        for i in open..<units.count {
            if units[i] == 0x7B { depth += 1 } else if units[i] == 0x7D {
                depth -= 1
                if depth == 0 { return i }
            }
        }
        return nil
    }
}
