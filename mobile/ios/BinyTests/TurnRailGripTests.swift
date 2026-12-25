import UIKit
import XCTest
@testable import Biny

/// The hold on the message rail leaves nothing behind with its chat, and
/// goes without taking the app along: as an `isolated deinit` it could
/// abort on iOS 26.3 while a chat was let go.
@MainActor
final class TurnRailGripTests: XCTestCase {
    func testARailLetGoTakesItsPressesOffTheWindows() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.isHidden = false
        defer { window.isHidden = true }
        let anchor = UIView(frame: CGRect(x: 0, y: 0, width: 20, height: 200))
        window.addSubview(anchor)
        func presses() -> Int { (window.gestureRecognizers ?? []).filter { $0 is TurnRailPress }.count }
        let before = presses()
        for _ in 0..<50 {
            weak var gone: TurnRailGrip?
            autoreleasepool {
                let grip = TurnRailGrip()
                gone = grip
                grip.anchor = anchor
                grip.place()
                XCTAssertEqual(presses(), before + 1)
            }
            XCTAssertNil(gone)
            XCTAssertEqual(presses(), before)
        }
    }

    func testARailLetGoOffTheMainThread() async {
        final class Box: @unchecked Sendable { var grip: TurnRailGrip? }
        let box = Box()
        box.grip = TurnRailGrip()
        await Task.detached { box.grip = nil }.value
        XCTAssertNil(box.grip)
    }
}
