import XCTest
@testable import Biny

/// Mouse mode's edge strip mirroring the computer's scrollbar: the thumb
/// at the remote one's proportions, and the value a finger puts it at.
final class ScreenScrollStripTests: XCTestCase {
    func testThumbIsTheVisibleShareOfTheTrack() {
        let g = ScrollThumbGeometry(track: 400, visible: 0.25)
        XCTAssertEqual(g.thumb, 100)
        XCTAssertEqual(g.travel, 300)
    }

    func testThumbNeverShorterThanAFingertipNorLongerThanTheTrack() {
        XCTAssertEqual(ScrollThumbGeometry(track: 400, visible: 0.01).thumb, ScrollThumbGeometry.minThumb)
        XCTAssertEqual(ScrollThumbGeometry(track: 20, visible: 0.5).thumb, 20)
        XCTAssertEqual(ScrollThumbGeometry(track: 400, visible: nil).thumb, 400 * ScrollThumbGeometry.unknownShare)
    }

    func testTopFollowsTheValueAcrossTheTravel() {
        let g = ScrollThumbGeometry(track: 400, visible: 0.25)
        XCTAssertEqual(g.top(for: 0), 0)
        XCTAssertEqual(g.top(for: 0.5), 150)
        XCTAssertEqual(g.top(for: 1), 300)
        XCTAssertEqual(g.top(for: 2), 300)
    }

    func testValueForTopIsTheInverse() {
        let g = ScrollThumbGeometry(track: 400, visible: 0.25)
        for v in [0.0, 0.2, 0.5, 0.75, 1.0] {
            XCTAssertEqual(g.value(forTop: g.top(for: v)), v, accuracy: 1e-9)
        }
        XCTAssertEqual(g.value(forTop: -50), 0)
        XCTAssertEqual(g.value(forTop: 999), 1)
        // A thumb as long as the track has nowhere to go: the top.
        XCTAssertEqual(ScrollThumbGeometry(track: 20, visible: 0.9).value(forTop: 10), 0)
    }

    func testDraggingTheThumbKeepsItWhereTheFingerHolds() {
        let g = ScrollThumbGeometry(track: 400, visible: 0.25)
        // Thumb at 0.5: 150…250. Held 30 from its top, the finger at 180.
        let grab = g.grab(at: 180, value: 0.5)
        XCTAssertEqual(grab, 30)
        XCTAssertEqual(g.value(finger: 180, grab: grab), 0.5, accuracy: 1e-9)
        // Down 60: the thumb's top at 210, of 300.
        XCTAssertEqual(g.value(finger: 240, grab: grab), 0.7, accuracy: 1e-9)
    }

    func testTouchingTheEmptyTrackJumpsTheThumbsMiddleThere() {
        let g = ScrollThumbGeometry(track: 400, visible: 0.25)
        // Thumb at 0 (0…100); a touch at 350 is on the empty track.
        XCTAssertFalse(g.onThumb(350, at: 0))
        let grab = g.grab(at: 350, value: 0)
        XCTAssertEqual(grab, 50)
        XCTAssertEqual(g.value(finger: 350, grab: grab), 1, accuracy: 1e-9)
        XCTAssertEqual(g.value(finger: 200, grab: grab), 0.5, accuracy: 1e-9)
    }

    func testInfoFromTheWire() throws {
        let both = try XCTUnwrap(JSONValue.parse(#"{"type":"scroll_info","value":0.3,"visible":0.2}"#))
        XCTAssertEqual(ScreenScrollInfo(both), ScreenScrollInfo(value: 0.3, visible: 0.2))
        let valueOnly = try XCTUnwrap(JSONValue.parse(#"{"type":"scroll_info","value":1.4}"#))
        XCTAssertEqual(ScreenScrollInfo(valueOnly), ScreenScrollInfo(value: 1, visible: nil))
        let none = try XCTUnwrap(JSONValue.parse(#"{"type":"scroll_info"}"#))
        XCTAssertNil(ScreenScrollInfo(none))
        let fits = try XCTUnwrap(JSONValue.parse(#"{"type":"scroll_info","value":0,"visible":1}"#))
        XCTAssertNil(ScreenScrollInfo(fits))
    }
}
