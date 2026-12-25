import SwiftUI

// The desktop's ActivitySegment (activity-segment.tsx,
// desktop-native messages_activity.go) on the phone: a run of thinking and
// plain tool calls is one unit. Its header stacks one avatar per phase —
// chronological, never deduped, so the stack is the execution order — next
// to "N tools used"; it opens on a rail, the timeline of every step.
//
// Loud while live: the rail stays open on the whole run and the header
// names what is happening now ("Exploring 3 files"). It only grows while
// the turn runs, then folds into the one header row when the turn ends,
// so the reply is the dominant thing in history.

struct ActivityPhase: Identifiable {
    enum Kind {
        case thinking, exploring, making, running, generic

        var icon: String {
            switch self {
            case .thinking: return "brain"
            case .exploring: return "magnifyingglass"
            case .making: return "pencil"
            case .running: return "terminal"
            case .generic: return "wrench"
            }
        }
    }

    var kind: Kind
    var parts: [Part]
    var id: Int { parts.first?.index ?? 0 }

    private static let exploring: Set<String> = ["Read", "Glob", "Grep", "LS", "ToolSearch", "WebSearch", "WebFetch", "SearchThread", "ReadThread", "TaskList", "TaskGet"]
    private static let making: Set<String> = ["Edit", "Write", "MultiEdit", "NotebookEdit"]
    private static let running: Set<String> = ["Bash", "BashOutput", "KillShell", "run_script"]

    static func kind(of p: Part) -> Kind {
        if p.kind == .reasoning { return .thinking }
        let name = p.toolName ?? ""
        if exploring.contains(name) { return .exploring }
        if making.contains(name) { return .making }
        if running.contains(name) { return .running }
        return .generic
    }

    /// Consecutive same-kind activity merges; a kind switch opens a new phase.
    static func build(_ parts: [Part]) -> [ActivityPhase] {
        var out: [ActivityPhase] = []
        for p in parts {
            let k = kind(of: p)
            if let last = out.last, last.kind == k {
                out[out.count - 1].parts.append(p)
            } else {
                out.append(ActivityPhase(kind: k, parts: [p]))
            }
        }
        return out
    }

    /// The counting rule: a thinking phase is one unit, every tool call one.
    static func units(_ phases: [ActivityPhase]) -> Int {
        phases.reduce(0) { $0 + ($1.kind == .thinking ? 1 : $1.parts.count) }
    }

    var settled: Bool {
        !parts.isEmpty && parts.allSatisfy { p in
            if p.kind == .reasoning { return p.state != "streaming" }
            return ["output-available", "output-error", "output-denied"].contains(p.state ?? "")
        }
    }

    /// Seconds spent in this thinking phase, from the server's per-part stamps.
    var thinkingSeconds: Double? {
        let stamped = parts.compactMap(\.reasoningDuration)
        return stamped.isEmpty ? nil : stamped.reduce(0, +)
    }

    private static let toolNameSepRe = try! NSRegularExpression(pattern: "[_-]+")

    /// Present progressive while live, past tense in history.
    func label(live: Bool, seconds: Double?) -> (verb: String, rest: String) {
        let n = parts.count
        switch kind {
        case .thinking:
            if live { return (String(localized: "Thinking"), "") }
            if let s = seconds, s > 0 { return (String(localized: "Thought"), String(localized: "for \(ReasoningRow.format(s))")) }
            return (String(localized: "Thought"), "")
        case .exploring:
            let reads = parts.filter { $0.toolName == "Read" }.count
            let rest = reads == n
                ? (n == 1 ? String(localized: "1 file") : String(localized: "\(n) files"))
                : (n == 1 ? String(localized: "1 place") : String(localized: "\(n) places"))
            return (live ? String(localized: "Exploring") : String(localized: "Explored"), rest)
        case .making:
            let creates = parts.filter { $0.toolName == "Write" }.count
            let edits = n - creates
            var pieces: [String] = []
            if creates > 0 { pieces.append(creates == 1 ? String(localized: "1 create") : String(localized: "\(creates) creates")) }
            if edits > 0 { pieces.append(edits == 1 ? String(localized: "1 edit") : String(localized: "\(edits) edits")) }
            return (live ? String(localized: "Making") : String(localized: "Made"), pieces.joined(separator: String(localized: ", ")))
        case .running:
            return (live ? String(localized: "Running") : String(localized: "Ran"), n == 1 ? String(localized: "1 command") : String(localized: "\(n) commands"))
        case .generic:
            let names = Set(parts.compactMap(\.toolName))
            if names.count == 1, let name = names.first {
                let nm = Self.toolNameSepRe.stringByReplacingMatches(in: name, range: NSRange(name.startIndex..., in: name), withTemplate: " ")
                return (live ? String(localized: "Using") : String(localized: "Used"), n == 1 ? nm : "\(nm) ×\(n)")
            }
            return (live ? String(localized: "Working") : String(localized: "Worked"), n == 1 ? String(localized: "1 step") : String(localized: "\(n) steps"))
        }
    }
}

struct ActivitySegment: View {
    let parts: [Part]
    /// This segment is the edge of the reply still being written.
    let live: Bool
    /// The message is still streaming: the rail stays laid out until the
    /// turn ends, so the fold lands under a reply already being read.
    let holdOpen: Bool
    /// The message-level thinking time, for a lone thinking phase whose
    /// parts predate the per-part stamps.
    let messageDuration: Double?
    /// The reader's fold, nil until one is made. The turn keeps it, so its
    /// fold-all button can set every segment's (TurnFold).
    @Binding var userOpen: Bool?
    /// The turn's fold-all / open-all button, on its first segment's header.
    var turnFold: TurnFold.Control? = nil
    /// A bot's message in a room: its thinking stays folded until tapped,
    /// even while it streams. A relay where each bot thinks in turn laid
    /// every bot's thinking out one after another (yetone, room "all").
    var foldedWhileLive: Bool = false

    @State private var selected: Part?
    @Environment(WorkspaceModel.self) private var workspace: WorkspaceModel?
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.holdSettledActivity) private var holdSettled

    private static let maxAvatars = 8
    /// The avatars' centre, where the rail's line runs.
    private static let railX: CGFloat = 12

    private var phases: [ActivityPhase] { ActivityPhase.build(parts) }

    private var waitsOnApproval: Bool { parts.contains { $0.state == "approval-requested" } }

    private var railOpen: Bool {
        if waitsOnApproval { return true }
        // A tap folds it even live: a long run's thinking must not fill
        // the screen with no way to close it (X feedback).
        if let userOpen { return userOpen }
        // Settings → Chat "Auto-collapse reasoning" keeps the running turn's
        // activity folded until it is opened, tools and all, as on desktop
        // (messages_activity.go): gated on thinking alone, the first tool
        // call laid the whole thinking out until the turn ended (Discord:
        // Freedom, #869).
        if live || holdOpen, foldedWhileLive || app?.settings.autoCollapseReasoning == true { return false }
        return live || (holdOpen && holdSettled) || DevFlags.expandAll
    }

    private func seconds(_ phase: ActivityPhase, in phases: [ActivityPhase]) -> Double? {
        if let s = phase.thinkingSeconds { return s }
        // The message's figure is only safe to attribute to a lone thinking phase.
        return phases.filter { $0.kind == .thinking }.count == 1 ? messageDuration : nil
    }

    var body: some View {
        let phases = phases
        VStack(alignment: .leading, spacing: 0) {
            header(phases)
                .zIndex(1)
            if railOpen {
                rail(phases)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(item: $selected) { p in
            if SubagentCall.isSubagent(p), let threadId = p.threadIdHint ?? thread?.threadId {
                SubagentSheet(part: p, threadId: threadId)
            } else {
                ToolDetailSheet(part: p)
            }
        }
    }

    // MARK: Header

    @ViewBuilder
    private func header(_ phases: [ActivityPhase]) -> some View {
        let allThinking = !phases.isEmpty && phases.allSatisfy { $0.kind == .thinking }
        HStack(spacing: 0) {
            Button {
                Haptics.selection()
                withAnimation(.snappy(duration: 0.22)) { userOpen = !railOpen }
            } label: {
                HStack(spacing: 10) {
                    // The stack keeps its width; a narrow column squeezes the
                    // label (which truncates), never the "+N" chip into a column.
                    avatars(phases)
                        .fixedSize()
                    if live, let last = phases.last {
                        let l = last.label(live: last.kind == .thinking || !last.settled, seconds: seconds(last, in: phases))
                        labelText(l.verb, l.rest)
                            .shimmer(active: true)
                    } else if allThinking, let first = phases.first {
                        let l = first.label(live: false, seconds: seconds(first, in: phases))
                        labelText(l.verb, l.rest)
                    } else {
                        let ai = ToolGroupSummaryStore.shared.summary(for: ToolGroupSummaries.binyKey(for: parts))
                        let n = ActivityPhase.units(phases)
                        labelText(ai ?? (n == 1 ? String(localized: "1 tool used") : String(localized: "\(n) tools used")), "")
                    }
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(railOpen ? 180 : 0))
                    Spacer(minLength: 0)
                }
                .frame(height: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(railOpen ? "Collapse activity" : "Expand activity")
            if let turnFold {
                TurnFoldButton(control: turnFold)
                    .padding(.trailing, -8)
            }
        }
    }

    private func labelText(_ verb: String, _ rest: String, emphasis: Double = 1) -> some View {
        HStack(spacing: 4) {
            Text(verb).fontWeight(.medium).foregroundStyle(Theme.Text.primary.opacity(emphasis)).layoutPriority(1)
            if !rest.isEmpty { Text(rest).foregroundStyle(Theme.Text.secondary) }
        }
        .font(.subheadline)
        .lineLimit(1)
    }

    /// One avatar per phase, overlapping; a long run keeps the newest few
    /// and folds the rest into a "+N" chip, so the header stays one line.
    private func avatars(_ phases: [ActivityPhase]) -> some View {
        let hidden = max(0, phases.count - Self.maxAvatars)
        let shown = Array(phases.suffix(phases.count - hidden))
        let stacked = phases.count > 1
        return HStack(spacing: stacked ? -7 : 0) {
            if hidden > 0 {
                Text("+\(hidden)")
                    .font(.system(size: 10, weight: .semibold).monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.leading, 7)
                    // The next avatar overlaps the chip by 7; keep the number clear of it.
                    .padding(.trailing, 14)
                    .frame(height: 24)
                    .background(Capsule().fill(Theme.Personal.chip))
                    .overlay(Capsule().strokeBorder(Theme.Personal.hairline, lineWidth: 1))
                    .background(Capsule().fill(Theme.Personal.page).padding(-2))
            }
            ForEach(Array(shown.enumerated()), id: \.element.id) { i, phase in
                let alive = live && i == shown.count - 1
                Image(systemName: phase.kind.icon)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(alive ? Theme.Text.primary : Theme.Text.secondary)
                    .frame(width: 24, height: 24)
                    .background(Circle().fill(alive ? Theme.Personal.mascotDisc : Theme.Personal.chip))
                    .overlay(Circle().strokeBorder(alive ? Theme.Text.secondary.opacity(0.6) : Theme.Personal.hairline, lineWidth: 1))
                    // The ring, in the page's colour, that cuts each avatar out of the one beneath it.
                    .background(Circle().fill(Theme.Personal.page).padding(stacked ? -2 : 0))
            }
        }
        .accessibilityHidden(true)
    }

    // MARK: Rail

    /// Every phase in execution order on one line down from the avatars.
    /// Tool rows speak for themselves; only thinking keeps a caption.
    private func rail(_ phases: [ActivityPhase]) -> some View {
        let allThinking = !phases.isEmpty && phases.allSatisfy { $0.kind == .thinking }
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(phases.enumerated()), id: \.element.id) { i, phase in
                if phase.kind == .thinking {
                    let liveEdge = live && i == phases.count - 1
                    VStack(alignment: .leading, spacing: 4) {
                        if !allThinking && !liveEdge {
                            let l = phase.label(live: false, seconds: seconds(phase, in: phases))
                            labelText(l.verb, l.rest, emphasis: 0.85)
                        }
                        let text = ReasoningRow.joined(phase.parts.map(\.text))
                        if !text.isEmpty {
                            // Flows in at an even pace (Reveal): the model
                            // sends thinking in bursts of a few characters at
                            // uneven gaps, and each burst popped in whole.
                            // The same view before and after the edge moves
                            // on, so what is still pending flows in too.
                            Reveal(text: text, streaming: liveEdge && phase.parts.contains { $0.state == "streaming" }, fromStart: false) { shown, _, tail in
                                Text(shown)
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.Text.secondary)
                                    .modifier(StreamTail(tail: tail))
                                    .textSelection(.enabled)
                            }
                        }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(phase.parts) { p in
                            Button { open(p) } label: { ActivityToolRow(part: p) }
                                .buttonStyle(.pressableRow)
                        }
                    }
                }
            }
        }
        .padding(.leading, Self.railX + 16)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(Theme.Personal.hairline)
                .frame(width: 1)
                .padding(.leading, Self.railX - 0.5)
        }
    }

    /// A finished Write/Edit whose file the panel knows about opens its
    /// diff there instead of the raw tool sheet.
    private func open(_ p: Part) {
        Haptics.selection()
        if ["Write", "Edit", "MultiEdit"].contains(p.toolName ?? ""), p.state == "output-available",
           let path = p.input["file_path"]?.string ?? p.input["path"]?.string,
           let workspace, workspace.hasWrites(for: path) {
            workspace.openRequest = .changes(path)
        } else {
            selected = p
        }
    }
}

/// One terse rail row per tool call (the desktop's rowForToolPart): a
/// verb, what it acted on, and for edits the diffstat. A dot while it
/// runs, a mark when it failed or waits on the user's OK.
struct ActivityToolRow: View {
    let part: Part
    /// Visual effects off (or Reduce Motion): the dot holds still.
    @PlainEffects private var plain

    private var failed: Bool { part.state == "output-error" || part.state == "output-denied" }
    private var running: Bool { part.state == nil || part.state == "input-streaming" || part.state == "input-available" }

    var body: some View {
        let label = ToolRowLabel.from(part)
        HStack(spacing: 6) {
            if part.state == "approval-requested" {
                Image(systemName: "hand.raised.fill").font(.caption2).foregroundStyle(Theme.Status.waiting)
            } else if failed {
                Image(systemName: "xmark.circle").font(.caption2).foregroundStyle(Theme.Text.destructive)
            } else if running {
                // Core Animation (BreathingDot), not a repeatForever: that
                // re-rendered the row every frame for as long as a tool ran.
                BreathingDot(color: Theme.Status.waiting.opacity(0.8), size: 6, breathing: !plain)
            }
            // Nothing has happened yet while it waits: not "Wrote".
            Text(part.state == "approval-requested" ? String(localized: "Waiting to run") : label.verb)
                .fontWeight(.medium)
                .foregroundStyle(failed ? Theme.Text.destructive : Theme.Text.primary.opacity(0.85))
                .lineLimit(1)
                .layoutPriority(1)
            if !label.object.isEmpty {
                Text(label.object)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .truncationMode(label.mono ? .middle : .tail)
            }
            if label.plus != nil || label.minus != nil {
                HStack(spacing: 4) {
                    if let p = label.plus, p > 0 { Text("+\(p)").foregroundStyle(Theme.accent) }
                    if let m = label.minus, m > 0 { Text("-\(m)").foregroundStyle(Theme.Text.destructive) }
                }
                .font(.caption.monospacedDigit())
                .layoutPriority(1)
            }
            Spacer(minLength: 0)
        }
        .font(.subheadline)
        .padding(.vertical, 5)
        .contentShape(Rectangle())
    }
}

extension EnvironmentValues {
    /// Whether a streaming message keeps its settled activity laid out
    /// until the turn ends. A subagent's page turns it off: its transcript
    /// is one long message, so every step it took stayed open while it
    /// ran — a wall of thinking with the newest step at the bottom
    /// (Discord: tangcuyu).
    @Entry var holdSettledActivity: Bool = true
}
