// A herdr chat's goal (`/goal`: keep going until a condition holds) and
// loop (`/loop`: run a prompt again and again), as the chat's agent keeps
// them (GET /api/herdr/ongoing). The chip under the chat's title, the sheet
// it opens, the editor that sets one, and the mark on the chat's row.
// Biny keeps no state of its own: every action is the agent's own command,
// sent to the pane as if typed, and the chip follows what the agent wrote.

import SwiftUI
import UIKit

// MARK: - Model

/// One check of a Claude Code goal: whether it was met and why not.
struct HerdrGoalCheck: Hashable, Sendable {
    var at: Date
    var met: Bool
    var reason: String

    init?(_ j: JSONValue?, skew: TimeInterval) {
        guard let j, let at = j["at"]?.double else { return nil }
        self.at = HerdrOngoing.date(at, skew)
        met = j["met"]?.bool ?? false
        reason = j["reason"]?.string ?? ""
    }
}

struct HerdrGoal: Hashable, Sendable {
    /// Claude Code: active, met, failed. Codex: active, paused, blocked,
    /// usage_limited, budget_limited, complete.
    enum Status: String, Sendable {
        case active, met, failed, paused, blocked, complete
        case usageLimited = "usage_limited"
        case budgetLimited = "budget_limited"
    }

    var objective: String
    var status: Status
    var since: Date
    var at: Date
    var checks: Int
    var last: HerdrGoalCheck?
    var earlier: [HerdrGoalCheck]
    /// Codex: its token budget and what it has spent of it.
    var tokenBudget: Int?
    var tokensUsed: Int?
    var timeUsed: Int?

    init?(_ j: JSONValue?, skew: TimeInterval) {
        guard let j, let objective = j["objective"]?.string else { return nil }
        self.objective = objective
        // A status a newer agent adds reads as at work.
        status = j["status"]?.string.flatMap(Status.init(rawValue:)) ?? .active
        let since = j["since"]?.double.map { HerdrOngoing.date($0, skew) } ?? .now
        self.since = since
        at = j["at"]?.double.map { HerdrOngoing.date($0, skew) } ?? since
        checks = j["checks"]?.int ?? 0
        last = HerdrGoalCheck(j["last"], skew: skew)
        earlier = (j["earlier"]?.array ?? []).compactMap { HerdrGoalCheck($0, skew: skew) }
        tokenBudget = j["tokenBudget"]?.int
        tokensUsed = j["tokensUsed"]?.int
        timeUsed = j["timeUsedSeconds"]?.int
    }

    /// Met, failed or complete: shown until the next prompt, then gone.
    var isOver: Bool { status == .met || status == .failed || status == .complete }
    /// Waiting on the person: paused, blocked, or out of budget or usage.
    var isHeld: Bool { [.paused, .blocked, .usageLimited, .budgetLimited].contains(status) }
    var isActive: Bool { status == .active }
    /// Codex keeps a budget and a clock; Claude Code keeps checks.
    var isCodex: Bool { tokenBudget != nil || tokensUsed != nil || timeUsed != nil || [.paused, .blocked, .usageLimited, .budgetLimited, .complete].contains(status) }
}

struct HerdrLoop: Hashable, Sendable {
    var prompt: String
    /// A /loop's wakeup: the seconds it last waited; nil for a cron job.
    var every: Int?
    var cron: String?
    var next: Date?
    var runs: Int
    var since: Date
    var last: Date?

    init?(_ j: JSONValue?, skew: TimeInterval) {
        guard let j, j.object != nil else { return nil }
        prompt = j["prompt"]?.string ?? ""
        every = j["every"]?.int
        cron = j["cron"]?.string
        next = j["next"]?.double.map { HerdrOngoing.date($0, skew) }
        runs = j["runs"]?.int ?? 0
        since = j["since"]?.double.map { HerdrOngoing.date($0, skew) } ?? .now
        last = j["last"]?.double.map { HerdrOngoing.date($0, skew) }
    }
}

/// What a chat keeps going on: its goal, its loop, or both.
struct HerdrOngoing: Hashable, Sendable {
    var goal: HerdrGoal?
    var loop: HerdrLoop?

    /// `skew`: how far the computer's clock runs ahead of the phone's, in
    /// seconds; its times are moved onto the phone's clock.
    init?(_ j: JSONValue, skew: TimeInterval = 0) {
        goal = HerdrGoal(j["goal"], skew: skew)
        loop = HerdrLoop(j["loop"], skew: skew)
        if goal == nil && loop == nil { return nil }
    }

    static func date(_ ms: Double, _ skew: TimeInterval) -> Date {
        Date(timeIntervalSince1970: ms / 1000 - skew)
    }

    /// The row's goal mark: a held goal (amber ⏸) or one at work (◎); a goal
    /// met or failed puts nothing on the row.
    var rowGoal: HerdrGoal? {
        guard let goal, goal.isActive || goal.isHeld else { return nil }
        return goal
    }
}

/// The commands the editor and the sheet send, exactly as the agent takes them.
enum GoalCommand {
    /// The agents whose goal and loop Biny can set: Claude Code (both) and Codex (a goal).
    static func supports(_ agent: String?) -> Bool { agent == "claude" || agent == "codex" }
    static func loops(_ agent: String?) -> Bool { agent == "claude" }
    /// Codex pauses and resumes a goal; Claude Code can't.
    static func pauses(_ agent: String?) -> Bool { agent == "codex" }

    static func goal(_ condition: String) -> String { "/goal \(condition.trimmingCharacters(in: .whitespacesAndNewlines))" }
    static let clearGoal = "/goal clear"
    static let pauseGoal = "/goal pause"
    static let resumeGoal = "/goal resume"

    static func loop(_ prompt: String, pace: LoopPace) -> String {
        let p = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let arg = pace.argument else { return "/loop \(p)" }
        return "/loop \(arg) \(p)"
    }

    /// Claude Code has no command for it: the agent is asked in words, and
    /// stops its wakeups and deletes its cron jobs itself.
    static let stopLoop = "Stop the loop: don't schedule another wakeup, and delete the cron jobs you created for it."
}

enum LoopPace: String, CaseIterable, Identifiable, Sendable {
    case m10, m30, h1, selfPaced
    var id: String { rawValue }
    /// The interval /loop takes; nil lets the agent pace itself.
    var argument: String? {
        switch self {
        case .m10: "10m"
        case .m30: "30m"
        case .h1: "1h"
        case .selfPaced: nil
        }
    }
    var title: String { argument ?? String(localized: "Self-paced") }
}

/// What the editor is set to: a goal or a loop, and its words.
struct GoalDraft: Equatable, Sendable {
    enum Kind: Hashable, Sendable { case goal, loop }
    var kind: Kind = .goal
    var text = ""
    var pace: LoopPace = .m30

    var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var command: String { kind == .goal ? GoalCommand.goal(text) : GoalCommand.loop(text, pace: pace) }
}

/// Words for the chip, the sheet and the row.
enum GoalText {
    /// "32m", "1h 12m", "2d 3h": how long, to the minute.
    static func span(_ seconds: TimeInterval) -> String {
        let s = max(60, seconds.rounded())
        let units: Set<Duration.UnitsFormatStyle.Unit> = s >= 86_400 ? [.days, .hours] : [.hours, .minutes]
        return Duration.seconds(Int64(s)).formatted(.units(allowed: units, width: .narrow, maximumUnitCount: 2))
    }

    /// A loop's interval: "30m", "1h", "90s".
    static func interval(_ seconds: Int) -> String {
        Duration.seconds(Int64(max(1, seconds))).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, maximumUnitCount: 2))
    }

    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    /// The chip's and the sheet's word for a goal that isn't at work.
    static func held(_ status: HerdrGoal.Status) -> String {
        switch status {
        case .paused: String(localized: "Paused")
        case .blocked: String(localized: "Blocked")
        case .usageLimited: String(localized: "Usage limit")
        case .budgetLimited: String(localized: "Budget used up")
        default: ""
        }
    }

    static func checks(_ n: Int) -> String {
        n == 1 ? String(localized: "1 check") : String(localized: "\(n) checks")
    }

    /// "182K of 500K tokens".
    static func tokens(_ used: Int, of budget: Int?) -> String {
        let u = used.formatted(.number.notation(.compactName))
        guard let budget else { return String(localized: "\(u) tokens") }
        return String(localized: "\(u) of \(budget.formatted(.number.notation(.compactName))) tokens")
    }

    /// How often a loop runs: "Every 30m", a cron line, or self-paced.
    static func pace(_ loop: HerdrLoop) -> String {
        if let every = loop.every { return String(localized: "Every \(interval(every))") }
        if let cron = loop.cron, !cron.isEmpty { return cron }
        return String(localized: "Self-paced")
    }
}

/// The amber of a goal that waits on the person: the one colour the chip has.
enum GoalTint {
    static let amber = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.84, green: 0.64, blue: 0.35, alpha: 1)
            : UIColor(red: 0.69, green: 0.48, blue: 0.16, alpha: 1)
    })
}

enum GoalGlyph {
    static let goal = "scope"
    static let loop = "arrow.triangle.2.circlepath"
    static let held = "pause.fill"
}

// MARK: - Chip

/// Under the chat's title while it has a goal or a loop: `◎ Goal · 32m`,
/// `◎ Goal met`, an amber `⏸ Paused`, `↻ 14:40`; both in one chip, a
/// hairline between. A tap opens the sheet.
struct GoalChip: View {
    let ongoing: HerdrOngoing
    let open: () -> Void
    @PlainEffects private var plain

    var body: some View {
        // The minutes tick over; no second-by-second count.
        TimelineView(.everyMinute) { context in
            Button(action: open) {
                HStack(spacing: 8) {
                    if let goal = ongoing.goal { goalPart(goal, now: context.date) }
                    if ongoing.goal != nil, ongoing.loop != nil {
                        Rectangle().fill(Theme.Surface.separator).frame(width: 1, height: 12)
                    }
                    if let loop = ongoing.loop { loopPart(loop, now: context.date) }
                }
                .font(.caption.weight(.medium))
                .lineLimit(1)
                .padding(.horizontal, 11)
                .frame(height: 28)
                .floatingChrome(Capsule(), interactive: false)
                .contentShape(Capsule())
            }
            .buttonStyle(.pressable)
            .accessibilityElement(children: .combine)
            .accessibilityHint(Text("Shows the goal and the loop"))
            .accessibilityIdentifier("agentGoalChip")
        }
    }

    @ViewBuilder
    private func goalPart(_ goal: HerdrGoal, now: Date) -> some View {
        if goal.isHeld {
            HStack(spacing: 4) {
                Image(systemName: GoalGlyph.held).imageScale(.small)
                Text(GoalText.held(goal.status))
            }
            .foregroundStyle(GoalTint.amber)
        } else {
            HStack(spacing: 5) {
                Image(systemName: GoalGlyph.goal).imageScale(.small)
                switch goal.status {
                case .met, .complete: Text("Goal met")
                case .failed: Text("Goal failed")
                default:
                    Text("Goal")
                    BreathingDot(color: Theme.Text.primary, size: 5, breathing: !plain, low: 0.35, high: 0.75, period: 1.2)
                        .opacity(plain ? 0.55 : 1)
                    Text(GoalText.span(now.timeIntervalSince(goal.since)))
                        .monospacedDigit()
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            .foregroundStyle(Theme.Text.primary)
        }
    }

    private func loopPart(_ loop: HerdrLoop, now: Date) -> some View {
        HStack(spacing: 4) {
            Image(systemName: GoalGlyph.loop).imageScale(.small).foregroundStyle(Theme.Text.primary)
            Group {
                if let next = loop.next, next > now.addingTimeInterval(-60) {
                    Text(GoalText.time(next)).monospacedDigit()
                } else if let every = loop.every {
                    Text("Every \(GoalText.interval(every))")
                } else {
                    Text("Loop")
                }
            }
            .foregroundStyle(Theme.Text.secondary)
        }
    }
}

/// On the chat's row: ◎ for a goal at work, an amber ⏸ for one held.
struct GoalRowGlyph: View {
    let goal: HerdrGoal

    var body: some View {
        Image(systemName: goal.isHeld ? GoalGlyph.held : GoalGlyph.goal)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(goal.isHeld ? GoalTint.amber : Theme.Text.secondary)
            .accessibilityLabel(goal.isHeld ? Text(GoalText.held(goal.status)) : Text("Goal"))
    }
}

/// On the chat's row, where its time goes: ↻ and when the loop runs next.
struct LoopRowTime: View {
    let loop: HerdrLoop

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: GoalGlyph.loop).imageScale(.small)
            if let next = loop.next { Text(GoalText.time(next)).monospacedDigit() }
        }
        .font(.footnote)
        .foregroundStyle(Theme.Text.secondary)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(loop.next.map { Text("Loop, next at \(GoalText.time($0))") } ?? Text("Loop"))
    }
}

// MARK: - Sheet

/// What the chat's goal sheet opens on: the goal and loop, or the editor.
struct GoalSheetRequest: Identifiable {
    let id = UUID()
    var draft: GoalDraft?
}

/// The chip's sheet: the goal whole (its condition, how long, the last
/// check and the ones before), the loop (its prompt, pace, next run and
/// rounds), and what can be done about each; or the editor that sets one.
struct GoalSheet: View {
    let agents: AgentsModel
    let pane: HerdrPane
    /// Sends a command to the pane's agent, as the composer does.
    let send: (String) -> Void
    @State private var editor: GoalDraft?
    /// The sheet came up on the editor (the composer's menu): Cancel closes it.
    private let startsInEditor: Bool
    @State private var lastExpanded = false
    @State private var earlierShown = false
    @Environment(\.dismiss) private var dismiss

    init(agents: AgentsModel, pane: HerdrPane, draft: GoalDraft? = nil, send: @escaping (String) -> Void) {
        self.agents = agents
        self.pane = pane
        self.send = send
        startsInEditor = draft != nil
        _editor = State(initialValue: draft)
    }

    private var ongoing: HerdrOngoing? { agents.ongoing[pane.id] }
    private var agent: String? { pane.agent }

    var body: some View {
        Group {
            if let draft = editor {
                GoalEditor(draft: draft, agent: agent, agentName: pane.agentName, cancel: {
                    if startsInEditor { dismiss() } else { withAnimation(Motion.snappy) { editor = nil } }
                }, start: { command in
                    finish(command)
                })
                .transition(.opacity)
            } else {
                ScrollView {
                    TimelineView(.everyMinute) { context in
                        VStack(alignment: .leading, spacing: 0) {
                            goalSection(now: context.date)
                            if GoalCommand.loops(agent) || ongoing?.loop != nil {
                                Rectangle().fill(Theme.Surface.separator).frame(height: 1 / 3)
                                loopSection(now: context.date)
                            }
                        }
                    }
                    .padding(.top, 14)
                }
                .scrollBounceBehavior(.basedOnSize)
                .transition(.opacity)
            }
        }
        .animation(Motion.snappy, value: ongoing)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task {
            await agents.loadOngoing(pane: pane.id)
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_HERDR_GOAL_EXPAND"] == "1" { earlierShown = true }
            #endif
        }
    }

    private func finish(_ command: String) {
        Haptics.selection()
        send(command)
        dismiss()
    }

    // MARK: Goal

    @ViewBuilder
    private func goalSection(now: Date) -> some View {
        if let goal = ongoing?.goal {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 7) {
                    Image(systemName: GoalGlyph.goal).imageScale(.small)
                    Text("Goal").fontWeight(.semibold)
                    Spacer(minLength: 8)
                    goalStatus(goal, now: now)
                }
                .font(.subheadline)
                Text(goal.objective)
                    .font(.body)
                    .foregroundStyle(Theme.Text.primary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                goalMeta(goal)
                if let last = goal.last { lastCheck(last, final: goal.isOver) }
                if !goal.earlier.isEmpty { earlierChecks(goal.earlier) }
                HStack(spacing: 8) {
                    GoalButton(title: String(localized: "Edit"), systemImage: "pencil") {
                        withAnimation(Motion.snappy) { editor = GoalDraft(kind: .goal, text: goal.objective) }
                    }
                    if GoalCommand.pauses(agent), !goal.isOver {
                        if goal.isHeld {
                            GoalButton(title: String(localized: "Resume"), systemImage: "play") { finish(GoalCommand.resumeGoal) }
                        } else {
                            GoalButton(title: String(localized: "Pause"), systemImage: "pause") { finish(GoalCommand.pauseGoal) }
                        }
                    }
                    Spacer(minLength: 0)
                    if GoalCommand.supports(agent) {
                        GoalButton(title: String(localized: "Clear goal"), quiet: true) { finish(GoalCommand.clearGoal) }
                    }
                }
                .padding(.top, 2)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
        } else if GoalCommand.supports(agent) {
            emptyRow(String(localized: "Set a goal…"), systemImage: GoalGlyph.goal) {
                withAnimation(Motion.snappy) { editor = GoalDraft(kind: .goal) }
            }
        }
    }

    private func goalStatus(_ goal: HerdrGoal, now: Date) -> some View {
        HStack(spacing: 5) {
            if goal.isHeld {
                Image(systemName: GoalGlyph.held).imageScale(.small)
                Text(GoalText.held(goal.status))
            } else {
                switch goal.status {
                case .met, .complete:
                    Image(systemName: "checkmark").imageScale(.small)
                    Text("Met · took \(GoalText.span(goal.at.timeIntervalSince(goal.since)))")
                case .failed:
                    Image(systemName: "xmark").imageScale(.small)
                    Text("Failed · \(GoalText.time(goal.at))")
                default:
                    Circle().fill(Theme.Text.secondary).frame(width: 5, height: 5)
                    Text("Working · \(GoalText.span(now.timeIntervalSince(goal.since)))")
                }
            }
        }
        .font(.footnote)
        .monospacedDigit()
        .foregroundStyle(goal.isHeld ? GoalTint.amber : Theme.Text.secondary)
        .lineLimit(1)
    }

    /// Claude Code: when it was set and how many checks; Codex: its budget
    /// as a thin meter, and the time it has spent.
    @ViewBuilder
    private func goalMeta(_ goal: HerdrGoal) -> some View {
        if goal.isCodex {
            VStack(alignment: .leading, spacing: 6) {
                if let budget = goal.tokenBudget, budget > 0 {
                    GeometryReader { g in
                        let f = min(1, Double(goal.tokensUsed ?? 0) / Double(budget))
                        ZStack(alignment: .leading) {
                            Capsule().fill(Theme.Surface.separator)
                            Capsule().fill(goal.isHeld ? GoalTint.amber : Theme.Text.secondary).frame(width: g.size.width * f)
                        }
                    }
                    .frame(height: 3)
                }
                Text([goal.tokensUsed.map { GoalText.tokens($0, of: goal.tokenBudget) },
                      goal.timeUsed.map { GoalText.span(TimeInterval($0)) }].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.Text.secondary)
            }
        } else {
            Text(goal.checks > 0 ? String(localized: "Set \(GoalText.time(goal.since)) · \(GoalText.checks(goal.checks))")
                                 : String(localized: "Set \(GoalText.time(goal.since))"))
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Theme.Text.secondary)
        }
    }

    /// The latest check: its reason, often a whole paragraph, to three
    /// lines; a tap shows it all.
    private func lastCheck(_ check: HerdrGoalCheck, final: Bool) -> some View {
        Button {
            withAnimation(Motion.snappy) { lastExpanded.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Image(systemName: check.met ? "checkmark" : "xmark").imageScale(.small)
                    Text(final ? String(localized: "Final check · \(GoalText.time(check.at))")
                               : String(localized: "Last check · \(GoalText.time(check.at))"))
                }
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(Theme.Text.secondary)
                Text(check.reason.isEmpty ? (check.met ? String(localized: "Met") : String(localized: "Not yet")) : check.reason)
                    .font(.subheadline)
                    .foregroundStyle(Theme.Palette.foreground2)
                    .lineLimit(lastExpanded ? nil : 3)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.pressableRow)
        .accessibilityHint(lastExpanded ? Text("Shows less") : Text("Shows the whole reason"))
    }

    /// The checks before it, folded; open, one line each.
    private func earlierChecks(_ checks: [HerdrGoalCheck]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(Motion.snappy) { earlierShown.toggle() }
            } label: {
                HStack(spacing: 4) {
                    Text(checks.count == 1 ? String(localized: "1 earlier check") : String(localized: "\(checks.count) earlier checks"))
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(earlierShown ? 180 : 0))
                }
                .font(.footnote)
                .foregroundStyle(Theme.Text.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            if earlierShown {
                ForEach(Array(checks.enumerated()), id: \.offset) { _, c in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(GoalText.time(c.at))
                            .monospacedDigit()
                            .foregroundStyle(Theme.Text.secondary)
                        Image(systemName: c.met ? "checkmark" : "xmark")
                            .imageScale(.small)
                            .foregroundStyle(Theme.Text.tertiary)
                        Text(c.reason.isEmpty ? (c.met ? String(localized: "Met") : String(localized: "Not yet")) : c.reason)
                            .foregroundStyle(Theme.Palette.foreground2)
                            .lineLimit(1)
                    }
                    .font(.footnote)
                    .transition(.opacity)
                }
            }
        }
    }

    // MARK: Loop

    @ViewBuilder
    private func loopSection(now: Date) -> some View {
        if let loop = ongoing?.loop {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 7) {
                    Image(systemName: GoalGlyph.loop).imageScale(.small)
                    Text("Loop").fontWeight(.semibold)
                    Spacer(minLength: 8)
                    Text(loopPace(loop, now: now))
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
                .font(.subheadline)
                if !loop.prompt.isEmpty {
                    Text(loop.prompt)
                        .font(.system(.subheadline, design: .monospaced))
                        .foregroundStyle(Theme.Text.primary)
                        .textSelection(.enabled)
                        .lineLimit(6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(Theme.Surface.code, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                Text(loop.runs > 0 ? String(localized: "Run \(loop.runs) · since \(GoalText.time(loop.since))")
                                   : String(localized: "Since \(GoalText.time(loop.since))"))
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.Text.secondary)
                if GoalCommand.loops(agent) {
                    HStack(spacing: 8) {
                        if !loop.prompt.isEmpty {
                            // The loop's prompt, sent as one more round; not
                            // while the agent is at work on one.
                            GoalButton(title: String(localized: "Run now"), systemImage: "play") { finish(loop.prompt) }
                                .disabled(pane.agentStatus == .working)
                        }
                        Spacer(minLength: 0)
                        GoalButton(title: String(localized: "Stop loop"), quiet: true) { finish(GoalCommand.stopLoop) }
                    }
                    .padding(.top, 2)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
        } else if GoalCommand.loops(agent) {
            emptyRow(String(localized: "Start a loop…"), systemImage: GoalGlyph.loop) {
                withAnimation(Motion.snappy) { editor = GoalDraft(kind: .loop) }
            }
        }
    }

    private func loopPace(_ loop: HerdrLoop, now: Date) -> String {
        let pace = GoalText.pace(loop)
        guard let next = loop.next, next > now else { return pace }
        let wait = next.timeIntervalSince(now)
        return String(localized: "\(pace) · next in \(wait < 60 ? String(localized: "<1m") : GoalText.span(wait))")
    }

    /// A quiet row where a goal or a loop would be.
    private func emptyRow(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: systemImage).imageScale(.small)
                Text(title)
                Spacer(minLength: 0)
            }
            .font(.subheadline)
            .foregroundStyle(Theme.Text.secondary)
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
    }
}

/// The sheet's buttons: a hairline-edged one, or a quiet word.
private struct GoalButton: View {
    let title: String
    var systemImage: String?
    var quiet = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let systemImage { Image(systemName: systemImage).imageScale(.small) }
                Text(title)
            }
            .font(.subheadline)
            .foregroundStyle(quiet ? Theme.Text.secondary : Theme.Text.primary)
            .padding(.horizontal, quiet ? 6 : 12)
            .frame(height: 32)
            .background {
                if !quiet {
                    RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Theme.Surface.separator)
                }
            }
            .contentShape(Rectangle())
            .opacity(enabled ? 1 : 0.4)
        }
        .buttonStyle(.pressable)
    }
}

// MARK: - Editor

/// Sets a goal or starts a loop: Goal | Loop (Loop for Claude Code only),
/// the words, a loop's pace, and the exact text it sends.
struct GoalEditor: View {
    @State var draft: GoalDraft
    let agent: String?
    let agentName: String
    let cancel: () -> Void
    let start: (String) -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if GoalCommand.loops(agent) {
                Picker("Kind", selection: $draft.kind.animation(Motion.snappy)) {
                    Label("Goal", systemImage: GoalGlyph.goal).tag(GoalDraft.Kind.goal)
                    Label("Loop", systemImage: GoalGlyph.loop).tag(GoalDraft.Kind.loop)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            } else {
                Label("Goal", systemImage: GoalGlyph.goal)
                    .font(.subheadline.weight(.semibold))
            }
            TextField(draft.kind == .goal ? String(localized: "When is it done?") : String(localized: "What to run each time, such as /babysit-prs"),
                      text: $draft.text, axis: .vertical)
                .lineLimit(3...8)
                .font(.body)
                .focused($focused)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.Surface.separator))
                .accessibilityIdentifier("agentGoalField")
            if draft.kind == .loop {
                Picker("Pace", selection: $draft.pace) {
                    ForEach(LoopPace.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .transition(.opacity)
            }
            if !draft.trimmed.isEmpty {
                Text("Sends \(Text(draft.command).font(.system(.caption, design: .monospaced)).foregroundStyle(Theme.Palette.foreground2)) to \(agentName)")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .transition(.opacity)
            }
            HStack {
                Button("Cancel", action: cancel)
                    .foregroundStyle(Theme.Text.secondary)
                Spacer()
                Button {
                    start(draft.command)
                } label: {
                    Text(draft.kind == .goal ? String(localized: "Start goal") : String(localized: "Start loop"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Surface.background)
                        .padding(.horizontal, 16)
                        .frame(height: 36)
                        .background(Theme.Text.primary.opacity(draft.trimmed.isEmpty ? 0.25 : 1), in: Capsule())
                }
                .buttonStyle(.pressable)
                .disabled(draft.trimmed.isEmpty)
                .accessibilityIdentifier("agentGoalStart")
            }
            .padding(.top, 2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .padding(.top, 22)
        .animation(Motion.snappy, value: draft.trimmed.isEmpty)
        .onAppear { focused = true }
    }
}
