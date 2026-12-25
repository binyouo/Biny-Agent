import XCTest
@testable import Biny

/// The picture's room on the full page, one calculation for every layout:
/// the black above it or at its sides, the pad and the keys under it all
/// follow from it (Android: ScreenPictureAreaTest).
final class ScreenPictureAreaTests: XCTestCase {
    func testTheWholePageFromTheTopEdge() {
        let a = ScreenPictureArea.page(CGSize(width: 402, height: 874))
        XCTAssertEqual(a.picture, CGRect(x: 0, y: 0, width: 402, height: 874))
        XCTAssertNil(a.below)
    }

    /// Half folded: the lid from the page's top (the top bar's bottom edge)
    /// down to the hinge, the keys below it; no band between the bar and
    /// the lid (photo, 2026-11-29 16:57).
    func testHalfFoldedTheLidRunsFromThePagesTopToTheHinge() {
        let a = ScreenPictureArea.lid(page: CGSize(width: 466, height: 951), split: ScreenLaptopSplit(top: 440, gap: 30, bottom: 481))
        XCTAssertEqual(a.picture, CGRect(x: 0, y: 0, width: 466, height: 440))
        XCTAssertEqual(a.below, CGRect(x: 0, y: 470, width: 466, height: 481))
    }

    /// Half folded with the keys lit, the bar is a band across the lid's
    /// top edge: the picture's room starts at the band's bottom, the keys
    /// stay where they were (photo, a Duo half folded, 2026-11-30 15:25).
    func testHalfFoldedTheBarsBandTopsTheLid() {
        let band = ScreenLidBand.height(content: 30)
        XCTAssertEqual(band, 44)
        let a = ScreenPictureArea.lid(page: CGSize(width: 466, height: 678), split: ScreenLaptopSplit(top: 334, gap: 18, bottom: 326), top: band)
        XCTAssertEqual(a.picture, CGRect(x: 0, y: 44, width: 466, height: 290))
        XCTAssertEqual(a.below, CGRect(x: 0, y: 352, width: 466, height: 326))
        // A 16:9 Mac on a Duo's lid (466 across): 262 tall either way, so
        // the band costs the picture nothing; it sits in the black.
        XCTAssertLessThanOrEqual(466 * 9 / 16, a.picture.height)
        // A band never takes the lid away.
        XCTAssertEqual(ScreenPictureArea.lid(page: CGSize(width: 466, height: 678), split: ScreenLaptopSplit(top: 30, gap: 18, bottom: 630), top: 44).picture.height, 0)
    }

    /// The band is the bar's height and its margins, never under 44: a
    /// larger text size widens it rather than spilling the status over.
    func testTheLidBandFollowsItsContent() {
        XCTAssertEqual(ScreenLidBand.height(content: 0), 44)
        XCTAssertEqual(ScreenLidBand.height(content: 32), 44)
        XCTAssertEqual(ScreenLidBand.height(content: 40.4), 53)
    }

    /// The page is what the top bar leaves (it starts at the bar's bottom
    /// edge): the picture at its top, never under the bar.
    func testUprightAtTheMacsShapeThePictureAtThePagesTopAndAPadBelow() throws {
        // iPhone 17 Pro upright under a bar ending at 104: a page 770 tall, a 16:10 Mac, keys at 656.
        let s = try XCTUnwrap(ScreenPictureArea.shaped(page: CGSize(width: 402, height: 770), aspect: 1.6, floor: 656))
        XCTAssertEqual(s.picture, CGRect(x: 0, y: 0, width: 402, height: 251))
        XCTAssertEqual(s.below?.minY, 251 + 12)
        XCTAssertEqual(s.below?.maxY, 656 - 12)
        XCTAssertEqual(s.below?.minX, 12)
        XCTAssertEqual(s.below?.width, 402 - 24)
    }

    func testNoPadWhenTheRoomBelowIsTooShort() {
        let page = CGSize(width: 402, height: 874)
        XCTAssertNil(ScreenPictureArea.shaped(page: CGSize(width: 874, height: 354), aspect: 1.6, floor: 350))
        XCTAssertNil(ScreenPictureArea.shaped(page: page, aspect: 1.6, floor: 251 + 12 + 139 + 12))
        XCTAssertNotNil(ScreenPictureArea.shaped(page: page, aspect: 1.6, floor: 251 + 12 + 140 + 12))
    }

    func testNoPadWithoutAShape() {
        XCTAssertNil(ScreenPictureArea.shaped(page: CGSize(width: 402, height: 874), aspect: 0, floor: 760))
        XCTAssertNil(ScreenPictureArea.shaped(page: CGSize(width: 0, height: 874), aspect: 1.6, floor: 760))
    }

    /// Fitting the phone the picture starts at the top bar's bottom: the
    /// Mac's display is made at what shows, so no bar covers its menu bar.
    func testFittingThePhoneThePictureTakesThePageFromTheBarDownToTheLeastPad() throws {
        let s = try XCTUnwrap(ScreenPictureArea.fitted(page: CGSize(width: 402, height: 874), top: 104, floor: 760, steadyFloor: 760))
        XCTAssertEqual(s.picture, CGRect(x: 0, y: 104, width: 402, height: 760 - 12 - 140 - 12 - 104))
        XCTAssertEqual(s.below?.height, ScreenPictureArea.minPad)
        XCTAssertEqual(s.below?.minY, s.picture.maxY + ScreenPictureArea.gap)
    }

    func testFittingTheKeyboardCoversThePadNotThePicture() throws {
        let page = CGSize(width: 402, height: 874)
        let flat = try XCTUnwrap(ScreenPictureArea.fitted(page: page, top: 104, floor: 760, steadyFloor: 760))
        let typing = try XCTUnwrap(ScreenPictureArea.fitted(page: page, top: 104, floor: 420, steadyFloor: 760))
        XCTAssertEqual(typing.picture, flat.picture)
        XCTAssertNil(typing.below)
        // The page itself ends at the keyboard while it is up.
        let short = try XCTUnwrap(ScreenPictureArea.fitted(page: CGSize(width: 402, height: 430), top: 104, floor: 420, steadyFloor: 760))
        XCTAssertEqual(short.picture, flat.picture)
        XCTAssertNil(short.below)
    }

    /// The Duo's keys bar over a pad laid out to the bar-less bottom left a
    /// strip 6 points tall (photo, 2026-11-29): a pad is its least height
    /// or not there, whatever the keyboard leaves of it.
    func testFittingNeverASliverOfAPad() throws {
        for floor in stride(from: CGFloat(300), through: 760, by: 1) {
            let s = try XCTUnwrap(ScreenPictureArea.fitted(page: CGSize(width: 466, height: 951), top: 100, floor: floor, steadyFloor: 760))
            XCTAssertEqual(s.picture.height, 760 - 12 - 140 - 12 - 100)
            if let pad = s.below { XCTAssertGreaterThanOrEqual(pad.height, ScreenPictureArea.minPad) }
        }
    }

    func testFittingNoSplitWithoutRoom() {
        XCTAssertNil(ScreenPictureArea.fitted(page: CGSize(width: 402, height: 874), top: 0, floor: 250, steadyFloor: 250))
        XCTAssertNil(ScreenPictureArea.fitted(page: CGSize(width: 20, height: 874), top: 0, floor: 760, steadyFloor: 760))
    }

    /// Fitting the phone as a laptop: the lid below the top bar.
    func testFittingTheLidStartsUnderTheBar() {
        let a = ScreenPictureArea.underBar(page: CGSize(width: 466, height: 440), top: 92)
        XCTAssertEqual(a.picture, CGRect(x: 0, y: 92, width: 466, height: 348))
        XCTAssertNil(a.below)
    }

    /// Fitting the phone flat or sideways: between the bars, clear of the
    /// camera's side, the same off both sides only if the insets are.
    func testFittingThePageIsBetweenTheBarsAndClearOfTheSides() {
        let a = ScreenPictureArea.clear(page: CGSize(width: 874, height: 402), top: 56, floor: 340, left: 62, right: 62)
        XCTAssertEqual(a.picture, CGRect(x: 62, y: 56, width: 750, height: 284))
        XCTAssertNil(a.below)
    }

    /// The display a Mac makes for a room (desktop-native's SlVDSize): the
    /// short side doubled within 720...1200, even edges, the room's shape.
    func testTheStandInMacMakesTheDisplayAsTheMacDoes() {
        XCTAssertEqual(ScreenLiveModel.macDisplaySize(CGSize(width: 466, height: 382)), CGSize(width: 932, height: 764))
        XCTAssertEqual(ScreenLiveModel.macDisplaySize(CGSize(width: 750, height: 284)), CGSize(width: 1900, height: 720))
        XCTAssertEqual(ScreenLiveModel.macDisplaySize(CGSize(width: 1180, height: 760)), CGSize(width: 1862, height: 1200))
    }
}
