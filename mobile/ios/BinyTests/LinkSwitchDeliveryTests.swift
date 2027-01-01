import XCTest
@testable import Biny

/// A request sent while the phone's link changes under it: the relay drops,
/// or the tunnel switches from the relay to the direct road, after the
/// request went out and before its answer came back.
@MainActor
final class LinkSwitchDeliveryTests: XCTestCase {
    /// The Mac, behind the server's idempotency cache. `calls` is what
    /// reached it.
    private final class Mac: @unchecked Sendable {
        var calls: [String] = []
        var answered: [String: HTTPResponse] = [:]

        func handle(_ headers: [String: String], _ body: Data?) -> HTTPResponse {
            if let key = headers[Idempotency.header], let first = answered[key] { return first }
            calls.append(body.flatMap(JSONValue.parse)?["title"]?.string ?? "")
            let response = HTTPResponse(status: 200, headers: [:], body: JSONValue.object(["ok": .bool(true)]).encoded())
            if let key = headers[Idempotency.header] { answered[key] = response }
            return response
        }
    }

    /// The phone's relay backend, its link cut by a route switch on the
    /// requests `cut` picks: `.wrote` cuts it after the frame went out (the
    /// Mac has it), `.unwritten` before.
    private final class SwitchingBackend: Backend, @unchecked Sendable {
        enum Cut { case wrote, unwritten }
        let mac: Mac
        var cut: (_ call: Int) -> Cut? = { _ in nil }
        var sends = 0
        private var cutOnce = false

        init(_ mac: Mac) { self.mac = mac }

        var displayName: String { "fake relay" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            return try await RelayBackend.deliver(
                keyed: headers[Idempotency.header] != nil,
                window: .milliseconds(300),
                backoff: .milliseconds(1),
                connect: {}
            ) {
                self.sends += 1
                let cut = self.cutOnce ? nil : self.cut(self.sends)
                if cut != nil { self.cutOnce = true }
                if cut == .unwritten { throw RelayError.unsent(RelayTunnel.routeSwitchReason) }
                let response = self.mac.handle(headers, body)
                if cut == .wrote { throw RelayError.closed(RelayTunnel.routeSwitchReason) }
                return response
            }
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }

    /// The frame never left the phone: nothing reached the Mac, and it goes
    /// out on the new link like any request, keyed or not.
    func testSwitchBeforeTheFrameWentOutSendsItOnTheNewLink() async throws {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call in call == 1 ? .unwritten : nil }
        let r = try await backend.post("/api/threads/t1", json: ["title": "rename"])
        XCTAssertTrue(r.isOK)
        XCTAssertEqual(mac.calls, ["rename"])
        XCTAssertFalse(r.interrupted, "it never reached the Mac before")
    }

    /// An unkeyed request that went out is not sent again: the Mac might
    /// run it twice.
    func testUnkeyedRequestCutAfterItWentOutIsNotResent() async {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call in call == 1 ? .wrote : nil }
        do {
            _ = try await backend.post("/api/threads", json: ["title": "create"])
            XCTFail("an unkeyed request cut after it went out answered")
        } catch {
            guard case RelayError.closed = error else { return XCTFail("\(error)") }
        }
        XCTAssertEqual(mac.calls, ["create"], "ran once, not again")
    }
}
