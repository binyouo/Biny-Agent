// Which road the phone takes to the Mac, as a small glyph beside a root
// screen's title: Wi-Fi for the local network, a globe for the relay.
// Quiet and always there, so a glance answers it. The system's navigation
// subtitle drops symbols, so the title is drawn here.

import SwiftUI
import UIKit

private struct RouteTitle<MenuContent: View>: ViewModifier {
    @AppEnvironment private var app
    let title: String
    /// Whether the title opens `menu`.
    let menuShown: Bool
    @ViewBuilder let menu: () -> MenuContent

    /// The title goes in the screen's own heading instead of the bar.
    var inHeading = false
    /// An image asset before the title, naming whose screen it is.
    var mark: String?
    /// The heading has scrolled out of sight: the bar carries the title
    /// again, small, so the screen never goes untitled.
    var headingGone = false
    /// A line under the title: how the link to the Mac stands.
    var subtitle: String?
    /// The title is a leading bar item, after the back button and the
    /// leading buttons, instead of the principal one. During a back swipe
    /// iOS 26 moves the bar's leading group and its principal item apart:
    /// on a page swiped back to, the back button and the gear came in
    /// together while the title trailed behind at its own pace (Discord:
    /// Been, "< 键貌似被分离出来了，体感上应该跟着标题一起走"). As a
    /// leading item it goes with them.
    var leading = false
    /// The width left between the bar's buttons, once measured.
    @State private var room: CGFloat?

    private var onLeading: Bool { leading && !inHeading }

    private var centred: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            // A menu's label takes its full width whatever the bar offers,
            // and ran on under the buttons: a long name is cut to the room
            // between them instead.
            principal
                .background(TitleRoom { room = $0 })
        }
    }

    func body(content: Content) -> some View {
        content
            .navigationTitle(title)
            // Beside the back button the bar draws no title of its own. A
            // stand-in item held the middle before: the leading group ran
            // past it with a computer's name, and the bar, short of room,
            // folded the trailing buttons into a "…" that opened nothing
            // (Discord: Been, "会把 桌面 和 Herdr 图标给打包起来").
            .modifier(BarTitleRemoved(removed: onLeading))
            .toolbar {
                if #available(iOS 26.0, *) {
                    if onLeading {
                        // Its own text, not a glass button beside the gear.
                        // A leading item is offered next to no width: the
                        // title takes its own, capped by the room measured.
                        ToolbarItem(placement: .topBarLeading) {
                            principal
                                .fixedSize(horizontal: true, vertical: false)
                                .background(TitleRoom(fromOwnEdge: true) { room = $0 })
                        }
                        .sharedBackgroundVisibility(.hidden)
                    } else {
                        centred
                    }
                } else {
                    centred
                }
            }
    }

    @ViewBuilder private var principal: some View {
        if inHeading {
            ZStack {
                // Holds the place, or the bar draws the title itself.
                Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
                if headingGone {
                    compact.transition(.opacity.combined(with: .offset(y: 4)))
                }
            }
            .animation(Motion.snappy, value: headingGone)
        } else if menuShown {
            Menu { menu() } label: { RouteTitleLabel(title: title, chevron: true, route: route, road: app.shownRoad, dot: app.shownLinkDot, mark: mark, maxWidth: room, subtitle: subtitle) }
                .buttonStyle(.plain)
        } else {
            RouteTitleLabel(title: title, chevron: false, route: route, road: app.shownRoad, dot: app.shownLinkDot, mark: mark, maxWidth: room, subtitle: subtitle)
        }
    }

    private var route: TunnelRoute? { app.shownRoute }

    /// The title as the bar's own text, the way a phone shows it. No road
    /// glyph: the heading keeps that.
    @ViewBuilder private var compact: some View {
        if menuShown {
            Menu { menu() } label: { RouteTitleLabel(title: title, chevron: true, route: nil, mark: mark, maxWidth: room) }
                .buttonStyle(.plain)
        } else {
            RouteTitleLabel(title: title, chevron: false, route: nil, mark: mark, maxWidth: room)
        }
    }
}

private struct RouteTitleLabel: View {
    let title: String
    let chevron: Bool
    let route: TunnelRoute?
    var road: DirectRoad?
    /// How the link to the Mac stands, as a coloured dot at the end.
    var dot: LinkDot?
    var large = false
    var mark: String?
    /// The most the label may take; the name truncates to fit.
    var maxWidth: CGFloat?
    /// A quiet second line: the link to the Mac while it isn't up.
    var subtitle: String?

    var body: some View {
        WidthCap(width: maxWidth) {
            VStack(spacing: 0) {
                content
                if let subtitle {
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(Theme.Text.secondary)
                        .lineLimit(1)
                        .transition(.opacity)
                }
            }
            .animation(Motion.snappy, value: subtitle)
        }
    }

    private var content: some View {
        HStack(spacing: large ? 7 : 5) {
            if let mark {
                Image(mark)
                    .resizable()
                    .scaledToFit()
                    .frame(width: large ? 26 : 20, height: large ? 26 : 20)
                    .padding(.trailing, large ? 3 : 1)
                    .accessibilityHidden(true)
            }
            Text(title).font(large ? .title2.weight(.bold) : .headline).lineLimit(1)
            if chevron {
                Image(systemName: "chevron.down").font(.system(size: large ? 12 : 9, weight: .bold)).foregroundStyle(.secondary)
            }
            if let route {
                Image(systemName: route.symbol(road))
                    .font(.system(size: large ? 13 : 11, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .padding(.leading, 2)
                    .transition(.opacity)
                    .accessibilityLabel(route.spoken(road))
            }
            if let dot {
                Circle()
                    .fill(dot.color)
                    .frame(width: large ? 7 : 6, height: large ? 7 : 6)
                    .accessibilityElement()
                    .accessibilityLabel(dot.spoken)
                    .accessibilityIdentifier("route.linkDot")
            }
        }
        .foregroundStyle(Theme.Text.primary)
        .animation(Motion.snappy, value: route)
        .animation(.easeInOut(duration: 0.2), value: dot)
        .contentShape(Rectangle())
    }
}

/// The title as a page's own text, in a header the page draws itself: the
/// list over Biny's home, whose bar is hidden so that its header moves with
/// the page on a swipe (see ThreadsView.headerInPage). Opens `menu`.
struct RouteTitleMenu<MenuContent: View>: View {
    @AppEnvironment private var app
    let title: String
    /// Whether the title opens `menu`.
    var menuShown = true
    /// An image asset before the title, naming whose screen it is.
    var mark: String?
    /// A quiet second line: the link to the Mac while it isn't up.
    var subtitle: String?
    /// The most the title may take; the name truncates to fit.
    var maxWidth: CGFloat?
    @ViewBuilder let menu: () -> MenuContent

    var body: some View {
        if menuShown {
            Menu { menu() } label: { label(chevron: true) }
                .buttonStyle(.plain)
                .accessibilityAddTraits(.isHeader)
        } else {
            label(chevron: false).accessibilityAddTraits(.isHeader)
        }
    }

    private func label(chevron: Bool) -> some View {
        RouteTitleLabel(title: title, chevron: chevron, route: app.shownRoute, road: app.shownRoad, dot: app.shownLinkDot, mark: mark, maxWidth: maxWidth, subtitle: subtitle)
    }
}

extension View {
    /// A round glass button in a header the page draws itself (the home's,
    /// ThreadsView.listHeader's): a Button's label, or a Menu whose label
    /// is a symbol.
    func pageHeaderCircle() -> some View {
        pageHeaderGlyph()
            .personalGlass(Circle())
            .contentShape(Circle())
    }

    /// One button of a `PageHeaderGroup`: its glyph in a 44pt square.
    func pageHeaderGlyph() -> some View {
        labelStyle(.iconOnly)
            .font(.system(size: 17, weight: .medium))
            .foregroundStyle(Theme.Personal.ink)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
}

/// The trailing buttons of a header the page draws, in one glass capsule,
/// as the bar groups them. Each button is a `pageHeaderGlyph()`.
struct PageHeaderGroup<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(spacing: 0) { content() }
            .padding(.horizontal, 2)
            .personalGlass(Capsule())
    }
}

/// Back, as a round glass button in a header the page draws itself.
struct PageHeaderBack: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Button {
            Haptics.selection()
            dismiss()
        } label: {
            Image(systemName: "chevron.left").pageHeaderCircle()
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Back")
    }
}

/// The bar hidden and a header drawn in the page instead, so it moves with
/// the page on a swipe rather than in iOS 26's separate bar layer, half a
/// beat behind (Discord: Been, "herdr 的介面也不是整塊的"). The edge swipe
/// back stays (EdgeSwipeBack).
struct HeaderInPage<Header: View>: ViewModifier {
    let on: Bool
    @ViewBuilder let header: () -> Header

    func body(content: Content) -> some View {
        content
            .toolbar(on ? .hidden : .automatic, for: .navigationBar)
            .background { if on { EdgeSwipeBack().frame(width: 0, height: 0) } }
            .topBand {
                if on {
                    header()
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .padding(.top, 2)
                        .padding(.bottom, 8)
                }
            }
    }
}

extension View {
    func headerInPage<Header: View>(_ on: Bool, @ViewBuilder header: @escaping () -> Header) -> some View {
        modifier(HeaderInPage(on: on, header: header))
    }
}

/// The bar's own title taken away (iOS 18+), its text kept for the back
/// button's menu and VoiceOver.
private struct BarTitleRemoved: ViewModifier {
    let removed: Bool

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.toolbar(removing: removed ? .title : nil)
        } else {
            content
        }
    }
}

/// Offers its content no more than `width`, so a title's text truncates
/// rather than running on under the bar's buttons. A menu offers its
/// label no width at all, which a plain `frame(maxWidth:)` passes on.
private struct WidthCap: Layout {
    let width: CGFloat?

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(capped(proposal)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: capped(proposal))
    }

    private func capped(_ p: ProposedViewSize) -> ProposedViewSize {
        guard let width else { return p }
        return ProposedViewSize(width: min(p.width ?? width, width), height: p.height)
    }
}

/// The width between a navigation bar's leading and trailing buttons. The
/// bar centres a title that fits and slides one that doesn't into the gap,
/// so the whole gap is the title's.
private struct TitleRoom: UIViewRepresentable {
    /// The title is itself a leading item: its room runs from its own
    /// leading edge to the trailing buttons.
    var fromOwnEdge = false
    let report: (CGFloat?) -> Void

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.report = report
        probe.fromOwnEdge = fromOwnEdge
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {
        probe.report = report
        // The bar's buttons may have changed with the page around it.
        probe.measureSoon()
    }

    final class Probe: UIView {
        var report: ((CGFloat?) -> Void)?
        var fromOwnEdge = false
        private var reported: CGFloat??
        /// A measure waits for the page's move to end.
        private var awaiting = false

        /// The move the bar's page is in, if any (up the responder chain).
        private var transitionCoordinator: UIViewControllerTransitionCoordinator? {
            var next: UIResponder? = self
            while let r = next {
                if let vc = r as? UIViewController, let c = vc.transitionCoordinator { return c }
                next = r.next
            }
            return nil
        }
        /// Clear of the glass around a group of buttons, as far as the
        /// bar keeps its own title from them.
        private static let gap: CGFloat = 16
        /// A bar button's glass circle, and the space between two.
        private static let button: CGFloat = 44
        private static let between: CGFloat = 12

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            measureSoon()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            measureSoon()
        }

        /// After the bar has laid its buttons out.
        func measureSoon() {
            DispatchQueue.main.async { [weak self] in self?.measure() }
        }

        private func measure() {
            guard window != nil,
                  let bar = sequence(first: superview, next: { $0?.superview }).lazy.compactMap({ $0 as? UINavigationBar }).first,
                  let item = bar.topItem else { return }
            // Mid-push or mid-pop (a swipe back held halfway) the bar's
            // top item is the other page's, and its buttons and back
            // button were measured as this title's: the computer's name on
            // the screen being swiped back to was cut short, then let out
            // again, and slid about under the finger (Discord: Been).
            // Measure once the move has settled.
            if let move = transitionCoordinator {
                if !awaiting {
                    awaiting = true
                    move.animate(alongsideTransition: nil) { [weak self] _ in
                        self?.awaiting = false
                        self?.measureSoon()
                    }
                }
                return
            }
            let leading = item.leadingItemGroups.flatMap(\.barButtonItems) + (item.leftBarButtonItems ?? [])
            let trailing = item.trailingItemGroups.flatMap(\.barButtonItems) + (item.rightBarButtonItems ?? [])
            // Only buttons laid out in the bar, level with the title, flank
            // it. On an iPhone Duo's rail the bar's buttons stand down the
            // right edge: those report a frame at the bar's origin (or
            // below it), and counted, they left the title no room — the
            // name was cut to nothing, a chevron and road glyph alone up top.
            let title = convert(bounds, to: bar)
            func frames(_ items: [UIBarButtonItem]) -> [CGRect] {
                items.filter { !$0.isHidden }.compactMap { $0.frame(in: bar) }
                    .filter { !$0.isNull && !$0.isEmpty && $0.origin != .zero && $0.minY < title.maxY && $0.maxY > title.minY }
            }
            var left = frames(leading).map(\.maxX).max()
            // The back button is the system's own, with no item to ask:
            // a round glass button at the bar's leading margin.
            if bar.backItem != nil, !item.hidesBackButton {
                left = max(left ?? 0, bar.layoutMargins.left + 44)
            }
            let right = frames(trailing).map(\.minX).min()
            var room: CGFloat?
            if fromOwnEdge {
                // Its own item is among the leading ones: start at the title.
                // The trailing buttons are kept room for whether or not the
                // bar shows them: once it has folded them into its "…" they
                // have no frame, and measured from the bar's edge the title
                // took their place for good (Discord: Been).
                let shown = trailing.filter { !$0.isHidden }.count
                let kept = bar.bounds.maxX - bar.layoutMargins.right - CGFloat(shown) * Self.button - CGFloat(max(0, shown - 1)) * Self.between
                let edge = min(right ?? kept, kept)
                room = max(0, (edge - title.minX - Self.gap).rounded(.down))
            } else if left != nil || right != nil {
                let gap = (right ?? bar.bounds.maxX - bar.layoutMargins.right) - (left ?? bar.layoutMargins.left)
                room = max(0, (gap - 2 * Self.gap).rounded(.down))
            }
            guard reported != .some(room) else { return }
            reported = .some(room)
            report?(room)
        }
    }
}

/// The road as a badge on the computer's own button, for a bar with no
/// room for a title: an iPad's sidebar, where a glyph alone between the
/// glass groups looked stranded.
struct RouteBadge: ViewModifier {
    @AppEnvironment private var app

    func body(content: Content) -> some View {
        content.overlay {
            if let route = app.shownRoute {
                // Shown on the computer's screen, centred in it: one glyph,
                // not a sticker pressed against the frame. The screen's
                // middle is 1.5pt above the "display" glyph's, its stand
                // taking the bottom.
                Image(systemName: route.symbol(app.shownRoad))
                    .font(.system(size: 7, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .offset(y: -1.5)
                    .transition(.opacity)
                    .accessibilityLabel(route.spoken(app.shownRoad))
            }
        }
        .animation(Motion.snappy, value: app.shownRoute)
    }
}

/// The title as a screen's heading, for a narrow column whose bar has no
/// room for it beside its buttons: an iPad's sidebar.
struct RouteHeading<MenuContent: View>: View {
    @AppEnvironment private var app
    let title: String
    let menuShown: Bool
    var mark: String?
    @ViewBuilder let menu: () -> MenuContent

    var body: some View {
        Group {
            if menuShown {
                Menu { menu() } label: { RouteTitleLabel(title: title, chevron: true, route: app.shownRoute, road: app.shownRoad, dot: app.shownLinkDot, large: true, mark: mark) }
                    .buttonStyle(.plain)
            } else {
                RouteTitleLabel(title: title, chevron: false, route: app.shownRoute, road: app.shownRoad, dot: app.shownLinkDot, large: true, mark: mark)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
    }
}

extension AppModel {
    /// The road to the Mac while there is one.
    var shownRoute: TunnelRoute? {
        #if DEBUG
        // Screenshot runs talk to the Mac directly: BINY_DEV_ROUTE=direct | relay.
        if let dev = ProcessInfo.processInfo.environment["BINY_DEV_ROUTE"] { return TunnelRoute(rawValue: dev) }
        #endif
        return status.isOnline ? route : nil
    }

    /// Which direct road while the Mac is reached directly.
    var shownRoad: DirectRoad? {
        #if DEBUG
        // BINY_DEV_ROAD=lan | tailscale | internet, beside BINY_DEV_ROUTE=direct.
        if ProcessInfo.processInfo.environment["BINY_DEV_ROUTE"] != nil {
            return ProcessInfo.processInfo.environment["BINY_DEV_ROAD"].flatMap(DirectRoad.init(rawValue:))
        }
        #endif
        return shownRoute == .direct ? road : nil
    }
}

/// The link to the Mac as a dot after a root screen's title, so its colour
/// answers at a glance whether the phone can reach the computer (Discord:
/// CHENTUOYAN): green connected, amber connecting, red cut off.
enum LinkDot: Equatable {
    case up, connecting, down

    var color: Color {
        switch self {
        case .up: Theme.Status.done
        case .connecting: Theme.Status.waiting
        case .down: Theme.Status.failed
        }
    }

    var spoken: LocalizedStringKey {
        switch self {
        case .up: "Connected"
        case .connecting: "Connecting…"
        case .down: "Not connected"
        }
    }
}

extension AppModel {
    /// The title's dot; none before a computer is paired.
    var shownLinkDot: LinkDot? {
        #if DEBUG
        if DevFlags.siteShots { return .up }
        #endif
        if shownRoute != nil { return .up }
        switch status {
        case .online: return .up
        case .connecting: return .connecting
        case .offline: return .down
        case .unpaired: return nil
        }
    }
}

extension TunnelRoute {
    /// The title's glyph for this road: Wi-Fi on the LAN, linked nodes
    /// straight across the internet (Tailscale, a public address, a
    /// WebRTC hole), a globe through the relay.
    func symbol(_ road: DirectRoad?) -> String {
        switch (self, road) {
        case (.relay, _): return "globe"
        case (.direct, .tailscale?), (.direct, .internet?): return "point.3.connected.trianglepath.dotted"
        case (.direct, _): return "wifi"
        }
    }

    func spoken(_ road: DirectRoad?) -> LocalizedStringKey {
        switch (self, road) {
        case (.relay, _): return "Via relay"
        case (.direct, .tailscale?): return "Direct over Tailscale"
        case (.direct, .internet?): return "Direct over the internet"
        case (.direct, _): return "Local network"
        }
    }
}

extension View {
    /// The screen's title, with a glyph for whether the Mac is reached on
    /// the local network or through the relay.
    func routeTitle(_ title: String) -> some View {
        modifier(RouteTitle(title: title, menuShown: false) { EmptyView() })
    }

    /// The same, the title opening `menu` while `menuShown`.
    /// `headingGone` puts it back in the bar, small, once the heading has
    /// scrolled away.
    /// `leading` puts it beside the back button (iOS 26), see `RouteTitle.leading`.
    func routeTitle<M: View>(_ title: String, menuShown: Bool, inHeading: Bool = false, headingGone: Bool = false, mark: String? = nil, subtitle: String? = nil, leading: Bool = false, @ViewBuilder menu: @escaping () -> M) -> some View {
        modifier(RouteTitle(title: title, menuShown: menuShown, menu: menu, inHeading: inHeading, mark: mark, headingGone: headingGone, subtitle: subtitle, leading: leading))
    }
}
