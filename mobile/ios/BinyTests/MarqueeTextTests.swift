import SwiftUI
import UIKit
import XCTest
@testable import Biny

private struct MarqueePage: View {
    let title: String

    var body: some View {
        Color.black
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    TitleCapsule(title: title, maxWidth: 220, marquee: true) { EmptyView() }
                }
            }
    }
}

/// A chat's title runs in its capsule on Core Animation, where the user can
/// see it. As a SwiftUI `repeatForever` it re-rendered the bar every frame,
/// and the run sometimes ended up outside the capsule's clip while the
/// still line was hidden for it: an empty capsule (iPhone Duo, 2026-12-22).
@MainActor
final class MarqueeTextTests: XCTestCase {
    private func host(_ title: String, until done: (UIWindow) -> Bool = { _ in false }) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = UIHostingController(rootView: NavigationStack { MarqueePage(title: title) })
        window.makeKeyAndVisible()
        addTeardownBlock { window.isHidden = true }
        let deadline = Date().addingTimeInterval(3)
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        while !done(window), Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        return window
    }

    private static func runs(in view: UIView) -> [RunView] {
        (view as? RunView).map { [$0] } ?? view.subviews.flatMap { runs(in: $0) }
    }

    func testLongTitleRunsInsideTheCapsule() throws {
        let title = "魔兽永恒术士转职建议以及天赋和装备的完整搭配方案与副本攻略"
        let window = try host(title) { !Self.runs(in: $0).isEmpty }
        let run = try XCTUnwrap(Self.runs(in: window).first, "a title too long for the capsule runs")
        XCTAssertTrue(run.isRunning, "moved by Core Animation")
        XCTAssertEqual(run.labelText, title)
        XCTAssertGreaterThan(run.bounds.width, 80)
        XCTAssertGreaterThan(run.bounds.height, 10)
        // The line sits inside the run's own box, top to bottom, where it shows.
        let strip = run.stripFrame
        XCTAssertGreaterThanOrEqual(strip.minY, -0.5)
        XCTAssertLessThanOrEqual(strip.maxY, run.bounds.height + 0.5)
        XCTAssertGreaterThan(run.lap, run.bounds.width, "a lap is the whole text and the gap")
        // And on screen: inside the window's top bar.
        let onScreen = run.convert(run.bounds, to: window)
        XCTAssertTrue(window.bounds.intersects(onScreen))
        XCTAssertLessThan(onScreen.minY, 120)
    }

    func testShortTitleStandsStill() throws {
        let window = try host("Hi")
        XCTAssertTrue(Self.runs(in: window).isEmpty, "a title that fits doesn't run")
    }

    func testRunStopsOffScreenAndStartsAgainOnIt() {
        let run = RunView(frame: CGRect(x: 0, y: 0, width: 120, height: 20))
        run.set(text: String(repeating: "long title ", count: 8), font: .preferredFont(forTextStyle: .subheadline), color: .white)
        run.layoutIfNeeded()
        XCTAssertFalse(run.isRunning, "no animation while off screen")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
        window.addSubview(run)
        run.layoutIfNeeded()
        XCTAssertTrue(run.isRunning)
        run.removeFromSuperview()
        XCTAssertFalse(run.isRunning)
    }

    /// The still line and the running one are the same font, so the swap
    /// between them never shifts a glyph.
    func testOneFontForBothLines() {
        let semibold = MarqueeText.font(.subheadline, weight: .semibold, size: .large)
        let plain = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: UITraitCollection(preferredContentSizeCategory: .large))
        XCTAssertEqual(semibold.pointSize, plain.pointSize, accuracy: 0.01)
        let bigger = MarqueeText.font(.subheadline, weight: .semibold, size: .xxxLarge)
        XCTAssertGreaterThan(bigger.pointSize, semibold.pointSize, "follows Dynamic Type")
    }
}
