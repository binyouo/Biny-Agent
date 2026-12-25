import XCTest
@testable import Biny

/// The full-screen row's keys for the app in front, and which end of the
/// picture shows above the keyboard as it comes up.
final class ScreenQuickRowTests: XCTestCase {
    func testTheAppInFrontPicksTheKeys() {
        XCTAssertEqual(ScreenQuickContext.of(bundleId: "com.google.Chrome", app: "Google Chrome"), .browser)
        XCTAssertEqual(ScreenQuickContext.of(bundleId: "com.apple.Safari", app: "Safari"), .browser)
        XCTAssertEqual(ScreenQuickContext.of(bundleId: nil, app: "Arc"), .browser)
        XCTAssertEqual(ScreenQuickContext.of(bundleId: "com.mitchellh.ghostty", app: "Ghostty"), .terminal)
        XCTAssertEqual(ScreenQuickContext.of(bundleId: "com.apple.Terminal", app: "Terminal"), .terminal)
        XCTAssertEqual(ScreenQuickContext.of(bundleId: "com.openai.chat", app: "ChatGPT"), .other)

        let browser = ScreenQuickKeys.groups(.browser, windows: false).flatMap { $0 }.map(\.key)
        XCTAssertEqual(Array(browser.prefix(2)), ["cmd+[", "cmd+]"], "back and forward first")
        XCTAssertTrue(ScreenQuickKeys.groups(.terminal, windows: false).flatMap { $0 }.map(\.key).contains("ctrl+c"))
        XCTAssertTrue(ScreenQuickKeys.groups(.other, windows: false).flatMap { $0 }.map(\.key).contains("cmd+z"))
        // A Mac's Mission Control opens as the app, and Spotlight turns the
        // picture to the screen's top, where it opens (Discord: jym).
        let mac = ScreenQuickKeys.groups(.other, windows: false).flatMap { $0 }
        XCTAssertTrue(mac.contains { $0.key == "missioncontrol" })
        XCTAssertEqual(mac.first { $0.key == "cmd+space" }?.showsTop, true)
        XCTAssertFalse(ScreenQuickKeys.groups(.other, windows: true).flatMap { $0 }.contains { $0.key == "missioncontrol" || $0.showsTop })
        // A Windows computer has no ⌘[ for back: its browser gets the everyday keys.
        XCTAssertEqual(ScreenQuickKeys.groups(.browser, windows: true), ScreenQuickKeys.groups(.other, windows: true))
    }

    func testTheKeyboardShowsTheEndTheClickWasIn() {
        // A 1000-point picture with 600 of it in sight above the keyboard.
        XCTAssertTrue(ScreenStage.showsBottom(clickY: nil, picture: 1000, seen: 600), "no click: the bottom, where a chat's field is")
        XCTAssertTrue(ScreenStage.showsBottom(clickY: 0.95, picture: 1000, seen: 600), "a field at the bottom")
        XCTAssertFalse(ScreenStage.showsBottom(clickY: 0.1, picture: 1000, seen: 600), "a field up top stays in sight")
        XCTAssertTrue(ScreenStage.showsBottom(clickY: 0.59, picture: 1000, seen: 600), "just above the keyboard's edge: the bottom")
    }

    func testKeysBarTrailingInsetClearsRailWithoutDoubleInsetAndSpansAboveKeyboard() {
        // Folded iPhone Duo (84 pt trailing safe area): keyboard up hides the rail,
        // so the keys bar ignores trailing safe area and uses full width above the keyboard.
        XCTAssertTrue(ScreenFullView.keysBarIgnoresTrailingSafeArea(railed: true, anyKeyboardShown: true))
        XCTAssertEqual(ScreenFullView.keysBarTrailingPadding(railed: true, anyKeyboardShown: true, railColumn: 84, housingRight: 84), 8)

        // Folded iPhone Duo: keyboard down brings the rail back; the bar is laid
        // out from the screen's edge, as the rail is, and clears its whole column
        // (relying on the safe area put it under the rail, Discord: EC).
        XCTAssertTrue(ScreenFullView.keysBarIgnoresTrailingSafeArea(railed: true, anyKeyboardShown: false))
        XCTAssertEqual(ScreenFullView.keysBarTrailingPadding(railed: true, anyKeyboardShown: false, railColumn: 84, housingRight: 84), 92)

        // Open iPhone Duo (no system trailing safe area, 66 pt own rail column):
        // keyboard up spans full width; keyboard down pads past the rail's 66 pt column.
        XCTAssertTrue(ScreenFullView.keysBarIgnoresTrailingSafeArea(railed: true, anyKeyboardShown: true))
        XCTAssertEqual(ScreenFullView.keysBarTrailingPadding(railed: true, anyKeyboardShown: true, railColumn: 66, housingRight: 0), 8)
        XCTAssertTrue(ScreenFullView.keysBarIgnoresTrailingSafeArea(railed: true, anyKeyboardShown: false))
        XCTAssertEqual(ScreenFullView.keysBarTrailingPadding(railed: true, anyKeyboardShown: false, railColumn: 66, housingRight: 0), 74)

        // Non-railed device (regular iPhone landscape with camera cutout on right):
        // never ignores trailing safe area.
        XCTAssertFalse(ScreenFullView.keysBarIgnoresTrailingSafeArea(railed: false, anyKeyboardShown: true))
        XCTAssertEqual(ScreenFullView.keysBarTrailingPadding(railed: false, anyKeyboardShown: true, railColumn: 0, housingRight: 59), 8)
    }

    @MainActor
    func testHorizontalScrollLockStripsRefreshControlAndVerticalBounce() {
        let sv = UIScrollView(frame: CGRect(x: 0, y: 0, width: 240, height: 40))
        sv.refreshControl = UIRefreshControl()
        sv.alwaysBounceVertical = true
        if #available(iOS 17.4, *) { sv.bouncesVertically = true }
        sv.isDirectionalLockEnabled = false
        sv.contentInsetAdjustmentBehavior = .scrollableAxes

        HorizontalScrollLock.apply(to: sv)

        XCTAssertNil(sv.refreshControl)
        XCTAssertFalse(sv.alwaysBounceVertical)
        if #available(iOS 17.4, *) { XCTAssertFalse(sv.bouncesVertically) }
        XCTAssertTrue(sv.isDirectionalLockEnabled)
        XCTAssertEqual(sv.contentInsetAdjustmentBehavior, .never)
    }
}
