import SwiftUI

/// The window orb: a small capsule over the Mac's picture, after InfyniDock's
/// remote-touch ball. Its upper half is the app in front, a tap opens the wall of
/// the Mac's windows. Its lower half is the app used before it, a tap goes back
/// to it (and again, back the other way). Dragged, it settles on the nearer side,
/// where it stays the next time. Left alone, it fades back so the picture shows
/// through. Shown on the whole desktop only (a window shown alone has no other).
struct ScreenWindowOrb: View {
    let live: ScreenLiveModel
    /// The picture's room in the page: the orb stays inside it.
    let room: CGRect

    @AppStorage("screen.windowOrb.trailing") private var trailing = true
    @AppStorage("screen.windowOrb.y") private var yFraction = 0.42
    @State private var drag: CGSize = .zero
    @State private var dragging = false
    @State private var awake = true
    @State private var touched = 0
    /// A drag let go: the half under the finger is not also tapped.
    @State private var droppedAt = Date.distantPast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let size = CGSize(width: 46, height: 96)
    static let margin: CGFloat = 8

    var body: some View {
        let ws = live.windowChoices
        let front = Self.front(ws)
        let prev = Self.previous(ws)
        VStack(spacing: 0) {
            Button {
                guard Date().timeIntervalSince(droppedAt) > 0.3 else { return }
                Haptics.selection()
                wake()
                live.openWindowWall()
            } label: {
                icon(front, size: 28)
                    .frame(width: Self.size.width, height: Self.size.height / 2)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Windows")
            .accessibilityIdentifier("screen.windowOrb.wall")
            Rectangle()
                .fill(.white.opacity(0.18))
                .frame(width: 22, height: 0.5)
            Button {
                guard Date().timeIntervalSince(droppedAt) > 0.3 else { return }
                Haptics.selection()
                wake()
                live.focusPrevious()
            } label: {
                ZStack(alignment: .bottomTrailing) {
                    icon(prev, size: 24)
                    Image(systemName: "arrow.uturn.backward")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 14, height: 14)
                        .background(Circle().fill(.black.opacity(0.55)))
                        .offset(x: 5, y: 4)
                        .opacity(prev == nil ? 0 : 1)
                }
                .frame(width: Self.size.width, height: Self.size.height / 2)
                .contentShape(Rectangle())
            }
            .disabled(prev == nil)
            .accessibilityLabel("Previous Window")
            .accessibilityValue(prev?.app ?? "")
            .accessibilityIdentifier("screen.windowOrb.previous")
        }
        .buttonStyle(PressableStyle(scale: 0.94, dim: 0.8))
        .frame(width: Self.size.width, height: Self.size.height)
        .floatingChrome(Capsule(style: .continuous), interactive: false)
        .environment(\.colorScheme, .dark)
        .opacity(awake || dragging ? 1 : 0.45)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25), value: awake || dragging)
        .scaleEffect(dragging && !reduceMotion ? 1.06 : 1)
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: dragging)
        .simultaneousGesture(
            DragGesture(minimumDistance: 10, coordinateSpace: .global)
                .onChanged { v in
                    dragging = true
                    drag = v.translation
                }
                .onEnded { v in
                    let at = place.applying(.init(translationX: v.translation.width, y: v.translation.height))
                    let to = Self.settle(at, in: room)
                    withAnimation(reduceMotion ? nil : .timingCurve(0.23, 1, 0.32, 1, duration: 0.25)) {
                        trailing = to.trailing
                        yFraction = to.y
                        drag = .zero
                        dragging = false
                    }
                    droppedAt = Date()
                    wake()
                }
        )
        .position(x: place.x + drag.width, y: place.y + drag.height)
        .frame(width: room.width, height: room.height, alignment: .topLeading)
        .offset(x: room.minX, y: room.minY)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("screen.windowOrb")
        .task(id: touched) {
            awake = true
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            awake = false
        }
        // The two apps follow the Mac while the orb is up: a light list
        // (icons once, no snapshots) every two seconds.
        .task {
            while !Task.isCancelled {
                live.requestOrbWindows()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func wake() { touched &+= 1 }

    /// The orb's centre in the room, from where it was left.
    private var place: CGPoint {
        let half = Self.size.width / 2 + Self.margin
        let x = trailing ? room.width - half : half
        let top = Self.size.height / 2 + Self.margin
        let y = top + max(0, room.height - 2 * top) * min(max(yFraction, 0), 1)
        return CGPoint(x: x, y: y)
    }

    @ViewBuilder
    private func icon(_ w: ScreenWindowChoice?, size: CGFloat) -> some View {
        if let image = w?.icon {
            Image(uiImage: image)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: size, height: size)
        } else if let w {
            Text(String(w.app.prefix(1)))
                .font(.system(size: size * 0.5, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
                .background(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).fill(.white.opacity(0.18)))
        } else {
            Image(systemName: "macwindow.on.rectangle")
                .font(.system(size: size * 0.6, weight: .medium))
                .foregroundStyle(.white.opacity(0.85))
                .frame(width: size, height: size)
        }
    }

    // MARK: Rules (tested in ScreenWindowOrbTests)

    /// The window in front: the one marked focused, or the list's first.
    static func front(_ ws: [ScreenWindowChoice]) -> ScreenWindowChoice? {
        ws.first(where: \.focused) ?? ws.first
    }

    /// The window the lower half goes back to: the first one (front to back)
    /// of another app, as ⌘Tab's (the Mac's own pick is the same rule,
    /// electron/screen-previous-window.ts).
    static func previous(_ ws: [ScreenWindowChoice]) -> ScreenWindowChoice? {
        guard let f = front(ws) else { return nil }
        return ws.first { $0.id != f.id && $0.appKey != f.appKey }
    }

    /// The list as it is once window `i` comes forward.
    static func forward(_ ws: [ScreenWindowChoice], at i: Int) -> [ScreenWindowChoice] {
        guard ws.indices.contains(i) else { return ws }
        var rest = ws
        let w = rest.remove(at: i)
        return [w.with(focused: true)] + rest.map { $0.focused ? $0.with(focused: false) : $0 }
    }

    /// Where a dropped orb settles: the nearer side, at the height let go.
    static func settle(_ center: CGPoint, in room: CGRect) -> (trailing: Bool, y: Double) {
        let top = size.height / 2 + margin
        let span = max(1, room.height - 2 * top)
        return (center.x > room.width / 2, Double(min(max((center.y - top) / span, 0), 1)))
    }
}

/// The orb's wall of windows, drawn over the page as the Control picker is
/// (ScreenTargetPanel): shown while `live.windowWallOn`.
struct ScreenWindowWallPanel: View {
    let live: ScreenLiveModel

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let shown = live.windowWallOn
        GeometryReader { geo in
            let height = min(max(geo.size.height * 0.62, 320), geo.size.height - 24)
            ZStack(alignment: .bottom) {
                if shown {
                    Color.black.opacity(0.4)
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture { live.closeWindowWall() }
                        .accessibilityHidden(true)
                        .transition(.opacity)
                    ScreenTargetPicker(live: live, height: height, wall: true)
                        .transition(reduceMotion ? .opacity : .move(edge: .bottom))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .allowsHitTesting(shown)
        .animation(shown
                   ? .timingCurve(0.23, 1, 0.32, 1, duration: 0.3)
                   : .timingCurve(0.23, 1, 0.32, 1, duration: 0.2),
                   value: shown)
    }
}
