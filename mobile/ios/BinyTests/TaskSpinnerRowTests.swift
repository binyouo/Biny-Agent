import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// A task being worked on turns a spinner where the other tasks have a
/// circle. The spinner's baseline is its top edge, so in a row set on the
/// text's baseline it hung below the words and the row stood half as tall
/// again (iPhone Duo screenshot, 2026-12-23).
@MainActor
final class TaskSpinnerRowTests: XCTestCase {
    private func size(of view: some View) -> CGSize {
        UIHostingController(rootView: view.fixedSize()).sizeThatFits(in: CGSize(width: 350, height: 2000))
    }

    func testSpinnerMarkTakesTheCirclesPlace() {
        for font in [Font.footnote, .subheadline] {
            let circle = size(of: HStack(alignment: .firstTextBaseline, spacing: 8) { Image(systemName: "circle").font(font); Text("Phase 1").font(font) })
            let spinner = size(of: HStack(alignment: .firstTextBaseline, spacing: 8) { SpinnerMark().font(font); Text("Phase 1").font(font) })
            XCTAssertEqual(spinner.height, circle.height, accuracy: 0.5)
            XCTAssertEqual(spinner.width, circle.width, accuracy: 0.5)
        }
    }

}
