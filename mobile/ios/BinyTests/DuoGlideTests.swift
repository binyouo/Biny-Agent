import UIKit
import XCTest
@testable import Biny

/// The fold glide must never leave a pane sized through its own scale: a
/// layout pass while it runs has to give the pane the frame it is given.
@MainActor
final class DuoGlideTests: XCTestCase {
    func testLayoutDuringGlideKeepsTheFrameItIsGiven() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 669, height: 951))
        let container = UIView(frame: window.bounds)
        window.addSubview(container)
        window.isHidden = false
        let pane = UIView(frame: CGRect(x: 0, y: 0, width: 669, height: 951))
        container.addSubview(pane)

        // Was half of the open display (the book), now the whole of it.
        DuoHomeController.glide([(pane, CGRect(x: 334, y: 0, width: 335, height: 951))], in: container)
        XCTAssertTrue(pane.transform.isIdentity)

        // The window moves to the outer display mid-glide.
        pane.frame = CGRect(x: 0, y: 0, width: 466, height: 678)
        XCTAssertEqual(pane.bounds.size, CGSize(width: 466, height: 678))
        XCTAssertNotNil(pane.layer.animation(forKey: "duoGlide"))
    }
}
