// The laptop layout's bottom half, a laptop's deck: a strip of controls
// along the hinge (settings, the Mac's input source and emoji, brightness,
// volume, the deck's own light or dark), the keys with the Mac's top row,
// and a dock at the bottom (zoom, the Mac's apps, Trackpad ⇄ Keyboard, the
// mic). The trackpad takes the keys' place rather than a strip under
// them, so either has the whole room; zoom is a pad of its own where two
// fingers up and down zoom the picture in the lid.

import SwiftUI
import UIKit

/// What the deck's middle is.
enum ScreenDeckMode: String {
    case keys, trackpad, zoom
}

/// Zooming the lid's picture from the deck: about a point of the picture
/// (the pointer), which stays where it is in the box as far as the edges
/// let it.
enum ScreenDeckZoom {
    /// Under this the picture is simply back at 1×.
    static let floor: CGFloat = 1.03

    /// `z` taken to `scale` about `anchor`, a fraction (0…1) of the
    /// picture, for a picture `aspect` wide laid out in `room` (the lid).
    nonisolated static func zoom(_ z: PageZoom, to scale: CGFloat, about anchor: CGPoint,
                                 aspect: CGFloat, room: CGSize) -> PageZoom {
        let s = min(max(scale, 1), PageTouchSurface.maxScale)
        guard s >= floor, room.width > 0, room.height > 0 else { return PageZoom() }
        let from = max(z.scale, 1)
        let old = ScreenStage.layout(aspect, room: room, steady: room, scale: from)
        let new = ScreenStage.layout(aspect, room: room, steady: room, scale: s)
        // The anchor's place in the room: the box is centred in it.
        let placeX = (room.width - old.viewport.width) / 2 + z.offset.width + anchor.x * old.fit.width * from
        let placeY = (room.height - old.viewport.height) / 2 + z.offset.height + anchor.y * old.fit.height * from
        let x = placeX - (room.width - new.viewport.width) / 2 - anchor.x * new.fit.width * s
        let y = placeY - (room.height - new.viewport.height) / 2 - anchor.y * new.fit.height * s
        return PageZoom(scale: s, offset: CGSize(
            width: clamp(x, least: new.viewport.width - new.fit.width * s),
            height: clamp(y, least: new.viewport.height - new.fit.height * s)))
    }

    /// An offset keeps the picture over the whole box: never past its
    /// top-left (0), never short of its bottom-right (`least`).
    nonisolated static func clamp(_ v: CGFloat, least: CGFloat) -> CGFloat {
        min(max(v, min(0, least)), 0)
    }

    /// Where the pointer is, as a fraction of the picture; the middle when
    /// the picture's size isn't known yet.
    @MainActor static func anchor(_ live: ScreenLiveModel) -> CGPoint {
        let size = live.displaySize
        guard size.width > 0, size.height > 0 else { return CGPoint(x: 0.5, y: 0.5) }
        return CGPoint(x: min(max(live.cursor.x / size.width, 0), 1), y: min(max(live.cursor.y / size.height, 0), 1))
    }
}

struct ScreenLaptopDeck: View {
    let live: ScreenLiveModel
    /// The lid's picture at 1×: the trackpad moves the pointer as far as
    /// the same stroke on it would.
    let picture: CGSize
    let bottomInset: CGFloat
    let lit: Bool
    /// The lid's zoom, and what it is measured in.
    @Binding var zoom: PageZoom
    let lidRoom: CGSize
    let aspect: CGFloat
    var onLeave: () -> Void = {}
    var onClose: () -> Void = {}

    @AppStorage("screen.deckMode") private var modeRaw = ScreenDeckMode.keys.rawValue
    /// The deck's own look ("light", "dark"), or the page's ("").
    @AppStorage("screen.deckLook") private var look = ""
    @Environment(\.colorScheme) private var pageScheme
    /// The mode zoom came from, to go back to.
    @State private var beforeZoom: ScreenDeckMode = .keys
    /// The stepper (brightness, volume) that is open, if any.
    @State private var stepper: String?

    private typealias M = ScreenLaptopMotion

    private var mode: ScreenDeckMode { ScreenDeckMode(rawValue: modeRaw) ?? .keys }
    private var scheme: ColorScheme {
        switch look {
        case "light": .light
        case "dark": .dark
        default: pageScheme
        }
    }
    private var mac: Bool { live.mediaKeysOffered }
    private var dictating: Bool { live.dictation.state != .idle }

    var body: some View {
        GeometryReader { g in
            let m = ScreenLaptopMetrics(size: CGSize(width: g.size.width, height: max(0, g.size.height - bottomInset)))
            VStack(spacing: 0) {
                if m.strip > 0 {
                    ZStack {
                        strip
                            .opacity(dictating ? 0 : 1)
                            .allowsHitTesting(!dictating)
                        if dictating { dictation }
                    }
                    .frame(width: m.keyboardWidth, height: m.strip)
                    .padding(.top, m.top)
                    .modifier(ScreenLaptopBacklight(lit: lit, order: 0))
                    .animation(M.enter.animation(0.18), value: dictating)
                }
                middle(m)
                    .frame(width: m.area.width, height: m.area.height, alignment: .top)
                    .padding(.top, m.strip > 0 ? m.gap : m.top)
                dock(m)
                    .frame(width: m.keyboardWidth, height: m.dock)
                    .padding(.top, m.gap)
                    .modifier(ScreenLaptopBacklight(lit: lit, order: m.function ? 7 : 6))
            }
            .frame(width: g.size.width, height: g.size.height, alignment: .top)
            .background(alignment: .top) {
                UnevenRoundedRectangle(topLeadingRadius: 16, topTrailingRadius: 16, style: .continuous)
                    .fill(Theme.Deck.base)
                    .opacity(lit ? 1 : 0)
                    .animation(lit ? M.enter.animation(M.lightIn) : M.enter.animation(M.darkOut), value: lit)
            }
            .overlay(alignment: .top) {
                // Short of a strip, the words go over the top of the keys.
                if m.strip == 0, dictating {
                    dictation
                        .frame(width: m.keyboardWidth)
                        .padding(.top, m.top)
                        .transition(.opacity)
                }
            }
            .allowsHitTesting(lit)
        }
        .environment(\.colorScheme, scheme)
        .onChange(of: live.windowsSupported, initial: true) { _, on in
            if on, live.windowChoices.isEmpty { live.requestWindows() }
        }
    }

    // MARK: Middle

    @ViewBuilder private func middle(_ m: ScreenLaptopMetrics) -> some View {
        let fade: AnyTransition = .opacity.animation(M.enter.animation(0.15))
        switch mode {
        case .keys:
            ScreenLaptopKeyboard(live: live, metrics: m, lit: lit, orderBase: 1)
                .transition(fade)
        case .trackpad:
            pad(hint: String(localized: "Tap to click · Two fingers scroll · Pinch to zoom"), onScroll: nil, onReset: nil)
                .transition(fade)
        case .zoom:
            pad(hint: String(localized: "Two fingers up to zoom in, down to zoom out"),
                onScroll: { zoomBy($0) }, onReset: zoom.scale > 1 ? { resetZoom() } : nil)
                .transition(fade)
        }
    }

    private func pad(hint: String, onScroll: ((CGVector) -> Void)?, onReset: (() -> Void)?) -> some View {
        ScreenLaptopTrackpad(live: live, picture: picture, zoom: lidZoom, hint: hint, onScroll: onScroll, onReset: onReset)
            .modifier(ScreenLaptopBacklight(lit: lit, order: 1))
    }

    /// The pad's pinch, on the lid: only its scale is taken, about the
    /// pointer, in the lid's room (the pad's own box is another size).
    private var lidZoom: Binding<PageZoom> {
        Binding {
            zoom
        } set: { z in
            zoom = ScreenDeckZoom.zoom(zoom, to: z.scale, about: ScreenDeckZoom.anchor(live), aspect: aspect, room: lidRoom)
        }
    }

    /// Two fingers on the zoom pad: up zooms in, down out. `by` is what
    /// they would scroll, in the Mac's points.
    private func zoomBy(_ by: CGVector) {
        let k = live.displaySize.width > 0 && picture.width > 0 ? picture.width / live.displaySize.width : 1
        let finger = by.dy * k * max(zoom.scale, 1)
        let scale = max(zoom.scale, 1) * exp(finger / 160)
        zoom = ScreenDeckZoom.zoom(zoom, to: scale, about: ScreenDeckZoom.anchor(live), aspect: aspect, room: lidRoom)
    }

    private func resetZoom() {
        Haptics.selection()
        withAnimation(M.move.animation(0.24)) { zoom = PageZoom() }
    }

    private func setMode(_ new: ScreenDeckMode) {
        Haptics.selection()
        if new == .zoom { beforeZoom = mode == .zoom ? .keys : mode }
        stepper = nil
        modeRaw = new.rawValue
    }

    // MARK: Strip

    private var strip: some View {
        HStack(spacing: 8) {
            settingsMenu
            if mac {
                DeckRoundButton(symbol: "globe", label: "Input Source", id: "laptop.inputSource") {
                    live.rawKey("ctrl+space")
                }
                DeckRoundButton(symbol: "face.smiling", label: "Emoji & Symbols", id: "laptop.emoji") {
                    live.rawKey("ctrl+cmd+space")
                }
            }
            Spacer(minLength: 0)
            if mac {
                DeckStepper(id: "brightness", symbol: "sun.max.fill", label: "Brightness",
                            down: "brightnessdown", up: "brightnessup", live: live, open: $stepper)
                DeckStepper(id: "volume", symbol: "speaker.wave.2.fill", label: "Volume",
                            down: "sounddown", up: "soundup", live: live, open: $stepper)
            }
            DeckRoundButton(symbol: "circle.lefthalf.filled",
                            label: scheme == .dark ? "Light Keyboard" : "Dark Keyboard", id: "laptop.look") {
                look = scheme == .dark ? "light" : "dark"
            }
        }
    }

    private var settingsMenu: some View {
        Menu {
            if live.windowsSupported || live.displays.count > 1 {
                Button {
                    live.openTargetPicker(on: .fullScreen)
                } label: {
                    Label("Control…", systemImage: "macwindow.on.rectangle")
                }
            }
            Menu {
                ForEach(ScreenQuality.allCases) { q in
                    Button {
                        Haptics.selection()
                        live.quality = q
                    } label: {
                        if q == live.quality {
                            Label { Text(q.title); Text(q.detail) } icon: { Image(systemName: "checkmark") }
                        } else {
                            Text(q.title)
                            Text(q.detail)
                        }
                    }
                }
            } label: {
                Label("Quality", systemImage: "gauge.with.dots.needle.33percent")
            }
            Button(action: onLeave) {
                Label("Leave Laptop Layout", systemImage: "rectangle.portrait")
            }
            Divider()
            Button(role: .destructive, action: onClose) {
                Label("Close", systemImage: "xmark")
            }
        } label: {
            DeckRound(symbol: "gearshape.fill")
        }
        .accessibilityLabel("Settings")
        .accessibilityIdentifier("laptop.settings")
    }

    private var dictation: some View {
        DictationPill(dictation: live.dictation, onSend: { live.type($0) })
            .accessibilityIdentifier("laptop.dictation")
    }

    // MARK: Dock

    private func dock(_ m: ScreenLaptopMetrics) -> some View {
        let side = min(m.dock - 8, 40)
        let icon = side - 12
        let pillWidth: CGFloat = 124
        // The apps keep left of the centred pill.
        let room = m.keyboardWidth / 2 - pillWidth / 2 - side - 8 - 12 - 10
        let count = max(0, min(5, Int(room / (icon + 6))))
        return ZStack {
            HStack(spacing: 8) {
                Button { setMode(mode == .zoom ? beforeZoom : .zoom) } label: {
                    DeckRound(symbol: "plus.magnifyingglass", side: side, on: mode == .zoom)
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Zoom")
                .accessibilityValue(mode == .zoom ? "On" : "")
                .accessibilityIdentifier("laptop.zoom")
                apps(count: count, icon: icon, height: side)
                Spacer(minLength: 0)
                mic(side: side)
            }
            // Magnified, the apps rise over the pill and the keys.
            .zIndex(1)
            Button { setMode(mode == .keys ? .trackpad : .keys) } label: {
                HStack(spacing: 6) {
                    Image(systemName: mode == .keys ? "rectangle.and.hand.point.up.left" : "keyboard")
                        .font(.system(size: 13, weight: .medium))
                    Text(mode == .keys ? "Trackpad" : "Keyboard")
                        .font(.subheadline.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(Theme.Deck.legend)
                .frame(width: pillWidth, height: side)
                .background(Theme.Deck.control, in: Capsule())
                .overlay { Capsule().strokeBorder(Theme.Deck.padEdge, lineWidth: 0.5) }
                .contentShape(Capsule())
            }
            .buttonStyle(.pressable)
            .accessibilityIdentifier("laptop.modeSwitch")
        }
    }

    /// The Mac's apps with a window: a finger on them magnifies them, as
    /// the Mac's Dock does, and letting go brings the one under it forward.
    @ViewBuilder private func apps(count: Int, icon: CGFloat, height: CGFloat) -> some View {
        let shown = Self.apps(live.windowChoices, count: count)
        if !shown.isEmpty {
            ScreenDockApps(apps: shown, icon: icon, height: height, notice: live.dockNotice) { c in
                live.open(dockApp: c)
            }
        }
    }

    /// One window per app, front to back.
    nonisolated static func apps(_ choices: [ScreenWindowChoice], count: Int) -> [ScreenWindowChoice] {
        var seen = Set<String>()
        var out: [ScreenWindowChoice] = []
        for c in choices where out.count < count {
            let key = c.bundleId ?? c.app
            if seen.insert(key).inserted { out.append(c) }
        }
        return out
    }

    private func mic(side: CGFloat) -> some View {
        Button {
            Haptics.impact(.light)
            stepper = nil
            #if DEBUG
            if DevFlags.dictationSample { live.dictation.startSample(); return }
            #endif
            Task { await live.dictation.start() }
        } label: {
            ZStack {
                Circle().fill(Theme.Deck.mic)
                if live.dictation.isActive {
                    LevelMeter(level: live.dictation.level, active: true, tint: Theme.Deck.onMic)
                        .frame(width: side * 0.45, height: side * 0.38)
                } else {
                    Image(systemName: "mic.fill")
                        .font(.system(size: side * 0.4, weight: .semibold))
                        .foregroundStyle(Theme.Deck.onMic)
                }
            }
            .frame(width: side, height: side)
            .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .opacity(live.bound ? 1 : 0.4)
        .disabled(!live.bound || live.dictation.isActive)
        .accessibilityLabel("Dictate")
        .accessibilityIdentifier("laptop.mic")
    }
}

// MARK: - Dock apps

/// The dock's apps, as the Mac's Dock: a finger on them magnifies the icons
/// under it, sliding runs along them (a tick and the app's name at each),
/// and letting go opens the one under it. A tap did nothing to look at,
/// and the row was there to be run along (photo, 2026-12-03 02:44).
struct ScreenDockApps: View {
    let apps: [ScreenWindowChoice]
    let icon: CGFloat
    let height: CGFloat
    /// Why the last app chosen didn't come; over the dock for a moment.
    var notice: String?
    let open: (ScreenWindowChoice) -> Void

    /// The apps in the order they first came: the icons keep their places
    /// as the Mac's windows change order, as a Dock's do.
    @State private var order: [String] = []
    @State private var touching = false
    @State private var finger: CGFloat?
    @State private var magnify: CGFloat = 0
    @State private var picked: Int?
    #if DEBUG
    @State private var opened = ""
    #endif
    @Environment(\.accessibilityReduceMotion) private var still

    private typealias M = ScreenLaptopMotion

    nonisolated static let gap: CGFloat = 6
    nonisolated static let pad: CGFloat = 6
    /// The icon under the finger, this many times its size.
    nonisolated static let peak: CGFloat = 1.85
    /// How far the swell reaches, in icons either side.
    nonisolated static let reach: CGFloat = 2.3
    /// A magnified icon rises this far per size it grew.
    nonisolated static let lift: CGFloat = 6

    private var shown: [ScreenWindowChoice] {
        var byKey: [String: ScreenWindowChoice] = [:]
        for c in apps where byKey[Self.key(c)] == nil { byKey[Self.key(c)] = c }
        let kept = order.compactMap { byKey[$0] }
        return kept + apps.filter { !order.contains(Self.key($0)) }
    }

    var body: some View {
        let list = shown
        let s = Self.scales(count: list.count, icon: icon, finger: still ? nil : finger, magnify: magnify)
        let dx = Self.shifts(s, icon: icon)
        HStack(spacing: Self.gap) {
            ForEach(Array(list.enumerated()), id: \.element.id) { i, c in
                tile(c)
                    .frame(width: icon, height: icon)
                    .scaleEffect(s[i], anchor: .bottom)
                    .offset(x: dx[i], y: -(s[i] - 1) * Self.lift)
                    // Reduce Motion: nothing grows; the one under the finger stays bright.
                    .opacity(still && touching && picked != i ? 0.45 : 1)
                    .zIndex(Double(s[i]))
                    .accessibilityElement()
                    .accessibilityLabel(c.app)
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { choose(c) }
            }
        }
        .padding(.horizontal, Self.pad)
        .frame(height: height)
        .background(alignment: .leading) {
            // Grows with the icons, toward the pill, as the Mac's Dock does.
            Capsule()
                .fill(Theme.Deck.control)
                .overlay { Capsule().strokeBorder(Theme.Deck.padEdge, lineWidth: 0.5) }
                .frame(width: Self.width(count: list.count, icon: icon) + s.reduce(0) { $0 + icon * ($1 - 1) })
        }
        .overlay { name(list, s, dx) }
        .overlay(alignment: .bottomLeading) { missed }
        .animation(M.enter.animation(0.2), value: notice)
        .contentShape(Capsule())
        .gesture(drag(list))
        .onChange(of: apps.map(Self.key), initial: true) { _, keys in
            order = order.filter(keys.contains) + keys.filter { !order.contains($0) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("laptop.apps")
        #if DEBUG
        .accessibilityValue(opened)
        .task(id: list.count) {
            // BINY_DEV_DOCK_HOLD=i: a finger held on the i-th icon, for a shot.
            if let v = ProcessInfo.processInfo.environment["BINY_DEV_DOCK_HOLD"], let i = Int(v), list.indices.contains(i) {
                try? await Task.sleep(for: .seconds(1))
                touching = true
                finger = Self.center(i, icon: icon)
                picked = i
                withAnimation(M.enter.animation(0.2)) { magnify = 1 }
            }
        }
        #endif
    }

    @ViewBuilder private func tile(_ c: ScreenWindowChoice) -> some View {
        if let image = c.icon {
            Image(uiImage: image).resizable().interpolation(.high)
        } else {
            RoundedRectangle(cornerRadius: icon * 0.22, style: .continuous)
                .fill(Theme.Deck.key)
                .overlay {
                    Text(String(c.app.prefix(1)))
                        .font(.system(size: icon * 0.5, weight: .semibold))
                        .foregroundStyle(Theme.Deck.legend)
                }
        }
    }

    /// The app under the finger, named above it.
    @ViewBuilder private func name(_ list: [ScreenWindowChoice], _ s: [CGFloat], _ dx: [CGFloat]) -> some View {
        if let i = picked, list.indices.contains(i) {
            let top = height / 2 + icon / 2 - icon * s[i] - (s[i] - 1) * Self.lift
            Text(list[i].app)
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.Deck.legend)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Theme.Deck.control, in: Capsule())
                .overlay { Capsule().strokeBorder(Theme.Deck.padEdge, lineWidth: 0.5) }
                .position(x: Self.center(i, icon: icon) + dx[i], y: top - 16)
                .opacity(magnify)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private var missed: some View {
        if let notice, picked == nil {
            // Up to 260 wide, as narrow as a short notice needs.
            Color.clear
                .frame(width: 260, height: 0)
                .overlay(alignment: .bottomLeading) {
                    Text(notice)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Theme.Deck.legend)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Theme.Deck.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.Deck.padEdge, lineWidth: 0.5) }
                        .accessibilityIdentifier("laptop.apps.notice")
                }
                .offset(y: -(height + 8))
                .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: .bottomLeading)))
                .allowsHitTesting(false)
        }
    }

    private func drag(_ list: [ScreenWindowChoice]) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { v in
                if !touching {
                    touching = true
                    withAnimation(M.enter.animation(0.2)) { magnify = 1 }
                }
                // Followed as it is, unanimated: the finger moves the swell.
                finger = v.location.x
                let i = Self.pick(count: list.count, icon: icon, x: v.location.x)
                if picked != i {
                    picked = i
                    Haptics.selection()
                }
            }
            .onEnded { v in
                touching = false
                // Slid down off the dock: nothing opens.
                if v.location.y < height + 28 {
                    let i = Self.pick(count: list.count, icon: icon, x: v.location.x)
                    if list.indices.contains(i) { choose(list[i]) }
                }
                withAnimation(M.enter.animation(0.18)) {
                    magnify = 0
                } completion: {
                    if !touching {
                        finger = nil
                        picked = nil
                    }
                }
            }
    }

    private func choose(_ c: ScreenWindowChoice) {
        Haptics.impact(.light)
        #if DEBUG
        opened = c.app
        #endif
        open(c)
    }

    nonisolated static func key(_ c: ScreenWindowChoice) -> String { c.bundleId ?? c.app }

    /// Where icon `i`'s middle is, unmagnified, from the row's leading edge.
    nonisolated static func center(_ i: Int, icon: CGFloat) -> CGFloat {
        pad + icon / 2 + CGFloat(i) * (icon + gap)
    }

    /// The icon nearest `x`, the end ones past the ends.
    nonisolated static func pick(count: Int, icon: CGFloat, x: CGFloat) -> Int {
        guard count > 0 else { return 0 }
        let i = Int(((x - center(0, icon: icon)) / (icon + gap)).rounded())
        return min(max(i, 0), count - 1)
    }

    /// Each icon's size: a bell under the finger, held to the row so the
    /// end icon stays the big one past the end.
    nonisolated static func scales(count: Int, icon: CGFloat, finger: CGFloat?, magnify: CGFloat) -> [CGFloat] {
        guard count > 0, let x = finger, magnify > 0 else { return Array(repeating: 1, count: count) }
        let at = min(max(x, center(0, icon: icon)), center(count - 1, icon: icon))
        return (0..<count).map { i in
            let d = abs(at - center(i, icon: icon)) / (icon + gap)
            guard d < reach else { return 1 }
            return 1 + (peak - 1) * magnify * (1 + cos(.pi * d / reach)) / 2
        }
    }

    /// How far each icon moves aside so the grown ones do not overlap: the
    /// row keeps its leading end (the zoom button beside it) and spreads
    /// toward the pill, each icon going right by what grew before it and
    /// half of its own growth.
    nonisolated static func shifts(_ scales: [CGFloat], icon: CGFloat) -> [CGFloat] {
        let extra = scales.map { icon * ($0 - 1) }
        var before: CGFloat = 0
        return extra.map { e in
            defer { before += e }
            return before + e / 2
        }
    }

    /// The row's width as it rests, padding included.
    nonisolated static func width(count: Int, icon: CGFloat) -> CGFloat {
        2 * pad + CGFloat(count) * icon + CGFloat(max(count - 1, 0)) * gap
    }
}

// MARK: - Controls

/// A round control on the deck.
private struct DeckRound: View {
    let symbol: String
    var side: CGFloat = 30
    var on = false

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: side * 0.42, weight: .medium))
            .foregroundStyle(on ? Theme.Deck.onMic : Theme.Deck.controlFg)
            .frame(width: side, height: side)
            .background(on ? Theme.Deck.mic : Theme.Deck.control, in: Circle())
            .overlay { Circle().strokeBorder(Theme.Deck.padEdge, lineWidth: on ? 0 : 0.5) }
            .contentShape(Circle())
    }
}

private struct DeckRoundButton: View {
    let symbol: String
    let label: LocalizedStringKey
    let id: String
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            DeckRound(symbol: symbol)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

/// Brightness or volume: one round button that opens into − symbol +,
/// and closes again a few seconds after the last step. Held, a step
/// repeats.
private struct DeckStepper: View {
    let id: String
    let symbol: String
    let label: LocalizedStringKey
    let down: String
    let up: String
    let live: ScreenLiveModel
    @Binding var open: String?

    @State private var idle: Task<Void, Never>?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var expanded: Bool { open == id }

    var body: some View {
        HStack(spacing: 0) {
            if expanded { step("minus", down, "Down") }
            Button {
                Haptics.selection()
                open = expanded ? nil : id
                if !expanded { idle?.cancel() } else { wait() }
            } label: {
                Image(systemName: symbol)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.Deck.controlFg)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(label)
            .accessibilityIdentifier("laptop.\(id)")
            if expanded { step("plus", up, "Up") }
        }
        .background(Theme.Deck.control, in: Capsule())
        .overlay { Capsule().strokeBorder(Theme.Deck.padEdge, lineWidth: 0.5) }
        // Opening is a change of shape on screen: strong ease-in-out.
        .animation(reduceMotion ? nil : ScreenLaptopMotion.move.animation(0.22), value: expanded)
        .onChange(of: expanded) { _, now in if now { wait() } }
        .onDisappear { idle?.cancel() }
    }

    private func step(_ glyph: String, _ key: String, _ name: String) -> some View {
        Button {
            Haptics.selection()
            live.rawKey(key)
            wait()
        } label: {
            Image(systemName: glyph)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.Deck.legend)
                .frame(width: 34, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .buttonRepeatBehavior(.enabled)
        .transition(.opacity)
        .accessibilityLabel(Text(label) + Text(verbatim: " ") + Text(LocalizedStringKey(name)))
        .accessibilityIdentifier("laptop.\(id).\(name.lowercased())")
    }

    private func wait() {
        idle?.cancel()
        idle = Task { @MainActor in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, open == id else { return }
            open = nil
        }
    }
}
