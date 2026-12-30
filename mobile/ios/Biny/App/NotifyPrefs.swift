// How much this phone wants to hear from its computers (X: @Orz_C, "bombarded
// all day"). The phone keeps the choice; every computer it is paired with
// gets it with the push registration (`notify` in /api/mobile/push-devices)
// and decides there what to send, how loud, and how often.

import Foundation
import UserNotifications

enum NotifyLevel: String, CaseIterable, Sendable {
    /// Everything: replies finished, questions.
    case all
    /// Only what waits on the reader: questions, approvals.
    case needs
    case off

    var title: String {
        switch self {
        case .all: String(localized: "All")
        case .needs: String(localized: "Only when needed")
        case .off: String(localized: "Off")
        }
    }
}

enum NotifyPrefs {
    static let levelKey = "notify.level"
    static let soundKey = "notify.sound"
    static let batchKey = "notify.batch"

    /// Minutes non-urgent pushes wait to go out as one summary; 0 at once.
    static let batches = [0, 5, 15, 60]

    static func batchTitle(_ minutes: Int) -> String {
        switch minutes {
        case 0: String(localized: "Immediately")
        case 60: String(localized: "Every hour")
        default: String(localized: "Every \(minutes) minutes")
        }
    }

    struct Values: Equatable, Sendable {
        var level: NotifyLevel = .all
        var sound = true
        var batch = 0
    }

    static func current(_ d: UserDefaults = .standard) -> Values {
        var v = Values()
        if let raw = d.string(forKey: levelKey), let l = NotifyLevel(rawValue: raw) { v.level = l }
        if d.object(forKey: soundKey) != nil { v.sound = d.bool(forKey: soundKey) }
        let b = d.integer(forKey: batchKey)
        if batches.contains(b) { v.batch = b }
        return v
    }

    /// The `notify` object of the push registration.
    static func body(_ v: Values, lang: String) -> JSONValue {
        .object([
            "level": .string(v.level.rawValue),
            "sound": .bool(v.sound),
            "batch": .number(Double(v.batch)),
            "lang": .string(lang),
        ])
    }

    /// The UI language, for the words of a summary the computer writes.
    static func lang(_ preferred: String?) -> String {
        let p = (preferred ?? "en").lowercased()
        if p.hasPrefix("zh") { return "zh" }
        if p.hasPrefix("ja") { return "ja" }
        return "en"
    }

    /// How a push shows while the app is open. `onScreen`: its conversation
    /// is the one being read. `quiet`: the computer sent it silently
    /// (`biny.quiet`).
    static func presentation(onScreen: Bool, quiet: Bool) -> UNNotificationPresentationOptions {
        onScreen ? [] : quiet ? [.list] : [.banner, .list, .sound]
    }
}
