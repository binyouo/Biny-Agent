import XCTest
@testable import Biny

/// X (@Michael25651150): "@" in a Claude Code chat lists its subagents, as
/// Claude Code's own composer does; "$" in a codex chat lists its skills.
final class AgentMentionTests: XCTestCase {
    private let agents = [
        AgentCommand("code-reviewer", "Reviews code"),
        AgentCommand("tools:tester", "Writes tests for the code"),
        AgentCommand("Explore", "Explores a codebase"),
    ]

    func testSigilPerAgent() {
        XCTAssertEqual(AgentCommand.mentionSigil("claude"), "@")
        XCTAssertEqual(AgentCommand.mentionSigil("codex"), "$")
        XCTAssertNil(AgentCommand.mentionSigil("pi"))
        XCTAssertNil(AgentCommand.mentionSigil(nil))
    }

    func testQueryAtTheEnd() {
        let text = "ask @code"
        let m = AgentCommand.mentionQuery(text, sigil: "@")
        XCTAssertEqual(m?.query, "code")
        XCTAssertEqual(m.map { text.distance(from: text.startIndex, to: $0.start) }, 4)
        XCTAssertEqual(AgentCommand.mentionQuery("@", sigil: "@")?.query, "")
        XCTAssertEqual(AgentCommand.mentionQuery("@agent-tools:te", sigil: "@")?.query, "agent-tools:te")
        XCTAssertEqual(AgentCommand.mentionQuery("use $rev", sigil: "$")?.query, "rev")
    }

    func testNoQuery() {
        XCTAssertNil(AgentCommand.mentionQuery("mail me@example", sigil: "@"))
        XCTAssertNil(AgentCommand.mentionQuery("@code-reviewer look", sigil: "@"))
        XCTAssertNil(AgentCommand.mentionQuery("no sigil", sigil: "@"))
        XCTAssertNil(AgentCommand.mentionQuery("@x", sigil: "$"))
        XCTAssertNil(AgentCommand.mentionQuery("@读", sigil: "@"))
    }

    func testMatchingByName() {
        XCTAssertEqual(AgentCommand.matchingMentions("", in: agents, sigil: "@").map(\.name), ["code-reviewer", "tools:tester", "Explore"])
        XCTAssertEqual(AgentCommand.matchingMentions("te", in: agents, sigil: "@").map(\.name), ["tools:tester"])
        XCTAssertEqual(AgentCommand.matchingMentions("agent-exp", in: agents, sigil: "@").map(\.name), ["Explore"])
        // A description is no match: "@code" lists the reviewer only.
        XCTAssertEqual(AgentCommand.matchingMentions("code", in: agents, sigil: "@").map(\.name), ["code-reviewer"])
        // Colon-segment prefix ranks ahead of mid-word substring matches.
        let colonAgents = [AgentCommand("mytest-agent", "Mid match"), AgentCommand("tools:tester", "Segment prefix")]
        XCTAssertEqual(AgentCommand.matchingMentions("test", in: colonAgents, sigil: "@").map(\.name), ["tools:tester", "mytest-agent"])
    }

    func testInsertedText() {
        XCTAssertEqual(AgentCommand.mentionText("tools:tester", sigil: "@"), "@agent-tools:tester")
        XCTAssertEqual(AgentCommand.mentionText("deploy", sigil: "$"), "$deploy")
    }
}
