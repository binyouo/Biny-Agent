// Scheduled send in an agent chat: the thread's sheet and strip
// (Chat/ScheduledSend.swift) over a herdr pane's `scheduled_send`. The
// computer holds it, waits while the agent works or asks, then types it in.

import SwiftUI

/// The thread's "Schedule a Send" sheet for a pane: from the composer with
/// its words (`draft`), or from the strip to change the one set (`current`).
struct AgentScheduledSendSheet: View {
    let agents: AgentsModel
    let pane: HerdrPane
    let current: ScheduledSend?
    let draft: String?
    /// The send was set: the composer lets its words go.
    let onScheduled: () -> Void
    @State private var failure: String?

    init(agents: AgentsModel, pane: HerdrPane, current: ScheduledSend?, draft: String? = nil, onScheduled: @escaping () -> Void = {}) {
        self.agents = agents
        self.pane = pane
        self.current = current
        self.draft = draft
        self.onScheduled = onScheduled
    }

    var body: some View {
        ScheduledSendSheet(current: current, draft: draft, schedule: { text, at in
            do {
                try await agents.setScheduledSend(pane, text: text, at: at)
                onScheduled()
                return true
            } catch {
                failure = error.localizedDescription
                return false
            }
        }, cancel: {
            Task { try? await agents.cancelScheduledSend(pane) }
        })
        .alert(Text(failure ?? ""), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {}
    }
}
