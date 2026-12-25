import XCTest
@testable import Biny

final class AgentRepliesTests: XCTestCase {
    func testChineseOfferAfterACondition() {
        let text = "一点副作用：Mac 上原来只在触控板滚动时才浮出来的滚动条，现在会一直留出 8px 的位置。如果你觉得不齐，我可以把命令框的滚动条单独隐藏，改成右边缘渐隐来提示还有内容。"
        XCTAssertEqual(AgentReplies.offers(in: text), ["把命令框的滚动条单独隐藏，改成右边缘渐隐来提示还有内容"])
    }

    func testChineseQuestionForms() {
        XCTAssertEqual(AgentReplies.offers(in: "改好了。要不要我顺便把 Android 也改掉？"), ["把 Android 也改掉"])
        XCTAssertEqual(AgentReplies.offers(in: "需要我再跑一遍完整的 UI 测试吗？"), ["跑一遍完整的 UI 测试"])
        XCTAssertEqual(AgentReplies.offers(in: "我可以提交这个改动，要不要？"), ["提交这个改动"])
    }

    func testEnglishOffers() {
        let text = "Fixed the flaky test. Want me to push it? I can also open a pull request if you like."
        XCTAssertEqual(AgentReplies.offers(in: text), ["Push it", "Open a pull request"])
        XCTAssertEqual(AgentReplies.offers(in: "Should I bump the version to 0.4.1446 and tag it?"), ["Bump the version to 0.4.1446 and tag it"])
    }

    func testReportsAreNotOffers() {
        XCTAssertEqual(AgentReplies.offers(in: "我可以确认这个问题已经修好了。"), [])
        XCTAssertEqual(AgentReplies.offers(in: "I can confirm the build passes on mac1."), [])
        XCTAssertEqual(AgentReplies.offers(in: "I can't reproduce it."), [])
        XCTAssertEqual(AgentReplies.offers(in: "All done."), [])
    }

    func testCodeIsSkipped() {
        let text = "Run it:\n```\nif ok? { I can do it }\n```\nThat's all."
        XCTAssertEqual(AgentReplies.offers(in: text), [])
    }

    func testAtMostThreeAndSuggestionFirst() {
        let text = "我可以加测试。我可以改文档。我可以发版。我可以回复用户。"
        XCTAssertEqual(AgentReplies.offers(in: text).count, 3)
        XCTAssertEqual(AgentReplies.chips(suggestion: "加测试", lastReply: text).first, "加测试")
        XCTAssertEqual(AgentReplies.chips(suggestion: "加测试", lastReply: text).filter { $0 == "加测试" }.count, 1)
    }

    func testMarkdownIsPlain() {
        let zh = "顺手查到一个小隐患。要不要我顺手把 **TestFlight 的审核备注（补上 DSP 说明）和隐私政策链接**更新进去？这个改动不会重置排队顺序。"
        XCTAssertEqual(AgentReplies.offers(in: zh), ["把 TestFlight 的审核备注（补上 DSP 说明）和隐私政策链接更新进去"])
        XCTAssertEqual(AgentReplies.offers(in: "Want me to update the [README](https://x.dev/r) and *bump* the __version__ to ~~1.0~~ 1.1?"),
                       ["Update the README and bump the version to 1.0 1.1"])
        XCTAssertEqual(AgentReplies.offers(in: "I can rename snake_case_name for you."), ["Rename snake_case_name"])
        XCTAssertEqual(AgentReplies.chips(suggestion: "Run the **tests**", lastReply: nil), ["Run the tests"])
    }

    func testWordsAloneAreNoOffer() {
        XCTAssertEqual(AgentReplies.offers(in: "这一步不需要我们手动处理，重启后会自动生效。"), [])
        XCTAssertEqual(AgentReplies.offers(in: "需要我们自己配置证书。"), [])
        XCTAssertEqual(AgentReplies.offers(in: "要不要改由你决定。"), [])
        XCTAssertEqual(AgentReplies.offers(in: "从日志里我可以看出问题在缓存。"), [])
        XCTAssertEqual(AgentReplies.offers(in: "I could not reproduce it on mac1."), [])
        XCTAssertEqual(AgentReplies.offers(in: "This means I can drop the old cache."), [])
        XCTAssertEqual(AgentReplies.offers(in: "I could only find one caller."), [])
        XCTAssertEqual(AgentReplies.offers(in: "你愿意的话我可以把旧接口也删掉。"), ["把旧接口也删掉"])
        XCTAssertEqual(AgentReplies.offers(in: "If that looks right, I can merge it."), ["Merge it"])
    }

    func testWrittenReplies() {
        XCTAssertEqual(AgentReplies.chips(suggestion: "Run the tests", replies: ["Push it", "push it", "Open a PR", "Tag it"]), ["Run the tests", "Push it", "Open a PR"])
        XCTAssertEqual(AgentReplies.answer(["replies": [.string("Push it"), .string(" ")], "made": true]), ["Push it"])
        XCTAssertEqual(AgentReplies.answer(["replies": [], "made": true]), [])
        XCTAssertEqual(AgentReplies.answer(["replies": [], "made": false, "reason": "off"]), [])
        XCTAssertNil(AgentReplies.answer(["replies": [], "made": false, "reason": "no_model"]))
        XCTAssertNil(AgentReplies.answer(["error": ["code": "x"]]))
    }
}
