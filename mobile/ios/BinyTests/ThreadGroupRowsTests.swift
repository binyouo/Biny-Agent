import XCTest
@testable import Biny

/// The computer's thread groups in the phone's lists: a group's chats
/// gather under one heading at its newest chat, and fold (Discord: Daniel).
final class ThreadGroupRowsTests: XCTestCase {
    private func thread(_ id: String, group: String? = nil, lead: String? = nil) -> ChatThread {
        var meta: [String: JSONValue] = [:]
        if let group { meta["threadGroup"] = .object(["id": .string(group), "name": .string("G " + group)]) }
        if let lead { meta["leadParentId"] = .string(lead) }
        return ChatThread(.object(["id": .string(id), "metadata": .object(meta)]))!
    }

    private func describe(_ rows: [ThreadGrouping.GroupedRow]) -> [String] {
        rows.map {
            switch $0 {
            case let .header(g, n, c): return "[\(g.id) \(n)\(c ? " folded" : "")]"
            case let .thread(t, i): return String(repeating: ">", count: t.depth + i) + t.id
            }
        }
    }

    func testGroupGathersAtItsNewestChat() {
        let threads = [thread("a"), thread("b", group: "g"), thread("c"), thread("d", group: "g"), thread("e", group: "h")]
        let nested = ThreadGrouping.gatherThreadGroups(ThreadGrouping.nested(threads))
        XCTAssertEqual(nested.map(\.id), ["a", "b", "d", "c", "e"])
        let rows = ThreadGrouping.threadGroupRows(nested, counts: ThreadGrouping.threadGroupCounts(nested), isCollapsed: { _ in false }, openId: nil)
        XCTAssertEqual(describe(rows), ["a", "[g 2]", ">b", ">d", "c", "[h 1]", ">e"])
    }

    func testFoldedGroupKeepsTheOpenChat() {
        let threads = [thread("b", group: "g"), thread("d", group: "g"), thread("x")]
        let nested = ThreadGrouping.gatherThreadGroups(ThreadGrouping.nested(threads))
        let rows = ThreadGrouping.threadGroupRows(nested, counts: ThreadGrouping.threadGroupCounts(nested), isCollapsed: { $0 == "g" }, openId: "d")
        XCTAssertEqual(describe(rows), ["[g 2 folded]", ">d", "x"])
    }

    func testLeadChildrenMoveWithTheirLead() {
        let threads = [thread("x"), thread("k", lead: "l"), thread("y", group: "g"), thread("l", group: "g")]
        let nested = ThreadGrouping.gatherThreadGroups(ThreadGrouping.nested(threads))
        let rows = ThreadGrouping.threadGroupRows(nested, counts: ThreadGrouping.threadGroupCounts(nested), isCollapsed: { _ in false }, openId: nil)
        XCTAssertEqual(describe(rows), ["x", "[g 2]", ">y", ">l", ">>k"])
    }

    func testNoGroupsLeavesTheListAlone() {
        let nested = ThreadGrouping.nested([thread("a"), thread("b")])
        XCTAssertEqual(ThreadGrouping.gatherThreadGroups(nested).map(\.id), ["a", "b"])
        XCTAssertEqual(describe(ThreadGrouping.threadGroupRows(nested, counts: [:], isCollapsed: { _ in true }, openId: nil)), ["a", "b"])
    }
}
