import Foundation

/// 通知能直接处理的事：随通知一起保存，点了操作后据此拼出发给电脑的请求。只处理数据，不发请求。
enum NotificationPrompt: Codable, Equatable {
    /// fullYes：要输入 yes 才能批准的操作，通知上只能拒绝。
    case permission(requestId: String, fullYes: Bool)
    case question(runId: String, toolCallId: String, questionId: String)
    /// 一轮结束后接着说一句。
    case reply

    enum Action: String, CaseIterable { case allow, deny, answer, reply }

    var category: String {
        switch self {
        case .permission(_, let fullYes): return fullYes ? "permission.deny" : "permission"
        case .question: return "question"
        case .reply: return "reply"
        }
    }

    static func actions(category: String) -> [Action] {
        switch category {
        case "permission": return [.allow, .deny]
        case "permission.deny": return [.deny]
        case "question": return [.answer]
        case "reply": return [.reply]
        default: return []
        }
    }

    static let categories = ["permission", "permission.deny", "question", "reply"]

    /// 「允许」只允许这一次；操作与这件事不符、没写内容时返回 nil。
    func request(_ action: Action, text: String?, projectId: String, sessionId: String) -> [String: Any]? {
        let text = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var body: [String: Any] = ["projectId": projectId, "sessionId": sessionId]
        switch (self, action) {
        case (.permission(let requestId, false), .allow):
            body.merge(["method": "permission", "requestId": requestId, "approved": true, "action": "allow_once"]) { $1 }
        case (.permission(let requestId, _), .deny):
            body.merge(["method": "permission", "requestId": requestId, "approved": false, "action": "deny"]) { $1 }
        case (.question(let runId, let toolCallId, let questionId), .answer) where !text.isEmpty:
            let answer: [String: Any] = ["id": questionId, "selected": [String](), "text": String(text.prefix(4000))]
            body.merge(["method": "answer", "runId": runId, "toolCallId": toolCallId, "response": ["status": "answered", "answers": [answer]] as [String: Any]]) { $1 }
        case (.reply, .reply) where !text.isEmpty:
            body.merge(["method": "send", "text": text]) { $1 }
        default:
            return nil
        }
        return body
    }
}

extension RunningTask {
    var prompt: NotificationPrompt? {
        if let permission { return .permission(requestId: permission.requestId, fullYes: permission.fullYes) }
        if let question { return .question(runId: runId, toolCallId: question.toolCallId, questionId: question.id) }
        return nil
    }
    /// 正在等的是哪一件事；同一轮里先后两次请求据此分开。
    var waitingKey: String? { permission.map { "permission:\($0.requestId)" } ?? question.map { "question:\($0.toolCallId)" } }
}
