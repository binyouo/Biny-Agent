// The computer's screen on the phone: only ever full screen (2026-12-07:
// "远程桌面只能有全屏模式，不能有其他模式"). There used to be a Computer
// page — a status line, the picture in the room it left, a keyboard bar —
// with a Full screen button, and the full page came up over it. On an
// iPhone Duo the full page kept falling back to that page (folded and
// unfolded, by the hinge, by rebuilds of the presentations under it), the
// bug of many fixes. Now there is no page under it to fall back to: the
// full page (ScreenFullView) is the page, and its close leaves the
// computer.

import SwiftUI
import UIKit
import WebRTC

struct ScreenLiveView: View {
    let live: ScreenLiveModel
    /// Leaves the computer: the full page's close.
    let onClose: () -> Void

    var body: some View {
        ScreenFullView(live: live, onClose: onClose)
            .background(Color.black.ignoresSafeArea())
            .onAppear {
                #if DEBUG
                devHooks()
                #endif
            }
    }

    #if DEBUG
    private func devHooks() {
        if DevFlags.screenWindows != "" {
            // "desktop": the stand-in Mac's whole desktop, its windows
            // listed (the window orb's).
            let mode = DevFlags.screenWindows
            live.debugSeedWindows(targeting: mode == "window" || mode == "closed" || mode == "settings")
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(900))
                if mode == "closed" {
                    live.debugReceive(["type": "status", "bound": true, "width": 1512, "height": 982,
                                       "windows": true, "windowClosed": true])
                } else if mode != "window" && mode != "desktop" {
                    live.openTargetPicker(on: .fullScreen)
                }
            }
        } else if DevFlags.screenMouse != "", !live.bound {
            // The stand-in Mac, on the whole desktop.
            live.debugSeedWindows(targeting: false)
        }
        if let after = ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_FIELD_FOCUS"].flatMap(Double.init) {
            // The Mac's focus going into a field a moment after a click
            // from the phone, as screen-live.ts tells it.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(after))
                live.debugReceive(["type": "focus", "editable": true, "after": "click"])
            }
        }
        if ProcessInfo.processInfo.environment["BINY_DEV_SCREEN_KEYBOARD"] == "1" {
            // The phone's keyboard up over the picture, as a click into a field on the Mac raises it.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1500))
                live.keyboardShown = true
            }
        }
    }
    #endif
}


// MARK: - Lock screen

/// Shown while the Mac sits behind its lock screen: its login password
/// unlocks it from here, as remote-desktop apps do. Remembered (in this
/// phone's Keychain) it is typed for you the next time the phone finds
/// the computer locked.
struct ScreenUnlockCard: View {
    let live: ScreenLiveModel

    @State private var password = ""
    @State private var remember = true
    @FocusState private var focused: Bool

    private var unlocking: Bool { live.unlockState == .unlocking }

    private var failure: String? {
        if case .failed(let message) = live.unlockState { return message }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "lock.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(width: 20, height: 20)
                VStack(alignment: .leading, spacing: 2) {
                    Text("The computer is locked")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                    Text(failure ?? (unlocking ? String(localized: "Unlocking…") : String(localized: "Enter its login password to unlock it.")))
                        .font(.footnote)
                        .foregroundStyle(failure != nil ? Theme.Text.destructive : Theme.Text.secondary)
                        .contentTransition(.opacity)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                SecureField("Login password", text: $password)
                    .textContentType(nil)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.go)
                    .onSubmit(submit)
                    .focused($focused)
                    .disabled(unlocking)
                    .padding(.horizontal, 12)
                    .frame(height: 40)
                    .background(Theme.Surface.composer, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Button(action: submit) {
                    ZStack {
                        if unlocking {
                            ProgressView().tint(Theme.Palette.primaryForeground)
                        } else {
                            Image(systemName: "arrow.right")
                                .font(.subheadline.weight(.semibold))
                        }
                    }
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(width: 40, height: 40)
                    .background(Theme.accent, in: Circle())
                    .opacity(password.isEmpty && !unlocking ? 0.45 : 1)
                }
                .buttonStyle(.pressable)
                .disabled(password.isEmpty || unlocking)
                .accessibilityLabel("Unlock")
            }
            Toggle(isOn: $remember) {
                Text("Remember on this iPhone")
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
            }
            .toggleStyle(.binySwitch)
        }
        .padding(16)
        .floatingChrome(RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: false)
        .frame(maxWidth: 440)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, 12)
        .animation(Motion.snappy, value: live.unlockState)
        .onChange(of: live.unlockState) { _, state in
            if case .failed = state { password = "" }
        }
    }

    private func submit() {
        guard !password.isEmpty, !unlocking else { return }
        Haptics.impact(.light)
        focused = false
        live.unlock(password: password, remember: remember)
    }
}

/// Windows behind its lock screen, over the last picture: no app can see or
/// type into it, so the card says where to unlock it instead of taking a
/// password, and goes away by itself when the picture comes back. Linux's
/// lock screen takes keys, so there it says to type the password instead.
struct ScreenUnlockAtComputerCard: View {
    var hint: String = ScreenLiveModel.unlockAtComputerText
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "lock.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text("The computer is locked")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(Theme.Text.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .floatingChrome(RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: false)
        .frame(maxWidth: 440)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, 12)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("screen.unlockAtComputer")
    }
}

/// Lock the computer from the phone (as ⌃⌘Q does at the desk).
struct ScreenLockButton: View {
    let live: ScreenLiveModel

    var body: some View {
        Button {
            Haptics.impact(.medium)
            live.lockComputer()
        } label: {
            Image(systemName: "lock")
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Lock computer")
    }
}

// MARK: - Display picker

/// Which of the computer's monitors to show, when it has more than one.
struct ScreenDisplayMenu: View {
    let live: ScreenLiveModel
    var side: CGFloat = 28

    var body: some View {
        Menu {
            Picker("Display", selection: Binding(
                get: { live.displayId ?? live.displays.first(where: \.primary)?.id ?? -1 },
                set: { id in
                    Haptics.selection()
                    live.choose(display: id)
                }
            )) {
                ForEach(live.displays) { d in
                    VStack {
                        Text(d.name)
                        if d.width > 0 { Text(verbatim: "\(d.width) × \(d.height)") }
                    }
                    .tag(d.id)
                }
            }
            .pickerStyle(.inline)
        } label: {
            Image(systemName: "display.2")
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: side, height: side)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Display")
    }
}

// MARK: - Workspaces

/// The shown monitor's workspaces (Hyprland, Sway), like the bar on that
/// desk: the label is the one on screen, the menu switches to another.
struct ScreenWorkspaceMenu: View {
    let live: ScreenLiveModel
    var side: CGFloat = 28
    var floating = false

    var body: some View {
        let current = live.workspaces.first(where: \.active)
        Menu {
            Picker("Workspace", selection: Binding(
                get: { current?.id ?? "" },
                set: { id in
                    guard id != current?.id else { return }
                    Haptics.selection()
                    live.show(workspace: id)
                }
            )) {
                ForEach(live.workspaces) { w in
                    VStack {
                        Text(verbatim: w.name)
                        if !w.apps.isEmpty { Text(verbatim: w.apps.joined(separator: ", ")) }
                    }
                    .tag(w.id)
                }
            }
            .pickerStyle(.inline)
        } label: {
            Text(verbatim: current?.name ?? "–")
                .font(.footnote.weight(.semibold).monospacedDigit())
                .lineLimit(1)
                .foregroundStyle(Theme.Text.primary)
                .padding(.horizontal, 6)
                .frame(minWidth: side, minHeight: side)
                .background {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .strokeBorder(Theme.Text.secondary.opacity(floating ? 0 : 0.5), lineWidth: 1)
                        .padding(4)
                }
                .contentShape(Rectangle())
                .contentTransition(.numericText())
                .animation(Motion.snappy, value: current?.id)
        }
        .accessibilityLabel("Workspace")
        .accessibilityValue(Text(verbatim: current?.name ?? ""))
    }
}

// MARK: - Keyboard bar

/// The computer's desktop in a sheet of its own: from the button beside
/// Settings on the chats list, and from an agent pane's menu.
/// A tab of the computer's Chrome, live (`/ws/chrome?tab=`): the page
/// that a link from an agent's chat opened there, with the sign-ins only
/// that computer has.
private struct RemoteBrowserPage: View {
    @AppEnvironment private var app
    let tab: Int
    @State private var live: BrowserLiveModel?

    var body: some View {
        Group {
            if let live {
                BrowserLiveView(live: live, path: "/ws/chrome?ack=1&tab=\(tab)", chrome: true)
            } else {
                Theme.Surface.grouped
            }
        }
        .onAppear { if live == nil { live = BrowserLiveModel(app: app) } }
    }
}

/// The computer, as the chats list, herdr and an agent pane open it: its
/// screen, full (ScreenLiveView). A tab of the computer's Chrome that a
/// link from an agent's chat opened there is a page of its own, with Done.
struct ComputerSheet: View {
    let live: ScreenLiveModel
    /// The link this sheet came up to show in the computer's browser, if any.
    var link: URL? = nil
    let done: () -> Void

    var body: some View {
        if live.chromeTab != nil || live.openingLink != nil {
            browserPage
        } else {
            ScreenLiveView(live: live, onClose: done)
        }
    }

    private var browserPage: some View {
        NavigationStack {
            Group {
                if let tab = live.chromeTab {
                    RemoteBrowserPage(tab: tab)
                } else {
                    Theme.Surface.grouped
                }
            }
                .overlay {
                    if let opening = live.openingLink {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("Opening \(opening.host() ?? opening.absoluteString) on the computer…")
                                .font(.subheadline)
                                .foregroundStyle(Theme.Text.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .padding(20)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Theme.Surface.background)
                        .transition(.opacity)
                    }
                }
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: live.openingLink)
                .navigationTitle(link?.host() ?? String(localized: "Computer"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if let link {
                        // The way back to this phone for a link that needs nothing of the computer's.
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Open on This Device", systemImage: "safari") {
                                UIApplication.shared.open(link)
                                done()
                            }
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done", action: done)
                    }
                }
        }
        .background(Theme.Surface.background.ignoresSafeArea())
    }
}

extension View {
    /// The computer, presented: always the whole screen, never a sheet
    /// (the full page is its only page). The presentation's background is
    /// clear and the page brings its own black: a full-screen presentation
    /// with a background of its own takes the pages under it off the
    /// screen, and an iPhone Duo's pages off the screen read another width
    /// and lay out again.
    func computerCover(item: Binding<ScreenLiveModel?>,
                       @ViewBuilder content: @escaping (ScreenLiveModel) -> some View) -> some View {
        fullScreenCover(item: item) { m in
            content(m)
                .environment(\.pageSheetFillsScreen, true)
                .presentationBackground(.clear)
        }
    }

    func computerCover(isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> some View) -> some View {
        fullScreenCover(isPresented: isPresented) {
            content()
                .environment(\.pageSheetFillsScreen, true)
                .presentationBackground(.clear)
        }
    }
}


/// A row of keys the software keyboard lacks, then the keyboard button:
/// the phone's keyboard types straight into whatever has focus on the
/// computer, with no box to type into first. ⌘ ⌃ ⌥ ⇧ stay held for the
/// next key (twice: locked), and ⋯ opens the function keys and shortcuts.
/// Shared by the Screen tab and the full-screen page.
struct ScreenKeyboardBar: View {
    let live: ScreenLiveModel
    /// Over the picture (the full-screen page): a dark glass panel, the
    /// keyboard's own look, so it reads as one with the keyboard under it.
    var floating = false
    /// Puts the bar away, keyboard and all (the full-screen page: back to
    /// its corner button). Nil: the bar has no way out of its own.
    var onHide: (() -> Void)? = nil

    @Environment(\.screenKeyFill) private var fillOverride
    /// Every key on the bar, modifiers and Paste included, wears this one
    /// fill. The bar's own keys once took the composer's (opaque) while the
    /// modifiers took the see-through one from the environment: over a
    /// light desktop half the row was grey and half black (photo, a Duo,
    /// 2026-12-02 19:25).
    private var keyFill: Color { floating ? Self.floatingFill : fillOverride ?? Theme.Surface.composer }
    /// The keys' fill on the floating panel: the system keyboard's keys
    /// on its dark glass.
    static let floatingFill = Color.white.opacity(0.14)
    /// The floating panel's tint: dark enough that the desktop under it
    /// never shows through as a light patch beside a dark one.
    static let floatingTint = Color.black.opacity(0.55)

    @State private var moreShown = false
    /// What the phone's input method is still composing (pinyin, kana):
    /// shown in the button, since the field it lives in is not.
    @State private var composing = ""
    /// This bar's claim on the keyboard (the frontmost bar holds it).
    @State private var owner = UUID()

    private var typingFocused: Binding<Bool> {
        Binding(
            get: { live.keyboardShown && live.keyboardOwners.last == owner },
            set: { on in
                // Only the bar in front speaks for the keyboard: the one
                // under the full-screen page letting go of it is not the
                // user closing it.
                guard live.keyboardOwners.last == owner, on != live.keyboardShown else { return }
                live.keyboardShown = on
            }
        )
    }

    private static let keys: [(label: String, symbol: String?, key: String)] = [
        ("esc", nil, "Escape"),
        ("tab", nil, "Tab"),
        ("", "arrow.up", "up"),
        ("", "arrow.down", "down"),
        ("", "arrow.left", "left"),
        ("", "arrow.right", "right"),
        ("⌘ space", nil, "cmd+space"),
        ("⌘ tab", nil, "cmd+tab"),
        ("⌘ C", nil, "cmd+c"),
        ("⌘ V", nil, "cmd+v"),
        ("⌘ Z", nil, "cmd+z"),
    ]

    var body: some View {
        Group {
            if floating {
                // The full-screen page: Yosei's one row of glass.
                ScreenQuickRow(live: live, keyboardUp: typingFocused.wrappedValue, composing: composing,
                               moreShown: $moreShown, field: { typingField }, onHide: onHide)
            } else {
                panel
                    .modifier(ScreenBarSurface(floating: false))
            }
        }
        .environment(\.screenKeyFill, keyFill)
        .onChange(of: live.dictation.isActive) { _, active in
            if active {
                live.keyboardShown = false
                live.localInputShown = false
            }
        }
        .onAppear { live.claimKeyboard(owner) }
        .onDisappear { live.releaseKeyboard(owner) }
    }

    /// The keyboard's way onto the computer, unseen: it only has to hold
    /// the keyboard up.
    private var typingField: some View {
        LiveTypingField(focused: typingFocused, onType: { live.type($0) }, onKey: { live.key($0) },
                        onPaste: { live.pastePhoneClipboard() }, onRepeat: { live.rawKey($0) },
                        onComposing: { composing = $0 })
            .frame(width: 1, height: 1)
            .opacity(0.02)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    /// The Screen tab's bar: a row of keys over the keyboard's own row.
    private var panel: some View {
        VStack(spacing: 0) {
            if moreShown {
                ScreenMoreKeys(live: live)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                Divider().overlay(Theme.Surface.separator)
            }
            HStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ScreenPasteButton(live: live, fill: floating ? keyFill : nil)
                        ForEach(ScreenModifier.allCases) { m in
                            ScreenModifierKey(live: live, modifier: m)
                        }
                        Rectangle()
                            .fill(Theme.Surface.separator)
                            .frame(width: 1, height: 18)
                            .padding(.horizontal, 2)
                        ForEach(Self.keys, id: \.key) { k in
                            ScreenBarKey(live: live, key: k.key, style: PressableStyle()) {
                                Group {
                                    if let s = k.symbol { Image(systemName: s) } else { Text(k.label) }
                                }
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(Theme.Text.primary)
                                .frame(minWidth: 34)
                                .frame(height: 30)
                                .padding(.horizontal, 8)
                                .background(keyFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                        }
                    }
                    .padding(.leading, Theme.Spacing.gutter)
                    .padding(.trailing, 6)
                    .padding(.top, 8)
                    .padding(.bottom, 2)
                    .background { HorizontalScrollLock() }
                }
                .scrollBounceBehavior(.basedOnSize, axes: .vertical)
                Button {
                    Haptics.selection()
                    moreShown.toggle()
                } label: {
                    Image(systemName: moreShown ? "chevron.down" : "ellipsis")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(moreShown ? Color.white : Theme.Text.primary)
                        .frame(width: 34, height: 30)
                        .background(moreShown ? Theme.accent : keyFill,
                                    in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .contentTransition(.symbolEffect(.replace))
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(moreShown ? "Fewer Keys" : "More Keys")
                .padding(.trailing, Theme.Spacing.gutter)
                .padding(.top, 8)
                .padding(.bottom, 2)
            }

            // While dictating, the words take the row the field had.
            ZStack {
                HStack(spacing: 8) {
                    ScreenBarKey(live: live, key: "Backspace", style: ScreenGlyphStyle()) {
                        Image(systemName: "delete.left")
                    }
                    .accessibilityLabel("Delete")

                    keyboardButton
                        .background { typingField }

                    ScreenMicButton(live: live)

                    ScreenBarKey(live: live, key: "Enter", style: ScreenGlyphStyle()) {
                        Image(systemName: "return")
                    }
                    .accessibilityLabel("Return")

                    if let onHide {
                        Button {
                            Haptics.selection()
                            onHide()
                        } label: {
                            Image(systemName: "chevron.down")
                        }
                        .buttonStyle(ScreenGlyphStyle())
                        .accessibilityLabel("Hide keys")
                        .accessibilityIdentifier("screen.keysHide")
                    }
                }
                .opacity(dictating ? 0 : 1)
                .allowsHitTesting(!dictating)

                if dictating {
                    DictationPill(dictation: live.dictation) { live.type($0) }
                        .transition(.opacity.combined(with: .scale(scale: 0.96)))
                }
            }
            .animation(Motion.snappy, value: dictating)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.vertical, 8)
        }
        .animation(Motion.snappy, value: moreShown)
    }

    private var dictating: Bool { live.dictation.state != .idle }

    /// Opens and closes the phone's keyboard by hand; it also comes up by
    /// itself when a click on the Mac lands in a text field. While an
    /// input method composes, the button shows the word being composed.
    private var keyboardButton: some View {
        let up = typingFocused.wrappedValue
        return Button {
            Haptics.selection()
            live.toggleKeyboard()
        } label: {
            HStack(spacing: 6) {
                if up, !composing.isEmpty {
                    Text(composing)
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                        .truncationMode(.head)
                } else {
                    Image(systemName: up ? "keyboard.chevron.compact.down" : (live.focusSecure ? "lock" : "keyboard"))
                        .contentTransition(.symbolEffect(.replace))
                    Text(up ? (live.focusSecure ? "Typing a password" : "Typing on the computer") : "Keyboard")
                        .lineLimit(1)
                }
            }
            .font(.subheadline)
            .foregroundStyle(up ? Theme.Text.secondary : Theme.Text.primary)
            .frame(maxWidth: .infinity)
            .frame(height: 36)
            .padding(.horizontal, 12)
            .background(keyFill, in: Capsule())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(up ? "Hide Keyboard" : "Show Keyboard")
    }
}

extension EnvironmentValues {
    /// The keys' fill on the keyboard bar (nil: the composer's).
    @Entry var screenKeyFill: Color? = nil
}

/// The keyboard bar's own surface: the page's under the Screen tab, a dark
/// glass panel floating over the picture on the full-screen page. Clear
/// glass let the desktop through: over a light window the panel went
/// white and its keys washed out, beside the dark keyboard under it.
private struct ScreenBarSurface: ViewModifier {
    let floating: Bool

    func body(content: Content) -> some View {
        if floating {
            content
                .floatingChrome(RoundedRectangle(cornerRadius: 22, style: .continuous),
                                tint: ScreenKeyboardBar.floatingTint, interactive: false)
        } else {
            content
                .background(Theme.Surface.background)
                .overlay(alignment: .top) { Divider().overlay(Theme.Surface.separator) }
        }
    }
}

/// The keyboard's way onto the computer: each character goes over as it
/// is typed, with nothing to send. Only text an input method is still
/// composing (pinyin, kana) stays here, so it is picked on the phone and
/// goes over once chosen. Delete is the computer's Backspace, and Return
/// its Enter.
///
/// The field is never empty: it holds an invisible zero-width space before
/// the caret. An empty field reads to the keyboard as the start of a
/// sentence, and keyboards (third-party ones especially, whatever the
/// field asks for) answer with Shift on — every letter typed after a
/// clear-out came out capitalised on the Mac. With something before the
/// caret the keyboard stays lowercase, and Delete always has something to
/// delete, so every keyboard sends it. A paste (the menu's, or ⌘V on a
/// hardware keyboard) is the phone's clipboard pasted there, whole, not
/// typed out key by key.
struct LiveTypingField: UIViewRepresentable {
    @Binding var focused: Bool
    let onType: (String) -> Void
    let onKey: (String) -> Void
    var onPaste: (() -> Bool)?
    /// A held hardware key repeating (sent as is, bar modifiers aside).
    var onRepeat: ((String) -> Void)?
    /// The text an input method is composing, "" when none.
    var onComposing: ((String) -> Void)?

    static let sentinel = "\u{200B}"

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.text = Self.sentinel
        field.font = .preferredFont(forTextStyle: .subheadline)
        field.adjustsFontForContentSizeCategory = true
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.returnKeyType = .default
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        context.coordinator.parent = self
        field.onEmptyDelete = { onKey("Backspace") }
        field.onPaste = onPaste
        field.forwarder.onCombo = onKey
        field.forwarder.onRepeat = onRepeat ?? onKey
        if focused, !field.isFirstResponder {
            DispatchQueue.main.async { field.becomeFirstResponder() }
        } else if !focused, field.isFirstResponder {
            DispatchQueue.main.async { field.resignFirstResponder() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Field: UITextField {
        var onEmptyDelete: (() -> Void)?
        var onPaste: (() -> Bool)?
        let forwarder = RemoteKeyForwarder()

        private static let commands = RemoteKeyMap.keyCommands(action: #selector(remoteKeyCommand(_:)), except: ["cmd+v"])
        override var keyCommands: [UIKeyCommand]? { markedTextRange == nil ? Self.commands : nil }

        @objc func remoteKeyCommand(_ command: UIKeyCommand) {
            if let combo = RemoteKeyMap.combo(for: command) { forwarder.onCombo?(combo) }
        }

        /// A hardware keyboard is the computer's keyboard: every key and
        /// shortcut goes over as a key press, and the computer's input
        /// method does any composing. Left to the phone: ⌘V (the phone's
        /// clipboard, pasted there) and keys for a word the phone's own
        /// input method is still composing.
        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            guard markedTextRange == nil else { return super.pressesBegan(presses, with: event) }
            let mine = presses.filter { $0.key == nil || RemoteKeyMap.isPaste($0.key) }
            let taken = forwarder.began(presses.subtracting(mine))
            let rest = presses.subtracting(taken)
            if !rest.isEmpty { super.pressesBegan(rest, with: event) }
        }

        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            forwarder.ended(presses)
            super.pressesEnded(presses, with: event)
        }

        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            forwarder.ended(presses)
            super.pressesCancelled(presses, with: event)
        }

        override func resignFirstResponder() -> Bool {
            forwarder.stopAll()
            return super.resignFirstResponder()
        }

        override func deleteBackward() {
            // Only the placeholder space left: the delete is the computer's.
            if markedTextRange == nil, (text ?? "").replacingOccurrences(of: LiveTypingField.sentinel, with: "").isEmpty {
                onEmptyDelete?()
                reset()
            } else {
                super.deleteBackward()
            }
        }

        /// Back to just the placeholder, caret after it.
        func reset() {
            if text != LiveTypingField.sentinel { text = LiveTypingField.sentinel }
            let end = endOfDocument
            if let range = textRange(from: end, to: end), selectedTextRange != range { selectedTextRange = range }
        }

        override func becomeFirstResponder() -> Bool {
            reset()
            return super.becomeFirstResponder()
        }

        override func paste(_ sender: Any?) {
            if onPaste?() != true { super.paste(sender) }
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: LiveTypingField

        init(parent: LiveTypingField) { self.parent = parent }

        /// Whatever the field holds once nothing is being composed has
        /// been typed: it goes over, and the field is back to just the
        /// placeholder space.
        @objc func changed(_ field: UITextField) {
            let raw = field.text ?? ""
            let typed = raw.replacingOccurrences(of: LiveTypingField.sentinel, with: "")
            guard field.markedTextRange == nil else {
                parent.onComposing?(typed)
                return
            }
            parent.onComposing?("")
            if typed.isEmpty {
                // The placeholder itself went (a keyboard that deletes on
                // its own terms): that was a Backspace.
                if !raw.contains(LiveTypingField.sentinel) { parent.onKey("Backspace") }
            } else {
                parent.onType(typed)
            }
            (field as? Field)?.reset()
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            changed(field)
            parent.onKey("Enter")
            return false
        }

        func textFieldDidBeginEditing(_ field: UITextField) {
            if !parent.focused { parent.focused = true }
        }

        func textFieldDidEndEditing(_ field: UITextField) {
            parent.onComposing?("")
            if parent.focused { parent.focused = false }
        }
    }
}

// MARK: - Stage

/// The desktop picture at the display's aspect, zoomable, taking touches.
/// With `interactive` off it is only a picture (the floating thumbnail).
struct ScreenStage: View {
    let live: ScreenLiveModel
    @Binding var zoom: PageZoom
    var interactive = true
    /// The room changes for reasons other than the keyboard (the laptop
    /// layout cuts it at the hinge): the picture always fits the room as it is.
    var followsRoom = false
    /// Where a see-through bar floating over the room's bottom starts
    /// (global): the picture is drawn under it, and laid out to show
    /// whole above it when it can.
    var underTop: CGFloat? = nil
    /// Where the room's use ends with the software keyboard down (global):
    /// the keys bar's top where it rests, or the home indicator's. The
    /// picture fills what is above it, aspect-fit and in the middle, and
    /// that is the shape "Fit to phone screen" asks for. Laid out in the
    /// whole room, the picture went under the keys bar and stopped short
    /// of the top bar's edge: a Duo's picture "only moved up" (2026-11-29
    /// 21:46). The software keyboard coming up still takes only the bottom.
    var restBottom: CGFloat? = nil
    /// The stage reaches under the side bars (the status bar, the camera):
    /// the picture stays clear of them, as far from both edges, and the
    /// margins beside it, under the bars too, are trackpad.
    var clearOfSides = false
    /// Its room is the shape "Fit to phone screen" asks the Mac for: off
    /// for the Screen tab's stage while the full page is over it.
    var tellsCanvas = true
    @Environment(\.displayScale) private var displayScale
    /// This stage, to the model's list of rooms (ScreenPhoneFit.rooms).
    @State private var stageID = UUID()
    /// The room it tells: the steady room, or the room as it is (`followsRoom`).
    @State private var canvas: CGSize = .zero
    /// The phone's keyboard is over the picture and an end was picked for it.
    @State private var keyboardPlaced = false
    /// The room as it was before the keyboard came up: only its width, or
    /// a taller room, replaces it.
    @State private var steady: CGSize = .zero
    /// Signature of the last layout/mode centered at 1×.
    @State private var layoutSignature = ""
    /// Touch-mode taps still showing where they landed.
    @State private var tapMarks: [ScreenTapMark] = []

    private var aspect: CGFloat { Self.aspect(of: live) }

    /// Shows where a touch-mode tap landed; a pointer on the picture already says so.
    private func mark(_ page: CGPoint, secondary: Bool = false) {
        guard !live.mouseMode else { return }
        let m = ScreenTapMark(page: page, secondary: secondary)
        tapMarks.append(m)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(ScreenTapMark.life + 0.05))
            tapMarks.removeAll { $0.id == m.id }
        }
    }

    /// How the picture eases into a new shape (moving onto, or off, the
    /// display at the phone's shape): a morph on screen, strong ease-in-out.
    static let morph = Animation.timingCurve(0.77, 0, 0.175, 1, duration: 0.26)

    /// The desktop's shape (width over height); the old one while the
    /// picture moves to a display of another shape (ScreenLiveModel.shapeHold).
    @MainActor static func aspect(of live: ScreenLiveModel) -> CGFloat {
        if let hold = live.shapeHold, hold.width > 0, hold.height > 0 { return hold.width / hold.height }
        return pictureAspect(display: live.displaySize, drawn: live.drawnPictureSize)
    }

    /// The shape the picture is laid out at: the display's, unless the
    /// picture drawn is plainly another shape (the Mac still naming a
    /// display that went, frames of the one before): then the picture's
    /// own, so the box is the picture as drawn, no black in it, and a
    /// touch is the fraction of what is seen.
    nonisolated static func pictureAspect(display: CGSize, drawn: CGSize?) -> CGFloat {
        let known = display.width > 0 && display.height > 0
        if let drawn, drawn.width > 0, drawn.height > 0, !known || !ScreenPhoneFit.drawn(drawn, fits: display) {
            return drawn.width / drawn.height
        }
        return known ? display.width / display.height : 16 / 9
    }

    /// Where the picture shows in a `room` the stage fills (the box it
    /// shows through, in the middle), in the room's space.
    nonisolated static func pictureRect(_ aspect: CGFloat, in room: CGRect, scale: CGFloat,
                                        mode: ScreenScaleMode = .fit, displaySize: CGSize = .zero) -> CGRect {
        let v = layout(aspect, room: room.size, steady: room.size, scale: scale, mode: mode, displaySize: displaySize).viewport
        return CGRect(x: room.midX - v.width / 2, y: room.midY - v.height / 2, width: v.width, height: v.height)
    }

    @ViewBuilder
    private func stageCanvas(fit: CGSize, viewport: CGSize) -> some View {
        ZStack(alignment: .topLeading) {
            layers
                .frame(width: Self.whole(fit.width * zoom.scale, displayScale),
                       height: Self.whole(fit.height * zoom.scale, displayScale))
                .offset(x: zoom.offset.width, y: zoom.offset.height)
            if live.mouseMode, live.phoneDrawsPointer {
                ScreenCursor(live: live, fit: fit, zoom: zoom, front: tellsCanvas)
            }
            if !tapMarks.isEmpty, live.displaySize.width > 0 {
                let kx = fit.width / live.displaySize.width * zoom.scale
                let ky: CGFloat? = live.displaySize.height > 0 ? fit.height / live.displaySize.height * zoom.scale : nil
                ScreenTapMarks(marks: tapMarks, k: kx, ky: ky, offset: zoom.offset)
                    .frame(width: viewport.width, height: viewport.height)
            }
        }
        .frame(width: viewport.width, height: viewport.height, alignment: .topLeading)
        .clipped()
    }

    @ViewBuilder
    private func stageTouchOverlay(roomSize: CGSize, fit: CGSize, viewport: CGSize, top: CGFloat, covered: CGFloat, side: CGFloat) -> some View {
        let origin = Self.boxOrigin(viewport, room: roomSize, top: top)
        ZStack(alignment: .topLeading) {
            #if DEBUG
            if origin.x > 60 {
                Color.black.opacity(0.01)
                    .frame(width: origin.x, height: viewport.height)
                    .offset(y: origin.y)
                    .accessibilityElement()
                    .accessibilityLabel(Text(verbatim: "margin"))
                    .accessibilityIdentifier("screen.debugMargin")
                    .allowsHitTesting(false)
            }
            VStack {
                Text(verbatim: "clicks \(live.debugClicks)").accessibilityIdentifier("screen.debugClicks")
                Text(verbatim: "scrolls \(live.debugScrolls)").accessibilityIdentifier("screen.debugScrolls")
                if tellsCanvas {
                    Text(verbatim: "click \(live.debugLastClick)").accessibilityIdentifier("screen.debugLastClick")
                }
            }
            .font(.system(size: 4)).opacity(0.01).allowsHitTesting(false)
            #endif
            PageTouchSurface(size: fit, pageSize: live.displaySize, zoom: $zoom, viewport: viewport, origin: origin,
                             covered: covered, longPress: true, pointer: live.mouseMode ? { live.cursor } : nil,
                             tapDrag: true, mouse: true, anchorDrag: true, perAxis: true, onEvent: handle)
            if live.mouseMode, live.bound, fit.width > 0 {
                ScreenScrollStrip(live: live, k: live.displaySize.width / fit.width / zoom.scale)
                    .frame(height: max(min(viewport.height - covered, roomSize.height - origin.y), 0))
                    .offset(x: Self.stripX(room: roomSize.width, side: side), y: max(origin.y, 0))
            }
        }
        .frame(width: roomSize.width, height: roomSize.height, alignment: .topLeading)
    }

    #if DEBUG
    private func stageDebugValue(roomSize: CGSize, laid: CGSize, fit: CGSize, viewport: CGSize) -> String {
        let zoomStr = String(format: "%.3f", zoom.scale)
        let aspectStr = String(format: "%.4f", aspect)
        let canvasTag = tellsCanvas ? " tells canvas" : ""
        return "video link \(live.debugVideoLinks) room \(VideoLog.text(roomSize)) laid \(VideoLog.text(laid)) fit \(VideoLog.text(fit)) viewport \(VideoLog.text(viewport)) zoom \(zoomStr) aspect \(aspectStr)\(canvasTag)"
    }
    #endif

    var body: some View {
        if interactive {
            // The stage owns the whole room. At 1× the picture sits in the
            // middle of it, letterboxed to the Mac's shape; as it is zoomed
            // the box it shows through grows with it, up to the room, so a
            // phone held upright stops looking at a strip of a magnified
            // desktop and sees as much of it as the screen can hold.
            //
            // The keyboard coming up takes the bottom of the room, nothing
            // else: the picture keeps its size and its zoom, laid out in the
            // room as it was, rising only into the band above it (see
            // `layout`), and the keyboard covers what is still under it.
            // Dragging brings that part up.
            // Laying it out in the shorter room shrank the 1× picture and
            // moved it, a zoom along with it.
            GeometryReader { room in
                let side = clearOfSides ? Self.side(room.safeAreaInsets) : 0
                // What the picture is laid out in: the room less a side
                // bar's width off both sides, so it stays in the middle.
                let inner = CGSize(width: max(0, room.size.width - 2 * side), height: room.size.height)
                let top = room.frame(in: .global).minY
                let open = Self.rested(Self.open(inner, maxY: room.frame(in: .global).maxY, underTop: underTop),
                                       top: top, restBottom: restBottom)
                let keptSteady = Self.rested(followsRoom ? inner : steady, top: top, restBottom: restBottom)
                let g = Self.layout(aspect, room: open, steady: keptSteady, scale: zoom.scale,
                                    mode: live.scaleMode, displaySize: live.displaySize)
                let fit = g.fit
                let viewport = g.viewport
                let modeSig = Self.modeSignature(mode: live.scaleMode, laid: g.room, aspect: aspect,
                                                 displaySize: live.displaySize, resetNonce: live.zoomResetNonce)
                stageCanvas(fit: fit, viewport: viewport)
                .overlay(alignment: .top) { ScreenFrozenBadge(frozen: live.frozen != nil && !live.unlockAtComputer).padding(.top, 10) }
                .overlay(alignment: .topLeading) {
                    ScreenMinimap(live: live, zoom: zoom, fit: fit, viewport: viewport)
                        .padding(.leading, 12)
                        .padding(.top, max(12, room.safeAreaInsets.top - g.lift + 8))
                }
                // A view, not a colour: a colour background runs into the
                // safe area its box touches. Fitted sideways with the keys
                // bar, the box (749.9 of a 750 room) met both sides' edges
                // and the picture's element grew to the screen's 874.
                .background { Color.black }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Computer screen")
                .accessibilityIdentifier("screen.stage")
                #if DEBUG
                .accessibilityValue(stageDebugValue(roomSize: room.size, laid: g.room, fit: fit, viewport: viewport))
                #endif
                .frame(width: g.room.width, height: g.room.height)
                .offset(y: -g.lift)
                .frame(width: room.size.width, height: room.size.height, alignment: .top)
                .clipped()
                #if DEBUG
                // The room the picture fills, from the room's top, for a UI
                // test to measure the picture against (ScreenTopBandUITests):
                // behind the picture, which stays the one hit there. Not the
                // Screen tab's under the full page: its room isn't shown.
                .background(alignment: .topLeading) {
                    if tellsCanvas {
                        Color.black.opacity(0.01)
                            .frame(width: inner.width, height: open.height)
                            .offset(x: side)
                            .accessibilityElement()
                            .accessibilityLabel(Text(verbatim: "room"))
                            .accessibilityIdentifier("screen.room")
                            .allowsHitTesting(false)
                    }
                }
                #endif
                // One touch view over the whole room, the box at `origin` in
                // it, so finger and picture agree. The black beside or below
                // the picture takes a pinch, and a trackpad's moves (its own,
                // not where the finger is), as the picture does, up to the
                // screen's edges (`clearOfSides`). With one window shown
                // that black is most of the screen sideways: a pinch landing
                // on it, or on it and the picture, did nothing (Discord: Been).
                .overlay(alignment: .topLeading) {
                    stageTouchOverlay(roomSize: room.size, fit: fit, viewport: viewport, top: g.top, covered: g.covered, side: side)
                }
                .onChange(of: inner, initial: true) { [open, side, top] _, size in
                    let turned = steady != .zero && size.width != steady.width
                    if turned { live.screenResized() }
                    if followsRoom || steady.width != size.width || size.height > steady.height { steady = size }
                    canvas = Self.rested(followsRoom ? size : steady, top: top, restBottom: restBottom)
                    tellCanvas()
                    let shown = CGSize(width: size.width, height: min(size.height, open.height))
                    let kept = Self.rested(followsRoom ? size : steady, top: top, restBottom: restBottom)
                    let l = Self.layout(aspect, room: shown, steady: kept, scale: zoom.scale,
                                        mode: live.scaleMode, displaySize: live.displaySize)
                    Log.view.info("screen stage: room \(VideoLog.text(size))\(side > 0 ? " sides \(Int(side))" : "") steady \(VideoLog.text(steady)) picture \(VideoLog.text(CGSize(width: Self.whole(l.fit.width * zoom.scale, displayScale), height: Self.whole(l.fit.height * zoom.scale, displayScale)))) top \(String(format: "%.1f", l.top)) lift \(String(format: "%.1f", l.lift)) covered \(String(format: "%.1f", l.covered)) zoom \(String(format: "%.2f", zoom.scale)) mode \(live.scaleMode.rawValue)\(followsRoom ? " follows" : "")\(shown.height < size.height ? " open \(Int(shown.height))" : "")")
                    // The room changed shape (the phone turned): reset zoom and
                    // re-center for the current display mode.
                    if turned {
                        let base = Self.layout(aspect, room: shown, steady: kept, scale: 1,
                                               mode: live.scaleMode, displaySize: live.displaySize)
                        zoom = ScreenScaleMode.defaultZoom(fit: base.fit, viewport: base.viewport)
                        return
                    }
                    // The keyboard went down: what it covered must be
                    // picture again, not black.
                    let now = Self.layout(aspect, room: shown, steady: kept, scale: zoom.scale,
                                          mode: live.scaleMode, displaySize: live.displaySize)
                    let floorX = now.viewport.width - now.fit.width * zoom.scale
                    let floorY = now.viewport.height - now.covered - now.fit.height * zoom.scale
                    if zoom.offset.width < floorX { zoom.offset.width = min(0, floorX) }
                    if zoom.offset.height < floorY { zoom.offset.height = min(0, floorY) }
                }
                .onChange(of: modeSig, initial: true) { _, sig in
                    let first = layoutSignature.isEmpty
                    guard sig != layoutSignature else { return }
                    layoutSignature = sig
                    if first, live.scaleMode == .fit { return }
                    if first, zoom.scale != 1 { return }
                    let base = Self.layout(aspect, room: open, steady: keptSteady, scale: 1,
                                           mode: live.scaleMode, displaySize: live.displaySize)
                    zoom = ScreenScaleMode.defaultZoom(fit: base.fit, viewport: base.viewport)
                }
                // The keyboard over the picture's bottom: one end of the
                // computer's screen above it, its bottom unless the click
                // that brought the keyboard was up top, and the keys bar's
                // button flips between them, as Yosei's (2026-12-07): kept
                // where it was, the keyboard hid a chat's field at the
                // bottom of the Mac's screen.
                .onChange(of: g.covered, initial: true) { _, covered in
                    if tellsCanvas {
                        live.keyboardCovers = covered > 0.5
                        let picture = g.fit.height * zoom.scale
                        live.keyboardSeen = picture > 0 ? min((g.viewport.height - covered) / picture, 1) : 1
                    }
                    placeUnderKeyboard(g, covered: covered)
                }
                .onChange(of: live.keyboardShown) { placeUnderKeyboard(g, covered: g.covered) }
                .onChange(of: live.localInputShown) { placeUnderKeyboard(g, covered: g.covered) }
                .onChange(of: live.keyboardShowsBottom) { placeUnderKeyboard(g, covered: g.covered) }
                .onDisappear { if tellsCanvas { live.keyboardCovers = false } }
                // The keys bar shown or hidden: the room the picture fills
                // changes shape, and so does the one the Mac is asked for.
                .onChange(of: restBottom) { [top, inner] _, rest in
                    canvas = Self.rested(followsRoom ? inner : steady, top: top, restBottom: rest)
                    tellCanvas()
                }
                // How big the picture is shown: the Mac sends no more.
                .task(id: CGSize(width: fit.width * zoom.scale * displayScale, height: fit.height * zoom.scale * displayScale)) {
                    live.noteView(CGSize(width: fit.width * zoom.scale * displayScale, height: fit.height * zoom.scale * displayScale))
                }
            }
            .transaction { if $0.animation != Self.morph { $0.animation = nil } }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { Self.logKeyboard("shows", $0, live) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { Self.logKeyboard("hides", $0, live) }
            .onChange(of: live.rtcActive) { _, on in Log.view.info("screen video: link \(on ? "active" : "inactive")") }
            .onChange(of: drewTrack) { _, now in Log.view.info("screen video: \(now == nil ? "still picture shown" : "video shown over the still")") }
            .onChange(of: tellsCanvas) { tellCanvas() }
            // Back on screen (the page moved to the other display as a Duo
            // opened out): its room was taken away when it went, and a room
            // that hadn't changed since was never told again, so the Mac
            // kept the folded shape and an open Duo showed it in black bars
            // (photo, 2026-12-10 19:59).
            .onAppear { if canvas != .zero { tellCanvas() } }
            .onDisappear { live.dropPhoneCanvas(stageID) }
        } else {
            Color.clear
                .aspectRatio(aspect, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .overlay { layers }
                .clipped()
                .background(Color.black)
                .transaction { if $0.animation != Self.morph { $0.animation = nil } }
        }
    }

    /// Tells the model this stage's room, or (under the full page) that it
    /// has none to tell.
    private func tellCanvas() {
        if tellsCanvas, canvas != .zero { live.notePhoneCanvas(canvas, from: stageID) } else { live.dropPhoneCanvas(stageID) }
    }

    /// Where the picture's box sits in a room `room` wide and tall: in the
    /// middle across, `top` down.
    nonisolated static func boxOrigin(_ viewport: CGSize, room: CGSize, top: CGFloat) -> CGPoint {
        CGPoint(x: (room.width - viewport.width) / 2, y: top)
    }

    /// The scroll strip's left edge: at the room's right edge, clear of a
    /// side bar.
    static func stripX(room width: CGFloat, side: CGFloat) -> CGFloat {
        max(0, width - side - ScreenScrollStrip.width)
    }

    /// How far in from each side the picture keeps, clear of a side's
    /// safe area: the wider one, so it stays in the middle.
    nonisolated static func side(_ insets: EdgeInsets) -> CGFloat {
        max(0, insets.leading, insets.trailing)
    }

    /// The part of a room `size` (its bottom at `maxY`, global) above a
    /// bar floating from `underTop`.
    /// A room `size` whose top is at `top` (global), cut at `restBottom`:
    /// what is above where the keys bar rests (ScreenStage.restBottom).
    nonisolated static func rested(_ size: CGSize, top: CGFloat, restBottom: CGFloat?) -> CGSize {
        guard let restBottom else { return size }
        return CGSize(width: size.width, height: max(0, min(size.height, restBottom - top)))
    }

    nonisolated static func open(_ size: CGSize, maxY: CGFloat, underTop: CGFloat?) -> CGSize {
        guard let underTop else { return size }
        return CGSize(width: size.width, height: min(size.height, max(0, size.height - max(0, maxY - underTop))))
    }

    struct Layout {
        /// The room the picture is laid out in: the steady one while the
        /// keyboard has taken the bottom of the real one.
        var room: CGSize
        var fit: CGSize
        var viewport: CGSize
        /// How much of the box's bottom the keyboard hides.
        var covered: CGFloat
        /// How far the box rises from the middle of `room`: the keyboard
        /// took the bottom, and the band above the picture gives way first.
        var lift: CGFloat = 0
        /// Where the box's top sits in `room`.
        var top: CGFloat { (room.height - viewport.height) / 2 - lift }
    }

    nonisolated static func modeSignature(mode: ScreenScaleMode, laid: CGSize, aspect: CGFloat,
                                          displaySize: CGSize, resetNonce: Int) -> String {
        let base = "\(mode.rawValue):\(Int(laid.width.rounded()))x\(Int(laid.height.rounded())):\(resetNonce)"
        switch mode {
        case .fit: return base
        case .fill: return "\(base):a\(Int((aspect * 100).rounded()))"
        case .original: return "\(base):d\(Int(displaySize.width.rounded()))x\(Int(displaySize.height.rounded()))"
        }
    }

    /// The picture keeps its size and zoom as the keyboard comes up, but
    /// not a place under the keyboard: it rises into the band above it
    /// until that is used up, and only then does the keyboard cover it. On
    /// an iPad the screen's sheet loses most of its height to the keyboard,
    /// and the picture, kept in the middle of the room it had, ended up
    /// wholly under it: the sheet showed only the black band above (Discord:
    /// Crispin).
    nonisolated static func layout(_ aspect: CGFloat, room: CGSize, steady: CGSize, scale: CGFloat,
                                   mode: ScreenScaleMode = .fit, displaySize: CGSize = .zero) -> Layout {
        let laid = steady.width == room.width && steady.height > room.height ? steady : room
        let fit = mode.contentSize(aspect: aspect, in: laid, displaySize: displaySize)
        let viewport = CGSize(width: min(laid.width, fit.width * scale), height: min(laid.height, fit.height * scale))
        let middle = (laid.height - viewport.height) / 2
        let lift = min(middle, max(0, middle + viewport.height - room.height))
        return Layout(room: laid, fit: fit, viewport: viewport,
                      covered: max(0, middle - lift + viewport.height - room.height), lift: lift)
    }

    /// The picture, at its size, slid up so its bottom sits on the
    /// keyboard, or back down to show its top. Zoomed (or overflowing in
    /// Fill / 1:1 mode), the user's pan stays intact.
    private func placeUnderKeyboard(_ g: Layout, covered: CGFloat) {
        // Only the phone's keyboard (or local input bar): the keys bar alone
        // floats over the picture's bottom, which stays where it is.
        let under = live.anyKeyboardShown ? covered : 0
        if under > 0.5, !keyboardPlaced, tellsCanvas {
            live.keyboardShowsBottom = Self.showsBottom(clickY: live.lastClickY,
                                                        picture: g.fit.height * zoom.scale,
                                                        seen: g.viewport.height - covered)
        }
        keyboardPlaced = under > 0.5
        let overflows = g.fit.width > g.viewport.width + 0.5 || g.fit.height > g.viewport.height + 0.5
        guard abs(zoom.scale - 1) < 0.001, !overflows else { return }
        // The keyboard gone, back down: at 1× nothing is left to pan, and
        // a lift kept left a band of black at the bottom.
        let y: CGFloat = under > 0.5 && live.keyboardShowsBottom ? -under : 0
        guard zoom.offset.height != y else { return }
        zoom.offset.height = y
        Log.view.info("screen keyboard: the picture's \(under <= 0.5 ? "place back" : live.keyboardShowsBottom ? "bottom" : "top") above it, \(Int(under)) under it")
    }

    /// Which end of the picture shows above the keyboard as it comes up:
    /// the top only when the click that brought it (`clickY`, 0–1 down
    /// the screen) is in what the top leaves in sight (`seen` of the
    /// `picture`'s height); with no click, the bottom, where a chat's or
    /// a terminal's field is.
    nonisolated static func showsBottom(clickY: CGFloat?, picture: CGFloat, seen: CGFloat) -> Bool {
        guard let clickY, picture > 0 else { return true }
        return clickY * picture > seen - 24
    }

    private static func logKeyboard(_ what: String, _ note: Notification, _ live: ScreenLiveModel) {
        let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .zero
        Log.view.info("screen keyboard \(what): frame \(Int(end.minX)),\(Int(end.minY)) \(Int(end.width))×\(Int(end.height)) shown=\(live.keyboardShown)")
    }

    /// What a touch on the stage does to the computer.
    private func handle(_ event: PageTouchSurface.Event) {
        switch event {
        case .tap(let p):
            Haptics.impact(.light)
            mark(p)
            live.click(at: p)
        case .longPress(let p):
            // The hold already buzzed as it armed.
            mark(p, secondary: true)
            live.rightClick(at: p)
        case .secondaryTap(let p):
            Haptics.impact(.medium)
            mark(p, secondary: true)
            live.rightClick(at: p)
        case .scroll(let at, let by):
            live.scroll(at: at, by: by)
        case .move(let p):
            live.move(to: p)
        case .holdArmed:
            Haptics.impact(.medium)
        case .press(let p):
            live.pointerDown(at: p)
        case .release(let p):
            live.pointerUp(at: p)
        case .selectStart(let p):
            live.pointerDown(at: p, fresh: true)
        }
    }

    /// A length in whole pixels. The picture's box is placed at a fraction
    /// of a point as the keyboard lifts it, and a length in part pixels
    /// rounds to a different size at each place: the video view was resized
    /// by half a point, and a resized RTCMTLVideoView is blank until the
    /// next frame, which a still desktop never sends (Discord: Crispin).
    nonisolated static func whole(_ length: CGFloat, _ scale: CGFloat) -> CGFloat {
        guard scale > 0 else { return length }
        return (length * scale).rounded() / scale
    }

    /// The picture at 1×: as wide as the room allows, or as tall.
    nonisolated static func fit(_ aspect: CGFloat, in room: CGSize) -> CGSize {
        guard room.width > 0, room.height > 0 else { return .zero }
        if room.width / room.height > aspect {
            return CGSize(width: room.height * aspect, height: room.height)
        }
        return CGSize(width: room.width, height: room.width / aspect)
    }

    /// The video this stage's own surface has drawn a frame of. A stage
    /// that comes up on a link already playing (the conversation picked in
    /// the sidebar, the picture-in-picture opened full) gets a new surface,
    /// which draws nothing until the computer sends a frame, and a still
    /// screen sends none: the last still stays under it until then, never
    /// a black box.
    /// Which video, and which of its surfaces (`ScreenLiveModel.videoKey`):
    /// an ObjectIdentifier could name a new track at a freed one's address.
    @State private var drewTrack: String?

    @ViewBuilder private var layers: some View {
        let track = live.videoTrack
        let key = live.videoKey
        let drawn = live.rtcActive && track != nil && drewTrack == key
        ZStack {
            if let frame = live.frame, !drawn {
                // Keep the still's own aspect ratio even while shapeHold or a
                // newly mounted video surface carries another display's box.
                Image(uiImage: frame)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
            }
            if let track {
                RTCVideoSurface(track: track, onSize: { live.noteDrawn($0) }, counter: live.videoCounter, shown: drawn) {
                    live.videoReady = true
                    drewTrack = key
                }
                .opacity(drawn ? 1 : 0)
                // A rebuild makes the surface anew (ScreenLiveModel.rebuild).
                .id(live.surfaceEpoch)
            }
        }
    }
}

// MARK: - Frozen picture

/// Says the picture stopped while the computer is still sending, so a frozen
/// picture never passes for a still screen (ScreenFreezeWatch). It goes away
/// once the picture moves again; one that lasts is rebuilt by the model.
struct ScreenFrozenBadge: View {
    let frozen: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if frozen {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini).tint(.white)
                    Text("Picture stalled").font(.caption.weight(.medium)).foregroundStyle(.white)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(.black.opacity(0.62), in: Capsule())
                .accessibilityIdentifier("screen.frozen")
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.94, anchor: .top)))
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: frozen ? 0.2 : 0.15), value: frozen)
        .allowsHitTesting(false)
    }
}

// MARK: - Button style

/// The microphone: tap to start dictating. Lit while listening.
/// The phone's clipboard, pasted on the Mac. Sits first in the key row:
/// the one key the Mac's keyboard cannot offer. Whether there is anything
/// to paste is known without reading the pasteboard (no system notice).
struct ScreenPasteButton: View {
    let live: ScreenLiveModel
    /// The bar's key fill (the floating panel): Paste is a key like the
    /// others there, its glyph the accent; nil keeps the accent chip.
    var fill: Color? = nil

    @State private var hasText = UIPasteboard.general.hasStrings

    var body: some View {
        Button {
            Haptics.impact(.light)
            live.pastePhoneClipboard()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "doc.on.clipboard")
                Text("Paste")
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(fill == nil ? Theme.accent : hasText ? Theme.accent : Theme.Text.tertiary)
            .frame(height: 30)
            .padding(.horizontal, 10)
            .background(fill ?? Theme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.pressable)
        .disabled(!live.bound || !hasText)
        // On the panel an empty clipboard dims the word, not the key: a
        // see-through key in a row of solid ones read as a hole.
        .opacity(hasText || fill != nil ? 1 : 0.45)
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            hasText = UIPasteboard.general.hasStrings
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            hasText = UIPasteboard.general.hasStrings
        }
        .accessibilityLabel("Paste this device's clipboard on the computer")
    }
}

struct ScreenMicButton: View {
    let live: ScreenLiveModel
    /// On the full-screen page's dark chrome.
    var prominent = false

    var body: some View {
        Button {
            Haptics.impact(.light)
            #if DEBUG
            if DevFlags.dictationSample { live.dictation.startSample(); return }
            #endif
            Task { await live.dictation.start() }
        } label: {
            Image(systemName: live.dictation.isActive ? "mic.fill" : "mic")
                .font(prominent ? .footnote.weight(.semibold) : .body.weight(.medium))
                .foregroundStyle(live.dictation.isActive ? Theme.accent : (prominent ? Theme.Text.primary : Theme.Text.primary))
                .frame(width: prominent ? 30 : 36, height: prominent ? 30 : 36)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .opacity(live.bound ? 1 : 0.4)
        .disabled(!live.bound || live.dictation.isActive)
        .accessibilityLabel("Dictate")
    }
}

/// A key on the bar: a tap sends it; held, a key that repeats on a Mac
/// (arrows, Tab, Delete, Return) streams until let go.
struct ScreenBarKey<Label: View, Style: ButtonStyle>: View {
    let live: ScreenLiveModel
    let key: String
    let style: Style
    /// After a tap sent it (the quick row's Spotlight shows the screen's top).
    var then: (() -> Void)? = nil
    @ViewBuilder let label: () -> Label

    @State private var repeater = ScreenKeyRepeater()

    var body: some View {
        Button {
            guard repeater.takeTap() else { return }
            Haptics.selection()
            live.key(key)
            then?()
        } label: { label() }
        .buttonStyle(ScreenRepeatStyle(base: style) { on in
            guard ScreenKeyRepeater.repeats(key) else { return }
            repeater.pressed(on, live: live, key: key)
        })
        .onDisappear { repeater.stop() }
    }
}

struct ScreenGlyphStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(enabled ? Theme.Text.primary : Theme.Text.tertiary)
            .frame(width: 36, height: 36)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

private extension ButtonStyle where Self == ScreenGlyphStyle {
    static var screenGlyph: ScreenGlyphStyle { ScreenGlyphStyle() }
}
