import XCTest
@testable import Biny

/// The herdr chat's second design: the plan pill, the "/" list, and the
/// chat list's Later, as data.
final class HerdrChatDesignTests: XCTestCase {
    private func tool(_ id: String, _ name: String, _ input: JSONValue, done: Bool = true) -> HerdrChatItem {
        HerdrChatItem(.object(["id": .string(id), "kind": "tool", "tool": .object(["id": .string("k" + id), "name": .string(name), "done": .bool(done), "input": input])]))!
    }

    func testPlanIsTheLatestTodoWrite() {
        let items = [
            tool("1", "TodoWrite", ["todos": [["content": "old", "status": "pending"]]]),
            tool("2", "Bash", ["command": "ls"]),
            tool("3", "TodoWrite", ["todos": [
                ["content": "Reproduce", "status": "completed"],
                ["content": "Fix", "status": "in_progress"],
                ["content": "Test", "status": "pending"],
            ]]),
            tool("4", "Read", ["file_path": "/a"]),
        ]
        let plan = AgentPlan.latest(in: items)
        XCTAssertEqual(plan?.steps.map(\.text), ["Reproduce", "Fix", "Test"])
        XCTAssertEqual(plan?.done, 1)
        XCTAssertEqual(plan?.current?.text, "Fix")
    }

    func testPlanReadsCodexUpdatePlan() {
        let items = [tool("1", "update_plan", ["plan": [["step": "A", "status": "completed"], ["step": "B", "status": "completed"]]])]
        let plan = AgentPlan.latest(in: items)
        XCTAssertEqual(plan?.done, 2)
        XCTAssertEqual(plan?.steps.count, 2)
        XCTAssertNil(plan?.current)
    }

    func testNoPlanWithoutATodoTool() {
        XCTAssertNil(AgentPlan.latest(in: [tool("1", "Bash", ["command": "ls"])]))
    }

    func testPlanReadsAgyUpdateStepsAndSkipsInFlightEmptyOrError() {
        let errored = HerdrChatItem(.object([
            "id": "e1",
            "kind": "tool",
            "tool": .object(["id": "ke1", "name": "TodoWrite", "done": true, "is_error": true, "input": ["todos": []]]),
        ]))!
        let items = [
            tool("1", "update_steps", ["steps": [
                ["title": "Inspect", "status": "done"],
                ["title": "Implement", "status": "in_progress", "activeForm": "Implementing"],
            ]]),
            tool("2", "TodoWrite", ["todos": []], done: false),
            errored,
        ]
        let plan = AgentPlan.latest(in: items)
        XCTAssertEqual(plan?.steps.map(\.text), ["Inspect", "Implement"])
        XCTAssertEqual(plan?.done, 1)
        XCTAssertEqual(plan?.current?.activeForm, "Implementing")
        XCTAssertFalse(plan?.allDone ?? true)

        // Explicit completed clear returns found=true with empty steps.
        let cleared = AgentPlan.extract(in: items + [tool("3", "TodoWrite", ["todos": []], done: true)])
        XCTAssertTrue(cleared.found)
        XCTAssertTrue(cleared.steps.isEmpty)
        XCTAssertNil(AgentPlan.latest(in: items + [tool("3", "TodoWrite", ["todos": []], done: true)]))
    }

    func testSlashListNarrowsPrefixFirst() {
        let all = AgentCommand.builtIn("claude") + [AgentCommand("pr-review", "")]
        XCTAssertEqual(AgentCommand.matching("re", in: all).map(\.name), ["review", "resume", "pr-review"])
        XCTAssertEqual(AgentCommand.matching("", in: all).count, all.count)
        XCTAssertTrue(AgentCommand.matching("zzz", in: all).isEmpty)
    }

    func testOmpBuiltIns() {
        let omp = AgentCommand.builtIn("omp").map(\.name)
        XCTAssertEqual(Array(omp.prefix(5)), ["model", "switch", "new", "clear", "compact"])
        XCTAssertEqual(omp.last, "quit")
        XCTAssertTrue(omp.contains("tree")) // answered on the pane's screen since 199396701
        XCTAssertEqual(AgentCommand.builtIn("omp").first { $0.name == "plan" }?.hint, "[prompt]")
    }

    func testCommandFromTheMac() {
        let c = AgentCommand(.object(["name": "ship", "description": "Release it", "hint": "[version]", "source": "command"]))
        XCTAssertEqual(c?.name, "ship")
        XCTAssertEqual(c?.description, "Release it")
        XCTAssertEqual(c?.hint, "[version]")
        XCTAssertNil(AgentCommand(.object(["description": "no name"])))
    }

    func testLaterRoundTrips() {
        let later = ["b": Date(timeIntervalSince1970: 2_000_000_000), "a": Date(timeIntervalSince1970: 1_900_000_000)]
        let raw = ThreadLater.encode(later)
        XCTAssertEqual(raw, "a\t1900000000\nb\t2000000000")
        XCTAssertEqual(ThreadLater.decode(raw), later)
        XCTAssertEqual(ThreadLater.decode("junk\nx\ty"), [:])
    }
}
