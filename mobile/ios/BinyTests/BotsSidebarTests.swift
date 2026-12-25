import XCTest
@testable import Biny

/// Bots and Rooms on top of the iOS chat list, as on the desktop's
/// sidebar: which bots show, when each group starts open, and that a fold
/// is kept (BotsSidebar).
@MainActor
final class BotsSidebarTests: XCTestCase {
    private func bot(_ id: String, enabled: Bool = true, isDefault: Bool? = nil, dm: String? = nil) -> BotProfile {
        var j: [String: JSONValue] = ["id": .string(id), "slug": .string(id), "name": .string(id.capitalized), "enabled": .bool(enabled)]
        if let isDefault { j["isDefault"] = .bool(isDefault) }
        if let dm { j["dmThreadId"] = .string(dm) }
        return BotProfile(.object(j))!
    }

    private func room(_ id: String, members: [String]) -> BotRoom {
        BotRoom(.object([
            "threadId": .string(id), "title": .string(id), "mode": "group",
            "members": .array(members.map { .object(["botId": .string($0), "slug": .string($0), "name": .string($0)]) }),
        ]))!
    }

    func testListsEnabledBotsWithBinyFirst() {
        let bots = [bot("writer"), bot("biny"), bot("off", enabled: false), bot("designer")]
        XCTAssertEqual(BotsSidebar.shownBots(bots).map(\.id), ["biny", "writer", "designer"])
    }

    /// Under Biny's own card she isn't a Bots row too.
    func testHidesBinyUnderHerCard() {
        let bots = [bot("writer"), bot("biny"), bot("designer")]
        XCTAssertEqual(BotsSidebar.shownBots(bots, hidingBiny: true).map(\.id), ["writer", "designer"])
    }

    /// The chat list leaves out what the cards hold: every room's chat and
    /// each listed bot's 1:1 chat, never a disabled bot's (it has no row)
    /// nor Biny's (her conversation has its own).
    func testCardThreadsLeaveTheChatList() {
        let bots = [bot("biny", dm: "t-biny"), bot("designer", dm: "t-d"), bot("pm"), bot("off", enabled: false, dm: "t-off")]
        let ids = BotsSidebar.cardThreadIds(bots: bots, rooms: [room("r1", members: ["designer", "pm"]), room("r2", members: ["pm"])])
        XCTAssertEqual(ids, ["t-d", "r1", "r2"])
        XCTAssertEqual(BotsSidebar.cardThreadIds(bots: [], rooms: []), [])
    }

    /// Nothing to show until the Mac has answered for bots, nor on a Mac
    /// that predates them.
    func testShowsOnlyOnceTheMacHasBots() {
        XCTAssertFalse(BotsSidebar.shows(supported: true, loaded: false, bots: [bot("biny")]))
        XCTAssertFalse(BotsSidebar.shows(supported: false, loaded: true, bots: []))
        XCTAssertFalse(BotsSidebar.shows(supported: true, loaded: true, bots: [bot("x", enabled: false)]))
        XCTAssertTrue(BotsSidebar.shows(supported: true, loaded: true, bots: [bot("biny")]))
    }

    /// Unset, a group is open when it holds something of the user's: Biny
    /// alone leaves Bots a header; a bot of their own, a proposal or a
    /// room opens it. Rooms opens once there is one.
    func testDefaultOpenState() {
        let biny = [bot("biny")]
        XCTAssertFalse(BotsSidebar.isOpen(.bots, raw: "", bots: biny, rooms: [], proposals: 0))
        XCTAssertTrue(BotsSidebar.isOpen(.bots, raw: "", bots: biny + [bot("writer")], rooms: [], proposals: 0))
        XCTAssertTrue(BotsSidebar.isOpen(.bots, raw: "", bots: biny, rooms: [], proposals: 1))
        XCTAssertFalse(BotsSidebar.isOpen(.rooms, raw: "", bots: biny, rooms: [], proposals: 0))
        XCTAssertTrue(BotsSidebar.isOpen(.rooms, raw: "", bots: biny, rooms: [room("r1", members: ["writer"])], proposals: 0))
    }

    /// A fold is kept, per group, over what the default would be.
    func testFoldIsKeptPerGroup() {
        let bots = [bot("biny"), bot("writer")]
        let rooms = [room("r1", members: ["biny", "writer"])]
        var raw = BotsSidebar.setting(.bots, open: false, in: "")
        XCTAssertEqual(raw, "bots=0")
        XCTAssertFalse(BotsSidebar.isOpen(.bots, raw: raw, bots: bots, rooms: rooms, proposals: 0))
        XCTAssertTrue(BotsSidebar.isOpen(.rooms, raw: raw, bots: bots, rooms: rooms, proposals: 0))
        raw = BotsSidebar.setting(.rooms, open: false, in: raw)
        XCTAssertEqual(raw, "bots=0,rooms=0")
        raw = BotsSidebar.setting(.bots, open: true, in: raw)
        XCTAssertEqual(raw, "bots=1,rooms=0")
        XCTAssertTrue(BotsSidebar.isOpen(.bots, raw: raw, bots: [bot("biny")], rooms: [], proposals: 0))
        XCTAssertFalse(BotsSidebar.isOpen(.rooms, raw: raw, bots: bots, rooms: rooms, proposals: 0))
    }

    func testDecodeSkipsJunk() {
        XCTAssertEqual(BotsSidebar.decode("bots=1,x=0,rooms=maybe,,rooms"), [.bots: true])
    }

    /// A room's row counts its bots; a blank name is the bots' names, in
    /// the order picked, as the desktop names it.
    func testRoomTitleAndMembers() {
        let r = room("r1", members: ["biny", "writer", "designer"])
        XCTAssertEqual(r.members.count, 3)
        XCTAssertEqual(botGroupRoomTitle([]), "")
        XCTAssertEqual(botGroupRoomTitle(["Writer"]), "Writer")
        XCTAssertFalse(botGroupRoomTitle(["Writer", "Designer"]).contains("%@"))
    }
}
