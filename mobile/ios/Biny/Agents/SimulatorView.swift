// The computer's iOS Simulators and Android emulators on the phone. The list says which ones the Mac
// has; picking one fills the whole phone with its screen — no bars, no
// status bar, system edge gestures deferred — because the point is to use
// the app inside it. The only Biny thing left is a small dot that can be
// dragged to either edge; tapping it brings up the panel with Home, the
// keyboard, a screenshot and the rarer switches.

import SwiftUI
import WebRTC

// MARK: - Picker

struct SimulatorPickerSheet: View {
    let onPick: (SimulatorDevice) -> Void

    @AppEnvironment private var app
    @Environment(\.dismiss) private var dismiss
    @State private var devices: [SimulatorDevice]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let devices, !devices.isEmpty {
                    List {
                        ForEach(groups(devices), id: \.0) { family, items in
                            Section(family == "Other" ? String(localized: "Other") : family) {
                                ForEach(items) { row($0) }
                            }
                        }
                    }
                } else if let error {
                    ContentUnavailableView("No Simulators", systemImage: "iphone.slash", description: Text(error))
                } else if devices != nil {
                    ContentUnavailableView("No Simulators", systemImage: "iphone.slash", description: Text("Install an iOS runtime in Xcode or an Android emulator on the computer."))
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("Simulators")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .task { await load() }
            .refreshable { await load() }
        }
    }

    private func groups(_ devices: [SimulatorDevice]) -> [(String, [SimulatorDevice])] {
        let order = ["iPhone", "iPad", "Android"]
        let grouped = Dictionary(grouping: devices) { order.contains($0.family) ? $0.family : "Other" }
        return (order + ["Other"]).compactMap { k in grouped[k].map { (k, $0) } }
    }

    private func row(_ d: SimulatorDevice) -> some View {
        Button {
            Haptics.selection()
            onPick(d)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: d.symbol)
                    .font(.title3)
                    .frame(width: 28)
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.name).foregroundStyle(.primary)
                    Text(d.runtime).font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if d.booted {
                    HStack(spacing: 5) {
                        Circle().fill(Theme.Status.done).frame(width: 7, height: 7)
                        Text("Running").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions {
            if d.booted {
                Button("Shut Down", systemImage: "power") {
                    Task {
                        guard let backend = app.api?.backend else { return }
                        try? await SimulatorAPI.shutdown(backend, udid: d.udid)
                        await load()
                    }
                }
                .tint(.red)
            }
        }
    }

    private func load() async {
        guard let backend = app.api?.backend else { return }
        do {
            devices = try await SimulatorAPI.list(backend)
            error = nil
        } catch {
            self.error = error.localizedDescription
            if devices == nil { devices = [] }
        }
    }
}

// MARK: - Launcher

extension View {
    /// The picker as a sheet and the picked simulator over everything: from
    /// the agents' home and from an agent's chat alike.
    func simulatorLauncher(pickerShown: Binding<Bool>, device: Binding<SimulatorDevice?>) -> some View {
        modifier(SimulatorLauncher(pickerShown: pickerShown, device: device))
    }
}

private struct SimulatorLauncher: ViewModifier {
    @Binding var pickerShown: Bool
    @Binding var device: SimulatorDevice?
    @AppEnvironment private var app

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $pickerShown) {
                SimulatorPickerSheet { picked in
                    pickerShown = false
                    // A cover can't come up while the sheet is still going down.
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(450))
                        device = picked
                    }
                }
            }
            .fullScreenCover(item: $device) { picked in
                SimulatorFullView(app: app, device: picked, onClose: { device = nil }, onSwitch: {
                    device = nil
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(450))
                        pickerShown = true
                    }
                })
                .environment(app)
            }
    }
}

// MARK: - Full screen

struct SimulatorFullView: View {
    let onClose: () -> Void
    let onSwitch: () -> Void

    @AppEnvironment private var app
    @State private var live: SimulatorLiveModel
    @State private var panelShown = false
    @State private var typing = false
    @State private var dark = false
    /// The dot's resting place: a side and a height (fraction of the screen).
    @State private var dotRight = true
    @State private var dotY: CGFloat = 0.32
    @State private var dotDrag: CGSize = .zero

    init(app: AppModel, device: SimulatorDevice, onClose: @escaping () -> Void, onSwitch: @escaping () -> Void) {
        _live = State(initialValue: SimulatorLiveModel(app: app, device: device))
        self.onClose = onClose
        self.onSwitch = onSwitch
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.black
                picture
                    .frame(width: geo.size.width, height: geo.size.height)
                if !live.hasPicture { placeholder }
                if typing {
                    SimulatorKeyInput(live: live, active: $typing)
                        .frame(width: 1, height: 1)
                        .opacity(0.01)
                }
                if panelShown {
                    Color.black.opacity(0.001)
                        .onTapGesture { withAnimation(Motion.snappy) { panelShown = false } }
                    VStack {
                        Spacer()
                        panel.padding(.horizontal, 12).padding(.bottom, 12)
                    }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                dot(in: geo.size)
            }
        }
        .ignoresSafeArea(.container)
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .defersSystemGestures(on: .all)
        .preferredColorScheme(.dark)
        .onAppear {
            OrientationLock.allow(.portrait)
            live.start()
            if DevFlags.simulatorPanel { panelShown = true }
        }
        .onDisappear {
            live.stop()
            OrientationLock.allow(OrientationLock.base)
        }
    }

    // MARK: Picture

    private var aspect: CGFloat {
        let s = live.screenSize
        if s.width > 0, s.height > 0 { return s.width / s.height }
        if let f = live.frame, f.size.height > 0 { return f.size.width / f.size.height }
        return 9.0 / 19.5
    }

    private var picture: some View {
        GeometryReader { geo in
            let size = ScreenStage.fit(aspect, in: geo.size)
            ZStack {
                if let frame = live.frame {
                    Image(uiImage: frame)
                        .resizable()
                        .interpolation(.medium)
                        .opacity(live.rtcActive ? 0 : 1)
                }
                if let track = live.videoTrack {
                    RTCVideoSurface(track: track) { live.videoReady = true }
                        .opacity(live.rtcActive ? 1 : 0)
                }
                SimulatorTouchSurface { phase, p, p2 in live.touch(phase, at: p, and: p2) }
            }
            .frame(width: size.width, height: size.height)
            .position(x: geo.size.width / 2, y: geo.size.height / 2)
        }
    }

    private var placeholder: some View {
        VStack(spacing: 14) {
            if live.state == "gone" || live.state == "error" {
                Image(systemName: "iphone.slash").font(.largeTitle)
                Text(live.state == "gone" ? String(localized: "The simulator shut down") : (live.lastError ?? String(localized: "Something went wrong")))
                    .multilineTextAlignment(.center)
                HStack(spacing: 12) {
                    Button("Close") { onClose() }
                        .buttonStyle(.bordered)
                        .tint(.white)
                    Button("Try Again") { live.reconnect() }
                        .buttonStyle(.bordered)
                }
            } else {
                ProgressView().controlSize(.large)
                Text(placeholderText)
                // No picture yet: the way out is right here, not behind the dot.
                Button("Cancel") { onClose() }
                    .buttonStyle(.bordered)
                    .tint(.white)
                    .padding(.top, 4)
            }
        }
        .font(.callout)
        .foregroundStyle(.white.opacity(0.75))
        .padding(32)
    }

    private var placeholderText: String {
        switch live.state {
        case "booting": return String(localized: "Starting \(live.device.name)…")
        case "waiting": return String(localized: "Waiting for the screen…")
        default: return String(localized: "Connecting…")
        }
    }

    // MARK: Dot

    private func dot(in size: CGSize) -> some View {
        let d: CGFloat = 40
        let inset: CGFloat = 6
        let x = dotRight ? size.width - d / 2 - inset : d / 2 + inset
        let y = min(max(size.height * dotY, d), size.height - d)
        return Image(systemName: panelShown ? "xmark" : "circle.grid.2x2.fill")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: d, height: d)
            .background(Circle().fill(.black.opacity(0.35)))
            .floatingChrome(Circle())
            .opacity(panelShown || dotDrag != .zero ? 1 : 0.7)
            .position(x: x + dotDrag.width, y: y + dotDrag.height)
            .gesture(
                DragGesture(minimumDistance: 4)
                    .onChanged { dotDrag = $0.translation }
                    .onEnded { g in
                        withAnimation(Motion.snappy) {
                            dotRight = g.location.x > size.width / 2
                            dotY = min(max((y + g.translation.height) / max(size.height, 1), 0.08), 0.92)
                            dotDrag = .zero
                        }
                    }
            )
            .simultaneousGesture(TapGesture().onEnded {
                Haptics.impact(.light)
                withAnimation(Motion.snappy) { panelShown.toggle() }
            })
            .accessibilityLabel("Simulator controls")
    }

    // MARK: Panel

    private var routeWord: String {
        switch app.shownRoute {
        case .direct:
            switch app.shownRoad {
            case .tailscale?: return String(localized: "Tailscale")
            case .internet?: return String(localized: "Direct over the internet")
            default: return String(localized: "Local network")
            }
        case .relay: return String(localized: "Relay")
        case nil: return String(localized: "Offline")
        }
    }

    private var statusLine: String {
        var parts = [app.pairing?.title ?? "Mac", routeWord]
        // An idle simulator draws nothing, so "0 fps" would only alarm.
        if live.hasPicture, live.fps > 0 { parts.append("\(live.fps) fps") }
        return parts.joined(separator: " · ")
    }

    private var panel: some View {
        VStack(spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: live.device.symbol).foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(live.device.name).font(.subheadline.weight(.semibold))
                    Text(statusLine).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    onClose()
                } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.circle)
                .accessibilityLabel("Exit")
            }
            HStack(spacing: 10) {
                if live.device.android {
                    bigButton("Back", "chevron.backward") { live.button("back") }
                }
                bigButton("Home", "circle") { live.button("home") }
                bigButton("Keyboard", typing ? "keyboard.chevron.compact.down" : "keyboard") {
                    typing.toggle()
                    if typing { panelShown = false }
                }
                if let frame = live.frame {
                    ShareLink(item: Image(uiImage: frame), preview: SharePreview(live.device.name, image: Image(uiImage: frame))) {
                        bigLabel("Screenshot", "camera")
                    }
                    .buttonStyle(.plain)
                } else {
                    bigLabel("Screenshot", "camera").opacity(0.4)
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip("Switch", "arrow.left.arrow.right") { onSwitch() }
                    chip(live.device.android ? "Recents" : "App Switcher", "square.stack") { live.button("switcher") }
                    chip(live.device.android ? "Power" : "Lock", live.device.android ? "power" : "lock") { live.button("lock") }
                    chip("Volume Up", "speaker.plus") { live.button("volumeUp") }
                    chip("Volume Down", "speaker.minus") { live.button("volumeDown") }
                    chip("Rotate", "rotate.left") { live.rotate() }
                    if !live.device.android {
                        chip("Shake", "iphone.radiowaves.left.and.right") { live.shake() }
                    }
                    chip(dark ? "Light" : "Dark", dark ? "sun.max" : "moon") {
                        dark.toggle()
                        live.appearance(dark: dark)
                    }
                    if !live.device.android {
                        chip("Siri", "mic") { live.button("siri") }
                    }
                }
                .background { HorizontalScrollLock() }
            }
            .scrollBounceBehavior(.basedOnSize, axes: .vertical)
        }
        .padding(16)
        .floatingChrome(RoundedRectangle(cornerRadius: 26, style: .continuous))
    }

    private func bigLabel(_ title: LocalizedStringKey, _ symbol: String) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.title3)
            Text(title).font(.caption)
        }
        .frame(maxWidth: .infinity, minHeight: 62)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(.white.opacity(0.08)))
        .contentShape(Rectangle())
    }

    private func bigButton(_ title: LocalizedStringKey, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.impact(.light)
            action()
        } label: {
            bigLabel(title, symbol)
        }
        .buttonStyle(.plain)
    }

    private func chip(_ title: LocalizedStringKey, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            Label(title, systemImage: symbol)
                .font(.footnote)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Capsule().fill(.white.opacity(0.08)))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Touch

/// The simulator's screen under the finger: the first finger down is the
/// simulator's finger, sent as fractions of this view's bounds.
struct SimulatorTouchSurface: UIViewRepresentable {
    let onTouch: (String, CGPoint, CGPoint?) -> Void

    func makeUIView(context: Context) -> TouchView {
        let v = TouchView()
        v.onTouch = onTouch
        return v
    }

    func updateUIView(_ v: TouchView, context: Context) { v.onTouch = onTouch }

    /// Up to two fingers. The simulator takes one or two fingers that come
    /// and go together, so once a second finger lands the touch is a pair
    /// until either lifts, and the rest of the gesture is dropped.
    final class TouchView: UIView {
        var onTouch: ((String, CGPoint, CGPoint?) -> Void)?
        private var fingers: [UITouch] = []
        private var finished = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isMultipleTouchEnabled = true
        }

        required init?(coder: NSCoder) { fatalError() }

        private func fraction(_ t: UITouch) -> CGPoint {
            let p = t.location(in: self)
            let b = bounds.size
            guard b.width > 0, b.height > 0 else { return .zero }
            return CGPoint(x: p.x / b.width, y: p.y / b.height)
        }

        private func report(_ phase: String) {
            guard let first = fingers.first else { return }
            onTouch?(phase, fraction(first), fingers.count > 1 ? fraction(fingers[1]) : nil)
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard !finished else { return }
            let was = fingers.count
            for t in touches where fingers.count < 2 { fingers.append(t) }
            // The second finger joins the first where it is: still a "down".
            if fingers.count != was { report(was == 0 ? "down" : "move") }
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard !finished, fingers.contains(where: touches.contains) else { return }
            report("move")
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            if !finished, fingers.contains(where: touches.contains) {
                report("up")
                finished = true
            }
            // Every finger on the view is up: the next touch starts afresh.
            if event?.allTouches?.allSatisfy({ $0.phase == .ended || $0.phase == .cancelled || $0.view !== self }) ?? true {
                fingers = []
                finished = false
            }
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            touchesEnded(touches, with: event)
        }
    }
}

// MARK: - Keyboard

/// The phone's keyboard, typing into the simulator: text goes as a paste
/// (so the simulator's own input method can't rewrite it), Return and
/// Delete as keys.
struct SimulatorKeyInput: UIViewRepresentable {
    let live: SimulatorLiveModel
    @Binding var active: Bool

    func makeUIView(context: Context) -> KeyView {
        let v = KeyView()
        v.live = live
        v.onResign = { active = false }
        return v
    }

    func updateUIView(_ v: KeyView, context: Context) {
        v.live = live
        if active, !v.isFirstResponder {
            DispatchQueue.main.async { v.becomeFirstResponder() }
        } else if !active, v.isFirstResponder {
            v.resignFirstResponder()
        }
    }

    final class KeyView: UIView, UIKeyInput {
        weak var live: SimulatorLiveModel?
        var onResign: (() -> Void)?

        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        var smartQuotesType: UITextSmartQuotesType = .no
        var smartDashesType: UITextSmartDashesType = .no
        var keyboardAppearance: UIKeyboardAppearance = .dark

        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { true }

        func insertText(_ text: String) {
            MainActor.assumeIsolated {
                if text == "\n" { live?.key(40) } else { live?.type(text) }
            }
        }

        func deleteBackward() {
            MainActor.assumeIsolated { live?.key(42) }
        }

        override func resignFirstResponder() -> Bool {
            let r = super.resignFirstResponder()
            onResign?()
            return r
        }
    }
}
