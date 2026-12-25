// Bots and Rooms on top of the chat list, as on the desktop's sidebar
// (desktop-native/internal/app/bots_chat.go sbBotsGroups): every enabled
// bot one tap from its 1:1 chat, Manage and New Room on the Bots header,
// and the rooms under it once there is one. Each group folds on its own
// and keeps it (the desktop's settings.ui.botsSidebarSections).

import Foundation

enum BotsSidebar {
    /// The phone's {bots, rooms} → open, as "bots=1,rooms=0".
    static let key = "botsSidebarSections"

    enum Group: String, CaseIterable {
        case bots, rooms
    }

    /// The bots listed: the enabled ones, Biny (the main one) first; none
    /// of her when her own card is already on top of the list.
    static func shownBots(_ bots: [BotProfile], hidingBiny: Bool = false) -> [BotProfile] {
        let on = bots.filter(\.enabled)
        return (hidingBiny ? [] : on.filter(\.isDefault)) + on.filter { !$0.isDefault }
    }

    /// Chats the chat list leaves to the cards above it, so none is there
    /// twice: every room's, and each listed bot's 1:1 chat (Biny's is her
    /// conversation, which has a row of its own). A search finds them all.
    static func cardThreadIds(bots: [BotProfile], rooms: [BotRoom]) -> Set<String> {
        Set(rooms.map(\.threadId)).union(shownBots(bots).filter { !$0.isDefault }.compactMap(\.dmThreadId))
    }

    /// The groups show once the Mac answers for bots and has one on.
    static func shows(supported: Bool, loaded: Bool, bots: [BotProfile]) -> Bool {
        supported && loaded && !shownBots(bots).isEmpty
    }

    static func decode(_ raw: String) -> [Group: Bool] {
        var out: [Group: Bool] = [:]
        for pair in raw.split(separator: ",") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            guard kv.count == 2, let g = Group(rawValue: kv[0]) else { continue }
            switch kv[1] {
            case "1": out[g] = true
            case "0": out[g] = false
            default: continue
            }
        }
        return out
    }

    static func encode(_ m: [Group: Bool]) -> String {
        Group.allCases.compactMap { g in m[g].map { "\(g.rawValue)=\($0 ? 1 : 0)" } }.joined(separator: ",")
    }

    /// Whether group g is open: as last left, else open when it holds
    /// something of the user's (a bot of their own, a proposal, a room).
    /// Biny alone starts folded: a header, not a row repeating her card.
    static func isOpen(_ g: Group, raw: String, bots: [BotProfile], rooms: [BotRoom], proposals: Int) -> Bool {
        if let kept = decode(raw)[g] { return kept }
        switch g {
        case .rooms: return !rooms.isEmpty
        case .bots: return !rooms.isEmpty || proposals > 0 || bots.contains { !$0.isDefault }
        }
    }

    /// raw with group g set open or folded, the other group as it was.
    static func setting(_ g: Group, open: Bool, in raw: String) -> String {
        var m = decode(raw)
        m[g] = open
        return encode(m)
    }
}

/// The New Room sheet, from a header's + (no bot) or a bot's "New Room
/// with @slug".
struct NewRoomRequest: Identifiable {
    let id = UUID()
    let botId: String?
}
