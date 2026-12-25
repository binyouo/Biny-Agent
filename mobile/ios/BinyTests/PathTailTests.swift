import XCTest
@testable import Biny

/// A path that doesn't fit gives up whole leading folders, keeping its
/// anchor and its end: never a cut through the middle of a name.
final class PathTailTests: XCTestCase {
    func testHomePathKeepsTildeAndTail() {
        XCTAssertEqual(PathTail.candidates("~/workspace/projects/biny"),
                       ["~/workspace/projects/biny", "~/…/projects/biny", "~/…/biny"])
    }

    func testAbsoluteAndRelative() {
        XCTAssertEqual(PathTail.candidates("/opt/src/app/"), ["/opt/src/app", "/…/src/app", "/…/app"])
        XCTAssertEqual(PathTail.candidates("src/components/ui"), ["src/components/ui", "…/components/ui", "…/ui"])
    }

    func testShortPathsHaveOneForm() {
        XCTAssertEqual(PathTail.candidates("~/biny"), ["~/biny"])
        XCTAssertEqual(PathTail.candidates("~"), ["~"])
        XCTAssertEqual(PathTail.candidates("/"), ["/"])
        XCTAssertEqual(PathTail.candidates("src"), ["src"])
    }
}
