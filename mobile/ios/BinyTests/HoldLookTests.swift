import SwiftUI
import XCTest
@testable import Biny

/// The hold-to-talk panel in a dark theme is no white slab (Discord: tangcuyu).
final class HoldLookTests: XCTestCase {
    func testADarkThemeGetsGreyPartsAndLightWords() {
        XCTAssertEqual(HoldLook.of(dark: true), .dark)
        XCTAssertEqual(HoldLook.dark.ink, .white)
        XCTAssertNotEqual(HoldLook.dark.dome, HoldLook.light.dome)
        XCTAssertNotEqual(HoldLook.dark.bubble, HoldLook.light.bubble)
    }

    func testALightThemeKeepsTheWhitePanel() {
        XCTAssertEqual(HoldLook.of(dark: false), .light)
        XCTAssertEqual(HoldLook.light.ink, .black)
    }
}
