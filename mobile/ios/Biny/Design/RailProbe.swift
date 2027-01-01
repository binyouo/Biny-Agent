// Whether the system stands the navigation bar down the window's right edge
// (iPhone Duo), for the pages that lay themselves out around it.

import SwiftUI
import UIKit

/// Whether the window's navigation bar stands along its right edge, as on
/// iPhone Duo: the window then gives up its right side, and not its left,
/// to the bar. Read from the window, not from the pane: beside
/// the list the pane's own safe area need not show the bar.
/// Whether the system stands the navigation bar up along the window's
/// right edge (iPhone Duo's outer display, held sideways) and this view
/// reaches over to it.
struct RailProbe: UIViewRepresentable {
    @Binding var rail: Bool

    /// Whether the active window currently stands the navigation bar down its
    /// right edge. Safe for seeding detail/full-width pages
    /// on frame 0 before `Probe` attaches; `Probe` still owns live updates.
    @MainActor
    static var windowHasRail: Bool {
        guard let insets = windowInsets else { return false }
        #if DEBUG
        if ProcessInfo.processInfo.environment["BINY_DEV_RAIL"] != nil {
            return insets.right > 40
        }
        #endif
        return insets.right > 40 && insets.left < 1
    }

    /// The width a page last had, on a phone before there was one the
    /// window's: a page that starts out with the width it will have isn't made
    /// again once it is measured (PM-409). Only the window's bounds are asked
    /// for, never its insets (see `windowInsets`). An iPad's page is a column.
    @MainActor
    static func likelyWidth(last: CGFloat?) -> CGFloat {
        guard let window = activeWindow?.bounds.width, window > 0 else { return 0 }
        // Never more than the window's: the last page may have been sideways.
        if let last { return min(last, window) }
        return UIDevice.current.userInterfaceIdiom == .phone && !OrientationLock.isDuo ? window : 0
    }

    /// The window's safe area as a probe last read it. These are read
    /// while SwiftUI builds a page (a `@State` seed, a body), and asking the
    /// window then makes it ask the page's hosting controller whether the
    /// status bar is hidden: SwiftUI re-enters the graph it's updating, and
    /// a page that came up inside a layout (the iPad's chat column) spun in
    /// an AttributeGraph cycle and never drew. The window is read directly
    /// only before any probe has (a phone's first page); an iPad never
    /// stands its bar down the right edge and doesn't read it at all.
    @MainActor
    private static var windowInsets: UIEdgeInsets? {
        if let seen { return seen }
        if UIDevice.current.userInterfaceIdiom == .pad { return nil }
        return activeWindow?.safeAreaInsets
    }
    @MainActor fileprivate static var seen: UIEdgeInsets?

    @MainActor
    static var activeWindow: UIWindow? {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
        return windows.first(where: \.isKeyWindow) ?? windows.first
    }

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        view.report = { value in if rail != value { rail = value } }
        return view
    }

    func updateUIView(_ view: Probe, context: Context) {
        view.report = { value in if rail != value { rail = value } }
    }

    final class Probe: UIView {
        var report: (Bool) -> Void = { _ in }

        /// The window's size, and the scene coming back on screen: a page
        /// that kept its size through a Duo's fold is not laid out by it,
        /// so nothing else would have it looked at.
        private var windowSize: NSKeyValueObservation?
        private var activation: NSObjectProtocol?
        private var recheck: Task<Void, Never>?

        private func follow(_ window: UIWindow?) {
            windowSize = window?.layer.observe(\.bounds) { [weak self] _, _ in
                MainActor.assumeIsolated { self?.checkOnceSettled() }
            }
            if let activation { NotificationCenter.default.removeObserver(activation) }
            activation = window.flatMap(\.windowScene).map { scene in
                NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: scene, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.checkOnceSettled() }
                }
            }
            if window == nil { recheck?.cancel() }
        }

        /// Once the window's own layout is through, and again after the
        /// fold's animation. One at a time, however often the size changes.
        private func checkOnceSettled() {
            recheck?.cancel()
            recheck = Task { [weak self] in
                for wait in [0.1, 0.6] {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled, let self else { return }
                    self.check()
                }
            }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow(); follow(window); check()
            #if DEBUG
            if window != nil { WindowFit.devStale(from: self) }
            #endif
        }
        override func layoutSubviews() { super.layoutSubviews(); check() }
        override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); check() }

        /// A back swipe slides this page in from the left: until it lands,
        /// its right edge stops short of the rail. Landing moves the page
        /// without laying this view out again, so the answer read mid-slide
        /// stuck (the list kept a sidebar's wide margins until a scroll).
        /// Read again once the transition settles.
        private var awaitingTransition = false

        private func check() {
            guard let window else { return }
            WindowFit.heal(from: self, in: window)
            if !awaitingTransition, let coordinator = owningController?.transitionCoordinator {
                awaitingTransition = true
                coordinator.animate(alongsideTransition: nil) { [weak self] _ in
                    self?.awaitingTransition = false
                    self?.check()
                }
            }
            let insets = window.safeAreaInsets
            if window.isKeyWindow || RailProbe.seen == nil { RailProbe.seen = insets }
            // Only a view whose right edge runs up to the rail stands beside
            // it. An open Duo keeps the rail on the window's far right, so
            // the list column on the left is a plain sidebar: it keeps the
            // sidebar's margins, or its rows touch the screen's left edge.
            let right = convert(bounds, to: window).maxX
            var value = insets.right > 40 && insets.left < 1
                && right >= window.bounds.width - insets.right - 1
            #if DEBUG
            // BINY_DEV_RAIL: a phone simulator turned sideways (the island
            // leaves a safe area on both sides) laid out as the Duo's rail.
            if ProcessInfo.processInfo.environment["BINY_DEV_RAIL"] != nil {
                value = insets.right > 40 && right >= window.bounds.width - insets.right - 1
            }
            #endif
            // Mid-slide (a page pushed over this one, or popped off it) the
            // edge stops short of the rail for a moment: that is not the
            // rail going away. Reporting it swapped the rail's buttons for
            // the floating ones and back, a glass blob over the page.
            if awaitingTransition, !value { return }
            DispatchQueue.main.async { [report] in report(value) }
        }

        private var owningController: UIViewController? {
            var responder: UIResponder? = self
            while let next = responder?.next {
                if let controller = next as? UIViewController { return controller }
                responder = next
            }
            return nil
        }
    }
}
