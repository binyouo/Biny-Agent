// The Mac's personal agent (/api/personal): which thread is the main
// conversation, the rules background runs follow, the budget, every
// background run and the requests waiting for the user's OK.

import Foundation

struct PersonalRules: Equatable, Sendable {
    enum Mode: String, CaseIterable, Sendable { case allow, ask, never }
    static let categories = ["web", "browser", "files", "send", "spend"]

    var reportResults: Bool
    var proactive: Bool
    var permissions: [String: Mode]
    var dailyBudgetUsd: Double?
    var routeEmail: Bool
    var routeTelegram: Bool
    var routeNotifications: Bool
    var mutedApps: [String]
    var autoHandle: Bool

    init(_ j: JSONValue?) {
        reportResults = j?["reportResults"]?.bool ?? true
        proactive = j?["proactive"]?.bool ?? true
        var p: [String: Mode] = [:]
        for c in Self.categories { p[c] = Mode(rawValue: j?["permissions"]?[c]?.string ?? "") ?? (c == "send" || c == "spend" ? .ask : .allow) }
        permissions = p
        dailyBudgetUsd = j?["dailyBudgetUsd"]?.double
        routeEmail = j?["routing"]?["email"]?.bool ?? false
        routeTelegram = j?["routing"]?["telegram"]?.bool ?? true
        routeNotifications = j?["routing"]?["notifications"]?.bool ?? false
        mutedApps = (j?["routing"]?["mutedApps"]?.array ?? []).compactMap(\.string)
        autoHandle = j?["routing"]?["autoHandle"]?.bool ?? true
    }

    static func label(_ category: String) -> String {
        switch category {
        case "web": String(localized: "Search and read the web")
        case "browser": String(localized: "Use the browser")
        case "files": String(localized: "Change files and run commands")
        case "send": String(localized: "Send messages as you")
        case "spend": String(localized: "Buy, pay or book")
        default: category
        }
    }

    static func hint(_ category: String) -> String {
        switch category {
        case "web": String(localized: "Web search, fetching pages")
        case "browser": String(localized: "Clicking and typing on pages")
        case "files": String(localized: "Writing files, shell commands")
        case "send": String(localized: "Email, chat, posts")
        case "spend": String(localized: "Orders, payments, reservations")
        default: ""
        }
    }
}

struct PersonalOverview: Equatable, Sendable {
    var threadId: String?
    var rules: PersonalRules
    var spentUsd: Double
    var budgetUsd: Double?
    var overBudget: Bool
    var running: Int
    var pendingApprovals: Int
    /// Desktop notification routing: off, ok, needs_access, dbus_unavailable, unsupported or error.
    var notificationStatus: String?
    /// Desktop OS running the notification watcher: "darwin" or "linux".
    var notificationPlatform: String?

    init(_ j: JSONValue?) {
        threadId = j?["threadId"]?.string
        rules = PersonalRules(j?["settings"])
        spentUsd = j?["today"]?["spentUsd"]?.double ?? 0
        budgetUsd = j?["today"]?["budgetUsd"]?.double
        overBudget = j?["today"]?["over"]?.bool ?? false
        running = j?["running"]?.int ?? 0
        pendingApprovals = j?["pendingApprovals"]?.int ?? 0
        notificationStatus = j?["notifications"]?["status"]?.string
        notificationPlatform = j?["notifications"]?["platform"]?.string
    }
}

struct BackgroundRun: Identifiable, Equatable, Sendable {
    enum Status: String, Sendable { case running, waiting, done, failed, skipped }

    let id: String
    var kind: String
    var title: String
    var status: Status
    var threadId: String?
    var startedAt: Date?
    var summary: String?
    var error: String?
    var costUsd: Double
    /// While it runs: the latest milestone it reported, else its latest step.
    var progress: String?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        kind = j["kind"]?.string ?? "routine"
        title = j["title"]?.string ?? String(localized: "Background run")
        status = Status(rawValue: j["status"]?.string ?? "") ?? .done
        threadId = j["threadId"]?.string
        startedAt = j["startedAt"]?.string.flatMap(PersonalDates.parse)
        summary = j["summary"]?.string
        error = j["error"]?.string
        costUsd = j["costUsd"]?.double ?? 0
        progress = j["milestone"]?.string ?? j["lastStep"]?.string
    }

    var kindLabel: String {
        switch kind {
        case "dispatch": String(localized: "Dispatched")
        case "inbound": String(localized: "Message")
        default: String(localized: "Routine")
        }
    }

    var statusLabel: String {
        switch status {
        case .running: String(localized: "Running")
        case .waiting: String(localized: "Waiting for you")
        case .done: String(localized: "Done")
        case .failed: String(localized: "Failed")
        case .skipped: String(localized: "Skipped")
        }
    }
}

/// A herdr chat the personal agent handed coding work to and follows until
/// it is over (`herdrChats` beside the runs). It is listed while it works,
/// long before a follow-up run reports on it.
struct FollowedHerdrChat: Identifiable, Equatable, Sendable {
    let paneId: String
    var workspace: String
    var agent: String
    /// Its latest turn once named, else its terminal title.
    var title: String?
    /// The first line of what it was asked.
    var task: String
    /// As the Mac saw it when the list was fetched; the phone's own herdr
    /// snapshot, live, takes over when it has the pane.
    var status: AgentStatus
    var cwd: String?
    var startedAt: Date?
    var activeAt: Date?

    var id: String { paneId }

    init?(_ j: JSONValue) {
        guard let pane = j["paneId"]?.string else { return nil }
        paneId = pane
        workspace = j["workspace"]?.string ?? ""
        agent = j["agent"]?.string ?? "agent"
        title = j["title"]?.string
        task = j["task"]?.string ?? ""
        status = AgentStatus(j["status"])
        cwd = j["cwd"]?.string
        startedAt = j["startedAt"]?.string.flatMap(PersonalDates.parse)
        activeAt = j["activeAt"]?.string.flatMap(PersonalDates.parse)
    }
}

struct PersonalApproval: Identifiable, Equatable, Sendable {
    let id: String
    var threadId: String?
    var category: String
    var action: String
    var createdAt: Date?

    init?(_ j: JSONValue) {
        guard let id = j["id"]?.string else { return nil }
        self.id = id
        threadId = j["threadId"]?.string
        category = j["category"]?.string ?? ""
        action = j["action"]?.string ?? ""
        createdAt = j["createdAt"]?.string.flatMap(PersonalDates.parse)
    }
}

/// `metadata.personal` on a notice the personal agent posted into the
/// main conversation: a run's report, a request for the user's OK, or an
/// incoming message.
struct PersonalNotice: Equatable, Sendable {
    var type: String
    var status: String?
    var threadId: String?
    var approvalId: String?
    var title: String?
    var jobId: String?
    var runId: String?
    /// An approval's whole held call. The message says it in one line; the
    /// bar opens this on tap. Absent on requests from before the Mac sent it.
    var action: String?
    /// The herdr chat behind the message (a follow-up on a chat Biny handed
    /// work to). Absent on messages from before the Mac sent it.
    var herdrPaneId: String?
    var herdrWorkspaceId: String?

    init?(_ j: JSONValue?) {
        guard let j, let type = j["type"]?.string else { return nil }
        self.type = type
        status = j["status"]?.string
        threadId = j["threadId"]?.string
        approvalId = j["approvalId"]?.string
        title = j["title"]?.string
        jobId = j["jobId"]?.string
        runId = j["runId"]?.string
        action = j["action"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        herdrPaneId = j["herdrPaneId"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        herdrWorkspaceId = j["herdrWorkspaceId"]?.string
    }

    /// A routine's reply: it ran out of sight and this is what it had to say.
    var isRoutineReply: Bool { type == "routine" }

    var isPendingApproval: Bool { type == "approval" && approvalId != nil && (status ?? "pending") == "pending" }

    /// Approve / Decline (or how it was decided) under the message. The run
    /// itself opens from the PersonalSessionChip.
    var hasBar: Bool { type == "approval" }
}

enum PersonalMoney {
    static func format(_ v: Double) -> String {
        v > 0 && v < 0.01 ? String(format: "$%.3f", v) : String(format: "$%.2f", v)
    }
}

extension BinyAPI {
    /// nil when the Mac's Biny is older than the personal agent (404).
    func personalOverview() async throws -> PersonalOverview? {
        let r = try await backend.get("/api/personal")
        if r.status == 404 { return nil }
        return PersonalOverview(try check(r).json)
    }

    @discardableResult
    func setPersonalMain(_ threadId: String) async throws -> PersonalOverview {
        PersonalOverview(try check(await backend.put("/api/personal/main", json: ["threadId": .string(threadId)])).json)
    }

    /// A new, empty conversation, made hers by the Mac; its id.
    func newPersonalMain() async throws -> String {
        let r = try check(await backend.post("/api/personal/main", json: .object([:])))
        guard let id = r.json?["threadId"]?.string, !id.isEmpty else { throw APIError(status: r.status, message: "Bad thread payload") }
        return id
    }

    @discardableResult
    func updatePersonalRules(_ patch: JSONValue) async throws -> PersonalOverview {
        PersonalOverview(try check(await backend.put("/api/personal/settings", json: patch)).json)
    }

    /// `herdrChats` is empty when herdr isn't running, or the Mac's Biny predates it.
    func personalActivity(limit: Int = 30) async throws -> (runs: [BackgroundRun], approvals: [PersonalApproval], herdrChats: [FollowedHerdrChat]) {
        let r = try check(await backend.get("/api/personal/runs" + Self.query([("limit", String(limit))])))
        return ((r.json?["runs"]?.array ?? []).compactMap(BackgroundRun.init),
                (r.json?["approvals"]?.array ?? []).compactMap(PersonalApproval.init),
                (r.json?["herdrChats"]?.array ?? []).compactMap(FollowedHerdrChat.init))
    }

    enum RunLookup: Sendable { case found(BackgroundRun), missing, failed }

    /// One run by id: `missing` when the Mac no longer keeps it (404).
    func personalRun(_ id: String) async -> RunLookup {
        guard let r = try? await backend.get("/api/personal/runs/\(id)") else { return .failed }
        if r.status == 404 { return .missing }
        guard let j = try? check(r).json, let run = BackgroundRun(j) else { return .failed }
        return .found(run)
    }

    func decidePersonal(_ approvalId: String, approve: Bool) async throws {
        _ = try check(await backend.post("/api/personal/approvals/\(approvalId)", json: ["decision": .string(approve ? "approve" : "deny")]))
    }
}
