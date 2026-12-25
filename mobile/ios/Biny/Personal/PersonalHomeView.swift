// Home: one long-lived conversation with Biny, opened first. Over it
// floats a small header: Biny herself in the middle (her face and name,
// the way a chat shows who you are talking to), search on the left
// (every other chat and project), and on the right her Routines and
// "About you" (what Biny remembers).

import SwiftUI

enum PersonalRoute {
    /// The full chat list, pushed from the search circle.
    static let threads = "biny-route:threads"
    static let memory = "biny-route:memory"
    /// The conversation as a page beside the list (an iPad, a Duo), where
    /// the list rather than the conversation is home.
    static let home = "biny-route:home"
    /// The chats Biny started in the background, kept off the main list.
    static let sessions = "biny-route:sessions"
    /// Deleted chats, kept on the Mac for 30 days.
    static let trash = "biny-route:trash"
    /// Chats archived on the computer (`metadata.gtdStatus` "archived"),
    /// kept off Chats and Projects as the desktop keeps them.
    static let archived = "biny-route:archived"

    static func isPersonalPage(_ id: String) -> Bool { id == threads || id == memory || id == home || id == sessions || id == trash || id == archived }
}

enum PersonalTab: Hashable {
    case chat, today, routines

    /// "Today" the page, 今日; the day itself ("Today", 今天) is another word.
    static var todayTitle: String { String(localized: "Today (tab)", defaultValue: "Today") }
}

/// Which thread is "the" conversation, per paired Mac.
enum PersonalThread {
    private static func key(_ pairingId: String?) -> String { "personal.thread.\(pairingId ?? "none")" }
    static func stored(for pairingId: String?) -> String? { Stored.string(key(pairingId)) }
    static func store(_ id: String, for pairingId: String?) { UserDefaults.standard.set(id, forKey: key(pairingId)) }

    /// The first time, home opens a draft: the Mac gets the conversation
    /// with the first message sent in it, not when the app opens (an
    /// opened-and-closed app left an empty untitled chat in the Mac's
    /// sidebar). One draft id per Mac, kept for the run, so a rebuilt home
    /// (pairing, size class) finds the same draft.
    @MainActor private static var drafts: [String: String] = [:]
    /// Drafts the Mac has made, to their real ids.
    @MainActor private static var made: [String: String] = [:]

    @MainActor static func draftId(for pairingId: String?) -> String {
        let k = key(pairingId)
        if let id = drafts[k] { return id }
        let id = "draft-\(UUID().uuidString)"
        drafts[k] = id
        return id
    }

    /// The conversation was on the list and is not any more (deleted on
    /// the Mac?): only then is it worth asking about. One the list never
    /// shows (a WeChat or Telegram chat, which the Mac leaves off it) was
    /// asked about on every move of the list, and the list moves with
    /// every reply in any chat.
    static func leftList(_ id: String, old: [String], new: [String]) -> Bool {
        !id.hasPrefix("draft-") && old.contains(id) && !new.contains(id)
    }

    /// Whether the conversation `id` is on the list: all the home needs of
    /// it, so the home is not worked out again on every move of the list
    /// (postmortem/380).
    struct Listed: Equatable {
        var id: String?
        var present: Bool
    }

    /// `leftList` for the same conversation, from what the home watches.
    static func leftList(_ old: Listed, _ new: Listed) -> Bool {
        guard let id = new.id, old.id == id else { return false }
        return leftList(id, old: old.present ? [id] : [], new: new.present ? [id] : [])
    }

    /// `id`'s model; a draft's stores its real id once it is made, and a
    /// page that still holds the draft's id after that (its model let go
    /// with a tab switch) gets the real conversation, not a new draft.
    @MainActor static func model(_ app: AppModel, _ id: String) -> ThreadModel {
        guard id.hasPrefix("draft-") else { return app.threadModel(for: id) }
        if let real = made[id] { return app.openThreadModel(id) ?? app.threadModel(for: real) }
        return app.lazyDraftModel(id, title: "Biny") { m in
            let pairing = app.pairing?.id
            m.onCreated = { t in
                made[id] = t.id
                store(t.id, for: pairing)
            }
        }
    }
}

struct PersonalColumnButton {
    let symbol: String
    let label: LocalizedStringKey
    let action: () -> Void
}

struct PersonalHomeView: View {
    @AppEnvironment private var app
    @Environment(\.colorScheme) private var colorScheme
    /// nil beside the list (an iPad, a Duo): the list is already on show.
    var onSearch: (() -> Void)?
    /// Where the chat list grows from when search opens it, and shrinks back to.
    var searchZoom: Namespace.ID?
    var onMemory: () -> Void
    /// Beside the list, the column's own button (show or hide the list, or
    /// back to it on a folded Duo) in search's place: the page has no
    /// navigation bar there either, so Biny floats over the conversation
    /// the same as on a phone.
    var columnButton: PersonalColumnButton?
    @State private var tab: PersonalTab = .chat
    /// iPhone Duo held sideways stands the navigation bar up along the
    /// right edge. There Chat | Routines go down that rail, like the list's
    /// buttons do, instead of floating under Biny.
    @State private var rail = false
    /// Pairing another computer, from the device menu in the header.
    @State private var addingMac = false
    @State private var threadId: String?
    /// Whether `threadId` is on the list, read through a selector: the
    /// list moves with every reply in any chat, and reading it here worked
    /// the whole home out again each time (postmortem/380).
    @State private var listed = ObservedSelector<String?, PersonalThread.Listed>()
    private var listedNow: PersonalThread.Listed {
        let app = app, id = threadId
        return listed(id) { PersonalThread.Listed(id: id, present: id.map { id in app.threads.contains { $0.id == id } } ?? false) }
    }
    @State private var failed: String?
    @State private var runs = PersonalRunsModel()
    @State private var showRuns = false
    @State private var showBots = false
    @State private var today = PersonalTodayModel()
    @State private var lastPat: Date?
    /// Her past conversations, for Past Chats in her face's menu.
    @State private var past: [PersonalPastThread] = []

    var body: some View {
        BodyStats.personalHome &+= 1
        return ZStack {
            Theme.Personal.page.ignoresSafeArea()
            if let threadId {
                let model = PersonalThread.model(app, threadId)
                ChatView(model: model)
                    .environment(\.personalChat, true)
                    .environment(\.chatOnShow, tab == .chat)
                    .id(threadId)
                    .opacity(tab == .chat ? 1 : 0)
                    .allowsHitTesting(tab == .chat)
                    .accessibilityHidden(tab != .chat)
            } else if tab == .chat {
                starting
            }
            if tab == .today {
                TodayView(model: today, open: openToday)
                    .transition(.opacity)
            } else if tab == .routines {
                RoutinesView { withAnimation(Motion.snappy) { tab = .chat } }
                    .transition(.opacity)
            }
        }
        .onChange(of: tab) { old, now in
            if old == .chat && now != .chat {
                hideKeyboard()
            }
        }
        .personalHeader { header }
        .toolbar(rail ? .visible : .hidden, for: .navigationBar)
        .toolbar {
            if rail {
                // One group, one pane of glass down the rail.
                ToolbarItemGroup(placement: .topBarTrailing) {
                    railButton(.chat, "Chat", symbol: "bubble.left.and.bubble.right")
                    railButton(.today, LocalizedStringKey(PersonalTab.todayTitle), symbol: "sun.max")
                    railButton(.routines, "Routines", symbol: "alarm")
                    Button {
                        Haptics.selection()
                        showBots = true
                    } label: {
                        Image(systemName: "person.2")
                    }
                    .accessibilityLabel("Bots & Rooms")
                    runsButton
                    Button(action: onMemory) { Image(systemName: "person") }
                        .accessibilityLabel("About you")
                }
            }
        }
        .addMacSheet($addingMac)
        .sheet(isPresented: $showBots) {
            BotsDirectorySheet()
        }
        .sheet(isPresented: $showRuns) {
            PersonalRunsSheet(model: runs)
                .presentationDetents([.medium, .large])
                .presentationBackground(Theme.Personal.page)
        }
        // A state change from the Mac (a run started, waits or ended) or coming
        // back online reloads the list behind the header's entry.
        .task(id: RunsKey(rail: rail, online: app.status.isOnline, tick: app.personalTick)) {
            guard app.status.isOnline else { return }
            await runs.load(app.api)
        }
        .background(RailProbe(rail: $rail))
        // A shortcut or widget wants the personal conversation (to type, listen
        // or send): off Routines / Today and the runs sheet, onto the chat.
        .onAppear { takePersonalIntent(app.composerIntent) }
        .onChange(of: app.composerIntent) { _, intent in takePersonalIntent(intent) }
        .task(id: ResolveKey(loaded: app.threadsLoaded, online: app.status.isOnline, pairing: app.pairing?.id)) { await resolve() }
        // A draft's model takes its real id with the first send: that id
        // is the one to register as the main conversation.
        .task(id: SyncKey(threadId: liveId, online: app.status.isOnline)) { await syncMain() }
        .task(id: PastKey(threadId: threadId, online: app.status.isOnline)) {
            guard app.status.isOnline, let api = app.api else { return }
            if let list = try? await api.personalPast() { past = list }
        }
        // New Chat or a past one, from her face or her row in the list.
        .onReceive(NotificationCenter.default.publisher(for: PersonalMain.changed)) { n in
            guard let id = n.object as? String else { return }
            failed = nil
            withAnimation(Motion.snappy) { tab = .chat }
            threadId = id
        }
        .onChange(of: listedNow) { old, now in
            // Missing from a list is not proof it was deleted: a refresh
            // that started before it was created comes back without it.
            // resolve() asks the Mac about this one thread first.
            if app.threadsLoaded, PersonalThread.leftList(old, now) {
                Task { await resolve() }
            }
        }
        #if DEBUG
        .task {
            switch ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] {
            case "routines", "routine", "rules": tab = .routines
            case "today": tab = .today
            case "memory": onMemory()
            case "runs": showRuns = true
            case "chats": onSearch?()
            default: break
            }
            if let seed = ProcessInfo.processInfo.environment["BINY_DEV_TODAY"] { today.devSeed(Self.devToday(seed)) }
            // BINY_DEV_TODAY_OPEN=<row id>: tap that row once the page has it.
            if let id = ProcessInfo.processInfo.environment["BINY_DEV_TODAY_OPEN"] {
                for _ in 0..<100 {
                    let rows = (today.page?.attention ?? []) + (today.page?.items ?? [])
                    if let row = rows.first(where: { $0.id == id }) {
                        try? await Task.sleep(for: .seconds(2))
                        return openToday(row)
                    }
                    try? await Task.sleep(for: .milliseconds(200))
                }
            }
        }
        // BINY_DEV_PERSONAL_FILL=N: N made-up exchanges in the conversation,
        // with no pairing, to look the header over with rows scrolling under it.
        .task(id: threadId) {
            let fill = ProcessInfo.processInfo.environment["BINY_DEV_PERSONAL_FILL"] ?? ""
            guard fill == "run" || Int(fill) != nil else { return }
            guard let threadId else { return threadId = PersonalThread.draftId(for: app.pairing?.id) }
            if fill == "run" {
                // BINY_DEV_PERSONAL_FILL=run: a herdr chat's report, the
                // files it sent and a few quick lines, then one after a
                // quiet hour: one time stamp per run of messages.
                func row(_ id: String, _ minutesAgo: Double, _ role: String, _ text: String?, _ meta: JSONValue = [:]) -> ChatMessage? {
                    let iso = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
                    let parts: [JSONValue] = text.map { [["type": "text", "text": .string($0)]] } ?? []
                    return ChatMessage(["id": .string(id), "threadId": .string(threadId), "createdAt": .string(iso), "metadata": meta,
                                        "message": ["role": .string(role), "parts": .array(parts)]])
                }
                func file(_ name: String, _ about: String) -> JSONValue {
                    ["endResources": [["type": "file", "path": .string("/Users/me/hunch/screenshots/\(name)"), "title": .string(name), "description": .string(about)]]]
                }
                let herdr: JSONValue = ["personal": ["type": "message", "runId": "r1", "kind": "dispatch", "status": "done", "title": "herdr · hunch"]]
                let rows = [
                    row("r0", 75, "user", "Re-record the three Hunch clips in the new teal"),
                    row("r1", 74, "assistant", "On it: handed to the hunch chat."),
                    row("r2", 9, "assistant", "Hunch is done: the three clips are re-recorded in the teal theme, 32.8/34.8/42.2 s, all in screenshots/.", herdr),
                    row("r3", 8.6, "assistant", nil, file("01-guess.mp4", "01 Guessing")),
                    row("r4", 8.5, "assistant", nil, file("02-scan-menu.mp4", "02 Menu translated in place")),
                    row("r5", 8.5, "assistant", nil, file("03-progress.mp4", "03 Words and progress")),
                    row("r6", 7, "user", "Nice. Push it"),
                    row("r7", 6.5, "assistant", "Pushed."),
                    row("r8", 6, "user", "And the dark stats?"),
                    row("r9", 5.5, "assistant", "Still close in dark mode; theme-dark-stats.png shows it."),
                ].compactMap { $0 }
                PersonalThread.model(app, threadId).devSeed(thread: ChatThread(["id": .string(threadId), "title": "Biny"])!, messages: rows, generating: false)
                return
            }
            let n = Int(fill) ?? 0
            let rows: [JSONValue] = (0..<n).flatMap { i -> [JSONValue] in
                let at = Date().addingTimeInterval(-Double(n - i) * 300)
                let iso = JSONValue.string(ISO8601DateFormatter().string(from: at))
                return [
                    ["id": .string("pu\(i)"), "threadId": .string(threadId), "createdAt": iso, "message": ["role": "user", "parts": [
                        ["type": "text", "text": .string(i % 2 == 0 ? "Can you check why the build is slow today?" : "Move my 3pm call to tomorrow morning")],
                    ]]],
                    ["id": .string("pa\(i)"), "threadId": .string(threadId), "createdAt": iso, "message": ["role": "assistant", "parts": [
                        ["type": "text", "text": .string(String(repeating: "Done. The cache was cold after the toolchain update, so the first build compiled everything again; the next one takes a minute. ", count: 1 + i % 3))],
                    ]]],
                ]
            }
            PersonalThread.model(app, threadId).devSeed(thread: ChatThread(["id": .string(threadId), "title": "Biny"])!,
                                                        messages: rows.compactMap(ChatMessage.init), generating: false)
        }
        #endif
    }

    private struct ResolveKey: Equatable { let loaded: Bool; let online: Bool; let pairing: String? }
    private struct RunsKey: Equatable { let rail: Bool; let online: Bool; let tick: Int }
    private struct SyncKey: Equatable { let threadId: String?; let online: Bool }
    private struct PastKey: Equatable { let threadId: String?; let online: Bool }

    private func takePersonalIntent(_ intent: PendingIntent?) {
        guard let intent, !intent.expired, intent.action.targetsPersonal else { return }
        showRuns = false
        showBots = false
        if tab != .chat { withAnimation(Motion.snappy) { tab = .chat } }
    }

    /// The conversation's server id: a draft's once its row exists.
    private var liveId: String? {
        guard let threadId else { return nil }
        return threadId.hasPrefix("draft-") ? PersonalThread.model(app, threadId).threadId : threadId
    }

    /// The Mac's personal agent reports background results into one main
    /// conversation; it should be this one. If the Mac already has a main
    /// conversation that still exists (set from another phone or the Mac
    /// itself), home follows it, so every device reads the same place.
    /// A Mac without the personal agent (404) is left alone.
    private func syncMain() async {
        guard let id = liveId, !id.hasPrefix("draft-"), app.status.isOnline, let api = app.api else { return }
        guard let overview = try? await api.personalOverview() else { return }
        let pairing = app.pairing?.id
        if let main = overview.threadId, main != id {
            var exists = app.threads.contains(where: { $0.id == main })
            if !exists { exists = await api.threadExists(main) }
            if exists {
                PersonalThread.store(main, for: pairing)
                threadId = main
                return
            }
        }
        if overview.threadId != id { _ = try? await api.setPersonalMain(id) }
    }

    private var starting: some View {
        VStack(spacing: 10) {
            if let failed {
                Text("Couldn't start the conversation").font(.headline).foregroundStyle(Theme.Personal.ink)
                Text(failed).font(.subheadline).foregroundStyle(Theme.Personal.muted).multilineTextAlignment(.center)
                Button("Try Again") { Task { await resolve() } }
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.Personal.onPrimary)
                    .padding(.horizontal, 20)
                    .frame(height: 44)
                    .background(Theme.Personal.primary, in: Capsule())
                    .buttonStyle(.pressable)
                    .padding(.top, 6)
            } else {
                ProgressView().tint(Theme.Personal.muted)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Open the stored conversation straight away; once the thread list is
    /// in, make sure it still exists, and create it the first time.
    private func resolve() async {
        let pairing = app.pairing?.id
        let stored = PersonalThread.stored(for: pairing)
        if threadId == nil, let stored { threadId = stored }
        guard app.threadsLoaded else { return }
        if let stored, app.threads.contains(where: { $0.id == stored }) {
            threadId = stored
            return
        }
        guard app.status.isOnline, let api = app.api else { return }
        if let stored {
            // Only the Mac saying "no such thread" means it is gone; any
            // other failure keeps the conversation we have.
            switch await api.probeThread(stored) {
            case true?:
                threadId = stored
                return
            case nil:
                return
            case false?:
                break
            }
            guard PersonalThread.stored(for: pairing) == stored else { return await resolve() }
            threadId = nil
        }
        // The Mac may already have a main conversation: use it rather than
        // starting a second one.
        if let main = try? await api.personalOverview()?.threadId, main != stored, await api.threadExists(main) {
            PersonalThread.store(main, for: pairing)
            failed = nil
            threadId = main
            return
        }
        failed = nil
        threadId = PersonalThread.draftId(for: pairing)
    }

    /// A Today row opens what the run left: its message in the conversation
    /// (paged in if it is days back), else the herdr chat or the run's own
    /// thread, over this page.
    private func openToday(_ row: PersonalTodayRow) {
        Haptics.selection()
        let main = threadId
        if let messageId = row.messageId, let main, row.threadId == nil || row.threadId == liveId || row.threadId == main {
            withAnimation(Motion.snappy) { tab = .chat }
            Task {
                // The conversation lays out (and settles at its end) first.
                try? await Task.sleep(for: .milliseconds(450))
                if await PersonalThread.model(app, main).reveal(messageId) { return }
                openElsewhere(row)
            }
            return
        }
        openElsewhere(row)
    }

    private func openElsewhere(_ row: PersonalTodayRow) {
        if let pane = row.herdrPaneId {
            app.open(threadId: AgentRoute.pane(pane), push: true)
        } else if let id = row.runThreadId, id != threadId {
            app.open(threadId: id, push: true)
        } else {
            Haptics.notify(.warning)
        }
    }

    /// A double tap on her face: she checks in now, the same turn as her
    /// "Check in" routine (Discord: Alex, "在主页双击 biny 的头像可以触发一次
    /// check in"). One at a time: taps while one is starting only get the face.
    private func pat() {
        // The line in the conversation comes at once, whatever she then does.
        if let threadId {
            let now = Date()
            PersonalPats.shared.add(threadId, at: now)
            if let api = app.api { Task { try? await api.pat(threadId, at: now) } }
        }
        if let lastPat, Date().timeIntervalSince(lastPat) < 15 { return }
        guard app.status.isOnline, let api = app.api, !(threadId.map { PersonalThread.model(app, $0).isGenerating } ?? false) else { return }
        lastPat = Date()
        Task {
            // Check-ins switched off: no routine to run, a pat is just a pat.
            guard let job = try? await api.routines().first(where: { $0.checkIn }) else { return }
            do {
                try await api.runRoutineNow(job.id)
            } catch {
                lastPat = nil
                Haptics.notify(.warning)
            }
        }
    }

    private var runsButton: some View {
        PersonalRunsButton(runs: runs, show: $showRuns)
    }

    private func railButton(_ t: PersonalTab, _ label: LocalizedStringKey, symbol: String) -> some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { tab = t }
        } label: {
            Image(systemName: tab == t ? symbol + ".fill" : symbol)
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(tab == t ? .isSelected : [])
    }

    /// Her face over the conversation: a contact photo's size, not a
    /// portrait, so the header (and the blur under it) leaves the rows room.
    static let badge: CGFloat = 72

    /// One compact block: the side buttons on her face's centre line, the
    /// switch pinned to the bottom of her disc rather than hanging a gap
    /// under it, so the header is her face plus the switch and nothing
    /// else (106pt, from 124).
    private var header: some View {
        ZStack(alignment: Alignment(horizontal: .center, vertical: .personalFace)) {
            HStack(spacing: 8) {
                if let onSearch {
                    SearchButton(action: onSearch)
                        .zoomSource(PersonalRoute.threads, in: searchZoom)
                    if app.pairings.count > 1 {
                        // Whose Biny this is: another computer's, from here.
                        Menu {
                            MacSwitcherItems { addingMac = true }
                        } label: {
                            Image(systemName: "desktopcomputer")
                                .font(.system(size: 17, weight: .medium))
                                .foregroundStyle(Theme.Personal.ink)
                                .frame(width: 44, height: 44)
                                .personalGlass(Circle())
                                .contentShape(Circle())
                        }
                        .accessibilityLabel(app.switcherTitle ?? String(localized: "Devices"))
                    }
                } else if let columnButton, !rail {
                    // On the rail the bar's own back button does this.
                    GlassCircleButton(symbol: columnButton.symbol, label: columnButton.label, action: columnButton.action)
                }
                Spacer(minLength: 0)
                if !rail {
                    if app.settings.companion {
                        PersonalRunsButton(runs: runs, show: $showRuns, glass: true)
                    }
                    PersonalMoreButton(
                        runs: runs,
                        includeRuns: !app.settings.companion,
                        showWorkspace: tab == .chat && threadId != nil,
                        onRuns: { showRuns = true },
                        onWorkspace: {
                            if let threadId { PersonalThread.model(app, threadId).workspace.sheetRequested = true }
                        },
                        onBots: { showBots = true },
                        onMemory: onMemory
                    )
                }
            }
            // Level with her face.
            .alignmentGuide(.personalFace) { $0[VerticalAlignment.center] }
            // She is the top of the page; the switch sits on the bottom of
            // her disc (over its last few points, clear of her face).
            VStack(spacing: -Self.switchTuck) {
                // Companion persona off on the Mac: no face and no pat, the
                // switch alone on the side buttons' line (Discord: flydreamu2).
                if app.settings.companion {
                    let model = threadId.map { PersonalThread.model(app, $0) }
                    MascotBadge(model: model, size: Self.badge, onPat: pat)
                        // Held, the chat's menu, as her card's on the desktop.
                        .contentShape(.contextMenuPreview, Circle())
                        .contextMenu { PersonalChatMenu(threadId: threadId, past: past) }
                        .overlay(alignment: .topLeading) {
                            // Bottom left on her disc's top right rim, clear of her hair.
                            PersonalMurmurBubble(active: model?.isGenerating ?? false)
                                .frame(width: 0, height: 0, alignment: .bottomLeading)
                                .offset(x: Self.badge * 0.8, y: Self.badge * 0.2)
                        }
                        .alignmentGuide(.personalFace) { $0[VerticalAlignment.center] }
                }
                if !rail { PersonalTabSwitch(tab: $tab) }
            }
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, 2)
        .padding(.bottom, 2)
    }
}

/// How far the switch overlaps the bottom of her disc.
private extension PersonalHomeView {
    static let switchTuck: CGFloat = 4
}

private extension VerticalAlignment {
    /// The header's centre line: her face's centre, which the side buttons share.
    enum PersonalFace: AlignmentID {
        static func defaultValue(in d: ViewDimensions) -> CGFloat { d[VerticalAlignment.center] }
    }
    static let personalFace = VerticalAlignment(PersonalFace.self)
}

/// Chat | Today | Routines: the system's segmented switch, as Recents |
/// Projects | GTD on the list, so it answers a touch the same way: the
/// glass lens swells under the finger and slides along with it, and the
/// page follows where it lets go (Discord: Been, "Chat Today Routines 的
/// 触碰逻辑没有参考 Recents Projects GTD 的玻璃触碰逻辑"). Floating over
/// the conversation, it sits on a frosted capsule of its own.
private struct PersonalTabSwitch: View {
    @Binding var tab: PersonalTab
    /// Where the lens went, until it has settled and the page follows.
    @State private var pick: PersonalTab?
    @State private var commit: Task<Void, Never>?
    /// About the system thumb's slide and settle (ThreadsView's layoutThumbTravel).
    private static let thumbTravel: Duration = .milliseconds(240)

    var body: some View {
        Picker("Page", selection: selection) {
            Text("Chat").tag(PersonalTab.chat)
            Text(LocalizedStringKey(PersonalTab.todayTitle)).tag(PersonalTab.today)
            Text("Routines").tag(PersonalTab.routines)
        }
        .pickerStyle(.segmented)
        .fixedSize()
        .padding(3)
        .personalGlass(Capsule())
        .accessibilityIdentifier("personal.tabSwitch")
    }

    private var selection: Binding<PersonalTab> {
        Binding(get: { pick ?? tab }, set: { new in
            guard new != (pick ?? tab) else { return }
            Haptics.selection()
            pick = new
            commit?.cancel()
            commit = Task { @MainActor in
                try? await Task.sleep(for: Self.thumbTravel)
                guard !Task.isCancelled else { return }
                withAnimation(Motion.snappy) { tab = new }
                pick = nil
            }
        })
    }
}

/// The controls float over the conversation the way Muse's do: no band,
/// no tint. On iOS 26.1+ the header is a scroll-edge bar, so what scrolls
/// up under it gets the system's progressive blur, strongest at the screen
/// edge and gone by the bottom of the header, while Biny and the switch
/// stay sharp. Earlier systems keep a plain inset.
private struct PersonalHeaderBar<H: View>: ViewModifier {
    let header: H

    func body(content: Content) -> some View {
        content.topBand { header }
    }
}

extension View {
    func personalHeader<H: View>(@ViewBuilder _ header: () -> H) -> some View {
        modifier(PersonalHeaderBar(header: header()))
    }
}

extension View {
    /// The view a pushed page zooms out of (iOS 18+; a plain push before).
    @ViewBuilder
    func zoomSource(_ id: String, in ns: Namespace.ID?) -> some View {
        if #available(iOS 18.0, *), let ns {
            matchedTransitionSource(id: id, in: ns)
        } else {
            self
        }
    }

    /// A pushed page that grows out of its `zoomSource` and shrinks back into it.
    @ViewBuilder
    func zoomedIn(from id: String, in ns: Namespace.ID?) -> some View {
        if #available(iOS 18.0, *), let ns {
            navigationTransition(.zoom(sourceID: id, in: ns))
        } else {
            self
        }
    }
}

/// The header's buttons that show herdr's live state read it here, in
/// views of their own. The Mac sends a new snapshot every couple of seconds
/// while an agent works (its terminal title animates); read in the home
/// page's body, each one rebuilt the whole page, Biny's face included.
private struct PersonalRunsButton: View {
    let runs: PersonalRunsModel
    @Binding var show: Bool
    var glass = false
    @AppEnvironment private var app
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        // Runs and the herdr chats Biny follows, their status live.
        let tasks = runs.tasks(live: app.agents)
        let active = tasks.filter(\.isActive)
        let waiting = active.contains { $0.status == .waiting }
        if glass {
            Button {
                Haptics.selection()
                show = true
            } label: {
                Image(systemName: PersonalRunsGlyph.symbol)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Theme.Personal.ink)
                    .frame(width: 44, height: 44)
                    .personalGlass(Circle())
                    .overlay(alignment: .topTrailing) {
                        if !active.isEmpty {
                            Circle()
                                .fill(waiting ? Theme.Personal.amber : Theme.Personal.teal)
                                .frame(width: 8, height: 8)
                                .offset(x: -6, y: 6)
                        }
                    }
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Running tasks")
            .accessibilityValue(active.isEmpty ? Text("None") : Text("\(active.count) in progress"))
        } else {
            Button {
                Haptics.selection()
                show = true
            } label: {
                PersonalRunsGlyph.image(tasks, scheme: colorScheme)
            }
            .accessibilityLabel("Running tasks")
            .accessibilityValue(active.isEmpty ? Text("None") : Text("\(active.count) in progress"))
        }
    }
}

/// Groups secondary home-header actions into one glass circle matching the
/// leading Search / Devices buttons so the trailing row stays visually uniform
/// and never crowds Biny's avatar or the plain-mode tab switch (Discord: QC).
private struct PersonalMoreButton: View {
    let runs: PersonalRunsModel
    let includeRuns: Bool
    let showWorkspace: Bool
    let onRuns: () -> Void
    let onWorkspace: () -> Void
    let onBots: () -> Void
    let onMemory: () -> Void
    @AppEnvironment private var app

    var body: some View {
        let pending = app.bots.pendingProposals.count
        let activeRuns = includeRuns ? runs.tasks(live: app.agents).filter(\.isActive) : []
        let dotColor: Color? = if pending > 0 {
            Theme.accent
        } else if !activeRuns.isEmpty {
            activeRuns.contains { $0.status == .waiting } ? Theme.Personal.amber : Theme.Personal.teal
        } else {
            nil
        }
        Menu {
            if includeRuns {
                Button {
                    Haptics.selection()
                    onRuns()
                } label: {
                    if !activeRuns.isEmpty {
                        Label("\(String(localized: "Running tasks")) (\(activeRuns.count))", systemImage: PersonalRunsGlyph.symbol)
                    } else {
                        Label("Running tasks", systemImage: PersonalRunsGlyph.symbol)
                    }
                }
            }
            if showWorkspace {
                Button {
                    Haptics.selection()
                    onWorkspace()
                } label: {
                    Label("Workspace", systemImage: "folder")
                }
            }
            Button {
                Haptics.selection()
                onBots()
            } label: {
                if pending > 0 {
                    Label("\(String(localized: "Bots & Rooms")) (\(pending))", systemImage: "person.2")
                } else {
                    Label("Bots & Rooms", systemImage: "person.2")
                }
            }
            Button {
                Haptics.selection()
                onMemory()
            } label: {
                Label("About you", systemImage: "person")
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.Personal.ink)
                .frame(width: 44, height: 44)
                .personalGlass(Circle())
                .overlay(alignment: .topTrailing) {
                    if let dotColor {
                        Circle()
                            .fill(dotColor)
                            .frame(width: 8, height: 8)
                            .offset(x: -6, y: 6)
                    }
                }
                .contentShape(Circle())
        }
        .accessibilityLabel("More")
    }
}

private struct SearchButton: View {
    let action: () -> Void
    @AppEnvironment private var app

    var body: some View {
        // It opens every conversation, not just a search box: a magnifier
        // promised only search, and read as out of place over a chat.
        GlassCircleButton(symbol: "bubble.left.and.bubble.right", label: "Chats and search", badge: app.anyAgentBlocked, action: action)
    }
}

#if DEBUG
extension PersonalHomeView {
    /// BINY_DEV_TODAY=output|empty|needs|inbox|site: the Today page with made-up runs (site: as on biny.online).
    static func devToday(_ kind: String) -> PersonalToday {
        func ago(_ m: Double) -> JSONValue { .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(-m * 60))) }
        func row(_ id: String, _ kind: String, _ title: String, _ status: String, _ summary: String, _ m: Double, files: [String] = []) -> JSONValue {
            ["id": .string(id), "kind": .string(kind), "title": .string(title), "status": .string(status), "summary": .string(summary), "at": ago(m),
             "messageId": .string("m-" + id),
             "files": .array(files.map { ["path": .string("/Users/me/hunch/screenshots/" + $0), "title": .string($0)] })]
        }
        let items: [JSONValue] = [
            row("h", "dispatch", "herdr · hunch", "done", "Hunch is done: the three clips are re-recorded in the teal theme, 32.8/34.8/42.2 s, all in screenshots/.", 9,
                files: ["01-guess.mp4", "02-scan-menu.mp4", "03-progress.mp4", "04-stats.png"]),
            row("b", "routine", "Morning brief", "done", "Three PRs wait for review; the 10:30 design sync moved to 11:00 and the Tokyo flight is on time.", 190),
            row("e", "inbound", "Mail · Stripe", "done", "Payout of $1,240.18 arrives Thursday; nothing to do.", 260),
            row("d", "dispatch", "Clean up Downloads", "done", "Moved 214 files into Archive/2026-11 and deleted 3.1 GB of installers.", 400),
        ]
        let quiet: [JSONValue] = (0..<5).map { row("q\($0)", "routine", "Inbox check", "done", "HEARTBEAT_OK", 30 + Double($0) * 60) }
        let attention: [JSONValue] = [
            ["id": "approval:a1", "kind": "approval", "title": "Book the Kyoto hotel", "status": "pending", "summary": "Pay ¥48,200 to Hotel Kanra for Dec 12–14 (2 nights)", "at": ago(4), "messageId": "m-a1"],
            row("f", "dispatch", "Deploy biny.online", "failed", "wrangler: Authentication error [code: 10000] — the API token expired", 35),
            ["id": "herdr:p1", "kind": "herdr", "title": "herdr · biny", "status": "blocked", "summary": "Claude asks: run the migration on the production database?", "at": ago(52), "herdrPaneId": "p1"],
        ]
        // The day the page was first shot on (2026-11-26), as the Mac now writes it.
        func clock(_ h: Int, _ m: Int) -> JSONValue {
            .string(ISO8601DateFormatter().string(from: Calendar.current.date(bySettingHour: h, minute: m, second: 0, of: .now) ?? .now))
        }
        func mail(_ id: String, _ title: String, _ summary: String, _ h: Int, _ m: Int, kind: String = "routine") -> JSONValue {
            ["id": .string(id), "kind": .string(kind), "title": .string(title), "status": "done", "summary": .string(summary), "at": clock(h, m), "messageId": .string("m-" + id)]
        }
        switch kind {
        case "inbox":
            return PersonalToday([
                "running": 0,
                "attention": [["id": "f1", "kind": "routine", "title": "邮件重要事项巡检", "status": "failed", "summary": "Too Many Requests", "failure": "rateLimit", "retries": 3, "at": clock(3, 17)]],
                "items": [
                    mail("i1", "邮件重要事项巡检", "Tutti 今天 09:50 发来合同修改意见，需要你周五前回复", 12, 10),
                    mail("i2", "AI 每日新闻", "OpenAI 发布新的推理模型，API 价格降了一半", 10, 1),
                    mail("i3", "邮件重要事项巡检", "报销单被财务退回，缺 11 月的发票", 9, 11),
                    mail("i4", "邮件重要事项巡检", "Stripe 周四打款 $1,240.18，不用处理", 6, 8),
                ],
                "quiet": [mail("q1", "邮件重要事项巡检", "HEARTBEAT_OK", 8, 0), mail("q2", "邮件重要事项巡检", "HEARTBEAT_OK", 7, 0)],
            ])
        case "site":
            // The page as biny.online shows it (website/assets/site/ios-today-*).
            // Set hours, before the status bar's 9:41, not ages.
            return PersonalToday([
                "running": 1,
                "attention": [
                    ["id": "approval:a1", "kind": "approval", "title": "Book the Kyoto hotel", "status": "pending", "summary": "Pay ¥48,200 to Hotel Kanra for Mar 12–14 (2 nights)", "at": clock(9, 32), "messageId": "m-a1"],
                    ["id": "herdr:p1", "kind": "herdr", "title": "herdr · biny", "status": "blocked", "summary": "Claude asks: run the migration on the production database?", "at": clock(8, 44), "herdrPaneId": "p1"],
                ],
                "items": [
                    ["id": "h", "kind": "dispatch", "title": "herdr · hunch", "status": "done", "summary": "Hunch is done: the three clips are re-recorded in the teal theme.", "at": clock(9, 27), "messageId": "m-h",
                     "files": .array(["01-guess.mp4", "02-scan-menu.mp4", "03-progress.mp4", "04-stats.png"].map { ["path": .string("/Users/me/hunch/screenshots/" + $0), "title": .string($0)] })],
                    mail("b", "Morning brief", "Three PRs wait for review; the 10:30 design sync moved to 11:00.", 8, 0),
                    mail("e", "Mail · Stripe", "Payout of $1,240.18 arrives Thursday; nothing to do.", 7, 16, kind: "inbound"),
                ],
                "quiet": .array(Array(quiet.prefix(2))),
            ])
        case "empty": return PersonalToday(["running": 0, "attention": [], "items": [], "quiet": .array(Array(quiet.prefix(3)))])
        case "needs": return PersonalToday(["running": 1, "attention": .array(attention), "items": .array(Array(items.prefix(2))), "quiet": .array(Array(quiet.prefix(2)))])
        default: return PersonalToday(["running": 0, "attention": [], "items": .array(items), "quiet": .array(quiet)])
        }
    }
}
#endif
