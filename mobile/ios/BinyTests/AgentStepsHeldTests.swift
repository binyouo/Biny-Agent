import XCTest
@testable import Biny

/// While a turn goes on, its last steps group keeps its latest steps in view,
/// so the end of the chat doesn't fold and unfold with every call (Codex puts
/// a message between each call, and the conversation bounced while it
/// worked); the turn's earlier groups fold to their line.
final class AgentStepsHeldTests: XCTestCase {
    private func item(_ id: String, _ kind: HerdrChatItem.Kind, queued: Bool = false) -> HerdrChatItem {
        var j: [String: JSONValue] = ["id": .string(id), "kind": .string(kind.rawValue), "text": .string("t"), "queued": .bool(queued)]
        if kind == .tool { j["tool"] = .object(["id": .string("k" + id), "name": .string("exec_command"), "done": .bool(true), "input": .object([:])]) }
        return HerdrChatItem(.object(j))!
    }

    private var codexTurn: [HerdrChatItem] {
        [item("u0", .user), item("t0", .tool), item("a0", .assistant),
         item("u1", .user), item("a1", .assistant), item("t1", .tool), item("a2", .assistant),
         item("k2", .thinking), item("t2", .tool), item("u2", .user, queued: true), item("t3", .tool)]
    }

    func testTheTurnStillGoingKeepsOnlyItsLastStepsGroup() {
        XCTAssertEqual(AgentChatGroup.held(codexTurn, working: true), ["t3"])
        XCTAssertEqual(AgentChatGroup.grouping(codexTurn).filter(\.isSteps).map(\.id), ["t0", "t1", "k2", "t3"])
    }

    /// Contiguous thinking and tool calls fold into one unified steps group,
    /// while pure-thinking runs with no tools stay standalone thinking rows.
    func testThinkingAndToolsFoldIntoOneStepsGroup() {
        let turn = [item("u0", .user), item("k0", .thinking), item("t0", .tool), item("t1", .tool), item("k1", .thinking), item("t2", .tool), item("a0", .assistant), item("k2", .thinking), item("a1", .assistant)]
        let groups = AgentChatGroup.grouping(turn)
        XCTAssertEqual(groups.map(\.id), ["u0", "k0", "a0", "k2", "a1"])
        XCTAssertEqual(groups.filter(\.isSteps).map { $0.items.map(\.id) }, [["k0", "t0", "t1", "k1", "t2"]])
        XCTAssertFalse(groups.first(where: { $0.id == "k2" })!.isSteps)
    }

    func testNothingIsHeldOnceTheTurnEnds() {
        XCTAssertEqual(AgentChatGroup.held(codexTurn, working: false), [])
    }

    /// The pane turns working a moment before the message sent reaches the
    /// transcript. The turn before stays finished all along: its footer and
    /// its folded steps don't go and come back when the message lands.
    func testAMessageSentWhileIdleKeepsTheTurnBeforeFinished() {
        let done = [item("u0", .user), item("t0", .tool), item("a0", .assistant), item("t1", .tool)]
        let pending = HerdrChatItem(sending: "next")
        let finished = AgentTurnEnd.ends(done, working: false)
        XCTAssertEqual(Set(finished.keys), ["a0"])

        let picking = AgentChatGroup.turn(done, sending: [pending], opening: [pending.id])
        XCTAssertEqual(Set(AgentTurnEnd.ends(picking, working: true).keys), ["a0"])
        XCTAssertEqual(AgentChatGroup.held(picking, working: true), [])

        let landed = done + [item("u1", .user)]
        let after = AgentChatGroup.turn(landed, sending: [], opening: [pending.id])
        XCTAssertEqual(Set(AgentTurnEnd.ends(after, working: true).keys), ["a0"])
        XCTAssertEqual(AgentChatGroup.held(after, working: true), [])
    }

    /// Sent while the agent works, the message waits in its queue: the turn
    /// going on stays open.
    func testAMessageSentMidTurnLeavesTheTurnOpen() {
        let going = [item("u0", .user), item("t0", .tool), item("a0", .assistant), item("t1", .tool)]
        let pending = HerdrChatItem(sending: "next")
        let turn = AgentChatGroup.turn(going, sending: [pending], opening: [])
        XCTAssertEqual(AgentTurnEnd.ends(turn, working: true).count, 0)
        XCTAssertEqual(AgentChatGroup.held(turn, working: true), ["t1"])
    }

    func testATurnWithoutStepsHoldsNothing() {
        XCTAssertEqual(AgentChatGroup.held([item("u", .user), item("a", .assistant)], working: true), [])
        XCTAssertEqual(AgentChatGroup.held([], working: true), [])
    }

    /// Every thinking item inside a steps group carries enough timing context
    /// (both leading index 0 via group.prevTime and middle thoughts via the
    /// preceding step) to render its per-thought toggle header.
    func testStepGroupThinkingLabelsAndPrevTime() {
        let iso = ISO8601DateFormatter()
        func timed(_ id: String, _ kind: HerdrChatItem.Kind, _ secs: TimeInterval) -> HerdrChatItem {
            var j: [String: JSONValue] = [
                "id": .string(id),
                "kind": .string(kind.rawValue),
                "text": .string("t"),
                "time": .string(iso.string(from: Date(timeIntervalSince1970: 1_700_000_000 + secs))),
            ]
            if kind == .tool {
                j["tool"] = .object(["id": .string("k" + id), "name": .string("Bash"), "done": .bool(true), "input": .object([:])])
            }
            return HerdrChatItem(.object(j))!
        }

        let u0 = timed("u0", .user, 0)
        let k0 = timed("k0", .thinking, 5)
        let t0 = timed("t0", .tool, 7)
        let k1 = timed("k1", .thinking, 11)
        let t1 = timed("t1", .tool, 12)

        let groups = AgentChatGroup.grouping([u0, k0, t0, k1, t1])
        XCTAssertEqual(groups.count, 2)
        let steps = groups[1]
        XCTAssertTrue(steps.isSteps)
        XCTAssertEqual(steps.prevTime, u0.time)
        XCTAssertEqual(AgentStepsSummary.thoughtSeconds(item: k0, previousTime: steps.prevTime), 5)
        XCTAssertEqual(AgentStepsSummary.thoughtSeconds(item: k1, previousTime: t0.time), 4)
        XCTAssertNil(AgentStepsSummary.thoughtSeconds(item: k0, previousTime: nil))
        XCTAssertEqual(AgentStepsSummary.thoughtLabel(item: k1, previousTime: t0.time, live: true), String(localized: "Thinking"))
        XCTAssertEqual(AgentStepsSummary.thoughtLabel(item: k0, previousTime: nil, live: false), String(localized: "Thought"))

        // Split transcript preserves prevTime when precedingTime is forwarded.
        let splitGroups = AgentChatGroup.grouping([k0, t0], precedingTime: u0.time)
        XCTAssertEqual(splitGroups.first?.prevTime, u0.time)
    }

    /// A run of steps takes from the item before it to the agent's next
    /// words (a recap between them aside), or to its last call when the
    /// turn ends on one.
    func testAStepsRunKnowsHowLongItTook() {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        func at(_ id: String, _ kind: HerdrChatItem.Kind, _ s: Double) -> HerdrChatItem {
            var it = item(id, kind)
            it.time = t0.addingTimeInterval(s)
            return it
        }
        let turn = [at("u0", .user, 0), at("k0", .thinking, 4), at("t0", .tool, 5), at("t1", .tool, 30), at("a0", .assistant, 72),
                    at("t2", .tool, 80), at("r0", .recap, 500), at("a1", .assistant, 95), at("t3", .tool, 100), at("u1", .user, 4000)]
        let spans = Dictionary(uniqueKeysWithValues: AgentChatGroup.grouping(turn).filter(\.isSteps).map { ($0.id, $0.span) })
        XCTAssertEqual(spans, ["k0": 72, "t2": 23, "t3": 5])
        XCTAssertEqual(AgentTurnFooter.duration(72), "1m 12s")
    }
}
