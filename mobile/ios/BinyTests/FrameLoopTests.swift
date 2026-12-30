import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The small looping marks (a spinner) play on the render
/// server: nothing of the app runs per frame, and they look as they did when
/// SwiftUI drew each frame.
@MainActor
final class FrameLoopTests: XCTestCase {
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

    private func players(_ root: UIView) -> [FrameLoop.LoopView] {
        var out: [FrameLoop.LoopView] = []
        func walk(_ v: UIView, _ l: CALayer) {
            if let p = v as? FrameLoop.LoopView { out.append(p) }
            v.subviews.forEach { walk($0, $0.layer) }
            if let m = v.mask { walk(m, m.layer) }
        }
        walk(root, root.layer)
        return out
    }

    /// How far the middle of the window is from its background, and its colour.
    private func mark(_ window: UIWindow, side: CGFloat) throws -> (lit: Int, darkest: Int, lightest: Int) {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        let cg = try XCTUnwrap(image.cgImage), scale = image.scale, n = Int(side * scale)
        var px = [UInt8](repeating: 0, count: n * n * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: -(CGFloat(cg.width) - CGFloat(n)) / 2, y: -(CGFloat(cg.height) - CGFloat(n)) / 2, width: CGFloat(cg.width), height: CGFloat(cg.height)))
        let grey = stride(from: 0, to: px.count, by: 4).map { Int(px[$0]) }
        let page = grey[0]
        return (grey.filter { abs($0 - page) > 24 }.count, grey.min()!, grey.max()!)
    }

    /// The marks draw in both looks (a colour under a UIKit mask).
    func testMarksDrawInBothLooks() throws {
        for (name, view, side) in [("spinner", AnyView(Spinner(size: .small)), 17.0)] {
            for style in [UIUserInterfaceStyle.light, .dark] {
                try onScreen(view, style) { window in
                    // A mark dims and brightens as it turns: the strongest of
                    // a few shots, not whichever moment the first one met.
                    var m = try mark(window, side: side)
                    for _ in 0..<5 {
                        wait(0.23)
                        let next = try mark(window, side: side)
                        m = (max(m.lit, next.lit), min(m.darkest, next.darkest), max(m.lightest, next.lightest))
                    }
                    XCTAssertGreaterThan(m.lit, 60, "\(name) is drawn")
                    if style == .light { XCTAssertLessThan(m.darkest, 190, name) } else { XCTAssertGreaterThan(m.lightest, 90, name) }
                    print("FRAMELOOP", name, style.rawValue, m, "players", players(window).count)
                }
            }
        }
    }

    /// 25 frames a second for 1.6 s, a mark going dim and coming back.
    private static func blinking(_ side: CGFloat) -> FrameLoop.Clip {
        FrameLoop.Clip(name: "blinking", side: side, count: 40, period: 1.6) { cg, frame in
            cg.setFillColor(gray: 0, alpha: frame < 20 ? 1 : 0.3)
            cg.fill(CGRect(x: 0, y: 0, width: side, height: side))
        }
    }

    func testItPlaysOnlyOnScreen() {
        let clip = Self.blinking(14)
        let view = FrameLoop.LoopView(frame: CGRect(x: 0, y: 0, width: 14, height: 14))
        view.play(clip, scale: 3)
        XCTAssertFalse(view.isPlaying, "off screen it has nothing to play for")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        window.addSubview(view)
        XCTAssertTrue(view.isPlaying)
        let a = view.layer.animation(forKey: FrameLoop.LoopView.key) as? CAKeyframeAnimation
        XCTAssertEqual(a?.values?.count, 40, "25 frames a second for 1.6 s")
        XCTAssertEqual(a?.calculationMode, .discrete)
        XCTAssertEqual(a?.repeatCount, .infinity)
        XCTAssertEqual(a?.isRemovedOnCompletion, false, "it goes on after the app comes back")
        view.removeFromSuperview()
        XCTAssertFalse(view.isPlaying)
    }

    /// The colour isn't in the frames: it is the text's own, and turns with
    /// the look while the mark plays.
    func testInkFollowsTheLook() throws {
        let solid = FrameLoop.Clip(name: "solid", side: 20, count: 2, period: 1) { cg, _ in
            cg.setFillColor(gray: 0, alpha: 1)
            cg.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
        }
        try onScreen(FrameLoop(clip: solid).foregroundStyle(Theme.Text.secondary), .light) { window in
            for style in [UIUserInterfaceStyle.light, .dark, .light] {
                window.overrideUserInterfaceStyle = style
                wait(0.4)
                var r: CGFloat = 0
                UIColor(Theme.Text.secondary).resolvedColor(with: .init(userInterfaceStyle: style)).getRed(&r, green: nil, blue: nil, alpha: nil)
                XCTAssertEqual(Double(try middle(window)), Double(r) * 255, accuracy: 3, "look \(style.rawValue)")
            }
        }
    }

    /// The red of the window's middle pixel.
    private func middle(_ window: UIWindow) throws -> Int {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        let cg = try XCTUnwrap(image.cgImage)
        var px = [UInt8](repeating: 0, count: 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: -cg.width / 2, y: -cg.height / 2, width: cg.width, height: cg.height))
        return Int(px[0])
    }

    /// One set of frames for every mark of a size.
    func testFramesAreShared() {
        let a = FrameLoop.frames(Self.blinking(12), scale: 3), b = FrameLoop.frames(Self.blinking(12), scale: 3)
        XCTAssertEqual(a.count, 40)
        XCTAssertTrue(zip(a, b).allSatisfy { $0 === $1 })
        XCTAssertEqual(a.first?.width, 36)
    }

}
