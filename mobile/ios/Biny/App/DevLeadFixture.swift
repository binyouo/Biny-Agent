#if DEBUG
import Foundation

/// Lead links for the mockups (docs/lead.md), answered by the herdr
/// surface's backend and, on the chats surface, by `FakeLeadBackend`.
///
/// BINY_DEV_LEAD=1: every chat leads five threads (one archived, one
/// waiting on the person). =child: every chat is led, and was handed off
/// from and to another one (the banners). =both: both.
/// BINY_DEV_LEAD_SHEET=lead|handoff opens that sheet, =thread the lead's on
/// the thread that waits; BINY_DEV_LEAD_NEW=1 opens a new lead on the chats
/// surface. BINY_DEV_LEAD_ASK=question|approval|multi|screen|none: what that
/// thread asks (question by default; none: it waits and doesn't say).
/// BINY_DEV_LEAD_OLD=1: a Biny that can't open a thread in the sheet.
/// BINY_DEV_LEAD_PULLS=1: threads at rest with pull requests, in every
/// place their work can stand.
enum DevLeadFixture {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var archived: Set<String> = ["biny:lead-c5"]
    nonisolated(unsafe) private static var goal = "Ship 0.4.1200: the iOS archive green on CI, the ledger tests in Go, release notes drafted."
    nonisolated(unsafe) private static var active = true
    nonisolated(unsafe) private static var revision = 1
    /// What the waiting thread was answered; it works on since.
    nonisolated(unsafe) private static var answered = false

    static var mode: String { ProcessInfo.processInfo.environment["BINY_DEV_LEAD"] ?? "" }
    static var enabled: Bool { !mode.isEmpty }
    static var autoOpen: String { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_SHEET"] ?? "" }
    /// BINY_DEV_LEAD_SWITCH=1: a herdr chat switches Lead mode on once
    /// shown, as its menu would (without BINY_DEV_LEAD the routes 404, as an
    /// Biny from before Lead answers).
    static var switchesOn: Bool { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_SWITCH"] == "1" }
    static var askKind: String { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_ASK"] ?? "question" }
    static var isOld: Bool { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_OLD"] == "1" }
    static var pulls: Bool { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_PULLS"] == "1" }
    static var opensNewLead: Bool { ProcessInfo.processInfo.environment["BINY_DEV_LEAD_NEW"] == "1" }

    /// A computer of the user's that isn't paired with this phone.
    static let studio: JSONValue = ["id": "a1b2c3d4e5f60718", "label": "Studio"]

    static func handle(_ method: String, _ path: String, body: Data?) -> (status: Int, json: JSONValue) {
        let input = body.flatMap { JSONValue.parse($0) }
        let route = String(path.split(separator: "?").first ?? "")
        let query = URLComponents(string: path)?.queryItems ?? []
        func q(_ k: String) -> String? { query.first { $0.name == k }?.value }
        return lock.withLock {
            switch (method, route) {
            case ("GET", "/api/lead/links"):
                let ref = q("ref") ?? ""
                let etag = "\(revision)|\(ref)"
                if q("etag") == etag { return (200, ["unchanged": true]) }
                return (200, links(ref: ref, etag: etag))
            case ("POST", "/api/lead/archive"):
                let child = input?["child"]?.string ?? ""
                if input?["archived"]?.bool ?? true { archived.insert(child) } else { archived.remove(child) }
                revision += 1
                let c = children().first { $0["ref"]?.string == child } ?? .null
                return (200, c)
            case ("POST", "/api/lead/goal"):
                goal = input?["goal"]?.string ?? goal
                revision += 1
                return (200, info(ref: input?["ref"]?.string ?? ""))
            case ("POST", "/api/lead/start"), ("POST", "/api/lead/stop"):
                active = route.hasSuffix("start")
                revision += 1
                return (200, info(ref: input?["ref"]?.string ?? ""))
            case ("GET", "/api/lead/detail") where !isOld:
                guard let c = children().first(where: { $0["ref"]?.string == q("child") }) else { return (404, ["error": "No such thread"]) }
                return (200, ["child": c, "says": .string(says(c)), "pr": c["pr"] ?? (c["n"]?.int == 1 ? pr : .null)])
            case ("POST", "/api/lead/answer") where !isOld:
                guard let ask, input?["ask"] == ask["id"] else { return (409, ["error": "The thread asks something else now"]) }
                answered = true
                revision += 1
                return (200, children()[0])
            case (_, "/api/lead/detail"), (_, "/api/lead/answer"):
                return (404, ["error": "Route not found"])
            case ("GET", "/api/lead/targets"):
                return (200, [
                    "agents": [["id": "biny", "label": "Biny", "installed": true], ["id": "claude", "label": "Claude Code", "installed": true],
                               ["id": "codex", "label": "Codex", "installed": true], ["id": "pi", "label": "pi", "installed": false],
                               ["id": "agy", "label": "Antigravity", "installed": true]],
                    "computers": [["id": "a1b2c3d4e5f60718", "label": "Studio", "state": "online"],
                                  ["id": "0f1e2d3c4b5a6978", "label": "Old iMac", "state": "offline"]],
                    "cwd": "/Users/me/biny", "projectId": .null, "defaultAgent": "claude",
                ])
            case ("POST", "/api/lead/handoff"):
                let agent = input?["to"]?["agent"]?.string ?? "biny"
                let target: JSONValue = agent == "biny"
                    ? ["ref": "biny:c2", "agent": "biny", "kind": "biny", "computer": .null, "title": "Handed off", "at": now(0), "open": ["threadId": "c2"]]
                    : ["ref": "herdr:p3", "agent": .string(agent), "kind": "herdr", "computer": .null, "title": "Handed off", "at": now(0), "open": ["pane": "p3"]]
                return (200, ["target": target, "child": .null])
            default:
                return (404, ["error": "Not found"])
            }
        }
    }

    private static func now(_ ago: TimeInterval) -> JSONValue { .number((Date.now.timeIntervalSince1970 - ago) * 1000) }

    private static func info(ref: String) -> JSONValue {
        ["ref": .string(ref), "title": "Ship 0.4.1200", "goal": .string(goal), "active": .bool(active), "createdAt": now(3600), "open": .object([:])]
    }

    /// What the waiting thread asks.
    private static var ask: JSONValue? {
        guard !answered, !isOld else { return nil }
        func option(_ label: String, _ detail: String = "", _ more: [String: JSONValue] = [:]) -> JSONValue {
            .object(["label": .string(label), "description": .string(detail)].merging(more) { $1 })
        }
        func ask(_ source: String, title: String = "", detail: String = "", code: String = "", _ questions: [JSONValue]) -> JSONValue {
            ["id": .string("ask-\(askKind)"), "source": .string(source), "title": .string(title), "detail": .string(detail), "code": .string(code), "questions": .array(questions)]
        }
        func question(_ text: String, multi: Bool = false, custom: Bool = true, _ options: [JSONValue]) -> JSONValue {
            ["header": "", "question": .string(text), "multi": .bool(multi), "custom": .bool(custom), "options": .array(options)]
        }
        switch askKind {
        case "none": return nil
        case "approval":
            return ask("approval", title: "Allow Bash Command?", detail: "Checks the signed archive before it is uploaded.",
                       code: "xcodebuild -exportArchive -archivePath build/Biny.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath build/export",
                       [question("", custom: false, [option("Allow", "", ["kind": "allow_once"]), option("Allow for this chat", "", ["kind": "allow_always"]),
                                                     option("Deny", "", ["kind": "deny"])])])
        case "multi":
            return ask("question", [
                question("Which key should CI sign with?", [option("The one in 1Password (Recommended)", "Already trusted by App Store Connect."), option("A new key for CI")]),
                question("Which platforms should the archive cover?", multi: true, [option("iPhone"), option("iPad"), option("Apple Watch", "Adds about four minutes.")]),
            ])
        case "screen":
            return ask("screen", title: "Do you want to proceed?", code: "security unlock-keychain build.keychain",
                       [question("", [option("Yes"), option("Yes, and don't ask again for security commands"), option("No, and tell Claude what to do differently", "", ["kind": "text"])])])
        default:
            return ask("question", [question("The archive step needs the App Store Connect key. Which one should CI use?",
                                             [option("The one in 1Password (Recommended)", "Already trusted by App Store Connect; nothing to set up."),
                                              option("A new key for CI", "Can be revoked on its own, but you have to create it."),
                                              option("Skip signing for now")])])
        }
    }

    private static let pr: JSONValue = [
        "number": 412, "url": "https://github.com/acme/biny/pull/412", "title": "Sign the iOS archive on CI", "state": "OPEN", "draft": false,
        "branch": "fix/ios-archive", "base": "main", "checks": "failure", "mergeable": "MERGEABLE", "review": .null,
    ]

    private static func says(_ c: JSONValue) -> String {
        guard c["n"]?.int == 1 else { return c["lastReply"]?.string ?? "" }
        return """
        The archive builds, and stops at signing: the CI keychain has no **App Store Connect** key.

        - The profile and the certificate are in place.
        - `ExportOptions.plist` asks for automatic signing, which needs the key.

        The rest of the job is ready. Once the key is chosen I'll run the archive again and check the build in TestFlight.
        """
    }

    private static func pullChildren() -> [JSONValue] {
        func child(_ n: Int, _ agent: String, _ title: String, _ state: String, _ phase: String?, _ ago: TimeInterval, _ number: Int?, _ checks: String?, _ reply: String) -> JSONValue {
            var o: [String: JSONValue] = [
                "ref": .string("herdr:p\(n)"), "n": .number(Double(n)), "agent": .string(agent), "kind": "herdr", "computer": .null, "title": .string(title),
                "origin": "spawn", "state": .string(state), "lastReply": .string(reply), "updatedAt": now(ago), "archived": false, "open": ["pane": .string("p\(n)")]]
            if let phase { o["phase"] = .string(phase) }
            if let number {
                o["pr"] = ["number": .number(Double(number)), "url": .string("https://github.com/acme/biny/pull/\(number)"), "title": .string(title),
                           "state": phase == "settled" ? "MERGED" : "OPEN", "draft": false, "branch": "b", "base": "main",
                           "checks": checks.map(JSONValue.string) ?? .null, "mergeable": "MERGEABLE", "review": .null]
            }
            return .object(o)
        }
        return [
            child(1, "claude", "Fix the flaky upload test", "done", "ci_failed", 120, 412, "failure", "It passes alone but fails in the full suite."),
            child(2, "codex", "Port the ledger tests to Go", "done", "review", 600, 414, "success", "All 42 ledger tests pass in Go."),
            child(3, "claude", "Dark mode for the docs", "idle", "review", 1500, 415, "pending", "The docs follow the system's theme now."),
            child(4, "pi", "Bump the dependencies", "done", "merging", 2400, 416, "success", "Set to merge once the last check passes."),
            child(5, "claude", "Changelog screenshots", "done", nil, 3000, nil, nil, "The six screenshots are in docs/shots."),
            child(6, "codex", "Drop the old importer", "done", "settled", 7200, 409, "success", "Merged; nothing uses it any more."),
        ]
    }

    private static func children() -> [JSONValue] {
        if pulls { return pullChildren() }
        func child(_ n: Int, _ ref: String, _ agent: String, _ title: String, _ state: String, _ ago: TimeInterval,
                   computer: JSONValue = .null, reply: String?, open: JSONValue) -> JSONValue {
            ["ref": .string(ref), "n": .number(Double(n)), "agent": .string(agent), "kind": agent == "biny" ? "biny" : "herdr",
             "computer": computer, "title": .string(title), "origin": "spawn", "state": .string(state),
             "lastReply": reply.map(JSONValue.string) ?? .null, "updatedAt": now(ago), "archived": .bool(archived.contains(ref)), "open": open]
        }
        var first = child(1, "herdr:p1", "claude", "Fix the iOS archive on CI", answered ? "working" : "needs_you", answered ? 1 : 120,
                          reply: "The archive step needs the App Store Connect key. Use the one in 1Password, or make a new one for CI?", open: ["pane": "p1"])
        if case .object(var o) = first, let ask {
            o["ask"] = ask
            first = .object(o)
        }
        return [
            first,
            child(2, "herdr:a1b2c3d4e5f60718/p5", "codex", "Port the ledger tests to Go", "working", 40, computer: studio,
                  reply: "31 of 42 ledger tests pass in Go. The tombstone cases are next.", open: ["pane": "p5", "computer": studio]),
            child(3, "biny:c3", "biny", "Draft the release notes", "done", 900,
                  reply: "Drafted the notes for 0.4.1200: Lead, the herdr attention sort, and eleven fixes. They are in RELEASE.md.", open: ["threadId": "c3"]),
            child(4, "herdr:p4", "pi", "Profile the cold start", "starting", 8, reply: nil, open: ["pane": "p4"]),
            child(5, "biny:lead-c5", "biny", "Try the old relay route", "stopped", 7200,
                  reply: "The old route drops the socket after 60 s; not worth keeping.", open: ["threadId": "c5"]),
        ]
    }

    private static func links(ref: String, etag: String) -> JSONValue {
        // empty: Lead mode on, no thread started yet.
        let leads = mode == "1" || mode == "both" || mode == "empty"
        let led = mode == "child" || mode == "both"
        var o: [String: JSONValue] = ["etag": .string(etag), "ref": .string(ref), "lead": .null, "children": [],
                                      "ledBy": .null, "handoffFrom": .null, "handoffTo": []]
        if leads {
            o["lead"] = info(ref: ref)
            o["children"] = mode == "empty" ? [] : .array(children())
        }
        if led {
            o["ledBy"] = ["ref": "biny:c1", "title": "Ship 0.4.1200", "goal": .string(goal), "active": true, "createdAt": now(3600), "open": ["threadId": "c1"]]
            o["handoffFrom"] = ["ref": "herdr:p6", "agent": "claude", "kind": "herdr", "computer": .null, "title": "Draft notes for 0.4.670",
                                "at": now(5400), "open": ["pane": "p6"]]
            o["handoffTo"] = [["ref": "herdr:a1b2c3d4e5f60718/p2", "agent": "codex", "kind": "herdr", "computer": studio,
                               "title": "Pick the rollout region", "at": now(600), "open": ["pane": "p2", "computer": studio]]]
        }
        return .object(o)
    }
}

/// The chats surface's server, for its lead and legion endpoints only.
final class FakeLeadBackend: Backend, @unchecked Sendable {
    var displayName: String { "Mac mini" }
    var isEncrypted: Bool { true }

    func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
        try await Task.sleep(for: .milliseconds(120))
        // New lead: the chat's row, then the lead's start.
        if method == "POST", path == "/api/threads" {
            let now = JSONValue.string(ISO8601DateFormatter().string(from: Date()))
            let row: JSONValue = ["id": "lead-new", "title": "New chat", "createdAt": now, "updatedAt": now]
            return HTTPResponse(status: 200, headers: ["content-type": "application/json"], body: row.encoded())
        }
        if path.hasPrefix("/api/legion/") {
            let (status, json) = DevLegionFixture.handle(method, path, body: body)
            return HTTPResponse(status: status, headers: ["content-type": "application/json"], body: json.encoded())
        }
        guard path.hasPrefix("/api/lead/"), DevLeadFixture.enabled else {
            return HTTPResponse(status: 404, headers: [:], body: JSONValue.object(["error": "Not found"]).encoded())
        }
        let (status, json) = DevLeadFixture.handle(method, path, body: body)
        return HTTPResponse(status: status, headers: ["content-type": "application/json"], body: json.encoded())
    }

    func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
        throw URLError(.unsupportedURL)
    }

    func socket(path: String) async throws -> any BackendSocket { throw URLError(.unsupportedURL) }

    func shutdown() async {}
}
#endif
