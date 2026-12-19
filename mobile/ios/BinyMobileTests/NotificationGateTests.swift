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

    func testSilentMessagesAreNotNotified() {
        var gate = NotificationGate()
        XCTAssertFalse(gate.admit("done:notice-silent-ab", sessionId: "s1", foreground: false, viewingSessionId: nil))
        XCTAssertTrue(gate.admit("done:notice-ab", sessionId: "s1", foreground: false, viewingSessionId: nil))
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

    func testAnotherRequestInTheSameRunIsANewReminder() {
        var first = task("s2", run: "r1", permission: true)
        first.permission = .init(requestId: "q1", title: "Write a.txt", fullYes: false)
        var second = first
        second.permission = .init(requestId: "q2", title: "Delete a.txt", fullYes: true)
        XCTAssertTrue(NotificationGate.runningChanges(from: [first], to: [first], activeSessionId: nil).isEmpty)
        XCTAssertEqual(NotificationGate.runningChanges(from: [first], to: [second], activeSessionId: nil), [.waiting(second)])
    }

    func testNotificationActionsOnlyAllowOnceAndNeverSkipTheTypedYes() throws {
        let plain = NotificationPrompt.permission(requestId: "q1", fullYes: false)
        let allow = try XCTUnwrap(plain.request(.allow, text: nil, projectId: "p", sessionId: "s"))
        XCTAssertEqual(allow["action"] as? String, "allow_once")
        XCTAssertEqual(allow["approved"] as? Bool, true)
        XCTAssertNil(allow["scope"])
        let typed = NotificationPrompt.permission(requestId: "q1", fullYes: true)
        XCTAssertEqual(NotificationPrompt.actions(category: typed.category), [.deny])
        XCTAssertNil(typed.request(.allow, text: nil, projectId: "p", sessionId: "s"))
        XCTAssertEqual(typed.request(.deny, text: nil, projectId: "p", sessionId: "s")?["approved"] as? Bool, false)
    }

    func testNotificationAnswersAndRepliesNeedText() throws {
        let question = NotificationPrompt.question(runId: "r1", toolCallId: "c1", questionId: "q")
        XCTAssertNil(question.request(.answer, text: "  ", projectId: "p", sessionId: "s"))
        let answer = try XCTUnwrap(question.request(.answer, text: " 好 ", projectId: "p", sessionId: "s")?["response"] as? [String: Any])
        XCTAssertEqual((answer["answers"] as? [[String: Any]])?.first?["text"] as? String, "好")
        XCTAssertEqual(NotificationPrompt.reply.request(.reply, text: "继续", projectId: "p", sessionId: "s")?["method"] as? String, "send")
        XCTAssertNil(NotificationPrompt.reply.request(.allow, text: "继续", projectId: "p", sessionId: "s"))
        XCTAssertEqual(try JSONDecoder().decode(NotificationPrompt.self, from: JSONEncoder().encode(question)), question)
    }
}
