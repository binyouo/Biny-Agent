#if DEBUG
import Foundation
import os

/// BINY_DEV_THREADS_BROWSER_GUIDE (with BINY_DEV_THREADS_OPEN=<id>): the
/// chat's last turn needed the user's browser, and a stand-in computer
/// answers its guide. =install: the extension connects some seconds after its
/// page was opened; =stay: it never does; =away, =outdated, =ready; =paste:
/// a computer whose browsers take their page's address only by hand;
/// =nobrowser; =failing: a press doesn't get through; =old: a Biny that
/// can't press the buttons.
enum DevBrowserGuideFixture {
    static let mode = ProcessInfo.processInfo.environment["BINY_DEV_THREADS_BROWSER_GUIDE"] ?? ""
    static var enabled: Bool { !mode.isEmpty }

    private static let openedAt = OSAllocatedUnfairLock<Date?>(initialState: nil)

    static func turn(threadId: String, at: JSONValue) -> [JSONValue] {
        let code = mode == "away" ? "EXTENSION_AWAY: Biny's browser extension is in a browser that isn't open."
            : mode == "outdated" ? "EXTENSION_OUTDATED: Biny's browser extension is an old one."
            : "EXTENSION_NOT_INSTALLED: Biny's browser extension isn't in a browser yet."
        return [
            ["id": "bg-u", "threadId": .string(threadId), "createdAt": at, "message": ["role": "user", "parts": [
                ["type": "text", "text": "Open my calendar and move the 3 o'clock to Friday."],
            ]]],
            ["id": "bg-a", "threadId": .string(threadId), "createdAt": at, "message": ["role": "assistant", "parts": [
                ["type": "tool-Bash", "toolCallId": "bg-t", "state": "output-available",
                 "input": ["command": "biny browser open https://calendar.example.com"],
                 "output": ["stdout": "", "stderr": .string(code + "\nThe chat shows the user how."), "exitCode": 1]],
                ["type": "text", "text": "I need your browser for this, and it isn't connected yet. The steps are below. Once it's connected I'll go on."],
            ]]],
        ]
    }

    static func handle(_ method: String, _ path: String, body: Data?) -> (Int, JSONValue) {
        let since = openedAt.withLock { $0 }.map { Date().timeIntervalSince($0) } ?? 0
        switch (method, path) {
        case ("GET", "/api/chrome-relay/status"):
            var s: [String: JSONValue] = ["connected": false, "attachedTabs": 0, "extensionPath": "/Users/me/.config/biny/browser-extension/Biny"]
            if mode != "old" { s["desktop"] = true }
            if mode == "ready" || (["install", "paste", "away", "outdated"].contains(mode) && since > 8) {
                s["connected"] = true
                s["browser"] = "Google Chrome"
            } else if mode == "outdated" {
                (s["connected"], s["outdated"], s["browser"]) = (true, true, "Google Chrome")
            } else if mode == "away" {
                (s["seen"], s["browser"]) = (true, "Google Chrome")
            }
            return (200, .object(s))
        case ("POST", "/api/chrome-relay/guide"):
            let json = body.flatMap { JSONValue.parse($0) }
            switch json?["action"]?.string {
            case "look" where mode == "nobrowser":
                return (200, ["success": false, "code": "no_browser", "error": "No browser the extension can go into"])
            case "look":
                var chrome: [String: JSONValue] = ["id": "chrome", "name": "Chrome"]
                var edge: [String: JSONValue] = ["id": "edge", "name": "Edge"]
                if mode == "paste" { (chrome["page"], edge["page"]) = ("chrome://extensions", "edge://extensions") }
                return (200, ["success": true, "browsers": [.object(chrome), .object(edge), ["id": "arc", "name": "Arc"]]])
            case "extensions" where mode == "failing", "browser" where mode == "failing":
                return (200, ["success": false, "code": "busy", "error": "Biny on your computer is busy. Try again."])
            case "extensions", "browser":
                openedAt.withLock { $0 = Date() }
                return (200, ["success": true, "browser": "Chrome"])
            default:
                return (200, ["success": true])
            }
        default:
            return (404, ["error": "Not found"])
        }
    }
}

final class FakeBrowserGuideBackend: Backend, @unchecked Sendable {
    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        try await Task.sleep(for: .milliseconds(150))
        let (status, json) = DevBrowserGuideFixture.handle(method, path, body: body)
        return HTTPResponse(status: status, headers: ["content-type": "application/json"], body: json.encoded())
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }

    func shutdown() async {}
}
#endif
