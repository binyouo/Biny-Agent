// Put idle agents to sleep: when the Mac quits the agent of a herdr chat
// nobody has used for a while, keeping its tab (electron/herdr/sleep.ts).
// The setting lives on the Mac, in the archive's settings (GET
// /api/herdr/archive, PUT /api/herdr/archive/settings). Off stops both kinds
// of quitting: idle chats' and the sooner one of chats opened for a task
// (X: @Orz_C). Settings → Advanced; desktop: General → Advanced.

import SwiftUI

/// The Mac's sleep settings (archive.ts ArchiveSettings).
struct HerdrSleepSetting: Equatable, Sendable {
    var sleepEnabled: Bool
    var sleepMinutes: Int
    /// Chats Biny opened for a task quit their agent sooner, once the task is over.
    var reapEnabled: Bool
    var reapMinutes: Int

    /// nil from a Biny from before sleeping (no sleep_minutes).
    init?(_ j: JSONValue?) {
        guard let s = j?["settings"], let m = s["sleep_minutes"]?.int, m > 0 else { return nil }
        sleepEnabled = s["sleep_enabled"]?.bool ?? true
        sleepMinutes = m
        reapEnabled = s["reap_enabled"]?.bool ?? true
        reapMinutes = s["reap_minutes"]?.int ?? 10
    }

    init(sleepEnabled: Bool, sleepMinutes: Int, reapEnabled: Bool, reapMinutes: Int) {
        self.sleepEnabled = sleepEnabled
        self.sleepMinutes = sleepMinutes
        self.reapEnabled = reapEnabled
        self.reapMinutes = reapMinutes
    }

    /// The minutes Settings offers; 0 is Off.
    static let offered = [0, 15, 30, 60, 120, 240]
    /// A stored state that sleeps no idle chat but still quits task chats.
    static let tasksOnly = -1

    /// The stored state as a choice: minutes, 0 for Off, or `tasksOnly`.
    var choice: Int {
        if sleepEnabled { return sleepMinutes }
        return reapEnabled ? Self.tasksOnly : 0
    }

    /// The picker's choices: Off and the offered times, with a stored time
    /// that isn't offered in its place and "Task chats only" after Off when
    /// that is what is stored.
    var choices: [Int] {
        var mins = Self.offered
        if sleepEnabled, !mins.contains(sleepMinutes) { mins = (mins + [sleepMinutes]).sorted() }
        if choice == Self.tasksOnly { mins.insert(Self.tasksOnly, at: 1) }
        return mins
    }

    static func label(_ choice: Int) -> String {
        switch choice {
        case Self.tasksOnly: String(localized: "Task chats only")
        case ...0: String(localized: "Off")
        case let m where m % 60 == 0: String(localized: "\(m / 60) h")
        case let m: String(localized: "\(m) min")
        }
    }

    /// The PUT body for a choice: Off stops idle chats' sleep and task
    /// chats' quitting both; a time turns both on, task chats' own minutes
    /// left as they are.
    static func change(_ choice: Int) -> JSONValue {
        guard choice > 0 else { return ["sleep_enabled": false, "reap_enabled": false] }
        return ["sleep_enabled": true, "sleep_minutes": .number(Double(choice)), "reap_enabled": true]
    }

    /// The settings with a choice applied, shown before the Mac answers.
    func applying(_ choice: Int) -> HerdrSleepSetting {
        var s = self
        if choice > 0 {
            s.sleepEnabled = true
            s.sleepMinutes = choice
            s.reapEnabled = true
        } else if choice == 0 {
            s.sleepEnabled = false
            s.reapEnabled = false
        }
        return s
    }
}

extension AgentsModel {
    /// Reads the Mac's sleep settings.
    func loadSleepSetting() async {
        guard let r = try? await backend.get("/api/herdr/archive"), r.isOK else { return }
        sleepSetting = HerdrSleepSetting(r.json)
    }

    /// Sets them by a choice; the row shows it at once, then what the Mac
    /// kept, or what it had when it refused.
    func setSleep(_ choice: Int) async {
        guard choice != HerdrSleepSetting.tasksOnly, let prev = sleepSetting else { return }
        sleepSetting = prev.applying(choice)
        let r = try? await backend.put("/api/herdr/archive/settings", json: HerdrSleepSetting.change(choice))
        if let r, r.isOK, let kept = HerdrSleepSetting(r.json) {
            sleepSetting = kept
        } else {
            sleepSetting = prev
        }
    }
}

/// The row, once the Mac has answered (Settings reads it as it opens).
struct AgentSleepRow: View {
    let agents: AgentsModel

    var body: some View {
        if let s = agents.sleepSetting {
            Picker("Put idle agents to sleep", selection: Binding(
                get: { s.choice },
                set: { c in Task { await agents.setSleep(c) } }
            )) {
                ForEach(s.choices, id: \.self) { Text(HerdrSleepSetting.label($0)).tag($0) }
            }
            .accessibilityIdentifier("settings.agentSleep")
        }
    }
}
