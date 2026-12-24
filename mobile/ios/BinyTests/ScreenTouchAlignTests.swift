import XCTest
import SwiftUI
@testable import Biny

/// "Fit to phone screen", the whole chain on paper, for each way the phone
/// is held: the container the picture has → the room told the Mac → the
/// display the Mac makes (desktop-native's SlVDSize) → the picture drawn in
/// the container → where a touch on it lands on the Mac. The picture fills
/// the container, and a finger on any of the Mac's corners or its middle
/// lands within 2 of the Mac's pixels of it, at 1× and zoomed and slid.
/// (A Duo half folded, 2026-11-30: a 1200×1268 status over a 16:9 picture,
/// and taps that missed what they were on.)
final class ScreenTouchAlignTests: XCTestCase {
    struct Form {
        let name: String
        /// The container, in the page's points.
        let room: CGRect
    }

    /// Containers measured on the iOS 27.2 simulators (ScreenCanvasFitUITests,
    /// ScreenTouchAlignUITests, 2026-11-30), and the 2026-11-30 report's room.
    static let forms: [Form] = [
        Form(name: "Duo half folded, keys on", room: CGRect(x: 0, y: 44, width: 382, height: 290)),
        Form(name: "Duo half folded, the report's room", room: CGRect(x: 0, y: 0, width: 669, height: 707)),
        Form(name: "Duo unfolded, keys on", room: CGRect(x: 0, y: 48, width: 466, height: 336)),
        Form(name: "Duo unfolded, keys off", room: CGRect(x: 0, y: 48, width: 466, height: 466)),
        Form(name: "Duo unfolded, touch, keys bar", room: CGRect(x: 0, y: 48, width: 382, height: 500)),
        Form(name: "iPhone sideways, keys on", room: CGRect(x: 62, y: 48, width: 832, height: 276)),
        Form(name: "iPhone sideways, keys off", room: CGRect(x: 62, y: 48, width: 832, height: 392)),
        Form(name: "iPad sideways, keys on", room: CGRect(x: 0, y: 74, width: 1376, height: 678)),
        Form(name: "iPad sideways, keys off", room: CGRect(x: 0, y: 74, width: 1376, height: 794)),
    ]

    /// The Mac's corner pixels and its middle.
    static func targets(_ mac: CGSize) -> [CGPoint] {
        [CGPoint(x: 0.5, y: 0.5), CGPoint(x: mac.width - 0.5, y: 0.5),
         CGPoint(x: 0.5, y: mac.height - 0.5), CGPoint(x: mac.width - 0.5, y: mac.height - 0.5),
         CGPoint(x: mac.width / 2, y: mac.height / 2)]
    }

    /// A finger on Mac pixel `t` as the stage shows it, sent back as the
    /// Mac will take it: the room-space point drawn there, then the touch
    /// surface's mapping, then the fraction sent, times the display.
    static func roundTrip(_ t: CGPoint, mac: CGSize, drawn: CGSize, room: CGSize, zoom: PageZoom) -> CGPoint? {
        let aspect = ScreenStage.pictureAspect(display: mac, drawn: drawn)
        let l = ScreenStage.layout(aspect, room: room, steady: room, scale: zoom.scale)
        let origin = ScreenStage.boxOrigin(l.viewport, room: room, top: l.top)
        // Where the picture shows Mac pixel t: the picture is drawn over
        // the whole box at 1× (fit × scale, slid by the offset).
        let inBox = CGPoint(x: t.x / mac.width * l.fit.width * zoom.scale + zoom.offset.width,
                            y: t.y / mac.height * l.fit.height * zoom.scale + zoom.offset.height)
        guard inBox.x >= 0, inBox.y >= 0, inBox.x <= l.viewport.width, inBox.y <= l.viewport.height else { return nil }
        let finger = CGPoint(x: origin.x + inBox.x, y: origin.y + inBox.y)
        let box = CGPoint(x: finger.x - origin.x, y: finger.y - origin.y)
        let page = PageTouchSurface.pagePoint(box, viewport: l.viewport, size: l.fit, pageSize: mac, zoom: zoom, perAxis: true)
        guard let f = ScreenLiveModel.fraction(page, of: mac) else { return nil }
        return CGPoint(x: f.x * mac.width, y: f.y * mac.height)
    }

    func testEveryFormFillsItsContainerAndTouchesLandWithinTwoPixels() {
        for form in Self.forms {
            let told = CGSize(width: form.room.width.rounded(), height: form.room.height.rounded())
            let mac = ScreenLiveModel.macDisplaySize(told)
            let frames = CGSize(width: mac.width * 2, height: mac.height * 2)
            let aspect = ScreenStage.pictureAspect(display: mac, drawn: frames)
            let picture = ScreenStage.pictureRect(aspect, in: form.room, scale: 1)
            print("touch-align: \(form.name): container \(Self.text(form.room)) told \(Int(told.width))×\(Int(told.height))"
                  + " mac \(Int(mac.width))×\(Int(mac.height)) picture \(Self.text(picture)) touch \(Self.text(picture))"
                  + String(format: " ratios %.4f %.4f %.4f", told.width / told.height, mac.width / mac.height, picture.width / picture.height))
            // Canvas ≈ display ≈ picture, and the picture fills the container.
            XCTAssertEqual(mac.width / mac.height, told.width / told.height, accuracy: told.width / told.height * 0.005, form.name)
            // One way to the point, the other to the display's even-pixel rounding.
            XCTAssertTrue(abs(picture.width - form.room.width) <= 1 || abs(picture.height - form.room.height) <= 1,
                          "\(form.name): picture \(picture) in \(form.room)")
            XCTAssertTrue(abs(picture.width - form.room.width) <= max(1, form.room.width * 0.004)
                          && abs(picture.height - form.room.height) <= max(1, form.room.height * 0.004),
                          "\(form.name): picture \(picture) leaves black in \(form.room)")

            let zooms = [PageZoom(),
                         PageZoom(scale: 2, offset: .zero),
                         PageZoom(scale: 2, offset: CGSize(width: -picture.width, height: -picture.height)),
                         PageZoom(scale: 3.2, offset: CGSize(width: -picture.width * 1.1, height: -picture.height * 0.7))]
            for zoom in zooms {
                var seen = 0
                // The corners and middle; zoomed in, also the pixels at
                // the box's own corners and middle (what is in sight).
                let l = ScreenStage.layout(aspect, room: form.room.size, steady: form.room.size, scale: zoom.scale)
                let right: CGFloat = l.viewport.width - 1, bottom: CGFloat = l.viewport.height - 1
                let corners: [CGPoint] = [CGPoint(x: 1, y: 1), CGPoint(x: right, y: 1), CGPoint(x: 1, y: bottom),
                                          CGPoint(x: right, y: bottom),
                                          CGPoint(x: l.viewport.width / 2, y: l.viewport.height / 2)]
                let inSight: [CGPoint] = corners.map { (p: CGPoint) -> CGPoint in
                    let x: CGFloat = (p.x - zoom.offset.width) / (l.fit.width * zoom.scale)
                    let y: CGFloat = (p.y - zoom.offset.height) / (l.fit.height * zoom.scale)
                    return CGPoint(x: x * mac.width, y: y * mac.height)
                }
                for t in Self.targets(mac) + inSight {
                    guard let back = Self.roundTrip(t, mac: mac, drawn: frames, room: form.room.size, zoom: zoom) else { continue }
                    seen += 1
                    XCTAssertLessThanOrEqual(hypot(back.x - t.x, back.y - t.y), 2,
                                             "\(form.name) zoom \(zoom.scale) offset \(zoom.offset): Mac pixel \(t) landed at \(back)")
                }
                XCTAssertGreaterThanOrEqual(seen, 5, "\(form.name) zoom \(zoom.scale): too few points in sight")
            }
        }
    }

    /// The report: the Mac's status still named the 1200×1268 display its
    /// app took away when it crashed, while the picture was the Mac's own
    /// 16:9 display. The picture is laid out as drawn, filling its box,
    /// and a touch on its corners is the corners of what it shows.
    func testAPictureOfAnotherShapeIsLaidOutAndAimedAtAsDrawn() {
        let stale = CGSize(width: 1200, height: 1268), frames = CGSize(width: 1280, height: 720)
        XCTAssertEqual(ScreenStage.pictureAspect(display: stale, drawn: frames), 1280.0 / 720, accuracy: 0.0001)
        // Frames of the display's own shape (rounded to even pixels) don't move it.
        XCTAssertEqual(ScreenStage.pictureAspect(display: stale, drawn: CGSize(width: 2400, height: 2534)), 1200.0 / 1268, accuracy: 0.0001)
        XCTAssertEqual(ScreenStage.pictureAspect(display: .zero, drawn: nil), 16.0 / 9, accuracy: 0.0001)
        let room = CGSize(width: 669, height: 707)
        let l = ScreenStage.layout(ScreenStage.pictureAspect(display: stale, drawn: frames), room: room, steady: room, scale: 1)
        XCTAssertEqual(l.fit.width, 669, accuracy: 0.5)
        XCTAssertEqual(l.fit.width / l.fit.height, 1280.0 / 720, accuracy: 0.01)
        let corner = PageTouchSurface.pagePoint(CGPoint(x: l.viewport.width, y: l.viewport.height), viewport: l.viewport,
                                                size: l.fit, pageSize: stale, zoom: PageZoom(), perAxis: true)
        XCTAssertEqual(ScreenLiveModel.fraction(corner, of: stale), CGPoint(x: 1, y: 1))
    }

    /// A box of one shape over a page of another (the old shape held while
    /// the Mac makes the new display): each way is its own fraction. One
    /// scale both ways sent a touch at the box's bottom 1.6× too far down.
    func testPerAxisTakesEachWaysFractionOnItsOwn() {
        let box = CGSize(width: 400, height: 300), page = CGSize(width: 786, height: 1704)
        let p = PageTouchSurface.pagePoint(CGPoint(x: 200, y: 150), viewport: box, size: box, pageSize: page,
                                           zoom: PageZoom(), perAxis: true)
        XCTAssertEqual(p.x, 393, accuracy: 0.001)
        XCTAssertEqual(p.y, 852, accuracy: 0.001)
        // A web page scrolls past its box: one scale, the width's.
        let web = PageTouchSurface.pagePoint(CGPoint(x: 200, y: 150), viewport: box, size: box, pageSize: CGSize(width: 800, height: 5000),
                                             zoom: PageZoom(), perAxis: false)
        XCTAssertEqual(web, CGPoint(x: 400, y: 300))
    }

    /// Mouse mode (a Duo half folded is always in it): a tap clicks where
    /// the pointer is, so the pointer must be drawn on the spot the Mac
    /// takes. Drawn at one scale both ways, a 16:9 picture over a 1200×1268
    /// display put the arrow at the picture's top while the Mac clicked
    /// near its bottom.
    func testThePointerIsDrawnWhereItClicks() {
        for (display, aspect) in [(CGSize(width: 1338, height: 760), 1338.0 / 760),
                                  (CGSize(width: 1200, height: 1268), 1280.0 / 720)] {
            let room = CGSize(width: 669, height: 380)
            for zoom in [PageZoom(), PageZoom(scale: 2.5, offset: CGSize(width: -300, height: -200))] {
                let l = ScreenStage.layout(aspect, room: room, steady: room, scale: zoom.scale)
                for t in Self.targets(display) {
                    let drawn = ScreenCursor.spot(t, display: display, fit: l.fit, zoom: zoom)
                    guard drawn.x >= 0, drawn.y >= 0, drawn.x <= l.viewport.width, drawn.y <= l.viewport.height else { continue }
                    // A finger put on the drawn arrow's tip lands on the same Mac point.
                    let page = PageTouchSurface.pagePoint(drawn, viewport: l.viewport, size: l.fit, pageSize: display, zoom: zoom, perAxis: true)
                    let f = ScreenLiveModel.fraction(page, of: display)!
                    XCTAssertLessThanOrEqual(hypot(f.x * display.width - t.x, f.y * display.height - t.y), 2,
                                             "display \(display) zoom \(zoom.scale): pointer at \(t) drawn at \(drawn)")
                    // And the arrow is the same fraction of the picture as the Mac point is of the display.
                    XCTAssertEqual((drawn.y - zoom.offset.height) / (l.fit.height * zoom.scale), t.y / display.height, accuracy: 0.002)
                }
            }
        }
    }

    static func text(_ r: CGRect) -> String {
        String(format: "%.1f,%.1f %.1f×%.1f", r.minX, r.minY, r.width, r.height)
    }
}
