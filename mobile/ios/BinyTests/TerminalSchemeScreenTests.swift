import SwiftUI
import XCTest
@testable import Biny

/// The herdr screen paints its ANSI colours from the Terminal colour scheme
/// chosen in Settings, not a fixed palette.
@MainActor
final class TerminalSchemeScreenTests: XCTestCase {
    private func firstColor(_ s: AttributedString, _ key: KeyPath<AttributedString.Runs.Element, Color?>) -> Color? {
        s.runs.lazy.compactMap { $0[keyPath: key] }.first
    }

    func testANSIRedComesFromTheScheme() throws {
        let scheme = try XCTUnwrap(TerminalScheme.darkSchemes.first { $0.ansi[1] != TerminalScheme.binyDark.ansi[1] })
        let raw = "\u{1B}[31mred\u{1B}[0m"
        let styled = ANSIText.parse(raw, scheme: scheme)
        XCTAssertEqual(firstColor(styled, \.foregroundColor), Color(uiColor: scheme.uiColor(scheme.ansi[1])))
        let other = ANSIText.parse(raw, scheme: .binyDark)
        XCTAssertNotEqual(firstColor(styled, \.foregroundColor), firstColor(other, \.foregroundColor))
    }

    func testInverseUsesTheSchemesDefaults() {
        let scheme = TerminalScheme.binyLight
        let styled = ANSIText.parse("\u{1B}[7minv\u{1B}[0m", scheme: scheme)
        XCTAssertEqual(firstColor(styled, \.backgroundColor), Color(uiColor: scheme.foregroundColor))
        XCTAssertEqual(firstColor(styled, \.foregroundColor), Color(uiColor: scheme.backgroundColor))
    }
}
