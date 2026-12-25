import UIKit
import XCTest
@testable import Biny

/// Each workspace's own logo, sent by the computer's Biny as a data: URL,
/// shows on its card; a space folded from several workspaces takes any of
/// theirs.
@MainActor
final class HerdrWorkspaceIconTests: XCTestCase {
    private func dataURL() -> String {
        // 96px, as the server draws them.
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let img = UIGraphicsImageRenderer(size: CGSize(width: 96, height: 96), format: format).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 96, height: 96))
        }
        return "data:image/png;base64," + img.pngData()!.base64EncodedString()
    }

    func testDecodesADataURL() {
        let img = AgentsModel.dataImage(dataURL())
        XCTAssertNotNil(img)
        XCTAssertEqual(img?.size.width ?? 0, 32, accuracy: 0.5, "96px at 3x is a 32pt picture")
        XCTAssertNil(AgentsModel.dataImage("data:image/png;base64,bm90IGEgcG5n"))
        XCTAssertNil(AgentsModel.dataImage("https://example.com/logo.png"))
    }

    func testAFoldedSpaceTakesAnyOfItsLogos() {
        let snap = HerdrSnapshot(.object([
            "workspaces": .array([
                .object(["workspace_id": "w1", "label": "biny", "tab_count": 1]),
                .object(["workspace_id": "hc:a", "label": "biny", "tab_count": 2]),
                .object(["workspace_id": "w2", "label": "magpie", "tab_count": 1]),
            ]),
            "tabs": .array([]),
            "panes": .array([]),
        ]))
        let logo = AgentsModel.dataImage(dataURL())!
        let faces = WorkspaceFace.all(snap, muted: [], sort: .herdr, icons: ["w1": logo])
        XCTAssertNil(faces[0].icon, "All has no logo")
        XCTAssertTrue(faces.first { $0.label == "biny" }?.icon === logo)
        XCTAssertNil(faces.first { $0.label == "magpie" }?.icon)
    }
}
