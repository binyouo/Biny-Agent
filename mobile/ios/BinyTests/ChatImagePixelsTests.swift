import UIKit
import XCTest
@testable import Biny

/// Chat pictures decode with the pixels their bubble can show: a wide one on
/// an iPad more than the 1600 px floor, nothing bigger than the original.
final class ChatImagePixelsTests: XCTestCase {
    // A 13" iPad (2752 px long side) at 2x, drawing 260 pt tall: 520 px.
    let iPad = (long: 2752, tall: 520)
    // A 6.9" iPhone at 3x: 2868 px long side, 780 px tall.
    let iPhone = (long: 2868, tall: 780)

    func testAWidePictureOnAnIPadGetsMoreThanTheFloor() {
        // 4:1: drawn 520 px tall is 2080 px wide.
        XCTAssertEqual(ImageCache.chatPixels(w: 6000, h: 1500, floor: 1600, screen: iPad), 2080)
        // 8:1 is capped at the screen's width.
        XCTAssertEqual(ImageCache.chatPixels(w: 12000, h: 1500, floor: 1600, screen: iPad), 2752)
    }

    func testOrdinaryAndTallPicturesKeepTheFloor() {
        XCTAssertEqual(ImageCache.chatPixels(w: 3130, h: 2276, floor: 1600, screen: iPad), 1600)
        XCTAssertEqual(ImageCache.chatPixels(w: 1290, h: 2796, floor: 1600, screen: iPhone), 1600)
    }

    func testNeverMoreThanTheOriginal() {
        XCTAssertEqual(ImageCache.chatPixels(w: 1200, h: 200, floor: 1600, screen: iPad), 1200)
    }

    func testDecodeKeepsAWideScreenshotsPixels() throws {
        let size = CGSize(width: 4000, height: 1000)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let png = UIGraphicsImageRenderer(size: size, format: fmt).pngData { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
        let img = try XCTUnwrap(ImageCache.decode(png, maxPixels: 1600, screen: iPad))
        XCTAssertEqual(img.cgImage?.width, 2080)
        let plain = try XCTUnwrap(ImageCache.decode(png, maxPixels: 1600))
        XCTAssertEqual(plain.cgImage?.width, 1600)
    }
}
