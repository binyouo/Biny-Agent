import XCTest
@testable import Biny

/// The chat page following a reply as it grows glides to the new end
/// instead of jumping a line at a time (ChatCollectionViewController).
final class ChatFollowGlideTests: XCTestCase {
    typealias VC = ChatCollectionViewController

    func testALineOfGrowthGlides() {
        XCTAssertTrue(VC.shouldGlide(from: 100, to: 120, viewport: 800, reduceMotion: false))
    }

    func testReduceMotionJumps() {
        XCTAssertFalse(VC.shouldGlide(from: 100, to: 120, viewport: 800, reduceMotion: true))
    }

    func testABigBlockJumps() {
        XCTAssertFalse(VC.shouldGlide(from: 0, to: 401, viewport: 800, reduceMotion: false))
        XCTAssertTrue(VC.shouldGlide(from: 0, to: 400, viewport: 800, reduceMotion: false))
    }

    func testNeverGlidesBackUp() {
        XCTAssertFalse(VC.shouldGlide(from: 120, to: 100, viewport: 800, reduceMotion: false))
        XCTAssertFalse(VC.shouldGlide(from: 100, to: 100.2, viewport: 800, reduceMotion: false))
    }

    /// Runs the glide frame by frame at 120 Hz toward `target` from rest.
    private func run(to target: CGFloat, frames: Int) -> [CGFloat] {
        var y: CGFloat = 0, v: CGFloat = 0
        var out: [CGFloat] = []
        for _ in 0..<frames {
            (y, v) = VC.glideStep(from: y, velocity: v, to: target, dt: 1.0 / 120)
            out.append(y)
        }
        return out
    }

    /// A 20 pt line is mostly closed within a fifth of a second at 120 Hz,
    /// moving every frame until it lands, never past the end.
    func testStepsCloseALineSmoothly() {
        let ys = run(to: 20, frames: 24)
        var last: CGFloat = 0
        for (i, y) in ys.enumerated() {
            XCTAssertGreaterThan(y, last, "frame \(i) did not move")
            XCTAssertLessThanOrEqual(y, 20)
            // No frame moves more than a tenth of the line: no visible jump.
            XCTAssertLessThan(y - last, 2)
            last = y
        }
        XCTAssertGreaterThan(ys.last!, 19)
    }

    /// It leaves from rest: the first frame of a tool row's glide is a
    /// small step, the speed builds up after it.
    func testEasesInFromRest() {
        let ys = run(to: 54, frames: 4)
        XCTAssertLessThan(ys[0], 2)
        XCTAssertGreaterThan(ys[1] - ys[0], ys[0])
    }

    /// A line arriving mid-glide keeps the speed it had: no jump in either
    /// direction, then it lands on the new end.
    func testNewLineMidGlideKeepsSpeed() {
        var y: CGFloat = 0, v: CGFloat = 0
        for _ in 0..<6 { (y, v) = VC.glideStep(from: y, velocity: v, to: 20, dt: 1.0 / 120) }
        let before = v
        let (y2, v2) = VC.glideStep(from: y, velocity: v, to: 40, dt: 1.0 / 120)
        XCTAssertGreaterThan(y2, y)
        XCTAssertGreaterThanOrEqual(v2, before * 0.9)
        y = y2; v = v2
        for _ in 0..<60 { (y, v) = VC.glideStep(from: y, velocity: v, to: 40, dt: 1.0 / 120) }
        XCTAssertEqual(y, 40)
        XCTAssertEqual(v, 0)
    }

    func testLandsExactly() {
        XCTAssertEqual(VC.glideStep(from: 19.7, velocity: 0, to: 20, dt: 1.0 / 120).y, 20)
    }

    /// A cell is measured at its content's own height and drawn at the
    /// cell's: only a real height is taken as the cell's.
    func testTopAnchoredMeasuresOnlyWithoutARealHeight() {
        XCTAssertTrue(TopAnchoredLayout.measures(nil))
        XCTAssertTrue(TopAnchoredLayout.measures(0))
        XCTAssertTrue(TopAnchoredLayout.measures(.infinity))
        XCTAssertFalse(TopAnchoredLayout.measures(320))
    }
}
