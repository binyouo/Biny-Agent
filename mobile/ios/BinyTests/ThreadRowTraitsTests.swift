import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A chat row is an equatable cell (postmortem/374), and the list reads a
/// row's background, insets, separator and swipe actions from outside it.
/// Put inside `.equatable()`, the list never saw them: every Recents row
/// came out on the system's own cell colour, pure black in dark mode under
/// the page's grey, and the rows had no swipe actions (postmortem/375).
@MainActor
final class ThreadRowTraitsTests: XCTestCase {
    private func thread(_ i: Int) -> ChatThread {
        let at = Date(timeIntervalSince1970: 1_800_000_000 - Double(i) * 60)
        return ChatThread(.object([
            "id": .string("t\(i)"),
            "title": .string("Chat \(i)"),
            "createdAt": .string(at.ISO8601Format()),
            "updatedAt": .string(at.ISO8601Format()),
        ]))!
    }

    private func cells(in view: UIView) -> [UICollectionViewCell] {
        var out: [UICollectionViewCell] = []
        if let c = view as? UICollectionViewCell { out.append(c) }
        for v in view.subviews { out += cells(in: v) }
        return out
    }

    /// The colour drawn at a point of the window.
    private func pixel(_ window: UIWindow, at p: CGPoint) -> (r: Int, g: Int, b: Int) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1), format: format).image { _ in
            window.drawHierarchy(in: CGRect(x: -p.x, y: -p.y, width: window.bounds.width, height: window.bounds.height), afterScreenUpdates: true)
        }
        var px = [UInt8](repeating: 0, count: 4)
        let ctx = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.draw(image.cgImage!, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return (Int(px[0]), Int(px[1]), Int(px[2]))
    }

    func testRecentsRowsSitOnThePageColour() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        UserDefaults.standard.set(false, forKey: "home.personal")
        UserDefaults.standard.set("recents", forKey: "threads.layout")
        defer {
            UserDefaults.standard.removeObject(forKey: "home.personal")
            UserDefaults.standard.removeObject(forKey: "threads.layout")
        }
        let app = AppModel()
        app.devSeedThreads((0..<12).map(thread), workspaces: [], labels: [])
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        window.rootViewController = UIHostingController(rootView: ThreadsView().environment(app))
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(1.0))
        defer { window.isHidden = true }

        let rows = cells(in: window).filter { $0.window != nil && $0.bounds.height > 30 && !$0.isHidden }
        XCTAssertFalse(rows.isEmpty, "no chat rows on screen")
        let page = UIColor(Theme.Surface.background).resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        page.getRed(&r, green: &g, blue: &b, alpha: &a)
        let want = (Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
        var checked = 0
        for cell in rows {
            let f = cell.convert(cell.bounds, to: window)
            // The row's right end, clear of its title and time.
            let p = CGPoint(x: f.maxX - 6, y: f.midY)
            guard window.bounds.insetBy(dx: 0, dy: 120).contains(p) else { continue }
            let got = pixel(window, at: p)
            XCTAssertLessThanOrEqual(abs(got.r - want.0) + abs(got.g - want.1) + abs(got.b - want.2), 6,
                                     "a chat row at \(f) is drawn \(got), not on the page's \(want)")
            checked += 1
        }
        XCTAssertGreaterThan(checked, 2, "too few rows checked")
    }
}
