import XCTest
@testable import Biny

/// Settings → Advanced → Put idle agents to sleep: the Mac's sleep settings
/// as a choice, and what each choice sends (X: @Orz_C).
final class HerdrSleepSettingTests: XCTestCase {
    private func setting(_ sleep: Bool, _ minutes: Int, reap: Bool = true) -> HerdrSleepSetting {
        HerdrSleepSetting(sleepEnabled: sleep, sleepMinutes: minutes, reapEnabled: reap, reapMinutes: 10)
    }

    func testReadsTheArchiveAnswer() {
        let s = HerdrSleepSetting(["settings": ["sleep_enabled": true, "sleep_minutes": 30, "reap_enabled": true, "reap_minutes": 10, "enabled": false], "chats": []])
        XCTAssertEqual(s, setting(true, 30))
        XCTAssertEqual(s?.choice, 30)
        // A Biny from before sleeping: nothing to set.
        XCTAssertNil(HerdrSleepSetting(["settings": ["enabled": true, "max_tabs": 6], "chats": []]))
        XCTAssertNil(HerdrSleepSetting(nil))
    }

    func testChoices() {
        XCTAssertEqual(setting(true, 30).choices, [0, 15, 30, 60, 120, 240])
        XCTAssertEqual(setting(true, 30).choices.map(HerdrSleepSetting.label), ["Off", "15 min", "30 min", "1 h", "2 h", "4 h"])
        // A time Settings doesn't offer shows in its place.
        XCTAssertEqual(setting(true, 45).choices, [0, 15, 30, 45, 60, 120, 240])
        XCTAssertEqual(HerdrSleepSetting.label(1440), "24 h")
        // Off: neither kind of quitting.
        XCTAssertEqual(setting(false, 30, reap: false).choice, 0)
        XCTAssertEqual(setting(false, 30, reap: false).choices, HerdrSleepSetting.offered)
        // Only task chats quit: shown as such, after Off.
        let tasks = setting(false, 30)
        XCTAssertEqual(tasks.choice, HerdrSleepSetting.tasksOnly)
        XCTAssertEqual(tasks.choices, [0, HerdrSleepSetting.tasksOnly, 15, 30, 60, 120, 240])
        XCTAssertEqual(HerdrSleepSetting.label(HerdrSleepSetting.tasksOnly), "Task chats only")
    }

    func testWhatAChoiceSends() {
        XCTAssertEqual(HerdrSleepSetting.change(0), ["sleep_enabled": false, "reap_enabled": false])
        XCTAssertEqual(HerdrSleepSetting.change(120), ["sleep_enabled": true, "sleep_minutes": 120, "reap_enabled": true])
        XCTAssertEqual(setting(true, 30).applying(0), setting(false, 30, reap: false))
        XCTAssertEqual(setting(false, 30, reap: false).applying(60), setting(true, 60))
    }
}
