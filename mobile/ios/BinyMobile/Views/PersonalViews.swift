import SwiftUI

/// 主页「今日」：今天 / 昨天 / 更早；需要你处理的（等你确认的操作可以直接批准或拒绝，失败的运行），
/// 以及贴回主对话的结论，按上午下午分组，没有新内容的折起来。和电脑端「今日」同一份数据。
struct PersonalTodayView: View {
    enum Day: String, CaseIterable, Identifiable {
        case today = "今天", yesterday = "昨天", earlier = "更早"
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var app
    let topInset: CGFloat
    var onOpenChat: () -> Void
    @State private var day = Day.today
    @State private var showQuiet = false
    @State private var error: String?

    var body: some View {
        PersonalPage(topInset: topInset, error: $error) { overview in
            let content = Self.content(overview, day: day)
            VStack(alignment: .leading, spacing: 10) {
                GlassSegments(items: Day.allCases, selection: $day) { $0.rawValue }
                    .frame(maxWidth: .infinity)
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(title).font(.title3.weight(.semibold))
                    Text("\(content.approvals.count + content.failed.count) 件等你处理 · \(content.results.count) 条结果")
                        .font(.footnote).foregroundStyle(Palette.secondary)
                }
                .padding(.horizontal, 4)
                if !content.approvals.isEmpty || !content.failed.isEmpty {
                    PersonalSection(title: "需要你处理 \(content.approvals.count + content.failed.count)")
                    ForEach(content.approvals) { approval in PersonalApprovalCard(approval: approval, error: $error) }
                    ForEach(content.failed) { run in
                        PersonalRow(icon: "exclamationmark.circle", tint: Palette.red, title: run.title, time: RelativeTime.clock(run.endedAt ?? run.startedAt),
                                    detail: "失败 · \(run.summary ?? "没做完")")
                    }
                }
                ForEach([("下午", content.results.filter { Self.hour($0.createdAt) >= 12 }), ("上午", content.results.filter { Self.hour($0.createdAt) < 12 })], id: \.0) { label, items in
                    if !items.isEmpty {
                        PersonalSection(title: label)
                        ForEach(items) { result in
                            Button(action: onOpenChat) {
                                PersonalRow(icon: Self.icon(result.kind), tint: Palette.secondary, title: result.title,
                                            time: day == .earlier ? RelativeTime.text(result.createdAt) : RelativeTime.clock(result.createdAt), detail: result.content)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                if !content.quiet.isEmpty {
                    Button { withAnimation(.liquid) { showQuiet.toggle() } } label: {
                        Label("还有 \(content.quiet.count) 条没有新内容", systemImage: showQuiet ? "chevron.up" : "chevron.down")
                            .font(.footnote).foregroundStyle(Palette.secondary)
                    }
                    .padding(.horizontal, 4)
                    if showQuiet {
                        ForEach(content.quiet) { result in
                            PersonalRow(icon: "checkmark", tint: Palette.tertiary, title: result.title, time: RelativeTime.clock(result.createdAt), detail: "没有新内容")
                                .opacity(0.7)
                        }
                    }
                }
                if content.approvals.isEmpty && content.failed.isEmpty && content.results.isEmpty && content.quiet.isEmpty {
                    Text(day == .today ? "今天还没有后台结果。例行任务和派到后台的事做完会出现在这里。" : "这一天没有后台结果。")
                        .font(.subheadline).foregroundStyle(Palette.secondary).padding(.horizontal, 4).padding(.top, 8)
                }
            }
        }
        .onChange(of: day) { showQuiet = false }
    }

    private var title: String {
        guard day != .earlier else { return "更早" }
        let date = Calendar.current.date(byAdding: .day, value: day == .today ? 0 : -1, to: .now) ?? .now
        return date.formatted(.dateTime.month(.defaultDigits).day().weekday(.abbreviated).locale(Locale(identifier: "zh_CN")))
    }

    static func content(_ overview: PersonalOverview, day: Day) -> (approvals: [PersonalOverview.Approval], failed: [PersonalOverview.Run], results: [PersonalOverview.Result], quiet: [PersonalOverview.Result]) {
        let inDay: (String) -> Bool = { iso in dayOf(iso) == day }
        return (day == .today ? overview.approvals : [],
                overview.runs.filter { $0.status == "failed" && inDay($0.endedAt ?? $0.startedAt) },
                overview.results.filter { $0.status != "skipped" && inDay($0.createdAt) },
                overview.results.filter { $0.status == "skipped" && inDay($0.createdAt) })
    }

    static func dayOf(_ iso: String) -> Day {
        guard let date = RelativeTime.date(iso) else { return .earlier }
        if Calendar.current.isDateInToday(date) { return .today }
        if Calendar.current.isDateInYesterday(date) { return .yesterday }
        return .earlier
    }

    private static func hour(_ iso: String) -> Int { RelativeTime.date(iso).map { Calendar.current.component(.hour, from: $0) } ?? 0 }
    private static func icon(_ kind: String) -> String {
        switch kind {
        case "task": return "square.stack"
        case "heartbeat": return "bell"
        case "message": return "envelope"
        default: return "calendar.badge.clock"
        }
    }
}

private struct PersonalApprovalCard: View {
    @Environment(AppModel.self) private var app
    let approval: PersonalOverview.Approval
    @Binding var error: String?
    @State private var acting: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("等你确认").font(.footnote).foregroundStyle(Palette.amber)
            Text(approval.title).font(.headline)
            if let detail = [approval.detail, approval.preview, approval.source.map { "来自 \($0)" }].compactMap({ $0 }).joined(separator: " · ").nilIfEmpty {
                Text(detail).font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(3)
            }
            HStack(spacing: 8) {
                if approval.needsConfirmation == true {
                    Text("这一项要在电脑上确认。").font(.footnote).foregroundStyle(Palette.secondary)
                } else {
                    Button("拒绝") { act(approval, approved: false) }.buttonStyle(.bordered)
                    Button { act(approval, approved: true) } label: { Text("批准").foregroundStyle(Palette.onAccent) }.buttonStyle(.borderedProminent)
                }
            }
            .disabled(acting != nil)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.card))
    }

    private func act(_ approval: PersonalOverview.Approval, approved: Bool) {
        acting = approval.requestId
        Task {
            do { try await app.personalAct(["kind": "approval", "projectId": approval.projectId, "requestId": approval.requestId, "approved": approved]); error = nil }
            catch { self.error = error.localizedDescription }
            acting = nil
        }
    }
}

/// 主页「例行任务」：今天的费用、在运行的和等你确认的，后台运行列表，例行任务（开关暂停），点进去看详情。
struct PersonalRoutinesView: View {
    @Environment(AppModel.self) private var app
    let topInset: CGFloat
    var onCreate: () -> Void
    @State private var detail: String?
    @State private var allRuns = false
    @State private var showSessions = false
    @State private var error: String?

    var body: some View {
        if let detail, let routine = app.personalOverview?.routines.first(where: { $0.id == detail }) {
            PersonalRoutineDetail(routine: routine, topInset: topInset) { withAnimation(.liquid) { self.detail = nil } }
        } else {
            list
        }
    }

    private var list: some View {
        PersonalPage(topInset: topInset, error: $error) { overview in
            VStack(alignment: .leading, spacing: 12) {
                (Text("\(overview.routines.count) 项例行任务。").foregroundStyle(Palette.text) + Text("做完会在对话里告诉你。").foregroundStyle(Palette.secondary))
                    .font(.title2.weight(.semibold))
                    .padding(.horizontal, 4)
                HStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("今天").font(.footnote).foregroundStyle(Palette.secondary)
                        Text(personalCost(overview.costToday) ?? "$0").font(.title3.weight(.semibold)).monospacedDigit()
                    }
                    Spacer()
                    Text("\(overview.runs.filter { $0.status == "running" }.count) 个在运行 · \(overview.approvals.count) 件等你确认")
                        .font(.footnote).foregroundStyle(Palette.secondary)
                }
                .padding(16)
                .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.card))
                ForEach(overview.approvals) { approval in PersonalApprovalCard(approval: approval, error: $error) }
                if !overview.runs.isEmpty {
                    PersonalCard(title: "后台运行", action: overview.runs.count > 5 ? (allRuns ? "收起" : "全部") : nil, onAction: { allRuns.toggle() }) {
                        ForEach(allRuns ? overview.runs : Array(overview.runs.prefix(5))) { run in
                            PersonalRunRow(run: run)
                        }
                    }
                }
                PersonalCard(title: "例行任务") {
                    ForEach(overview.routines) { routine in
                        HStack(spacing: 12) {
                            Button { withAnimation(.liquid) { detail = routine.id } } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(routine.name).font(.body.weight(.semibold)).foregroundStyle(Palette.text)
                                    Text(Self.subtitle(routine)).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(2)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if routine.status == "active" || routine.status == "paused" {
                                Toggle("", isOn: Binding(get: { routine.status == "active" }, set: { on in toggle(routine, on: on) }))
                                    .labelsHidden()
                                    .tint(Palette.green)
                                    .accessibilityLabel(routine.status == "active" ? "暂停「\(routine.name)」" : "恢复「\(routine.name)」")
                            }
                        }
                        .padding(.vertical, 10)
                    }
                    HStack {
                        Button("新建", systemImage: "plus", action: onCreate).buttonStyle(.bordered)
                        Text("或者直接在对话里说").font(.footnote).foregroundStyle(Palette.secondary)
                        Spacer()
                        Button("后台会话 \(overview.sessions?.count ?? 0)") { showSessions = true }
                            .font(.footnote).disabled(overview.sessions?.isEmpty != false)
                            .sheet(isPresented: $showSessions) {
                                NavigationStack {
                                    GroupedForm {
                                        ForEach(overview.sessions ?? []) { item in
                                            Button {
                                                showSessions = false
                                                app.open(ChatRoute(projectId: item.projectId, projectName: "Biny", sessionId: item.sessionId, title: item.title))
                                            } label: {
                                                VStack(alignment: .leading) {
                                                    Text(item.title)
                                                    Text(RelativeTime.clock(item.startedAt)).font(.footnote).foregroundStyle(Palette.secondary)
                                                }
                                            }
                                        }
                                    }
                                    .navigationTitle("后台会话")
                                    .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
                                }
                            }
                    }
                    .padding(.vertical, 10)
                }
            }
        }
    }

    private func toggle(_ routine: PersonalOverview.Routine, on: Bool) {
        Task {
            do { try await app.personalAct(["kind": "routine", "projectId": routine.projectId, "automationId": routine.automationId, "action": on ? "resume" : "pause"]); error = nil }
            catch { self.error = error.localizedDescription }
        }
    }

    static func subtitle(_ routine: PersonalOverview.Routine) -> String {
        let state: String? = switch routine.status {
        case "paused": "已暂停"
        case "active": routine.runs.isEmpty && routine.lastFireAt == nil ? "尚未运行" : routine.nextFireAt.map { "下次 \(RelativeTime.text($0))" }
        default: "已结束"
        }
        return [routine.scheduleText, routine.endText, state].compactMap { $0 }.joined(separator: " · ")
    }
}

/// 例行任务详情：哪天在哪条对话里建的、时间、结束条件、每次做什么，立即运行 / 暂停 / 删除，最近几次运行和花费。
struct PersonalRoutineDetail: View {
    @Environment(AppModel.self) private var app
    let routine: PersonalOverview.Routine
    let topInset: CGFloat
    var onBack: () -> Void
    @State private var error: String?
    @State private var deleting = false
    @State private var acting = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Button(action: onBack) { Label("例行任务", systemImage: "chevron.left").font(.subheadline) }
                    .foregroundStyle(Palette.secondary)
                Text(routine.name).font(.title2.weight(.bold))
                if let from { Text(from).font(.subheadline).foregroundStyle(Palette.secondary) }
                VStack(spacing: 0) {
                    cell("时间", [routine.scheduleText, routine.status == "active" ? routine.nextFireAt.map { "下次 \(RelativeTime.text($0))" } : routine.status == "paused" ? "已暂停" : "已结束"].compactMap { $0 }.joined(separator: " · "))
                    Divider().overlay(Palette.hairline)
                    cell("结束", routine.endText ?? "不会自己结束；做到了 Biny 会告诉你并删掉它")
                    Divider().overlay(Palette.hairline)
                    cell("运行", "个人助手的文件夹 · 结果贴回主对话")
                }
                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.card))
                VStack(alignment: .leading, spacing: 4) {
                    Text("每次做什么").font(.footnote).foregroundStyle(Palette.secondary)
                    Text(routine.prompt).font(.subheadline)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Palette.card))
                HStack(spacing: 10) {
                    Button("立即运行", systemImage: "play.fill") { act("run") }.buttonStyle(.bordered).disabled(routine.status != "active")
                    if routine.status == "active" || routine.status == "paused" {
                        Button(routine.status == "active" ? "暂停" : "恢复") { act(routine.status == "active" ? "pause" : "resume") }.buttonStyle(.bordered)
                    }
                }
                .disabled(acting)
                PersonalSection(title: "最近运行")
                if routine.runs.isEmpty {
                    Text("还没有运行过。").font(.subheadline).foregroundStyle(Palette.secondary)
                }
                ForEach(routine.runs) { run in
                    HStack(alignment: .firstTextBaseline) {
                        Text(run.status == "completed" ? "\(run.summary ?? "完成")\(run.told == true ? " · 告诉了你" : "")" : "\(run.statusText)\(run.summary.map { " · \($0)" } ?? "")")
                            .font(.subheadline).lineLimit(2)
                            .foregroundStyle(run.quiet == true ? Palette.secondary : Palette.text)
                        Spacer()
                        Text(RelativeTime.text(run.startedAt)).font(.footnote).foregroundStyle(Palette.secondary)
                        if let cost = personalCost(run.costUsd) { Text(cost).font(.footnote).monospacedDigit().foregroundStyle(Palette.tertiary) }
                    }
                    .padding(.vertical, 6)
                }
                Button("删除例行任务", role: .destructive) { deleting = true }
                        .frame(maxWidth: .infinity)
                    .padding(.top, 8)
                if let error { Text(error).font(.footnote).foregroundStyle(Palette.red) }
            }
            .padding(.horizontal, 16)
            .padding(.top, topInset + 8)
            .padding(.bottom, 40)
            .readableWidth()
        }
        .confirmationDialog("删除「\(routine.name)」？", isPresented: $deleting, titleVisibility: .visible) {
            Button("删除例行任务", role: .destructive) { act("delete") }
        }
    }

    /// 「12 月 7 日你在主对话里让 Biny 建的」。
    private var from: String? {
        if routine.checkIn { return "在设置里打开「主动问候」时建的" }
        guard let source = routine.source, let date = RelativeTime.date(source.createdAt) else { return nil }
        let day = date.formatted(.dateTime.month(.defaultDigits).day().locale(Locale(identifier: "zh_CN")))
        let place = source.sessionId == nil ? "" : source.sessionId == app.personalSessionId ? "在主对话里" : "在一条对话里"
        return "\(day)你\(place)让 Biny 建的"
    }

    private func cell(_ key: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(key).foregroundStyle(Palette.secondary).frame(width: 44, alignment: .leading)
            Text(value).frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.subheadline)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private func act(_ action: String) {
        acting = true
        Task {
            do {
                try await app.personalAct(["kind": "routine", "projectId": routine.projectId, "automationId": routine.automationId, "action": action])
                error = nil
                if action == "delete" { onBack() }
            } catch { self.error = error.localizedDescription }
            acting = false
        }
    }
}

/// 后台运行一行：标题、状态、类型 · 时间 · 费用 — 摘要。进行中的派发可以停下。
struct PersonalRunRow: View {
    @Environment(AppModel.self) private var app
    let run: PersonalOverview.Run

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(run.title).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer()
                    Text(run.statusText).font(.footnote).foregroundStyle(tint)
                }
                Text(detail).font(.footnote).foregroundStyle(Palette.secondary).lineLimit(2)
            }
            if run.kind == "dispatch" && run.active {
                Button("停止") { Task { try? await app.personalAct(["kind": "stop-run", "runId": run.id]) } }
                    .buttonStyle(.bordered).controlSize(.small)
            }
        }
        .padding(.vertical, 10)
        .opacity(run.quiet == true ? 0.7 : 1)
    }

    private var detail: String {
        let time = run.active ? RelativeTime.text(run.startedAt) : RelativeTime.text(run.endedAt ?? run.startedAt)
        let head = [run.kindText, time, personalCost(run.costUsd)].compactMap { $0 }.joined(separator: " · ")
        return run.summary.map { "\(head) — \($0)" } ?? head
    }

    private var tint: Color {
        switch run.status {
        case "running": return Palette.accent
        case "waiting": return Palette.amber
        case "failed": return Palette.red
        case "completed": return Palette.moss
        default: return Palette.secondary
        }
    }
}

/// 两页共用的外框：读取汇总、下拉刷新，旧版电脑和读取失败时给出说明。
private struct PersonalPage<Content: View>: View {
    @Environment(AppModel.self) private var app
    let topInset: CGFloat
    @Binding var error: String?
    @ViewBuilder var content: (PersonalOverview) -> Content

    var body: some View {
        Group {
            if !app.hostPersonalPages {
                ContentUnavailableView("需要更新电脑端", systemImage: "arrow.down.circle",
                                       description: Text("这台电脑上的 Biny 还没有「今日」和「例行任务」，更新后就能在手机上看。"))
            } else if let overview = app.personalOverview {
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        content(overview)
                        if let error { Text(error).font(.footnote).foregroundStyle(Palette.red) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, topInset + 8)
                    .padding(.bottom, 40)
                    .readableWidth()
                }
                .refreshable { await load() }
            } else if let error {
                ContentUnavailableView { Label("无法读取", systemImage: "exclamationmark.triangle") } description: { Text(error) }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: app.connectionGeneration) { await load() }
    }

    private func load() async {
        guard app.phase == .connected else { return }
        do { try await app.refreshPersonal(); error = nil } catch { self.error = error.localizedDescription }
    }
}

private struct PersonalSection: View {
    let title: String
    var body: some View {
        Text(title).font(.footnote.weight(.medium)).foregroundStyle(Palette.secondary).padding(.horizontal, 4).padding(.top, 8)
    }
}

private struct PersonalRow: View {
    let icon: String
    let tint: Color
    let title: String
    let time: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).font(.subheadline).foregroundStyle(tint)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Palette.control))
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
                    Spacer()
                    Text(time).font(.footnote).foregroundStyle(Palette.secondary)
                }
                Text(detail).font(.subheadline).foregroundStyle(Palette.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 6)
        .padding(.horizontal, 4)
        .contentShape(Rectangle())
    }
}

private struct PersonalCard<Content: View>: View {
    let title: String
    var action: String?
    var onAction: () -> Void = {}
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(title).font(.subheadline.weight(.semibold))
                Spacer()
                if let action { Button(action, action: onAction).font(.footnote) }
            }
            .padding(.vertical, 8)
            content
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.card))
    }
}

/// 消息下方的表情和「添加回应」。只在个人助手主对话里显示；点一下已有的表情就是删掉它。
struct ReactionRow: View {
    let messageId: String?
    let reactions: [MessageReaction]
    let fromUser: Bool
    let model: SessionModel
    @State private var picking = false

    var body: some View {
        if let messageId {
            HStack(spacing: 4) {
                ForEach(reactions, id: \.emoji) { reaction in
                    Button { Task { await model.react(messageId: messageId, emoji: reaction.emoji, remove: true) } } label: {
                        Text(reaction.emoji).font(.footnote)
                            .padding(.horizontal, 7).frame(height: 24)
                            .background(Capsule().fill(Palette.card))
                            .overlay(Capsule().strokeBorder(reaction.by == "user" ? Palette.secondary.opacity(0.6) : Palette.controlBorder, lineWidth: 0.75))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(reaction.emoji)，\(reaction.by == "assistant" ? "Biny 加的" : "你加的")，点一下删掉")
                }
                Button { picking = true } label: {
                    Image(systemName: "face.smiling").font(.footnote).foregroundStyle(Palette.tertiary)
                        .padding(.horizontal, 7).frame(height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("添加回应")
                .popover(isPresented: $picking) { picker(messageId).presentationCompactAdaptation(.popover) }
            }
            .frame(maxWidth: .infinity, alignment: fromUser ? .trailing : .leading)
        }
    }

    private func picker(_ messageId: String) -> some View {
        let present = Set(reactions.map(\.emoji))
        return LazyVGrid(columns: Array(repeating: GridItem(.fixed(36), spacing: 4), count: 5), spacing: 4) {
            ForEach(ReactionLibrary.items, id: \.emoji) { item in
                Button {
                    picking = false
                    Task { await model.react(messageId: messageId, emoji: item.emoji, remove: present.contains(item.emoji)) }
                } label: {
                    Text(item.emoji).font(.title3).frame(width: 36, height: 36)
                        .background(RoundedRectangle(cornerRadius: 9).fill(present.contains(item.emoji) ? Palette.controlActive : .clear))
                }
                .buttonStyle(.plain)
                .disabled(!present.contains(item.emoji) && reactions.count >= ReactionLibrary.limit)
                .accessibilityLabel(item.meaning.map { "\(item.emoji) \($0)" } ?? item.emoji)
            }
        }
        .padding(10)
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
