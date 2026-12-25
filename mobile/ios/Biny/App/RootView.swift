import SwiftUI

struct RootView: View {
    @AppEnvironment private var app
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var unpairedIntent = false

    private func takeUnpairedIntent(_ p: PendingIntent?) {
        guard p != nil, app.pairing == nil else { return }
        app.pendingIntent = nil
        unpairedIntent = true
    }

    var body: some View {
        @Bindable var app = app
        Group {
            #if DEBUG
            if let screen = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"], screen.hasPrefix("msg") {
                DevMessageSurfaces(screen: screen)
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "terminal" {
                DevTerminalSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "bench" {
                DevBenchSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "design" {
                DevDesignSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "threads" {
                DevThreadsSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "herdr" {
                DevHerdrSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "board" {
                DevBoardSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "folds" {
                DevFoldSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "files" {
                DevFilesSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "models" {
                DevModelsSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "historyswipe" {
                DevHistorySwipeSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "bots" {
                DevBotsSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "settings" {
                SettingsView()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "appearance" {
                DevAppearanceSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "switches" {
                DevSwitchesSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "annotate" {
                DevAnnotateSurface()
            } else if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "viewer" {
                DevViewerSurface()
            } else if app.pairing != nil, let link = ProcessInfo.processInfo.environment["BINY_DEV_OPEN_LINK"].flatMap(URL.init(string:)) {
                DevOpenLinkSurface(link: link)
            } else if app.pairing != nil, ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "computer" {
                // The Computer screen against the paired server (BINY_DEV_PAIR).
                DevComputerSurface()
            } else if app.pairing == nil, DevFlags.screenWindows != "" || DevFlags.screenMouse != "" {
                DevComputerSurface()
            } else if app.pairing == nil {
                PairingView()
            } else {
                ThreadsView()
                    .id(app.pairing?.id)
            }
            #else
            if app.pairing == nil {
                PairingView()
            } else {
                // A new identity per Mac: the stack and any sheet on it
                // belong to the Mac being left.
                ThreadsView()
                    .id(app.pairing?.id)
            }
            #endif
        }
        .foregroundStyle(Theme.Text.primary)
        .background(Theme.Surface.background.ignoresSafeArea())
        // Above ThreadsView's per-computer identity, so a computer picked
        // in Settings switches under it and Settings stays where it was.
        .sheet(isPresented: $app.settingsOpen) { SettingsView() }
        .overlay(alignment: .top) {
            ZStack(alignment: .top) {
                ReconnectingNote()
                LocalRouteNote()
                DesktopUpdateNote()
                HerdrClosedNote()
            }
        }
        // An iPhone Duo folding or opening moves the window between a
        // phone-width display and a regular-width one: what it may turn to
        // changes with it.
        .onChange(of: sizeClass) { _, _ in OrientationLock.sizeClassChanged() }
        // The device menus say which other computers are online (Discord:
        // jjb): asked every 30 s while Biny is up and more than one is paired.
        .task(id: "\(app.pairings.count > 1)-\(app.foregroundTick)") {
            guard app.pairings.count > 1 else { return }
            while !Task.isCancelled {
                if !AppPresence.inBackground { await app.probePresence() }
                try? await Task.sleep(for: .seconds(30))
            }
        }
        // The launch phase may already be active when the scene's watch
        // starts; a hung main thread never gets this far either way.
        .onAppear { LaunchGuard.shared.sceneActive() }
        .task { await FirstUse.ready() }
        .alert("Biny opened in safe mode", isPresented: Binding(get: { LaunchGuard.shared.alertPending }, set: { if !$0 { LaunchGuard.shared.alertPending = false } })) {
            Button("Keep Safe Mode", role: .cancel) {}
            Button("Open Normally") { LaunchGuard.shared.openNormally() }
        } message: {
            Text("Biny didn't finish opening the last two times, so it opened on the chat list without restoring the last page. Updating Biny in TestFlight usually fixes this.")
        }
        // A shortcut with no Mac to talk to: say so rather than open on
        // the pairing page with nothing happening.
        .onChange(of: app.pendingIntent) { _, p in takeUnpairedIntent(p) }
        .onAppear { takeUnpairedIntent(app.pendingIntent) }
        .alert(IntentWords.connectFirst, isPresented: $unpairedIntent) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(IntentWords.connectFirstDetail)
        }
        .alert("Connect Biny to this computer?", isPresented: Binding(get: { app.pendingPairingLink != nil }, set: { if !$0 { app.pendingPairingLink = nil } })) {
            Button("Connect") {
                if let l = app.pendingPairingLink { try? app.pair(with: l) }
                app.pendingPairingLink = nil
            }
            Button("Cancel", role: .cancel) { app.pendingPairingLink = nil }
        } message: {
            if let l = app.pendingPairingLink {
                Text(verbatim: "\(l.host)\n\(l.e2e ? String(localized: "End-to-end encrypted.") : String(localized: "Not end-to-end encrypted."))")
            }
        }
    }
}

#if DEBUG
private struct DevRefreshableWrap: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        if on {
            content.refreshable { try? await Task.sleep(for: .milliseconds(200)) }
        } else {
            content
        }
    }
}

/// Observes the horizontal `UIScrollView` inside `ScreenQuickRow` during
/// UI tests (BINY_DEV_SCREEN_REFRESHABLE=1) and reports its vertical/horizontal
/// offset ranges and refreshControl state via an invisible label.
private struct DevQuickScrollProbe: View {
    @State private var report = ""
    var body: some View {
        Text(verbatim: report)
            .opacity(0.01)
            .allowsHitTesting(false)
            .accessibilityIdentifier("screen.debugQuickScroll")
            .background { ProbeView { report = $0 }.allowsHitTesting(false) }
    }

    private struct ProbeView: UIViewRepresentable {
        let onReport: (String) -> Void
        func makeUIView(context: Context) -> Host { Host(onReport: onReport) }
        func updateUIView(_ uiView: Host, context: Context) {}

        final class Host: UIView {
            let onReport: (String) -> Void
            var timer: Timer?
            weak var observed: UIScrollView?
            var offsetObs: NSKeyValueObservation?
            var minY: CGFloat = 0
            var maxY: CGFloat = 0
            var maxX: CGFloat = 0

            init(onReport: @escaping (String) -> Void) {
                self.onReport = onReport
                super.init(frame: .zero)
                isUserInteractionEnabled = false
            }
            required init?(coder: NSCoder) { fatalError() }

            override func didMoveToWindow() {
                super.didMoveToWindow()
                if window == nil {
                    timer?.invalidate()
                    timer = nil
                    offsetObs = nil
                    observed = nil
                    return
                }
                guard timer == nil else { return }
                timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                    MainActor.assumeIsolated { self?.poll() }
                }
            }

            private func poll() {
                guard let win = window else { return }
                var found: UIScrollView?
                func walk(_ v: UIView) {
                    if found != nil { return }
                    if let sv = v as? UIScrollView, sv.frame.height > 20, sv.frame.height <= 50, sv.frame.width > 80 {
                        found = sv
                        return
                    }
                    for c in v.subviews { walk(c) }
                }
                walk(win)
                guard let sv = found else { return }
                if observed !== sv {
                    observed = sv
                    minY = sv.contentOffset.y
                    maxY = sv.contentOffset.y
                    maxX = sv.contentOffset.x
                    offsetObs = sv.observe(\.contentOffset, options: [.new]) { [weak self] sv, _ in
                        MainActor.assumeIsolated {
                            guard let self else { return }
                            self.minY = min(self.minY, sv.contentOffset.y)
                            self.maxY = max(self.maxY, sv.contentOffset.y)
                            self.maxX = max(self.maxX, sv.contentOffset.x)
                        }
                    }
                }
                let rc = sv.refreshControl != nil
                let text = String(format: "rc=%@ abV=%@ y=%.1f..%.1f x=%.1f",
                                  rc ? "1" : "0", sv.alwaysBounceVertical ? "1" : "0", minY, maxY, maxX)
                onReport(text)
            }
        }
    }
}

/// A link from an agent's chat opened on the paired computer
/// (BINY_DEV_OPEN_LINK=<url>): the sheet the tap brings up.
private struct DevOpenLinkSurface: View {
    @AppEnvironment private var app
    let link: URL
    @State private var live: ScreenLiveModel?
    @State private var result = ""

    var body: some View {
        ZStack {
            Theme.Surface.background.ignoresSafeArea()
            if let live { ComputerSheet(live: live, link: link) {} }
            Text(result).font(.caption2).frame(maxHeight: .infinity, alignment: .bottom)
        }
        .onAppear {
            guard live == nil else { return }
            let l = ScreenLiveModel(app: app)
            live = l
            Task { @MainActor in
                switch await l.openOnComputer(link) {
                case .opened: result = "opened"
                case .unsupported: result = "unsupported"
                case .failed(let m): result = "failed: \(m)"
                }
            }
        }
    }
}

/// The Computer page against a stand-in Mac, no pairing
/// (BINY_DEV_SCREEN_WINDOWS): the window picker without a computer.
private struct DevComputerSurface: View {
    @AppEnvironment private var app
    @State private var live: ScreenLiveModel?
    @State private var paged: ScreenLiveModel?
    @State private var narrowed = false
    /// The page's close was tapped (unpaged).
    @State private var closed = false
    /// BINY_DEV_SCREEN_CHURN=1: the view under the page redraws ten times a
    /// second, as an agent's pane does while its agent writes.
    @State private var churn = 0
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// BINY_DEV_SCREEN_SIDE_BAR=<points>: a bar kept on the screen's right
    /// side, as an opened-out iPhone Duo held sideways keeps its status bar.
    private static let sideBar = CGFloat(Double(ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_SIDE_BAR"] ?? "") ?? 0)

    var body: some View {
        ZStack {
            Theme.Surface.background.ignoresSafeArea()
            if let live, !DevFlags.screenPaged, !closed { ComputerSheet(live: live) { closed = true } }
            if DevFlags.screenPaged ? (live != nil && paged == nil) : closed {
                // For UI tests: the computer's close took it away.
                Text(verbatim: "left").opacity(0.01).accessibilityIdentifier("screen.left")
            }
            Text(verbatim: "\(churn)").opacity(0.01)
            Text(verbatim: "clicks \(live?.debugClicks ?? 0)").opacity(0.01)
                .accessibilityIdentifier("screen.debugClicks")
                .allowsHitTesting(false)
            Text(verbatim: "scrolls \(live?.debugScrolls ?? 0)").opacity(0.01)
                .accessibilityIdentifier("screen.debugScrolls")
                .allowsHitTesting(false)
        }
        // BINY_DEV_SCREEN_PAGED=1: presented as the chats list presents it.
        .computerCover(item: $paged) { (m: ScreenLiveModel) in
            ComputerSheet(live: m) { paged = nil }
                .overlay {
                    if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_REFRESHABLE"] == "1" {
                        DevQuickScrollProbe()
                    }
                }
        }
        .modifier(DevRefreshableWrap(on: ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_REFRESHABLE"] == "1"))
        // BINY_DEV_SCREEN_PAGED=narrow: the list under the page goes compact
        // for a moment while the picker is up, as an iPhone Duo's column does
        // once the full-screen page has taken it off the screen.
        .environment(\.horizontalSizeClass, narrowed ? .compact : sizeClass)
        .onAppear {
            if live == nil { live = ScreenLiveModel(app: app) }
            if DevFlags.screenPaged { paged = live }
            if Self.sideBar > 0 {
                // As the system keeps a bar: the window's safe area, below SwiftUI.
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(200))
                    let root = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
                    root?.additionalSafeAreaInsets.right = Self.sideBar
                }
            }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_CHURN"] == "1" {
                Task { @MainActor in
                    while true {
                        try? await Task.sleep(for: .milliseconds(100))
                        churn += 1
                    }
                }
            }
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_PAGED"] == "narrow" {
                // Again and again, so it lands while a picker or the full
                // page is up, whenever the test brings it up.
                Task { @MainActor in
                    for _ in 0..<40 {
                        try? await Task.sleep(for: .milliseconds(450))
                        narrowed = true
                        try? await Task.sleep(for: .milliseconds(150))
                        narrowed = false
                    }
                }
            }
        }
    }
}

/// One terminal session against a stand-in server, no pairing:
/// BINY_DEV_SCREEN=terminal BINY_DEV_TERMINAL_URL=http://127.0.0.1:PORT
/// (the server's `/ws/terminal/dev`), plus BINY_DEV_TERMINAL_TYPE to type.
private struct DevTerminalSurface: View {
    private let api = BinyAPI(backend: DirectBackend(base: URL(string: ProcessInfo.processInfo.environment["BINY_DEV_TERMINAL_URL"] ?? "http://127.0.0.1:23999")!))
    private let session = TerminalSessionInfo(["id": "dev", "name": "zsh", "cols": 40, "rows": 20])!

    /// BINY_DEV_SCREEN_TEXT=reset: at the default text size, once a launch
    /// (the root makes this view again on every change).
    private static let resetText: Void = {
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_TEXT"] != nil {
            UserDefaults.standard.removeObject(forKey: TerminalTextSize.defaultsKey)
        }
    }()

    init() { _ = Self.resetText }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Terminal").font(.headline)
                Spacer()
                TerminalInputModeButton()
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 8)
            Divider().overlay(Theme.Surface.separator)
            TerminalSessionView(session: session, api: api)
        }
        .background(Theme.Surface.background)
    }
}

/// Both composers' history swipe, no pairing (BINY_DEV_SCREEN=historyswipe):
/// the agent composer's text view, and a field under the hold-to-talk zone
/// as the Biny composer has it at rest. History comes from
/// BINY_DEV_HISTORY (lines, oldest first).
private struct DevHistorySwipeSurface: View {
    @State private var agentText = ""
    @State private var binyText = ""
    @State private var taps = 0
    private let history: ComposerHistory = {
        let d = UserDefaults(suiteName: "dev.historyswipe")!
        d.removePersistentDomain(forName: "dev.historyswipe")
        let h = ComposerHistory(key: "h", defaults: d)
        for line in (ProcessInfo.processInfo.environment["BINY_DEV_HISTORY"] ?? "").split(separator: "|") { h.add(String(line), box: "") }
        return h
    }()

    var body: some View {
        VStack(spacing: 40) {
            AgentComposerField(text: $agentText, placeholder: "Agent", onPasteImages: { _ in })
                .padding(14)
                .background(Theme.Surface.grouped, in: RoundedRectangle(cornerRadius: 12))
                .background(HistorySwipe { older in
                    if let s = history.step(box: "agent", older: older, text: agentText) { agentText = s }
                })
                .accessibilityIdentifier("dev.agentField")
            Text(agentText.isEmpty ? "-" : agentText).accessibilityIdentifier("dev.agentText")
            ZStack {
                TextField("Biny", text: $binyText, axis: .vertical)
                    .padding(14)
                HoldToTalkZone(onTap: { taps += 1 }, onHoldBegan: {}, onMove: { _ in }, onRelease: { o in if o == .tap { taps += 1 } }, onInterrupted: {})
            }
            .background(Theme.Surface.grouped, in: RoundedRectangle(cornerRadius: 12))
            .background(HistorySwipe { older in
                if let s = history.step(box: "biny", older: older, text: binyText) { binyText = s }
            })
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier("dev.binyField")
            Text(binyText.isEmpty ? "-" : binyText).accessibilityIdentifier("dev.binyText")
            Text("taps \(taps)").accessibilityIdentifier("dev.taps")
        }
        .padding(24)
    }
}

/// Screenshot stand-ins for what a long press shows, which the simulator
/// cannot trigger: BINY_DEV_SCREEN=msgpreview | msgselect.
private struct DevMessageSurfaces: View {
    let screen: String
    @State private var selecting = true

    private static let answer = """
    ## Why the build failed

    The linker could not find `libsqlite3` because the **deployment target** moved to iOS 17 while the vendored framework still ships an iOS 15 slice.

    1. Rebuild the framework with `BUILD_LIBRARY_FOR_DISTRIBUTION=YES`.
    2. Clean the derived data folder.
    3. Archive again.

    If the error persists, check that the framework search path points at the new build rather than the cached one under `Carthage/Build`. The rest of the log is noise from the Swift package resolver retrying its fetch, which you can ignore.

    Once it links, run the unit tests on a device as well: the simulator slice hides a missing arm64 symbol that only shows up on hardware.
    """

    private static var replyMessages: [ChatMessage] {
        func m(_ id: String, _ role: String, _ text: String, _ minutesAgo: Double) -> ChatMessage? {
            ChatMessage(.object([
                "id": .string(id), "threadId": .string("t"),
                "createdAt": .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))),
                "message": .object(["id": .string(id), "role": .string(role),
                                    "parts": .array([.object(["type": .string("text"), "text": .string(text)])])]),
            ]))
        }
        return [
            m("u1", "user", "Can you check why the iOS archive fails?", 60 * 26),
            m("a1", "assistant", "The vendored framework still ships an iOS 15 slice. Rebuild it with `BUILD_LIBRARY_FOR_DISTRIBUTION=YES`.", 60 * 26 - 1),
            m("u2", "user", "Done, it links now.", 3),
            m("a2", "assistant", answer, 2),
        ].compactMap { $0 }
    }

    var body: some View {
        ZStack {
            Theme.Surface.background.ignoresSafeArea()
            if screen == "msgsource", let path = ProcessInfo.processInfo.environment["BINY_DEV_SOURCE_FILE"],
               let text = try? String(contentsOfFile: path, encoding: .utf8) {
                NavigationStack {
                    SourceView(text: text, language: "ini")
                        .navigationTitle((path as NSString).lastPathComponent)
                        .navigationBarTitleDisplayMode(.inline)
                }
            }
            if screen == "msgreply" {
                // A reply with its time under it (BINY_DEV_SCREEN=msgreply).
                ScrollView {
                    VStack(spacing: Theme.Spacing.messageGap) {
                        ForEach(Self.replyMessages, id: \.id) { m in
                            MessageRow(message: m, isLast: false, generating: false)
                        }
                    }
                    .padding(.vertical, 60)
                }
            }
            if screen == "msgpreview" {
                Color.black.opacity(0.25).ignoresSafeArea()
                VStack(spacing: 24) {
                    MessagePreview(text: "Can you check why the iOS archive fails?", user: true)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    MessagePreview(text: Self.answer, user: false)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
        }
        .sheet(isPresented: .constant(screen == "msgselect")) {
            SelectTextSheet(text: Self.answer)
        }
    }
}
#endif

/// A small note while the link to the Mac is down. Every page keeps what
/// it last showed underneath; this only says it may be out of date and
/// that the phone is already working on it. A tap retries now.
///
/// It belongs to the app, not to a page: the same spot on every page,
/// centred in the safe area, floating over the content (which scrolls on
/// under it) below the tallest page header. Following each page's header
/// put it at a different height on every page, and centring it on Personal
/// home's header sent it sideways under Biny.
private struct ReconnectingNote: View {
    @AppEnvironment private var app
    @State private var shown = false
    /// Awake seconds accrued while the current drop has lasted (does not count
    /// time spent frozen in the background, so unlocking the phone never opens
    /// straight onto "Reconnecting · 30s").
    @State private var awakeDown: Duration = .zero
    @State private var elapsedSeconds: Int = 0

    /// Down: the app's own link, or the agents' socket after it was up.
    private var down: Bool {
        #if DEBUG
        // The note for a simulator run: BINY_DEV_RECONNECT_NOTE=1.
        if ProcessInfo.processInfo.environment["BINY_DEV_RECONNECT_NOTE"] != nil { return true }
        // Canned Today data has no Mac behind it: no note over its shots.
        if ProcessInfo.processInfo.environment["BINY_DEV_TODAY"] != nil || DevFlags.siteShots { return false }
        #endif
        guard app.pairing != nil else { return false }
        switch app.status {
        case .offline, .connecting: return true
        case .online, .unpaired: break
        }
        if let agents = app.agents, agents.available == true, !agents.connected { return true }
        return false
    }

    var body: some View {
        ZStack {
            if shown {
                // One short line: it may stay a while.
                HStack(spacing: 8) {
                    ProgressView().controlSize(.mini)
                    if app.desktopRestarting != nil {
                        // A restart this phone asked for: expected, not lost.
                        Text("Computer restarting to update")
                            .font(.footnote.weight(.semibold))
                    } else if elapsedSeconds >= 10 {
                        // Graceful degradation: past 10s, surface honest
                        // elapsed duration + clear tap-to-retry affordance.
                        Text("Reconnecting · \(elapsedSeconds)s")
                            .font(.footnote.weight(.semibold).monospacedDigit())
                        + Text(" · Tap to retry")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(app.status == .connecting ? "Connecting…" : "Connection lost")
                            .font(.footnote.weight(.semibold))
                        + Text(app.status == .connecting ? "" : " · Reconnecting")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .padding(.leading, 12)
                .padding(.trailing, 14)
                .padding(.vertical, 8)
                // Text passing under it stays out of the words.
                .background(Theme.Surface.background.opacity(0.72), in: Capsule())
                .floatingChrome(Capsule(), interactive: false)
                // Lifted off the messages that pass under it.
                .shadow(color: Theme.shade(0.18), radius: 12, y: 4)
                .contentShape(Capsule())
                .onTapGesture { app.retryConnection() }
                .transition(.move(edge: .top).combined(with: .opacity).combined(with: .scale(scale: 0.94, anchor: .top)))
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint("Retries now")
                // Clear of anything in the corners (an iPhone Duo's
                // vertical status bar, a page's corner buttons).
                .padding(.horizontal, TopChrome.noteSideMargin)
                .padding(.top, TopChrome.noteTop)
                .frame(maxWidth: .infinity, alignment: .top)
            }
        }
        .animation(.spring(response: 0.4, dampingFraction: 0.85), value: shown)
        .onChange(of: app.foregroundTick) { _, _ in
            // Fresh foreground return: any outage time accumulated while the
            // app was suspended gets a clean grace window while the link dials.
            awakeDown = .zero
            elapsedSeconds = 0
            shown = false
        }
        // A tunnel moving between the relay and the LAN is back within a
        // second or two: only a drop that lasts gets a note.
        .task(id: "\(down)-\(app.foregroundTick)") {
            if down {
                // A restart the phone asked for is announced at once.
                let grace: Duration = app.desktopRestarting != nil ? .zero : .seconds(3)
                while awakeDown < grace, !Task.isCancelled {
                    let step = min(Duration.milliseconds(500), grace - awakeDown)
                    let t0 = ContinuousClock.now
                    try? await Task.sleep(for: step)
                    guard !Task.isCancelled else { return }
                    if !AppPresence.inBackground {
                        awakeDown += RelayTunnel.awakeTime(step, took: ContinuousClock.now - t0)
                    }
                }
                guard !Task.isCancelled else { return }
                shown = true
                while !Task.isCancelled {
                    elapsedSeconds = max(0, Int(awakeDown.components.seconds))
                    let step: Duration = .seconds(1)
                    let t0 = ContinuousClock.now
                    try? await Task.sleep(for: step)
                    guard !Task.isCancelled else { return }
                    if !AppPresence.inBackground {
                        awakeDown += RelayTunnel.awakeTime(step, took: ContinuousClock.now - t0)
                    }
                }
            } else {
                try? await Task.sleep(for: .seconds(1.5))
                guard !Task.isCancelled else { return }
                awakeDown = .zero
                elapsedSeconds = 0
                shown = false
            }
        }
    }
}

/// Where app-wide notes sit at the top of the window, the same on every
/// page.
enum TopChrome {
    /// Below the window's top safe area: past the tallest page header
    /// (Personal home's Biny and its Chat | Routines switch, 122pt) and an
    /// inline navigation bar alike, with room to breathe.
    static let noteTop: CGFloat = 130
    /// Kept from either side of the safe area.
    static let noteSideMargin: CGFloat = 16
}

/// A tapped herdr alert whose chat has closed since (AppModel.openAgentAlert):
/// said where the reader is, instead of opening a page that only says so.
private struct HerdrClosedNote: View {
    @AppEnvironment private var app
    @State private var shown: Date?

    var body: some View {
        ZStack {
            if shown != nil {
                Label("herdr chat closed", systemImage: "rectangle.slash")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .floatingChrome(Capsule(), interactive: false)
                    .padding(.top, 6)
                    .onTapGesture { withAnimation(Motion.snappy) { shown = nil } }
                    .transition(.move(edge: .top).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .top)))
                    .accessibilityElement(children: .combine)
            }
        }
        .animation(.spring(response: 0.45, dampingFraction: 0.78), value: shown)
        .onChange(of: app.herdrChatClosedAt) { _, at in
            guard let at else { return }
            shown = at
            Haptics.selection()
            UIAccessibility.post(notification: .announcement, argument: String(localized: "herdr chat closed"))
            Task {
                try? await Task.sleep(for: .seconds(2.4))
                if shown == at { shown = nil }
            }
        }
    }
}

/// A short note when the link to the Mac leaves the relay for the local
/// network: same Mac, a shorter road. It drops in under the status bar and
/// leaves on its own.
enum LocalRouteNotice {
    static let key = "biny.localRouteNotice"
    static var isEnabled: Bool {
        UserDefaults.standard.object(forKey: key) as? Bool ?? true
    }
    static func setEnabled(_ on: Bool) {
        UserDefaults.standard.set(on, forKey: key)
    }
}

private struct LocalRouteNote: View {
    @AppEnvironment private var app
    @AppStorage(LocalRouteNotice.key) private var noticeEnabled = true
    @State private var shown: Date?

    var body: some View {
        ZStack {
            if shown != nil {
                HStack(spacing: 10) {
                    Image(systemName: "wifi")
                        .font(.subheadline.weight(.semibold))
                        .symbolEffect(.variableColor.iterative, options: .nonRepeating)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("On your local Wi-Fi")
                            .font(.subheadline.weight(.semibold))
                        Text("Straight to your computer. Faster and smoother.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Rectangle()
                        .fill(Theme.Text.primary.opacity(0.14))
                        .frame(width: 1, height: 22)
                        .padding(.leading, 2)
                    Button {
                        noticeEnabled = false
                        withAnimation(Motion.snappy) { shown = nil }
                    } label: {
                        Text("Don't show again")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .buttonStyle(.plain)
                }
                .foregroundStyle(Theme.Text.primary)
                .padding(.leading, 16)
                .padding(.trailing, 14)
                .padding(.vertical, 10)
                .floatingChrome(Capsule(), interactive: false)
                .padding(.top, 6)
                .onTapGesture { withAnimation(Motion.snappy) { shown = nil } }
                .transition(.move(edge: .top).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .top)))
                .accessibilityElement(children: .contain)
            }
        }
        .animation(.spring(response: 0.45, dampingFraction: 0.78), value: shown)
        #if DEBUG
        .task {
            // The note for a simulator run: BINY_DEV_ROUTE_NOTE=1.
            guard ProcessInfo.processInfo.environment["BINY_DEV_ROUTE_NOTE"] != nil else { return }
            try? await Task.sleep(for: .seconds(2))
            app.movedToLocal = .now
        }
        #endif
        .onChange(of: noticeEnabled) { _, on in
            if !on { withAnimation(Motion.snappy) { shown = nil } }
        }
        .onChange(of: app.movedToLocal) { _, at in
            guard let at, noticeEnabled || ProcessInfo.processInfo.environment["BINY_DEV_ROUTE_NOTE"] != nil else { return }
            shown = at
            Haptics.selection()
            Task {
                try? await Task.sleep(for: .seconds(ProcessInfo.processInfo.environment["BINY_DEV_ROUTE_NOTE"] != nil ? 60 : 4.0))
                if shown == at { shown = nil }
            }
        }
    }
}
