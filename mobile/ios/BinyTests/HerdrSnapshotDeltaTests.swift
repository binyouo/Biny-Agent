import XCTest
@testable import Biny

/// The phone applies the Mac's topology deltas (/ws/herdr?delta=1) and ends
/// at the Mac's snapshot; a delta that doesn't fit is refused, so the socket
/// redials for a whole one.
final class HerdrSnapshotDeltaTests: XCTestCase {
    /// The chain the Mac's diff made (electron/herdr/snapshotDelta.test.ts writes it).
    func testFixtureChainEndsAtTheMacsSnapshot() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("desktop-native/internal/herdr/testdata/snapshot_deltas.json")
        let fixture = try XCTUnwrap(JSONValue.parse(String(contentsOf: url, encoding: .utf8)))
        guard case .array(let deltas)? = fixture["deltas"] else { return XCTFail("no deltas") }
        XCTAssertGreaterThanOrEqual(deltas.count, 30)
        var s = try XCTUnwrap(fixture["start"])
        for (i, d) in deltas.enumerated() where d != .null {
            s = try XCTUnwrap(HerdrSnapshotDelta.apply(d, to: s), "delta \(i) refused")
        }
        XCTAssertEqual(s, fixture["end"])
    }

    func testRefusesWhatDoesNotFit() {
        func pane(_ id: String) -> JSONValue { .object(["pane_id": .string(id)]) }
        let prev: JSONValue = .object(["panes": .array([pane("a"), pane("b")]), "focused_pane_id": "a"])
        func lists(_ key: String, _ d: [String: JSONValue]) -> JSONValue { .object(["lists": .object([key: .object(d)])]) }
        let refused: [String: JSONValue] = [
            "new entry without order": lists("panes", ["upsert": .array([pane("c")])]),
            "order repeats": lists("panes", ["order": .array(["a", "a"])]),
            "order names a stranger": lists("panes", ["order": .array(["a", "z"])]),
            "unknown list": lists("nope", ["remove": .array(["a"])]),
            "upsert without id": lists("panes", ["upsert": .array([.object([:])])]),
        ]
        for (name, d) in refused { XCTAssertNil(HerdrSnapshotDelta.apply(d, to: prev), name) }
        let next = HerdrSnapshotDelta.apply(.object([
            "unset": .array(["focused_pane_id"]),
            "lists": .object(["panes": .object(["upsert": .array([pane("c")]), "remove": .array(["a"]), "order": .array(["c", "b"])])]),
        ]), to: prev)
        XCTAssertEqual(next, .object(["panes": .array([pane("c"), pane("b")])]))
    }
}
