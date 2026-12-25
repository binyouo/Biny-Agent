import SwiftTerm
import UIKit
import XCTest
@testable import Biny

/// The Terminal tab paints the colour scheme chosen in Settings, and a new
/// choice repaints the open terminal.
@MainActor
final class TerminalTabSchemeTests: XCTestCase {
    private var saved: String?

    override func setUp() { saved = UserDefaults.standard.string(forKey: TerminalScheme.defaultsKey) }
    override func tearDown() { UserDefaults.standard.set(saved, forKey: TerminalScheme.defaultsKey) }

    private func pixels(_ view: UIView) -> (w: Int, h: Int, px: [UInt8]) {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let img = UIGraphicsImageRenderer(bounds: view.bounds, format: fmt).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }.cgImage!
        let w = img.width, h = img.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        return (w, h, px)
    }

    private func rgb(_ hex: UInt32) -> (Int, Int, Int) { (Int(hex >> 16 & 0xff), Int(hex >> 8 & 0xff), Int(hex & 0xff)) }

    private func near(_ p: (Int, Int, Int), _ q: (Int, Int, Int), _ tol: Int = 6) -> Bool {
        abs(p.0 - q.0) <= tol && abs(p.1 - q.1) <= tol && abs(p.2 - q.2) <= tol
    }

    private func check(_ host: TerminalHostView, _ scheme: TerminalScheme, file: StaticString = #filePath, line: UInt = #line) {
        host.setNeedsLayout(); host.layoutIfNeeded()
        host.terminal.setNeedsDisplay(); host.terminal.layoutIfNeeded()
        let (w, h, px) = pixels(host)
        func at(_ x: Int, _ y: Int) -> (Int, Int, Int) { let i = (y * w + x) * 4; return (Int(px[i]), Int(px[i + 1]), Int(px[i + 2])) }
        // Background: inside the grid, below the one line of text.
        let bg = at(w / 2, h * 3 / 4)
        XCTAssertTrue(near(bg, rgb(scheme.background)), "background \(bg) vs \(rgb(scheme.background)) for \(scheme.id)", file: file, line: line)
        // Some pixel of the first row is the scheme's ANSI red.
        let rowH = 30
        var found = false
        for y in 8..<min(h, 8 + rowH) { for x in 8..<min(w, 200) where near(at(x, y), rgb(scheme.ansi[1]), 24) { found = true } }
        XCTAssertTrue(found, "no \(scheme.id) red in the first row", file: file, line: line)
    }

    func testTerminalTabPaintsTheChosenScheme() throws {
        let a = try XCTUnwrap(TerminalScheme.darkSchemes.first { $0.id != "onedark" })
        let b = try XCTUnwrap(TerminalScheme.lightSchemes.first)
        TerminalScheme.choice = .scheme(a.id)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
        window.overrideUserInterfaceStyle = .dark
        let host = TerminalHostView(cols: 40, rows: 10)
        host.frame = window.bounds
        window.addSubview(host)
        window.isHidden = false
        host.terminal.mirrorFeed("\u{1B}[31m██████████\u{1B}[0m")
        check(host, a)
        TerminalScheme.choice = .scheme(b.id)
        host.terminal.mirrorFeed(" ")
        check(host, b)
    }

    /// Regression test (Discord: xy): every terminal scheme must paint an
    /// unmistakable selection highlight with >= 3.0x contrast against its
    /// background and >= 4.5x foreground legibility, even on low-contrast
    /// base46 themes like `paper` (1.18x) or `chocolate` (1.00x) and over
    /// coloured zsh/powerline10k prompt cells.
    func testSelectionHighlightHasHighContrastOnEveryScheme() throws {
        let allSchemes = [TerminalScheme.binyLight, TerminalScheme.binyDark] + TerminalScheme.base46
        let view = MirrorTerminalView(cols: 40, rows: 10)
        for scheme in allSchemes {
            view.apply(scheme)
            XCTAssertNotEqual(
                view.selectedTextBackgroundColor,
                view.nativeBackgroundColor,
                "selection bg equals terminal bg on \(scheme.id)"
            )
            let selBg = hex(of: view.selectedTextBackgroundColor)
            let selFg = hex(of: view.selectedTextForegroundColor)
            let bgContrast = MirrorTerminalView.contrastRatio(selBg, scheme.background)
            let fgContrast = MirrorTerminalView.contrastRatio(selFg, selBg)
            XCTAssertGreaterThanOrEqual(bgContrast, 3.0, "\(scheme.id): selection bg contrast \(bgContrast) too low")
            XCTAssertGreaterThanOrEqual(fgContrast, 4.5, "\(scheme.id): selection fg contrast \(fgContrast) too low")
        }

        // Verify actual rendered selection pixels on the `paper` light scheme
        // over a powerline10k-style coloured background segment.
        let paper = try XCTUnwrap(TerminalScheme.base46(named: "paper"))
        TerminalScheme.choice = .scheme(paper.id)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 240))
        window.overrideUserInterfaceStyle = .light
        let host = TerminalHostView(cols: 40, rows: 8)
        host.frame = window.bounds
        window.addSubview(host)
        window.isHidden = false
        host.setNeedsLayout(); host.layoutIfNeeded()
        host.terminal.mirrorFeed("\u{1B}[42;30m  main  \u{1B}[0m hello world")
        host.terminal.setSelectionRange(start: Position(col: 0, row: 0), end: Position(col: 14, row: 0))
        host.terminal.setNeedsDisplay(); host.terminal.layoutIfNeeded()
        let (w, h, px) = pixels(host)
        let expectedSel = rgb(hex(of: host.terminal.selectedTextBackgroundColor))
        var selPixels = 0
        for y in 8..<min(h, 40) {
            for x in 8..<min(w, 240) {
                let i = (y * w + x) * 4
                let p = (Int(px[i]), Int(px[i + 1]), Int(px[i + 2]))
                if near(p, expectedSel, 16) { selPixels += 1 }
            }
        }
        XCTAssertGreaterThan(selPixels, 50, "expected visible selection highlight pixels on paper theme over p10k prompt")
    }

    private func hex(of color: UIColor) -> UInt32 {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        return (UInt32(round(r * 255)) << 16) | (UInt32(round(g * 255)) << 8) | UInt32(round(b * 255))
    }
}
