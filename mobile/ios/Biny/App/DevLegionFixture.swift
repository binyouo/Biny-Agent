#if DEBUG
import Foundation

/// A legion operation for the mockups (docs/legion.md, "The battle"),
/// answered by the herdr surface's backend and, on the chats surface, by
/// `FakeLeadBackend`.
///
/// BINY_DEV_LEGION=1: every chat is in a battle of four members, round 2,
/// one member asking. =briefing: the squad briefs before its first round.
/// BINY_DEV_LEGION_SHEET=1 opens the battle sheet.
enum DevLegionFixture {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var paused = false
    nonisolated(unsafe) private static var answered: Set<String> = []
    nonisolated(unsafe) private static var confirmed = false

    static var mode: String { ProcessInfo.processInfo.environment["BINY_DEV_LEGION"] ?? "" }
    static var enabled: Bool { !mode.isEmpty }
    static var autoOpen: Bool { ProcessInfo.processInfo.environment["BINY_DEV_LEGION_SHEET"] == "1" }

    static func handle(_ method: String, _ path: String, body: Data?) -> (status: Int, json: JSONValue) {
        guard enabled else { return (404, ["error": "no operation here"]) }
        let input = body.flatMap { JSONValue.parse($0) }
        let route = String(path.split(separator: "?").first ?? "")
        return lock.withLock {
            switch (method, route) {
            case ("GET", "/api/legion/op"):
                return (200, op())
            case ("GET", "/api/legion/squads"):
                return (200, ["squads": [["id": "s_web", "name": "Web", "cwd": "/Users/me/website", "slots": [["unitId": "u1"], ["unitId": "u2"]]]]])
            case ("GET", "/api/legion/active"):
                return (200, ["ops": []])
            case ("POST", "/api/legion/answer"):
                if let ask = input?["ask"]?.string { answered.insert(ask) }
                return (200, ["ok": true])
            case ("POST", "/api/legion/pause"):
                paused = input?["paused"]?.bool ?? !paused
                return (200, ["ok": true])
            case ("POST", "/api/legion/confirm"):
                confirmed = true
                return (200, ["ok": true])
            default:
                return (404, ["error": "Not found"])
            }
        }
    }

    private static func now(_ ago: TimeInterval) -> JSONValue { .number((Date.now.timeIntervalSince1970 - ago) * 1000) }

    private static func cells(_ list: [(Int, Int)]) -> JSONValue {
        .array(list.map { ["q": .number(Double($0.0)), "r": .number(Double($0.1))] })
    }

    private static func op() -> JSONValue {
        let briefing = mode == "briefing" && !confirmed
        let regions: [JSONValue] = [
            ["dir": "src/payments", "cells": cells([(0, 0), (1, 0), (0, 1), (1, -1)]), "scouted": true, "owner": "alpha", "state": "taken", "progress": 1],
            ["dir": "src/billing", "cells": cells([(2, -1), (2, 0), (3, -1), (3, -2)]), "scouted": true, "owner": "bravo", "state": .string(briefing ? "idle" : "active"), "progress": .number(0.5)],
            ["dir": "src/api", "cells": cells([(-1, 1), (-1, 2), (0, 2), (-2, 2)]), "scouted": true, "owner": "charlie", "state": .string(briefing ? "idle" : "active"), "progress": .number(0.25)],
            ["dir": "src/ui", "cells": cells([(1, 1), (2, 1), (1, 2)]), "scouted": true, "owner": .null, "state": "idle", "progress": 0],
            ["dir": "docs", "cells": cells([(-1, 0), (-2, 1), (0, -1)]), "scouted": false, "owner": .null, "state": "idle", "progress": 0],
            ["dir": "test", "cells": cells([(3, 0), (4, -1), (4, -2)]), "scouted": false, "owner": .null, "state": "idle", "progress": 0],
        ]
        func member(_ callsign: String, _ role: String, _ agent: String, _ model: String, _ state: String, _ cost: Double, ref: String?) -> JSONValue {
            ["callsign": .string(callsign), "role": .string(role), "agent": .string(agent), "model": .string(model),
             "ref": ref.map(JSONValue.string) ?? .null, "state": .string(briefing ? "pending" : state), "cost": .number(briefing ? 0 : cost)]
        }
        let members: [JSONValue] = [
            member("alpha", "eng", "claude", "opus-4.5", "done", 1.84, ref: "biny:fix-1"),
            member("bravo", "eng", "codex", "gpt-5.2", "needs_you", 1.12, ref: "herdr:p2"),
            member("charlie", "eng", "claude", "sonnet-4.5", "working", 0.76, ref: "herdr:p3"),
            member("x-ray", "rev", "claude", "opus-4.5", "working", 0.48, ref: "biny:fix-2"),
        ]
        var asks: [JSONValue] = []
        if !briefing {
            asks.append(["id": "ask-1", "from": "bravo", "at": now(240), "kind": "rework",
                         "text": "The reviewer sent billing back twice: the proration test still fails on leap years. Once more, or withdraw?",
                         "options": ["once_more", "withdraw"]])
            asks.append(["id": "ask-2", "from": "charlie", "at": now(60),
                         "text": "Should the v1 webhook route stay, or can it go?", "options": []])
        }
        let rounds: [JSONValue] = [
            ["title": "Take the payments core", "tasks": [
                ["callsign": "alpha", "what": "Move charge creation behind PaymentIntent", "area": "src/payments", "est": 25],
                ["callsign": "bravo", "what": "Prorate plan changes in billing", "area": "src/billing", "est": 30],
            ]],
            ["title": "Wire the API and review", "tasks": [
                ["callsign": "charlie", "what": "Route /v2/charges to the new core", "area": "src/api", "est": 20],
                ["callsign": "x-ray", "what": "Review every merge before it lands", "est": 15],
            ]],
        ]
        return [
            "op": [
                "id": "op-1", "task": "Move payments to PaymentIntent and prorate plan changes", "lead": "biny:lead",
                "state": "active", "phase": .string(briefing ? "briefing" : "battle"), "paused": .bool(paused), "round": .number(briefing ? 0 : 2),
                "rounds": .array(rounds), "members": .array(members),
                "asks": .array(asks.filter { !answered.contains($0["id"]?.string ?? "") }),
                "board": ["regions": .array(regions)], "cost": .number(briefing ? 0.12 : 4.2),
            ],
            "squad": ["name": "Payments", "orders": ["budget": 20]],
            "progress": briefing ? .object([:]) : ["alpha": 1, "bravo": .number(0.5), "charlie": .number(0.25), "x-ray": .number(0.4)],
        ]
    }
}
#endif
