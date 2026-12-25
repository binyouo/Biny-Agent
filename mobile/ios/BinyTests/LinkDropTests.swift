import XCTest
@testable import Biny

/// The relay link going away (yetone, 2026-11-26: "为啥中继服务老是会断开？"):
/// every drop says why, the phone keeps them for the Mac's log, and a chat
/// whose load was cut by the drop keeps loading instead of showing
/// "无法加载对话（Swift.CancellationError 错误1）".
@MainActor
final class LinkDropTests: XCTestCase {
    func testClosedSocketCauses() {
        let relay = LinkDropCause.ofClosedSocket(closeCode: 1012, closeReason: "Desktop reconnected", networkMoved: false, error: "x")
        XCTAssertEqual(relay.0, .serverClosed)
        XCTAssertEqual(relay.1, "close 1012 Desktop reconnected")
        XCTAssertEqual(LinkDropCause.ofClosedSocket(closeCode: nil, closeReason: nil, networkMoved: true, error: "lost").0, .networkChange)
        let lost = LinkDropCause.ofClosedSocket(closeCode: nil, closeReason: nil, networkMoved: false, error: "The network connection was lost. (NSURLErrorDomain -1005)")
        XCTAssertEqual(lost.0, .socketError)
        // iOS aborts a frozen app's sockets: found after a trip to the background, it is no outage of the road.
        let frozen = LinkDropCause.ofClosedSocket(closeCode: nil, closeReason: nil, networkMoved: false, backgrounded: true, error: "Software caused connection abort (NSPOSIXErrorDomain 53)")
        XCTAssertEqual(frozen.0, .suspended)
        XCTAssertEqual(LinkDropCause.ofClosedSocket(closeCode: 1012, closeReason: "x", networkMoved: false, backgrounded: true, error: "x").0, .serverClosed)
        XCTAssertEqual(LinkDropCause.ofClosedSocket(closeCode: nil, closeReason: nil, networkMoved: true, backgrounded: true, error: "x").0, .networkChange)
        XCTAssertTrue(lost.1.contains("-1005"))
    }

    func testJournalKeepsOutagesUntilTheMacHasThem() throws {
        let suite = "LinkDropTests.\(UUID().uuidString)"
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        var journal = LinkDropJournal(store: store, key: "drops")
        func drop(_ cause: LinkDropCause) -> LinkDrop {
            LinkDrop(at: Date(timeIntervalSince1970: 1_795_000_000), cause: cause, detail: "d", route: "relay", lived: 312.44, network: "wifi")
        }
        journal.record(drop(.heartbeat))
        journal.record(drop(.routeSwitch)) // on purpose: not an outage
        journal.record(drop(.client))
        journal.record(drop(.serverClosed))
        XCTAssertEqual(journal.drops.map(\.cause), [.heartbeat, .serverClosed])

        // Kept across launches.
        let reloaded = LinkDropJournal(store: store, key: "drops")
        XCTAssertEqual(reloaded.drops, journal.drops)

        let body = try XCTUnwrap(journal.body(device: "iPad16,3"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json["device"] as? String, "iPad16,3")
        let first = try XCTUnwrap((json["drops"] as? [[String: Any]])?.first)
        XCTAssertEqual(first["cause"] as? String, "heartbeat")
        XCTAssertEqual(first["lived"] as? Double, 312.4)
        XCTAssertEqual(first["route"] as? String, "relay")

        journal.reported(Set(journal.drops.prefix(1).map(\.id)))
        XCTAssertEqual(journal.drops.map(\.cause), [.serverClosed])
        for _ in 0..<(LinkDropJournal.limit + 5) { journal.record(drop(.socketError)) }
        XCTAssertEqual(journal.drops.count, LinkDropJournal.limit)
    }

    func testLinkDropErrors() {
        XCTAssertTrue(CancellationError().isCancellation)
        XCTAssertTrue(URLError(.cancelled).isCancellation)
        XCTAssertTrue(CancellationError().isLinkDrop)
        XCTAssertTrue(RelayError.closed("Relay tunnel closed").isLinkDrop)
        XCTAssertTrue(RelayError.unsent(RelayTunnel.routeSwitchReason).isLinkDrop)
        XCTAssertTrue(URLError(.networkConnectionLost).isLinkDrop)
        XCTAssertFalse(RelayError.pairingReplaced.isLinkDrop)
        XCTAssertFalse(APIError(status: 500, message: "boom").isLinkDrop)
        // Wherever one still reaches the screen, it is not Swift's English.
        XCTAssertFalse(CancellationError().localizedDescription.contains("CancellationError"))
    }

    /// The reported screen: the link is rebuilt while the chat loads, the
    /// load is cancelled (or the tunnel closes under it). The chat stays
    /// loading and fills in on the next link.
    func testChatLoadCutByTheLinkKeepsLoading() async throws {
        let backend = DroppingBackend()
        let chat = AgentChatModel(paneID: "p1")
        let run = Task { await chat.run(backend) }
        defer { run.cancel() }
        for _ in 0..<50 where backend.calls < 2 { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertGreaterThanOrEqual(backend.calls, 1)
        if case .failed(let message) = chat.phase { XCTFail("the chat failed over a link drop: \(message)") }
        XCTAssertEqual(chat.phase, .loading)
    }

    /// A socket opened while the app is already in the background (brief push/wake)
    /// keeps the same `backgroundings` count when iOS freezes it again; it must still
    /// classify as suspended rather than tripping the 180 s LAN flap ban.
    func testAppPresenceTracksBackgroundOpenedLinksAndWaiter() async {
        AppPresence.becameActive()
        defer { AppPresence.becameActive() }

        let fgStamp = AppPresence.capture()
        XCTAssertFalse(AppPresence.wasBackgrounded(since: fgStamp))

        AppPresence.wentToBackground()
        let countAfterFirst = AppPresence.backgroundings
        // Idempotent while already backgrounded.
        AppPresence.wentToBackground()
        XCTAssertEqual(AppPresence.backgroundings, countAfterFirst)
        XCTAssertTrue(AppPresence.wasBackgrounded(since: fgStamp))

        // Socket installed during a brief wake while still in background.
        let bgStamp = AppPresence.capture()
        XCTAssertTrue(AppPresence.wasBackgrounded(since: bgStamp))

        // Passive socket loop waits until foreground.
        let woke = expectation(description: "waitUntilActive resumes on becameActive")
        let waiter = Task {
            await AppPresence.waitUntilActive()
            woke.fulfill()
        }
        try? await Task.sleep(for: .milliseconds(30))
        AppPresence.becameActive()
        await fulfillment(of: [woke], timeout: 1)
        _ = await waiter.value

        // Even after returning to foreground, the link opened in background stays marked suspended
        // until proven alive by checkAlive().
        XCTAssertTrue(AppPresence.wasBackgrounded(since: bgStamp))
        let freshFgStamp = AppPresence.capture()
        XCTAssertFalse(AppPresence.wasBackgrounded(since: freshFgStamp))
    }

    nonisolated func testSafeReadRetriesAcrossDroppedTunnelWithoutDeliveryUnknown() async throws {
        var attempts = 0
        let r = try await RelayBackend.deliver(
            keyed: false,
            safe: true,
            window: .seconds(1),
            backoff: .milliseconds(1),
            connect: {},
            attempt: {
                attempts += 1
                if attempts <= 2 { throw RelayError.closed("Direct connection closed") }
                return HTTPResponse(status: 200, headers: [:], body: Data("ok".utf8))
            }
        )
        XCTAssertEqual(r.status, 200)
        XCTAssertEqual(attempts, 3)
        XCTAssertFalse(r.interrupted)

        // When offline (connect throws), safe GET fails fast instead of waiting out the window.
        var connectCalls = 0
        do {
            _ = try await RelayBackend.deliver(
                keyed: false,
                safe: true,
                window: .seconds(5),
                backoff: .milliseconds(5),
                connect: {
                    connectCalls += 1
                    if connectCalls > 1 { throw RelayError.notConnected }
                },
                attempt: { throw RelayError.closed("dropped") }
            )
            XCTFail("expected notConnected")
        } catch let e as RelayError {
            XCTAssertEqual(connectCalls, 2)
            if case .notConnected = e {} else { XCTFail("unexpected error: \(e)") }
        } catch {
            XCTFail("expected RelayError.notConnected, not \(error)")
        }
    }

    func testHerdrImageIsImmutableAndScopedCacheKeysStaySeparate() async {
        XCTAssertTrue(BinyAPI.isImmutable("/api/herdr/image/9852a80360f3ac39b508a20d0cccc8f2.jpg"))
        XCTAssertFalse(BinyAPI.isImmutable("/api/herdr/image/9852a80360f3ac39b508a20d0cccc8f2.jpg?v=1"))
        XCTAssertNotEqual(
            ImageCache.cacheKey(for: "/api/herdr/file?path=/tmp/a.png", scope: "mac-a"),
            ImageCache.cacheKey(for: "/api/herdr/file?path=/tmp/a.png", scope: "mac-b")
        )
        let statusBackend = StatusBackend()
        let api = BinyAPI(backend: statusBackend, scope: "test-\(UUID().uuidString)")
        statusBackend.status = 404
        if case .notFound = await ImageCache.shared.load(url: "/api/herdr/image/missing.jpg", api: api) {} else {
            XCTFail("expected .notFound for 404")
        }
        statusBackend.status = 403
        if case .permanent = await ImageCache.shared.load(url: "/api/herdr/file?path=/denied.jpg", api: api) {} else {
            XCTFail("expected .permanent for 403")
        }
        statusBackend.status = 503
        if case .retryable = await ImageCache.shared.load(url: "/api/herdr/image/temp.jpg", api: api) {} else {
            XCTFail("expected .retryable for 503")
        }
    }

    private final class StatusBackend: Backend, @unchecked Sendable {
        var status = 200
        var displayName: String { "status" }
        var isEncrypted: Bool { false }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            HTTPResponse(status: status, headers: [:], body: Data())
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    private final class DroppingBackend: Backend, @unchecked Sendable {
        var calls = 0
        var displayName: String { "dropping" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            calls += 1
            if calls == 1 { throw CancellationError() }
            throw RelayError.closed("Relay tunnel closed")
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }
}
