import XCTest
@testable import Biny

/// What she mutters by her badge while a turn runs: in the app's language,
/// short, and never the same line twice running.
final class PersonalMurmursTests: XCTestCase {
    func testMurmursFollowTheLanguage() {
        XCTAssertEqual(PersonalMurmurs.language(["zh-Hans-CN"]), .zh)
        XCTAssertEqual(PersonalMurmurs.language(["ja-JP"]), .ja)
        XCTAssertEqual(PersonalMurmurs.language(["en-US", "zh-Hans"]), .en)
        XCTAssertEqual(PersonalMurmurs.language([]), .en)
    }

    func testMurmursNeverRepeatBackToBack() {
        for lang in [PersonalMurmurs.Language.en, .zh, .ja] {
            var bag = PersonalMurmurs.Bag(language: lang)
            var prev: String?
            for i in 0..<200 {
                let line = bag.next(late: i > 40 && i % 7 != 0)
                XCTAssertNotEqual(line, prev)
                XCTAssertLessThanOrEqual(line.count, 16, "short, not a sentence")
                prev = line
            }
        }
    }
}
