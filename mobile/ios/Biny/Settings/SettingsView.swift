// Phone settings are deliberately small: everything else belongs to the Mac.

import SwiftUI
import UIKit
import UserNotifications

struct SettingsView: View {
    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    @AppStorage("appearance") private var appearance = "system"
    @AppStorage(LaunchPage.key) private var launchPage: LaunchPage = .home
    @AppStorage(PhoneUse.key) private var phoneUse: PhoneUse = .computer
    /// What the phone shows of the computer on screen (ThreadsView.shown).
    private var shownNow: PhoneUse {
        if phoneUse != .computer || app.settingsKnown, let s = phoneUse.shown(app.settings, herdrAvailable: app.agents?.available) { return s }
        return Stored.string(MacScope.active(PhoneUse.shownKey)).flatMap(PhoneUse.init(rawValue:)) ?? .both
    }
    @AppStorage(GamesHint.offKey) private var gamesHintOff = false
    @AppStorage(TerminalFont.defaultsKey) private var terminalFontRaw = TerminalFont.jetbrains.rawValue
    @AppStorage(TerminalScheme.defaultsKey) private var terminalSchemeRaw = "mac"
    @AppStorage(TerminalInput.lineModeKey) private var terminalLineInput = false
    @AppStorage(TerminalTextSize.defaultsKey) private var terminalTextSize = Double(TerminalTextSize.standard)
    @AppStorage(DictationEngine.defaultsKey) private var dictationEngineRaw = DictationEngine.biny.rawValue
    @AppStorage(VoiceOut.autoReadKey) private var voiceOutAutoRead = false
    @AppStorage(VoiceOut.phoneFirstKey) private var voiceOutPhoneFirst = false
    @AppStorage(ScreenLiveModel.naturalScrollKey) private var screenNaturalScroll = true
    @AppStorage(ScreenLiveModel.fitPhoneKey) private var screenFitPhone = ScreenLiveModel.fitPhoneDefault
    @AppStorage(ScreenLiveModel.fitSizeKey) private var screenFitSize = ScreenFitSize.balanced.rawValue
    @AppStorage(ScreenLiveModel.fitPhoneErrorKey) private var screenFitPhoneError: String?
    @AppStorage(ComposerPrefs.keepKeyboardKey) private var keepKeyboardAfterSend = false
    @Bindable private var effects = EffectsPrefs.shared
    @AppStorage(TextSize.defaultsKey) private var textSize = TextSize.standard.rawValue
    @AppStorage(RoutePreference.defaultsKey) private var routePreference: RoutePreference = .automatic
    @AppStorage(LocalRouteNotice.key) private var localRouteNotice = true
    @AppStorage(NotifyPrefs.levelKey) private var notifyLevel: NotifyLevel = .all
    @AppStorage(NotifyPrefs.soundKey) private var notifySound = true
    @AppStorage(NotifyPrefs.batchKey) private var notifyBatch = 0
    @State private var showsAdvanced = false
    /// The Mac a Forget is waiting to be confirmed for.
    @State private var forgetting: Pairing?
    @State private var adding = false

    /// The current device's dot: green connected, amber connecting,
    /// grey offline (Discord: jjb).
    private var statusDot: Color {
        switch app.status {
        case .online: Theme.Status.done
        case .connecting: Theme.Status.waiting
        case .offline, .unpaired: Color(.systemGray3)
        }
    }

    private func presenceDot(_ color: Color) -> some View {
        Circle().fill(color).frame(width: 7, height: 7).accessibilityHidden(true)
    }

    /// Asks the relay about the devices not on screen, now and every 20 s
    /// while Settings is open.
    private func watchPresence() async {
        while !Task.isCancelled {
            await app.probePresence(minGap: .seconds(5))
            try? await Task.sleep(for: .seconds(20))
        }
    }

    private var statusText: Text {
        switch app.status {
        case .online:
            switch app.route {
            case .direct?:
                switch app.road {
                case .lan?: Text("Connected · Local network").foregroundStyle(Theme.accent)
                case .tailscale?: Text("Connected · Direct over Tailscale").foregroundStyle(Theme.accent)
                case .internet?: Text("Connected · Direct over the internet").foregroundStyle(Theme.accent)
                case nil: Text("Connected · Direct").foregroundStyle(Theme.accent)
                }
            case .relay?: Text("Connected · Via relay").foregroundStyle(Theme.accent)
            case nil: Text("Connected").foregroundStyle(Theme.accent)
            }
        case .connecting: Text("Connecting…").foregroundStyle(.secondary)
        case .offline(let m): Text(m).foregroundStyle(Theme.Status.waiting)
        case .unpaired: Text("Not paired").foregroundStyle(.secondary)
        }
    }

    /// One sentence that says when the phone will hear from the Mac, and
    /// the one thing standing in the way when something does.
    private var notificationStatus: UNAuthorizationStatus {
        #if DEBUG
        // Screenshot runs: the simulator can't be granted notifications.
        if ProcessInfo.processInfo.environment["BINY_DEV_NOTIFY"] == "on" { return .authorized }
        #endif
        return app.notificationStatus
    }

    private var notificationsFooter: String {
        switch notificationStatus {
        case .denied:
            String(localized: "Biny can't tell you when a reply finishes or it has a question while you're away from your computer.")
        case .authorized, .provisional, .ephemeral:
            // A `where` clause would bind to the last pattern only, so branch inside.
            app.pushCapable == false
                ? String(localized: "Notifications travel through Remote Access. Turn it on in Biny on your computer (Settings → Remote Access) and pair again.")
                : String(localized: "Biny tells you when a reply finishes or it has a question, while you're away from your computer.")
        default:
            String(localized: "Biny tells you when a reply finishes or it has a question, while you're away from your computer.")
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(app.pairings) { p in
                        Button {
                            guard p.id != app.pairing?.id else { return }
                            Haptics.selection()
                            // Settings stays open on the computer picked
                            // (Discord: Been): RootView holds it.
                            app.switchTo(p.id)
                        } label: {
                            HStack(spacing: SettingsGrid.rowGapX) {
                                Image(systemName: "desktopcomputer")
                                    .font(.system(size: 17))
                                    .foregroundStyle(.secondary)
                                    .frame(width: SettingsGrid.iconWidth)
                                VStack(alignment: .leading, spacing: SettingsGrid.subtitleGapY) {
                                    Text(p.title).foregroundStyle(Theme.Text.primary).lineLimit(1)
                                    if p.id == app.pairing?.id {
                                        HStack(spacing: 5) {
                                            presenceDot(statusDot)
                                            statusText.font(.footnote).lineLimit(1)
                                        }
                                    } else if let state = app.presence[p.id] {
                                        HStack(spacing: 5) {
                                            presenceDot(state == .online ? Theme.Status.done : Color(.systemGray3))
                                            Text(state == .online ? "Online" : "Offline")
                                                .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                                        }
                                    } else {
                                        Text("Paired \(p.pairedAt.formatted(date: .abbreviated, time: .omitted))")
                                            .font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer(minLength: SettingsGrid.trailingMinX)
                                if p.id == app.pairing?.id {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 15, weight: .semibold))
                                        .foregroundStyle(Theme.accent)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("settings.device")
                        .accessibilityAddTraits(p.id == app.pairing?.id ? .isSelected : [])
                        .swipeActions {
                            Button("Forget", role: .destructive) { forgetting = p }
                        }
                    }
                    Button {
                        adding = true
                    } label: {
                        Label("Add a Device", systemImage: "plus")
                    }
                    if app.pairings.count > 1 {
                        UpdateAllDevicesRow()
                    }
                } header: {
                    Text(app.pairings.count > 1 ? "Your Devices" : "Your Device")
                } footer: {
                    if app.pairings.count > 1 {
                        Text("Biny shows one device at a time; switch from the title of your chats. Notifications arrive from all of them; tapping one opens its device.")
                    }
                }
                if let p = app.pairing {
                    Section(app.pairings.count > 1 ? p.title : String(localized: "Connection")) {
                        LabeledContent("Host", value: p.link.host)
                        LabeledContent("Encryption", value: p.link.e2e ? String(localized: "End-to-end") : String(localized: "Transport only"))
                        LabeledContent("Paired", value: p.pairedAt.formatted(date: .abbreviated, time: .shortened))
                        DesktopUpdateRows()
                        Button("Forget This Device", role: .destructive) { forgetting = p }
                            .foregroundStyle(.red)
                    }
                }
                Section {
                    switch notificationStatus {
                    case .authorized, .provisional, .ephemeral:
                        // Each computer reads these from the push
                        // registration (NotifyPrefs).
                        Picker("Notify", selection: $notifyLevel) {
                            ForEach(NotifyLevel.allCases, id: \.self) { Text($0.title).tag($0) }
                        }
                        .accessibilityIdentifier("settings.notifyLevel")
                        Toggle("Sound", isOn: $notifySound)
                            .toggleStyle(.binySwitch)
                            .disabled(notifyLevel == .off)
                            .accessibilityIdentifier("settings.notifySound")
                        if app.pushCapable == false {
                            LabeledContent("Delivery") {
                                Text("Needs Remote Access").foregroundStyle(Theme.Status.waiting)
                            }
                        }
                    case .denied:
                        LabeledContent("Notifications", value: String(localized: "Off"))
                        Button("Turn on in iOS Settings") { PushCenter.shared.openSystemSettings() }
                    default:
                        Button("Enable notifications") { Task { await app.requestNotifications() } }
                    }
                    if app.pairing != nil {
                        // Read by the computer for its pushes and its own
                        // notifications (server lead_mute.go).
                        Toggle("Mute Lead child threads", isOn: Binding(
                            get: { app.muteLeadChildNotifications },
                            set: { Haptics.selection(); app.setMuteLeadChildNotifications($0) }
                        ))
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.muteLeadChildren")
                        if app.muteLeadChildNotifications {
                            Toggle(isOn: Binding(
                                get: { app.notifyLeadChildNeedsYou },
                                set: { Haptics.selection(); app.setNotifyLeadChildNeedsYou($0) }
                            )) {
                                Text("Still notify when a child needs me")
                                Text("Approvals, questions and errors")
                            }
                            .toggleStyle(.binySwitch)
                            .accessibilityIdentifier("settings.leadChildNeedsYou")
                        }
                    }
                } header: {
                    Text("Notifications")
                } footer: {
                    Text(notificationsFooter)
                }
                .onChange(of: notifyLevel) { app.notifyPrefsChanged() }
                .onChange(of: notifySound) { app.notifyPrefsChanged() }
                .onChange(of: notifyBatch) { app.notifyPrefsChanged() }
                if app.bots.supported {
                    Section("Personal Bots & Rooms") {
                        NavigationLink {
                            BotsDirectoryView(onOpenThread: { dismiss() })
                        } label: {
                            HStack {
                                Label("Bots & Rooms", systemImage: "person.2.fill")
                                Spacer()
                                let pending = app.bots.pendingProposals.count
                                if pending > 0 {
                                    Text("\(pending) new")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.white)
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2)
                                        .background(Theme.accent, in: Capsule())
                                } else {
                                    Text("\(app.bots.bots.count) bots · \(app.bots.rooms.count) rooms")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                Section {
                    Picker("Use", selection: $phoneUse) {
                        ForEach(PhoneUse.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .accessibilityIdentifier("settings.phoneUse")
                    // herdr only opens on herdr; Biny only can't open on it
                    // (Discord: royce).
                    if shownNow != .herdr {
                        Picker("Open at Launch", selection: Binding(
                            get: { shownNow == .biny && launchPage == .herdr ? .home : launchPage },
                            set: { launchPage = $0 }
                        )) {
                            Text("Biny").tag(LaunchPage.home)
                            Text("Chats").tag(LaunchPage.chats)
                            if shownNow == .both { Text("herdr").tag(LaunchPage.herdr) }
                        }
                    }
                    Toggle("Games hint", isOn: Binding(get: { !gamesHintOff }, set: { gamesHintOff = !$0 }))
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.gamesHint")
                } footer: {
                    if shownNow == .both { Text("herdr opens on the agent you had open last.") }
                }
                if app.pairing != nil {
                    // The computer's providers and models, as its Settings →
                    // Providers; it used to be a count under About (X: @iamforu_).
                    Section {
                        NavigationLink {
                            FeaturesSettings()
                        } label: {
                            let hidden = Feature.hiddenCount(app.settings.hiddenFeatures)
                            LabeledContent("Features to Show", value: hidden == 0 ? String(localized: "All") : String(localized: "\(hidden) hidden"))
                        }
                        .accessibilityIdentifier("settings.features")
                        NavigationLink {
                            ProvidersSettings()
                        } label: {
                            LabeledContent("Providers", value: String(localized: "\(app.models.count) models"))
                        }
                        .accessibilityIdentifier("settings.providers")
                    }
                    Section {
                        ChatSortPicker(layout: .projects, title: String(localized: "Projects"))
                            .accessibilityIdentifier("settings.projectThreadSort")
                        ChatSortPicker(layout: .gtd, title: "GTD")
                            .accessibilityIdentifier("settings.gtdThreadSort")
                    } header: {
                        Text("Chat Order")
                    } footer: {
                        if app.projectThreadSort == .manual {
                            Text("Keep the order you dragged chats into on your computer. Synced with desktop.")
                        }
                    }
                    Section {
                        Toggle("Fold a Lead's Chats Under It", isOn: Binding(
                            get: { app.foldLeadThreads },
                            set: { Haptics.selection(); app.setFoldLeadThreads($0) }
                        ))
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.foldLeadThreads")
                        Toggle("Show Lead child chats in Unread", isOn: Binding(
                            get: { app.showLeadChildrenInUnread },
                            set: { Haptics.selection(); app.setShowLeadChildrenInUnread($0) }
                        ))
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.showLeadChildrenInUnread")
                    } footer: {
                        Text("By default, only the main Lead chat appears in Unread; child chats stay expandable under it, and approval or question alerts always show. Synced with desktop.")
                    }
                }
                Section("Appearance") {
                    Picker("Theme", selection: $appearance) {
                        Text("System").tag("system")
                        Text("Light").tag("light")
                        Text("Dark").tag("dark")
                    }
                    .pickerStyle(.segmented)
                    NavigationLink {
                        AppIconPicker()
                    } label: {
                        LabeledContent("App Icon") {
                            HStack(spacing: SettingsGrid.inlineGapX) {
                                Text(AppIconStore.shared.current.title)
                                    .foregroundStyle(.secondary)
                                AppIconThumbnail(choice: AppIconStore.shared.current, size: 24)
                            }
                        }
                    }
                    .accessibilityIdentifier("settings.appIcon")
                    Picker("Text Size", selection: $textSize) {
                        ForEach(TextSize.allCases) { Text($0.title).tag($0.rawValue) }
                    }
                    .accessibilityIdentifier("settings.textSize")
                    Toggle("Visual effects", isOn: $effects.visualEffects)
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.chatWater")
                    // The water alone (Design/Effects.swift: ChatWater).
                    Toggle("Chat water", isOn: $effects.chatWater)
                        .toggleStyle(.binySwitch)
                        .disabled(!effects.visualEffects)
                        .accessibilityIdentifier("settings.chatWaterOnly")
                }
                Section {
                    // Chat/LiveTranslate.swift: agents' English replies, in
                    // Chinese as they stream.
                    Picker("Agent replies", selection: Bindable(LiveTranslator.shared).mode) {
                        ForEach(LiveMode.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.liveTranslate")
                    LiveLanguageRows()
                } header: {
                    Text("Live translation")
                } footer: {
                    LiveTranslateFooter()
                }
                Section {
                    NavigationLink {
                        TerminalFontPicker()
                    } label: {
                        LabeledContent("Font", value: (TerminalFont(rawValue: terminalFontRaw) ?? .jetbrains).title)
                    }
                    // A pinch on a terminal sets it too.
                    Stepper(value: Binding(get: { Double(TerminalTextSize.clamped(CGFloat(terminalTextSize)).rounded()) },
                                           set: { terminalTextSize = $0 }),
                            in: Double(TerminalTextSize.range.lowerBound)...Double(TerminalTextSize.range.upperBound)) {
                        LabeledContent("Text Size", value: "\(Int(TerminalTextSize.clamped(CGFloat(terminalTextSize)).rounded())) pt")
                    }
                    .accessibilityIdentifier("settings.terminalTextSize")
                    NavigationLink {
                        TerminalSchemePicker()
                    } label: {
                        LabeledContent("Color scheme", value: TerminalScheme.title(of: .init(rawValue: terminalSchemeRaw)))
                    }
                    Toggle("Line input", isOn: $terminalLineInput)
                        .toggleStyle(.binySwitch)
                } header: {
                    Text("Terminal")
                } footer: {
                    Text("Type a whole line on the phone and send it with Return, for slow connections. Off, every key goes to the computer as you press it, for programs like vim.")
                }
                Section {
                    NavigationLink {
                        VoiceInputSettings()
                    } label: {
                        LabeledContent("Engine", value: (DictationEngine(rawValue: dictationEngineRaw) ?? .biny).title)
                    }
                    Toggle("Read Biny's replies aloud", isOn: $voiceOutAutoRead)
                        .toggleStyle(.binySwitch)
                    Toggle("Read with the phone's voice", isOn: $voiceOutPhoneFirst)
                        .toggleStyle(.binySwitch)
                } header: {
                    Text("Voice")
                } footer: {
                    Text("On, her reply to each message you send is read out. Her speaker reads any reply.")
                }
                Section {
                    DisclosureGroup("Advanced", isExpanded: $showsAdvanced) {
                        // iOS 27.0 always keeps it (see ComposerPrefs.sendCanDismiss).
                        if ComposerPrefs.sendCanDismiss(ProcessInfo.processInfo.operatingSystemVersion) {
                            Toggle("Keep keyboard after sending", isOn: $keepKeyboardAfterSend)
                                .toggleStyle(.binySwitch)
                        }
                        NavigationLink("Quick Phrases") { QuickPhrasesEditor() }
                        NavigationLink("Skills") { SkillsSettings() }
                        Toggle(isOn: $screenNaturalScroll) {
                            Text("Natural scrolling")
                            Text("Remote screen in mouse mode")
                        }
                        .toggleStyle(.binySwitch)
                        // The Mac makes a display at the phone's shape for it:
                        // no black bars. Off, or when the Mac can't, the
                        // picture is the Mac's own display, as before.
                        Toggle(isOn: $screenFitPhone) {
                            Text("Fit to phone screen")
                            if screenFitPhone, let why = screenFitPhoneError {
                                Text(why).foregroundStyle(Theme.Status.waiting)
                            } else {
                                Text("Remote screen")
                            }
                        }
                        .toggleStyle(.binySwitch)
                        .accessibilityIdentifier("settings.fitPhone")
                        if screenFitPhone {
                            // Nimvo's sizes: the same shape, more or less room.
                            Picker("Display size", selection: $screenFitSize) {
                                Text("Larger text").tag(ScreenFitSize.larger.rawValue)
                                Text("Balanced").tag(ScreenFitSize.balanced.rawValue)
                                Text("More space").tag(ScreenFitSize.more.rawValue)
                            }
                            .accessibilityIdentifier("settings.fitPhoneSize")
                        }
                        // Non-urgent ones wait and arrive as one summary.
                        Picker("Notification frequency", selection: $notifyBatch) {
                            ForEach(NotifyPrefs.batches, id: \.self) { Text(NotifyPrefs.batchTitle($0)).tag($0) }
                        }
                        .disabled(notifyLevel == .off)
                        .accessibilityIdentifier("settings.notifyBatch")
                        // The Mac's own setting (Agents/HerdrSleepSetting.swift).
                        if let agents = app.agents { AgentSleepRow(agents: agents) }
                        Picker("Connection route", selection: $routePreference) {
                            Text("Automatic").tag(RoutePreference.automatic)
                            Text("Skip Tailscale").tag(RoutePreference.noTailnet)
                            Text("Relay only").tag(RoutePreference.relayOnly)
                            Text("Tailscale only").tag(RoutePreference.tailnetOnly)
                        }
                        .onChange(of: routePreference) {
                            NotificationCenter.default.post(name: RoutePreference.changed, object: nil)
                        }
                        Toggle("Local Wi-Fi notice", isOn: $localRouteNotice)
                            .toggleStyle(.binySwitch)
                    }
                }
                Section("About") {
                    // Held, the version copies: it is what people paste into a bug report.
                    LabeledContent("Version", value: Bundle.main.versionString)
                        .contextMenu {
                            Button { UIPasteboard.general.string = Bundle.main.versionString } label: {
                                Label("Copy", systemImage: "doc.on.doc")
                            }
                        }
                    NavigationLink("Connection log") { ConnectionLogView() }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Theme.Surface.grouped)
            .listRowBackground(Theme.Surface.cell)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .confirmationDialog(
                "Forget \(forgetting?.title ?? String(localized: "this device"))?",
                isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                titleVisibility: .visible,
                presenting: forgetting
            ) { p in
                Button("Forget", role: .destructive) {
                    // Leaving the Mac on screen rebuilds the list behind this sheet.
                    if p.id == app.pairing?.id { dismiss() }
                    app.forget(p.id)
                }
            } message: { _ in
                Text("You'll need to scan the QR code again to reconnect.")
            }
            .sheet(isPresented: $adding) {
                PairingView(onDone: { adding = false; dismiss() })
            }
        }
        .presentationDetents([.large])
        .task {
            AppIconStore.shared.refresh()
            #if DEBUG
            if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN"] == "addmac" { adding = true }
            #endif
            async let update: Void = app.refreshDesktopUpdate()
            let agents = app.agents
            async let sleep: Void? = agents?.loadSleepSetting()
            await app.refreshNotificationStatus()
            await update
            _ = await sleep
        }
        // Restarts when a device is added, forgotten or switched to.
        .task(id: app.pairings.map(\.id) + [app.pairing?.id ?? ""]) { await watchPresence() }
        // No `.preferredColorScheme` here: the window's override (Appearance)
        // already reaches this sheet, and a nil one would leave it pinned.
    }
}

/// The faces the Terminal tab can use, each previewed as a prompt line so
/// the Nerd Font glyphs are the thing being chosen.
private struct TerminalFontPicker: View {
    @AppStorage(TerminalFont.defaultsKey) private var raw = TerminalFont.jetbrains.rawValue
    private var selected: TerminalFont { TerminalFont(rawValue: raw) ?? .jetbrains }

    var body: some View {
        List {
            Section {
                ForEach(TerminalFont.allCases) { face in
                    Button {
                        Haptics.selection()
                        TerminalFont.current = face
                    } label: {
                        HStack(spacing: SettingsGrid.rowGapX) {
                            VStack(alignment: .leading, spacing: SettingsGrid.sampleGapY) {
                                Text(face.title)
                                    .font(.body)
                                    .foregroundStyle(Theme.Text.primary)
                                Text(TerminalFont.sample)
                                    .font(Font(face.uiFont(size: 13)))
                                    .foregroundStyle(Theme.Text.secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: SettingsGrid.trailingMinX)
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Theme.accent)
                                .opacity(face == selected ? 1 : 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            } footer: {
                Text("Every face has the Nerd Font symbols, so a prompt that draws icons on your computer draws them here too.")
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .listRowBackground(Theme.Surface.cell)
        .navigationTitle("Terminal Font")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The palettes the Terminal tab can paint with: the Mac's own theme, Biny's
/// stock look, or any of the desktop's base46 themes.
private struct TerminalSchemePicker: View {
    @AppStorage(TerminalScheme.defaultsKey) private var raw = "mac"
    @Environment(\.colorScheme) private var colorScheme
    private var choice: TerminalScheme.Choice { TerminalScheme.Choice(rawValue: raw) }
    private var dark: Bool { colorScheme == .dark }

    var body: some View {
        List {
            Section {
                row(.mac, title: String(localized: "Same as Computer"), subtitle: macSubtitle,
                    preview: TerminalScheme.base46(named: dark ? TerminalScheme.macDarkTheme : TerminalScheme.macLightTheme) ?? .biny(dark: dark))
                row(.biny, title: "Biny", subtitle: String(localized: "Follows this device's appearance"), preview: .biny(dark: dark))
            } footer: {
                Text("Same as Computer paints the theme the computer has chosen for this appearance, so both terminals look alike.")
            }
            Section("Dark") {
                ForEach(TerminalScheme.darkSchemes) { scheme in
                    row(.scheme(scheme.id), title: scheme.title, subtitle: nil, preview: scheme)
                }
            }
            Section("Light") {
                ForEach(TerminalScheme.lightSchemes) { scheme in
                    row(.scheme(scheme.id), title: scheme.title, subtitle: nil, preview: scheme)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.Surface.grouped)
        .listRowBackground(Theme.Surface.cell)
        .navigationTitle("Color Scheme")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var macSubtitle: String {
        let name = dark ? TerminalScheme.macDarkTheme : TerminalScheme.macLightTheme
        guard let name else { return String(localized: "The computer uses Biny's stock look") }
        return TerminalScheme.base46(named: name)?.title ?? String(localized: "The computer's theme is not here yet")
    }

    private func row(_ value: TerminalScheme.Choice, title: String, subtitle: String?, preview: TerminalScheme) -> some View {
        Button {
            Haptics.selection()
            TerminalScheme.choice = value
        } label: {
            HStack(spacing: SettingsGrid.rowGapX) {
                SchemeSwatch(scheme: preview)
                VStack(alignment: .leading, spacing: SettingsGrid.subtitleGapY) {
                    Text(title)
                        .font(.body)
                        .foregroundStyle(Theme.Text.primary)
                    if let subtitle {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(Theme.Text.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: SettingsGrid.trailingMinX)
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .opacity(choice == value ? 1 : 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A scheme at a glance: its page with a prompt line and the six accents.
private struct SchemeSwatch: View {
    let scheme: TerminalScheme

    var body: some View {
        VStack(alignment: .leading, spacing: SettingsGrid.Swatch.lineGapY) {
            Text("\u{276F} ls")
                .font(.system(size: 9, weight: .medium, design: .monospaced))
                .foregroundStyle(Color(uiColor: scheme.foregroundColor))
            HStack(spacing: SettingsGrid.Swatch.dotGapX) {
                ForEach(Array(scheme.accents.enumerated()), id: \.offset) { _, color in
                    Circle().fill(Color(uiColor: color)).frame(width: SettingsGrid.Swatch.dot, height: SettingsGrid.Swatch.dot)
                }
            }
        }
        .padding(.horizontal, SettingsGrid.Swatch.padX)
        .frame(width: SettingsGrid.Swatch.width, height: SettingsGrid.Swatch.height, alignment: .leading)
        .background(Color(uiColor: scheme.backgroundColor), in: RoundedRectangle(cornerRadius: SettingsGrid.Swatch.radius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: SettingsGrid.Swatch.radius, style: .continuous).strokeBorder(Theme.Surface.separator, lineWidth: 0.5))
    }
}

extension Bundle {
    var versionString: String {
        let v = infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "\(v) (\(b))"
    }
}

/// Settings → Live translation: from → into, the Mac's (both write the same
/// liveTranslation settings).
private struct LiveLanguageRows: View {
    var body: some View {
        let lt = LiveTranslator.shared
        Picker("Translate from", selection: Binding(get: { lt.source }, set: { lt.setLanguages(source: $0, target: lt.target) })) {
            ForEach(LiveLang.sources, id: \.code) { Text($0.name).tag($0.code) }
        }
        .accessibilityIdentifier("settings.liveTranslate.source")
        Picker("Translate into", selection: Binding(get: { lt.target }, set: { lt.setLanguages(source: lt.source, target: $0) })) {
            ForEach(LiveLang.targets, id: \.code) { Text($0.name).tag($0.code) }
        }
        .accessibilityIdentifier("settings.liveTranslate.target")
    }
}

/// Why nothing is translated, or the model translations go to.
private struct LiveTranslateFooter: View {
    var body: some View {
        let lt = LiveTranslator.shared
        VStack(alignment: .leading, spacing: SettingsGrid.footerGapY) {
            if lt.same {
                Text("Source and target are the same language, so nothing is translated")
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("settings.liveTranslate.same")
            }
            if let m = lt.model {
                Text(m.line)
                    .accessibilityIdentifier("settings.liveTranslate.model")
            }
        }
        .onAppear { lt.refreshModel() }
    }
}
