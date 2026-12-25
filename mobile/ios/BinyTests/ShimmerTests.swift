import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The band over a working label is moved by the render server, and looks as
/// it did when a shader drew each frame on the main thread.
@MainActor
final class ShimmerTests: XCTestCase {
    private func wait(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

    private func onScreen(_ view: some View, _ style: UIUserInterfaceStyle, _ body: (UIWindow) throws -> Void) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = style
        let host = UIHostingController(rootView: view.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(uiColor: .systemBackground)).ignoresSafeArea())
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        wait(0.5)
        try body(window)
    }

    private func sweeps(_ root: UIView) -> [ShimmerSweep.SweepView] {
        (root as? ShimmerSweep.SweepView).map { [$0] } ?? root.subviews.flatMap(sweeps)
    }

    /// The red of each pixel in the middle strip of the window.
    private func strip(_ window: UIWindow) throws -> [Int] {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        let cg = try XCTUnwrap(image.cgImage), w = cg.width, h = Int(40 * image.scale)
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: -(cg.height - h) / 2, width: w, height: cg.height))
        return stride(from: 0, to: px.count, by: 4).map { Int(px[$0]) }
    }

    private func ink(_ color: UIColor, _ style: UIUserInterfaceStyle) -> Int {
        var r: CGFloat = 0
        color.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: nil, blue: nil, alpha: nil)
        return Int((r * 255).rounded())
    }

    /// One colour, so a soft edge can't pass for the inside of a letter.
    private struct Label: View {
        var body: some View {
            Text(verbatim: "Running xcodebuild test -scheme Biny").font(.subheadline).foregroundStyle(Theme.Text.secondary)
        }
    }

    func testTheBandLooksAsTheShaderDrewIt() throws {
        for style in [UIUserInterfaceStyle.light, .dark] {
            var still: [Int] = []
            try onScreen(Label(), style) { still = try strip($0) }
            for phase in [0.25, 0.5, 0.75] {
                var was: [Int] = [], now: [Int] = []
                try onScreen(Label().modifier(ShimmerBand(phase: phase)), style) { was = try strip($0) }
                try onScreen(Label().shimmer(active: true), style) { window in
                    let sweep = try XCTUnwrap(sweeps(window).first)
                    sweep.hold(at: phase)
                    wait(0.1)
                    now = try strip(window)
                }
                XCTAssertEqual(was.count, now.count)
                let page = still[0]
                // Inside the letters the light is the shader's. On their soft
                // edges it isn't: the shader added cover there, so letters
                // grew bolder as the band passed; now they keep their shape.
                let ink = ink(UIColor(Theme.Text.secondary), style)
                let inside = still.indices.filter { abs(still[$0] - ink) <= 1 }
                let off = inside.map { abs(was[$0] - now[$0]) }.max() ?? 255
                let lit = zip(now, still).filter { abs($0 - $1) > 12 }.count
                print("SHIMMER", style.rawValue, phase, "inside", inside.count, "off max", off, "lit", lit)
                XCTAssertGreaterThan(inside.count, 200)
                XCTAssertGreaterThan(lit, 40, "the band lights the text")
                XCTAssertLessThan(off, 6, "look \(style.rawValue) at \(phase)")
                // Only glyphs: the page between them keeps its colour.
                let spill = zip(now, still).filter { $1 == page && abs($0 - page) > 3 }.count
                XCTAssertEqual(spill, 0, "the band stays inside the letters")
            }
        }
    }

    func testItSweepsOnlyOnScreenAndOnTheWallClock() throws {
        let view = ShimmerSweep.SweepView(frame: CGRect(x: 0, y: 0, width: 200, height: 20))
        view.light = UIColor.white.cgColor
        view.layoutIfNeeded()
        XCTAssertFalse(view.isSweeping, "off screen it has nothing to light")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 100))
        window.addSubview(view)
        XCTAssertTrue(view.isSweeping)
        view.frame.size.width = 100
        view.layoutIfNeeded()
        let g = try XCTUnwrap(view.layer.sublayers?.first)
        let a = try XCTUnwrap(g.animation(forKey: ShimmerSweep.SweepView.key) as? CABasicAnimation)
        XCTAssertEqual(a.toValue as? CGFloat, 140, "the band crosses the new width")
        XCTAssertEqual(a.isRemovedOnCompletion, false, "it goes on after the app comes back")
        let into = (CACurrentMediaTime() - a.beginTime).truncatingRemainder(dividingBy: 2)
        let clock = Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2)
        let apart = abs(into - clock)
        XCTAssertLessThan(min(apart, 2 - apart), 0.05)
        view.removeFromSuperview()
        XCTAssertFalse(view.isSweeping)
    }

    /// The label is there once, and is let go of when the work ends.
    func testALabelAtRestHasNoSweep() throws {
        try onScreen(Label().shimmer(active: false), .light) { XCTAssertTrue(sweeps($0).isEmpty) }
        try onScreen(Label().shimmer(active: true), .light) { XCTAssertEqual(sweeps($0).count, 1) }
    }
}
