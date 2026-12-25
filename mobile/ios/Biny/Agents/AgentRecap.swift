// A herdr chat's recaps: the computer's short summary of where an agent's
// session stands, made when the chat comes into view with the agent idle
// (POST /api/herdr/recap) and read back with the chat (GET). Each recap is
// shown under the chat item it was made after. They are only merged into
// what the chat draws, never into its items: paging, the ledger, the
// message rail and the turn footers all read the items as the Mac sent them.

import Foundation

struct HerdrRecap: Identifiable, Hashable, Sendable {
    var id: String
    var text: String
    var time: Date?
    /// The chat item it was made after; it shows under that item.
    var after: String

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string, let text = j["text"]?.string, !text.isEmpty,
              let after = j["after"]?.string, !after.isEmpty else { return nil }
        self.id = id
        self.text = text
        self.after = after
        time = j["time"]?.string.flatMap {
            (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0)) ?? (try? Date.ISO8601FormatStyle().parse($0))
        }
    }
}

/// The computer's answer to GET or POST /api/herdr/recap.
struct HerdrRecapAnswer: Equatable, Sendable {
    var sessionID: String
    /// Every recap of the session, oldest first.
    var recaps: [HerdrRecap]
    var made: Bool
    var reason: String?

    /// Nil for an `{"error": …}` answer or one without a session.
    init?(_ j: JSONValue?) {
        guard let j, j["error"] == nil, let session = j["session_id"]?.string, !session.isEmpty else { return nil }
        sessionID = session
        recaps = (j["recaps"]?.array ?? []).compactMap(HerdrRecap.init)
        made = j["made"]?.bool ?? false
        reason = j["reason"]?.string
    }
}

enum AgentRecaps {
    /// The recap each loaded item has under it: only items that are loaded,
    /// and the newest recap where several were made after the same item.
    static func placed(_ recaps: [HerdrRecap], among items: some Sequence<HerdrChatItem>) -> [String: HerdrRecap] {
        guard !recaps.isEmpty else { return [:] }
        let ids = Set(items.lazy.map(\.id))
        var out: [String: HerdrRecap] = [:]
        // Oldest first: a later one at the same anchor takes its place,
        // unless its time says it is older.
        for r in recaps where ids.contains(r.after) {
            if let held = out[r.after], let a = held.time, let b = r.time, b < a { continue }
            out[r.after] = r
        }
        return out
    }

    /// The items as the chat draws them: each placed recap right after its
    /// item, as a recap row of its own.
    static func merged(_ items: some Collection<HerdrChatItem>, placed: [String: HerdrRecap]) -> [HerdrChatItem] {
        guard !placed.isEmpty else { return Array(items) }
        var out: [HerdrChatItem] = []
        out.reserveCapacity(items.count + placed.count)
        for item in items {
            out.append(item)
            if let r = placed[item.id] { out.append(HerdrChatItem(recap: r)) }
        }
        return out
    }

    /// How often a chat asks for a new recap, per pane.
    static let interval: TimeInterval = 60

    /// When each pane last asked for one, across the chat's models: a chat
    /// opened again builds a new model.
    @MainActor static var asked: [String: Date] = [:]
}

extension HerdrChatItem {
    /// A recap drawn in the chat; its id never clashes with a transcript's.
    init(recap: HerdrRecap) {
        id = "recap:" + recap.id
        kind = .recap
        text = recap.text
        images = []
        tool = nil
        queued = false
        time = recap.time
    }
}
