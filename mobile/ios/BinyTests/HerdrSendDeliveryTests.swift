import XCTest
@testable import Biny

/// A prompt sent to an agent while the phone's link changes under it: the
/// relay drops, or the tunnel switches from the relay to the direct road,
/// after the request went out and before its answer came back (yetone,
/// 2026-11-26: "明明已经发送过去了，但是还会报中继连接错误，并把内容退回到输入框中").
/// The agent must get it once, the chat must not show it twice, and the
/// composer must not get it back.
@MainActor
final class HerdrSendDeliveryTests: XCTestCase {
    /// The Mac: herdr behind the server's idempotency cache. `prompts`
    /// counts what reached the agent.
    private final class Mac: @unchecked Sendable {
        var prompts: [String] = []
        var calls: [String] = []
        var answered: [String: HTTPResponse] = [:]
        /// agent.prompt turned away, as for a pi herdr never called ready.
        var notReady = false

        func handle(_ headers: [String: String], _ body: Data?) -> HTTPResponse {
            if let key = headers[Idempotency.header], let first = answered[key] { return first }
            let json = body.flatMap(JSONValue.parse)
            let method = json?["method"]?.string ?? ""
            let params = json?["params"]
            calls.append(method)
            let result: JSONValue
            switch method {
            case "agent.prompt" where notReady:
                result = .object(["error": .object(["message": .string("pane p1 is not an active named agent")])])
            case "agent.prompt":
                prompts.append(params?["text"]?.string ?? "")
                result = .object(["result": .object(["ok": .bool(true)])])
            case "pane.send_keys":
                if params?["keys"] == .array([.string("enter")]) { prompts.append("<enter>") }
                result = .object(["result": .null])
            default:
                result = .object(["result": .null])
            }
            let response = HTTPResponse(status: 200, headers: [:], body: result.encoded())
            if let key = headers[Idempotency.header] { answered[key] = response }
            return response
        }
    }

    /// The phone's relay backend, its link cut by a route switch on the
    /// requests `cut` picks: `.wrote` cuts it after the frame went out (the
    /// Mac has it), `.unwritten` before. `reconnects` false: no new link
    /// comes up.
    private final class SwitchingBackend: Backend, @unchecked Sendable {
        enum Cut { case wrote, unwritten }
        let mac: Mac
        var cut: (_ call: Int, _ method: String) -> Cut? = { _, _ in nil }
        var reconnects = true
        var connects = 0
        var sends = 0
        private var cutOnce = false

        init(_ mac: Mac) { self.mac = mac }

        var displayName: String { "fake relay" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let rpc = body.flatMap(JSONValue.parse)?["method"]?.string ?? ""
            return try await RelayBackend.deliver(
                keyed: headers[Idempotency.header] != nil,
                window: .milliseconds(300),
                backoff: .milliseconds(1),
                connect: {
                    self.connects += 1
                    if self.cutOnce && !self.reconnects { throw RelayError.notConnected }
                }
            ) {
                self.sends += 1
                let cut = self.cutOnce ? nil : self.cut(self.sends, rpc)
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

    private func outcome(_ agents: AgentsModel, _ text: String) async -> HerdrSendOutcome {
        do { return .of(try await agents.prompt(paneID: "p1", text)) } catch { return .of(error) }
    }

    /// The reported case: the prompt reached the Mac, then the relay gave
    /// way to the direct road before the answer. It is asked again on the
    /// new link, the Mac answers from its first run, and the phone says only
    /// that the link dropped.
    func testRelayToDirectSwitchAfterTheSendDeliversOnce() async {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call, _ in call == 1 ? .wrote : nil }
        let agents = AgentsModel(backend: backend)
        let chat = agents.chatModel(for: "p1")
        let shown = chat.send("refactor the parser")

        let result = await outcome(agents, "refactor the parser")

        XCTAssertEqual(mac.prompts, ["refactor the parser"], "the agent got it once")
        XCTAssertEqual(backend.sends, 2, "sent again on the new link")
        XCTAssertEqual(result, .sentAfterDrop)
        XCTAssertNotNil(result.notice, "a quiet word that the link dropped")
        if case .notSent = result { XCTFail("the composer would get it back") }
        chat.sent(shown)
        XCTAssertEqual(chat.sending.map(\.id), [shown], "shown once, not taken back")
    }

    /// The frame never left the phone: nothing reached the Mac, and it goes
    /// out on the new link like any request, keyed or not.
    func testSwitchBeforeTheFrameWentOutSendsItOnTheNewLink() async throws {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call, _ in call == 1 ? .unwritten : nil }
        let r = try await backend.post("/api/herdr/rpc", json: ["method": "tab.rename", "params": [:]])
        XCTAssertTrue(r.isOK)
        XCTAssertEqual(mac.calls, ["tab.rename"])
        XCTAssertFalse(r.interrupted, "it never reached the Mac before")
    }

    /// An unkeyed request that went out is not sent again: the Mac might
    /// run it twice.
    func testUnkeyedRequestCutAfterItWentOutIsNotResent() async {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call, _ in call == 1 ? .wrote : nil }
        do {
            _ = try await backend.post("/api/herdr/rpc", json: ["method": "tab.create", "params": [:]])
            XCTFail("an unkeyed request cut after it went out answered")
        } catch {
            guard case RelayError.closed = error else { return XCTFail("\(error)") }
        }
        XCTAssertEqual(mac.calls, ["tab.create"], "ran once, not again")
    }

    /// No new link comes up after the cut: the Mac may have it, so it is
    /// neither taken back nor offered to send again.
    func testNoNewLinkLeavesTheMessageSentNotRefilled() async {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call, _ in call == 1 ? .wrote : nil }
        backend.reconnects = false
        let agents = AgentsModel(backend: backend)

        let result = await outcome(agents, "ship it")

        XCTAssertEqual(mac.prompts, ["ship it"])
        XCTAssertEqual(result, .maybeSent)
        XCTAssertNotNil(result.notice)
    }

    /// The link never carried it at all and none comes back: that one is
    /// surely not sent, and goes back into the field saying so.
    func testNeverSentGoesBackIntoTheField() async {
        let mac = Mac()
        let backend = SwitchingBackend(mac)
        backend.cut = { call, _ in call == 1 ? .unwritten : nil }
        backend.reconnects = false
        let agents = AgentsModel(backend: backend)

        let result = await outcome(agents, "ship it")

        XCTAssertEqual(mac.prompts, [])
        guard case .notSent(let reason) = result else { return XCTFail("\(result)") }
        XCTAssertFalse(reason.isEmpty)
        XCTAssertNil(result.notice)
    }

    /// pi, prompted by paste + Enter: the link drops after the paste. The
    /// Enter goes on the new link; the text is never pasted twice.
    func testPiPasteThenSwitchDoesNotPasteTwice() async {
        let mac = Mac()
        mac.notReady = true
        let backend = SwitchingBackend(mac)
        backend.cut = { _, method in method == "pane.send_text" ? .wrote : nil }
        let agents = AgentsModel(backend: backend)

        let result = await outcome(agents, "hello pi")

        XCTAssertEqual(mac.calls.filter { $0 == "pane.send_text" }.count, 1, "pasted once")
        XCTAssertEqual(mac.prompts, ["<enter>"])
        XCTAssertEqual(result, .sentAfterDrop)
    }

    /// pi: pasted, then no link for the Enter. The text sits in the agent's
    /// box, so it must not come back to be sent (and pasted) again.
    func testPiPastedButEnterLostIsNotRefilled() async {
        let mac = Mac()
        mac.notReady = true
        let backend = SwitchingBackend(mac)
        backend.cut = { _, method in method == "pane.send_keys" ? .unwritten : nil }
        backend.reconnects = false
        let agents = AgentsModel(backend: backend)

        let result = await outcome(agents, "hello pi")

        XCTAssertEqual(result, .maybeSent)
    }
}
