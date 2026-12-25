import SwiftUI

// The full-screen page's "…": everything about the session in one glass
// popover, as Yosei's 会话 sheet (recording, 2026-12-07 07:01): the computer
// and the road to it with its latency, the three round buttons (dictation,
// settings, disconnect), the display's size as three pictures, the Mac's
// menu bar and Dock, how a finger acts, the picture, where the sound plays,
// and the game keys. Settings holds what is seldom changed.

struct ScreenSessionSheet: View {
    let live: ScreenLiveModel
    let onDisconnect: () -> Void
    @Environment(\.dismiss) private var dismiss
    @AppStorage(ScreenLiveModel.fitSizeKey) private var fitSize = ScreenFitSize.balanced.rawValue
    @AppStorage(ScreenLiveModel.fitPhoneKey) private var fitPhone = ScreenLiveModel.fitPhoneDefault
    @AppStorage(ScreenGameMode.key) private var game = ScreenGameMode.off.rawValue

    // Default Liquid Glass popovers wash out to mid-grey (#8B8C8C) over a
    // light-mode desktop, where Theme.Text.secondary (#8B8B94) vanishes (1:1).
    // Pin a dark frosted backdrop and step secondary ink up to foreground2.
    private static let backdrop = Color(red: 0x1a / 255, green: 0x1a / 255, blue: 0x1e / 255)
    private static let secondaryInk = Theme.Palette.foreground2
    private static let tertiaryInk = Theme.Text.secondary

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    computer
                    actions
                    if live.bound, fitPhone, live.phoneDisplayOffered { displaySize }
                    if let chrome = live.macChrome { macChrome(chrome) }
                    if live.bound { touch }
                    if live.hasPicture { displayMode }
                    if live.hasPicture { picture }
                    if live.bound { shortcuts }
                    if live.audioTrack != nil { sound }
                    if live.bound { games }
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 18)
            }
            .scrollIndicators(.hidden)
            .navigationTitle("Session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("screen.session.done")
                }
            }
            .navigationDestination(for: String.self) { _ in ScreenSessionSettings(live: live) }
        }
        .frame(idealWidth: 340, idealHeight: 620)
        .presentationCompactAdaptation(.popover)
        .preferredColorScheme(.dark)
        .presentationBackground {
            ZStack {
                Rectangle().fill(.ultraThinMaterial)
                Self.backdrop.opacity(0.90)
            }
            .environment(\.colorScheme, .dark)
        }
        .accessibilityIdentifier("screen.session")
    }

    // MARK: The computer

    private var computer: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                Haptics.selection()
                dismiss()
                live.openTargetPicker(on: .fullScreen)
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "desktopcomputer")
                        .font(.title3)
                        .foregroundStyle(Theme.Text.primary)
                        .frame(width: 40, height: 40)
                        .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(live.computerName.isEmpty ? String(localized: "Computer") : live.computerName)
                            .font(.headline)
                            .foregroundStyle(Theme.Text.primary)
                            .lineLimit(1)
                        routeLine
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Self.tertiaryInk)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!live.bound || !live.windowsSupported)
            .accessibilityIdentifier("screen.session.computer")

            HStack(spacing: 6) {
                Circle()
                    .fill(live.bound ? Color.green : Self.tertiaryInk)
                    .frame(width: 6, height: 6)
                Text(live.bound ? "Showing the computer's screen" : "Not connected")
                if live.linkEncrypted {
                    Text("·")
                    Image(systemName: "lock.fill").font(.caption2)
                    Text("Encrypted")
                }
            }
            .font(.footnote)
            .foregroundStyle(Self.secondaryInk)
        }
    }

    @ViewBuilder private var routeLine: some View {
        if let link = live.link, let route = link.route {
            HStack(spacing: 4) {
                Image(systemName: route.symbol).font(.caption2)
                Text(route.title)
                if link.rttMs > 0 {
                    Text("\(link.rttMs) ms")
                        .monospacedDigit()
                        .foregroundStyle(link.rttMs < 40 ? Color.green : link.rttMs < 120 ? Self.secondaryInk : Color.orange)
                        .contentTransition(.numericText())
                        .animation(.default, value: link.rttMs)
                }
            }
            .font(.footnote)
            .foregroundStyle(Self.secondaryInk)
            .accessibilityIdentifier("screen.session.route")
        } else {
            Text(live.connected ? "Connected" : "Connecting…")
                .font(.footnote)
                .foregroundStyle(Self.secondaryInk)
        }
    }

    // MARK: Microphone, settings, disconnect

    private var actions: some View {
        HStack(spacing: 0) {
            round("mic", "Microphone", enabled: live.bound && !live.dictation.isActive) {
                dismiss()
                #if DEBUG
                if DevFlags.dictationSample { live.dictation.startSample(); return }
                #endif
                Task { await live.dictation.start() }
            }
            NavigationLink(value: "settings") {
                roundLabel("gearshape", "Settings", tint: false)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("screen.session.settings")
            round("xmark", "Disconnect", tint: true) {
                dismiss()
                onDisconnect()
            }
            .accessibilityIdentifier("screen.session.disconnect")
        }
    }

    private func round(_ symbol: String, _ title: LocalizedStringKey, enabled: Bool = true, tint: Bool = false,
                       action: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            roundLabel(symbol, title, tint: tint)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.4)
    }

    private func roundLabel(_ symbol: String, _ title: LocalizedStringKey, tint: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(tint ? Color.white : Theme.Text.primary)
                .frame(width: 48, height: 48)
                .background(tint ? Color.red.opacity(0.88) : Color.white.opacity(0.15), in: Circle())
            Text(title)
                .font(.caption)
                .foregroundStyle(Self.secondaryInk)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
    }

    // MARK: Display size

    private var displaySize: some View {
        section("Display Size", trailing: sizeText) {
            HStack(spacing: 10) {
                ForEach(ScreenFitSize.allCases, id: \.self) { s in
                    let on = fitSize == s.rawValue
                    Button {
                        Haptics.selection()
                        fitSize = s.rawValue
                    } label: {
                        VStack(spacing: 6) {
                            ScreenSizePicture(size: s)
                                .frame(height: 64)
                                .overlay {
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .strokeBorder(on ? Theme.accent : Color.white.opacity(0.22), lineWidth: on ? 2 : 1)
                                }
                            Text(s.title)
                                .font(.caption)
                                .foregroundStyle(on ? Theme.Text.primary : Self.secondaryInk)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(s.title))
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("screen.session.size.\(s.rawValue)")
                }
            }
            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: fitSize)
        }
    }

    private var sizeText: String? {
        let s = live.displaySize
        return s.width > 0 ? "\(Int(s.width)) × \(Int(s.height))" : nil
    }

    // MARK: Menu bar and Dock

    private func macChrome(_ c: ScreenMacChrome) -> some View {
        VStack(spacing: 0) {
            Toggle("Menu Bar", isOn: Binding(get: { c.menuBar }, set: { Haptics.selection(); live.setMacChrome(menuBar: $0) }))
                .accessibilityIdentifier("screen.session.menuBar")
                .padding(.vertical, 8)
            Divider().overlay(Color.white.opacity(0.14))
            Toggle("Dock", isOn: Binding(get: { c.dock }, set: { Haptics.selection(); live.setMacChrome(dock: $0) }))
                .accessibilityIdentifier("screen.session.dock")
                .padding(.vertical, 8)
        }
        .toggleStyle(.binySwitch)
        .font(.subheadline)
        .foregroundStyle(Theme.Text.primary)
    }

    // MARK: Touch

    private var touch: some View {
        section("Touch") {
            Picker("Touch", selection: Binding(get: { live.mouseMode }, set: { on in
                Haptics.selection()
                withAnimation(Motion.snappy) { live.mouseMode = on }
            })) {
                Text("Direct").tag(false)
                Text("Trackpad").tag(true)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("screen.session.touch")
            HStack(alignment: .center, spacing: 12) {
                ScreenTouchPicture(trackpad: live.mouseMode)
                    .frame(width: 64, height: 44)
                Text(live.mouseMode ? "Move the pointer like a trackpad; tap to click where it is."
                                    : "Your finger clicks where it lands.")
                    .font(.footnote)
                    .foregroundStyle(Self.secondaryInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                Haptics.selection()
                dismiss()
                live.showMouseHint()
            } label: {
                Text("Gestures & Shortcuts")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.accent)
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: Display mode, picture, shortcuts and sound

    private var displayMode: some View {
        section("Display Mode") {
            Picker("Display Mode", selection: Binding(get: { live.scaleMode }, set: { mode in
                Haptics.selection()
                withAnimation(Motion.snappy) { live.setScaleMode(mode) }
            })) {
                ForEach(ScreenScaleMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("screen.session.scaleMode")
            Text(live.scaleMode.hint)
                .font(.footnote)
                .foregroundStyle(Self.secondaryInk)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var shortcuts: some View {
        section("Shortcuts", trailing: live.shortcutPreset == .auto ? live.detectedShortcutPlatform.title : nil) {
            Picker("Shortcuts", selection: Binding(get: { live.shortcutPreset }, set: { preset in
                Haptics.selection()
                live.setShortcutPreset(preset)
            })) {
                ForEach(ScreenShortcutPreset.allCases) { preset in
                    Text(preset.shortTitle).tag(preset)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("screen.session.shortcuts")
        }
    }

    private var picture: some View {
        section("Picture") {
            // HD and Native hold their size on a slow link (Discord: Axel
            // Burks); Automatic and Low Data follow the link.
            Picker("Picture", selection: Binding(get: { () -> ScreenQuality? in
                if live.quality == .saver { return .saver }
                return live.qualityHold && (live.quality == .hd || live.quality == .native) ? live.quality : nil
            }, set: { (q: ScreenQuality?) in
                Haptics.selection()
                switch q {
                case .hd?, .native?: live.setPicture(q!, hold: true)
                case .saver?: live.setPicture(.saver, hold: false)
                default: live.setPicture(.smooth, hold: false)
                }
            })) {
                Text("Automatic").tag(ScreenQuality?.none)
                Text(ScreenQuality.hd.title).tag(ScreenQuality?.some(.hd))
                Text(ScreenQuality.native.title).tag(ScreenQuality?.some(.native))
                Text("Low Data").tag(ScreenQuality?.some(.saver))
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("screen.session.picture")
        }
    }

    private var sound: some View {
        section("Audio") {
            Picker("Audio", selection: Binding(get: { live.soundMuted }, set: { Haptics.selection(); live.soundMuted = $0 })) {
                Text("Mac").tag(true)
                Text("This Device").tag(false)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("screen.session.audio")
        }
    }

    // MARK: Games

    private var games: some View {
        section("Games") {
            Picker("Games", selection: $game) {
                ForEach(ScreenGameMode.allCases) { m in
                    Text(m.title).tag(m.rawValue)
                }
            }
            .pickerStyle(.segmented)
            .onChange(of: game) { Haptics.selection() }
            .accessibilityIdentifier("screen.session.games")
            if let m = ScreenGameMode(rawValue: game), m != .off {
                Text(m.hint)
                    .font(.footnote)
                    .foregroundStyle(Self.secondaryInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: Pieces

    private func section<C: View>(_ title: LocalizedStringKey, trailing: String? = nil,
                                  @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Spacer()
                if let trailing {
                    Text(trailing)
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Self.secondaryInk)
                }
            }
            content()
        }
    }
}

/// The settings page behind the sheet's gear: what is seldom changed.
private struct ScreenSessionSettings: View {
    let live: ScreenLiveModel
    @AppStorage(ScreenLiveModel.naturalScrollKey) private var naturalScroll = true
    @AppStorage(ScreenLiveModel.fitPhoneKey) private var fitPhone = ScreenLiveModel.fitPhoneDefault
    @AppStorage(ScreenLiveModel.fitPhoneErrorKey) private var fitPhoneError: String?
    @AppStorage(ScreenLiveModel.privacyScreenKey) private var privacyScreen = false

    var body: some View {
        Form {
            Section {
                Toggle("Fit to phone screen", isOn: $fitPhone)
                Toggle("Natural scrolling", isOn: $naturalScroll)
                if live.privacy.offered {
                    Toggle("Privacy screen", isOn: Binding(
                        get: { live.privacy.shown(choice: privacyScreen) },
                        set: { Haptics.selection(); live.setPrivacyScreen($0) }
                    ))
                    .accessibilityIdentifier("screen.session.privacyScreen")
                }
            } footer: {
                // Why the picture went back to the Mac's own display, where
                // the switch is (it was only in Settings, Discord: deepdream).
                let fitError = fitPhone ? fitPhoneError : nil
                let lifted = live.privacy.offered && live.privacy.state == .dismissed
                if fitError != nil || lifted {
                    VStack(alignment: .leading, spacing: 4) {
                        if let fitError { Text(fitError) }
                        if lifted { Text("Turned off at the computer") }
                    }
                    .foregroundStyle(Theme.Palette.foreground2)
                }
            }
            .toggleStyle(.binySwitch)
            .listRowBackground(Color.white.opacity(0.08))
            if live.hasPicture {
                Section {
                    Picker("Quality", selection: Binding(get: { live.quality }, set: { Haptics.selection(); live.quality = $0 })) {
                        ForEach(ScreenQuality.allCases) { q in
                            Text(q.title).tag(q)
                        }
                    }
                } footer: {
                    if let link = live.link {
                        Text(link.detail).foregroundStyle(Theme.Palette.foreground2)
                    }
                }
                .listRowBackground(Color.white.opacity(0.08))
            }
            if live.bound, !live.locked, !live.unlockAtComputer {
                Section {
                    Button {
                        Haptics.impact(.medium)
                        live.lockComputer()
                    } label: {
                        Label("Lock computer", systemImage: "lock")
                    }
                }
                .listRowBackground(Color.white.opacity(0.08))
            }
        }
        .tint(Theme.accent)
        .scrollContentBackground(.hidden)
        .background(Color(red: 0x1a / 255, green: 0x1a / 255, blue: 0x1e / 255).ignoresSafeArea())
        .preferredColorScheme(.dark)
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    }
}

extension ScreenFitSize {
    var title: LocalizedStringKey {
        switch self {
        case .larger: "Larger Text"
        case .balanced: "Default"
        case .more: "More Space"
        }
    }
}

/// One display size drawn small: the same screen, its windows and text
/// smaller the more room it gives.
struct ScreenSizePicture: View {
    let size: ScreenFitSize

    var body: some View {
        GeometryReader { g in
            let f = 1 / size.factor
            let line = 3.0 * f
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.white.opacity(0.10))
                // The menu bar.
                Rectangle()
                    .fill(Color.white.opacity(0.28))
                    .frame(height: max(2, 5 * f))
                // A window of lines of text.
                VStack(alignment: .leading, spacing: line) {
                    ForEach(0..<Int((g.size.height - 16) / (line * 2)), id: \.self) { i in
                        Capsule()
                            .fill(Color.white.opacity(0.46))
                            .frame(width: (g.size.width - 24) * (i % 3 == 2 ? 0.55 : 0.85), height: line)
                    }
                }
                .padding(.top, 10 * f + 4)
                .padding(.leading, 8)
            }
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .accessibilityHidden(true)
    }
}

/// A finger on the screen (direct) or on a trackpad moving a pointer.
private struct ScreenTouchPicture: View {
    let trackpad: Bool

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color.white.opacity(0.10))
            if trackpad {
                Image(systemName: "cursorarrow")
                    .font(.footnote.weight(.semibold))
                    .offset(x: -12, y: -6)
                Image(systemName: "hand.point.up.left.fill")
                    .font(.title3)
                    .offset(x: 12, y: 8)
                    .foregroundStyle(Theme.Palette.foreground2)
            } else {
                Image(systemName: "hand.tap.fill")
                    .font(.title3)
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .contentTransition(.opacity)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: trackpad)
        .accessibilityHidden(true)
    }
}
