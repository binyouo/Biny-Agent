import UIKit
import XCTest
@testable import Biny

/// Going back to a page beside iPhone Duo's rail: the page slides in from
/// the left, and the probe must still say it stands beside the rail once
/// it has landed.
@MainActor
final class RailProbeTests: XCTestCase {
    func testBackToAPageBesideTheRailEndsBesideIt() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let navigation = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = navigation
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        print("RAIL window \(window.bounds) insets \(window.safeAreaInsets)")
        try XCTSkipUnless(window.safeAreaInsets.right > 40 && window.safeAreaInsets.left < 1, "no rail on this display")

        let list = navigation.viewControllers[0]
        let probe = RailProbe.Probe(frame: list.view.bounds)
        probe.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        var reports: [Bool] = []
        probe.report = { reports.append($0) }
        list.view.addSubview(probe)
        spin(0.3)
        XCTAssertEqual(reports.last, true)

        navigation.pushViewController(UIViewController(), animated: true)
        spin(1)
        navigation.popViewController(animated: true)
        spin(1.5)
        print("RAIL reports \(reports)")
        XCTAssertEqual(reports.last, true)
    }

    private func spin(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }
}
