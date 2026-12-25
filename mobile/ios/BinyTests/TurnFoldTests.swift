import XCTest
@testable import Biny

/// One tap folds or opens every activity segment of a turn (Discord: lxcontract).
final class TurnFoldTests: XCTestCase {
    private let a = TurnFold.Segment(id: "a0", waitsOnApproval: false)
    private let b = TurnFold.Segment(id: "a4", waitsOnApproval: false)

    func testEveryTurnWithABlockHasTheButton() {
        XCTAssertFalse(TurnFold.shows([]))
        // A lone call too: a turn without it read as a bug (Discord: lxcontract).
        XCTAssertTrue(TurnFold.shows([a]))
        XCTAssertTrue(TurnFold.shows([a, b]))
        // One segment of several calls: the usual turn (Discord: lxcontract).
        XCTAssertTrue(TurnFold.shows([TurnFold.Segment(id: "a0", waitsOnApproval: false, units: 3)]))
    }

    func testAFinishedTurnOpensFoldedAndTheTapOpensItAll() {
        XCTAssertFalse(TurnFold.anyOpen([a, b], choices: [:], defaultOpen: false))
        let open = TurnFold.toggled([a, b], choices: [:], defaultOpen: false)
        XCTAssertEqual(open, ["a0": true, "a4": true])
        XCTAssertTrue(TurnFold.anyOpen([a, b], choices: open, defaultOpen: false))
    }

    func testOneOpenSegmentMakesTheTapFoldThemAll() {
        let folded = TurnFold.toggled([a, b], choices: ["a4": true], defaultOpen: false)
        XCTAssertEqual(folded, ["a0": false, "a4": false])
    }

    func testWhileTheTurnStreamsTheTapFoldsItsOpenRails() {
        // Streaming segments are open by default; the tap folds them, and
        // the fold holds against that default.
        let folded = TurnFold.toggled([a, b], choices: [:], defaultOpen: true)
        XCTAssertEqual(folded, ["a0": false, "a4": false])
        XCTAssertFalse(TurnFold.anyOpen([a, b], choices: folded, defaultOpen: true))
    }

    func testASegmentWaitingOnApprovalStaysOpen() {
        let waiting = TurnFold.Segment(id: "a4", waitsOnApproval: true)
        XCTAssertTrue(TurnFold.isOpen(waiting, choices: ["a4": false], defaultOpen: false))
        // It can't fold, so the button still offers to open the rest.
        XCTAssertFalse(TurnFold.anyOpen([a, waiting], choices: [:], defaultOpen: false))
        XCTAssertEqual(TurnFold.toggled([a, waiting], choices: [:], defaultOpen: false), ["a0": true, "a4": true])
    }

    func testTheTapKeepsOtherChoices() {
        let out = TurnFold.toggled([a, b], choices: ["x": true], defaultOpen: false)
        XCTAssertEqual(out["x"], true)
    }

    private func msg(_ id: String, _ role: String, _ parts: [JSONValue], meta: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object(["id": .string(id), "threadId": "t", "metadata": meta, "message": .object(["role": .string(role), "parts": .array(parts)])]))!
    }

    private let think: JSONValue = ["type": "reasoning", "text": "hm", "state": "done"]
    private let say: JSONValue = ["type": "text", "text": "ok"]
    private let bash: JSONValue = ["type": "tool-Bash", "toolCallId": "b", "state": "output-available", "input": ["command": "ls"], "output": "a"]

    /// The user message's turn takes the segments of every reply up to the
    /// next user message, keyed by reply.
    func testATurnSpansItsReplies() {
        let ms = [msg("u1", "user", [say]), msg("a1", "assistant", [think, say]), msg("a2", "assistant", [bash, say]),
                  msg("u2", "user", [say]), msg("a3", "assistant", [think, say])]
        let turns = TurnFold.turns(ms, generating: false)
        XCTAssertEqual(turns["u1"]?.map(\.id), ["a1/a0", "a2/a0"])
        XCTAssertEqual(turns["u2"]?.map(\.id), ["a3/a0"])
        XCTAssertTrue(TurnFold.shows(turns["u1"] ?? []))
        XCTAssertTrue(TurnFold.shows(turns["u2"] ?? []))
    }

    /// One reply whose calls run as a single segment still has the button.
    func testOneSegmentOfSeveralCallsHasTheButton() {
        let ls: JSONValue = ["type": "tool-Bash", "toolCallId": "c", "state": "output-available", "input": ["command": "pwd"], "output": "/"]
        let ms = [msg("u1", "user", [say]), msg("a1", "assistant", [think, bash, ls, say])]
        let turn = TurnFold.turns(ms, generating: false)["u1"] ?? []
        XCTAssertEqual(turn.count, 1)
        XCTAssertEqual(turn.first?.units, 3)
        XCTAssertTrue(TurnFold.shows(turn))
    }

    /// The turn still streaming has its button (Discord: lxcontract): its
    /// segments read open until folded, and a fold holds.
    func testTheLiveTurnFolds() {
        let ms = [msg("u1", "user", [say]), msg("a1", "assistant", [think, say, bash])]
        let live = TurnFold.turns(ms, generating: true)["u1"] ?? []
        XCTAssertTrue(TurnFold.shows(live))
        XCTAssertTrue(live.allSatisfy(\.openByDefault))
        XCTAssertTrue(TurnFold.anyOpen(live, choices: [:], defaultOpen: false))
        let folded = TurnFold.toggled(live, choices: [:], defaultOpen: false)
        XCTAssertFalse(TurnFold.anyOpen(live, choices: folded, defaultOpen: false))
        XCTAssertFalse((TurnFold.turns(ms, generating: false)["u1"] ?? []).contains(where: \.openByDefault))
    }

    /// A room bot's live thinking reads folded until tapped (yetone, room "all").
    func testARoomBotsLiveTurnStaysFolded() {
        let bot: JSONValue = ["botAuthor": ["botId": "bot_pm", "slug": "pm", "name": "PM"]]
        let ms = [msg("u1", "user", [say]), msg("a1", "assistant", [think, say], meta: bot)]
        let live = TurnFold.turns(ms, generating: true)["u1"] ?? []
        XCTAssertTrue(TurnFold.shows(live))
        XCTAssertFalse(live.contains(where: \.openByDefault))
        XCTAssertFalse(TurnFold.anyOpen(live, choices: [:], defaultOpen: false))
    }
}
