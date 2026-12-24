import XCTest
@testable import Biny

/// Biny's home → Chats → herdr: Back returns to Chats, not home (Discord: tangcuyu).
@MainActor
final class AgentsPathTests: XCTestCase {
    func testHerdrOpensOverTheChatListOnAPersonalHome() {
        XCTAssertEqual(ThreadsView.agentsPath([PersonalRoute.threads], overList: true), [PersonalRoute.threads, AgentRoute.home])
    }

    func testWithTheListAsRootHerdrTakesTheStack() {
        XCTAssertEqual(ThreadsView.agentsPath([], overList: false), [AgentRoute.home])
        XCTAssertEqual(ThreadsView.agentsPath(["t1"], overList: false), [AgentRoute.home])
        XCTAssertEqual(ThreadsView.agentsPath([PersonalRoute.threads], overList: false), [AgentRoute.home])
    }
}
