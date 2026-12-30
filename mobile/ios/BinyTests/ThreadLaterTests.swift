import XCTest
@testable import Biny

/// A chat set aside for later: the times offered, and how they are kept.
@MainActor
final class ThreadLaterTests: XCTestCase {
    func testLaterRoundTrips() {
        let later = ["b": Date(timeIntervalSince1970: 2_000_000_000), "a": Date(timeIntervalSince1970: 1_900_000_000)]
        let raw = ThreadLater.encode(later)
        XCTAssertEqual(raw, "a\t1900000000\nb\t2000000000")
        XCTAssertEqual(ThreadLater.decode(raw), later)
        XCTAssertEqual(ThreadLater.decode("junk\nx\ty"), [:])
    }

    func testLaterOffersAnHourTonightAndTomorrowMorning() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let morning = cal.date(from: DateComponents(year: 2026, month: 11, day: 15, hour: 10))!
        let choices = LaterChoice.all(from: morning, calendar: cal)
        XCTAssertEqual(choices.count, 3)
        XCTAssertEqual(choices[0].date, morning.addingTimeInterval(3600))
        XCTAssertEqual(cal.component(.hour, from: choices[1].date), 20)
        XCTAssertEqual(cal.component(.day, from: choices[2].date), 16)
        XCTAssertEqual(cal.component(.hour, from: choices[2].date), 9)
        // Late in the evening, this evening is gone.
        let late = cal.date(from: DateComponents(year: 2026, month: 11, day: 15, hour: 19))!
        XCTAssertEqual(LaterChoice.all(from: late, calendar: cal).count, 2)
    }
}
