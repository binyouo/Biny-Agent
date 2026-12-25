import SwiftUI
import XCTest
@testable import Biny

/// A TUI that paints every cell (Grok Build) must show one solid block, not
/// a stripe between rows.
@MainActor
final class TerminalGridSeamTests: XCTestCase {
    func testPaintedRowsLeaveNoSeam() throws {
        let font = TerminalFont.current.uiFont(size: 17)
        let raw = (0..<4).map { _ in "\u{1B}[48;2;255;0;0m" + String(repeating: " ", count: 20) + "\u{1B}[0m" }.joined(separator: "\n")
        let lines = TerminalGrid.lines(TerminalCells.aligned(raw, font: font))
        let view = TerminalGrid(lines: lines, fontSize: 17, columns: 20).background(Color.white)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 1
        let image = try XCTUnwrap(renderer.cgImage)
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        let x = w / 2
        // Skip the outer rows, where antialiasing meets the white page.
        let notRed = (1..<(h - 1)).filter { y in
            let i = (y * w + x) * 4
            return !(px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60)
        }
        XCTAssertTrue(notRed.isEmpty, "rows \(notRed) of \(h) are not the painted color")
    }
}
