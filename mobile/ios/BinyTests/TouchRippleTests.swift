import XCTest
@testable import Biny

/// The slide's water under a finger it wasn't sized for.
@MainActor
final class TouchRippleTests: XCTestCase {
    /// Turned to landscape, the water still covers the portrait window until
    /// something lays it out again (its probe is 0×0, so a turn alone
    /// doesn't). A slide across the wider window pressed past the water's
    /// right side, where the cells' range had its ends crossed: a trap.
    func testAFingerPastTheWaterPressesNothing() {
        let water = TouchRipples()
        water.cover(CGSize(width: 402, height: 874))
        water.devFinger(CGPoint(x: 120, y: 200))
        water.devFinger(CGPoint(x: 820, y: 300))
        water.devFinger(CGPoint(x: -400, y: 2000))
        water.devFinger(CGPoint(x: 5000, y: -900))
        water.devFinger(nil)
    }

    /// Covering the turned window, the slide presses there as anywhere.
    func testTheWaterFollowsTheTurn() {
        let water = TouchRipples()
        water.cover(CGSize(width: 402, height: 874))
        water.cover(CGSize(width: 874, height: 402))
        water.devFinger(CGPoint(x: 120, y: 200))
        water.devFinger(CGPoint(x: 820, y: 300))
        water.devFinger(nil)
    }
}
