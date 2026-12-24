import SwiftUI
import XCTest
@testable import Biny

/// A reply that lands whole flows in (RevealMarkdown): its pace, and the
/// fading end of the text being written.
@MainActor
final class RevealMarkdownTests: XCTestCase {
    func testAWholeReplyFlowsInWithinTheCatchUp() {
        let t0 = Date(timeIntervalSince1970: 1000)
        let p = RevealMarkdown.Pace.from(0, total: 2000, at: t0)
        XCTAssertEqual(p.shown(at: t0), 0)
        XCTAssertEqual(p.shown(at: t0.addingTimeInterval(RevealMarkdown.catchUp / 2)), 1000, accuracy: 1)
        XCTAssertEqual(p.shown(at: t0.addingTimeInterval(RevealMarkdown.catchUp)), 2000, accuracy: 1)
        XCTAssertEqual(p.shown(at: t0.addingTimeInterval(10)), 2000)
    }

    func testAShortReplyIsNotDrawnOut() {
        let t0 = Date(timeIntervalSince1970: 1000)
        let p = RevealMarkdown.Pace.from(0, total: 24, at: t0)
        // Never slower than minRate: 24 characters take 0.1s, not 0.7s.
        XCTAssertEqual(p.doneAt.timeIntervalSince(t0), 24 / RevealMarkdown.minRate, accuracy: 0.001)
    }

    func testTheTailClosesOnceDone() {
        let t0 = Date(timeIntervalSince1970: 1000)
        let p = RevealMarkdown.Pace.from(0, total: 240, at: t0)
        XCTAssertEqual(RevealMarkdown.tail(p, streaming: false, at: t0), RevealMarkdown.tail)
        XCTAssertEqual(RevealMarkdown.tail(p, streaming: true, at: t0.addingTimeInterval(60)), RevealMarkdown.tail)
        let done = p.doneAt
        XCTAssertEqual(RevealMarkdown.tail(p, streaming: false, at: done.addingTimeInterval(RevealMarkdown.settle / 2)), RevealMarkdown.tail / 2, accuracy: 0.01)
        XCTAssertEqual(RevealMarkdown.tail(p, streaming: false, at: done.addingTimeInterval(RevealMarkdown.settle)), 0, accuracy: 0.001)
    }

    /// The renderer draws: the end of the line is fainter than its start.
    func testTheEndOfTheTextFades() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("TextRenderer is iOS 18") }
        let line = String(repeating: "█", count: 40)
        let view = Text(line).font(.system(size: 20)).foregroundStyle(.black)
            .textRenderer(StreamTailRenderer(tail: 24))
            .fixedSize().padding(4).background(.white)
        let r = ImageRenderer(content: view)
        r.scale = 1
        let img = try XCTUnwrap(r.cgImage)
        let w = img.width, h = img.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        func ink(_ x: Int) -> Int { 255 - Int(px[((h / 2) * w + x) * 4]) }
        let start = ink(8), end = ink(w - 8)
        XCTAssertGreaterThan(start, 200, "the start of the line is drawn solid")
        XCTAssertLessThan(end, start / 2, "the newest characters are still faint")
    }

    func testCopySweepAlphaCascadesHoldsAndSettles() {
        let top = Motion.copySweepAlpha(elapsed: 0.10, index: 0, count: 6, reduce: false)
        let bot = Motion.copySweepAlpha(elapsed: 0.10, index: 5, count: 6, reduce: false)
        XCTAssertGreaterThan(top, 0.8)
        XCTAssertEqual(bot, 0, accuracy: 0.0001)
        let holdAt = Motion.sweepCascade + Motion.sweepHold / 2
        for i in 0..<6 {
            XCTAssertGreaterThan(Motion.copySweepAlpha(elapsed: holdAt, index: i, count: 6, reduce: false), 0.99)
        }
        XCTAssertEqual(Motion.copySweepAlpha(elapsed: Motion.sweepTotal, index: 5, count: 6, reduce: false), 0, accuracy: 0.0001)
        let r0 = Motion.copySweepAlpha(elapsed: 0, index: 0, count: 6, reduce: true)
        let r5 = Motion.copySweepAlpha(elapsed: 0, index: 5, count: 6, reduce: true)
        XCTAssertEqual(r0, r5, accuracy: 0.0001)
        XCTAssertGreaterThan(r0, 0)
        XCTAssertEqual(Motion.copySweepAlpha(elapsed: Motion.sweepReduceTotal, index: 0, count: 6, reduce: true), 0, accuracy: 0.0001)
    }
}
