import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The working matrix looks its ink up once a frame and fades each dot
/// through the context: the same picture as a colour made for every dot.
@MainActor
final class WorkingIndicatorInkTests: XCTestCase {
    /// The drawing as it was: a colour of its own for each dot.
    private struct PerDot: View {
        let size: CGFloat, t: Double
        var body: some View {
            Canvas { ctx, box in
                let ph = t.truncatingRemainder(dividingBy: AgentWorkingIndicator.period) / AgentWorkingIndicator.period
                let dot = box.width / 6, pitch = box.width * 3 / 8
                let x0 = (box.width - 2 * pitch - dot) / 2, y0 = (box.height - 2 * pitch - dot) / 2
                for (i, v) in AgentWorkingIndicator.levels(ph).enumerated() {
                    let d = dot * (1 + 0.2 * v)
                    let cx = x0 + CGFloat(i % 3) * pitch + dot / 2, cy = y0 + CGFloat(i / 3) * pitch + dot / 2
                    ctx.fill(Path(ellipseIn: CGRect(x: cx - d / 2, y: cy - d / 2, width: d, height: d)),
                             with: .color(Theme.Text.secondary.opacity(0.2 + 0.8 * v)))
                }
            }
            .frame(width: size, height: size)
        }
    }

    private func pixels(_ view: some View, _ scheme: ColorScheme) throws -> [UInt8] {
        let r = ImageRenderer(content: view.environment(\.colorScheme, scheme))
        r.scale = 3
        let img = try XCTUnwrap(r.cgImage)
        var out = [UInt8](repeating: 0, count: img.width * img.height * 4)
        let ctx = try XCTUnwrap(CGContext(data: &out, width: img.width, height: img.height, bitsPerComponent: 8,
                                          bytesPerRow: img.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
        return out
    }

    func testDotsLookTheSame() throws {
        var shown = Set<[UInt8]>()
        for scheme in [ColorScheme.light, .dark] {
            for size in [10.0, 14.0] {
                for t in [0.0, 0.4, 0.9, 1.3] {
                    let now = try pixels(AgentWorkingIndicator(size: size, time: t), scheme)
                    let was = try pixels(PerDot(size: size, t: t), scheme)
                    XCTAssertEqual(now.count, was.count)
                    let worst = zip(now, was).map { abs(Int($0) - Int($1)) }.max() ?? 255
                    XCTAssertLessThanOrEqual(worst, 1, "size \(size) t \(t) \(scheme): off by \(worst)")
                    XCTAssertGreaterThan(now.max() ?? 0, 40, "nothing drawn")
                    shown.insert(now)
                }
            }
        }
        XCTAssertEqual(shown.count, 16, "each moment, size and look draws its own picture")
    }
}
