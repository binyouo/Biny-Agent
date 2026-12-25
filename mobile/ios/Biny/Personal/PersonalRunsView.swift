// What Biny is working on right now: the personal agent's background runs
// (routines, work dispatched from the chat) and the herdr chats it handed
// coding work to, opened from the Duo rail. The list is the Mac's
// /api/personal/runs (`runs` + `herdrChats`); it is reloaded when the Mac
// says the personal agent's state changed (`personal_state_changed`, sent
// whenever a run starts, waits or ends, and when a followed chat is taken
// on, let go or changes state), so nothing here polls. A herdr chat's
// status between those comes from the phone's own herdr snapshot, live.

import SwiftUI

/// One row of the running-tasks list: a background run, or a herdr chat
/// Biny follows. Both read in the run's terms: running, waiting, done, failed.
enum PersonalTask: Identifiable, Equatable {
    case run(BackgroundRun)
    case herdr(FollowedHerdrChat)

    var id: String {
        switch self {
        case .run(let r): "run:" + r.id
        case .herdr(let c): "herdr:" + c.paneId
        }
    }

    var status: BackgroundRun.Status {
        switch self {
        case .run(let r): r.status
        case .herdr(let c): Self.status(c)
        }
    }

    /// When it last moved: a run's start, a chat's latest stretch of work.
    var date: Date? {
        switch self {
        case .run(let r): r.startedAt
        case .herdr(let c): c.activeAt ?? c.startedAt
        }
    }

    var isActive: Bool { status == .running || status == .waiting }

    /// herdr's states in the run's terms. A chat that stopped is not finished
    /// (Biny decides that, and lets it go when it is): it sits under Recent.
    /// One whose agent herdr can't read yet was just started, unless it has
    /// been like that a while.
    static func status(_ c: FollowedHerdrChat, now: Date = .now) -> BackgroundRun.Status {
        switch c.status {
        case .working: return .running
        case .blocked: return .waiting
        case .done, .idle: return .done
        case .unknown:
            let since = c.activeAt ?? c.startedAt ?? .distantPast
            return now.timeIntervalSince(since) < 120 ? .running : .done
        }
    }
}

@MainActor @Observable
final class PersonalRunsModel {
    var runs: [BackgroundRun] = []
    /// The herdr chats Biny follows, as the Mac last listed them.
    var herdrChats: [FollowedHerdrChat] = []
    /// The first answer is in (an empty list then means nothing ran).
    var loaded = false
    /// The Mac's Biny predates the personal agent.
    var needsMacUpdate = false

    /// Runs and followed chats, newest first. A chat the phone's herdr
    /// snapshot has takes its status and title from it, live; one herdr
    /// no longer has (while it answers) was closed and is left out.
    func tasks(live agents: AgentsModel?) -> [PersonalTask] {
        let snapshot = agents.flatMap { $0.connected && $0.herdrOnline && !$0.snapshot.panes.isEmpty ? $0.snapshot : nil }
        var out = runs.map(PersonalTask.run)
        for var c in herdrChats {
            if let snapshot {
                guard let pane = snapshot.pane(c.paneId) else { continue }
                c.status = pane.agentStatus
                if let t = pane.turnTitle ?? pane.title, !t.isEmpty { c.title = t }
                c.cwd = pane.cwd ?? c.cwd
            }
            out.append(.herdr(c))
        }
        return out.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
    }

    func load(_ api: BinyAPI?) async {
        guard let api else { return }
        do {
            let a = try await api.personalActivity(limit: 50)
            runs = a.runs
            herdrChats = a.herdrChats
            needsMacUpdate = false
            loaded = true
        } catch let e as APIError where e.status == 404 {
            runs = []
            herdrChats = []
            needsMacUpdate = true
            loaded = true
        } catch {
            // Keep what is shown; the next state change tries again.
        }
    }
}

/// The rail's symbol, with a dot drawn in while runs are in progress (teal,
/// amber when one waits for the user). The rail turns only a plain image into
/// a bar item: a composed view (symbol + overlay) is dropped below the
/// composer, and it draws no `.badge`. So the dot is painted into the image,
/// in the colors of the current appearance.
enum PersonalRunsGlyph {
    static let symbol = "timelapse"

    @MainActor
    static func image(_ tasks: [PersonalTask], scheme: ColorScheme) -> Image {
        let active = tasks.filter(\.isActive)
        guard !active.isEmpty else { return Image(systemName: symbol) }
        let waiting = active.contains { $0.status == .waiting }
        // Only the dot's color and the appearance change the picture.
        let key = "\(waiting)-\(scheme == .dark)"
        if let hit = cache[key] { return hit }
        let made = draw(waiting: waiting, scheme: scheme)
        cache[key] = made
        return made
    }

    @MainActor private static var cache: [String: Image] = [:]

    @MainActor
    private static func draw(waiting: Bool, scheme: ColorScheme) -> Image {
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        let dot = UIColor(waiting ? Theme.Personal.amber : Theme.Personal.teal).resolvedColor(with: traits)
        let ink = UIColor.label.resolvedColor(with: traits)
        let cfg = UIImage.SymbolConfiguration(pointSize: pointSize, weight: .regular)
        guard let sym = UIImage(systemName: symbol, withConfiguration: cfg) else { return Image(systemName: symbol) }
        let size = sym.size
        let d = (size.width * 0.36).rounded()
        let img = UIGraphicsImageRenderer(size: size).image { ctx in
            sym.withTintColor(ink, renderingMode: .alwaysOriginal).draw(at: .zero)
            let r = CGRect(x: size.width - d, y: 0, width: d, height: d)
            // A gap around the dot so it reads as a badge, not a blot.
            ctx.cgContext.setBlendMode(.clear)
            ctx.cgContext.fillEllipse(in: r.insetBy(dx: -1.5, dy: -1.5))
            ctx.cgContext.setBlendMode(.normal)
            dot.setFill()
            ctx.cgContext.fillEllipse(in: r)
        }
        return Image(uiImage: img.withRenderingMode(.alwaysOriginal))
    }

    /// The bar's symbol size, so the dotted image matches its neighbours.
    static let pointSize: CGFloat = 22
}

struct PersonalRunsSheet: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    let model: PersonalRunsModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if !model.loaded {
                        ProgressView().tint(Theme.Personal.muted).frame(maxWidth: .infinity).padding(.top, 60)
                    } else if model.needsMacUpdate {
                        empty("arrow.down.circle", "Update Biny on your Mac",
                              "Background runs show here with Biny v0.4.408 or later on your Mac.")
                    } else {
                        let tasks = model.tasks(live: app.agents)
                        let active = tasks.filter(\.isActive)
                        let recent = tasks.filter { !$0.isActive }
                        if active.isEmpty {
                            empty("checkmark.circle", "Nothing running", "Routines, work you hand to Biny and its herdr chats show here while they run.")
                        } else {
                            section("In progress", active)
                        }
                        if !recent.isEmpty { section("Recent", Array(recent.prefix(30))) }
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.bottom, 24)
            }
            .refreshable { await model.load(app.api) }
            .background(Theme.Personal.page.ignoresSafeArea())
            .navigationTitle("Running Tasks")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private func empty(_ symbol: String, _ title: LocalizedStringKey, _ text: LocalizedStringKey) -> some View {
        VStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 28, weight: .regular)).foregroundStyle(Theme.Personal.muted)
            Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.Personal.ink)
            Text(text).font(.system(size: 13)).foregroundStyle(Theme.Personal.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
        .padding(.horizontal, 16)
    }

    private func section(_ title: LocalizedStringKey, _ tasks: [PersonalTask]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.Personal.mutedOnPage)
                .padding(.leading, 4)
            VStack(spacing: 0) {
                ForEach(Array(tasks.enumerated()), id: \.element.id) { i, task in
                    SwiftUI.Group {
                        switch task {
                        case .run(let run): row(run)
                        case .herdr(let chat): row(chat)
                        }
                    }
                    .overlay(alignment: .bottom) {
                        if i < tasks.count - 1 { Rectangle().fill(Theme.Personal.hairline).frame(height: 0.5) }
                    }
                }
            }
            .padding(.horizontal, 14)
            .personalGlass(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }

    private func row(_ run: BackgroundRun) -> some View {
        rowButton(status: run.status, statusLabel: run.statusLabel, title: run.title, detail: detail(run), opens: run.threadId != nil) {
            guard let id = run.threadId else { return }
            // Over the Biny page, so Back returns to it.
            app.open(threadId: id, push: true)
        }
    }

    private func row(_ chat: FollowedHerdrChat) -> some View {
        let status = PersonalTask.status(chat)
        let label = switch status {
        case .running: String(localized: "Working")
        case .waiting: String(localized: "Needs input")
        default: String(localized: "Stopped")
        }
        let kind = AgentKind(rawValue: chat.agent)
        let title = chat.title.flatMap { $0.isEmpty ? nil : $0 }
            ?? (chat.task.isEmpty ? String(localized: "\(kind?.title ?? chat.agent) is on it") : chat.task)
        return rowButton(status: status, statusLabel: label, title: title, detail: detail(chat, shown: title), opens: true) {
            // The chat itself, over the Biny page.
            app.open(threadId: AgentRoute.pane(chat.paneId), push: true)
        }
    }

    private func rowButton(status: BackgroundRun.Status, statusLabel: String, title: String, detail: String,
                           opens: Bool, open: @escaping () -> Void) -> some View {
        Button {
            guard opens else { return }
            Haptics.selection()
            dismiss()
            open()
        } label: {
            HStack(alignment: .top, spacing: 10) {
                // Re-made on a change, so a chat that starts working again breathes.
                StatusDot(status: status).id(status).padding(.top, 5)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(title)
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Theme.Personal.ink)
                            .lineLimit(2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(statusLabel)
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(StatusDot.tint(status))
                    }
                    Text(detail)
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.Personal.muted)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if opens {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.Personal.muted)
                        .padding(.top, 4)
                }
            }
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressableRow)
        .disabled(!opens)
    }

    private func when(_ d: Date) -> String {
        Calendar.current.isDateInToday(d)
            ? d.formatted(date: .omitted, time: .shortened)
            : d.formatted(date: .abbreviated, time: .shortened)
    }

    /// "Herdr chat · <workspace> · <when> — <what it was asked>", the ask
    /// left out when it is already the title.
    private func detail(_ chat: FollowedHerdrChat, shown title: String) -> String {
        var bits = [String(localized: "Herdr chat")]
        if !chat.workspace.isEmpty { bits.append(chat.workspace) }
        if let d = chat.startedAt { bits.append(when(d)) }
        let head = bits.joined(separator: " · ")
        if !chat.task.isEmpty, chat.task != title { return head + " — " + chat.task }
        return head
    }

    private func detail(_ run: BackgroundRun) -> String {
        var bits = [run.kindLabel]
        if let d = run.startedAt { bits.append(when(d)) }
        let head = bits.joined(separator: " · ")
        let live = run.status == .running || run.status == .waiting ? run.progress : nil
        if let text = run.error ?? run.summary ?? live, !text.isEmpty { return head + " — " + text }
        return head
    }
}

/// A run's state at a glance; a running one breathes.
private struct StatusDot: View {
    let status: BackgroundRun.Status
    @Environment(\.accessibilityReduceMotion) private var still

    static func tint(_ s: BackgroundRun.Status) -> Color {
        switch s {
        case .running: Theme.Personal.teal
        case .waiting: Theme.Personal.amber
        case .failed: Theme.Text.destructive
        case .done, .skipped: Theme.Personal.muted
        }
    }

    var body: some View {
        BreathingDot(color: Self.tint(status), size: 8, breathing: status == .running && !still)
            .accessibilityHidden(true)
    }
}
