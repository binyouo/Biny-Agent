import SwiftUI

/// The pull request an agent's folder is on, as `#N` on its row: green when
/// the checks passed, red when they failed, amber while they run, purple once
/// merged, grey for a draft or a closed one. Only the number carries the
/// colour; the capsule under it is the same quiet grey on every row — four
/// tinted capsules in one list read as confetti (Discord: Alex).
struct PRBadge: View {
    let pr: HerdrPR

    var body: some View {
        Text(verbatim: "#\(pr.number)")
            .font(.caption2.monospacedDigit().weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Color.primary.opacity(0.06), in: Capsule())
            .accessibilityLabel(Text(label))
    }

    var tint: Color { Self.tint(pr) }

    static func tint(_ pr: HerdrPR) -> Color {
        switch pr.state {
        // Merged is done with: a quiet lavender, not the system purple,
        // which glared next to the titles in a list full of them.
        case .merged: return merged
        case .closed: return .gray
        case .open:
            if pr.draft { return .gray }
            switch pr.checks {
            case .failure: return Theme.Status.failed
            case .pending: return Theme.Status.waiting
            case .success, nil: return Theme.Status.done
            }
        }
    }

    static let merged = Theme.Status.merged

    private var label: String {
        switch pr.state {
        case .merged: return String(localized: "Pull request \(pr.number), merged")
        case .closed: return String(localized: "Pull request \(pr.number), closed")
        case .open:
            if pr.draft { return String(localized: "Pull request \(pr.number), draft") }
            switch pr.checks {
            case .failure: return String(localized: "Pull request \(pr.number), checks failing")
            case .pending: return String(localized: "Pull request \(pr.number), checks running")
            case .success, nil: return String(localized: "Pull request \(pr.number)")
            }
        }
    }
}

/// Whether a chat's work is in origin's default branch, beside its title:
/// an amber branch while its folder holds uncommitted changes or commits
/// the default branch lacks, a faint merge once it is all in. So a chat
/// whose changes were never merged, and so never released, doesn't slip by.
struct LandedMark: View {
    let landed: HerdrLanded

    var body: some View {
        let out = landed.state != .landed
        Image(systemName: out ? "arrow.triangle.branch" : "arrow.triangle.merge")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(out ? Theme.Status.waiting : PRBadge.merged.opacity(0.6))
            .accessibilityLabel(Text(Self.summary(landed)))
    }

    /// What it means, in words: the mark's label, and the row's menu.
    static func summary(_ l: HerdrLanded) -> String {
        let base = l.base.isEmpty ? "origin" : l.base
        switch l.state {
        case .dirty: return String(localized: "Uncommitted changes in \(l.changes) files, not in \(base) yet")
        case .ahead: return String(localized: "Not merged into \(base): \(l.ahead) commits ahead")
        case .landed: return String(localized: "Merged into \(base)")
        }
    }
}

/// A PR and the pane whose folder is on it: what the actions act on.
struct PRTarget: Identifiable {
    var pr: HerdrPR
    var pane: HerdrPane
    /// The computer the pane is on, when not the page's own.
    var agents: AgentsModel? = nil
    var id: String { "\(pane.id)#\(pr.number)" }
}

/// Open, Fix CI and Merge, for a row's context menu; a pane's More menu
/// takes the rows themselves.
struct PRMenuItems: View {
    let target: PRTarget
    let agents: AgentsModel
    @Binding var merging: PRTarget?
    @Environment(\.openURL) private var openURL

    var body: some View {
        MenuRows(items: Self.rows(target, agents: agents, merge: { merging = target }, open: { openURL($0) }))
    }

    static func rows(_ target: PRTarget, agents: AgentsModel,
                     merge: @escaping () -> Void, open: @escaping (URL) -> Void) -> [AttachMenuItem] {
        let pr = target.pr
        var rows = [AttachMenuItem(title: String(localized: "Open Pull Request #\(pr.number)"), image: "arrow.triangle.pull",
                                   subtitle: pr.title, startsGroup: true) { open(pr.url) }]
        if pr.failing, target.pane.agent != nil {
            rows.append(AttachMenuItem(title: String(localized: "Fix CI"), image: "wrench.and.screwdriver") {
                Haptics.selection()
                Task {
                    do {
                        try await agents.fixCI(pr, pane: target.pane)
                        Haptics.notify(.success)
                    } catch {
                        Haptics.notify(.error)
                    }
                }
            })
        }
        if pr.canMerge {
            rows.append(AttachMenuItem(title: String(localized: "Merge Pull Request…"), image: "arrow.triangle.merge", action: merge))
        }
        return rows
    }
}

/// Asks before a merge, then runs it on the computer and says if it failed.
struct PRMergeDialog: ViewModifier {
    let agents: AgentsModel?
    @Binding var merging: PRTarget?
    @State private var failure: String?

    func body(content: Content) -> some View {
        content
            .confirmationDialog(
                "Merge pull request #\(merging?.pr.number ?? 0)?",
                isPresented: Binding { merging != nil } set: { if !$0 { merging = nil } },
                titleVisibility: .visible,
                presenting: merging
            ) { target in
                Button("Merge") {
                    Task {
                        do {
                            try await (target.agents ?? agents)?.mergePR(target.pr, pane: target.pane)
                            Haptics.notify(.success)
                        } catch {
                            Haptics.notify(.error)
                            failure = error.localizedDescription
                        }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { target in
                Text(verbatim: "\(target.pr.title)\n\(target.pr.branch) → \(target.pr.base)")
            }
            .alert("Couldn't merge", isPresented: Binding { failure != nil } set: { if !$0 { failure = nil } }) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
    }
}
