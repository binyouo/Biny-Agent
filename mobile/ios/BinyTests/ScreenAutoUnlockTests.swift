import XCTest
@testable import Biny

final class ScreenAutoUnlockTests: XCTestCase {
    func testAutoUnlockKeepsPasswordUntilThreshold() {
        XCTAssertEqual(ScreenLiveModel.autoUnlockForgetThreshold, 3)

        let first = ScreenLiveModel.recordAutoUnlockFailure(prior: 0)
        XCTAssertEqual(first.count, 1)
        XCTAssertFalse(first.shouldForget, "a single transient still_locked must not wipe Keychain")

        let second = ScreenLiveModel.recordAutoUnlockFailure(prior: first.count)
        XCTAssertEqual(second.count, 2)
        XCTAssertFalse(second.shouldForget, "two misses still keep the saved password")

        let third = ScreenLiveModel.recordAutoUnlockFailure(prior: second.count)
        XCTAssertEqual(third.count, 0)
        XCTAssertTrue(third.shouldForget, "three consecutive misses clear a stale password")
    }

    func testNegativePriorClampsToZero() {
        let step = ScreenLiveModel.recordAutoUnlockFailure(prior: -5)
        XCTAssertEqual(step.count, 1)
        XCTAssertFalse(step.shouldForget)
    }
}
