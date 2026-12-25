import XCTest
@testable import Biny

/// The rules are the desktop's (desktop-native/internal/app/browser_guide_test.go).
final class BrowserGuideTests: XCTestCase {
    private func message(_ id: String, _ role: String, _ parts: [JSONValue]) -> ChatMessage {
        ChatMessage(["id": .string(id), "threadId": "t", "createdAt": "2026-12-25T10:00:00Z", "message": ["role": .string(role), "parts": .array(parts)]])!
    }

    private func call(_ command: String, output: JSONValue? = nil, error: String? = nil, name: String = "Bash") -> JSONValue {
        var p: [String: JSONValue] = ["type": .string("tool-" + name), "toolCallId": .string(UUID().uuidString), "state": "output-available", "input": ["command": .string(command)]]
        if let output { p["output"] = output }
        if let error { p["errorText"] = .string(error); p["state"] = "output-error" }
        return .object(p)
    }

    private let text: JSONValue = ["type": "text", "text": "I need your browser."]
    private let install = "EXTENSION_NOT_INSTALLED: not in a browser yet.\nThe chat shows how."

    private func want(_ parts: [JSONValue]) -> BrowserGuide.Need? {
        BrowserGuide.want([message("u", "user", [text]), message("a", "assistant", parts + [text])])?.need
    }

    func testATurnThatStoppedOnTheExtension() {
        XCTAssertEqual(want([call("biny browser open x", output: ["stdout": "", "stderr": .string(install), "exitCode": 1])]), .install)
        XCTAssertEqual(want([call("biny browser tabs", output: "Exit code 1\nEXTENSION_AWAY: its browser isn't open.")]), .away)
        XCTAssertEqual(want([call("biny browser tabs", error: "EXTENSION_OUTDATED: an old one.")]), .outdated)
        XCTAssertEqual(want([call("biny browser tabs", output: [["type": "content", "content": ["type": "text", "text": .string(install)]]])]), .install)
        XCTAssertEqual(want([call("", error: "Chrome extension is not connected", name: "ChromeRelayListTabs")]), .install)
        XCTAssertEqual(BrowserGuide.want([message("a", "assistant", [call("biny browser tabs", output: .string(install))])])?.messageId, "a")
    }

    func testATurnThatDidNot() {
        let stopped = call("biny browser tabs", output: .string(install))
        XCTAssertNil(want([stopped, call("biny browser tabs", output: "1 tab")]), "it got through after all")
        XCTAssertNil(BrowserGuide.want([message("a", "assistant", [stopped]), message("u", "user", [text])]), "the chat went on")
        XCTAssertNil(want([call("cat bin/biny", output: .string(install))]), "another command printed it")
        XCTAssertNil(want([call("biny browser read", output: "the page says EXTENSION_AWAY: nothing")]), "in the middle of a line")
        XCTAssertNil(want([call("biny browser tabs")]), "still running")
        XCTAssertNil(want([]))
        XCTAssertNil(BrowserGuide.want([]))
    }

    func testHowThingsStandNow() {
        typealias S = BrowserExtensionStatus
        XCTAssertEqual(BrowserGuide.now(.install, nil, again: false), .install)
        XCTAssertEqual(BrowserGuide.now(.away, nil, again: false), .away)
        XCTAssertEqual(BrowserGuide.now(.away, S(), again: false), .install)
        XCTAssertEqual(BrowserGuide.now(.install, S(seen: true), again: false), .away)
        XCTAssertEqual(BrowserGuide.now(.install, S(seen: true), again: true), .install)
        XCTAssertEqual(BrowserGuide.now(.install, S(connected: true), again: true), .ready)
        XCTAssertEqual(BrowserGuide.now(.install, S(connected: true, outdated: true), again: false), .outdated)
    }

    func testStatusAndNames() {
        let s = BrowserExtensionStatus(["connected": true, "browser": "Google Chrome", "desktop": true])
        XCTAssertEqual(s, BrowserExtensionStatus(connected: true, desktop: true, browser: "Chrome"))
        XCTAssertEqual(BrowserGuide.shortName("Microsoft Edge"), "Edge")
        XCTAssertEqual(BrowserGuide.shortName("Arc"), "Arc")
        // A server from before the phone's guide says nothing of the desktop.
        XCTAssertFalse(BrowserExtensionStatus(["connected": false, "attachedTabs": 0]).desktop)
    }

    // MARK: the card's state

    /// A computer that keeps what it was asked and answers from a script.
    private final class Computer: Backend, @unchecked Sendable {
        var status: JSONValue = ["connected": false, "desktop": true]
        var look: JSONValue = ["success": true, "browsers": [["id": "chrome", "name": "Chrome"], ["id": "edge", "name": "Edge"]]]
        var press: (Int, JSONValue) = (200, ["success": true])
        private(set) var asked: [String] = []
        var displayName: String { "Test" }
        var isEncrypted: Bool { true }

        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            var (code, json): (Int, JSONValue) = (200, status)
            if path == "/api/chrome-relay/guide" {
                let b = body.flatMap { JSONValue.parse($0) }
                let action = b?["action"]?.string ?? ""
                asked.append([action, b?["browser"]?.string].compactMap { $0 }.joined(separator: " "))
                (code, json) = action == "look" ? (200, look) : press
            }
            return HTTPResponse(status: code, headers: ["content-type": "application/json"], body: json.encoded())
        }

        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) { throw URLError(.unsupportedURL) }
        func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }
        func shutdown() async {}
    }

    @MainActor private func guide(_ c: Computer, _ need: BrowserGuide.Need = .install) -> BrowserGuideModel {
        let api = BinyAPI(backend: c)
        return BrowserGuideModel(.init(need: need, messageId: "test-\(UUID().uuidString)")) { api }
    }

    @MainActor func testTheButtonsArePressedOnTheComputer() async {
        let c = Computer()
        let g = guide(c)
        XCTAssertFalse(g.settled)
        await g.refresh()
        await g.refresh()
        XCTAssertTrue(g.settled)
        XCTAssertTrue(g.canHelp)
        XCTAssertEqual(g.browserName, "Chrome")
        XCTAssertEqual(c.asked, ["look"], "the browsers are asked for once")
        g.pick("edge")
        let done = await g.openExtensions()
        XCTAssertTrue(done)
        XCTAssertTrue(g.opened)
        XCTAssertEqual(c.asked.last, "extensions edge")
        g.pick("chrome")
        XCTAssertFalse(g.opened, "another browser's page isn't open")

        c.status = ["connected": true, "desktop": true, "browser": "Microsoft Edge"]
        await g.refresh()
        XCTAssertEqual(g.state, .ready)
        XCTAssertEqual(g.browserName, "Edge")
        XCTAssertEqual(g.connectedHere, 1)

        // Opened again with the extension there all along: nothing just happened.
        let later = guide(c)
        await later.refresh()
        XCTAssertEqual(later.state, .ready)
        XCTAssertEqual(later.connectedHere, 0)
    }

    @MainActor func testAwayOpensTheBrowserItWasIn() async {
        let c = Computer()
        c.status = ["connected": false, "seen": true, "desktop": true, "browser": "Microsoft Edge"]
        let g = guide(c, .away)
        await g.refresh()
        XCTAssertEqual(g.state, .away)
        _ = await g.openBrowser()
        XCTAssertEqual(c.asked.last, "browser edge")
        g.addAgain()
        XCTAssertEqual(g.state, .install)
    }

    @MainActor func testAPressThatFailsSaysWhy() async {
        let c = Computer()
        c.press = (200, ["success": false, "code": "busy", "error": "Try again."])
        let g = guide(c)
        await g.refresh()
        let done = await g.openExtensions()
        XCTAssertFalse(done)
        XCTAssertFalse(g.opened)
        XCTAssertEqual(g.failure, "Try again.")
        XCTAssertFalse(g.pressing)
    }

    @MainActor func testComputersThatCannotHelp() async {
        // A Biny from before the phone's guide: no `desktop`, and never asked.
        let old = Computer()
        old.status = ["connected": false, "attachedTabs": 0]
        let g = guide(old)
        await g.refresh()
        XCTAssertTrue(g.settled)
        XCTAssertFalse(g.canHelp)
        XCTAssertEqual(old.asked, [])

        let far = Computer()
        far.look = ["success": false, "code": "elsewhere", "error": "Biny is on another computer"]
        let f = guide(far)
        await f.refresh()
        XCTAssertFalse(f.canHelp)

        let bare = Computer()
        bare.look = ["success": false, "code": "no_browser", "error": "none"]
        let n = guide(bare)
        await n.refresh()
        XCTAssertTrue(n.canHelp)
        XCTAssertTrue(n.noBrowser)
    }

    @MainActor func testNotNowStays() async {
        let c = Computer()
        let g = guide(c)
        await g.refresh()
        _ = await g.openExtensions()
        g.close()
        XCTAssertTrue(BrowserGuide.Closed.shared.ids.contains(g.messageId))
        for _ in 0..<50 where c.asked.last != "close" { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(c.asked.last, "close", "the folder on the computer goes too")
    }
}
