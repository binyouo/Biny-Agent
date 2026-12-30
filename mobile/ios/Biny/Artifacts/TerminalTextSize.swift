// The size of the Terminal tab's text. A pinch sets it, and so does
// Settings → Terminal.

import CoreGraphics
import Foundation

enum TerminalTextSize {
    static let defaultsKey = "agents.screen.fontSize"
    static let standard: CGFloat = 13
    /// What a pinch or Settings may set.
    static let range: ClosedRange<CGFloat> = 8...24

    static func clamped(_ size: CGFloat) -> CGFloat {
        guard size.isFinite else { return standard }
        return min(range.upperBound, max(range.lowerBound, size))
    }

    /// The size a pinch has reached from where it started.
    static func pinched(from base: CGFloat, magnification: CGFloat) -> CGFloat {
        clamped(base * magnification)
    }

    /// The stored size, read by views that aren't SwiftUI's (the Terminal tab).
    static var current: CGFloat {
        let stored = UserDefaults.standard.object(forKey: defaultsKey) as? Double
        return clamped(stored.map { CGFloat($0) } ?? standard)
    }
}
