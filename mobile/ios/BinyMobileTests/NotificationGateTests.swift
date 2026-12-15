@testable import BinyMobile
import XCTest

final class NotificationGateTests: XCTestCase {
    private func task(_ session: String, run: String, permission: Bool = false, input: Bool? = false) -> RunningTask {
        RunningTask(projectId: "p", projectName: "Demo", sessionId: session, title: "T", runId: run, waitingPermission: permission, waitingInput: input)
    }

    func testHiddenRunsOnlySignalApprovals() {
        var hidden = task("check-in", run: "r1")
        hidden.background = true
        XCTAssertTrue(NotificationGate.runningChanges(from: [hidden], to: [], activeSessionId: "main").isEmpty)
        var waiting = task("check-in", run: "r1", permission: true)
        waiting.background = true
        XCTAssertEqual(NotificationGate.runningChanges(from: [hidden], to: [waiting], activeSessionId: "main"), [.waiting(waiting)])
    }

    func testEachEventIsAdmittedOnce() {
        var gate = NotificationGate()
        XCTAssertTrue(gate.admit("done:r1", sessionId: "s1", foreground: false, viewingSessionId: nil))
        XCTAssertFalse(gate.admit("done:r1", sessionId: "s1", foreground: false, viewingSessionId: nil))
        XCTAssertTrue(gate.admit("done:r2", sessionId: "s1", foreground: false, viewingSessionId: nil))
    }

    func testTheConversationOnScreenIsNotNotifiedAndNotRepostedLater() {
        var gate = NotificationGate()
        XCTAssertFalse(gate.admit("done:r1", sessionId: "s1", foreground: true, viewingSessionId: "s1"))
        XCTAssertFalse(gate.admit("done:r1", sessionId: "s1", foreground: false, viewingSessionId: nil), "seen on screen, not posted after leaving")
        XCTAssertTrue(gate.admit("done:r2", sessionId: "s1", foreground: true, viewingSessionId: "s2"), "another conversation on screen")
        XCTAssertTrue(gate.admit("done:r3", sessionId: "s1", foreground: false, viewingSessionId: "s1"), "in the background the open conversation still notifies")
    }

    func testOnlyTheMostRecentEventsAreRemembered() {
        var gate = NotificationGate(capacity: 2)
        for key in ["a", "b", "c"] { XCTAssertTrue(gate.admit(key, sessionId: "s", foreground: false, viewingSessionId: nil)) }
        XCTAssertFalse(gate.admit("c", sessionId: "s", foreground: false, viewingSessionId: nil))
        XCTAssertTrue(gate.admit("a", sessionId: "s", foreground: false, viewingSessionId: nil), "the oldest key was forgotten")
    }

    func testARunLeavingTheListHasFinished() {
        XCTAssertEqual(NotificationGate.runningChanges(from: [task("s1", run: "r1")], to: [], activeSessionId: nil), [.finished(task("s1", run: "r1"))])
        // 同一会话开始了下一轮：上一轮结束，新一轮只是运行中。
        XCTAssertEqual(NotificationGate.runningChanges(from: [task("s1", run: "r1")], to: [task("s1", run: "r2")], activeSessionId: nil),
                       [.finished(task("s1", run: "r1"))])
        XCTAssertEqual(NotificationGate.runningChanges(from: [task("s1", run: "r1")], to: [task("s1", run: "r1")], activeSessionId: nil), [])
    }

    func testARunThatStartsWaitingNeedsYouOnce() {
        let waiting = task("s2", run: "r3", permission: true)
        XCTAssertEqual(NotificationGate.runningChanges(from: [task("s2", run: "r3")], to: [waiting], activeSessionId: nil), [.waiting(waiting)])
        XCTAssertEqual(NotificationGate.runningChanges(from: [], to: [waiting], activeSessionId: nil), [.waiting(waiting)], "a run first seen already waiting")
        // 从等授权变为等回答仍在等待，不是新的提醒。
        XCTAssertEqual(NotificationGate.runningChanges(from: [waiting], to: [task("s2", run: "r3", input: true)], activeSessionId: nil), [])
        XCTAssertEqual(NotificationGate.runningChanges(from: [], to: [task("s2", run: "r3", input: nil)], activeSessionId: nil), [], "older hosts do not report questions")
    }

    func testTheSelectedConversationIsLeftToItsLiveEvents() {
        XCTAssertEqual(NotificationGate.runningChanges(from: [task("s1", run: "r1")], to: [task("s1", run: "r2", permission: true)], activeSessionId: "s1"), [])
    }
}
