import XCTest
@testable import Biny

/// The games hint can be put away for a day, or turned off (X: @Orz_C).
final class GamesHintTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    func testShowsByDefault() {
        XCTAssertTrue(GamesHint.shows(off: false, snoozedUntil: 0, now: now))
    }

    func testTheCrossPutsItAwayForADay() {
        let until = now.addingTimeInterval(GamesHint.snooze).timeIntervalSince1970
        XCTAssertFalse(GamesHint.shows(off: false, snoozedUntil: until, now: now.addingTimeInterval(3600)))
        XCTAssertFalse(GamesHint.shows(off: false, snoozedUntil: until, now: now.addingTimeInterval(23 * 3600)))
        XCTAssertTrue(GamesHint.shows(off: false, snoozedUntil: until, now: now.addingTimeInterval(24 * 3600)))
    }

    func testOffStaysOff() {
        XCTAssertFalse(GamesHint.shows(off: true, snoozedUntil: 0, now: now))
    }
}
