import XCTest
@testable import Biny

/// Return on a hardware keyboard in a question's own answer (Discord:
/// chasezhang.): on to the next question, and the answers go from the last.
final class QuestionReturnTests: XCTestCase {
    private func question(_ i: Int, custom: Bool = true) -> UserQuestion {
        UserQuestion(JSONValue(any: ["question": "Q\(i)", "allowCustomAnswer": custom,
                                     "options": [["label": "A"], ["label": "B"]]]), index: i)
    }

    private func answer(_ custom: String = "", _ selected: [String] = []) -> QuestionAnswer {
        QuestionAnswer(selected: selected, custom: custom)
    }

    func testNothingWrittenStays() {
        let qs = [question(0), question(1)]
        XCTAssertEqual(QuestionReturn.after(0, questions: qs, answers: [answer("  \n"), answer()]), .stay)
    }

    func testGoesOnToTheNextQuestion() {
        let qs = [question(0), question(1), question(2, custom: false)]
        XCTAssertEqual(QuestionReturn.after(0, questions: qs, answers: [answer("green\nor teal"), answer(), answer()]), .focus(1))
        // The next question has no field of its own: the keyboard lets go.
        XCTAssertEqual(QuestionReturn.after(1, questions: qs, answers: [answer("x"), answer("y"), answer()]), .endEditing)
    }

    func testTheLastSubmitsOnceAllAreAnswered() {
        let qs = [question(0), question(1)]
        XCTAssertEqual(QuestionReturn.after(1, questions: qs, answers: [answer("", ["A"]), answer("no")]), .submit)
        XCTAssertEqual(QuestionReturn.after(0, questions: [question(0)], answers: [answer("only")]), .submit)
    }

    func testTheLastGoesBackToOneLeftOpen() {
        let qs = [question(0), question(1), question(2)]
        XCTAssertEqual(QuestionReturn.after(2, questions: qs, answers: [answer("a"), answer(), answer("c")]), .focus(1))
    }
}
