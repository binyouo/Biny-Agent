import XCTest
@testable import Biny

final class ComposerPrefsTests: XCTestCase {
    func testSendPutsTheOnScreenKeyboardAway() {
        XCTAssertTrue(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(27, 2)))
    }

    func testKeepSettingHardwareKeyboardAndReturnKeepFocus() {
        XCTAssertFalse(ComposerPrefs.dismissesKeyboard(keep: true, byKey: false, hardwareKeyboard: false))
        XCTAssertFalse(ComposerPrefs.dismissesKeyboard(keep: false, byKey: true, hardwareKeyboard: false))
        XCTAssertFalse(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: true))
    }

    private func os(_ major: Int, _ minor: Int, _ patch: Int = 0) -> OperatingSystemVersion {
        OperatingSystemVersion(majorVersion: major, minorVersion: minor, patchVersion: patch)
    }

    func testIOS27_0KeepsTheKeyboardAfterSend() {
        // Discord: Ian — Send with the keyboard up froze the app on 27.0.
        XCTAssertFalse(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(27, 0)))
        XCTAssertFalse(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(27, 0, 1)))
        XCTAssertTrue(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(27, 1)))
        XCTAssertTrue(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(27, 2)))
        XCTAssertTrue(ComposerPrefs.dismissesKeyboard(keep: false, byKey: false, hardwareKeyboard: false, system: os(26, 2)))
    }
}
