#if DEBUG
import Foundation

/// A swarm for the herdr mockups (BINY_DEV_SCREEN=herdr, BINY_DEV_HERDR_SWARM=1):
/// p4's chat is the coordinator of "Rate-limit uploads", with a worker
/// waiting on the person and one done. BINY_DEV_SWARM_TAB=overview|board|
/// members|graph opens the sheet on that tab. Posts from the board's field
/// are added; Kill and End answer ok.
enum DevSwarmFixture {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var extra: [JSONValue] = []
    nonisolated(unsafe) private static var ended = false

    static var enabled: Bool { ProcessInfo.processInfo.environment["BINY_DEV_HERDR_SWARM"] == "1" }

    static func handle(_ method: String, _ path: String, body: Data?) -> JSONValue {
        let input = body.flatMap { JSONValue.parse($0) }
        return lock.withLock {
            if path.hasPrefix("/api/herdr/swarm/post"), let text = input?["text"]?.string {
                let seq = 9 + extra.count
                let to = mentions(text)
                extra.append(["seq": .number(Double(seq)), "agent": "you", "text": .string(text), "time": .string(iso(0)),
                              "to": .array(to.map(JSONValue.string)), "refs": []])
                return ["ok": true, "seq": .number(Double(seq))]
            }
            if path.hasPrefix("/api/herdr/swarm/end") {
                ended = true
                return ["ok": true]
            }
            if path.hasPrefix("/api/herdr/swarm/") { return ["ok": true] }
            return snapshot()
        }
    }

    private static func mentions(_ text: String) -> [String] {
        let re = try! NSRegularExpression(pattern: "@([a-z0-9][a-z0-9_-]*)")
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
    }

    private static func iso(_ ago: TimeInterval) -> String { Date.now.addingTimeInterval(-ago).ISO8601Format() }

    private static func post(_ seq: Int, _ agent: String, _ ago: TimeInterval, _ text: String, to: [String], kind: String? = nil, channel: String? = nil) -> JSONValue {
        var p: [String: JSONValue] = ["seq": .number(Double(seq)), "agent": .string(agent), "text": .string(text), "time": .string(iso(ago)),
                                      "to": .array(to.map(JSONValue.string)), "refs": []]
        if let kind { p["kind"] = .string(kind) }
        if let channel { p["channel"] = .string(channel) }
        return .object(p)
    }

    private static func member(_ name: String, role: String = "worker", pane: String, model: String, parent: String? = nil, state: String,
                               done: Bool = false, posts: Int, activity: String = "", unread: Int = 0, brief: String) -> JSONValue {
        var m: [String: JSONValue] = ["name": .string(name), "role": .string(role), "pane": .string(pane), "agent": "claude",
                                      "model": .string(model), "state": .string(state), "done": .bool(done), "posts": .number(Double(posts)),
                                      "activity": .string(activity), "unread": .number(Double(unread)), "brief": .string(brief)]
        if let parent { m["parent"] = .string(parent) }
        return .object(m)
    }

    private static func snapshot() -> JSONValue {
        let posts: [JSONValue] = [
            post(1, "coordinator", 1500, "@api add a token bucket to the upload route — 20 per minute per user, 429 with Retry-After. @web show the wait on the upload button. @docs write it up once #1's shape settles.",
                 to: ["api", "web", "docs"], kind: "brief"),
            post(2, "api", 1380, "On it. The limiter goes in middleware/rate.ts; @api-h1 is writing the Redis script.", to: ["api-h1"]),
            post(3, "api-h1", 1100, "Script done: one EVAL per request, keys expire after 2 minutes. #2", to: ["api"]),
            post(4, "web", 900, "[done] Button shows \"Try again in 12 s\" and counts down. Tests pass.", to: ["coordinator"], kind: "done"),
            post(5, "api", 600, "@you per user or per workspace? A team of 30 sharing one workspace would hit 20/min fast.", to: ["you"]),
            post(6, "coordinator", 540, "Holding @docs until @you answers #5.", to: ["docs", "you"]),
            post(7, "monitor", 300, "[stall] docs has been waiting 9 min with nothing to do.", to: ["coordinator"], kind: "stall"),
            post(8, "api-h1", 60, "Load test running: 500 uploads over 30 s against staging.", to: [], channel: "infra"),
        ] + extra
        let blocked = extra.isEmpty
        let members: [JSONValue] = [
            member("coordinator", role: "coordinator", pane: "p4", model: "opus-4.7", state: "working", posts: 2, activity: "Reading the board",
                   brief: "Rate-limit uploads"),
            member("api", pane: "p1", model: "sonnet-4.6", state: blocked ? "blocked" : "working", posts: 2,
                   activity: "Wiring the limiter into the upload route", brief: "Token bucket on /upload"),
            member("api-h1", pane: "p3", model: "haiku-4.5", parent: "api", state: "working", posts: 2,
                   activity: "Running the load test", unread: 1, brief: "Redis script for the bucket"),
            member("web", pane: "p6", model: "sonnet-4.6", state: "waiting", done: true, posts: 1, brief: "Show the wait on the upload button"),
            member("docs", pane: "p8", model: "haiku-4.5", state: "waiting", posts: 0, unread: 2, brief: "Document the limit"),
        ]
        let swarm: JSONValue = [
            "id": "sw1", "title": "Rate-limit uploads", "createdAt": .string(iso(1560)), "updatedAt": .string(iso(60)),
            "done": ended ? ["seq": 8, "at": .string(iso(0)), "summary": "Uploads are limited to 20 a minute per user."] : .null,
            "counts": ["working": .number(Double(blocked ? 2 : 3)), "waiting": 2, "blocked": .number(Double(blocked ? 1 : 0)), "starting": 0, "stopped": 0],
            "stalls": 1,
        ]
        return [
            "etag": .string("e\(extra.count)\(ended)"), "me": "coordinator", "total": .number(Double(8 + extra.count)),
            "swarm": swarm, "members": .array(members), "posts": .array(posts),
            "edges": [
                ["from": "coordinator", "to": "api", "count": 1, "last": 1],
                ["from": "coordinator", "to": "web", "count": 1, "last": 1],
                ["from": "coordinator", "to": "docs", "count": 2, "last": 6],
                ["from": "api", "to": "api-h1", "count": 1, "last": 2],
                ["from": "api-h1", "to": "api", "count": 1, "last": 3],
                ["from": "web", "to": "coordinator", "count": 1, "last": 4],
                ["from": "api", "to": "you", "count": 1, "last": 5],
                ["from": "coordinator", "to": "you", "count": 1, "last": 6],
                ["from": "monitor", "to": "coordinator", "count": 1, "last": 7],
            ],
            "channels": [["name": "main"], ["name": "infra"]],
            "plan": [
                "goal": ["title": "Rate-limit uploads", "line": "20 uploads a minute per user, with the wait shown in the app and documented."],
                "tasks": ["api": "Token bucket on /upload", "api-h1": "Redis script for the bucket", "web": "Show the wait on the upload button", "docs": "Document the limit"],
                "threads": [
                    ["id": "server", "title": "Server", "goal": "the limit itself", "tasks": ["api", "api-h1"]],
                    ["id": "app", "title": "App & docs", "goal": "what people see", "tasks": ["web", "docs"]],
                ],
            ],
        ]
    }
}
#endif
