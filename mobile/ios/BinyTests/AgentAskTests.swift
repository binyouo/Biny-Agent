import XCTest
@testable import Biny

/// An agent's AskUserQuestion in its herdr chat shows as Biny's question
/// card, not a bare "AskUserQuestion ✓" step (the phone drew only the
/// tool's name while the desktop showed the question and the answer).
final class AgentAskTests: XCTestCase {
    private func call(_ s: String) throws -> HerdrToolCall {
        try XCTUnwrap(HerdrToolCall(JSONValue(any: JSONSerialization.jsonObject(with: Data(s.utf8)))))
    }

    private let two = #"{"questions":[{"question":"Who can submit?","header":"Submit","options":[{"label":"GitHub sign-in"},{"label":"Anyone"}]},{"question":"Public list?","header":"Who sees","options":[{"label":"Public, with evidence"},{"label":"Only me"}]}]}"#

    func testAnsweredReadsEachAnswer() throws {
        let result = #"Your questions have been answered: \"Who can submit?\"=\"GitHub sign-in\", \"Public list?\"=\"Public, with evidence\". You can now continue with these answers in mind."#
        let t = try call(#"{"id":"t1","name":"AskUserQuestion","done":true,"input":"# + two + #","result":""# + result + #""}"#)
        let part = try XCTUnwrap(t.askPart)
        XCTAssertEqual(part.state, "output-available")
        XCTAssertEqual(part.output["answers"]?["Who can submit?"]?.string, "GitHub sign-in")
        XCTAssertEqual(part.output["answers"]?["Public list?"]?.string, "Public, with evidence")
        XCTAssertTrue(part.isQuestion)
    }

    func testAnswerWithNotesStopsAtNotes() {
        let a = HerdrToolCall.askAnswers(#"Your questions have been answered: "Q"="Red" notes: brighter. You can now continue"#, questions: ["Q"])
        XCTAssertEqual(a, ["Q": "Red"])
    }

    func testNoResultIsWaitingEvenWhenDone() throws {
        let t = try call(#"{"id":"t1","name":"AskUserQuestion","done":true,"input":"# + two + #"}"#)
        XCTAssertEqual(t.askPart?.state, "input-available")
    }

    func testDeclinedIsSkipped() throws {
        let t = try call(#"{"id":"t1","name":"AskUserQuestion","done":true,"is_error":true,"input":"# + two + #","result":"The user doesn't want to proceed with this tool use."}"#)
        XCTAssertEqual(t.askPart?.state, "output-error")
    }

    func testUnreadableResultStaysAToolCard() throws {
        let t = try call(#"{"id":"t1","name":"AskUserQuestion","done":true,"input":"# + two + #","result":"something else"}"#)
        XCTAssertNil(t.askPart)
    }

    func testAskIsNotAStep() throws {
        let item = try XCTUnwrap(HerdrChatItem(JSONValue(any: JSONSerialization.jsonObject(with: Data(
            (#"{"id":"i1","kind":"tool","tool":{"id":"t1","name":"AskUserQuestion","input":"# + two + #"}}"#).utf8)))))
        XCTAssertFalse(item.isStep)
        let bash = try XCTUnwrap(HerdrChatItem(JSONValue(any: JSONSerialization.jsonObject(with: Data(
            #"{"id":"i2","kind":"tool","tool":{"id":"t2","name":"Bash","input":{"command":"ls"}}}"#.utf8)))))
        XCTAssertTrue(bash.isStep)
        XCTAssertEqual(AgentChatGroup.grouping([bash, item, bash]).count, 3)
    }
}
