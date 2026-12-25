import ApplicationServices
import CoreGraphics
import Foundation

/// The scrollbar under the phone's pointer, for the phone's own scrollbar to
/// mirror (`/ws/screen` in mouse mode): where the vertical scroller of the
/// scroll area at a point stands (AXValue, 0…1) and how much of the content
/// shows (the knob's share of the bar), and a way to put it somewhere.
///
/// AppKit's scroll views (Finder, Mail, Notes, Xcode, Terminal, Settings…)
/// and Safari's pages say all of it. Chromium's web content (Chrome, Electron
/// apps) has no scrollbar in its accessibility tree: nothing is found there,
/// and the phone keeps its trackpad-style strip.
enum RemoteScroll {
    struct Info: Equatable {
        /// 0 at the top, 1 at the bottom.
        let value: Double
        /// The visible part of the content, 0…1 (the knob's length over the
        /// bar's); nil when the app doesn't say.
        let visible: Double?
    }

    private static let lock = NSLock()
    /// The last scroller found and where: a drag on the phone's bar keeps
    /// the pointer still, so each step skips the hit test.
    private static var cached: (point: CGPoint, bar: AXUIElement, area: AXUIElement, at: TimeInterval)?
    private static let cacheLife: TimeInterval = 1.5
    private static let timeout: Float = 0.2

    /// The vertical scrollbar of the innermost scroll area at `p` that can
    /// scroll, if any.
    static func info(at p: CGPoint) -> Info? {
        guard let (bar, area) = scroller(at: p, fresh: true) else { return nil }
        return read(bar: bar, area: area)
    }

    /// Scroll the area at `p` so its scroller reads `value`: set on the
    /// scroller where the app takes it, otherwise scrolled there with
    /// pixel wheel events. Returns where it stands after.
    @discardableResult
    static func scroll(at p: CGPoint, to target: Double) throws -> Info? {
        let target = min(max(target, 0), 1)
        guard let (bar, area) = scroller(at: p, fresh: false), let now = read(bar: bar, area: area) else { return nil }
        if abs(now.value - target) < 0.0005 { return now }
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(bar, kAXValueAttribute as CFString, &settable) == .success, settable.boolValue,
           AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: target)) == .success,
           let after = read(bar: bar, area: area), abs(after.value - target) < 0.02 {
            return after
        }
        // The app scrolls only as a wheel tells it: the distance from the
        // content's height, which the knob's share of the bar gives.
        guard let range = scrollRange(area: area, visible: now.visible), range > 0 else { return now }
        let px = (target - now.value) * range
        // Natural wheel sign (RemoteControl.scroll): positive moves the
        // content down, toward the top.
        try RemoteControl.scroll(at: p, dx: 0, dy: -px)
        return read(bar: bar, area: area)
    }

    /// The wire's `scroll`: {value, visible?}, or nil (absent) for none.
    static func json(_ i: Info?) -> [String: Any]? {
        guard let i else { return nil }
        var out: [String: Any] = ["value": (i.value * 10_000).rounded() / 10_000]
        if let v = i.visible { out["visible"] = (v * 10_000).rounded() / 10_000 }
        return out
    }

    // MARK: - Finding it

    private static func scroller(at p: CGPoint, fresh: Bool) -> (AXUIElement, AXUIElement)? {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock()
        if let c = cached, now - c.at < cacheLife, abs(c.point.x - p.x) < 2, abs(c.point.y - p.y) < 2, !fresh {
            lock.unlock()
            return (c.bar, c.area)
        }
        lock.unlock()
        guard let found = hitTest(p) else {
            lock.lock(); cached = nil; lock.unlock()
            return nil
        }
        lock.lock(); cached = (p, found.0, found.1, now); lock.unlock()
        return found
    }

    private static func hitTest(_ p: CGPoint) -> (AXUIElement, AXUIElement)? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, timeout)
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(p.x), Float(p.y), &hit) == .success, var el = hit else { return nil }
        var pid: pid_t = 0
        if AXUIElementGetPid(el, &pid) == .success, pid == getpid() { return nil }
        AXUIElementSetMessagingTimeout(el, timeout)
        // Up from what is under the point to the first scroll area whose
        // vertical scroller has somewhere to go (a list inside a scrolling
        // page is found before the page).
        for _ in 0..<40 {
            let role = string(el, kAXRoleAttribute)
            if role == (kAXScrollBarRole as String), string(el, kAXOrientationAttribute) == (kAXVerticalOrientationValue as String),
               let area = element(el, kAXParentAttribute), let info = read(bar: el, area: area), scrolls(info) {
                return (el, area)
            }
            if role == (kAXScrollAreaRole as String), let bar = element(el, kAXVerticalScrollBarAttribute),
               let info = read(bar: bar, area: el), scrolls(info) {
                return (bar, el)
            }
            guard let parent = element(el, kAXParentAttribute) else { return nil }
            let parentRole = string(parent, kAXRoleAttribute)
            if parentRole == (kAXApplicationRole as String) { return nil }
            el = parent
        }
        return nil
    }

    private static func scrolls(_ i: Info) -> Bool { (i.visible ?? 0) < 0.999 }

    // MARK: - Reading it

    private static func read(bar: AXUIElement, area: AXUIElement) -> Info? {
        AXUIElementSetMessagingTimeout(bar, timeout)
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(bar, kAXValueAttribute as CFString, &raw) == .success,
              let n = raw as? NSNumber
        else { return nil }
        let value = n.doubleValue
        guard value.isFinite else { return nil }
        return Info(value: min(max(value, 0), 1), visible: visibleShare(bar: bar, area: area))
    }

    /// The knob's length over the bar's; else the area's height over its
    /// content's.
    static func visibleShare(bar: AXUIElement, area: AXUIElement) -> Double? {
        if let barSize = size(bar), barSize.height > 0, let knob = children(bar).first(where: {
            string($0, kAXRoleAttribute) == (kAXValueIndicatorRole as String)
        }), let knobSize = size(knob), knobSize.height > 0 {
            return share(part: knobSize.height, of: barSize.height)
        }
        if let areaSize = size(area), let content = element(area, "AXContents") ?? children(area).first(where: {
            string($0, kAXRoleAttribute) != (kAXScrollBarRole as String)
        }), let contentSize = size(content), contentSize.height > 0 {
            return share(part: areaSize.height, of: contentSize.height)
        }
        return nil
    }

    static func share(part: Double, of whole: Double) -> Double? {
        guard part.isFinite, whole.isFinite, whole > 0, part > 0 else { return nil }
        return min(part / whole, 1)
    }

    /// The points between the top and the bottom of the content.
    private static func scrollRange(area: AXUIElement, visible: Double?) -> Double? {
        guard let h = size(area)?.height, h > 0, let v = visible, v > 0, v < 1 else { return nil }
        return h / v - h
    }

    // MARK: - AX plumbing

    private static func string(_ el: AXUIElement, _ attr: String) -> String? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success else { return nil }
        return v as? String
    }

    private static func element(_ el: AXUIElement, _ attr: String) -> AXUIElement? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let v,
              CFGetTypeID(v) == AXUIElementGetTypeID()
        else { return nil }
        let out = v as! AXUIElement
        AXUIElementSetMessagingTimeout(out, timeout)
        return out
    }

    private static func children(_ el: AXUIElement) -> [AXUIElement] {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &v) == .success,
              let list = v as? [AnyObject]
        else { return [] }
        return list.compactMap { item in
            guard CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
            let child = item as! AXUIElement
            AXUIElementSetMessagingTimeout(child, timeout)
            return child
        }
    }

    private static func size(_ el: AXUIElement) -> CGSize? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &v) == .success, let v,
              CFGetTypeID(v) == AXValueGetTypeID()
        else { return nil }
        var s = CGSize.zero
        guard AXValueGetValue(v as! AXValue, .cgSize, &s) else { return nil }
        return s
    }
}
