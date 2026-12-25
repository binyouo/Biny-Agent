import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// Long dictated words must leave the pill's cancel and done buttons on the
/// screen (X: @Neil5173): the pill sat in the composer's row as a button,
/// which is given its ideal width — the whole transcript on one line. It
/// has the card's field's place, which is the width there is.
@MainActor
final class AgentComposerDictationRowTests: XCTestCase {
    private final class Box { var doneMaxX: CGFloat = 0 }

    private struct Row: View {
        let box: Box
        let words = String(repeating: "帮我把这个页面的标题改成深色模式下也能看清，然后再检查一遍 ", count: 6)

        var body: some View {
            ComposerBarLayout(card: true) {
                pill
                Color.gray.frame(width: 32, height: 32)
                    .layoutValue(key: ComposerBarLayout.Leading.self, value: true)
                Color.gray.frame(width: 38, height: 38)
            }
            .padding(.horizontal, 16)
        }

        // The pill's shape: words that truncate, then its round buttons.
        private var pill: some View {
            HStack(spacing: 10) {
                Text(words).lineLimit(1).truncationMode(.head).frame(maxWidth: .infinity, alignment: .leading)
                Color.red.frame(width: 30, height: 30)
                Color.blue.frame(width: 30, height: 30)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxX } action: { box.doneMaxX = $0 }
            }
        }
    }

    private func doneMaxX() throws -> (CGFloat, CGFloat) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let box = Box()
        window.rootViewController = UIHostingController(rootView: Row(box: box))
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        defer { window.isHidden = true }
        return (box.doneMaxX, window.bounds.width)
    }

    func testLongWordsKeepTheButtonsOnScreen() throws {
        let (x, width) = try doneMaxX()
        XCTAssertGreaterThan(x, 0)
        XCTAssertLessThanOrEqual(x, width, "done is off the screen")
    }
}
