import XCTest
@testable import Biny

/// An open /loop card's Run now sends the loop's task, never `/loop …` again.
final class LoopRunNowTests: XCTestCase {
    func testTaskWithoutTheInterval() {
        XCTAssertEqual(SlashCommand("/loop 5m /babysit-prs")?.runNow, "/babysit-prs")
        XCTAssertEqual(SlashCommand("/loop 2h check the deploy")?.runNow, "check the deploy")
        XCTAssertEqual(SlashCommand("/loop 追踪一下所有的赞助邮件\n\n当然，下线之前要先跟我说一声。")?.runNow,
                       "追踪一下所有的赞助邮件\n\n当然，下线之前要先跟我说一声。")
    }

    func testOnlyLoopsWithATask() {
        XCTAssertNil(SlashCommand("/loop")?.runNow)
        XCTAssertNil(SlashCommand("/loop 10m")?.runNow)
        XCTAssertNil(SlashCommand("/review the diff")?.runNow)
    }
}
