import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The thinking orb is drawn once, off the main thread, and played by the
/// render server; it looks as it did when each frame was drawn as it came.
@MainActor
final class OrbLoopTests: XCTestCase {
    private func onScreen<T>(_ view: some View, _ style: UIUserInterfaceStyle, _ body: @MainActor (UIWindow) async throws -> T) async throws -> T {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: view.frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(uiColor: .systemBackground)).ignoresSafeArea())
        window.isHidden = false
        window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        try await Task.sleep(for: .milliseconds(300))
        return try await body(window)
    }

    private func orbs(_ root: UIView) -> [OrbLoop.OrbView] {
        (root as? OrbLoop.OrbView).map { [$0] } ?? root.subviews.flatMap(orbs)
    }

    private func playing(_ window: UIWindow) async throws -> OrbLoop.OrbView {
        let orb = try XCTUnwrap(orbs(window).first)
        for _ in 0..<100 where !orb.isPlaying { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(orb.isPlaying)
        return orb
    }

    /// The red of each pixel in the middle of the window, 24 points a side.
    private func pixels(_ window: UIWindow) throws -> [Int] {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        let cg = try XCTUnwrap(image.cgImage), n = Int(24 * image.scale)
        let cut = try XCTUnwrap(cg.cropping(to: CGRect(x: (cg.width - n) / 2, y: (cg.height - n) / 2, width: n, height: n)))
        var px = [UInt8](repeating: 0, count: n * n * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cut, in: CGRect(x: 0, y: 0, width: n, height: n))
        return stride(from: 0, to: px.count, by: 4).map { Int(px[$0]) }
    }

    /// A frame as the app used to draw it.
    private struct Drawn: View {
        let frame: Int
        let size: CGFloat
        @Environment(\.colorScheme) private var scheme
        var body: some View {
            Canvas { gc, box in
                gc.scaleBy(x: box.width / OrbSolving.canvas, y: box.width / OrbSolving.canvas)
                for dot in OrbSolving.frame(at: Double(frame) / Double(OrbLoop.count) * OrbSolving.loop) {
                    gc.fill(Path(ellipseIn: CGRect(x: dot.x - dot.r, y: dot.y - dot.r, width: dot.r * 2, height: dot.r * 2)),
                            with: .color(Color(white: scheme == .dark ? 1 - dot.ink : dot.ink)))
                }
            }
            .frame(width: size, height: size)
            .opacity(0.8)
        }
    }

    func testItLooksAsItWasDrawn() async throws {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for (size, frame) in [(CGFloat(16), 0), (16, 57), (14, 200), (14, OrbLoop.count - 1)] {
                let was = try await onScreen(Drawn(frame: frame, size: size), style) { try pixels($0) }
                let now = try await onScreen(ThinkingOrb(size: size), style) { window in
                    try await playing(window).hold(frame)
                    return try pixels(window)
                }
                let page = was[0]
                let ink = [was, now].map { $0.reduce(0) { $0 + abs($1 - page) } }
                let far = zip(was, now).filter { abs($0 - $1) > 64 }.count
                print("ORB", style.rawValue, size, frame, "ink", ink, "far", far)
                XCTAssertGreaterThan(ink[0], 5000)
                XCTAssertLessThan(abs(Double(ink[1]) / Double(ink[0]) - 1), 0.12)
                XCTAssertEqual(far, 0)
            }
        }
    }

    func testItPlaysOnlyOnScreenAndOnTheWallClock() async throws {
        let gone = try await onScreen(ThinkingOrb(size: 14), .light) { window in
            let orb = try await playing(window)
            let a = try XCTUnwrap(orb.layer.animation(forKey: OrbLoop.OrbView.key) as? CAKeyframeAnimation)
            XCTAssertEqual(a.values?.count, OrbLoop.count)
            XCTAssertEqual(a.isRemovedOnCompletion, false, "it goes on after the app comes back")
            let into = (CACurrentMediaTime() - a.beginTime).truncatingRemainder(dividingBy: OrbLoop.period)
            let clock = Date.now.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: OrbLoop.period)
            let apart = abs(into - clock)
            XCTAssertLessThan(min(apart, OrbLoop.period - apart), 0.05)
            return orb
        }
        XCTAssertNil(gone.window)
        XCTAssertFalse(gone.isPlaying)
    }

    /// The last frame leads back into the first.
    func testThePassComesBackRound() {
        let step = OrbSolving.loop / Double(OrbLoop.count)
        let first = OrbSolving.frame(at: 0), last = OrbSolving.frame(at: OrbSolving.loop - step)
        for dot in first {
            let near = last.map { hypot($0.x - dot.x, $0.y - dot.y) }.min() ?? 9
            XCTAssertLessThan(near, 0.4)
        }
    }
}
