// The iPhone Duo's home: the list and the open page in UIKit's own
// containers, the way the system means a foldable to be laid out. Folded,
// a collapsed split view (the list, the page pushed over it). Half open as
// a book, an arrangement that puts the list and the page on either side of
// the hinge. Flat, a split view with the list beside the page. The same
// two panes move between the containers, never rebuilt, and on each move
// they glide from where they were to where they land.

import SwiftUI
import UIKit

enum DuoLayout: Equatable {
    case compact, tall, wide, book

    init(size: CGSize, regular: Bool, book: Bool) {
        if !regular || size.width <= 0 || size.height <= 0 { self = .compact }
        else if size.width < size.height { self = .tall }
        else if book { self = .book }
        else { self = .wide }
    }

    var sideBySide: Bool { self == .wide || self == .book }
}

/// What the page's bar needs to know: a way back when the page is pushed
/// over the list, a sidebar button when the list sits beside it.
struct DuoState: Equatable {
    var layout: DuoLayout = .compact
    var collapsed = true
    var sidebarShown = true
}

struct DuoHome<Sidebar: View, Detail: View>: UIViewControllerRepresentable {
    let list: Sidebar
    let detail: Detail
    /// A page is open (the detail column has something to show).
    let open: Bool
    /// The page has pages stacked over it: the edge swipe is theirs.
    let deep: Bool
    let onPop: () -> Void
    let onState: (DuoState) -> Void
    @AppEnvironment private var app

    private func hosted<V: View>(_ v: V) -> AnyView { AnyView(v.environment(app).tint(Theme.accent)) }

    func makeUIViewController(context: Context) -> DuoHomeController {
        let c = DuoHomeController(list: hosted(list), detail: hosted(detail))
        c.onPop = onPop
        c.onState = onState
        c.deep = deep
        c.update(open: open)
        return c
    }

    func updateUIViewController(_ c: DuoHomeController, context: Context) {
        c.listHost.rootView = hosted(list)
        c.detailHost.rootView = hosted(detail)
        c.onPop = onPop
        c.onState = onState
        c.deep = deep
        c.update(open: open)
    }
}

@MainActor
final class DuoHomeController: UIViewController, UISplitViewControllerDelegate, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
    static weak var current: DuoHomeController?
    let listHost: UIHostingController<AnyView>
    let detailHost: UIHostingController<AnyView>
    var onPop: () -> Void = {}
    var onState: (DuoState) -> Void = { _ in }
    var deep = false
    private let split = UISplitViewController(style: .doubleColumn)
    private let primary = UINavigationController()
    private let secondary = UINavigationController()
    private var open = false
    private var layoutKey = ""
    private lazy var foldHost = DuoFoldHost.make { [weak self] in self?.view.setNeedsLayout() }
    private var folded = false
    private var bookPosture = false
    private var foldPlaced = false
    private var updatingLayout = false
    private var reported: DuoState?
    private var layout: DuoLayout {
        var size = view.bounds.size
        #if DEBUG && targetEnvironment(simulator)
        // BINY_DEV_DUO_WIDE: an upright iPad simulator laid out as the Duo
        // held sideways (no simctl command turns a simulator).
        if ProcessInfo.processInfo.environment["BINY_DEV_DUO_WIDE"] != nil, size.width < size.height { size = CGSize(width: size.height, height: size.width) }
        #endif
        return DuoLayout(size: size, regular: traitCollection.horizontalSizeClass == .regular, book: bookPosture)
    }
    private var wide: Bool { layout.sideBySide }

    init(list: AnyView, detail: AnyView) {
        listHost = UIHostingController(rootView: list)
        detailHost = UIHostingController(rootView: detail)
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        Self.current = self
        let page = UIColor(Theme.Surface.background)
        view.backgroundColor = page
        split.delegate = self
        // As lody: no sidebar material; every pane paints its own opaque
        // colour, the same in the split and in the book arrangement (the
        // material showed as black behind a clear list in the book).
        split.primaryBackgroundStyle = .none
        let sidebar = UIColor(Theme.Surface.grouped)
        listHost.view.backgroundColor = sidebar
        primary.view.backgroundColor = sidebar
        detailHost.view.backgroundColor = page
        secondary.view.backgroundColor = page
        split.preferredDisplayMode = .oneBesideSecondary
        split.displayModeButtonVisibility = .never
        split.preferredPrimaryColumnWidth = 320
        primary.setViewControllers([listHost], animated: false)
        secondary.setViewControllers([detailHost], animated: false)
        for (controller, column) in zip([primary, secondary], [UISplitViewController.Column.primary, .secondary]) {
            // The pages draw their own bars (SwiftUI's navigation stacks).
            controller.setNavigationBarHidden(true, animated: false)
            split.setViewController(controller, for: column)
        }
        primary.delegate = self
        primary.interactivePopGestureRecognizer?.delegate = self
        adopt(split)
        #if DEBUG && targetEnvironment(simulator)
        // BINY_DEV_DUO_BOOK: the book posture, without a hinge to fold.
        let forcedBook = ProcessInfo.processInfo.environment["BINY_DEV_DUO_BOOK"] != nil
        if forcedBook { bookPosture = true }
        #else
        let forcedBook = false
        #endif
        if !forcedBook { DuoFoldHost.observeHinge(on: view) { [weak self] book in self?.hinge(book: book) } }
    }

    /// The hinge came to rest half open, or left it.
    func hinge(book: Bool) {
        guard bookPosture != book else { return }
        bookPosture = book
        layoutColumns()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        invalidateLayout()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // Only from the screen: under a full-screen page this controller is
        // off it, and may read the compact width an iPhone has by default.
        if view.window != nil {
            primary.traitOverrides.horizontalSizeClass = traitCollection.horizontalSizeClass
            secondary.traitOverrides.horizontalSizeClass = traitCollection.horizontalSizeClass
        }
        (folded ? foldHost?.controller : split)?.view.frame = view.bounds
        layoutColumns()
    }

    /// The page opened or closed: pushed over the list when they share
    /// the screen, brought out from under an overlaid list otherwise.
    func update(open next: Bool) {
        guard next != open else { return }
        open = next
        guard isViewLoaded, !folded else { return }
        if split.isCollapsed { split.show(next ? .secondary : .primary) }
        else if next, !wide { split.show(.secondary) }
    }

    /// The page's back button, folded: slide back to the list first and
    /// only then let the page go, so it doesn't empty into "No chat open"
    /// on its way out.
    func closePage(then done: @escaping () -> Void) {
        guard isViewLoaded, !folded, split.isCollapsed, open else { done(); return }
        open = false
        split.show(.primary)
        if let transition = primary.transitionCoordinator ?? secondary.transitionCoordinator {
            transition.animate(alongsideTransition: nil) { _ in done() }
        } else {
            done()
        }
    }

    func toggleSidebar() {
        if split.displayMode == .secondaryOnly { split.show(.primary) } else { split.hide(.primary) }
    }

    func splitViewController(_ svc: UISplitViewController, topColumnForCollapsingToProposedTopColumn proposed: UISplitViewController.Column) -> UISplitViewController.Column {
        open ? .secondary : .primary
    }

    func splitViewController(_ svc: UISplitViewController, willChangeTo displayMode: UISplitViewController.DisplayMode) {
        report(sidebarShown: displayMode != .secondaryOnly)
    }

    func splitViewControllerDidCollapse(_ svc: UISplitViewController) { report() }
    func splitViewControllerDidExpand(_ svc: UISplitViewController) { report() }

    /// Back on the list by the edge swipe, and only by it: the page is
    /// closed. The split view pops and pushes the same stack itself when
    /// it collapses and expands (the Duo folding and unfolding), and
    /// that must never read as the reader closing the page.
    func navigationController(_ navigationController: UINavigationController, willShow viewController: UIViewController, animated: Bool) {
        guard viewController === listHost, let transition = navigationController.transitionCoordinator,
              transition.isInteractive else { return }
        transition.notifyWhenInteractionChanges { [weak self] context in
            guard let self, !context.isCancelled else { return }
            self.open = false
            self.onPop()
        }
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        primary.viewControllers.count > 1 && !deep
    }

    /// The tab bar (Biny | herdr | Remote Desktop) is a rail down the
    /// right edge held shut and opened out on its side, and stays. Opened
    /// out upright the system lays it across the bottom, floating over the
    /// page's composer (photo, 2026-12-23 03:33): hidden there, the list's
    /// own buttons are the way between the sides (ThreadsView.duoTabs).
    private func syncTabBar() {
        guard view.window != nil, let tabs = tabBarController else { return }
        let hide = layout == .tall
        if #available(iOS 18, *) {
            if tabs.isTabBarHidden != hide { tabs.setTabBarHidden(hide, animated: false) }
        } else if tabs.tabBar.isHidden != hide {
            tabs.tabBar.isHidden = hide
        }
    }

    private func report(sidebarShown: Bool? = nil) {
        guard isViewLoaded else { return }
        syncTabBar()
        let state = DuoState(layout: layout, collapsed: !folded && split.isCollapsed,
                             sidebarShown: sidebarShown ?? (split.displayMode != .secondaryOnly))
        guard state != reported else { return }
        reported = state
        DispatchQueue.main.async { [weak self] in self?.onState(state) }
    }

    private func layoutColumns() {
        guard isViewLoaded, !updatingLayout else { return }
        let mode = layout
        let key = "\(mode):\(split.isCollapsed)"
        guard key != layoutKey else { report(); return }
        layoutKey = key
        updatingLayout = true
        defer { updatingLayout = false }
        let useFold = mode == .book && foldHost != nil
        let frames = useFold != folded ? visiblePaneFrames() : []
        setFolded(useFold)
        if folded {
            placeFoldPanes()
            animatePaneFrames(from: frames)
            report()
            return
        }
        split.preferredSplitBehavior = wide ? .tile : .overlay
        if wide { split.show(.primary) }
        else if !split.isCollapsed { split.hide(.primary) }
        animatePaneFrames(from: frames)
        report()
    }

    private func invalidateLayout() { layoutKey = ""; if isViewLoaded { view.setNeedsLayout() } }

    private func visiblePaneFrames() -> [(UIView, CGRect)] {
        guard view.window != nil, !UIAccessibility.isReduceMotionEnabled else { return [] }
        return [primary, secondary].compactMap { controller in
            guard controller.view.window != nil, !controller.view.isHidden else { return nil }
            let frame = controller.view.convert(controller.view.bounds, to: view)
            return frame.intersects(view.bounds) ? (controller.view, frame) : nil
        }
    }

    private func animatePaneFrames(from frames: [(UIView, CGRect)]) {
        guard !frames.isEmpty else { return }
        view.layoutIfNeeded()
        Self.glide(frames, in: view)
    }

    /// Each pane glides from where it was to where it now lies. The glide
    /// lives on the layer's presentation only; the view's own transform
    /// stays identity. Set on the view, a layout pass during the glide
    /// (closing the Duo from half open brings several, as the window moves
    /// to the outer display) gave the pane its frame through the scale,
    /// and the bounds kept that size once the transform was undone: the
    /// page came out wider than the screen.
    static func glide(_ frames: [(UIView, CGRect)], in container: UIView) {
        for (pane, previous) in frames {
            guard pane.window != nil else { continue }
            let target = pane.convert(pane.bounds, to: container)
            guard target.width > 0, target.height > 0 else { continue }
            let from = CGAffineTransform(translationX: previous.midX - target.midX, y: previous.midY - target.midY)
                .scaledBy(x: previous.width / target.width, y: previous.height / target.height)
            let glide = CASpringAnimation(keyPath: "transform")
            glide.fromValue = CATransform3DMakeAffineTransform(from)
            glide.toValue = CATransform3DIdentity
            glide.mass = 1.0
            glide.stiffness = 280
            glide.damping = 33.5
            glide.initialVelocity = 0
            glide.duration = glide.settlingDuration
            pane.layer.add(glide, forKey: "duoGlide")
        }
    }

    private func setFolded(_ value: Bool) {
        guard value != folded, let foldHost else { return }
        release(folded ? foldHost.controller : split)
        if value {
            for column in [UISplitViewController.Column.primary, .secondary] { split.setViewController(nil, for: column) }
        } else {
            foldHost.show(leading: nil, trailing: nil)
            foldPlaced = false
            split.setViewController(primary, for: .primary)
            split.setViewController(secondary, for: .secondary)
        }
        folded = value
        adopt(value ? foldHost.controller : split)
    }

    private func placeFoldPanes() {
        guard let foldHost, !foldPlaced else { return }
        foldHost.show(leading: primary, trailing: secondary)
        foldPlaced = true
    }

    private func adopt(_ controller: UIViewController) {
        addChild(controller)
        view.insertSubview(controller.view, at: 0)
        controller.view.frame = view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.didMove(toParent: self)
    }

    private func release(_ controller: UIViewController) {
        guard controller.parent != nil else { return }
        controller.willMove(toParent: nil)
        controller.view.removeFromSuperview()
        controller.removeFromParent()
    }
}

/// The book posture's container: the arrangement view controller, which
/// splits the window exactly at the hinge.
@MainActor
final class DuoFoldHost {
    let controller: UIViewController
    private let place: (UIViewController?, UIViewController?) -> Void

    // The arrangement API ships in the iOS 27.1 SDK (Swift 6.4); older
    // toolchains keep the plain split everywhere.
    static func make(onLayout: @escaping () -> Void) -> DuoFoldHost? {
        #if compiler(>=6.4)
        guard #available(iOS 27.1, *) else { return nil }
        let arrangement = DuoArrangementController()
        arrangement.onLayout = onLayout
        arrangement.view.backgroundColor = UIColor(Theme.Surface.background)
        arrangement.updateArrangement(.split)
        return DuoFoldHost(controller: arrangement) { leading, trailing in
            arrangement.setViewController(leading, for: .primary)
            arrangement.setViewController(trailing, for: .secondary)
        }
        #else
        return nil
        #endif
    }

    static func observeHinge(on view: UIView, onChange: @escaping (Bool) -> Void) {
        #if compiler(>=6.4)
        guard #available(iOS 27.1, *) else { return }
        view.addInteraction(UIHingeInteraction { _, update in
            onChange(update.hinge?.status == .partiallyOpen)
        })
        #endif
    }

    private init(controller: UIViewController, place: @escaping (UIViewController?, UIViewController?) -> Void) {
        self.controller = controller
        self.place = place
    }

    func show(leading: UIViewController?, trailing: UIViewController?) {
        place(leading, trailing)
    }
}

#if compiler(>=6.4)
@available(iOS 27.1, *)
final class DuoArrangementController: UIArrangementViewController {
    var onLayout: (() -> Void)?

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        onLayout?()
    }
}
#endif
