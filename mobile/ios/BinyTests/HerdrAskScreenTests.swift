import XCTest
@testable import Biny

/// Claude Code's AskUserQuestion of two questions, as its screen reads
/// (v2.1.332): the card is on the question the screen is on, and a
/// question built from the transcript alone is the one at the foot of the
/// screen, not one whose words show further up (Discord: tuantuantrader).
final class HerdrAskScreenTests: XCTestCase {
    private func call(_ s: String) throws -> HerdrToolCall {
        try XCTUnwrap(HerdrToolCall(JSONValue(any: JSONSerialization.jsonObject(with: Data(s.utf8)))))
    }

    private var zhCall: HerdrToolCall {
        get throws {
            try call(#"{"id":"t1","name":"AskUserQuestion","done":false,"input":{"questions":[{"question":"用哪个数据库？","header":"方案","multiSelect":false,"options":[{"label":"SQLite 本地文件","description":"用本地 SQLite 文件做同步。"},{"label":"Postgres 服务","description":"用 Postgres 服务做同步。"}]},{"question":"每次同步前都跑一遍测试吗？","header":"测试","multiSelect":false,"options":[{"label":"每次都跑","description":"x"},{"label":"从不","description":"y"}]}]}}"#)
        }
    }

    static let zhFirst = #"""

 ▐▛███▛█   Claude Code v2.1.332
▝▜██████▀  Opus 5.5 with high effort · Claude Ultra
 ▝▝   ▝▝   /Volumes/My External Disk 2TB Media/dev/cache/askrepro


❯ Use the AskUserQuestion tool right now with exactly two questions: 1) header "DB", question
  "Which database should the sync use?", options SQLite and Postgres; 2) header "Tests", question
  "Run the tests before each sync?", options "Every time" and "Never". Do nothing else.

⏺ Declined to answer Claude's questions:
  ⎿  · Which database should the sync use? (SQLite / Postgres)
     · Run the tests before each sync? (Every time / Never)

❯ 用 AskUserQuestion 工具一次问我两个问题，用中文：1) header
  "方案"，问题"用哪个数据库？"，选项"SQLite 本地文件"和"Postgres 服务"；2) header
  "测试"，问题"每次同步前都跑一遍测试吗？"，选项"每次都跑"和"从不"。别做别的。









────────────────────────────────────────────────────────────────────────────────────────────────────
←  ☐ 方案  ☐ 测试  ✔ Submit  →

用哪个数据库？

❯ 1. SQLite 本地文件
     用本地 SQLite 文件做同步。
  2. Postgres 服务
     用 Postgres 服务做同步。
  3. Type something.
────────────────────────────────────────────────────────────────────────────────────────────────────
  4. Chat about this

Enter to select · Tab/Arrow keys to navigate · Esc to cancel
"""#

    static let enSecond = #"""


────────────────────────────────────────────────────────────────────────────────────────────────────
←  ☒ DB  ☐ Tests  ✔ Submit  →

Run the tests before each sync?

❯ 1. Every time
     Run the tests before every sync.
  2. Never
     Don't run the tests before syncing.
  3. Type something.
────────────────────────────────────────────────────────────────────────────────────────────────────
  4. Chat about this

Enter to select · Tab/Arrow keys to navigate · Esc to cancel
"""#

    static let review = #"""



────────────────────────────────────────────────────────────────────────────────────────────────────
←  ☒ DB  ☒ Tests  ✔ Submit  →

Review your answers

 ● Which database should the sync use?
   → SQLite
 ● Run the tests before each sync?
   → Every time

❯ 1. Submit answers
  2. Cancel
"""#

    func testFirstQuestionParses() throws {
        let p = try XCTUnwrap(PendingPrompt.parse(Self.zhFirst))
        let a = p.aligned(with: [try zhCall])
        XCTAssertEqual(a.question, "用哪个数据库？")
        XCTAssertEqual(a.options.first?.label, "SQLite 本地文件")
        XCTAssertEqual(a.cursor, 0)
        XCTAssertEqual(a.tabs.map(\.label), ["方案", "测试", "Submit"])
        XCTAssertEqual(a.tabs.map(\.done), [false, false, false])
        XCTAssertEqual(a.tab, 0)
    }

    func testFromCallTakesTheQuestionAtTheFoot() throws {
        let p = try XCTUnwrap(PendingPrompt.fromCall([try zhCall], screen: Self.zhFirst))
        XCTAssertEqual(p.question, "用哪个数据库？")
    }

    func testSecondParses() throws {
        let p = try XCTUnwrap(PendingPrompt.parse(Self.enSecond))
        XCTAssertEqual(p.question, "Run the tests before each sync?")
        XCTAssertEqual(p.tabs.map(\.done), [true, false, false])
        // Read before the transcript's call: the first step not answered.
        XCTAssertEqual(p.tab, 1)
        XCTAssertFalse(p.context?.raw?.contains("←") ?? false, "the steps row shows as what the question is about")
    }

    func testReviewParses() throws {
        let p = try XCTUnwrap(PendingPrompt.parse(Self.review))
        XCTAssertEqual(p.question, "Review your answers")
        XCTAssertEqual(p.options.map(\.label), ["Submit answers", "Cancel"])
        XCTAssertEqual(p.tab, 2)
        XCTAssertEqual(p.context?.raw?.contains("→ Every time"), true)
    }
}
