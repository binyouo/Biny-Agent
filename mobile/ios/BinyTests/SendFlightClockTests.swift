import XCTest
@testable import Biny

/// The send flight's frame clock (Design/SendFlight.swift): the words move
/// from the first frame, keep to time through the long frames right after
/// a send, and blend onto a bubble found mid-way instead of jumping.
final class SendFlightClockTests: XCTestCase {
    /// Frames of `dt` seconds from 0, each ticked with `found`.
    private func run(_ clock: SendFlightClock, frames: [TimeInterval], found: (Int) -> Bool) -> [(CGFloat, CGFloat)] {
        var now: TimeInterval = 100
        return frames.enumerated().map { i, dt in
            now += dt
            return clock.tick(now, found: found(i))
        }
    }

    func testSpringIsFastWithoutOvershoot() {
        XCTAssertEqual(SendFlightClock.spring(0, response: 0.34), 0, accuracy: 0.0001)
        XCTAssertEqual(SendFlightClock.spring(0.1, response: 0.34), 0.55, accuracy: 0.03)
        XCTAssertEqual(SendFlightClock.spring(0.25, response: 0.34), 0.94, accuracy: 0.03)
        var last: CGFloat = 0
        for i in 1...200 {
            let p = SendFlightClock.spring(Double(i) * 0.01, response: 0.34)
            XCTAssertGreaterThanOrEqual(p, last)
            XCTAssertLessThanOrEqual(p, 1)
            last = p
        }
    }

    func testLongFramesKeepTimeAndAStallCountsShort() {
        let clock = SendFlightClock()
        // The first tick only starts the clock; two ~90ms frames (the row
        // laying out, the keyboard going down) still move the words on.
        let out = run(clock, frames: [0, 0.09, 0.09], found: { _ in true })
        XCTAssertEqual(out[0].0, 0, accuracy: 0.0001)
        XCTAssertEqual(out[2].0, SendFlightClock.spring(0.1, response: 0.34), accuracy: 0.0001,
                       "each long frame counts 50ms at most")
        // A second's stall does not jump them home.
        let after = run(clock, frames: [1], found: { _ in true })
        XCTAssertLessThan(after[0].0, 0.9)
    }

    func testLandsAfterAboutAThirdOfASecond() {
        let clock = SendFlightClock()
        let out = run(clock, frames: [0] + Array(repeating: 1.0 / 60, count: 60), found: { _ in true })
        let landed = out.firstIndex { $0.0 >= 1 && $0.1 >= 1 }
        XCTAssertNotNil(landed)
        XCTAssertLessThan(landed!, 50, "down within ~0.8s at 60fps")
        XCTAssertGreaterThan(landed!, 15, "not before ~0.25s")
    }

    func testBubbleFoundAtTheStartNeedsNoBlend() {
        let clock = SendFlightClock()
        let out = run(clock, frames: [0, 1.0 / 60], found: { _ in true })
        XCTAssertEqual(out[0].1, 1)
        XCTAssertEqual(out[1].1, 1)
    }

    func testBubbleFoundMidFlightBlendsIn() {
        let clock = SendFlightClock()
        let frames = [0] + Array(repeating: 1.0 / 60, count: 40)
        let out = run(clock, frames: frames, found: { $0 >= 6 })
        XCTAssertEqual(out[5].1, 0)
        // Found at frame 6: joined starts at 0 and rises without a jump.
        XCTAssertEqual(out[6].1, 0, accuracy: 0.0001)
        for i in 7..<out.count {
            XCTAssertGreaterThanOrEqual(out[i].1, out[i - 1].1)
            XCTAssertLessThan(out[i].1 - out[i - 1].1, 0.3)
        }
        XCTAssertEqual(out.last!.1, 1)
    }
}
