import XCTest
@testable import Biny

/// What the phone shows of a computer, which decides the page it opens on
/// and whether Open at Launch is offered (Discord: royce).
final class PhoneUseShownTests: XCTestCase {
    private func settings(biny: Bool, herdr: Bool) -> AppSettings {
        AppSettings(.object(["general": .object(["binyEnabled": .bool(biny), "herdrEnabled": .bool(herdr)])]))
    }

    func testPhoneChoiceWins() {
        let both = settings(biny: true, herdr: true)
        XCTAssertEqual(PhoneUse.biny.shown(both, herdrAvailable: nil), .biny)
        XCTAssertEqual(PhoneUse.herdr.shown(both, herdrAvailable: true), .herdr)
        XCTAssertEqual(PhoneUse.both.shown(settings(biny: true, herdr: false), herdrAvailable: true), .both)
    }

    func testComputerSetting() {
        XCTAssertEqual(PhoneUse.computer.shown(settings(biny: false, herdr: true), herdrAvailable: true), .herdr)
        XCTAssertEqual(PhoneUse.computer.shown(settings(biny: true, herdr: false), herdrAvailable: nil), .biny)
        XCTAssertEqual(PhoneUse.computer.shown(settings(biny: true, herdr: true), herdrAvailable: true), .both)
    }

    func testHerdrOnlyNeedsHerdr() {
        XCTAssertNil(PhoneUse.herdr.shown(settings(biny: true, herdr: true), herdrAvailable: nil))
        XCTAssertEqual(PhoneUse.herdr.shown(settings(biny: true, herdr: true), herdrAvailable: false), .biny)
    }
}
