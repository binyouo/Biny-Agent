import XCTest
@testable import Biny

/// A turn that ended while the link was down left the page on "Thinking…"
/// with a stop button, even after the reconnect, and a page opened from the
/// "reply finished" notification showed the same (X: NobodyOrc). The
/// connect-time `generating_snapshot` and the notification now end it.
@MainActor
final class StaleGeneratingTests: XCTestCase {
    private func event(_ type: String, _ data: String) throws -> ThreadEvent {
        try XCTUnwrap(ThreadEvent(XCTUnwrap(.parse(#"{"type":"\#(type)","data":\#(data)}"#))))
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?

    /// A page whose turn is running, its reply mid-stream.
    private func runningModel() throws -> (AppModel, ThreadModel) {
        let app = AppModel()
        self.app = app
        let model = app.threadModel(for: "t1")
        model.handle(try event("thread_generating", #"{"id":"t1","isGenerating":true}"#))
        model.handle(try event("message_added", #"{"id":"a1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"reasoning","text":"hm","state":"streaming"}]}}"#))
        XCTAssertTrue(model.isGenerating)
        XCTAssertEqual(model.messages.last?.parts.first?.state, "streaming")
        return (app, model)
    }

    func testReconnectSnapshotWithoutTheThreadEndsTheTurn() throws {
        let (_, model) = try runningModel()
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":["other"],"compacting":[]}"#)))
        XCTAssertFalse(model.isGenerating)
        XCTAssertEqual(model.messages.last?.parts.first?.state, "done", "the streaming row settles too")
    }

    func testReconnectSnapshotStillGeneratingKeepsTheTurn() throws {
        let (_, model) = try runningModel()
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":["t1"],"compacting":[]}"#)))
        XCTAssertTrue(model.isGenerating)
        XCTAssertEqual(model.messages.last?.parts.first?.state, "streaming")
    }

    func testSnapshotStartsATurnSeenOnlyThere() throws {
        let app = AppModel()
        self.app = app
        let model = app.threadModel(for: "t1")
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":["t1"]}"#)))
        XCTAssertTrue(model.isGenerating)
    }

    func testReplyFinishedNotificationEndsTheTurn() throws {
        let (app, model) = try runningModel()
        app.replyFinished(threadId: "t1", mac: nil, at: Date().addingTimeInterval(1))
        XCTAssertFalse(model.isGenerating)
        XCTAssertEqual(model.messages.last?.parts.first?.state, "done")
    }

    func testTappingTheNotificationEndsTheTurnAndOpensTheThread() throws {
        let (app, model) = try runningModel()
        app.open(threadId: "t1", replyFinishedAt: Date().addingTimeInterval(1))
        XCTAssertFalse(model.isGenerating)
        XCTAssertEqual(app.requestedThreadId, "t1")
    }

    func testAnOlderNotificationDoesNotEndANewerTurn() throws {
        let (app, model) = try runningModel()
        app.replyFinished(threadId: "t1", mac: nil, at: Date().addingTimeInterval(-60))
        XCTAssertTrue(model.isGenerating, "a turn seen starting after the push is still running")
    }

    func testAnotherComputersNotificationIsIgnored() throws {
        let (app, model) = try runningModel()
        app.replyFinished(threadId: "t1", mac: "someone-else", at: Date().addingTimeInterval(1))
        XCTAssertTrue(model.isGenerating)
    }

    /// Discord (Blues): Stop had turned into Send while the desktop
    /// compacted the context, and stayed so though the reply went on.
    func testOutputOnAPageThatSaysIdleAsksTheComputer() throws {
        let (_, model) = try runningModel()
        let began = Date()
        let delta = #"{"threadId":"t1","messageId":"a1","deltas":[{"type":"text_append","partIndex":1,"text":"x"}]}"#
        model.handle(try event("message_delta", delta))
        XCTAssertFalse(model.loadAsked(since: began), "a running turn asks nothing")

        let app = AppModel()
        self.app = app
        let missed = app.threadModel(for: "t2")
        missed.handle(try event("message_added", #"{"id":"a2","threadId":"t2","message":{"role":"assistant","parts":[]}}"#))
        XCTAssertFalse(missed.isGenerating)
        let idle = Date() // a new page asks once on its own
        missed.handle(try event("message_delta", delta.replacingOccurrences(of: "t1", with: "t2").replacingOccurrences(of: "a1", with: "a2")))
        XCTAssertTrue(missed.loadAsked(since: idle))
    }

    func testMissedTurnBacksOffAndLeavesATurnsTailAlone() {
        let start = Date(timeIntervalSince1970: 1_000)
        func at(_ s: TimeInterval) -> Date { start.addingTimeInterval(s) }
        var m = MissedTurn()
        XCTAssertFalse(m.due(generating: true, now: at(0)))
        XCTAssertFalse(m.due(generating: false, now: at(2)), "trails the end")
        XCTAssertTrue(m.due(generating: false, now: at(3.5)))
        XCTAssertFalse(m.due(generating: false, now: at(5)))
        XCTAssertTrue(m.due(generating: false, now: at(7)))
        XCTAssertFalse(m.due(generating: false, now: at(12)), "now waits 6 s")
        let asked = (13...612).filter { m.due(generating: false, now: at(TimeInterval($0))) }.count
        XCTAssertTrue((8...14).contains(asked), "asked \(asked) times in ten minutes")
    }

    /// Discord (Blues): a compaction of more than a minute lost the Stop button.
    func testALongCompactionIsReadToItsEndAndPast() {
        let start = Date(timeIntervalSince1970: 1_000)
        func at(_ s: TimeInterval) -> Date { start.addingTimeInterval(s) }
        func line(_ s: TimeInterval) -> AgentStatusLine { AgentStatusLine(text: "Compacting conversation…", elapsed: s, live: true) }
        var w = IdleStatusWatch(start: start)
        for s in 1...240 { XCTAssertTrue(w.goesOn(line(TimeInterval(s)), now: at(TimeInterval(s))), "after \(s) s") }
        XCTAssertTrue(w.goesOn(nil, now: at(242)), "the next spinner gets a moment")
        XCTAssertTrue(w.goesOn(line(1), now: at(242.4)))
        XCTAssertTrue(w.goesOn(nil, now: at(244)))
        XCTAssertFalse(w.goesOn(nil, now: at(246)))

        var none = IdleStatusWatch(start: start)
        XCTAssertTrue(none.goesOn(nil, now: at(2)))
        XCTAssertFalse(none.goesOn(nil, now: at(3)))

        var still = IdleStatusWatch(start: start)
        XCTAssertTrue(still.goesOn(line(12), now: at(1)))
        XCTAssertTrue(still.goesOn(line(12), now: at(60)))
        XCTAssertFalse(still.goesOn(line(12), now: at(62)), "a dead screen")
    }
}
