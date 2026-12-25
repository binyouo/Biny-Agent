import SwiftUI

// The full-screen page's keys: one row of glass over the picture, right on
// the keyboard, as Yosei's (recordings and photo, 2026-12-07 05:11–05:17):
// esc; the computer's apps, the one in front over the rest, which open into
// a row of every app to switch to; a few keys for the app in front (a
// browser's back and forward, a terminal's ⌃C and arrows); then tab, ⌘, the
// keyboard, and a small picture of the screen that flips which end of it
// shows above the keyboard. Pieces close together run into one glass.

// MARK: - What the row offers

/// What the app in front on the computer is, for the keys the row offers.
enum ScreenQuickContext: Equatable {
    case browser, terminal, other

    nonisolated static func of(bundleId: String?, app: String) -> ScreenQuickContext {
        let id = (bundleId ?? "").lowercased()
        let name = app.lowercased()
        if browsers.contains(where: { id.hasPrefix($0) }) || ["safari", "google chrome", "arc", "firefox", "microsoft edge", "brave browser", "chromium", "zen", "dia"].contains(name) {
            return .browser
        }
        if terminals.contains(where: { id.hasPrefix($0) }) || ["terminal", "iterm2", "ghostty", "kitty", "wezterm", "warp", "alacritty", "hyper", "tabby"].contains(name) {
            return .terminal
        }
        return .other
    }

    private nonisolated static let browsers = [
        "com.apple.safari", "com.google.chrome", "company.thebrowser", "org.mozilla.firefox",
        "com.microsoft.edgemac", "com.brave.browser", "org.chromium.chromium", "app.zen-browser",
        "com.vivaldi.vivaldi", "com.operasoftware.opera",
    ]
    private nonisolated static let terminals = [
        "com.apple.terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "net.kovidgoyal.kitty",
        "com.github.wez.wezterm", "dev.warp.warp", "org.alacritty", "co.zeit.hyper", "org.tabby",
    ]
}

/// One key of the row: a combo sent as the computer's key, drawn as a
/// symbol or a few letters.
struct ScreenQuickKey: Identifiable, Equatable {
    let key: String
    var symbol: String?
    var text: String?
    let label: String
    /// Sent, it shows what opens at the screen's top (Spotlight), so the
    /// picture over the keyboard turns to the top (Discord: jym).
    var showsTop = false
    var id: String { key }
}

enum ScreenQuickKeys {
    /// The keys for the app in front, in groups that each make one glass
    /// piece. A Windows computer takes a Mac's ⌘ shortcuts as its own
    /// (⌘C as Ctrl+C), but has no ⌘[ for back: its browsers get the
    /// everyday keys.
    nonisolated static func groups(_ context: ScreenQuickContext, windows: Bool) -> [[ScreenQuickKey]] {
        groups(context, platform: windows ? .windows : .mac)
    }

    nonisolated static func groups(_ context: ScreenQuickContext, platform: ScreenShortcutPlatform) -> [[ScreenQuickKey]] {
        switch platform {
        case .linux:
            switch context {
            case .browser:
                return [
                    [ScreenQuickKey(key: "alt+left", symbol: "chevron.left", label: String(localized: "Back")),
                     ScreenQuickKey(key: "alt+right", symbol: "chevron.right", label: String(localized: "Forward"))],
                    [ScreenQuickKey(key: "ctrl+r", symbol: "arrow.clockwise", label: String(localized: "Reload")),
                     ScreenQuickKey(key: "ctrl+t", symbol: "plus.square.on.square", label: String(localized: "New Tab")),
                     ScreenQuickKey(key: "ctrl+l", symbol: "magnifyingglass", label: String(localized: "Address Bar"))],
                    [ScreenQuickKey(key: "super+space", symbol: "magnifyingglass", label: String(localized: "Launcher")),
                     ScreenQuickKey(key: "super+w", symbol: "xmark.circle", label: String(localized: "Close Window")),
                     ScreenQuickKey(key: "super+f", symbol: "arrow.up.left.and.arrow.down.right", label: String(localized: "Fullscreen"))],
                ]
            case .terminal:
                return [
                    [ScreenQuickKey(key: "ctrl+c", text: "⌃C", label: String(localized: "Interrupt")),
                     ScreenQuickKey(key: "ctrl+shift+c", text: "⌃⇧C", label: String(localized: "Terminal Copy")),
                     ScreenQuickKey(key: "ctrl+shift+v", text: "⌃⇧V", label: String(localized: "Terminal Paste"))],
                    [ScreenQuickKey(key: "left", symbol: "arrow.left", label: String(localized: "Left")),
                     ScreenQuickKey(key: "up", symbol: "arrow.up", label: String(localized: "Up")),
                     ScreenQuickKey(key: "down", symbol: "arrow.down", label: String(localized: "Down")),
                     ScreenQuickKey(key: "right", symbol: "arrow.right", label: String(localized: "Right"))],
                    [ScreenQuickKey(key: "super+return", symbol: "terminal", label: String(localized: "Terminal")),
                     ScreenQuickKey(key: "super+w", symbol: "xmark.circle", label: String(localized: "Close Window"))],
                ]
            case .other:
                return [
                    [ScreenQuickKey(key: "super+space", symbol: "magnifyingglass", label: String(localized: "Launcher")),
                     ScreenQuickKey(key: "super+return", symbol: "terminal", label: String(localized: "Terminal")),
                     ScreenQuickKey(key: "super+w", symbol: "xmark.circle", label: String(localized: "Close Window")),
                     ScreenQuickKey(key: "super+f", symbol: "arrow.up.left.and.arrow.down.right", label: String(localized: "Fullscreen")),
                     ScreenQuickKey(key: "super+t", symbol: "square.stack", label: String(localized: "Toggle Float"))],
                    [ScreenQuickKey(key: "super+tab", symbol: "square.grid.2x2", label: String(localized: "Next Workspace")),
                     ScreenQuickKey(key: "ctrl+alt+left", symbol: "chevron.left", label: String(localized: "Previous Workspace")),
                     ScreenQuickKey(key: "ctrl+alt+right", symbol: "chevron.right", label: String(localized: "Next Workspace"))],
                    [ScreenQuickKey(key: "ctrl+c", text: "⌃C", label: String(localized: "Interrupt")),
                     ScreenQuickKey(key: "ctrl+shift+c", text: "⌃⇧C", label: String(localized: "Terminal Copy")),
                     ScreenQuickKey(key: "ctrl+shift+v", text: "⌃⇧V", label: String(localized: "Terminal Paste"))],
                    [ScreenQuickKey(key: "ctrl+z", symbol: "arrow.uturn.backward", label: String(localized: "Undo")),
                     ScreenQuickKey(key: "ctrl+shift+z", symbol: "arrow.uturn.forward", label: String(localized: "Redo"))],
                ]
            }
        case .windows, .mac:
            let effective = platform == .windows ? .other : context
            switch effective {
            case .browser:
                return [
                    [ScreenQuickKey(key: "cmd+[", symbol: "chevron.left", label: String(localized: "Back")),
                     ScreenQuickKey(key: "cmd+]", symbol: "chevron.right", label: String(localized: "Forward"))],
                    [ScreenQuickKey(key: "cmd+r", symbol: "arrow.clockwise", label: String(localized: "Reload")),
                     ScreenQuickKey(key: "cmd+t", symbol: "plus.square.on.square", label: String(localized: "New Tab")),
                     ScreenQuickKey(key: "cmd+l", symbol: "magnifyingglass", label: String(localized: "Address Bar"))],
                ]
            case .terminal:
                return [
                    [ScreenQuickKey(key: "ctrl+c", text: "⌃C", label: String(localized: "Interrupt"))],
                    [ScreenQuickKey(key: "left", symbol: "arrow.left", label: String(localized: "Left")),
                     ScreenQuickKey(key: "up", symbol: "arrow.up", label: String(localized: "Up")),
                     ScreenQuickKey(key: "down", symbol: "arrow.down", label: String(localized: "Down")),
                     ScreenQuickKey(key: "right", symbol: "arrow.right", label: String(localized: "Right"))],
                ]
            case .other:
                return [
                    [ScreenQuickKey(key: "cmd+space", symbol: "magnifyingglass", label: String(localized: "Spotlight"), showsTop: platform == .mac),
                     // A Mac opens it as the app it is (RemoteControl.
                     // systemApps), as the laptop deck's key: a synthetic ⌃↑
                     // often reached nothing (Discord: jym).
                     ScreenQuickKey(key: platform == .mac ? "missioncontrol" : "ctrl+up", symbol: "rectangle.3.group", label: String(localized: "Mission Control"))],
                    [ScreenQuickKey(key: "cmd+z", symbol: "arrow.uturn.backward", label: String(localized: "Undo")),
                     ScreenQuickKey(key: "cmd+shift+z", symbol: "arrow.uturn.forward", label: String(localized: "Redo"))],
                ]
            }
        }
    }
}

// MARK: - The row

/// The row's measures.
enum ScreenQuick {
    nonisolated static let height: CGFloat = 40
    /// A key's width: narrow, so a phone's row holds what Yosei's does.
    nonisolated static let key: CGFloat = 34
    /// Between groups: apart, each its own glass.
    nonisolated static let gap: CGFloat = 8
}

/// The row itself: `ScreenKeyboardBar` floating (the full-screen page).
/// The bar keeps the keyboard's field and its claim on the keyboard; this
/// is only what shows.
struct ScreenQuickRow<Field: View>: View {
    let live: ScreenLiveModel
    /// The keyboard is up (this bar's field has it).
    let keyboardUp: Bool
    /// What an input method is composing: shown over the row.
    let composing: String
    @Binding var moreShown: Bool
    /// The bar's typing field, worn unseen by the keyboard button.
    @ViewBuilder let field: () -> Field
    var onHide: (() -> Void)?

    /// The apps opened into a row of their own, to switch to one.
    @State private var appsOpen = false


    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if moreShown {
                ScreenMoreKeys(live: live)
                    .environment(\.screenKeyFill, ScreenKeyboardBar.floatingFill)
                    .floatingChrome(RoundedRectangle(cornerRadius: 22, style: .continuous),
                                    tint: ScreenKeyboardBar.floatingTint, interactive: false)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            }
            if live.localInputShown, !live.dictation.isActive {
                ScreenLocalInputBar(live: live) {
                    withAnimation(Motion.snappy) { live.localInputShown = false }
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            if keyboardUp, !composing.isEmpty {
                Text(composing)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                    .truncationMode(.head)
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .quickGlass()
                    .accessibilityIdentifier("screen.composing")
            }
            row
        }
        .animation(.spring(duration: 0.3, bounce: 0.12), value: appsOpen)
        .animation(Motion.snappy, value: moreShown)
        .animation(Motion.snappy, value: live.localInputShown)
        .task {
            // The apps follow the computer while the row is up, as the
            // window orb's do: a light list (icons once) every two seconds.
            while !Task.isCancelled {
                live.requestOrbWindows()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private var row: some View {
        HStack(spacing: ScreenQuick.gap) {
            key(ScreenQuickKey(key: "Escape", text: "esc", label: String(localized: "Escape")))
                .quickGlass()

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: ScreenQuick.gap) {
                    apps
                    if !appsOpen {
                        ForEach(Array(groups.enumerated()), id: \.offset) { _, g in
                            HStack(spacing: 0) { ForEach(g) { key($0) } }
                                .quickGlass()
                        }
                        HStack(spacing: 0) {
                            ScreenQuickModifier(live: live, modifier: .ctrl)
                            ScreenQuickModifier(live: live, modifier: .opt)
                            ScreenQuickModifier(live: live, modifier: .shift)
                        }
                        .quickGlass()
                        HStack(spacing: 0) {
                            paste
                            ScreenMicButton(live: live, prominent: true)
                                .frame(width: ScreenQuick.key, height: ScreenQuick.height)
                            more
                        }
                        .quickGlass()
                    }
                }
                .padding(.horizontal, 1)
                .frame(height: ScreenQuick.height)
                .background { HorizontalScrollLock() }
            }
            .scrollBounceBehavior(.basedOnSize, axes: .vertical)
            .scrollClipDisabled()
            .mask {
                // The row fades into the keys beside it, not cut off square.
                LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.03),
                                       .init(color: .black, location: 0.97), .init(color: .clear, location: 1)],
                               startPoint: .leading, endPoint: .trailing)
                    .padding(.vertical, -20)
            }

            HStack(spacing: 0) {
                key(ScreenQuickKey(key: "Tab", symbol: "arrow.right.to.line", label: String(localized: "Tab")))
                ScreenQuickModifier(live: live, modifier: .cmd)
                localInputButton
                keyboardButton
            }
            .quickGlass()

            // The keyboard down, the end is the keys' own hide button:
            // fitted, the row alone still covers the picture's foot, and
            // the switch in its place left no way to put the keys away.
            if live.keyboardCovers, keyboardUp || live.localInputShown || onHide == nil {
                ScreenEndSwitch(live: live)
                    .transition(.opacity.combined(with: .scale(scale: 0.9)))
            } else if let onHide, !keyboardUp, !live.localInputShown {
                Button {
                    Haptics.selection()
                    onHide()
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .frame(width: ScreenQuick.height, height: ScreenQuick.height)
                        .contentShape(Circle())
                }
                .buttonStyle(.pressable)
                .quickGlass(Circle())
                .accessibilityLabel("Hide keys")
                .accessibilityIdentifier("screen.keysHide")
            }
        }
        .frame(height: ScreenQuick.height)
        .animation(Motion.snappy, value: live.keyboardCovers)
        .opacity(live.dictation.isActive ? 0 : 1)
        .allowsHitTesting(!live.dictation.isActive)
        .overlay {
            if live.dictation.isActive {
                DictationPill(dictation: live.dictation) { live.type($0) }
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            }
        }
        .animation(Motion.snappy, value: live.dictation.isActive)
    }

    private var groups: [[ScreenQuickKey]] {
        let front = ScreenWindowOrb.front(live.windowChoices)
        let context = front.map { ScreenQuickContext.of(bundleId: $0.bundleId, app: $0.app) } ?? .other
        return ScreenQuickKeys.groups(context, platform: live.resolvedShortcutPlatform)
    }

    // MARK: Keys

    private func key(_ k: ScreenQuickKey) -> some View {
        ScreenBarKey(live: live, key: k.key, style: ScreenQuickStyle(), then: k.showsTop ? { live.keyboardShowsBottom = false } : nil) {
            Group {
                if let s = k.symbol { Image(systemName: s) } else { Text(k.text ?? "") }
            }
            .font(k.symbol == nil ? .subheadline.weight(.medium) : .footnote.weight(.semibold))
            .foregroundStyle(Theme.Text.primary)
            .frame(minWidth: ScreenQuick.key)
            .padding(.horizontal, k.text != nil && k.text!.count > 2 ? 6 : 0)
        }
        .accessibilityLabel(k.label)
    }

    private var paste: some View {
        Button {
            Haptics.impact(.light)
            live.pastePhoneClipboard()
        } label: {
            Image(systemName: "doc.on.clipboard")
        }
        .buttonStyle(ScreenQuickStyle())
        .disabled(!live.bound)
        .accessibilityLabel("Paste this device's clipboard on the computer")
    }

    private var more: some View {
        Button {
            Haptics.selection()
            moreShown.toggle()
        } label: {
            Image(systemName: moreShown ? "chevron.down" : "ellipsis")
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(ScreenQuickStyle())
        .accessibilityLabel(moreShown ? "Fewer Keys" : "More Keys")
    }

    private var localInputButton: some View {
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { live.toggleLocalInput() }
        } label: {
            Image(systemName: "text.cursor")
                .foregroundStyle(live.localInputShown ? Theme.accent : Theme.Text.primary)
        }
        .buttonStyle(ScreenQuickStyle())
        .disabled(!live.bound)
        .accessibilityLabel(live.localInputShown ? String(localized: "Hide Local Input") : String(localized: "Local Input"))
        .accessibilityIdentifier("screen.localInputToggle")
    }

    /// Up: the keyboard goes down (the row stays, as Yosei's goes with
    /// its keyboard only by this). Down: it comes up.
    private var keyboardButton: some View {
        Button {
            Haptics.selection()
            live.toggleKeyboard()
        } label: {
            Image(systemName: keyboardUp ? "keyboard.chevron.compact.down" : "keyboard")
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(ScreenQuickStyle())
        .background { field() }
        .accessibilityLabel(keyboardUp ? "Hide Keyboard" : "Show Keyboard")
        .accessibilityIdentifier("screen.keyboardToggle")
    }

    // MARK: Apps

    /// The apps on the computer, one icon each, the one in front first.
    private var appList: [ScreenWindowChoice] {
        ScreenLaptopDeck.apps(live.windowChoices, count: 24)
    }

    @ViewBuilder private var apps: some View {
        let list = appList
        if !list.isEmpty {
            HStack(spacing: appsOpen ? 4 : 0) {
                if appsOpen {
                    ForEach(list) { c in
                        Button {
                            Haptics.selection()
                            live.open(dockApp: c)
                            appsOpen = false
                        } label: {
                            ScreenAppIcon(choice: c, side: 28)
                        }
                        .buttonStyle(ScreenQuickStyle(width: 36))
                        .accessibilityLabel(c.app)
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                    Button {
                        Haptics.selection()
                        appsOpen = false
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(ScreenQuickStyle())
                    .accessibilityLabel("Close")
                } else {
                    Button {
                        Haptics.selection()
                        appsOpen = true
                        live.requestOrbWindows()
                    } label: {
                        stack(list)
                    }
                    .buttonStyle(ScreenQuickStyle(width: 60))
                    .accessibilityLabel(list.first.map { String(localized: "Apps, \($0.app) in front") } ?? String(localized: "Apps"))
                }
            }
            .padding(.horizontal, appsOpen ? 4 : 0)
            .quickGlass()
            .accessibilityIdentifier("screen.apps")
        }
    }

    /// The app in front over the next two, fanned to the right.
    private func stack(_ list: [ScreenWindowChoice]) -> some View {
        ZStack(alignment: .leading) {
            ForEach(Array(list.prefix(3).enumerated().reversed()), id: \.element.id) { i, c in
                ScreenAppIcon(choice: c, side: 26 - CGFloat(i) * 3)
                    .offset(x: CGFloat(i) * 12)
                    .shadow(color: .black.opacity(i == 0 ? 0 : 0.35), radius: 2, x: -1)
            }
        }
        .frame(width: 50, alignment: .leading)
    }
}

// MARK: - Pieces

/// An app's icon, or its initial on a tile while the computer hasn't sent one.
struct ScreenAppIcon: View {
    let choice: ScreenWindowChoice
    let side: CGFloat

    var body: some View {
        Group {
            if let image = choice.icon {
                Image(uiImage: image).resizable().interpolation(.high)
            } else {
                RoundedRectangle(cornerRadius: side * 0.22, style: .continuous)
                    .fill(Color.white.opacity(0.18))
                    .overlay {
                        Text(String(choice.app.prefix(1)))
                            .font(.system(size: side * 0.5, weight: .semibold))
                            .foregroundStyle(Theme.Text.primary)
                    }
            }
        }
        .frame(width: side, height: side)
    }
}

/// A key's look in the row: its glyph on the piece's glass, a square of
/// the row's height; a press dims it, the glass under it lights.
struct ScreenQuickStyle: ButtonStyle {
    var width: CGFloat = ScreenQuick.key
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.semibold))
            .foregroundStyle(enabled ? Theme.Text.primary : Theme.Text.tertiary)
            .frame(minWidth: width, minHeight: ScreenQuick.height, maxHeight: ScreenQuick.height)
            .contentShape(Rectangle())
            .background {
                Capsule()
                    .fill(Color.white.opacity(configuration.isPressed ? 0.22 : 0))
                    .padding(3)
            }
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(configuration.isPressed ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.18), value: configuration.isPressed)
    }
}

/// ⌘ ⌃ ⌥ ⇧ in the row: lit while held for the next key, filled while locked.
struct ScreenQuickModifier: View {
    let live: ScreenLiveModel
    let modifier: ScreenModifier

    var body: some View {
        let hold = live.modifiers.hold(modifier)
        Button {
            Haptics.selection()
            live.modifiers.tap(modifier)
        } label: {
            Text(modifier.glyph)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(hold == .locked ? Color.black : hold == .once ? Color.white : Theme.Text.primary)
                .frame(width: 28, height: 28)
                .background {
                    Circle()
                        .fill(hold == .locked ? Color.white : hold == .once ? Color.white.opacity(0.24) : .clear)
                }
                .animation(Motion.snappy, value: hold)
        }
        .buttonStyle(ScreenQuickStyle())
        .accessibilityLabel(modifier.name)
        .accessibilityValue(hold == .locked ? "Locked" : hold == .once ? "Held for the next key" : "Off")
    }
}

/// The small screen at the row's end, with the keyboard over the picture:
/// a frame marks the part of the computer's screen in sight above the
/// keyboard, and a tap shows the other end, as Yosei's.
struct ScreenEndSwitch: View {
    let live: ScreenLiveModel

    var body: some View {
        let aspect = live.displaySize.width > 0 && live.displaySize.height > 0
            ? live.displaySize.width / live.displaySize.height : 16 / 10
        let h: CGFloat = 30
        let w = min(max(h * aspect, 22), 52)
        let seen = min(max(live.keyboardSeen, 0.2), 1)
        Button {
            Haptics.selection()
            live.keyboardShowsBottom.toggle()
        } label: {
            ZStack(alignment: live.keyboardShowsBottom ? .bottom : .top) {
                RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .fill(Color.white.opacity(0.14))
                    .overlay {
                        if let frame = live.frame {
                            Image(uiImage: frame).resizable().scaledToFill().opacity(0.8)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                RoundedRectangle(cornerRadius: 3, style: .continuous)
                    .strokeBorder(Color.white, lineWidth: 1.5)
                    .frame(height: h * seen)
            }
            .frame(width: w, height: h)
            .frame(width: ScreenQuick.height + 4, height: ScreenQuick.height)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .quickGlass(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityLabel(live.keyboardShowsBottom ? "Show Top of Screen" : "Show Bottom of Screen")
        .accessibilityIdentifier("screen.keyboardEnd")
    }
}

private let quickGlassBackdrop = Color(red: 0x14 / 255, green: 0x14 / 255, blue: 0x18 / 255)

extension View {
    /// One piece of dark frosted glass over the remote screen: matches Android's
    /// dark `quickGlass` so white and light-grey labels (quick keys, game pad,
    /// controller chip) stay crisp and evenly dark over light-mode desktops
    /// instead of washing out to `#C8C8C8` (iOS 26 `.clear.tint` attenuates low
    /// dark alphas over bright video).
    func quickGlass<S: Shape>(_ shape: S) -> some View {
        background(quickGlassBackdrop.opacity(0.76), in: shape)
            .floatingChrome(shape, interactive: false, clear: true)
            .environment(\.colorScheme, .dark)
    }

    func quickGlass() -> some View { quickGlass(Capsule()) }
}
