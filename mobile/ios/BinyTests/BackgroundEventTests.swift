import XCTest
@testable import Biny

final class BackgroundEventTests: XCTestCase {
    func testParsesOmpAsyncResultEvents() {
        let agent = BackgroundEvent(#"Agent "Wave1Systemd" finished"#)
        XCTAssertEqual(agent?.source, .agent)
        XCTAssertEqual(agent?.title, "Wave1Systemd")
        XCTAssertEqual(agent?.outcome, .done)
        XCTAssertNil(agent?.exitCode)

        let taskFailed = BackgroundEvent(#"Background task "Send real-time Discord ack replies" failed"#)
        XCTAssertEqual(taskFailed?.source, .task)
        XCTAssertEqual(taskFailed?.title, "Send real-time Discord ack replies")
        XCTAssertEqual(taskFailed?.outcome, .failed)

        let cmdFailed = BackgroundEvent(#"Background command "xcodebuild" failed (exit code 2)"#)
        XCTAssertEqual(cmdFailed?.source, .command)
        XCTAssertEqual(cmdFailed?.outcome, .failed)
        XCTAssertEqual(cmdFailed?.exitCode, 2)

        let stopped = BackgroundEvent(#"Background command "gh run watch" stopped"#)
        XCTAssertEqual(stopped?.source, .command)
        XCTAssertEqual(stopped?.outcome, .stopped)

        let matched = BackgroundEvent(#"Monitor "srv /ERROR/" matched 5 lines"#)
        XCTAssertEqual(matched?.source, .monitor)
        XCTAssertEqual(matched?.title, "srv /ERROR/")
        XCTAssertEqual(matched?.outcome, .ended)
        XCTAssertEqual(matched?.detail, "matched 5 lines")
    }
    /// One subagent looked in on four times was four identical cards.
    func testSupersededWaitingNotices() {
        func item(_ id: String, _ kind: HerdrChatItem.Kind, _ text: String) -> HerdrChatItem {
            HerdrChatItem(.object(["id": .string(id), "kind": .string(kind.rawValue), "text": .string(text)]))!
        }
        let wait1 = #"Agent "chunk 1" is waiting on its own background work"#
        let items = [
            item("w1", .notice, wait1),
            item("a1", .assistant, "Still waiting."),
            item("w2", .notice, wait1),
            item("o1", .notice, #"Agent "chunk 2" is waiting on its own background work"#),
            item("w3", .notice, wait1),
            item("c1", .notice, #"Background command "chunk 1" completed (exit code 0)"#),
            item("d1", .notice, #"Agent "chunk 3" finished"#),
            item("d2", .notice, #"Agent "chunk 3" finished"#),
        ]
        XCTAssertEqual(BackgroundEvent.superseded(items), ["w1", "w2"])
        XCTAssertEqual(BackgroundEvent.superseded(Array(items.prefix(1))), [])
        let groups = AgentChatGroup.grouping(items, hiding: BackgroundEvent.superseded(items))
        XCTAssertEqual(groups.map(\.id), ["a1", "o1", "w3", "c1", "d1", "d2"])
    }
}
