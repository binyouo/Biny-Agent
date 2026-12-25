// The swarm sheet a chat's swarm strip opens: Overview (the goal, how far
// it got, each thread's tasks), Board (the posts, and a field to post as
// the person), Members (who is in it; open one's chat, or kill it) and
// Graph (AgentSwarmGraph.swift). Monochrome, as the desktop's panel: the
// accent only for what is about the person.

import SwiftUI

enum SwarmTab: String, CaseIterable, Identifiable {
    case overview, board, members, graph
    var id: String { rawValue }

    var label: String {
        switch self {
        case .overview: String(localized: "swarm.tab.overview", defaultValue: "Overview")
        case .board: String(localized: "swarm.tab.board", defaultValue: "Board")
        case .members: String(localized: "swarm.tab.members", defaultValue: "Members")
        case .graph: String(localized: "swarm.tab.graph", defaultValue: "Graph")
        }
    }
}

struct AgentSwarmSheet: View {
    let model: SwarmModel
    /// Opens a member's pane; the sheet goes first.
    let openPane: (String) -> Void
    @State private var tab: SwarmTab
    @Environment(\.dismiss) private var dismiss

    init(model: SwarmModel, tab: SwarmTab, openPane: @escaping (String) -> Void) {
        self.model = model
        self.openPane = openPane
        _tab = State(initialValue: tab)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let snap = model.snap {
                    VStack(spacing: 0) {
                        Picker(String(localized: "swarm.untitled", defaultValue: "Swarm"), selection: $tab) {
                            ForEach(SwarmTab.allCases) { t in
                                Text(t == .board && snap.mentions > 0 ? "\(t.label) · \(snap.mentions)" : t.label).tag(t)
                            }
                        }
                        .pickerStyle(.segmented)
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .padding(.bottom, 8)
                        switch tab {
                        case .overview: SwarmOverview(model: model, snap: snap, open: open)
                        case .board: SwarmBoard(model: model, snap: snap)
                        case .members: SwarmMembers(model: model, snap: snap, open: open)
                        case .graph: SwarmGraph(model: model, snap: snap, open: open)
                        }
                    }
                } else {
                    ContentUnavailableView(String(localized: "swarm.over", defaultValue: "This swarm is over"), systemImage: "circle.hexagongrid")
                }
            }
            .background(Theme.Surface.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    if let snap = model.snap { header(snap) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }
                }
            }
        }
    }

    private func header(_ snap: SwarmSnapshot) -> some View {
        VStack(spacing: 1) {
            Text(snap.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            Text(meta(snap))
                .font(.caption2)
                .foregroundStyle(Theme.Text.secondary)
                .lineLimit(1)
        }
    }

    private func meta(_ snap: SwarmSnapshot) -> String {
        let n = snap.workers.count
        var parts = [String(localized: "swarm.workers", defaultValue: "\(n) workers"),
                     String(localized: "swarm.posts", defaultValue: "\(snap.total) posts")]
        if let at = snap.info.createdAt {
            let time = Swarm.clock.string(from: at)
            parts.append(String(localized: "swarm.since", defaultValue: "since \(time)"))
        }
        return parts.joined(separator: " · ")
    }

    private func open(_ m: SwarmSnapshot.Member) {
        guard !m.pane.isEmpty, !m.isKilled else { return }
        openPane(m.pane)
    }
}

// MARK: - Overview

private struct SwarmOverview: View {
    let model: SwarmModel
    let snap: SwarmSnapshot
    let open: (SwarmSnapshot.Member) -> Void
    @State private var armedAt: Date?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                goal
                if let done = snap.info.done { doneCard(done) }
                progress
                ForEach(snap.sections()) { sec in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(sec.title)
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.Text.secondary)
                            if !sec.goal.isEmpty {
                                Text(sec.goal)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.Text.tertiary)
                                    .lineLimit(1)
                            }
                        }
                        .padding(.bottom, 4)
                        ForEach(sec.members) { m in taskRow(m) }
                    }
                }
                if snap.info.done == nil { endButton }
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 28)
            .readableColumn()
        }
    }

    private var goal: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(snap.plan.map { $0.goalTitle.isEmpty ? snap.title : $0.goalTitle } ?? snap.title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
            if let line = snap.plan?.goalLine, !line.isEmpty {
                Text(line)
                    .font(.subheadline)
                    .foregroundStyle(Theme.Text.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func doneCard(_ done: SwarmSnapshot.Done) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "checkmark.circle")
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
            VStack(alignment: .leading, spacing: 2) {
                Text(String(localized: "swarm.finished", defaultValue: "Finished"))
                    .font(.subheadline.weight(.semibold))
                if !done.summary.isEmpty {
                    Text(done.summary)
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Theme.Palette.muted.opacity(0.7), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var progress: some View {
        let ws = snap.workers.count
        let fraction = ws == 0 ? 0 : Double(snap.doneCount) / Double(ws)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(String(localized: "swarm.progress", defaultValue: "Progress"))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                Spacer()
                Text(String(localized: "swarm.ofDone", defaultValue: "\(snap.doneCount) of \(ws) done"))
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(Theme.Text.secondary)
            }
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.Palette.muted)
                    Capsule()
                        .fill(Theme.Text.primary)
                        .frame(width: fraction > 0 ? max(5, g.size.width * fraction) : 0)
                }
            }
            .frame(height: 5)
            .animation(Swarm.morph, value: fraction)
            HStack(spacing: 8) {
                ForEach(["working", "waiting", "blocked", "stopped"], id: \.self) { k in tile(k) }
            }
        }
    }

    private func tile(_ k: String) -> some View {
        let n = snap.count(k)
        let you = k == "blocked" && n > 0
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 2) {
                SwarmDot(state: n == 0 ? "waiting" : k, size: 5.5)
                Text(Swarm.stateLabel(k))
                    .font(.caption2)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            Text("\(n)")
                .font(.title3.weight(.semibold).monospacedDigit())
                .foregroundStyle(you ? Theme.accent : n == 0 ? Theme.Text.tertiary : Theme.Text.primary)
                .contentTransition(.numericText())
                .padding(.leading, 3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.vertical, 9)
        .background(you ? Theme.accent.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(you ? Theme.accent.opacity(0.3) : Theme.Surface.separator, lineWidth: 1)
        }
        .animation(Swarm.morph, value: n)
    }

    private func taskRow(_ m: SwarmSnapshot.Member) -> some View {
        Button { open(m) } label: {
            HStack(spacing: 10) {
                Group {
                    if m.done {
                        Image(systemName: "checkmark.circle")
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.primary)
                    } else {
                        SwarmDot(state: m.state, size: 7, phase: Double(m.name.count) * 0.13)
                    }
                }
                .frame(width: 14)
                Text(m.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .layoutPriority(1)
                Text(m.state == "working" && !m.activity.isEmpty ? m.activity : snap.task(for: m))
                    .font(.subheadline)
                    .foregroundStyle(m.done ? Theme.Text.tertiary : Theme.Text.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(Swarm.stateLabel(m.state))
                    .font(.caption)
                    .foregroundStyle(Swarm.stateLabelColor(m.state))
                    .lineLimit(1)
                    .fixedSize()
            }
            .padding(.vertical, 9)
            .padding(.horizontal, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .accessibilityHint(String(localized: "swarm.openChat", defaultValue: "Open \(m.name)'s chat"))
    }

    private var endButton: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { tl in
            let armed = armedAt.map { tl.date.timeIntervalSince($0) < 3 } ?? false
            HStack {
                Spacer()
                Button {
                    if armed {
                        armedAt = nil
                        Haptics.impact(.medium)
                        Task { await model.end() }
                    } else {
                        Haptics.selection()
                        withAnimation(Swarm.enter) { armedAt = .now }
                    }
                } label: {
                    Text(armed ? String(localized: "swarm.endConfirm", defaultValue: "Tap again to end") : String(localized: "swarm.end", defaultValue: "End swarm"))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(armed ? Theme.Text.destructive : Theme.Text.primary)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .overlay { Capsule().strokeBorder(armed ? Theme.Text.destructive : Theme.Surface.separator, lineWidth: 1) }
                        .contentShape(Capsule())
                }
                .buttonStyle(.pressable)
                .disabled(model.sending)
            }
        }
        .padding(.top, 4)
    }
}

// MARK: - Board

private struct SwarmBoard: View {
    let model: SwarmModel
    let snap: SwarmSnapshot
    @State private var channel = ""
    @State private var draft = ""
    @State private var atBottom = true
    @State private var expanded: Set<Int> = []
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var extraChannels: [String] { snap.channels.filter { $0 != "main" } }

    private var posts: [SwarmSnapshot.Post] {
        guard !channel.isEmpty else { return snap.posts }
        return snap.posts.filter { ($0.channel.isEmpty ? "main" : $0.channel) == channel }
    }

    var body: some View {
        let posts = posts
        VStack(spacing: 0) {
            if !extraChannels.isEmpty { chips }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        if posts.isEmpty {
                            Text(String(localized: "swarm.noPosts", defaultValue: "Nothing on the board yet"))
                                .font(.subheadline)
                                .foregroundStyle(Theme.Text.secondary)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 60)
                        }
                        if let first = posts.first, first.seq > 1, snap.total > snap.posts.count {
                            Text(String(localized: "swarm.older", defaultValue: "Earlier posts are on the computer: biny swarm read --since 0"))
                                .font(.caption)
                                .foregroundStyle(Theme.Text.tertiary)
                                .frame(maxWidth: .infinity)
                                .multilineTextAlignment(.center)
                                .padding(.vertical, 6)
                        }
                        ForEach(Array(posts.enumerated()), id: \.element.seq) { i, p in
                            SwarmPostRow(snap: snap, post: p, grouped: grouped(posts, i), expanded: expanded.contains(p.seq)) {
                                withAnimation(Swarm.enter) { _ = expanded.insert(p.seq) }
                            }
                            .transition(reduceMotion ? .opacity : .asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity))
                        }
                        Color.clear
                            .frame(height: 1)
                            .id("end")
                            .onAppear { atBottom = true }
                            .onDisappear { atBottom = false }
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 6)
                    .padding(.bottom, 10)
                    .animation(Swarm.enter, value: posts.last?.seq)
                    .readableColumn()
                }
                .scrollDismissesKeyboard(.interactively)
                .defaultScrollAnchor(.bottom)
                .onChange(of: posts.last?.seq) {
                    guard atBottom else { return }
                    withAnimation(reduceMotion ? nil : Swarm.enter) { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: channel) { proxy.scrollTo("end", anchor: .bottom) }
            }
            composer
        }
    }

    private func grouped(_ posts: [SwarmSnapshot.Post], _ i: Int) -> Bool {
        guard i > 0 else { return false }
        let a = posts[i - 1], b = posts[i]
        guard a.agent == b.agent, a.kind.isEmpty, b.kind.isEmpty, let ta = a.time, let tb = b.time else { return false }
        return tb.timeIntervalSince(ta) < 120
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach([""] + ["main"] + extraChannels, id: \.self) { ch in
                    let on = channel == ch
                    Button {
                        Haptics.selection()
                        channel = ch
                    } label: {
                        Text(ch.isEmpty ? String(localized: "swarm.allChannels", defaultValue: "All") : "#\(ch)")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(on ? Theme.Surface.background : Theme.Text.secondary)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 5)
                            .background(on ? Theme.Text.primary : Theme.Palette.muted, in: Capsule())
                    }
                    .buttonStyle(.pressable)
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 6)
        }
        .animation(.easeOut(duration: 0.15), value: channel)
    }

    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !model.sending }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = model.error {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.destructive)
                    .padding(.horizontal, 6)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField(channel.isEmpty || channel == "main" ? String(localized: "swarm.placeholder", defaultValue: "Post to the board — @name wakes them")
                                                               : String(localized: "swarm.placeholderIn", defaultValue: "Post to #\(channel)"),
                          text: $draft, axis: .vertical)
                    .font(.subheadline)
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.vertical, 8)
                    .padding(.leading, 14)
                Button(action: send) {
                    ZStack {
                        Circle().fill(canSend ? Theme.Text.primary : Theme.Palette.muted)
                        if model.sending {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.footnote.weight(.bold))
                                .foregroundStyle(canSend ? Theme.Surface.background : Theme.Text.tertiary)
                        }
                    }
                    .frame(width: 30, height: 30)
                }
                .buttonStyle(.pressable)
                .disabled(!canSend)
                .padding(4)
                .accessibilityLabel(String(localized: "swarm.send", defaultValue: "Post"))
                .animation(.easeOut(duration: 0.15), value: canSend)
            }
            .background(Theme.Surface.composer, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .readableColumn()
        .background(alignment: .top) { Rectangle().fill(Theme.Surface.separator.opacity(0.6)).frame(height: 0.5) }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !model.sending else { return }
        draft = ""
        atBottom = true
        Haptics.impact(.light)
        Task {
            if !(await model.post(text, channel: channel.isEmpty ? nil : channel)) && draft.isEmpty { draft = text }
        }
    }
}

/// A member's monogram: the coordinator solid, the person in the accent,
/// the monitor an hourglass, every worker the same quiet disc with its
/// state on the rim.
struct SwarmAvatar: View {
    let snap: SwarmSnapshot
    let name: String
    var size: CGFloat = 26

    var body: some View {
        let (bg, fg): (Color, Color) = switch name {
        case Swarm.coordinator: (Theme.Text.primary, Theme.Surface.background)
        case Swarm.you: (Theme.accent, Theme.Palette.primaryForeground)
        default: (Theme.Palette.muted, Theme.Text.primary)
        }
        ZStack {
            Circle().fill(bg)
            if name == Swarm.monitor {
                Image(systemName: "hourglass")
                    .font(.system(size: size * 0.42, weight: .medium))
                    .foregroundStyle(Theme.Text.secondary)
            } else {
                Text(Swarm.initial(name))
                    .font(.system(size: size * 0.44, weight: .semibold))
                    .foregroundStyle(fg)
            }
        }
        .frame(width: size, height: size)
        .overlay {
            if let m = snap.member(name), name != Swarm.coordinator, m.state == "working" || m.state == "blocked" {
                Circle().strokeBorder(Swarm.stateColor(m.state), lineWidth: 1.5)
            }
        }
        .accessibilityHidden(true)
    }
}

private struct SwarmPostRow: View {
    let snap: SwarmSnapshot
    let post: SwarmSnapshot.Post
    let grouped: Bool
    let expanded: Bool
    let expand: () -> Void

    private var mine: Bool { post.names(Swarm.you) }
    private var quiet: Bool { ["stall", "nudge", "system"].contains(post.kind) }
    private var long: Bool { post.text.filter { $0 == "\n" }.count > 8 || post.text.count > 900 }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                if grouped { Color.clear } else { SwarmAvatar(snap: snap, name: post.agent) }
            }
            .frame(width: 26, height: 26)
            VStack(alignment: .leading, spacing: 2) {
                if !grouped { head }
                if let badge {
                    badgeView(badge)
                }
                Text(SwarmRichText.make(post.text.trimmingCharacters(in: .whitespacesAndNewlines)))
                    .font(.subheadline)
                    .foregroundStyle(quiet ? Theme.Text.secondary : Theme.Text.primary.opacity(0.92))
                    .lineLimit(long && !expanded ? 8 : nil)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if long && !expanded {
                    Button(String(localized: "swarm.more", defaultValue: "More"), action: expand)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(mine ? Theme.accent.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .opacity(quiet ? 0.85 : 1)
        .padding(.top, grouped ? 0 : 6)
        .accessibilityElement(children: .combine)
    }

    private var head: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(Swarm.displayName(post.agent))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            if !post.channel.isEmpty, post.channel != "main" {
                Text("#\(post.channel)")
                    .font(.caption)
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }
            if let t = post.time {
                Text(Swarm.clock.string(from: t))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
            }
            Spacer(minLength: 0)
            Text("#\(post.seq)")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(Theme.Text.secondary.opacity(0.55))
        }
    }

    private var badge: String? {
        switch post.kind {
        case "done": String(localized: "swarm.badge.done", defaultValue: "Done")
        case "brief": String(localized: "swarm.badge.brief", defaultValue: "Brief")
        case "stall": String(localized: "swarm.badge.stall", defaultValue: "Stalled")
        default: nil
        }
    }

    private func badgeView(_ text: String) -> some View {
        HStack(spacing: 3) {
            if post.kind == "done" {
                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold))
            }
            Text(text).font(.caption2.weight(.semibold))
        }
        .foregroundStyle(Theme.Text.primary)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Theme.Palette.muted, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .padding(.vertical, 2)
    }
}

/// A post's text with its mentions and refs set apart: @names bold, @you
/// in the accent on a tint, #refs muted; [done]/[stall] become the badge.
enum SwarmRichText {
    private static let token = try! NSRegularExpression(pattern: #"@#?[a-z0-9][a-z0-9_-]*|#\d+\b|\[done\] ?|\[stall\] ?"#, options: [.caseInsensitive])

    static func make(_ text: String) -> AttributedString {
        var out = AttributedString()
        let ns = text as NSString
        var at = 0
        for m in token.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            if m.range.location > at { out += AttributedString(ns.substring(with: NSRange(location: at, length: m.range.location - at))) }
            let tok = ns.substring(with: m.range)
            let low = tok.lowercased()
            if low.hasPrefix("[done]") || low.hasPrefix("[stall]") {
                // shown as the post's badge
            } else if low.hasPrefix("@") {
                var s = AttributedString(tok)
                s.font = .subheadline.weight(.semibold)
                if low == "@you" {
                    s.foregroundColor = Theme.accent
                    s.backgroundColor = Theme.accent.opacity(0.14)
                } else {
                    s.foregroundColor = Theme.Text.primary
                }
                out += s
            } else {
                var s = AttributedString(tok)
                s.foregroundColor = Theme.Text.secondary
                s.underlineStyle = Text.LineStyle(pattern: .dot, color: Theme.Text.secondary.opacity(0.5))
                out += s
            }
            at = m.range.location + m.range.length
        }
        if at < ns.length { out += AttributedString(ns.substring(from: at)) }
        return out
    }
}

// MARK: - Members

private struct SwarmMembers: View {
    let model: SwarmModel
    let snap: SwarmSnapshot
    let open: (SwarmSnapshot.Member) -> Void
    @State private var killing: SwarmSnapshot.Member?

    var body: some View {
        List {
            ForEach(snap.tree(), id: \.member.name) { row in
                let m = row.member
                let canKill = !m.isKilled && !m.isCoordinator && snap.info.done == nil
                Button { open(m) } label: {
                    SwarmMemberRow(snap: snap, member: m)
                        .padding(.leading, CGFloat(row.depth) * 22)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressableRow)
                .disabled(m.isKilled)
                .listRowInsets(EdgeInsets(top: 9, leading: Theme.Spacing.gutter, bottom: 9, trailing: Theme.Spacing.gutter))
                .listRowBackground(Color.clear)
                .swipeActions(edge: .trailing) {
                    if canKill {
                        Button(String(localized: "swarm.killConfirm", defaultValue: "Kill"), systemImage: "xmark") { killing = m }
                            .tint(Theme.Swipe.destructive)
                    }
                }
                .contextMenu {
                    if !m.isKilled && !m.pane.isEmpty {
                        Button(String(localized: "swarm.openChat", defaultValue: "Open \(m.name)'s chat"), systemImage: "bubble.left") { open(m) }
                    }
                    if canKill {
                        Button(String(localized: "swarm.kill", defaultValue: "Kill \(m.name)"), systemImage: "xmark", role: .destructive) { killing = m }
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .alert(killing.map { String(localized: "swarm.killAsk", defaultValue: "Kill \($0.name)?") } ?? "",
               isPresented: Binding(get: { killing != nil }, set: { if !$0 { killing = nil } }), presenting: killing) { m in
            Button(String(localized: "swarm.killConfirm", defaultValue: "Kill"), role: .destructive) {
                Haptics.impact(.medium)
                Task { await model.kill(m.name) }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "swarm.killMessage", defaultValue: "Its pane closes and it leaves the swarm."))
        }
    }
}

private struct SwarmMemberRow: View {
    let snap: SwarmSnapshot
    let member: SwarmSnapshot.Member

    var body: some View {
        let m = member
        HStack(alignment: .top, spacing: 11) {
            SwarmAvatar(snap: snap, name: m.name, size: 30)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(m.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .strikethrough(m.isKilled)
                        .lineLimit(1)
                    if m.isCoordinator && m.name != Swarm.coordinator {
                        Text(String(localized: "swarm.coordinator", defaultValue: "coordinator"))
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                    if m.done {
                        Image(systemName: "checkmark.circle")
                            .font(.caption)
                            .foregroundStyle(Theme.Text.primary)
                    }
                    Spacer(minLength: 4)
                    HStack(spacing: 1) {
                        SwarmDot(state: m.state, size: 6, phase: Double(m.name.count) * 0.11)
                        Text(Swarm.stateLabel(m.state))
                            .font(.caption)
                            .foregroundStyle(Swarm.stateLabelColor(m.state))
                    }
                    .fixedSize()
                }
                if m.state == "working" && !m.activity.isEmpty {
                    Text(m.activity)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                    // Still: the state dot says it works; a sweep on every member was noise.
                } else if !m.brief.isEmpty {
                    Text(m.brief)
                        .font(.footnote)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                }
                HStack(spacing: 8) {
                    let meta = [m.agent, m.model].filter { !$0.isEmpty }.joined(separator: " · ")
                    if !meta.isEmpty {
                        Text(meta)
                            .font(.caption)
                            .foregroundStyle(Theme.Text.tertiary)
                            .lineLimit(1)
                    }
                    Label("\(m.posts)", systemImage: "bubble.left")
                        .labelStyle(SwarmCountLabel())
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Theme.Text.tertiary)
                    if m.unread > 0 && !m.isKilled {
                        Text("\(m.unread)")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(Theme.Text.primary)
                            .padding(.horizontal, 6)
                            .frame(minHeight: 17)
                            .background(Theme.Palette.muted, in: Capsule())
                    }
                }
            }
        }
        .opacity(m.isKilled ? 0.45 : 1)
    }
}

private struct SwarmCountLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon.imageScale(.small)
            configuration.title
        }
    }
}

extension View {
    /// A form sheet on iPad (iOS 18+); the large detent on iPhone either way.
    @ViewBuilder
    func swarmFormSizing() -> some View {
        if #available(iOS 18, *) {
            presentationSizing(.form)
        } else {
            self
        }
    }
}
