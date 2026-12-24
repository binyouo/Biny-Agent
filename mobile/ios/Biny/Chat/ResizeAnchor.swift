// Where a chat page puts the reader back after its width changes (an
// iPhone Duo folding or unfolding, the list beside it shown or hidden).
// Plain Foundation so the rules can be tested without SwiftUI
// (ios-native/scripts/test-resize-anchor.sh).

import Foundation

struct ResizeAnchor {
    enum Target: Equatable {
        /// The reader was following: keep the end.
        case end
        /// The reader was further up: this row back at the top.
        case row(String)
        /// Nothing known about the reader's place (before iOS 18).
        case none
    }

    /// How long the rows take to re-measure at a new width.
    static let settle: TimeInterval = 1.5
    /// A visibility change this close before a width change was caused by
    /// it (the same layout pass re-estimated the rows), not by the reader.
    static let sameFrame: TimeInterval = 0.1

    /// Rows of the lazy stack on screen (its scroll targets).
    private var head: [String] = []
    /// Rows of the newest exchange on screen. They sit inside one child of
    /// the lazy stack, so the stack's targets never include them; each
    /// reports itself instead.
    private var tail: Set<String> = []
    /// The rows on screen as last seen at rest, and the set before that.
    private var latest: (rows: Set<String>, at: Date) = ([], .distantPast)
    private var previous: Set<String> = []

    private var settlingUntil = Date.distantPast
    private var target: Target = .none

    func isSettling(_ now: Date) -> Bool { now < settlingUntil }

    /// While a width change settles, the page's geometry is the layout's,
    /// not the reader's: a frame that happens to end near the bottom must
    /// not turn the follow on, or the next pin flies the page to the end.
    func mayEngageFollow(_ now: Date) -> Bool { !isSettling(now) }

    mutating func headRows(_ ids: [String], now: Date) {
        head = ids
        record(now)
    }

    mutating func tailRow(_ id: String, visible: Bool, now: Date) {
        if visible { tail.insert(id) } else { tail.remove(id) }
        record(now)
    }

    /// Only at rest: the moves a width change and its settling make are
    /// not the reader choosing a place.
    private mutating func record(_ now: Date) {
        guard !isSettling(now) else { return }
        let rows = Set(head).union(tail)
        guard rows != latest.rows else { return }
        previous = latest.rows
        latest = (rows, now)
    }

    /// A width change begins. `order` gives a row's place in the
    /// conversation (nil: no longer in it). Further width changes while
    /// one settles (a fold reports several) keep the first one's target.
    mutating func beginWidthChange(following: Bool, now: Date, order: (String) -> Int?) -> Target {
        let settling = isSettling(now)
        settlingUntil = now.addingTimeInterval(Self.settle)
        if settling { return target }
        if following {
            target = .end
        } else {
            let rows = now.timeIntervalSince(latest.at) < Self.sameFrame ? previous : latest.rows
            let top = rows.compactMap { id in order(id).map { (id, $0) } }.min { $0.1 < $1.1 }?.0
            target = top.map(Target.row) ?? .none
        }
        return target
    }

    /// Topmost row last seen on screen (for restoring reading position if a
    /// blank-page rebuild runs while scrolled up).
    func lastTopRow(order: (String) -> Int?) -> String? {
        let rows = latest.rows.isEmpty ? previous : latest.rows
        return rows.compactMap { id in order(id).map { (id, $0) } }.min { $0.1 < $1.1 }?.0
    }
}
