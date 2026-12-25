import XCTest
@testable import Biny

/// Biny handed work to a herdr chat in a workspace it opened, then `biny
/// herdr close` shut the chat and the now-empty workspace. herdr listed no
/// panes at all, and the card counted a chat closed only when herdr still
/// listed one: it stayed "New chat" and opened "Pane closed" (Discord:
/// Lifesign). Port of desktop-native's TestN3aChatGone.
@MainActor
final class HerdrChatGoneTests: XCTestCase {
    private final class NoBackend: Backend, @unchecked Sendable {
        var displayName: String { "fake" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            HTTPResponse(status: 200, headers: [:], body: Data("{}".utf8))
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private static func snapshot(_ panes: [JSONValue]) -> JSONValue {
        .object([
            "type": "snapshot",
            "seq": 1,
            "snapshot": .object([
                "workspaces": .array(panes.isEmpty ? [] : [.object(["workspace_id": "w1", "label": "biny"])]),
                "tabs": .array(panes.isEmpty ? [] : [.object(["tab_id": "t1", "workspace_id": "w1"])]),
                "panes": .array(panes),
            ]),
        ])
    }

    private static let other: JSONValue = .object(["pane_id": "w1:p2", "workspace_id": "w1", "tab_id": "t1", "agent": "codex", "agent_status": "idle"])

    func testClosedEvenWhenHerdrListsNothing() {
        // The Lifesign case: herdr up, live, and no panes at all.
        XCTAssertTrue(AgentsModel.chatGone(connected: true, live: true, herdrOnline: true, listed: false))
        XCTAssertFalse(AgentsModel.chatGone(connected: true, live: true, herdrOnline: true, listed: true))
        // Nothing to go on: the disk's snapshot, herdr down, the link down.
        XCTAssertFalse(AgentsModel.chatGone(connected: true, live: false, herdrOnline: true, listed: false))
        XCTAssertFalse(AgentsModel.chatGone(connected: true, live: true, herdrOnline: false, listed: false))
        XCTAssertFalse(AgentsModel.chatGone(connected: false, live: true, herdrOnline: true, listed: false))
    }

    func testAnEmptySnapshotIsLive() {
        let model = AgentsModel(backend: NoBackend())
        XCTAssertFalse(model.live)
        _ = model.apply(Self.snapshot([Self.other]))
        XCTAssertTrue(model.live)
        _ = model.apply(Self.snapshot([]))
        XCTAssertTrue(model.live)
        XCTAssertTrue(model.snapshot.panes.isEmpty)
    }

    /// Back from offline, the blank held is offline's: nothing reads as
    /// closed until herdr's own snapshot comes.
    func testBackOnlineWaitsForHerdrsSnapshot() {
        let model = AgentsModel(backend: NoBackend())
        _ = model.apply(Self.snapshot([Self.other]))
        _ = model.apply(.object(["type": "herdr", "online": false]))
        XCTAssertTrue(model.live)
        XCTAssertFalse(model.herdrOnline)
        _ = model.apply(.object(["type": "herdr", "online": true]))
        XCTAssertFalse(model.live)
        _ = model.apply(Self.snapshot([]))
        XCTAssertTrue(model.live)
        // Online again while online, with a snapshot held: still live.
        _ = model.apply(Self.snapshot([Self.other]))
        _ = model.apply(.object(["type": "herdr", "online": true]))
        XCTAssertTrue(model.live)
    }

    /// A tapped alert calls its chat closed only on a snapshot sent after
    /// it: an older one may be a dead link's, from before the chat began.
    func testAnAlertNeedsASnapshotFromAfterIt() throws {
        let alert = Date(timeIntervalSince1970: 1_000)
        XCTAssertTrue(AgentsModel.chatClosed(gone: true, snapshotAt: alert.addingTimeInterval(2), delivered: alert))
        XCTAssertFalse(AgentsModel.chatClosed(gone: true, snapshotAt: alert.addingTimeInterval(-60), delivered: alert))
        XCTAssertFalse(AgentsModel.chatClosed(gone: true, snapshotAt: nil, delivered: alert))
        XCTAssertFalse(AgentsModel.chatClosed(gone: false, snapshotAt: alert.addingTimeInterval(2), delivered: alert))

        let model = AgentsModel(backend: NoBackend())
        XCTAssertNil(model.snapshotAt)
        let before = Date.now
        _ = model.apply(Self.snapshot([]))
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(model.snapshotAt), before)
    }
}
