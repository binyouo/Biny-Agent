// What the phone keeps for one paired computer, apart from the others.
// Thread ids, herdr pane ids and workspace ids are each computer's own, so
// a store keyed by them alone mixed computers: an unsent message, a draft
// or the picked model of one computer turned up after switching to another,
// and herdr ids ("w1", "p2") collide outright. Each such key gets the
// pairing's id appended; the values written before that were the active
// computer's, and move into its keys once.

import Foundation

enum MacScope {
    /// The UserDefaults keys kept per computer.
    static let scopedKeys = [
        "chat.outbox",
        "composer.drafts",
        "chat.seenReplies",
        "chat.seenRepliesSince",
        "composer.model",
        "composer.effort",
        "agent.composer.drafts",
        "agents.workspace",
        "agents.pinned",
        "launch.lastAgentPage",
        "launch.shown",
        "threads.collapsedProjects",
    ]

    /// `base` for the computer `mac`. With no computer (nothing paired)
    /// the bare key, which `adoptLegacy` hands to the next one paired.
    static func key(_ base: String, _ mac: String?) -> String {
        guard let mac, !mac.isEmpty else { return base }
        return "\(base).\(mac)"
    }

    /// The computer on screen; AppModel sets it whenever that changes.
    @MainActor static var current: String?

    /// The key for the computer on screen. Views are rebuilt when it
    /// changes (RootView keys them by the pairing), so reading it while a
    /// view is made is enough.
    @MainActor static func active(_ base: String) -> String {
        key(base, current)
    }

    /// Moves values kept before stores were per computer into `mac`'s
    /// keys. A computer's own value, if it has one, wins; the bare key is
    /// removed either way, so this does nothing the second time.
    static func adoptLegacy(into mac: String, defaults: UserDefaults = .standard) {
        guard !mac.isEmpty else { return }
        for base in scopedKeys {
            guard let value = defaults.object(forKey: base) else { continue }
            let scoped = key(base, mac)
            if defaults.object(forKey: scoped) == nil { defaults.set(value, forKey: scoped) }
            defaults.removeObject(forKey: base)
        }
    }

    /// A computer forgotten: what was kept for it goes too.
    static func forget(_ mac: String, defaults: UserDefaults = .standard) {
        guard !mac.isEmpty else { return }
        for base in scopedKeys { defaults.removeObject(forKey: key(base, mac)) }
    }
}
