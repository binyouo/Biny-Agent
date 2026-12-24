// Tool approvals on the phone: a Bash command (or another tool) waiting on
// the user's OK. The server raises the card; the phone learns about it over
// /ws/handoff/tool-approvals (`{type:"show", request}` /
// `{type:"resolved", decision}`), lists what is pending over
// GET /api/handoff/tool-approvals, and answers with POST
// {requestId, response: {action}}. Same contract the desktop uses.

import Foundation

struct PendingApproval: Sendable, Equatable, Identifiable {
    var id: String { requestId }
    let requestId: String
    let threadId: String?
    let toolCallId: String?
    let title: String
    let command: String?
    let description: String?
    let danger: Bool

    init?(_ json: JSONValue) {
        guard let rid = json["requestId"]?.string else { return nil }
        requestId = rid
        threadId = json["threadId"]?.string
        let meta = json["metadata"]
        toolCallId = meta?["toolCallId"]?.string
        title = json["title"]?.string ?? ""
        command = meta?["command"]?.string
        description = meta?["description"]?.string
        danger = json["type"]?.string == "danger"
    }
}

extension BinyAPI {
    func pendingApprovals() async throws -> [PendingApproval] {
        let r = try await backend.get("/api/handoff/tool-approvals")
        guard r.isOK else { return [] }
        return (r.json?.array ?? []).compactMap(PendingApproval.init)
    }

    /// `action`: allow_once, allow_always or deny. False when the server no
    /// longer has the request (answered elsewhere, timed out).
    func respond(toApproval requestId: String, action: String) async throws -> Bool {
        let r = try await backend.post("/api/handoff/tool-approvals",
                                       json: ["requestId": .string(requestId), "response": .object(["action": .string(action)])])
        return r.isOK
    }

    /// Settings › General › "Auto-approve all tool requests" on the Mac:
    /// every later tool runs without a card, in chats started anywhere.
    func setAutoApproveToolRequests(_ on: Bool) async throws -> Bool {
        let r = try await backend.put("/api/settings",
                                      json: .object(["security": .object(["autoApproveToolRequests": .bool(on)])]))
        return r.isOK
    }
}
