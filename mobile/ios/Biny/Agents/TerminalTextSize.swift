// The size of a terminal's text on the phone: an agent's screen and the
// Terminal tab share it, as they share the face and the colours. A pinch
// sets it, and so do the screen's menu and Settings → Terminal.

import CoreGraphics
import Foundation

enum TerminalTextSize {
    static let defaultsKey = "agents.screen.fontSize"
    /// The Terminal tab's size before the two shared one (an agent's screen
    /// had 12): sharing it makes nothing smaller.
    static let standard: CGFloat = 13
    /// What a pinch, a step or Settings may set.
    static let range: ClosedRange<CGFloat> = 8...24
    /// Shrink to Fit goes no smaller: a Mac's pane 200 columns wide drew at
    /// ~4 pt on a phone, too small to read (X: @Orz_C). Past it the screen
    /// pans sideways, as Original Width does.
    static let fitFloor: CGFloat = 9

    static func clamped(_ size: CGFloat) -> CGFloat {
        guard size.isFinite else { return standard }
        return min(range.upperBound, max(range.lowerBound, size))
    }

    /// The size a pinch has reached from where it started.
    static func pinched(from base: CGFloat, magnification: CGFloat) -> CGFloat {
        clamped(base * magnification)
    }

    /// One step of Smaller / Larger: the next whole point that way.
    static func stepped(_ size: CGFloat, by direction: Int) -> CGFloat {
        let whole = size.rounded()
        let next = direction > 0 ? (whole > size ? whole : whole + 1) : (whole < size ? whole : whole - 1)
        return clamped(next)
    }

    /// The size at which `columns` cells span `width`, a cell being
    /// `perPoint` points wide at 1 pt; never under `fitFloor`.
    static func fit(columns: Int, width: CGFloat, perPoint: CGFloat) -> (size: CGFloat, clamped: Bool) {
        guard width > 0, perPoint > 0, columns > 0 else { return (standard, false) }
        let exact = width / (CGFloat(columns) * perPoint)
        // Wider than the largest size needs: no bigger than a pinch could make it.
        if exact > range.upperBound { return (range.upperBound, false) }
        return exact < fitFloor ? (fitFloor, true) : (exact, false)
    }

    /// What a pinch on the screen does to the layout: a fitted screen goes
    /// to the pane's own width, starting from the size it was fitted at.
    static func pinchStart(mode: TerminalWidthMode, size: CGFloat, fitted: CGFloat) -> (mode: TerminalWidthMode, size: CGFloat) {
        mode == .fit ? (.original, clamped(fitted)) : (mode, clamped(size))
    }

    /// The stored size, read by views that aren't SwiftUI's (the Terminal tab).
    static var current: CGFloat {
        let stored = UserDefaults.standard.object(forKey: defaultsKey) as? Double
        return clamped(stored.map { CGFloat($0) } ?? standard)
    }
}
