// The agents' Live Activity on the lock screen and in the Dynamic Island.

import ActivityKit
import SwiftUI
import WidgetKit

@main
struct BinyWidgets: WidgetBundle {
    var body: some Widget {
        BinyQuickChatWidget()
        AgentsLiveActivity()
    }
}

struct AgentsLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AgentsActivityAttributes.self) { context in
            // A clear tint lets the lock screen's glass through, as Comma's
            // and Now Playing's cards show it. No tint at all is not that:
            // the system then paints its default, an opaque black panel.
            LockScreenView(state: context.state)
                .activityBackgroundTint(.clear)
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    StatusMark(state: s, size: 40).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Counts(state: s).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(s.headline).font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(s.detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
            } compactLeading: {
                StatusMark(state: s, size: 22)
            } compactTrailing: {
                Text("\(s.blocked > 0 ? s.blocked : s.working)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(s.tint)
            } minimal: {
                StatusMark(state: s, size: 22)
            }
        }
    }
}

/// A small header, then the agents one per row: what each works on, and
/// how it stands. The lock screen gives an activity at most 160pt and
/// crops whatever is taller from the top and the bottom alike, so three
/// agents each take one line; one or two keep the second line for who.
/// Each row's mark stands in the header icon's column and its title starts
/// where "Biny" does.
private struct LockScreenView: View {
    let state: AgentsActivityAttributes.ContentState

    var body: some View {
        let rows = state.rows
        let oneLine = rows.count > 2
        VStack(alignment: .leading, spacing: oneLine ? 8 : 10) {
            HStack(spacing: AgentRow.gap) {
                Image("BinyMark")
                    .resizable()
                    .interpolation(.high)
                    .frame(width: AgentRow.column, height: AgentRow.column)
                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                Text("Biny").font(.footnote.weight(.medium)).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Counts(state: state, compact: true)
            }
            .padding(.bottom, 2)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                AgentRow(agent: row, oneLine: oneLine)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}

private struct AgentRow: View {
    static let column: CGFloat = 16
    static let gap: CGFloat = 8

    let agent: AgentsActivityAttributes.ContentState.Agent
    var oneLine = false

    var body: some View {
        HStack(alignment: oneLine ? .firstTextBaseline : .top, spacing: Self.gap) {
            Image(systemName: agent.symbol)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(agent.tint)
                .frame(width: Self.column)
            if oneLine {
                Text(agent.headline).font(.subheadline.weight(.medium)).lineLimit(1)
                    .layoutPriority(1)
                Text(agent.who).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    Text(agent.headline).font(.subheadline.weight(.medium)).lineLimit(1)
                    Text(agent.detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

/// Biny's own face, the way its notifications show it, with the state as a
/// badge on the corner: a raised hand waiting, a tick done, a dot at work.
private struct StatusMark: View {
    let state: AgentsActivityAttributes.ContentState
    var size: CGFloat = 38

    var body: some View {
        // The island clips whatever leaves the frame, so the badge's
        // overhang is room inside it: the icon gives up that corner.
        let overhang = size * 0.14
        Image("BinyMark")
            .resizable()
            .interpolation(.high)
            .frame(width: size - overhang, height: size - overhang)
            .clipShape(RoundedRectangle(cornerRadius: (size - overhang) * 0.24, style: .continuous))
            .frame(width: size, height: size, alignment: .topLeading)
            .overlay(alignment: .bottomTrailing) { badge }
    }

    @ViewBuilder
    private var badge: some View {
        let d = max(10, size * 0.42)
        if !state.active || state.blocked > 0 {
            Image(systemName: state.active ? "hand.raised.fill" : "checkmark")
                .font(.system(size: d * 0.5, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: d, height: d)
                .background(state.tint, in: Circle())
                .overlay(Circle().stroke(.black, lineWidth: 1.5))
        } else if state.working > 0 {
            Circle().fill(state.tint)
                .frame(width: d * 0.6, height: d * 0.6)
                .overlay(Circle().stroke(.black, lineWidth: 1.5))
        }
    }
}

private struct Counts: View {
    let state: AgentsActivityAttributes.ContentState
    var compact = false

    var body: some View {
        Group {
            if compact {
                HStack(spacing: 6) { lines }
            } else {
                VStack(alignment: .trailing, spacing: 2) { lines }
            }
        }
        .font(.caption.weight(.medium).monospacedDigit())
    }

    @ViewBuilder
    private var lines: some View {
        if state.blocked > 0 {
            Text("\(state.blocked) waiting").foregroundStyle(Color.waiting)
        }
        if state.working > 0 {
            Text("\(state.working) working").foregroundStyle(.secondary)
        }
    }
}

extension AgentsActivityAttributes.ContentState.Agent {
    var symbol: String {
        switch status {
        case "blocked": "hand.raised.fill"
        case "working": "rays"
        default: "checkmark.circle.fill"
        }
    }

    var tint: Color {
        switch status {
        case "blocked": .waiting
        case "working": .primary
        default: .settled
        }
    }

    var headline: String {
        if !title.isEmpty { return title }
        let who = [workspace, agent].filter { !$0.isEmpty }.joined(separator: " · ")
        return who.isEmpty ? String(localized: "Agents") : who
    }

    /// The line beside a one-line row: the mark already says how it stands.
    var who: String {
        title.isEmpty ? "" : [workspace, agent].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var detail: String {
        let what = switch status {
        case "blocked": String(localized: "Needs your input")
        case "working": String(localized: "Working")
        default: String(localized: "All done")
        }
        let who = [workspace, agent].filter { !$0.isEmpty }.joined(separator: " · ")
        return title.isEmpty || who.isEmpty ? what : "\(what) · \(who)"
    }
}

extension AgentsActivityAttributes.ContentState {
    /// What the lock screen lists; a Mac older than the list gives the one agent.
    var rows: [Agent] {
        if active, let agents, !agents.isEmpty { return agents }
        if !active { return [Agent(title: "", workspace: "", agent: "", status: "done")] }
        return [Agent(title: title, workspace: workspace, agent: agent, status: status)]
    }

    var tint: Color { !active ? .settled : blocked > 0 ? .waiting : .primary }

    var headline: String {
        let who = [workspace, agent].filter { !$0.isEmpty }.joined(separator: " · ")
        return who.isEmpty ? String(localized: "Agents") : who
    }

    var detail: String {
        let what = switch status {
        case "blocked": String(localized: "Needs your input")
        case "working": String(localized: "Working")
        default: String(localized: "All done")
        }
        return title.isEmpty || !active ? what : "\(what) — \(title)"
    }
}

/// The app's quiet status hues (Theme.Personal.amber, the session chip's
/// done green), not the system's saturated orange and green: the
/// activity is part of the same calm palette as the app.
private extension Color {
    static let waiting = Color(red: 0xd2 / 255, green: 0x9b / 255, blue: 0x46 / 255)
    static let settled = Color(red: 0x5a / 255, green: 0xa8 / 255, blue: 0x78 / 255)
}
