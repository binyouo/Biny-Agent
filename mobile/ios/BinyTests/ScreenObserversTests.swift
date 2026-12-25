import XCTest
@testable import Biny

/// PM-386: every chat opened made a ScreenLiveModel whose block observers
/// were never removed, so each settings write and keyboard move ran the
/// blocks of every chat opened that session.
@MainActor
final class ScreenObserversTests: XCTestCase {
    func testTokensGoWithTheirHolder() {
        let name = Notification.Name("ScreenObserversTests.ping")
        var calls = 0
        var holder: ObserverTokens? = ObserverTokens()
        holder?.tokens = [NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in calls += 1 }]
        NotificationCenter.default.post(name: name, object: nil)
        XCTAssertEqual(calls, 1)
        holder = nil
        NotificationCenter.default.post(name: name, object: nil)
        XCTAssertEqual(calls, 1, "the observer outlived its holder")
    }

    func testScreenModelIsFreedAndMadeOnlyWhenShown() {
        let app = AppModel()
        weak var gone: ScreenLiveModel?
        do {
            let ws = WorkspaceModel(threadId: "t1", app: app)
            gone = ws.screen
            XCTAssertNotNil(gone)
        }
        XCTAssertNil(gone, "the screen model outlived its chat")
    }
}
