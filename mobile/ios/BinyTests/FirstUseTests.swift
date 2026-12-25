import UIKit
import XCTest
@testable import Biny

/// What is made ahead of a launch's first chat (postmortem/467).
@MainActor
final class FirstUseTests: XCTestCase {
    /// A name the system does not know would be asked for in vain.
    func testEverySymbolIsTheSystems() {
        for name in FirstUse.symbolNames {
            XCTAssertNotNil(UIImage(systemName: name), name)
        }
    }

    /// The page's bar asks again as it comes into the window: it is given
    /// the strip already there, and none is laid out a second time.
    func testAPageIsGivenTheStripAlreadyThere() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        XCTAssertNil(KeyboardGuideTracker.install(in: window), "nothing to put it in yet")
        let page = UIViewController()
        window.rootViewController = page
        let first = try XCTUnwrap(KeyboardGuideTracker.install(in: window))
        XCTAssertTrue(KeyboardGuideTracker.install(in: window) === first)
        XCTAssertEqual(page.view.subviews.filter { $0 is KeyboardGuideTracker }.count, 1)
        XCTAssertFalse(first.docked)
    }
}
