// A Claude Code subagent (an Agent/Task tool call) in an agent pane: its own
// transcript, read from the file Claude Code writes beside the session,
// followed while it runs.

import SwiftUI

extension EnvironmentValues {
    /// The herdr pane whose chat is on screen, so a subagent's card can ask for its transcript.
    @Entry var herdrPaneID: String? = nil
    /// When the pane's live replies arrived (AgentChatModel.arrivals).
    @Entry var herdrArrivals: HerdrArrivals? = nil
    /// Opens a subagent's transcript from the pane itself. A sheet hung on
    /// the card came and went with the card: the transcript rebuilds it as
    /// the turn streams, so a tap there often opened nothing.
    @Entry var openHerdrSubagent: ((HerdrToolCall) -> Void)? = nil
    /// Sends text to the pane's agent as the user's message: a widget's
    /// `sendPrompt` (AgentSentWidget).
    @Entry var herdrSendPrompt: ((String) -> Void)? = nil
}

/// When each of a pane's live replies arrived, read by its row as it draws.
/// One object for the pane's life: a new value on every reply drew every
/// reply on screen again.
@MainActor
final class HerdrArrivals {
    var at: [String: Date] = [:]

    /// Whether a reply came in just now, and flows in as it is first drawn.
    func isNew(_ id: String) -> Bool { at[id].map { Date.now.timeIntervalSince($0) < 3 } ?? false }
}

@MainActor
@Observable
final class AgentSubagentModel {
    enum Phase: Equatable {
        case loading
        case ready
        case missing
        /// The Mac's Biny predates subagent transcripts.
        case outdated
        case failed(String)
    }

    let paneID: String
    let toolID: String
    private(set) var items: [HerdrChatItem] = []
    private(set) var phase: Phase = .loading
    private(set) var agentType: String?
    private(set) var finished = false

    init(paneID: String, toolID: String) {
        self.paneID = paneID
        self.toolID = toolID
    }

    /// Reloads the transcript every two seconds until the subagent finishes.
    func run(_ backend: any Backend) async {
        while !Task.isCancelled {
            await load(backend)
            if finished || phase == .missing || phase == .outdated { return }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func load(_ backend: any Backend) async {
        var c = URLComponents()
        c.path = "/api/herdr/subagent"
        c.queryItems = [
            URLQueryItem(name: "pane", value: paneID),
            URLQueryItem(name: "tool", value: toolID),
            URLQueryItem(name: "limit", value: "400"),
        ]
        do {
            let r = try await backend.get(c.string ?? c.path)
            let json = r.json
            if let code = json?["error"]?["code"]?.string {
                // An older Claude Code keeps no file per subagent.
                if items.isEmpty { phase = code == "subagent_not_found" ? .missing : .failed(code) }
                return
            }
            guard let page = HerdrChatPage(json?["page"]) else {
                if items.isEmpty { phase = r.status == 404 ? .outdated : .failed(String(localized: "The computer answered with HTTP \(r.status).")) }
                return
            }
            if page.items != items { items = page.items }
            agentType = json?["agent"]?["type"]?.string
            finished = json?["agent"]?["finished"]?.bool ?? false
            phase = .ready
        } catch {
            // Cancelled, or the link dropped: the next poll tries again.
            if error.isLinkDrop { return }
            if items.isEmpty { phase = .failed(error.localizedDescription) }
        }
    }
}

struct AgentSubagentSheet: View {
    let paneID: String
    let tool: HerdrToolCall
    @AppEnvironment private var app
    @Environment(\.herdrComputer) private var computer
    @Environment(\.dismiss) private var dismiss
    @State private var model: AgentSubagentModel

    init(paneID: String, tool: HerdrToolCall) {
        self.paneID = paneID
        self.tool = tool
        _model = State(initialValue: AgentSubagentModel(paneID: paneID, toolID: tool.id))
    }

    private var running: Bool { !tool.done && !model.finished }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(model.agentType ?? tool.string("subagent_type") ?? String(localized: "Subagent"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .task {
            guard let backend = app.backend(on: computer) else { return }
            await model.run(backend)
        }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .missing, .outdated:
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    Text(model.phase == .outdated
                         ? "Update Biny on your computer to follow the subagent's own steps. Its result is below."
                         : "No transcript was found for this subagent.")
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                    if let result = tool.result, !result.isEmpty { MarkdownText(text: result) }
                }
                .padding(Theme.Spacing.gutter)
            }
        case .failed(let message):
            ContentUnavailableView("Couldn't load the subagent", systemImage: "exclamationmark.triangle", description: Text(message))
        case .ready:
            let groups = AgentChatGroup.grouping(model.items, hiding: BackgroundEvent.superseded(model.items))
            let held = AgentChatGroup.held(model.items, working: running)
            let liveThoughtID: String? = running && model.items.last?.kind == .thinking ? model.items.last?.id : nil
            let subagentSig = "\(paneID)|\(tool.id)|\(groups.count)|\(running)"
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    header
                    // Tool calls and thinking between two messages fold into
                    // one line, as in the pane: drawn one by one, a long
                    // subagent was a wall of cards to scroll through
                    // (Discord: tangcuyu).
                    ForEach(groups) { group in
                        AgentChatGroupView(
                            group: group,
                            held: group.isSteps && held.contains(group.id),
                            liveThought: group.isSteps && liveThoughtID != nil && group.items.last?.id == liveThoughtID
                        ).id(group.id)
                    }
                    if running {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 8)
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, 12)
            }
            // It opens at its tail, where the latest steps and its answer are.
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .task(id: subagentSig) {
                guard let backend = app.backend(on: computer) else { return }
                await ToolGroupSummaryStore.shared.resolveHerdr(
                    backend: backend,
                    paneId: paneID,
                    sessionId: "subagent:\(tool.id)",
                    groups: groups,
                    working: running
                )
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let description = tool.string("description") {
                Text(description).font(.title3.weight(.semibold))
            }
            HStack(spacing: 6) {
                if running {
                    Text("Working")
                } else if tool.isError {
                    Text("Failed")
                } else {
                    Text("Done")
                }
                let calls = model.items.filter { $0.kind == .tool }.count
                if calls > 0 { Text("· \(calls) tool call\(calls == 1 ? "" : "s")") }
            }
            .font(.footnote)
            .foregroundStyle(Theme.Text.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - The subagents at work, over the working bar

extension HerdrToolCall: Identifiable {}

extension HerdrChatItem {
    /// A subagent (an Agent/Task tool call) that hasn't returned yet.
    var isRunningSubagent: Bool {
        guard kind == .tool, let tool, !tool.done else { return false }
        return tool.name == "Agent" || tool.name == "Task"
    }
}

#if DEBUG
extension HerdrChatItem {
    static func devSubagents(_ n: Int) -> [HerdrChatItem] {
        let samples: [(String, String)] = [
            ("Explore", "Find where the working bar is drawn"),
            ("general-purpose", "Reproduce the duplicate screenshot"),
            ("Plan", "Design the subagent tray"),
            ("Explore", "Read the transcript parser"),
            ("general-purpose", "Run the iPad UI tests on mac1"),
        ]
        return (0..<n).compactMap { i in
            let (type, description) = samples[i % samples.count]
            let started = Date.now.addingTimeInterval(-Double(40 + i * 95)).ISO8601Format()
            return HerdrChatItem([
                "id": .string("dev-sub-\(i)"), "kind": "tool", "time": .string(started),
                "tool": ["id": .string("toolu_dev\(i)"), "name": "Agent", "done": false,
                         "input": ["subagent_type": .string(type), "description": .string(description)]],
            ])
        }
    }
}
#endif

/// Soft, with a touch of give: the glass should feel poured, not snapped.
enum SubagentMotion {
    static func morph(_ reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeInOut(duration: 0.2) : .spring(response: 0.32, dampingFraction: 0.86)
    }
}

/// A small glass pill beside the working bar: a little face per subagent
/// at work (up to three) and how many there are. A tap opens the list.
struct SubagentPill: View {
    let count: Int
    @Binding var expanded: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button {
            withAnimation(SubagentMotion.morph(reduceMotion)) { expanded.toggle() }
        } label: {
            HStack(spacing: 4) {
                // The face animates every frame. Inside the glass button's
                // label that churn cancelled the press, so a tap often did
                // nothing; the label holds only its place, and the face is
                // drawn over the button there and lets touches through.
                Color.clear
                    .frame(width: 24, height: 24)
                    .anchorPreference(key: SubagentFaceSlot.self, value: .bounds) { $0 }
                Text("\(count)")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Theme.Text.primary)
                    .contentTransition(.numericText(value: Double(count)))
            }
            // The glass style pads it out to 44 high, 10 and 13 at the ends.
            .padding(.trailing, 1)
            .frame(height: 44 - 2 * GlassButton.capsuleVertical)
        }
        .glassButton(.capsule)
        .overlayPreferenceValue(SubagentFaceSlot.self) { slot in
            GeometryReader { proxy in
                if let slot {
                    let rect = proxy[slot]
                    SubagentFace(side: 24, phase: 0)
                        .position(x: rect.midX, y: rect.midY)
                }
            }
            .allowsHitTesting(false)
        }
        .animation(SubagentMotion.morph(reduceMotion), value: count)
        .sensoryFeedback(.selection, trigger: expanded)
        .accessibilityLabel(count == 1 ? "1 subagent working" : "\(count) subagents working")
        .accessibilityHint(expanded ? "Hides the list" : "Shows each subagent")
    }
}

private struct SubagentFaceSlot: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = value ?? nextValue()
    }
}

/// The subagents at work, in glass over the working bar. A row opens that
/// subagent's own transcript, followed while it runs.
struct SubagentList: View {
    /// The subagent tool calls still running, oldest first.
    let subagents: [HerdrChatItem]
    let open: (HerdrToolCall) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let morph = SubagentMotion.morph(reduceMotion)
        let rows = VStack(spacing: 2) {
            ForEach(Array(subagents.enumerated()), id: \.element.id) { index, item in
                if let tool = item.tool {
                    SubagentRow(tool: tool, started: item.time, index: index) { open(tool) }
                        .transition(.asymmetric(
                            insertion: .opacity
                                .combined(with: .offset(y: 8))
                                .combined(with: .scale(scale: 0.97, anchor: .bottom))
                                .animation(morph.delay(0.05 + 0.035 * Double(min(index, 6)))),
                            removal: .opacity.combined(with: .scale(scale: 0.97)).animation(.easeOut(duration: 0.18))
                        ))
                }
            }
        }
        .padding(6)

        Group {
            // A long list scrolls inside the glass rather than filling the screen.
            if subagents.count > 4 {
                ScrollView { rows }
                    .frame(maxHeight: 4 * 56 + 12)
                    .scrollIndicators(.hidden)
                    .noScrollEdges()
            } else {
                rows
            }
        }
        .floatingChrome(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .animation(morph, value: subagents.map(\.id))
    }
}

/// One subagent at work: what it was asked, its kind, how long it has run.
private struct SubagentRow: View {
    let tool: HerdrToolCall
    let started: Date?
    let index: Int
    let action: () -> Void

    var body: some View {
        // The face bobs, the kind shimmers and the clock ticks, every frame.
        // Inside a Button's label that churn cancelled the press, so a tap
        // often did nothing and people tapped again and again. The button
        // is a still shape behind the row; the live content is drawn on
        // top and lets touches through to it.
        HStack(spacing: 10) {
            SubagentFace(side: 34, phase: Double(index) * 0.9)
                .frame(width: 38, height: 38)
            VStack(alignment: .leading, spacing: 1) {
                Text(tool.string("description") ?? tool.summary ?? String(localized: "Subagent"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(tool.string("subagent_type") ?? "general-purpose")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                // Still: a sweep on every row was noise; the clock says it runs.
            }
            if let started, started < .now + 60 {
                Text(timerInterval: started...Date.distantFuture, countsDown: false)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
                    .fixedSize()
            }
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.bold))
                .foregroundStyle(Theme.Text.tertiary)
        }
            .padding(.horizontal, 8)
            .padding(.vertical, 7)
            .frame(minHeight: 52)
            .allowsHitTesting(false)
            .background {
                Button(action: action) {
                    Color.clear.contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                }
                .buttonStyle(SubagentRowStyle())
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { action() }
            .accessibilityHint("Opens the subagent's log")
    }
}

/// Rows light up under the finger, inside the glass.
private struct SubagentRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(Theme.Text.primary.opacity(configuration.isPressed ? 0.08 : 0))
            )
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(Motion.snappy, value: configuration.isPressed)
    }
}

/// The little subagent face, bobbing gently while it works.
private struct SubagentFace: View {
    var side: CGFloat
    /// Lengthens her rest a touch, so several faces drift out of step.
    var phase: Double = 0
    /// Visual effects off (or Reduce Motion): her resting face, no nod.
    @PlainEffects private var plain

    var body: some View {
        let face = SubagentExpression(phase: phase, still: plain)
            .frame(width: side, height: side)
        Group {
            if plain {
                face
            } else {
                KeyframeAnimator(initialValue: Pose(), repeating: true) { pose in
                    face
                        .scaleEffect(x: 2 - pose.stretch, y: pose.stretch, anchor: .bottom)
                        .rotation3DEffect(.degrees(pose.turn), axis: (x: 0, y: 1, z: 0), anchor: .center, perspective: 0.45)
                        .rotationEffect(.degrees(pose.tilt), anchor: .bottom)
                        .offset(y: pose.lift * side)
                } keyframes: { _ in
                    let rest = 0.9 + phase * 0.35
                    // A soft nod: settle in, rise, overshoot a hair, come to rest.
                    KeyframeTrack(\.lift) {
                        CubicKeyframe(0.025, duration: 0.32)
                        SpringKeyframe(-0.08, duration: 0.34, spring: .smooth(duration: 0.34))
                        SpringKeyframe(0, duration: 0.7, spring: .bouncy(duration: 0.7, extraBounce: -0.1))
                        LinearKeyframe(0, duration: rest)
                    }
                    KeyframeTrack(\.stretch) {
                        CubicKeyframe(0.965, duration: 0.32)
                        CubicKeyframe(1.025, duration: 0.3)
                        SpringKeyframe(1, duration: 0.74, spring: .smooth(duration: 0.5))
                        LinearKeyframe(1, duration: rest)
                    }
                    // The head follows the body a beat late.
                    KeyframeTrack(\.tilt) {
                        LinearKeyframe(0, duration: 0.2)
                        CubicKeyframe(-3.5, duration: 0.42)
                        CubicKeyframe(2, duration: 0.5)
                        CubicKeyframe(0, duration: 0.24 + rest)
                    }
                    KeyframeTrack(\.turn) {
                        LinearKeyframe(0, duration: 0.3)
                        CubicKeyframe(8, duration: 0.5)
                        CubicKeyframe(-3.5, duration: 0.6)
                        CubicKeyframe(0, duration: rest - 0.04)
                    }
                }
            }
        }
        .shadow(color: Theme.shade(0.16), radius: 1.5, y: 0.5)
        .accessibilityHidden(true)
    }

    private struct Pose {
        var lift = 0.0, stretch = 1.0, tilt = 0.0, turn = 0.0
    }
}

/// Her face while she works, cut like anime keyframes: she blinks, looks up
/// to think, frowns in focus, brightens when it clicks, now and then winks.
/// Cuts are instant, as drawn animation is; the timing does the acting.
private struct SubagentExpression: View {
    var phase: Double
    var still: Bool

    private static let beats: [(face: Int, hold: Double)] = [
        (1, 1.6), (2, 0.11), (1, 0.9), (3, 1.0), (1, 0.35), (4, 1.3),
        (2, 0.11), (1, 0.6), (5, 0.85), (8, 0.55), (1, 1.2), (2, 0.11),
        (1, 0.7), (9, 0.6), (1, 0.9), (6, 0.75),
    ]
    private static let loop = beats.reduce(0) { $0 + $1.hold }

    var body: some View {
        if still {
            frame(1)
        } else {
            // A new frame only on a cut (16 a loop of about 12 s), not 30
            // times a second for a face that changes every half second.
            TimelineView(Cuts(offset: phase * 4.3)) { context in
                frame(Self.face(at: context.date.timeIntervalSinceReferenceDate + phase * 4.3))
            }
        }
    }

    private func frame(_ n: Int) -> some View {
        Image("SubagentFace\(n)")
            .resizable()
            .interpolation(.high)
            .scaledToFit()
    }

    private static func face(at t: Double) -> Int {
        var at = t.truncatingRemainder(dividingBy: loop)
        for beat in beats {
            if at < beat.hold { return beat.face }
            at -= beat.hold
        }
        return 1
    }

    /// The first cut after `t` (on the loop's clock).
    static func nextCut(after t: Double) -> Double {
        let start = t - t.truncatingRemainder(dividingBy: loop)
        var edge = start
        for beat in beats {
            edge += beat.hold
            if edge > t + 1e-6 { return edge }
        }
        return start + loop
    }

    /// Now, then each cut: when the face changes and nothing else.
    struct Cuts: TimelineSchedule {
        let offset: Double

        func entries(from start: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
            var next: Date? = start
            return AnyIterator {
                guard let date = next else { return nil }
                let t = date.timeIntervalSinceReferenceDate + offset
                next = Date(timeIntervalSinceReferenceDate: SubagentExpression.nextCut(after: t) - offset)
                return date
            }
        }
    }
}
