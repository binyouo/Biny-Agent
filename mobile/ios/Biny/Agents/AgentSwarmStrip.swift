// The strip over a herdr chat's composer while its pane is in a swarm:
// who is in it (a dot each, the working ones breathing), its name, how many
// work and wait, "Needs you" when something waits on the person, and how
// far it got. A tap opens the swarm sheet (AgentSwarmSheet.swift).

import SwiftUI

/// A member's state: a dot, breathing while it works.
struct SwarmDot: View {
    let state: String
    var size: CGFloat = 6.5
    var phase: Double = 0
    /// Visual effects off (or Reduce Motion): no breathing.
    @PlainEffects private var plain

    var body: some View {
        let color = Swarm.stateColor(state)
        ZStack {
            if state == "working" && !plain {
                HaloPulse(color: color, size: size, phase: phase)
            }
            Circle().fill(color).frame(width: size, height: size)
        }
        .frame(width: size + 6, height: size + 6)
        .accessibilityHidden(true)
    }
}

/// done/workers as a ring.
struct SwarmRing: View {
    let fraction: Double
    var size: CGFloat = 13

    var body: some View {
        ZStack {
            Circle().stroke(Theme.Text.primary.opacity(0.14), lineWidth: 2)
            Circle()
                .trim(from: 0, to: max(0, min(1, fraction)))
                .stroke(Theme.Text.primary, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: size, height: size)
        .animation(Swarm.morph, value: fraction)
    }
}

struct AgentSwarmStrip: View {
    let snap: SwarmSnapshot
    let open: () -> Void

    var body: some View {
        let live = snap.members.filter { !$0.isKilled }
        let workers = snap.workers
        HStack(spacing: 8) {
            HStack(spacing: -1) {
                ForEach(Array(live.prefix(6).enumerated()), id: \.element.name) { i, m in
                    SwarmDot(state: m.state, size: 6, phase: Double(i) * 0.17)
                }
                if live.count > 6 {
                    Text("+\(live.count - 6)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(Theme.Text.secondary)
                        .padding(.leading, 2)
                }
            }
            .fixedSize()
            Text(snap.title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .layoutPriority(1)
            // As much of "2 working · 2 waiting" as fits, never a clipped number.
            ViewThatFits(in: .horizontal) {
                ForEach(Array(summaries.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                        .fixedSize()
                }
                Color.clear.frame(width: 0, height: 0)
            }
            Spacer(minLength: 0)
            if snap.needsYou {
                HStack(spacing: 3) {
                    SwarmDot(state: "blocked", size: 5.5)
                    Text(String(localized: "swarm.needsYou", defaultValue: "Needs you"))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.accent)
                        .lineLimit(1)
                }
                .fixedSize()
                .transition(.opacity.combined(with: .scale(scale: 0.94)))
            }
            if !workers.isEmpty {
                HStack(spacing: 4) {
                    SwarmRing(fraction: Double(snap.doneCount) / Double(workers.count))
                    Text("\(snap.doneCount)/\(workers.count)")
                        .font(.footnote.weight(.medium).monospacedDigit())
                        .foregroundStyle(Theme.Text.secondary)
                        .contentTransition(.numericText())
                }
                .fixedSize()
            }
            Image(systemName: "chevron.up")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Theme.Text.tertiary)
        }
        .padding(.leading, 12)
        .padding(.trailing, 14)
        .frame(height: 38)
        .floatingChrome(Capsule(), interactive: false)
        // The dots animate every frame; inside a Button's label that churn
        // can cancel the press (SubagentPill), so the tap is the strip's own.
        .contentShape(Capsule())
        .onTapGesture {
            Haptics.selection()
            open()
        }
        .animation(Swarm.enter, value: snap.needsYou)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(String(localized: "swarm.open", defaultValue: "Open the swarm"))
        .accessibilityAction { open() }
    }

    /// The summary, longest first: both counts, then the working alone.
    private var summaries: [String] {
        if snap.info.done != nil { return [String(localized: "swarm.done", defaultValue: "Done")] }
        var parts: [String] = []
        let working = snap.count("working"), waiting = snap.count("waiting")
        if working > 0 { parts.append(String(localized: "swarm.nWorking", defaultValue: "\(working) working")) }
        if waiting > 0 { parts.append(String(localized: "swarm.nWaiting", defaultValue: "\(waiting) waiting")) }
        return parts.isEmpty ? [] : [parts.joined(separator: " · "), parts[0]]
    }
}
