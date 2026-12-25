import XCTest
import SwiftUI
@testable import Biny

/// The picture fills the room the bars leave: aspect-fit in the rectangle
/// from the top bar's bottom edge to the keys bar's top where it rests (or
/// the home indicator), one side edge to edge, the other side's black split
/// evenly. Laid out in the whole page, it went under the keys bar and stood
/// short of the top bar: on a Duo it "only moved up" (2026-11-29 21:46).
final class ScreenStageFillTests: XCTestCase {
    /// The stage as its body lays it out: the picture (global) and the room it fills.
    private func place(_ aspect: CGFloat, page: CGRect, underTop: CGFloat?, restBottom: CGFloat?,
                       steady: CGSize? = nil) -> (picture: CGRect, room: CGRect, canvas: CGSize) {
        let open = ScreenStage.rested(ScreenStage.open(page.size, maxY: page.maxY, underTop: underTop),
                                      top: page.minY, restBottom: restBottom)
        let kept = ScreenStage.rested(steady ?? page.size, top: page.minY, restBottom: restBottom)
        let l = ScreenStage.layout(aspect, room: open, steady: kept, scale: 1)
        let picture = CGRect(x: page.minX + (page.width - l.viewport.width) / 2, y: page.minY + l.top,
                             width: l.viewport.width, height: l.viewport.height)
        return (picture, CGRect(origin: page.origin, size: open), kept)
    }

    private func assertFills(_ p: CGRect, _ room: CGRect, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        let wide = abs(p.width - room.width) <= 1, tall = abs(p.height - room.height) <= 1
        XCTAssertTrue(wide || tall, "\(what): picture \(p) fills neither side of \(room)", file: file, line: line)
        XCTAssertGreaterThanOrEqual(p.minX, room.minX - 0.5, what, file: file, line: line)
        XCTAssertGreaterThanOrEqual(p.minY, room.minY - 0.5, what, file: file, line: line)
        XCTAssertLessThanOrEqual(p.maxX, room.maxX + 0.5, what, file: file, line: line)
        XCTAssertLessThanOrEqual(p.maxY, room.maxY + 0.5, what, file: file, line: line)
        XCTAssertEqual(p.minX - room.minX, room.maxX - p.maxX, accuracy: 1, "\(what): side margins", file: file, line: line)
        XCTAssertEqual(p.minY - room.minY, room.maxY - p.maxY, accuracy: 1, "\(what): top and bottom margins", file: file, line: line)
    }

    /// Every page shape, every desktop shape, the keys bar up or not: one
    /// side meets the room's edges, the black on the other is even.
    func testPictureFillsTheRoomBetweenTheBars() {
        // Page under the top bar (global), the window's bottom safe edge.
        let names = ["iPhone upright", "iPhone sideways", "Duo flat", "iPad sideways"]
        let pages = [CGRect(x: 0, y: 106, width: 402, height: 768), CGRect(x: 0, y: 48, width: 874, height: 354),
                     CGRect(x: 0, y: 112, width: 760, height: 908), CGRect(x: 0, y: 72, width: 1376, height: 960)]
        let floors: [CGFloat] = [840, 381, 1000, 1012]
        let aspects: [CGFloat] = [16.0 / 9.0, 1.6, 1512.0 / 982.0, 4.0 / 3.0, 9.0 / 16.0]
        let bars: [CGFloat] = [0, 52]
        for i in names.indices {
            let name = names[i], page = pages[i], floor = floors[i]
            for aspect in aspects {
                for barHeight in bars {
                    let rest = floor - barHeight
                    let s = place(aspect, page: page, underTop: barHeight > 0 ? rest : nil, restBottom: rest)
                    let what = "\(name) \(String(format: "%.2f", aspect)) bar \(Int(barHeight))"
                    XCTAssertEqual(s.room.maxY, rest, accuracy: 0.01, "\(what): the room ends where the keys bar rests")
                    assertFills(s.picture, s.room, what)
                    // "Fit to phone screen" asks for the room's shape.
                    XCTAssertEqual(s.canvas, s.room.size, what)
                }
            }
        }
    }

    /// The keys bar shown and hidden, the top bar's height and the safe
    /// area changing: each new room is filled again, none keeps the last.
    func testPictureFillsAgainAfterTheRoomChanges() {
        let floor: CGFloat = 1000
        var steady = CGSize.zero
        let steps: [[CGFloat]] = [[112, 0, 20], [112, 52, 20], [112, 0, 20], [96, 52, 20], [96, 52, 0], [140, 0, 34]]
        for step in steps {
            let top = step[0], bar = step[1], inset = step[2]
            let page = CGRect(x: 0, y: top, width: 760, height: 1020 - top)
            let rest: CGFloat = floor + 20 - inset - bar
            // The stage's steady room: replaced by a taller one, kept by a shorter one.
            if steady.width != page.width || page.height > steady.height { steady = page.size }
            let s = place(16 / 9, page: page, underTop: bar > 0 ? rest : nil, restBottom: rest, steady: steady)
            let what = "top \(Int(top)) bar \(Int(bar)) inset \(Int(inset))"
            XCTAssertEqual(s.room.minY, top, what)
            XCTAssertEqual(s.room.maxY, rest, accuracy: 0.01, what)
            assertFills(s.picture, s.room, what)
            XCTAssertEqual(s.canvas, s.room.size, what)
        }
    }

    /// The software keyboard takes the bottom of the page, nothing more:
    /// the picture keeps the size it fills the rested room at and rises
    /// into the black above it, and the Mac's display keeps its shape.
    func testKeyboardKeepsThePictureAndTheCanvas() {
        let page = CGRect(x: 0, y: 48, width: 874, height: 354)
        let rest: CGFloat = 381 - 52
        let down = place(16 / 9, page: page, underTop: rest, restBottom: rest)
        // The keyboard up: the page stops at it, the bar on top of it.
        let lifted = CGRect(x: 0, y: 48, width: 874, height: 200)
        let up = place(16 / 9, page: lifted, underTop: lifted.maxY - 52, restBottom: rest, steady: page.size)
        XCTAssertEqual(up.picture.size, down.picture.size)
        XCTAssertEqual(up.canvas, down.canvas)
        XCTAssertGreaterThanOrEqual(up.picture.minY, page.minY)
    }

    /// The lid (half folded) and the picture over a trackpad follow their
    /// own room: no rest edge, the room is filled as it is.
    func testLidIsFilledAsItIs() {
        for lid in [CGSize(width: 760, height: 420), CGSize(width: 760, height: 380), CGSize(width: 402, height: 226)] {
            let aspects: [CGFloat] = [16.0 / 9.0, 1.6, 760.0 / 420.0]
            for aspect in aspects {
                let page = CGRect(origin: CGPoint(x: 0, y: 112), size: lid)
                let s = place(aspect, page: page, underTop: nil, restBottom: nil)
                assertFills(s.picture, s.room, "lid \(lid) \(aspect)")
            }
        }
    }

    func testRestedNeverGrowsTheRoom() {
        XCTAssertEqual(ScreenStage.rested(CGSize(width: 400, height: 300), top: 100, restBottom: 900), CGSize(width: 400, height: 300))
        XCTAssertEqual(ScreenStage.rested(CGSize(width: 400, height: 300), top: 100, restBottom: 350), CGSize(width: 400, height: 250))
        XCTAssertEqual(ScreenStage.rested(CGSize(width: 400, height: 300), top: 100, restBottom: 50), CGSize(width: 400, height: 0))
        XCTAssertEqual(ScreenStage.rested(CGSize(width: 400, height: 300), top: 100, restBottom: nil), CGSize(width: 400, height: 300))
    }
}
