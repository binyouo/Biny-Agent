// Native SwiftUI views for Multi-Bot Personal Agents, Collaborative Bot Rooms,
// Goal Blackboards, and Group Chat Bot Memberships.

import SwiftUI

// MARK: - Helpers

private func botTr(_ key: String) -> String {
    String(localized: String.LocalizationValue(key))
}

/// The title and message of every "Delete Bot" confirmation: the bot list's
/// swipe and context menu, and the bot's own page.
func botDeleteTitle(_ name: String) -> String {
    String(format: botTr("Delete “%@”?"), name)
}

var botDeleteMessage: String { botTr("It leaves its rooms and group chats. Its 1:1 chat stays in your threads.") }

func botPlatformLabel(_ platform: String) -> String {
    switch platform {
    case "telegram": "Telegram"
    case "discord": "Discord"
    case "feishu": botTr("Feishu")
    case "lark": "Lark"
    case "weixin": botTr("WeChat")
    case "team": botTr("Team")
    default: platform
    }
}

private func botTargetKindLabel(_ kind: String) -> String {
    switch kind {
    case "team_channel": botTr("Team Channel")
    case "external_group": botTr("External Group")
    default: kind
    }
}

private func botRoleLabel(_ role: String) -> String {
    switch role {
    case "lead": botTr("Lead")
    case "reviewer": botTr("Reviewer")
    case "member": botTr("Member")
    default: role
    }
}

private func botGoalStatusLabel(_ status: String) -> String {
    switch status {
    case "planning": botTr("Planning")
    case "awaiting_plan_ok": botTr("Awaiting approval")
    case "executing": botTr("Executing")
    case "review": botTr("In review")
    case "done": botTr("Done")
    case "cancelled": botTr("Cancelled")
    default: status.replacingOccurrences(of: "_", with: " ")
    }
}

private func botTaskStatusLabel(_ status: String) -> String {
    switch status {
    case "todo": botTr("To do")
    case "running": botTr("Running")
    case "waiting_approval": botTr("Waiting approval")
    case "review": botTr("In review")
    case "done": botTr("Done")
    case "failed": botTr("Failed")
    case "blocked": botTr("Blocked")
    default: status.replacingOccurrences(of: "_", with: " ")
    }
}

// MARK: - Chat Message Author Header & Speaking Pill

/// Author chip rendered above assistant messages authored by a named bot
/// (Bot Rooms, Bot DMs, Team channels, or group threads).
struct BotAuthorHeader: View {
    @Environment(\.colorScheme) private var scheme
    let author: BotAuthorMeta
    var mood: BotMood = .idle

    var body: some View {
        let seed = author.slug.isEmpty ? author.name : author.slug
        let tint = botReadableTint(author.color, dark: scheme == .dark)
        HStack(spacing: 6) {
            BotAvatarCircle(avatar: author.avatar, fallback: seed, colorHex: author.color, size: 20, mood: mood)
            Text(author.name)
                .font(.caption.weight(.semibold))
                .foregroundStyle(tint)
            Text("@\(author.slug)")
                .font(.caption2)
                .foregroundStyle(Theme.Text.tertiary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Who is speaking in a bot thread, in one capsule over the composer: a bot
/// room and a bot DM say it the same way — the speakers' faces, who they
/// are, the turn's timer and a spinner. A room's members think at once, so
/// it names them the way a group chat says who is typing: "A is thinking",
/// "A and B are thinking", "A and 3 more are thinking", up to three faces
/// stacked.
struct BotSpeakingCapsule: View {
    @Environment(\.colorScheme) private var scheme
    /// Who is thinking, longest first; never empty.
    let speakers: [BotAuthorMeta]
    /// When the running turn began: the last message you sent.
    var startedAt: Date?

    private var label: Text {
        switch speakers.count {
        case 1: Text("\(speakers[0].name) is thinking")
        case 2: Text("\(speakers[0].name) and \(speakers[1].name) are thinking")
        default: Text("\(speakers[0].name) and \(speakers.count - 1) more are thinking")
        }
    }

    var body: some View {
        let lead = speakers[0]
        let tint = botReadableTint(lead.color, dark: scheme == .dark)
        HStack(spacing: 6) {
            HStack(spacing: -7) {
                ForEach(Array(speakers.prefix(3).enumerated()), id: \.element.botId) { i, who in
                    BotAvatarCircle(avatar: who.avatar, fallback: who.slug.isEmpty ? who.name : who.slug,
                                    colorHex: who.color, size: 19, speaking: true)
                        // Ringed in the capsule's fill so the faces stay apart.
                        .padding(speakers.count > 1 ? 1.5 : 0)
                        .background(speakers.count > 1 ? Theme.Surface.cell : .clear, in: Circle())
                        .zIndex(Double(3 - i))
                }
            }
            label
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
            if let startedAt {
                TimelineView(.periodic(from: startedAt, by: 1)) { ctx in
                    Text(TurnStatusCapsules.elapsed(from: startedAt, to: ctx.date))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(Theme.Text.secondary)
                }
            }
            ProgressView()
                .controlSize(.mini)
                .tint(tint)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Theme.Surface.cell, in: Capsule())
        .overlay(Capsule().strokeBorder(tint.opacity(0.35), lineWidth: 0.75))
        .accessibilityElement(children: .combine)
    }
}

/// The little pulse on a room member's avatar while that bot is speaking:
/// the one status entry for a running bot-room turn.
struct BotSpeakingDot: View {
    let tint: Color

    var body: some View {
        ZStack {
            Circle().fill(Theme.Surface.background).frame(width: 9, height: 9)
            BreathingDot(color: tint, size: 6, breathing: true, period: 0.6, phase: 0.6)
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Bot Room Banner & Goal Blackboard (inside ChatView)

struct BotRoomBannerView: View {
    @AppEnvironment private var app
    @Environment(\.colorScheme) private var scheme
    let room: BotRoom
    @State private var showGoalBoard = false
    @State private var showMembers = false
    @State private var showNewGoal = false
    @State private var showNewTask = false
    @State private var busy = false
    @State private var errorText: String?

    /// Every member thinking now: they think at once, and each one's chip
    /// carries the pulse.
    private var thinkingIds: Set<String> {
        Set(app.bots.thinkingBots(in: room.threadId).map(\.botId))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Top controls row: Budget, Goal toggle, Members, Pause/Resume. A
            // room is a group chat: the bots decide among themselves who
            // speaks, so there is no mode or turn count to show.
            HStack(spacing: 8) {
                if let budget = room.budgetUsd {
                    Text("\(PersonalMoney.format(room.spentUsd))/\(PersonalMoney.format(budget))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(room.spentUsd >= budget ? Theme.Text.destructive : Theme.Text.secondary)
                }

                Spacer(minLength: 4)

                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { showGoalBoard.toggle() }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "target")
                            .font(.caption2)
                        if let goal = room.activeGoal {
                            let done = goal.tasks.filter { $0.status == "done" }.count
                            Text(goal.tasks.isEmpty ? botGoalStatusLabel(goal.status) : "\(done)/\(goal.tasks.count)")
                                .font(.caption2.weight(.semibold).monospacedDigit())
                        } else {
                            Text("Goal")
                                .font(.caption2.weight(.medium))
                        }
                    }
                    .foregroundStyle(room.activeGoal != nil ? Theme.Text.primary : Theme.Text.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Theme.Surface.cell.opacity(0.85), in: Capsule())
                }
                .buttonStyle(.plain)

                Button {
                    Haptics.selection()
                    showMembers = true
                } label: {
                    Image(systemName: "person.badge.plus")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.Text.secondary)
                        .frame(width: 26, height: 26)
                        .background(Theme.Surface.cell.opacity(0.85), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Manage room members")

                Button {
                    Haptics.selection()
                    togglePause()
                } label: {
                    Image(systemName: room.paused ? "play.fill" : "pause.fill")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(room.paused ? .white : Theme.Text.primary)
                        .frame(width: 26, height: 26)
                        .background(room.paused ? Theme.accent : Theme.Surface.cell.opacity(0.85), in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityLabel(room.paused ? "Resume room" : "Pause room")
            }

            // Member chips row
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    let thinking = thinkingIds
                    ForEach(room.members) { member in
                        let isSpeaking = thinking.contains(member.botId)
                        let tint = botReadableTint(member.color, dark: scheme == .dark)
                        HStack(spacing: 5) {
                            BotAvatarCircle(avatar: member.avatar, fallback: member.slug, colorHex: member.color, size: 18, mood: botMemberMood(room: room, member: member, speaking: isSpeaking))
                                .overlay(alignment: .bottomTrailing) {
                                    if isSpeaking {
                                        BotSpeakingDot(tint: tint)
                                            .offset(x: 2.5, y: 2.5)
                                    }
                                }
                            Text(member.name)
                                .font(.caption.weight(isSpeaking ? .semibold : .medium))
                                .foregroundStyle(isSpeaking ? tint : Theme.Text.primary)
                            // The chip says who is speaking with the pulse on
                            // its avatar; the name and the timer live on the
                            // speaking capsule over the composer, so a room
                            // still shows one status entry per turn.
                            if room.mode != "group", member.role == "lead" || member.role == "reviewer" {
                                Text(member.role == "lead" ? LocalizedStringKey("Lead") : LocalizedStringKey("Rev"))
                                    .font(.system(size: 9, weight: .semibold))
                                    .foregroundStyle(Theme.Text.tertiary)
                                    .padding(.horizontal, 4)
                                    .padding(.vertical, 1)
                                    .background(Theme.Surface.grouped, in: Capsule())
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(isSpeaking ? Color.primary.opacity(0.08) : Theme.Surface.cell.opacity(0.8), in: Capsule())
                        .overlay(
                            Capsule().strokeBorder(isSpeaking ? tint.opacity(0.55) : Theme.Surface.separator, lineWidth: isSpeaking ? 1 : 0.5)
                        )
                    }
                }
            }

            if room.paused {
                HStack(spacing: 6) {
                    Image(systemName: "pause.circle.fill")
                        .font(.caption)
                        .foregroundStyle(Theme.Status.waiting)
                    Text(room.pauseReason.map { $0 == "Paused by user" ? botTr("Paused by user") : $0 } ?? botTr("Room is paused"))
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(2)
                    Spacer()
                    Button("Resume") { togglePause() }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                }
            }

            if let errorText {
                Text(errorText)
                    .font(.caption)
                    .foregroundStyle(Theme.Text.destructive)
            }

            // Collapsible Goal Blackboard
            if showGoalBoard {
                goalBoardSection
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Theme.Surface.separator, lineWidth: 0.5)
        )
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
        .sheet(isPresented: $showMembers) {
            RoomMembersSheet(room: room)
        }
        .sheet(isPresented: $showNewGoal) {
            RoomGoalEditorSheet(room: room)
        }
        .sheet(isPresented: $showNewTask) {
            RoomTaskEditorSheet(room: room)
        }
    }

    @ViewBuilder
    private var goalBoardSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().overlay(Theme.Surface.separator)
            if let goal = room.activeGoal {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(goal.title.isEmpty ? botTr("Active Goal") : goal.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.Text.primary)
                            Text(botGoalStatusLabel(goal.status))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(statusColor(goal.status))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(statusColor(goal.status).opacity(0.14), in: Capsule())
                        }
                        if !goal.objective.isEmpty {
                            Text(goal.objective)
                                .font(.caption)
                                .foregroundStyle(Theme.Text.secondary)
                                .lineLimit(3)
                        }
                    }
                    Spacer(minLength: 4)
                    HStack(spacing: 6) {
                        if goal.status == "planning" || goal.status == "awaiting_plan_ok" {
                            Button("Start") { setGoalStatus("executing") }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.borderedProminent)
                                .controlSize(.mini)
                        } else if goal.status != "done" && goal.status != "cancelled" {
                            Button("Done") { setGoalStatus("done") }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.bordered)
                                .controlSize(.mini)
                        }
                        Button {
                            showNewTask = true
                        } label: {
                            Image(systemName: "plus")
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)
                        .accessibilityLabel("Add task")
                    }
                }

                if !goal.acceptanceCriteria.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(goal.acceptanceCriteria, id: \.self) { ac in
                            HStack(alignment: .top, spacing: 5) {
                                Text("•").font(.caption2).foregroundStyle(Theme.Text.tertiary)
                                Text(ac).font(.caption2).foregroundStyle(Theme.Text.secondary)
                            }
                        }
                    }
                }

                if !goal.tasks.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(goal.tasks) { task in
                            HStack(spacing: 8) {
                                Image(systemName: taskIcon(task.status))
                                    .font(.caption)
                                    .foregroundStyle(statusColor(task.status))
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(task.title)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Theme.Text.primary)
                                        .lineLimit(1)
                                    HStack(spacing: 6) {
                                        if let owner = app.bots.bot(for: task.ownerBotId) {
                                            Text("@\(owner.slug)")
                                                .font(.caption2)
                                                .foregroundStyle(botReadableTint(owner.color, dark: scheme == .dark))
                                        }
                                        Text(botTaskStatusLabel(task.status))
                                            .font(.caption2)
                                            .foregroundStyle(Theme.Text.tertiary)
                                        if let summary = task.resultSummary {
                                            Text("· \(summary)")
                                                .font(.caption2)
                                                .foregroundStyle(Theme.Text.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                }
                                Spacer(minLength: 4)
                                if let runThread = task.runThreadId {
                                    Button("View") {
                                        app.requestedPush = true
                                        app.requestedThreadId = runThread
                                    }
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Theme.accent)
                                } else if task.status != "done" {
                                    Button("✓") {
                                        markTaskDone(task.id)
                                    }
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Theme.Text.secondary)
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(Theme.Surface.cell.opacity(0.7), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }

                HStack {
                    Button("Edit Goal") { showNewGoal = true }
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(Theme.accent)
                    Spacer()
                }
            } else {
                HStack {
                    Text("No active goal yet.")
                        .font(.caption)
                        .foregroundStyle(Theme.Text.secondary)
                    Spacer()
                    Button("Set Goal") { showNewGoal = true }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.borderedProminent)
                        .controlSize(.mini)
                }
            }
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "done": Theme.Status.done
        case "executing", "running": Theme.accent
        case "failed", "blocked", "cancelled": Theme.Text.destructive
        case "awaiting_plan_ok", "waiting_approval", "review": Theme.Status.waiting
        default: Theme.Text.secondary
        }
    }

    private func taskIcon(_ status: String) -> String {
        switch status {
        case "done": "checkmark.circle.fill"
        case "running": "play.circle.fill"
        case "failed": "xmark.circle.fill"
        case "blocked", "waiting_approval": "exclamationmark.circle.fill"
        default: "circle"
        }
    }

    private func updateRoom(_ body: JSONValue) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.updateRoom(room.threadId, body: body)
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func togglePause() {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                if room.paused {
                    _ = try await api.resumeRoom(room.threadId)
                } else {
                    _ = try await api.pauseRoom(room.threadId)
                }
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func setGoalStatus(_ status: String) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.updateRoomGoalStatus(room.threadId, status: status)
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func markTaskDone(_ taskId: String) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.updateRoomGoalTask(room.threadId, taskId: taskId, body: ["status": .string("done")])
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }
}

// MARK: - Room Sub-Sheets (Members, Goal, Task)

private struct RoomMembersSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let room: BotRoom
    @State private var role = "member"
    @State private var busy = false
    @State private var error: String?

    private var memberIds: Set<String> { Set(room.members.map(\.botId)) }
    private var available: [BotProfile] { app.bots.bots.filter { $0.enabled && !memberIds.contains($0.id) } }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section("Current Members") {
                    ForEach(room.members) { m in
                        HStack(spacing: 10) {
                            BotAvatarCircle(avatar: m.avatar, fallback: m.slug, colorHex: m.color, size: 28)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(m.name).font(.body)
                                Text(room.mode == "group" ? "@\(m.slug)" : "@\(m.slug) · \(botRoleLabel(m.role))").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if room.members.count > 1 {
                                Button("Remove", role: .destructive) { remove(m.botId) }
                                    .font(.caption.weight(.semibold))
                                    .disabled(busy)
                            }
                        }
                    }
                }
                if !available.isEmpty {
                    Section("Add Bot to Room") {
                        // A group chat has no roles; only old lead rooms pick one.
                        if room.mode != "group" {
                            Picker("Role", selection: $role) {
                                Text("Member").tag("member")
                                Text("Lead").tag("lead")
                                Text("Reviewer").tag("reviewer")
                            }
                            .pickerStyle(.segmented)
                        }
                        ForEach(available) { b in
                            Button {
                                add(b.id)
                            } label: {
                                HStack(spacing: 10) {
                                    BotAvatarCircle(avatar: b.avatar, fallback: b.slug, colorHex: b.color, size: 28)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(b.name).foregroundStyle(Theme.Text.primary)
                                        Text("@\(b.slug)").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "plus.circle.fill").foregroundStyle(Theme.accent)
                                }
                            }
                            .disabled(busy)
                        }
                    }
                }
            }
            .navigationTitle("Room Members")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func add(_ botId: String) {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.addRoomMember(room.threadId, botId: botId, role: role)
                await app.bots.refresh(api)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func remove(_ botId: String) {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.removeRoomMember(room.threadId, botId: botId)
                await app.bots.refresh(api)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct RoomGoalEditorSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let room: BotRoom
    @State private var title: String
    @State private var objective: String
    @State private var criteriaText: String
    @State private var busy = false
    @State private var error: String?

    init(room: BotRoom) {
        self.room = room
        _title = State(initialValue: room.activeGoal?.title ?? "")
        _objective = State(initialValue: room.activeGoal?.objective ?? "")
        _criteriaText = State(initialValue: (room.activeGoal?.acceptanceCriteria ?? []).joined(separator: "\n"))
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section("Goal") {
                    TextField("Title", text: $title)
                    TextField("Objective", text: $objective, axis: .vertical)
                        .lineLimit(3...6)
                }
                Section("Acceptance Criteria (one per line)") {
                    TextEditor(text: $criteriaText)
                        .frame(minHeight: 90)
                }
            }
            .navigationTitle(room.activeGoal == nil ? "Set Goal" : "Edit Goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { save() }
                        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        guard let api = app.api else { return }
        busy = true
        error = nil
        let criteria = criteriaText
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        Task {
            defer { busy = false }
            do {
                _ = try await api.setRoomGoal(room.threadId, body: .object([
                    "title": .string(title.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "objective": .string(objective.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "acceptanceCriteria": .array(criteria.map { .string($0) }),
                ]))
                await app.bots.refresh(api)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct RoomTaskEditorSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let room: BotRoom
    @State private var title = ""
    @State private var description = ""
    @State private var ownerBotId: String
    @State private var busy = false
    @State private var error: String?

    init(room: BotRoom) {
        self.room = room
        _ownerBotId = State(initialValue: room.members.first?.botId ?? "biny")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section("Task") {
                    TextField("Title", text: $title)
                    TextField("Details", text: $description, axis: .vertical).lineLimit(2...5)
                    Picker("Owner Bot", selection: $ownerBotId) {
                        ForEach(room.members) { m in
                            Text("\(m.name) (@\(m.slug))").tag(m.botId)
                        }
                    }
                }
            }
            .navigationTitle("Add Goal Task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { save() }
                        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func save() {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.addRoomGoalTask(room.threadId, body: .object([
                    "title": .string(title.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "description": .string(description.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "ownerBotId": .string(ownerBotId),
                ]))
                await app.bots.refresh(api)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Bots & Rooms Directory (Sheet & Settings Navigation)

struct BotsDirectorySheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            BotsDirectoryView(onOpenThread: { dismiss() })
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
        .presentationDetents([.large])
    }
}

struct BotsDirectoryView: View {
    @AppEnvironment private var app
    var onOpenThread: (() -> Void)? = nil

    @State private var showNewBot = false
    @State private var showNewRoom = false
    @State private var busy = false
    @State private var errorText: String?
    @State private var pendingDelete: BotProfile?

    var body: some View {
        List {
            if let errorText {
                Section {
                    Text(errorText).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
            }

            if !app.bots.pendingProposals.isEmpty {
                Section("Pending Bot Proposals") {
                    ForEach(app.bots.pendingProposals) { prop in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                BotAvatarCircle(avatar: prop.avatar, fallback: prop.name, colorHex: prop.color, size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(prop.name).font(.subheadline.weight(.semibold))
                                    if !prop.description.isEmpty {
                                        Text(prop.description).font(.caption).foregroundStyle(.secondary)
                                    }
                                    if !prop.reason.isEmpty {
                                        Text(prop.reason).font(.caption2).foregroundStyle(.tertiary)
                                    }
                                }
                            }
                            HStack(spacing: 10) {
                                Button("Approve") { decideProposal(prop.id, approve: true) }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(busy)
                                Button("Decline", role: .destructive) { decideProposal(prop.id, approve: false) }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(busy)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }

            Section {
                ForEach(app.bots.bots) { bot in
                    HStack(spacing: 10) {
                        NavigationLink {
                            BotDetailView(bot: bot, onOpenThread: onOpenThread)
                        } label: {
                            HStack(spacing: 10) {
                                BotAvatarCircle(avatar: bot.avatar, fallback: bot.slug, colorHex: bot.color, size: 32, mood: app.botMood(bot))
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(bot.name)
                                            .font(.body.weight(.medium))
                                            .foregroundStyle(Theme.Text.primary)
                                        if bot.isDefault {
                                            Text("Default")
                                                .font(.caption2.weight(.semibold))
                                                .foregroundStyle(Theme.accent)
                                                .padding(.horizontal, 5)
                                                .padding(.vertical, 1)
                                                .background(Theme.accent.opacity(0.12), in: Capsule())
                                        }
                                        if !bot.enabled {
                                            Text("Off")
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Text(bot.description.isEmpty ? "@\(bot.slug)" : "@\(bot.slug) · \(bot.description)")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                        Button {
                            openDM(bot)
                        } label: {
                            Image(systemName: "bubble.left.fill")
                                .font(.caption)
                                .foregroundStyle(Theme.accent)
                                .frame(width: 30, height: 30)
                                .background(Theme.accent.opacity(0.12), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(busy || !bot.enabled)
                        .accessibilityLabel("Chat with \(bot.name)")
                    }
                    .swipeActions {
                        if !bot.isDefault {
                            Button("Delete", role: .destructive) { pendingDelete = bot }
                        }
                    }
                    .contextMenu {
                        Button {
                            openDM(bot)
                        } label: {
                            Label("Open 1:1 Chat", systemImage: "bubble.left")
                        }
                        .disabled(busy || !bot.enabled)
                        if !bot.isDefault {
                            Button(role: .destructive) {
                                pendingDelete = bot
                            } label: {
                                Label("Delete Bot", systemImage: "trash")
                            }
                        }
                    }
                }
                Button {
                    showNewBot = true
                } label: {
                    Label("New Bot", systemImage: "plus")
                }
            } header: {
                Text("Personal Bots")
            } footer: {
                Text("Each bot has its own SOUL, isolated memory, and 1:1 chat. Bots can also join collaborative rooms and group chats.")
            }

            Section {
                if app.bots.rooms.isEmpty {
                    Text("No collaborative rooms yet.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(app.bots.rooms) { room in
                        Button {
                            openThread(room.threadId)
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "person.3.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.accent)
                                    .frame(width: 28, height: 28)
                                    .background(Theme.accent.opacity(0.12), in: Circle())
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(room.title)
                                        .font(.body.weight(.medium))
                                        .foregroundStyle(Theme.Text.primary)
                                    let slugs = room.members.map { "@\($0.slug)" }.joined(separator: ", ")
                                    Text("\(slugs)\(room.paused ? " · \(botTr("Paused"))" : "")")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .swipeActions {
                            Button("Delete", role: .destructive) { deleteRoom(room.threadId) }
                        }
                    }
                }
                Button {
                    showNewRoom = true
                } label: {
                    Label("New Bot Room", systemImage: "plus")
                }
                .disabled(app.bots.bots.isEmpty)
            } header: {
                Text("Collaborative Bot Rooms")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .listRowBackground(Theme.Surface.cell)
        .navigationTitle("Bots & Rooms")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await app.bots.refresh(app.api)
        }
        .task {
            await app.bots.refresh(app.api)
        }
        .sheet(isPresented: $showNewBot) {
            CreateBotSheet()
        }
        .confirmationDialog(
            pendingDelete.map { botDeleteTitle($0.name) } ?? "",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { bot in
            Button("Delete Bot", role: .destructive) { deleteBot(bot) }
        } message: { _ in
            Text(botDeleteMessage)
        }
        .sheet(isPresented: $showNewRoom) {
            CreateRoomSheet(onCreated: { tid in
                openThread(tid)
            })
        }
    }

    private func openThread(_ id: String) {
        onOpenThread?()
        app.requestedPush = true
        app.requestedThreadId = id
    }

    private func openDM(_ bot: BotProfile) {
        guard let api = app.api else { return }
        if let existing = bot.dmThreadId {
            openThread(existing)
            return
        }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                let tid = try await api.openBotDM(bot.id)
                await app.bots.refresh(api)
                openThread(tid)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func decideProposal(_ id: String, approve: Bool) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                try await api.decideBotProposal(id, approve: approve)
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func deleteBot(_ bot: BotProfile) {
        #if DEBUG
        if app.api == nil, app.bots.devSeeded { return app.bots.devDelete(bot.id) }
        #endif
        guard let api = app.api, !bot.isDefault else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                try await api.deleteBot(bot.id)
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func deleteRoom(_ threadId: String) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                try await api.deleteRoom(threadId, deleteThread: false)
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }
}

// MARK: - Bot Detail, SOUL Editor & Group Memberships

struct BotDetailView: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let bot: BotProfile
    var onOpenThread: (() -> Void)? = nil

    @State private var name: String
    @State private var avatar: String
    @State private var color: String
    @State private var description: String
    @State private var model: String
    @State private var budgetText: String
    @State private var enabled: Bool
    @State private var soul: String = ""
    @State private var groups: [BotGroupMembership] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var message: String?
    @State private var errorText: String?
    @State private var showJoinGroup = false
    @State private var showBindChannel = false
    @State private var channels: [BotChannelBinding]
    @State private var confirmDelete = false
    @State private var page: BotPageModel

    init(bot: BotProfile, onOpenThread: (() -> Void)? = nil) {
        self.bot = bot
        self.onOpenThread = onOpenThread
        _name = State(initialValue: bot.name)
        _avatar = State(initialValue: bot.avatar ?? "")
        _color = State(initialValue: bot.color ?? "")
        _description = State(initialValue: bot.description)
        _model = State(initialValue: bot.model ?? "")
        _budgetText = State(initialValue: bot.dailyBudgetUsd.map { String($0) } ?? "")
        _enabled = State(initialValue: bot.enabled)
        _channels = State(initialValue: bot.channels)
        _page = State(initialValue: BotPageModel(botId: bot.id, isDefault: bot.isDefault, proactive: bot.proactive))
    }

    var body: some View {
        ScrollViewReader { proxy in
            form
                #if DEBUG
                // BINY_DEV_BOT_SCROLL=channels: the shot rig's view of the bound chats.
                .task {
                    if let to = ProcessInfo.processInfo.environment["BINY_DEV_BOT_SCROLL"] {
                        try? await Task.sleep(for: .milliseconds(400))
                        proxy.scrollTo(to, anchor: .top)
                    }
                }
                #endif
        }
    }

    private var form: some View {
        Form {
            if let errorText {
                Text(errorText).font(.footnote).foregroundStyle(Theme.Text.destructive)
            }
            if let message {
                Text(message).font(.footnote).foregroundStyle(Theme.accent)
            }

            Section {
                Button {
                    openDM()
                } label: {
                    Label("Open 1:1 Chat with \(name)", systemImage: "bubble.left.and.bubble.right.fill")
                }
                .disabled(busy || !enabled)
            }

            if page.routinesSupported {
                BotRoutinesSection(botName: name, channels: channels, model: page)
            }
            if page.memorySupported {
                BotMemorySection(bot: bot, model: page)
            }

            Section("Avatar") {
                BotAvatarPickerView(avatar: $avatar, color: $color, seed: bot.slug)
            }

            Section("Profile") {
                TextField("Name", text: $name)
                TextField("Description", text: $description, axis: .vertical).lineLimit(2...4)
                TextField("Model override (optional)", text: $model)
                    .textInputAutocapitalization(.never)
                TextField("Daily budget USD (empty = inherit)", text: $budgetText)
                    .keyboardType(.decimalPad)
                if !bot.isDefault {
                    Toggle("Enabled", isOn: $enabled)
                        .toggleStyle(.binySwitch)
                }
                Button("Save Profile") { saveProfile() }
                    .disabled(busy)
            }

            Section("SOUL.md") {
                if !loaded {
                    ProgressView()
                } else {
                    TextEditor(text: $soul)
                        .font(.system(.caption, design: .monospaced))
                        .frame(minHeight: 160)
                    Button("Save SOUL") { saveSoul() }
                        .disabled(busy)
                }
            }

            Section {
                ForEach(channels) { ch in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(ch.displayName).font(.subheadline.weight(.medium))
                            Text(botPlatformLabel(ch.platform)).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Unbind", role: .destructive) { unbindChannel(ch) }
                            .font(.caption.weight(.semibold))
                            .disabled(busy)
                    }
                }
                Button {
                    showBindChannel = true
                } label: {
                    Label("Bind a Chat", systemImage: "plus")
                }
            } header: {
                Text("Channels")
            } footer: {
                Text("Chats here continue this bot's conversation in Biny — one context everywhere.")
            }
            .id("channels")

            Section {
                if groups.isEmpty {
                    Text("Not joined to any group chats.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(groups) { g in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(g.targetName).font(.subheadline.weight(.medium))
                                Text("\(botPlatformLabel(g.platform)) · \(botTr(g.modeLabel))").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button("Leave", role: .destructive) { leaveGroup(g.id) }
                                .font(.caption.weight(.semibold))
                                .disabled(busy)
                        }
                    }
                }
                Button {
                    showJoinGroup = true
                } label: {
                    Label("Join Group Chat", systemImage: "plus")
                }
            } header: {
                Text("Group Chat Memberships")
            } footer: {
                Text("Join this bot to Biny Team channels or external Telegram, Discord, Feishu, or WeChat groups.")
            }

            if !bot.isDefault {
                Section {
                    Button("Delete Bot", role: .destructive) { confirmDelete = true }
                        .disabled(busy)
                }
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .task { await loadDetail() }
        .task(id: app.connectionGeneration) {
            #if DEBUG
            if app.bots.devSeeded || ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "bots" {
                page.devSeed(channels: channels)
                return
            }
            #endif
            await page.load(app.api)
        }
        .refreshable {
            await loadDetail()
            await page.load(app.api)
        }
        .modifier(BotRoutinePresentations(bot: bot, channels: channels, model: page))
        .sheet(isPresented: $showJoinGroup) {
            JoinGroupSheet(bot: bot, onJoined: { Task { await loadDetail() } })
        }
        .sheet(isPresented: $showBindChannel) {
            BindChannelSheet(bot: bot, bound: Set(channels.map(\.id)), onBound: { channels = $0.channels })
        }
        .confirmationDialog(botDeleteTitle(bot.name), isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Bot", role: .destructive) { deleteBot() }
        } message: {
            Text(botDeleteMessage)
        }
    }

    private func loadDetail() async {
        guard let api = app.api else { return }
        do {
            let detail = try await api.botDetail(bot.id)
            soul = detail.soul
            groups = detail.groups
            channels = detail.bot.channels
            loaded = true
        } catch {
            errorText = error.localizedDescription
            loaded = true
        }
    }

    private func openDM() {
        guard let api = app.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let tid = try await api.openBotDM(bot.id)
                await app.bots.refresh(api)
                onOpenThread?()
                app.requestedPush = true
                app.requestedThreadId = tid
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func saveProfile() {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        message = nil
        var obj: [String: JSONValue] = [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "avatar": avatar.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? .null : .string(avatar.trimmingCharacters(in: .whitespacesAndNewlines)),
            "color": color.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? .null : .string(color.trimmingCharacters(in: .whitespacesAndNewlines)),
            "description": .string(description.trimmingCharacters(in: .whitespacesAndNewlines)),
            "model": model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? .null : .string(model.trimmingCharacters(in: .whitespacesAndNewlines)),
            "enabled": .bool(enabled),
        ]
        let trimmedBudget = budgetText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedBudget.isEmpty {
            obj["dailyBudgetUsd"] = .null
        } else if let v = Double(trimmedBudget), v >= 0 {
            obj["dailyBudgetUsd"] = .number(v)
        }
        Task {
            defer { busy = false }
            do {
                _ = try await api.updateBot(bot.id, body: .object(obj))
                await app.bots.refresh(api)
                message = "Saved"
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func saveSoul() {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        message = nil
        Task {
            defer { busy = false }
            do {
                try await api.updateBotSoul(bot.id, content: soul)
                message = "SOUL saved"
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func leaveGroup(_ membershipId: String) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                try await api.leaveBotGroup(bot.id, targetOrMembershipId: membershipId)
                await loadDetail()
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func unbindChannel(_ ch: BotChannelBinding) {
        guard let api = app.api else { return }
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                try await api.unbindBotChannel(bot.id, platform: ch.platform, chatId: ch.chatId)
                channels.removeAll { $0.id == ch.id }
                await app.bots.refresh(api)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    private func deleteBot() {
        guard let api = app.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await api.deleteBot(bot.id)
                await app.bots.refresh(api)
                dismiss()
            } catch {
                errorText = error.localizedDescription
            }
        }
    }
}

// MARK: - Bind Channel Sheet

/// The chats Biny knows (Telegram, Discord, Feishu, Lark, WeChat) to bind
/// to the bot; one bound to another bot shows its owner and moves here.
private struct BindChannelSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let bot: BotProfile
    let bound: Set<String>
    var onBound: (BotProfile) -> Void

    @State private var platform = "feishu"
    @State private var chatId = ""
    @State private var name = ""
    @State private var showManual = false
    @State private var busy = false
    @State private var error: String?

    private var chats: [GroupTarget] {
        app.bots.groupTargets.filter { $0.platform != "team" && $0.targetKind != "team_channel" && !bound.contains("\($0.platform):\($0.targetId)") }
    }

    private func owner(_ t: GroupTarget) -> String? {
        guard let b = app.bots.channelBindings.first(where: { $0.platform == t.platform && $0.chatId == t.targetId }),
              b.botId != bot.id else { return nil }
        return app.bots.bot(for: b.botId)?.name
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                if chats.isEmpty {
                    Text("No chats yet — message the Telegram, Discord, Feishu or WeChat bot first.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    Section {
                        ForEach(chats) { t in
                            Button {
                                bind(platform: t.platform, chatId: t.targetId, name: t.targetName)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(t.targetName).foregroundStyle(Theme.Text.primary)
                                        Text(owner(t).map { "\(botPlatformLabel(t.platform)) · \($0)" } ?? botPlatformLabel(t.platform))
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "plus.circle.fill").foregroundStyle(Theme.accent)
                                }
                            }
                            .disabled(busy)
                        }
                    }
                }
                Section {
                    DisclosureGroup("Add by chat ID…", isExpanded: $showManual) {
                        Picker("Platform", selection: $platform) {
                            Text("Telegram").tag("telegram")
                            Text("Discord").tag("discord")
                            Text(botPlatformLabel("feishu")).tag("feishu")
                            Text("Lark").tag("lark")
                            Text(botPlatformLabel("weixin")).tag("weixin")
                        }
                        TextField("Chat ID", text: $chatId)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        TextField("Display name (optional)", text: $name)
                        Button("Bind") {
                            bind(platform: platform, chatId: chatId.trimmingCharacters(in: .whitespacesAndNewlines), name: name.trimmingCharacters(in: .whitespacesAndNewlines))
                        }
                        .disabled(busy || chatId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            .navigationTitle("Bind a Chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func bind(platform: String, chatId: String, name: String) {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let updated = try await api.bindBotChannel(bot.id, platform: platform, chatId: chatId, name: name)
                await app.bots.refresh(api)
                onBound(updated)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Join Group Sheet

private struct JoinGroupSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let bot: BotProfile
    var onJoined: () -> Void

    @State private var mode = "on_mention"
    @State private var platform = "telegram"
    @State private var manualTargetId = ""
    @State private var manualName = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section("Participation Mode") {
                    Picker("Mode", selection: $mode) {
                        Text("On @mention").tag("on_mention")
                        Text("Active").tag("active")
                        Text("Silent").tag("silent")
                    }
                    .pickerStyle(.segmented)
                }

                if !app.bots.groupTargets.isEmpty {
                    Section("Known Groups & Team Channels") {
                        ForEach(app.bots.groupTargets) { target in
                            Button {
                                join(targetKind: target.targetKind, platform: target.platform, targetId: target.targetId, targetName: target.targetName)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(target.targetName).foregroundStyle(Theme.Text.primary)
                                        Text("\(botPlatformLabel(target.platform)) · \(botTargetKindLabel(target.targetKind))").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "plus.circle.fill").foregroundStyle(Theme.accent)
                                }
                            }
                            .disabled(busy)
                        }
                    }
                }

                Section("External Group by ID") {
                    Picker("Platform", selection: $platform) {
                        Text("Telegram").tag("telegram")
                        Text("Discord").tag("discord")
                        Text("Feishu / Lark").tag("feishu")
                        Text("WeChat").tag("weixin")
                    }
                    TextField("Chat / Channel ID", text: $manualTargetId)
                        .textInputAutocapitalization(.never)
                    TextField("Display name (optional)", text: $manualName)
                    Button("Join Group") {
                        join(
                            targetKind: "external_group",
                            platform: platform,
                            targetId: manualTargetId.trimmingCharacters(in: .whitespacesAndNewlines),
                            targetName: manualName.trimmingCharacters(in: .whitespacesAndNewlines)
                        )
                    }
                    .disabled(busy || manualTargetId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .navigationTitle("Join Group Chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func join(targetKind: String, platform: String, targetId: String, targetName: String) {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.joinBotGroup(bot.id, body: .object([
                    "targetKind": .string(targetKind),
                    "platform": .string(platform),
                    "targetId": .string(targetId),
                    "targetName": .string(targetName.isEmpty ? targetId : targetName),
                    "mode": .string(mode),
                ]))
                await app.bots.refresh(api)
                onJoined()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Create Bot & Create Room Sheets

private struct CreateBotSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var slug = ""
    @State private var avatar = "f:orb:calm"
    @State private var color = BotAvatarColor.defaultHex
    @State private var description = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section("Avatar") {
                    BotAvatarPickerView(avatar: $avatar, color: $color, seed: "new")
                }
                Section("Custom Bot") {
                    TextField("Name (e.g. Research Bot)", text: $name)
                    TextField("Handle / slug (optional)", text: $slug)
                        .textInputAutocapitalization(.never)
                    TextField("Role / description", text: $description, axis: .vertical).lineLimit(2...4)
                    Button("Create Bot") { createCustom() }
                        .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if !app.bots.templates.isEmpty {
                    Section("From Template") {
                        ForEach(app.bots.templates) { tpl in
                            Button {
                                createFromTemplate(tpl.id)
                            } label: {
                                HStack(spacing: 10) {
                                    BotAvatarCircle(avatar: tpl.avatar, fallback: tpl.id, colorHex: tpl.color, size: 28)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(tpl.name).foregroundStyle(Theme.Text.primary)
                                        Text(tpl.summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                    }
                                    Spacer()
                                    Image(systemName: "plus.circle.fill").foregroundStyle(Theme.accent)
                                }
                            }
                            .disabled(busy)
                        }
                    }
                }
            }
            .navigationTitle("New Bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .presentationDetents([.large])
    }

    private func createCustom() {
        guard let api = app.api else { return }
        busy = true
        error = nil
        var body: [String: JSONValue] = [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "description": .string(description.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]
        let s = slug.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { body["slug"] = .string(s) }
        let a = avatar.trimmingCharacters(in: .whitespacesAndNewlines)
        if !a.isEmpty { body["avatar"] = .string(a) }
        let c = color.trimmingCharacters(in: .whitespacesAndNewlines)
        if !c.isEmpty { body["color"] = .string(c) }
        Task {
            defer { busy = false }
            do {
                _ = try await api.createBot(.object(body))
                await app.bots.refresh(api)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func createFromTemplate(_ templateId: String) {
        guard let api = app.api else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                _ = try await api.createBotFromTemplate(templateId)
                await app.bots.refresh(api)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct CreateRoomSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    var onCreated: (String) -> Void

    // A room is a group chat, as in any messenger: a name, which may be
    // left blank, and who is in it; you are always in it, so one bot
    // makes a group of two. No mode: the bots read the room and speak
    // when they have something to add (desktop bots_newroom.go).
    @State private var title = ""
    @State private var picked: [String]  // bot ids, in the order picked
    @State private var busy = false
    @State private var error: String?

    /// preselect: the bot whose "New Room with @slug" opened it.
    init(preselect: String? = nil, onCreated: @escaping (String) -> Void) {
        self.onCreated = onCreated
        _picked = State(initialValue: preselect.map { [$0] } ?? [])
    }

    private var pickedNames: [String] {
        picked.compactMap { id in app.bots.bots.first { $0.id == id && $0.enabled }?.name }
    }

    /// What a blank name becomes: "Designer & Writer".
    private var autoTitle: String { botGroupRoomTitle(pickedNames) }

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Theme.Text.destructive)
                }
                Section {
                    TextField(autoTitle.isEmpty ? botTr("Room name") : autoTitle, text: $title)
                }
                Section("Members") {
                    ForEach(app.bots.bots.filter(\.enabled)) { bot in
                        let selected = picked.contains(bot.id)
                        Button {
                            if selected { picked.removeAll { $0 == bot.id } } else { picked.append(bot.id) }
                        } label: {
                            HStack(spacing: 10) {
                                BotAvatarCircle(avatar: bot.avatar, fallback: bot.slug, colorHex: bot.color, size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(bot.name).foregroundStyle(Theme.Text.primary)
                                    Text("@\(bot.slug)").font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(selected ? Theme.accent : .secondary)
                            }
                        }
                    }
                }
            }
            .navigationTitle("New Room")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { create() }
                        .disabled(busy || pickedNames.isEmpty)
                }
            }
        }
        .presentationDetents([.large])
    }

    private func create() {
        guard let api = app.api else { return }
        busy = true
        error = nil
        let named = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let ids = picked.filter { id in app.bots.bots.contains { $0.id == id && $0.enabled } }
        let body: [String: JSONValue] = [
            "title": .string(named.isEmpty ? autoTitle : named),
            "memberBotIds": .array(ids.map { .string($0) }),
        ]
        Task {
            defer { busy = false }
            do {
                let room = try await api.createRoom(.object(body))
                await app.bots.refresh(api)
                dismiss()
                onCreated(room.threadId)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
