// Answering an agent from its notification, without opening the app. The
// Mac sends a yes/no question with the screen it read it from; Allow and
// Deny go only to that question, read off the screen again first, the
// same rule as a tap on the question card. A finished agent takes a reply.

import Foundation
import UserNotifications

enum AgentNotificationAction: String, CaseIterable {
    case allow = "herdr.allow"
    case deny = "herdr.deny"
    case reply = "herdr.reply"

    static let blockedCategory = "herdr.blocked"
    static let doneCategory = "herdr.done"

    /// Allow and Reply act on the Mac, so they want the phone unlocked;
    /// Deny only stops something.
    static var categories: Set<UNNotificationCategory> {
        let allow = UNNotificationAction(identifier: Self.allow.rawValue, title: String(localized: "Allow"), options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Self.deny.rawValue, title: String(localized: "Deny"), options: [.destructive])
        let reply = UNTextInputNotificationAction(
            identifier: Self.reply.rawValue, title: String(localized: "Reply"), options: [.authenticationRequired],
            textInputButtonTitle: String(localized: "Send"), textInputPlaceholder: String(localized: "Message")
        )
        return [
            UNNotificationCategory(identifier: blockedCategory, actions: [allow, deny], intentIdentifiers: []),
            UNNotificationCategory(identifier: doneCategory, actions: [reply], intentIdentifiers: []),
        ]
    }
}

extension AgentsModel {
    /// The keys that pick `allow`'s option on `now`, when `now` is still
    /// the question the notification showed (`seen`); nil otherwise.
    nonisolated static func notificationKeys(allow: Bool, seen: PendingPrompt, now: PendingPrompt) -> [String]? {
        guard now.isSameQuestion(as: seen) else { return nil }
        let index = allow
            ? now.options.firstIndex { ($0.number == "1" && $0.label.hasPrefix("Yes")) || $0.label == "Approve" || $0.label == "Approve Once" }
            : now.options.firstIndex { $0.label.hasPrefix("No") || $0.label == "Deny" || $0.label.hasPrefix("Deny ") }
        guard let index else { return nil }
        if let keys = now.options[index].keys, keys.count == 1 { return keys[0] }
        guard let steps = now.steps(to: now.row(ofOption: index)) else { return nil }
        return Array(repeating: steps < 0 ? "up" : "down", count: abs(steps)) + ["enter"]
    }

    /// Allow or Deny the question shown on `screen`. False when it is no
    /// longer on the agent's screen (answered on the Mac, or another one).
    func answer(paneID: String, allow: Bool, screen: String) async throws -> Bool {
        guard let seen = PendingPrompt.parse(screen) else { return false }
        let res = try await rpc("pane.read", ["pane_id": .string(paneID), "source": "visible", "format": "text"])
        guard let now = PendingPrompt.parse(res["read"]?["text"]?.string ?? ""),
              let keys = Self.notificationKeys(allow: allow, seen: seen, now: now) else { return false }
        try await rpc("pane.send_keys", ["pane_id": .string(paneID), "keys": .array(keys.map { .string($0) })])
        return true
    }

    func reply(paneID: String, _ text: String) async throws {
        try await prompt(paneID: paneID, text)
    }
}

extension AppModel {
    /// A button on an agent's notification. Whatever stops it from going
    /// through comes back as a notification of its own; a tap on it opens
    /// the agent.
    func perform(_ action: AgentNotificationAction, on info: PushInfo, text: String?) async {
        guard let paneID = info.paneId else { return }
        Log.app.info("notification action \(action.rawValue) → pane \(paneID)")
        // Another paired computer's agent: answered over its own link,
        // which stays up beside the one on screen.
        var agents = self.agents
        if let mac = info.mac, let key = pairing?.pushKey, key != mac {
            guard let peer = peerPairing(pushKey: mac).flatMap({ peerAgents[$0.id] }) else {
                return Self.couldNotAnswer(info, String(localized: "It's on another device. Open Biny to answer."))
            }
            agents = peer
        }
        resume()
        guard let agents else { return Self.couldNotAnswer(info, String(localized: "Biny isn't paired with this device.")) }
        // The tunnel may have died while the phone slept: one more go.
        for attempt in 0..<2 {
            do {
                switch action {
                case .allow, .deny:
                    guard let screen = info.screen else { return Self.couldNotAnswer(info, String(localized: "Open Biny to answer.")) }
                    if try await !agents.answer(paneID: paneID, allow: action == .allow, screen: screen) {
                        return Self.couldNotAnswer(info, String(localized: "The question changed. Open Biny to see it."))
                    }
                case .reply:
                    guard let words = text?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty else { return }
                    try await agents.reply(paneID: paneID, words)
                }
                return
            } catch is DeliveryUnknown {
                // It went out and the link dropped before the answer: the
                // agent may have it, and a second go would run it twice.
                return
            } catch {
                if attempt == 0 { try? await Task.sleep(for: .seconds(1)); continue }
                return Self.couldNotAnswer(info, (error as? AgentError)?.message ?? error.localizedDescription)
            }
        }
    }

    private static func couldNotAnswer(_ info: PushInfo, _ why: String) {
        let content = UNMutableNotificationContent()
        content.title = String(localized: "Couldn't answer the agent")
        content.body = why
        content.threadIdentifier = info.threadId
        var biny: [String: String] = ["threadId": info.threadId, "kind": "agent"]
        biny["mac"] = info.mac
        biny["paneId"] = info.paneId
        content.userInfo = ["biny": biny]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}
