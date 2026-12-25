// An agent's AskUserQuestion in its chat: the questions and what was
// chosen, drawn as Biny's own chat draws one (AnsweredQuestionCard), on a
// line of its own rather than folded into the steps around it. The
// desktop's hdc_ask.go.

import Foundation

extension HerdrToolCall {
    var isAsk: Bool { Part.questionToolNames.contains(name) }

    /// The call as Biny's chat holds a question; nil when it has no
    /// questions, or its result reads as none of Claude Code's answers
    /// (it stays an ordinary tool card then).
    var askPart: Part? {
        guard isAsk, let questions = input["questions"]?.array, !questions.isEmpty else { return nil }
        var json: [String: JSONValue] = [
            "type": .string("tool-AskUserQuestion"),
            "toolCallId": .string("herdr:" + id),
            "input": .object(input),
            "state": .string("input-available"),
        ]
        let result = (result ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if isError {
            json["state"] = .string("output-error")
            json["errorText"] = .string(result)
        } else if !result.isEmpty {
            let texts = questions.compactMap { $0["question"]?.string ?? $0.string }
            let answers = Self.askAnswers(result, questions: texts)
            if answers.isEmpty, !result.hasPrefix("The user did not answer") { return nil }
            json["output"] = .object(["answers": .object(answers.mapValues(JSONValue.string))])
            json["state"] = .string("output-available")
        }
        // No result yet: still waiting on the person, whatever herdr says.
        return Part(.object(json))
    }

    /// Claude Code's answers read back out of the text the call got:
    /// `"<question>"="<answer>"`, some with a preview or notes after,
    /// joined by ", " inside a sentence ("Your questions have been
    /// answered: … . You can now continue …").
    static func askAnswers(_ result: String, questions: [String]) -> [String: String] {
        var out: [String: String] = [:]
        var at = result.startIndex
        for (i, q) in questions.enumerated() {
            guard let key = result.range(of: "\"" + q + "\"=\"", range: at..<result.endIndex) else { continue }
            let start = key.upperBound
            let rest = result[start...]
            var end: String.Index?
            func take(_ sep: String) {
                if let k = rest.range(of: sep)?.lowerBound, end.map({ k < $0 }) ?? true { end = k }
            }
            take("\" selected preview:")
            take("\" notes: ")
            for next in questions[(i + 1)...] { take("\", \"" + next + "\"=") }
            for tail in ["\". You can now continue", "\". Read the answers", "\". They also wrote", "\". Call "] { take(tail) }
            if end == nil { end = rest.range(of: "\"", options: .backwards)?.lowerBound }
            guard let end else { continue }
            out[q] = String(result[start..<end])
            at = end
        }
        return out
    }
}
