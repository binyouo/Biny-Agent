import CoreGraphics
import Foundation

/// Where the agent last acted, in AX screen coordinates (top-left origin).
///
/// This exists so the agent's pointer can be drawn INSIDE the Picture-in-Picture
/// panel instead of on the user's own desktop — which is what Codex does: its
/// cursor position is handed to the PIP content
/// (`setRemoteHostedPIPContentComputerUseCursorLocationHandler`) and `sky.node`
/// carries no screen-overlay drawing at all. A ring and a fake arrow painted
/// over someone's real desktop reads as the agent seizing their pointer.
///
/// Publishing the point is always cheap and always happens; whether anything is
/// drawn on screen is a separate (default-off) decision made by `LensOverlay`.
enum ActionCursor {
    private static let lock = NSLock()
    private static var point: CGPoint?
    private static var updatedAt: Date?

    /// How long a point stays interesting. Past this the agent has moved on and
    /// a stale marker would be a lie about where it is working.
    private static let freshness: TimeInterval = 8

    static func set(_ p: CGPoint) {
        lock.lock()
        defer { lock.unlock() }
        point = p
        updatedAt = Date()
    }

    static func clear() {
        lock.lock()
        defer { lock.unlock() }
        point = nil
        updatedAt = nil
    }

    /// The last action point, or nil when there is none or it has gone stale.
    static func current() -> CGPoint? {
        lock.lock()
        defer { lock.unlock() }
        guard let p = point, let t = updatedAt, Date().timeIntervalSince(t) <= freshness else { return nil }
        return p
    }

    /// The action point expressed inside `rect` as 0…1 fractions, or nil when
    /// the agent is working outside the captured area. Callers hand this to the
    /// PIP so the marker lands on the right pixel regardless of capture scaling.
    static func normalized(in rect: CGRect) -> (x: Double, y: Double)? {
        guard let p = current(), rect.width > 0, rect.height > 0 else { return nil }
        guard rect.contains(p) else { return nil }
        return (Double((p.x - rect.minX) / rect.width), Double((p.y - rect.minY) / rect.height))
    }
}
