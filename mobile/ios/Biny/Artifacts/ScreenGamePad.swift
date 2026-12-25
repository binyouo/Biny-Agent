import GameController
import SwiftUI

// Games on the computer, from the phone (Yosei's 游戏: 关 / 按键 / 控制器).
// A game reads which keys are down, not a key's press: every key here is
// held for as long as the finger (or the controller's button) is, its down
// and up sent apart (`key` with `phase`, RemoteControl.keyPhase).

enum ScreenGameMode: String, CaseIterable, Identifiable {
    case off, keys, controller

    static let key = "screen.gameMode"
    static var stored: ScreenGameMode {
        UserDefaults.standard.string(forKey: key).flatMap(ScreenGameMode.init) ?? .off
    }

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .off: "Off"
        case .keys: "Keys"
        case .controller: "Controller"
        }
    }

    var hint: LocalizedStringKey {
        switch self {
        case .off: ""
        case .keys: "A pad of arrow keys and buttons over the picture, held as long as your fingers are."
        case .controller: "A connected game controller plays as the keyboard: the pad and stick are the arrows, A is Space."
        }
    }
}

/// The directions' keys: the arrows, or W A S D.
enum ScreenGameArrows: String {
    case arrows, wasd

    static let key = "screen.gameArrows"

    var up: String { self == .arrows ? "up" : "w" }
    var down: String { self == .arrows ? "down" : "s" }
    var left: String { self == .arrows ? "left" : "a" }
    var right: String { self == .arrows ? "right" : "d" }
}

/// Which keys are down, and the halves sent to get there: one place, so
/// a touch and a controller holding the same key never let it go early.
@MainActor
final class ScreenHeldKeys {
    private var held: [String: Int] = [:]
    private let send: (String, Bool) -> Void

    init(send: @escaping (String, Bool) -> Void) { self.send = send }

    /// The keys one source (a finger, the stick) holds now.
    private var bySource: [String: Set<String>] = [:]

    func set(_ source: String, _ keys: Set<String>) {
        let was = bySource[source] ?? []
        guard was != keys else { return }
        bySource[source] = keys
        for k in keys.subtracting(was) {
            held[k, default: 0] += 1
            if held[k] == 1 {
                send(k, true)
                Haptics.impact(.light)
            }
        }
        for k in was.subtracting(keys) {
            held[k, default: 1] -= 1
            if held[k] == 0 {
                held[k] = nil
                send(k, false)
            }
        }
    }

    func releaseAll() {
        for source in Array(bySource.keys) { set(source, []) }
    }
}

// MARK: - On-screen keys

// Secondary glyphs (↑↓←→/WASD chip, unlit D-pad chevrons) use foreground2
// (#B9B9C1) instead of mutedForeground (#8B8B94) so they stay crisp on dark
// frosted glass over light-mode desktops (matching ScreenSessionSheet).
private let gameSecondaryInk = Theme.Palette.foreground2

/// The pad over the picture: a D-pad bottom left, buttons bottom right.
struct ScreenGamePad: View {
    let live: ScreenLiveModel
    @AppStorage(ScreenGameArrows.key) private var arrowsRaw = ScreenGameArrows.arrows.rawValue
    @State private var held: ScreenHeldKeys?

    private var arrows: ScreenGameArrows { ScreenGameArrows(rawValue: arrowsRaw) ?? .arrows }

    var body: some View {
        HStack(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    Haptics.selection()
                    held?.releaseAll()
                    arrowsRaw = arrows == .arrows ? ScreenGameArrows.wasd.rawValue : ScreenGameArrows.arrows.rawValue
                } label: {
                    Text(arrows == .arrows ? "↑↓←→" : "WASD")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(gameSecondaryInk)
                        .padding(.horizontal, 10)
                        .frame(height: 26)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .quickGlass()
                .accessibilityLabel(arrows == .arrows ? "Arrow keys" : "W A S D")
                .accessibilityIdentifier("screen.game.arrows")
                ScreenGameDPad(arrows: arrows) { held?.set("dpad", $0) }
            }
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 12) {
                HStack(spacing: 12) {
                    button("z", "Z")
                    button("x", "X")
                }
                button("space", "Space", wide: true)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 24)
        .onAppear { if held == nil { held = ScreenHeldKeys { [live] k, d in live.keyPhase(k, down: d) } } }
        .onDisappear { held?.releaseAll() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("screen.game.pad")
    }

    private func button(_ key: String, _ title: String, wide: Bool = false) -> some View {
        ScreenGameButton(title: title, wide: wide) { down in held?.set("btn.\(key)", down ? [key] : []) }
            .accessibilityIdentifier("screen.game.\(key)")
    }
}

/// A round button held down: its key is down while the finger is on it.
private struct ScreenGameButton: View {
    let title: String
    var wide = false
    let onHold: (Bool) -> Void
    @State private var down = false

    var body: some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Text.primary)
            .frame(width: wide ? 132 : 60, height: 60)
            .quickGlass()
            .overlay(Capsule().fill(Color.white.opacity(down ? 0.24 : 0)).allowsHitTesting(false))
            .scaleEffect(down ? 0.94 : 1)
            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.12), value: down)
            .contentShape(Capsule())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    guard !down else { return }
                    down = true
                    onHold(true)
                }
                .onEnded { _ in
                    down = false
                    onHold(false)
                })
            .accessibilityLabel(title)
            .accessibilityAddTraits(.isButton)
    }
}

/// Eight ways from one thumb: the keys of the direction it leans, two at
/// once on a diagonal.
private struct ScreenGameDPad: View {
    let arrows: ScreenGameArrows
    let onKeys: (Set<String>) -> Void
    @State private var lean: CGPoint?

    private let side: CGFloat = 132

    var body: some View {
        ZStack {
            Circle().fill(Color.clear).quickGlass(Circle())
            ForEach(Array(["chevron.up", "chevron.right", "chevron.down", "chevron.left"].enumerated()), id: \.offset) { i, s in
                Image(systemName: s)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(lit(i) ? Theme.Text.primary : gameSecondaryInk)
                    .offset(x: [0, 1, 0, -1][i] * side * 0.33, y: [-1, 0, 1, 0][i] * side * 0.33)
            }
            Circle()
                .fill(Color.white.opacity(lean == nil ? 0.20 : 0.38))
                .frame(width: 44, height: 44)
                .offset(x: (lean?.x ?? 0) * side * 0.22, y: (lean?.y ?? 0) * side * 0.22)
                .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.12), value: lean)
        }
        .frame(width: side, height: side)
        .contentShape(Circle())
        .gesture(DragGesture(minimumDistance: 0)
            .onChanged { v in
                let c = CGPoint(x: v.location.x - side / 2, y: v.location.y - side / 2)
                let r = max(1, hypot(c.x, c.y))
                lean = CGPoint(x: c.x / max(r, side / 2), y: c.y / max(r, side / 2))
                onKeys(Self.keys(c, dead: 10, arrows: arrows))
            }
            .onEnded { _ in
                lean = nil
                onKeys([])
            })
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Direction pad")
        .accessibilityIdentifier("screen.game.dpad")
    }

    private func lit(_ i: Int) -> Bool {
        guard let lean else { return false }
        return Self.keys(CGPoint(x: lean.x * 40, y: lean.y * 40), dead: 10, arrows: .arrows)
            .contains(["up", "right", "down", "left"][i])
    }

    /// The keys for a lean of `c` from the middle (y down): a sector of
    /// 45° each way, so a diagonal holds both of its keys.
    static func keys(_ c: CGPoint, dead: CGFloat, arrows: ScreenGameArrows) -> Set<String> {
        guard hypot(c.x, c.y) > dead else { return [] }
        let a = atan2(-c.y, c.x) * 180 / .pi // 0 right, 90 up
        var out: Set<String> = []
        if a > 22.5, a < 157.5 { out.insert(arrows.up) }
        if a < -22.5, a > -157.5 { out.insert(arrows.down) }
        if abs(a) < 67.5 { out.insert(arrows.right) }
        if abs(a) > 112.5 { out.insert(arrows.left) }
        return out
    }
}

// MARK: - A game controller

/// A connected controller as the computer's keyboard while the game mode
/// is Controller: the D-pad and left stick are the directions, A Space,
/// B X, X Z, Y C, the shoulders Q and E, Menu Esc, Options Tab.
@MainActor @Observable
final class ScreenGameController {
    private(set) var connected: GCController?
    @ObservationIgnored private var held: ScreenHeldKeys?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    func start(_ live: ScreenLiveModel) {
        stop()
        let held = ScreenHeldKeys { [weak live] k, d in live?.keyPhase(k, down: d) }
        self.held = held
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: .GCControllerDidConnect, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.attach() }
            },
            center.addObserver(forName: .GCControllerDidDisconnect, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.held?.releaseAll()
                    self?.attach()
                }
            },
        ]
        GCController.startWirelessControllerDiscovery()
        attach()
    }

    func stop() {
        held?.releaseAll()
        held = nil
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
        connected?.extendedGamepad?.valueChangedHandler = nil
        connected = nil
        GCController.stopWirelessControllerDiscovery()
    }

    private func attach() {
        let pad = GCController.controllers().first { $0.extendedGamepad != nil }
        connected?.extendedGamepad?.valueChangedHandler = nil
        connected = pad
        guard let g = pad?.extendedGamepad else { return }
        g.valueChangedHandler = { [weak self] g, _ in
            let state = Self.keys(g)
            Task { @MainActor in self?.held?.set("controller", state) }
        }
    }

    nonisolated static func keys(_ g: GCExtendedGamepad) -> Set<String> {
        var out: Set<String> = []
        let x = g.dpad.xAxis.value + g.leftThumbstick.xAxis.value
        let y = g.dpad.yAxis.value + g.leftThumbstick.yAxis.value
        if y > 0.4 { out.insert("up") }
        if y < -0.4 { out.insert("down") }
        if x > 0.4 { out.insert("right") }
        if x < -0.4 { out.insert("left") }
        if g.buttonA.isPressed { out.insert("space") }
        if g.buttonB.isPressed { out.insert("x") }
        if g.buttonX.isPressed { out.insert("z") }
        if g.buttonY.isPressed { out.insert("c") }
        if g.leftShoulder.isPressed { out.insert("q") }
        if g.rightShoulder.isPressed { out.insert("e") }
        if g.buttonMenu.isPressed { out.insert("escape") }
        if g.buttonOptions?.isPressed == true { out.insert("tab") }
        return out
    }
}

/// The controller mode's note while none is connected.
struct ScreenGameControllerChip: View {
    let controller: ScreenGameController

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "gamecontroller")
            if let c = controller.connected {
                Text(c.vendorName ?? String(localized: "Controller"))
            } else {
                Text("Connect a game controller")
            }
        }
        .font(.footnote.weight(.medium))
        .foregroundStyle(Theme.Text.primary)
        .padding(.horizontal, 14)
        .frame(height: 32)
        .quickGlass()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("screen.game.controller")
    }
}
