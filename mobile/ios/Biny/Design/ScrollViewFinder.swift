import SwiftUI
import UIKit

/// Hands over the UIKit scroll view a SwiftUI `ScrollView` is drawn in.
/// Placed as a background inside the scroll view's content.
struct ScrollViewFinder: UIViewRepresentable {
    let found: (UIScrollView) -> Void

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.found = found
        v.isUserInteractionEnabled = false
        return v
    }

    func updateUIView(_ v: Probe, context: Context) {
        v.found = found
    }

    final class Probe: UIView {
        var found: ((UIScrollView) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            look()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            look()
        }

        private func look() {
            var v = superview
            while let s = v {
                if let s = s as? UIScrollView {
                    found?(s)
                    return
                }
                v = s.superview
            }
        }
    }
}

/// Locks a horizontal SwiftUI `ScrollView` to sideways scrolling only.
/// Placed as a `.background` inside the scroll view's content (like
/// `ScrollViewFinder`). Strips any inherited `UIRefreshControl` (SwiftUI
/// propagates `.refreshable` even across `fullScreenCover` and forces
/// `alwaysBounceVertical = true`), disables vertical bounce, locks drag
/// direction, and ignores vertical safe-area inset adjustments.
struct HorizontalScrollLock: UIViewRepresentable {
    @MainActor
    static func apply(to scrollView: UIScrollView) {
        if scrollView.refreshControl != nil { scrollView.refreshControl = nil }
        if scrollView.alwaysBounceVertical { scrollView.alwaysBounceVertical = false }
        if #available(iOS 17.4, *), scrollView.bouncesVertically { scrollView.bouncesVertically = false }
        if !scrollView.isDirectionalLockEnabled { scrollView.isDirectionalLockEnabled = true }
        if scrollView.contentInsetAdjustmentBehavior != .never {
            scrollView.contentInsetAdjustmentBehavior = .never
        }
    }

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.isUserInteractionEnabled = false
        return v
    }

    func updateUIView(_ v: Probe, context: Context) {
        v.lock()
    }

    final class Probe: UIView {
        private weak var observed: UIScrollView?
        private var refreshControlObs: NSKeyValueObservation?
        private var alwaysBounceObs: NSKeyValueObservation?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { lock() } else { detach() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            lock()
        }

        func lock() {
            var v = superview
            while let s = v {
                if let sv = s as? UIScrollView {
                    attach(sv)
                    HorizontalScrollLock.apply(to: sv)
                    return
                }
                v = s.superview
            }
        }

        private func attach(_ sv: UIScrollView) {
            guard observed !== sv else { return }
            detach()
            observed = sv
            refreshControlObs = sv.observe(\.refreshControl, options: [.new]) { sv, _ in
                MainActor.assumeIsolated { HorizontalScrollLock.apply(to: sv) }
            }
            alwaysBounceObs = sv.observe(\.alwaysBounceVertical, options: [.new]) { sv, _ in
                MainActor.assumeIsolated { HorizontalScrollLock.apply(to: sv) }
            }
        }

        private func detach() {
            refreshControlObs = nil
            alwaysBounceObs = nil
            observed = nil
        }
    }
}
