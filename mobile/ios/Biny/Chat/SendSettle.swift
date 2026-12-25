import Foundation

/// What a thread snapshot without a send the Mac has not echoed yet means
/// for it (ThreadModel.settleUnacked). Mirrors the native desktop's watch
/// (desktop-native/internal/app/events.go, watchOptimistic) and Android's
/// SendSettle.kt.
enum SendSettle: Equatable {
    /// Nothing to do: the watch already armed goes on.
    case keep
    /// Fetch again after this long.
    case recheck(after: TimeInterval)
    /// Stop fetching for it; its echo, or a later snapshot, acknowledges it.
    case stopWatching
    /// The Mac never got it: send it again (same optimistic id).
    case resend

    /// How long the Mac has to store a send before a snapshot without it
    /// counts: the reconnect after a foreground fetches at once, and the
    /// row (a photo, a long thread) can take a second or two to appear.
    static let grace: TimeInterval = 5
    /// How long a send waits for its echo before the thread is fetched.
    static let watch: TimeInterval = 15
    /// Fetches while the link stays up, about a minute in all.
    static let maxChecks = 4

    /// `writtenAt`: when the frame was written; `requestedAt`: when the
    /// snapshot was asked for; `linkUp`: the socket the frame went out on
    /// is still the one up, so the frame reached the Mac; `checks`: earlier
    /// snapshots without it while the link stayed up.
    static func decide(writtenAt: Date, requestedAt: Date, now: Date, linkUp: Bool, checks: Int) -> SendSettle {
        let provable = writtenAt.addingTimeInterval(grace)
        if requestedAt < provable {
            return linkUp ? .keep : .recheck(after: max(0.5, provable.timeIntervalSince(now)))
        }
        if linkUp { return checks + 1 < maxChecks ? .recheck(after: watch) : .stopWatching }
        return .resend
    }
}
