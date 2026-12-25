import XCTest
@testable import Biny

/// "Compacting the conversation…" hung forever when the socket was down as
/// `context_compacted` fired: nothing else ever cleared it. The connect-time
/// `generating_snapshot` and a newly arrived divider now settle it.
@MainActor
final class CompactionHealTests: XCTestCase {
    private func message(_ id: String, _ meta: String = "{}") -> ChatMessage {
        ChatMessage(.parse(#"{"id":"\#(id)","threadId":"t1","message":{"role":"assistant","parts":[]},"metadata":\#(meta)}"#)!)!
    }

    private func event(_ type: String, _ data: String) throws -> ThreadEvent {
        try XCTUnwrap(ThreadEvent(XCTUnwrap(.parse(#"{"type":"\#(type)","data":\#(data)}"#))))
    }

    /// ThreadModel holds its app unowned: the test keeps it alive.
    private var app: AppModel?

    private func compactingModel() throws -> ThreadModel {
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)
        model.handle(try event("context_compaction_started", #"{"threadId":"t1","messageCount":5}"#))
        XCTAssertEqual(model.compaction, .running)
        return model
    }

    func testReconnectSnapshotWithoutTheThreadClearsTheStrip() throws {
        let model = try compactingModel()
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":[],"compacting":["other"]}"#)))
        XCTAssertNil(model.compaction)
    }

    func testReconnectSnapshotStillCompactingKeepsTheStrip() throws {
        let model = try compactingModel()
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":[],"compacting":["t1"]}"#)))
        XCTAssertEqual(model.compaction, .running)
    }

    func testOlderServerSnapshotSaysNothing() throws {
        let model = try compactingModel()
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":[]}"#)))
        XCTAssertEqual(model.compaction, .running)
    }

    func testSnapshotStartsTheStripForACompactionSeenOnlyThere() throws {
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)
        model.applyGeneratingSnapshot(try XCTUnwrap(.parse(#"{"ids":[],"compacting":["t1"]}"#)))
        XCTAssertEqual(model.compaction, .running)
    }

    /// A chat opened mid-compaction knows it from events that went by
    /// before it (Discord: ɴᴇᴋᴏ).
    func testTheAppKeepsWhichChatsAreCompacting() throws {
        var ids: Set<String> = []
        func on(_ type: String, _ json: String) throws {
            CompactionHeal.note(type, try XCTUnwrap(.parse(json)), in: &ids)
        }
        try on("context_compaction_started", #"{"threadId":"t1","messageCount":40}"#)
        try on("message_delta", #"{"threadId":"t1"}"#)
        XCTAssertEqual(ids, ["t1"])
        try on("context_compaction_started", #"{"threadId":"t2"}"#)
        try on("context_compacted", #"{"threadId":"t1","success":false}"#)
        XCTAssertEqual(ids, ["t2"])
        try on("generating_snapshot", #"{"ids":["t2"]}"#)
        XCTAssertEqual(ids, ["t2"], "an older computer says nothing")
        try on("generating_snapshot", #"{"ids":[],"compacting":["t3"]}"#)
        XCTAssertEqual(ids, ["t3"])
    }

    func testAPageOpenedMidCompactionShowsIt() {
        let app = AppModel()
        self.app = app
        let model = ThreadModel(threadId: "t1", app: app)
        XCTAssertNil(model.compaction)
        model.joinCompaction()
        XCTAssertEqual(model.compaction, .running)
    }

    func testANewDividerEndsTheCompaction() {
        let old = message("compaction-1", #"{"isCompactionIndicator":true,"originalTokens":300,"compactedTokens":100}"#)
        let new = message("compaction-2", #"{"isCompactionIndicator":true,"originalTokens":250000,"compactedTokens":56900}"#)
        let before = [message("a"), old, message("b")]
        let baseline = CompactionHeal.indicatorIds(before)
        XCTAssertEqual(baseline, ["compaction-1"])
        XCTAssertNil(CompactionHeal.finishedBy(baseline: baseline, messages: before))
        let done = CompactionHeal.finishedBy(baseline: baseline, messages: before + [new])
        XCTAssertEqual(done?.id, "compaction-2")
        XCTAssertEqual(done.map(CompactionHeal.savedTokens), 193_100)
        XCTAssertNil(CompactionHeal.finishedBy(baseline: nil, messages: [old, new]), "no baseline proves nothing")
        XCTAssertNil(CompactionHeal.finishedBy(baseline: baseline, messages: [message("a")]))
    }
}
