// A page never stands larger than the window it is on. On an iPhone Duo,
// folding hands the window to the narrow outer display; a view that was off
// the window at that moment (or missed the move) could keep the inner
// display's size. The page then ran past the screen's right edge, under the
// rail, and its foot (the composer, the working bar) sat below the bottom
// with no way back short of a relaunch.
//
// Whoever notices (RailProbe, on every page with a rail) asks here once the
// current layout pass is over, and again once the window has changed size
// or come back on screen: a page that kept its old size is just the one no
// layout pass reaches. Every view between the window and the page that is
// larger than what holds it is given its holder's bounds again, a
// controller's or one of UIKit's own containers (a split's column, a
// navigation's transition view), and the window lays out anew.

import UIKit

@MainActor
enum WindowFit {
    private static let asking = NSHashTable<UIView>.weakObjects()

    static func heal(from view: UIView, in window: UIWindow) {
        #if DEBUG
        if ProcessInfo.processInfo.environment["BINY_DEV_NO_FIT"] != nil { return }
        #endif
        guard oversized(view, in: window) || windowStale(window) else { return }
        let waiting = asking.count > 0
        asking.add(view)
        guard !waiting else { return }
        // After this pass: mid-rotation a view may be larger than its holder
        // for a moment, until the pass reaches it.
        DispatchQueue.main.async {
            let views = asking.allObjects
            asking.removeAllObjects()
            for view in views {
                if let window = view.window { fix(from: view, in: window) }
            }
        }
    }

    /// The view, or on a Duo anything it stands in, is larger than the
    /// window: not where it lies (a page sliding in starts off to the
    /// side), only its size. The view alone doesn't tell all: it leaves the
    /// rail out, so half a book's page (475 pt) on the outer display (466)
    /// has it at 391.
    private static func oversized(_ view: UIView, in window: UIWindow) -> Bool {
        let room = window.bounds.size
        if larger(view.convert(view.bounds, to: window).size, than: room) { return true }
        return OrientationLock.isDuo && holders(of: view, in: window).contains { larger($0.bounds.size, than: room) }
    }

    private static func larger(_ size: CGSize, than room: CGSize) -> Bool {
        size.width > room.width + 1 || size.height > room.height + 1
    }

    /// The view and what it stands in, from the inside out, short of the
    /// window. What a scroll view scrolls is left out: it may well be larger.
    private static func holders(of view: UIView, in window: UIWindow) -> [UIView] {
        var chain: [UIView] = []
        var v: UIView? = view
        while let current = v, current !== window {
            if !(current.superview is UIScrollView) { chain.append(current) }
            v = current.superview
        }
        return chain
    }

    private static func windowStale(_ window: UIWindow) -> Bool {
        guard let scene = window.windowScene else { return false }
        let s = scene.coordinateSpace.bounds.size, w = window.bounds.size
        return abs(s.width - w.width) > 1 || abs(s.height - w.height) > 1
    }

    private static func fix(from view: UIView, in window: UIWindow) {
        var fixed: [String] = []
        if windowStale(window), let scene = window.windowScene {
            fixed.append("window \(describe(window.bounds.size)) → \(describe(scene.coordinateSpace.bounds.size))")
            window.frame = scene.coordinateSpace.bounds
        }
        if oversized(view, in: window) {
            // From the window down, so each holder is right before what it holds.
            for current in holders(of: view, in: window).reversed() {
                guard let holder = current.superview, larger(current.bounds.size, than: holder.bounds.size) else { continue }
                let what: Any = (current.next as? UIViewController) ?? current
                fixed.append("\(String(describing: type(of: what)).prefix(60)) \(describe(current.bounds.size)) in \(describe(holder.bounds.size))")
                current.frame = holder.bounds
                current.setNeedsLayout()
            }
        }
        guard !fixed.isEmpty else { return }
        Log.view.error("window fit (\(describe(window.bounds.size))): " + fixed.joined(separator: "; "))
        window.setNeedsLayout()
        window.layoutIfNeeded()
    }

    private static func describe(_ s: CGSize) -> String { "\(Int(s.width))×\(Int(s.height))" }

    #if DEBUG
    /// BINY_DEV_STALE_FIT=1: a few seconds in, the window
    /// takes the open Duo's size, as a fold that missed it can leave it.
    static func devStale(from view: UIView) {
        guard ProcessInfo.processInfo.environment["BINY_DEV_STALE_FIT"] != nil else { return }
        devProbe = view
        guard !devArmed else { return }
        devArmed = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
            // The window keeps the open Duo's size, as a fold that missed
            // it left it; everything in it lays out to that size.
            guard let window = devProbe?.window else { Log.view.info("dev stale fit: no window"); return }
            Log.view.info("dev stale fit: window → 669×951")
            window.frame = CGRect(origin: .zero, size: CGSize(width: 669, height: 951))
        }
    }
    private static weak var devProbe: UIView?
    private static var devArmed = false
    #endif
}
