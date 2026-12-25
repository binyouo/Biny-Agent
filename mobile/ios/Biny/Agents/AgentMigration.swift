import Foundation

/// Where moving the old herdr's chats into Herdr Core stands on a computer
/// (electron/herdr/migrate.ts; desktop-native/internal/herdr/migrate.go).
/// The computer's Biny does the moving and says how it goes on /ws/herdr:
/// {"type":"migrate"} for where it stands, {"type":"moved"} for each chat
/// that moved, with its old ids and new ones.
struct HerdrMigration: Equatable {
    /// A chat that stayed in the old herdr, and why: "busy", "running",
    /// "unsupported" or "failed".
    struct Skipped: Equatable, Identifiable {
        var paneID: String
        var title: String
        var reason: String
        var id: String { paneID }

        init?(_ j: JSONValue) {
            guard let pane = j["pane_id"]?.string else { return nil }
            paneID = pane
            title = j["title"]?.string ?? ""
            reason = j["reason"]?.string ?? "failed"
        }
    }

    /// How many chats the old herdr holds.
    var legacy = 0
    /// "running", or Herdr Core's setup phase.
    var core = ""
    /// A move ran or runs since the computer's Biny started.
    var started = false
    var running = false
    var total = 0
    var done = 0
    var moved = 0
    var current = ""
    var skipped: [Skipped] = []
    var error = ""
    var finished = false
    /// The user asked: the computer moves each chat once it settles.
    var auto = false
    /// Chats that won't move by themselves.
    var stuck: [Skipped] = []

    init() {}

    init(_ j: JSONValue) {
        legacy = j["legacy"]?.int ?? 0
        core = j["core"]?.string ?? ""
        auto = j["auto"]?.bool ?? false
        stuck = j["stuck"]?.array?.compactMap(Skipped.init) ?? []
        if let st = j["state"], case .object = st {
            started = true
            running = st["running"]?.bool ?? false
            total = st["total"]?.int ?? 0
            done = st["done"]?.int ?? 0
            moved = st["moved"]?.int ?? 0
            current = st["current"]?.string ?? ""
            error = st["error"]?.string ?? ""
            finished = st["finished_at"]?.double != nil
            skipped = st["skipped"]?.array?.compactMap(Skipped.init) ?? []
        }
    }

    /// Herdr Core can run on the computer.
    var coreUsable: Bool { !core.isEmpty && core != "unsupported" }

    /// There is something to move and Herdr Core can run there.
    var canStart: Bool { !running && legacy > 0 && coreUsable }

    /// How many chats will still move by themselves.
    var waiting: Int { auto ? max(legacy - stuck.count, 0) : 0 }

    /// Every chat made it.
    var allMoved: Bool { started && finished && error.isEmpty && legacy == 0 }

    /// Whether the note shows.
    func shown(closed: Bool) -> Bool {
        guard !closed, coreUsable else { return false }
        return running || legacy > 0 || (started && finished)
    }

    /// The chats still left over: those that won't move by themselves once
    /// asked, else those the last move left.
    var left: [Skipped] { auto ? stuck : skipped }

    var title: String {
        if running { return String(localized: "Moving to Herdr Core… \(done)/\(total)") }
        if started && finished && !error.isEmpty { return String(localized: "Couldn't move to Herdr Core") }
        if allMoved { return String(localized: "Every chat is on Herdr Core") }
        if waiting > 0 { return String(localized: "\(waiting) chats will move to Herdr Core") }
        if auto { return String(localized: "\(left.count) chats can't move to Herdr Core") }
        if started && finished { return String(localized: "Moved \(moved) to Herdr Core") }
        return String(localized: "\(legacy) chats are on the old herdr")
    }

    var detail: String? {
        if running { return current.isEmpty ? nil : current }
        if started && finished && !error.isEmpty { return error }
        if allMoved { return nil }
        if waiting > 0 { return String(localized: "Each moves once it has been idle for a few minutes.") }
        if auto { return nil }
        if started && finished && !skipped.isEmpty { return String(localized: "\(skipped.count) stayed; they can move once they're idle:") }
        if !started { return String(localized: "Herdr Core fits each terminal to the window, and each chat reopens with its conversation. Moved chats leave the herdr TUI: in a terminal, run hc to attach to them.") }
        return nil
    }

    /// The chats that stayed, listed under the title.
    var showsLeft: Bool { !running && !allMoved && (finished || auto) && !left.isEmpty }

    /// The button: start, or move what is left.
    var button: String? {
        guard !auto, canStart else { return nil }
        return started ? String(localized: "Move the rest") : String(localized: "Move to Herdr Core")
    }

    static func why(_ reason: String) -> String {
        switch reason {
        case "busy": String(localized: "at work")
        case "running": String(localized: "running a program")
        case "unsupported": String(localized: "can't reopen its session")
        default: String(localized: "didn't move")
        }
    }
}

/// A chat that moved into Herdr Core: its old ids and its new ones.
struct HerdrMoved: Equatable {
    var fromPane, fromTab, fromWorkspace: String
    var toPane, toTab, toWorkspace: String

    init?(_ j: JSONValue) {
        guard let o = j["moved"], let from = o["from_pane"]?.string, let to = o["to_pane"]?.string,
              !from.isEmpty, !to.isEmpty else { return nil }
        fromPane = from
        toPane = to
        fromTab = o["from_tab"]?.string ?? ""
        fromWorkspace = o["from_workspace"]?.string ?? ""
        toTab = o["to_tab"]?.string ?? ""
        toWorkspace = o["to_workspace"]?.string ?? ""
    }
}

extension AgentsModel {
    /// The pane a chat moved to, or nil; a chat moved twice ends where it ended.
    func movedTo(_ pane: String) -> String? {
        var seen = Set<String>()
        var to = moves[pane]
        while let t = to, let next = moves[t], seen.insert(t).inserted { to = next }
        return to
    }

    /// Has the computer's Biny move the old herdr's chats into Herdr Core,
    /// installing or starting Herdr Core first. /ws/herdr says how it goes.
    func migrate() async {
        var m = migration ?? HerdrMigration()
        m.started = true
        m.running = true
        m.done = 0
        m.moved = 0
        m.total = m.legacy
        m.skipped = []
        m.error = ""
        m.finished = false
        migration = m
        var message: String
        do {
            let r = try await backend.post("/api/herdr/migrate", json: .object([:]))
            if r.isOK {
                if let j = r.json, j["type"]?.string == "migrate" { migration = HerdrMigration(j) }
                return
            }
            message = r.json?["error"]?["message"]?.string ?? String(localized: "The computer answered with HTTP \(r.status).")
        } catch {
            message = error.localizedDescription
        }
        m.running = false
        m.error = message
        m.finished = true
        migration = m
    }
}
