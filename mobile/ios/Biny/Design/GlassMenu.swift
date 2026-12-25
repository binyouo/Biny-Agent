import SwiftUI
import UIKit

/// A menu of our own, drawn as the system's: a glass card under the control
/// that opens it, a row per action (a mark, a title, a line under it), a
/// tap anywhere else to put it away.
///
/// For a control in the bar that must keep its shape while its menu is up.
/// A SwiftUI `Menu` makes its label the label of a UIKit button the bar
/// holds at 36pt, and pressed, lifted and for a second after the menu
/// closes the system draws the label through that button: the 44pt title
/// capsule came back cut flat, and fitting the capsule into the button made
/// it a squat 32pt bar. Here the control stays a plain SwiftUI button at
/// its own size, and the card is drawn in a window of its own, over the
/// app, where nothing touches the control.
extension View {
    func glassMenu<Items: View>(isPresented: Binding<Bool>, @ViewBuilder items: @escaping () -> Items) -> some View {
        modifier(GlassMenuModifier(isPresented: isPresented, items: items))
    }
}

/// A row in a `glassMenu`: runs its action after the menu has gone.
struct GlassMenuButton: View {
    let title: Text
    var subtitle: Text?
    let systemImage: String
    let action: () -> Void
    @Environment(\.glassMenuClose) private var close
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button {
            close(action)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: systemImage)
                    .font(.body)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 1) {
                    title.font(.body)
                    if let subtitle {
                        subtitle
                            .font(.footnote)
                            .foregroundStyle(Theme.Text.secondary)
                    }
                }
                .lineLimit(2)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.Text.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(GlassMenuRowStyle())
        .opacity(isEnabled ? 1 : 0.4)
    }
}

/// Between a `glassMenu`'s sections.
struct GlassMenuDivider: View {
    @Environment(\.displayScale) private var scale

    var body: some View {
        Rectangle()
            .fill(Theme.Text.primary.opacity(0.12))
            .frame(height: 1 / scale)
            .padding(.horizontal, 16)
            .padding(.vertical, 5)
            .accessibilityHidden(true)
    }
}

/// A row under the finger: a soft plate inside the card, as the system's.
private struct GlassMenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Theme.Text.primary.opacity(configuration.isPressed ? 0.1 : 0))
                    .padding(.horizontal, 6)
            }
            .animation(Motion.press, value: configuration.isPressed)
    }
}

private struct GlassMenuCloseKey: EnvironmentKey {
    /// Puts the menu away, then runs what it is given.
    static var defaultValue: @MainActor (@escaping () -> Void) -> Void { { $0() } }
}

extension EnvironmentValues {
    fileprivate var glassMenuClose: @MainActor (@escaping () -> Void) -> Void {
        get { self[GlassMenuCloseKey.self] }
        set { self[GlassMenuCloseKey.self] = newValue }
    }
}

private struct GlassMenuModifier<Items: View>: ViewModifier {
    @Binding var isPresented: Bool
    let items: () -> Items
    @State private var anchor = GlassMenuAnchor.Handle()
    @State private var presenter = GlassMenuPresenter()

    func body(content: Content) -> some View {
        content
            .background(GlassMenuAnchor(handle: anchor))
            .onChange(of: isPresented) { _, shown in
                if shown {
                    guard let view = anchor.view else { isPresented = false; return }
                    presenter.present(from: view, items: AnyView(items())) { isPresented = false }
                } else {
                    presenter.dismiss()
                }
            }
            .onDisappear {
                presenter.dismiss(animated: false)
                isPresented = false
            }
    }
}

/// The control's place in its window, read from UIKit: SwiftUI's global
/// space in a bar item is the item's host, not the window.
private struct GlassMenuAnchor: UIViewRepresentable {
    final class Handle { weak var view: UIView? }
    let handle: Handle

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        handle.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { handle.view = view }
}

/// Shows and puts away the card's window.
@MainActor
private final class GlassMenuPresenter {
    private var window: UIWindow?
    private var state: GlassMenuState?
    private weak var source: UIView?
    private var onClose: (() -> Void)?

    func present(from view: UIView, items: AnyView, onClose: @escaping () -> Void) {
        guard window == nil, let host = view.window, let scene = host.windowScene else { onClose(); return }
        let state = GlassMenuState()
        let anchor = view.convert(view.bounds, to: host)
        let overlay = GlassMenuOverlay(anchor: anchor, state: state, items: items) { [weak self] then in
            self?.dismiss(then: then)
        }
        let controller = UIHostingController(rootView: overlay)
        controller.view.backgroundColor = .clear
        controller.view.accessibilityViewIsModal = true
        let window = UIWindow(windowScene: scene)
        window.frame = host.frame
        window.windowLevel = host.windowLevel + 1
        window.backgroundColor = .clear
        // The app's own light/dark choice, not just the system's.
        window.overrideUserInterfaceStyle = host.overrideUserInterfaceStyle
        window.tintColor = host.tintColor
        window.rootViewController = controller
        window.isHidden = false
        self.window = window
        self.state = state
        self.source = view
        self.onClose = onClose
        Haptics.selection()
        DispatchQueue.main.async { UIAccessibility.post(notification: .screenChanged, argument: nil) }
    }

    func dismiss(animated: Bool = true, then: (() -> Void)? = nil) {
        guard let window, let state else { then?(); return }
        self.window = nil
        self.state = nil
        // A tap while it fades goes to the app again.
        window.isUserInteractionEnabled = false
        let close = onClose
        onClose = nil
        let source = source
        func remove() {
            window.isHidden = true
            window.rootViewController = nil
            if let source, source.window != nil {
                UIAccessibility.post(notification: .screenChanged, argument: source.superview)
            }
        }
        if animated {
            state.hide()
            DispatchQueue.main.asyncAfter(deadline: .now() + GlassMenuOverlay.exit) { remove() }
        } else {
            remove()
        }
        close?()
        then?()
    }
}

@MainActor @Observable
private final class GlassMenuState {
    var shown = false
    func hide() { shown = false }
}

/// The card, under the control, and the tap that puts it away.
private struct GlassMenuOverlay: View {
    let anchor: CGRect
    let state: GlassMenuState
    let items: AnyView
    let close: (@escaping () -> Void) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var cardHeight: CGFloat = 0

    static let enter = 0.22
    static let exit = 0.15
    static let gap: CGFloat = 8
    static let margin: CGFloat = 12
    static let corner: CGFloat = 24

    var body: some View {
        GeometryReader { geo in
            let width = min(280, geo.size.width - Self.margin * 2)
            let x = min(max(Self.margin, anchor.midX - width / 2), geo.size.width - Self.margin - width)
            let below = anchor.maxY + Self.gap
            // No room under it: over it (a control low on the screen).
            let y = below + cardHeight > geo.size.height - Self.margin && anchor.minY - Self.gap - cardHeight > Self.margin
                ? anchor.minY - Self.gap - cardHeight : below
            let grows = UnitPoint(x: width > 0 ? (anchor.midX - x) / width : 0.5, y: y < anchor.minY ? 1 : 0)
            ZStack(alignment: .topLeading) {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { close {} }
                    .accessibilityHidden(true)
                VStack(spacing: 0) { items }
                    .padding(.vertical, 6)
                    .frame(width: width)
                    .environment(\.glassMenuClose) { then in close(then) }
                    .floatingChrome(RoundedRectangle(cornerRadius: Self.corner, style: .continuous), interactive: false)
                    .shadow(color: Theme.shade(0.18), radius: 24, y: 8)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
                    .scaleEffect(state.shown || reduceMotion ? 1 : 0.92, anchor: grows)
                    .opacity(state.shown ? 1 : 0)
                    .offset(x: x, y: y)
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { close {} }
            }
            // Turned or resized, the control is somewhere else: put it away.
            .onChange(of: geo.size) { old, new in if old.width > 0, old != new { close {} } }
        }
        .ignoresSafeArea()
        .onAppear { state.shown = true }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: state.shown ? Self.enter : Self.exit), value: state.shown)
    }
}
