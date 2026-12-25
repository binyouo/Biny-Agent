// The agents' Live Activity, from the app's side: started while the app is
// on screen and an agent is at work (iOS lets only a foreground app start
// one), with its push token handed to the Mac, which keeps it current
// while the phone sleeps. While the app runs it updates the activity
// itself as well.

import ActivityKit
import Foundation
import UIKit

extension AgentsActivityAttributes.ContentState {
    static let listed = 3

    /// The Mac's rule (`activityState` in electron/herdr/live-activity.ts).
    init(_ snap: HerdrSnapshot) {
        let agents = snap.panes.filter { $0.agent != nil }
        let blocked = agents.filter { $0.agentStatus == .blocked }
        let working = agents.filter { $0.agentStatus == .working }
        let top = blocked.first ?? working.first
        func row(_ p: HerdrPane) -> Agent {
            Agent(
                title: Self.title(of: p, in: snap),
                workspace: snap.workspace(p.workspaceID)?.title ?? "",
                agent: p.agent?.capitalized ?? "",
                status: p.agentStatus.rawValue
            )
        }
        self.init(
            working: working.count,
            blocked: blocked.count,
            workspace: top.flatMap { snap.workspace($0.workspaceID)?.title } ?? "",
            agent: top?.agent?.capitalized ?? "",
            title: top.map { Self.title(of: $0, in: snap) } ?? "",
            status: top?.agentStatus.rawValue ?? "idle",
            agents: (blocked + working).prefix(Self.listed).map(row)
        )
    }

    /// The name someone gave the pane, else what the agent is on now (its
    /// latest turn, named by the Mac), else its tab.
    private static func title(of p: HerdrPane, in snap: HerdrSnapshot) -> String {
        if let label = p.label { return label }
        if let turn = p.turnTitle, !turn.isEmpty { return turn }
        return snap.tab(p.tabID)?.displayName ?? ""
    }
}

@MainActor
final class AgentsActivity {
    private let backend: any Backend
    private let pairing: String
    private var activity: Activity<AgentsActivityAttributes>?
    private var watch: Task<Void, Never>?
    private var last: AgentsActivityAttributes.ContentState?

    init(backend: any Backend, pairing: String) {
        self.backend = backend
        self.pairing = pairing
        for a in Activity<AgentsActivityAttributes>.activities {
            if a.attributes.pairing == pairing, activity == nil, a.activityState == .active {
                follow(a)
            } else {
                let id = a.id
                Task { await Self.end(id, nil, .immediate) }
            }
        }
    }

    func sync(_ snap: HerdrSnapshot) {
        let state = AgentsActivityAttributes.ContentState(snap)
        // The same state again still starts one the background couldn't.
        guard state != last || (activity == nil && state.active) else { return }
        last = state
        if let activity {
            let id = activity.id
            if state.active {
                Task { await Self.update(id, state) }
            } else {
                // The Mac ends it too; whichever lands first wins.
                Task { await Self.end(id, state, .after(.now + 15 * 60)) }
                self.activity = nil
            }
        } else if state.active, UIApplication.shared.applicationState == .active, ActivityAuthorizationInfo().areActivitiesEnabled {
            // An earlier one that ended still lingers on the lock screen
            // with "Finished"; the new one takes its place, not a slot under it.
            for old in Activity<AgentsActivityAttributes>.activities {
                let id = old.id
                Task { await Self.end(id, nil, .immediate) }
            }
            do {
                let a = try Activity.request(
                    attributes: AgentsActivityAttributes(pairing: pairing),
                    content: ActivityContent(state: state, staleDate: nil),
                    pushType: .token
                )
                follow(a)
            } catch {
                Log.app.error("live activity not started: \(error.localizedDescription)")
            }
        }
    }

    // The iOS 27 SDK won't let a task carry an Activity off the main actor:
    // these look theirs up by id instead.
    private nonisolated static func update(_ id: String, _ state: AgentsActivityAttributes.ContentState) async {
        await Activity<AgentsActivityAttributes>.activities.first { $0.id == id }?
            .update(ActivityContent(state: state, staleDate: nil))
    }

    private nonisolated static func end(_ id: String, _ state: AgentsActivityAttributes.ContentState?, _ policy: ActivityUIDismissalPolicy) async {
        await Activity<AgentsActivityAttributes>.activities.first { $0.id == id }?
            .end(state.map { ActivityContent(state: $0, staleDate: nil) }, dismissalPolicy: policy)
    }

    /// Hands each push token to the Mac, and takes it back when the
    /// activity ends or is swiped away.
    private func follow(_ a: Activity<AgentsActivityAttributes>) {
        activity = a
        watch?.cancel()
        watch = Task { [backend, weak self] in
            let tokens = Task {
                for await data in a.pushTokenUpdates {
                    #if DEBUG
                    let environment = "development"
                    #else
                    let environment = "production"
                    #endif
                    _ = try? await backend.put("/api/herdr/live-activity", json: ["token": .string(Self.hex(data)), "environment": .string(environment)])
                }
            }
            for await state in a.activityStateUpdates where state == .ended || state == .dismissed {
                if let data = a.pushToken {
                    _ = try? await backend.request("DELETE", "/api/herdr/live-activity?token=\(Self.hex(data))", headers: [:], body: nil)
                }
                break
            }
            tokens.cancel()
            if self?.activity?.id == a.id { self?.activity = nil }
        }
    }

    private nonisolated static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}
