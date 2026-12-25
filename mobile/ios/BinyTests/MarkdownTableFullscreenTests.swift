import MarkdownUI
import UIKit
import XCTest
@testable import Biny

@MainActor
final class MarkdownTableFullscreenTests: XCTestCase {
    // MARK: - Fake Orientation Driver

    private final class FakeDriver: TableOrientationDriver {
        var currentMask: UIInterfaceOrientationMask
        var isFree: Bool
        var isSideways: Bool
        var deviceIsPhysicallyLandscape: Bool

        private(set) var allowed: [UIInterfaceOrientationMask] = []
        private(set) var requested: [UIInterfaceOrientationMask] = []

        init(
            mask: UIInterfaceOrientationMask = .allButUpsideDown,
            isFree: Bool = false,
            isSideways: Bool = false,
            deviceIsPhysicallyLandscape: Bool = false
        ) {
            self.currentMask = mask
            self.isFree = isFree
            self.isSideways = isSideways
            self.deviceIsPhysicallyLandscape = deviceIsPhysicallyLandscape
        }

        func allow(_ mask: UIInterfaceOrientationMask) {
            currentMask = mask
            allowed.append(mask)
        }

        func request(_ mask: UIInterfaceOrientationMask) {
            requested.append(mask)
            if mask == .landscapeRight || mask == .landscapeLeft || mask == .landscape {
                isSideways = true
            } else if mask == .portrait {
                isSideways = false
            }
        }
    }

    // MARK: - Table Parsing & Model Preservation

    func testParsesGfmTableAlignmentsAndRows() throws {
        let md = """
        | 指标 | 状态 | 延迟 | 备注 |
        | :--- | :---: | ---: | --- |
        | API | **正常** | `12ms` | [详情](https://example.com) |
        | DB | 慢 | 48ms | 索引重建中 |
        """
        let model = try XCTUnwrap(MarkdownTableModel.parse(md))
        XCTAssertEqual(model.columnCount, 4)
        XCTAssertEqual(model.bodyRowCount, 2)
        XCTAssertEqual(model.totalRowCount, 3)
        XCTAssertEqual(model.alignments, [.leading, .center, .trailing, .leading])
        XCTAssertEqual(model.headers, ["指标", "状态", "延迟", "备注"])
        XCTAssertEqual(model.rows[0], ["API", "**正常**", "`12ms`", "[详情](https://example.com)"])
        XCTAssertEqual(model.rows[1], ["DB", "慢", "48ms", "索引重建中"])
    }

    func testRoundTripsMarkdownUIRenderedTable() throws {
        let input = """
        | Name | Count | Ratio |
        | :--- | :---: | ---: |
        | Alpha | 10 | 50% |
        | Beta | 20 | 100% |
        """
        let rendered = MarkdownContent(input).renderMarkdown()
        let model = try XCTUnwrap(MarkdownTableModel.parse(rendered))
        XCTAssertEqual(model.columnCount, 3)
        XCTAssertEqual(model.bodyRowCount, 2)
        XCTAssertEqual(model.alignments, [.leading, .center, .trailing])
        XCTAssertEqual(model.headers, ["Name", "Count", "Ratio"])
        XCTAssertEqual(model.rows, [["Alpha", "10", "50%"], ["Beta", "20", "100%"]])
    }

    func testSplitRowHandlesEscapedPipesAndBackslashInCodeSpan() {
        XCTAssertEqual(
            MarkdownTableModel.splitRow(#"| `a \| b` | `\` | plain \| pipe | ok |"#),
            ["`a | b`", #"`\`"#, "plain | pipe", "ok"]
        )
        XCTAssertEqual(
            MarkdownTableModel.splitRow("a | b | c"),
            ["a", "b", "c"]
        )
    }

    func testNormalizesRaggedRowsAndCrlf() throws {
        let md = "| A | B | C |\r\n| --- | --- | --- |\r\n| 1 |\r\n| 2 | 3 | 4 | 5 |"
        let model = try XCTUnwrap(MarkdownTableModel.parse(md))
        XCTAssertEqual(model.rows, [
            ["1", "", ""],
            ["2", "3", "4"],
        ])
    }

    func testRejectsNonTableInput() {
        XCTAssertNil(MarkdownTableModel.parse("Just a paragraph"))
        XCTAssertNil(MarkdownTableModel.parse("| only one line |"))
        XCTAssertNil(MarkdownTableModel.parse("| a | b |\n| --- |"))
        XCTAssertNil(MarkdownTableModel.parse("| a | b |\n| not | delimiter |"))
    }

    func testInlineCellMarkdownProtectsBlockMarkersWithoutBreakingInlines() {
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("- 10"), "\\- 10")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("* item"), "\\* item")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("> 5"), "\\> 5")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("# Title"), "\\# Title")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("1. First"), "1\\. First")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("2) Second"), "2\\) Second")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("---"), "\\---")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("```"), "\\```")

        // Regular inline syntax and values stay untouched.
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("**bold**"), "**bold**")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("*italic*"), "*italic*")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("-10"), "-10")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("#1"), "#1")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("`code`"), "`code`")
        XCTAssertEqual(MarkdownTableModel.inlineCellMarkdown("[doc](https://example.com)"), "[doc](https://example.com)")

        // Guarded cell renders as a paragraph, never a list or heading.
        let html = MarkdownContent(MarkdownTableModel.inlineCellMarkdown("- 10")).renderHTML()
        XCTAssertFalse(html.contains("<ul"), html)
        XCTAssertTrue(html.contains("- 10"), html)
    }

    func testTsvExportStripsMarkdownAndSanitizesTabs() throws {
        let md = """
        | Col 1 | Col 2 |
        | --- | --- |
        | **Bold** | `code` |
        | [Link](https://example.com) | plain |
        """
        let model = try XCTUnwrap(MarkdownTableModel.parse(md))
        XCTAssertEqual(model.tsv(), "Col 1\tCol 2\nBold\tcode\nLink\tplain")
    }

    // MARK: - Orientation Lifecycle

    func testPhonePortraitEntersLandscapeAndRestoresPortraitOnExit() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: false, isSideways: false)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        XCTAssertTrue(controller.isActive)
        XCTAssertEqual(driver.allowed, [.landscape])
        XCTAssertEqual(driver.requested, [.landscapeRight])
        XCTAssertTrue(driver.isSideways)

        // Duplicate enter is idempotent.
        controller.enter()
        XCTAssertEqual(driver.allowed, [.landscape])
        XCTAssertEqual(driver.requested, [.landscapeRight])

        controller.exit()
        XCTAssertFalse(controller.isActive)
        XCTAssertEqual(driver.allowed, [.landscape, .allButUpsideDown])
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait])
        XCTAssertFalse(driver.isSideways)

        // Duplicate exit is idempotent.
        controller.exit()
        XCTAssertEqual(driver.allowed, [.landscape, .allButUpsideDown])
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait])
    }

    func testEnsureLandscapeAfterPresentRecoversDroppedGeometryUpdate() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: false, isSideways: false)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        // Simulate UIKit dropping the initial geometry update during modal presentation.
        driver.isSideways = false

        controller.ensureLandscapeAfterPresent()
        XCTAssertEqual(driver.requested, [.landscapeRight, .landscapeRight])
        XCTAssertTrue(driver.isSideways)

        // Already sideways -> no redundant request.
        controller.ensureLandscapeAfterPresent()
        XCTAssertEqual(driver.requested, [.landscapeRight, .landscapeRight])
    }

    func testReconcileAfterDismissRecoversDroppedPortraitUpdate() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: false, isSideways: false, deviceIsPhysicallyLandscape: false)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        controller.exit()
        // Simulate UIKit ignoring the portrait request while dismissing.
        driver.isSideways = true

        controller.reconcileAfterDismiss()
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait, .portrait])
        XCTAssertFalse(driver.isSideways)

        // Second reconcile after pending flag cleared does nothing.
        driver.isSideways = true
        controller.reconcileAfterDismiss()
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait, .portrait])
    }

    func testReconcileAfterDismissRespectsPhysicallyLandscapeDevice() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: false, isSideways: false, deviceIsPhysicallyLandscape: true)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        controller.exit()
        driver.isSideways = true

        controller.reconcileAfterDismiss()
        // Device is physically held sideways, so don't fight the user.
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait])
    }

    func testPhoneAlreadyLandscapeDoesNotForcePortraitOnExit() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: false, isSideways: true)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        XCTAssertEqual(driver.allowed, [.landscape])
        XCTAssertTrue(driver.requested.isEmpty)

        controller.exit()
        XCTAssertEqual(driver.allowed, [.landscape, .allButUpsideDown])
        XCTAssertTrue(driver.requested.isEmpty)
        XCTAssertFalse(controller.pendingPortraitReconcile)
    }

    func testPortraitLockedParentRestoresPortraitLockOnExit() {
        let driver = FakeDriver(mask: .portrait, isFree: false, isSideways: false)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        XCTAssertEqual(driver.allowed, [.landscape])
        XCTAssertEqual(driver.requested, [.landscapeRight])

        controller.exit()
        XCTAssertEqual(driver.allowed, [.landscape, .portrait])
        XCTAssertEqual(driver.requested, [.landscapeRight, .portrait])
    }

    func testFreeDeviceIpadOrDuoNeverForcesOrientation() {
        let driver = FakeDriver(mask: .allButUpsideDown, isFree: true, isSideways: false)
        let controller = TableFullscreenOrientationController(driver: driver)

        controller.enter()
        XCTAssertTrue(controller.isActive)
        XCTAssertTrue(driver.allowed.isEmpty)
        XCTAssertTrue(driver.requested.isEmpty)

        controller.ensureLandscapeAfterPresent()
        XCTAssertTrue(driver.requested.isEmpty)

        controller.exit()
        XCTAssertFalse(controller.isActive)
        XCTAssertTrue(driver.allowed.isEmpty)
        XCTAssertTrue(driver.requested.isEmpty)
    }
}
