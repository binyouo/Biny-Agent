// The Live Activity for herdr's agents, shared by the app (which starts it)
// and the widget extension (which draws it). The Mac keeps it current over
// push with the same content state (electron/herdr/live-activity.ts), so
// the field names here are the JSON keys it sends.

import ActivityKit
import Foundation

struct AgentsActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable, Sendable {
        var working: Int
        var blocked: Int
        /// The agent shown: the first one waiting on the user, else the first at work.
        var workspace: String
        var agent: String
        var title: String
        var status: String
        /// The agents listed, those waiting on the user first, then those at
        /// work, at most three. A Mac older than the list sends none.
        var agents: [Agent]? = nil

        struct Agent: Codable, Hashable, Sendable {
            var title: String
            var workspace: String
            var agent: String
            var status: String
        }

        var active: Bool { working + blocked > 0 }
    }

    /// Which pairing started it; a phone switched to another Mac ends it.
    var pairing: String
}
