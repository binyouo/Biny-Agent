import XCTest
@testable import Biny

/// The launch crash-loop breaker: two unsettled launches in a row send the
/// third into safe mode; it sticks for that build; a new build or the
/// reader's "Open Normally" leaves it.
@MainActor
final class LaunchGuardTests: XCTestCase {
    /// A fresh store per test, so no test sees another's launches.
    private lazy var defaults: UserDefaults = {
        let name = "LaunchGuardTests.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        return d
    }()

    private func launch(_ build: String = "1") -> LaunchGuard { LaunchGuard(defaults: defaults, build: build) }

    func testSettledLaunchesStayNormal() {
        for _ in 0..<5 {
            let g = launch()
            XCTAssertFalse(g.safeMode)
            g.markSettled()
        }
    }

    func testTwoUnsettledLaunchesMakeTheThirdSafe() {
        XCTAssertFalse(launch().safeMode) // hung
        XCTAssertFalse(launch().safeMode) // hung again
        let third = launch()
        XCTAssertTrue(third.safeMode)
        XCTAssertTrue(third.alertPending)
    }

    func testSafeModeSticksForTheBuildEvenWhenSettled() {
        _ = launch(); _ = launch()
        launch().markSettled()
        let next = launch()
        XCTAssertTrue(next.safeMode)
    }

    func testANewBuildTriesNormally() {
        _ = launch(); _ = launch()
        XCTAssertTrue(launch().safeMode)
        let updated = launch("2")
        XCTAssertFalse(updated.safeMode)
    }

    func testOpenNormallyThatHangsGoesStraightBackToSafe() {
        _ = launch(); _ = launch()
        let safe = launch()
        safe.openNormally()
        XCTAssertFalse(safe.safeMode)
        // The normal home hung: the very next launch is safe again.
        XCTAssertTrue(launch().safeMode)
    }

    func testOpenNormallyThatSettlesStaysNormal() {
        _ = launch(); _ = launch()
        let safe = launch()
        safe.openNormally()
        safe.markSettled()
        XCTAssertFalse(launch().safeMode)
    }

    func testLeavingForTheBackgroundCountsAsSettled() {
        launch().sceneLeft(toBackground: true)
        launch().sceneLeft(toBackground: true)
        XCTAssertFalse(launch().safeMode)
    }
}
