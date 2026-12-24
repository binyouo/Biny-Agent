import XCTest
@testable import Biny

/// Long press on Send while a reply runs holds the message until the reply
/// ends; then it goes out as a turn of its own, one at a time.
@MainActor
final class QueuedSendTests: XCTestCase {
    private func event(_ type: String, _ data: String) throws -> ThreadEvent {
        try XCTUnwrap(ThreadEvent(XCTUnwrap(.parse(#"{"type":"\#(type)","data":\#(data)}"#))))
    }

    private var app: AppModel?
    /// Its own thread per test: a failed send's text waits in the outbox,
    /// and the next model of the same thread would restore it.
    private var tid = ""

    override func setUp() {
        super.setUp()
        tid = "queued-send-\(UUID().uuidString.prefix(8))"
    }

    private func runningModel() throws -> ThreadModel {
        let app = AppModel()
        self.app = app
        let model = app.threadModel(for: tid)
        model.handle(try event("thread_generating", #"{"id":"\#(tid)","isGenerating":true}"#))
        XCTAssertTrue(model.isGenerating)
        return model
    }

    private func userTexts(_ model: ThreadModel) -> [String] {
        model.messages.filter { $0.role == .user }.compactMap { $0.parts.first?.text }
    }

    /// Lets the send the queue started land its bubble.
    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(for: .milliseconds(50))
    }

    func testTheFirstInLineGoesOutWhenTheReplyEnds() async throws {
        let model = try runningModel()
        model.enqueue(text: "then bump the build", files: [])
        model.enqueue(text: "and post it in #ios", files: [])
        XCTAssertEqual(model.queued.map(\.text), ["then bump the build", "and post it in #ios"])
        XCTAssertTrue(userTexts(model).isEmpty, "nothing goes out while the reply runs")

        model.handle(try event("thread_generating", #"{"id":"\#(tid)","isGenerating":false}"#))
        await settle()
        XCTAssertEqual(userTexts(model), ["then bump the build"])
        XCTAssertEqual(model.queued.map(\.text), ["and post it in #ios"], "the next one waits for its own turn to end")
    }

    func testAResetSyncSendsNothing() async throws {
        let model = try runningModel()
        model.enqueue(text: "later", files: [])
        model.handle(try event("thread_generating", #"{"id":"\#(tid)","isGenerating":false,"reason":"reset"}"#))
        await settle()
        XCTAssertEqual(model.queued.count, 1)
        XCTAssertTrue(userTexts(model).isEmpty)
    }

    func testAFailedReplyLeavesTheQueueToYou() async throws {
        let model = try runningModel()
        model.enqueue(text: "later", files: [])
        model.handle(try event("generation_error", #"{"threadId":"\#(tid)","error":"rate limited"}"#))
        model.handle(try event("thread_generating", #"{"id":"\#(tid)","isGenerating":false}"#))
        await settle()
        XCTAssertEqual(model.queued.count, 1)
        XCTAssertTrue(userTexts(model).isEmpty)
    }

    func testSendNowAndRemove() async throws {
        let model = try runningModel()
        model.enqueue(text: "one", files: [])
        model.enqueue(text: "two", files: [])
        model.unqueue(model.queued[0].id)
        XCTAssertEqual(model.queued.map(\.text), ["two"])
        await model.sendQueued(model.queued[0].id)
        XCTAssertTrue(model.queued.isEmpty)
        XCTAssertEqual(userTexts(model), ["two"], "sent at once, into the running reply")
    }

    func testQueuedWhileIdleSendsAtOnce() async throws {
        let app = AppModel()
        self.app = app
        let model = app.threadModel(for: tid)
        model.enqueue(text: "now", files: [])
        await settle()
        XCTAssertTrue(model.queued.isEmpty)
        XCTAssertEqual(userTexts(model), ["now"])
    }

    func testElapsed() {
        let t = Date(timeIntervalSince1970: 0)
        XCTAssertEqual(TurnStatusCapsules.elapsed(from: t, to: t.addingTimeInterval(88)), "1:28")
        XCTAssertEqual(TurnStatusCapsules.elapsed(from: t, to: t.addingTimeInterval(3725)), "1:02:05")
    }
}
