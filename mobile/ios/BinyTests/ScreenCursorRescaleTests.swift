import XCTest
@testable import Biny

/// Portrait on a Windows desktop: the frames come at the phone's size
/// (1290×726) while the status names the display (1920×1080). The mouse
/// mode's pointer stays where it is across the two; only a new shape
/// starts it in the middle again (Discord: Been).
final class ScreenCursorRescaleTests: XCTestCase {
    func testSameShapeKeepsThePointer() throws {
        let p = try XCTUnwrap(ScreenLiveModel.rescaled(CGPoint(x: 1500, y: 200), from: CGSize(width: 1920, height: 1080), to: CGSize(width: 1290, height: 726)))
        XCTAssertEqual(p.x, 1500 * 1290 / 1920, accuracy: 0.01)
        XCTAssertEqual(p.y, 200 * 726 / 1080, accuracy: 0.01)
    }

    func testNewShapeIsANewTarget() {
        XCTAssertNil(ScreenLiveModel.rescaled(.zero, from: CGSize(width: 1920, height: 1080), to: CGSize(width: 1080, height: 1920)))
        XCTAssertNil(ScreenLiveModel.rescaled(.zero, from: .zero, to: CGSize(width: 1920, height: 1080)))
        XCTAssertNil(ScreenLiveModel.rescaled(.zero, from: CGSize(width: 1920, height: 1080), to: CGSize(width: 1440, height: 900)))
    }
}
