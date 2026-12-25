import SwiftUI
import UIKit

/// A phone's search field under the band over a list (the chats' and
/// herdr's), scrolled away from with the rows, under the finger, the way a
/// system search bar goes (X: @Alex540545947, "向上滑动搜索框会消失卡顿").
///
/// The field is not in the band. It hangs over the top of the list, at the
/// band's foot, opaque behind it, and the list keeps room for it at its top
/// (`makeRoom`). Scrolled up, it slides up under the band as far as the rows
/// have moved, so it reads as one more row going (`SearchFieldSlot`; only
/// that view redraws as it slides). Once it is all the way under, it goes
/// and the room with it, the rows staying under the finger.
///
/// The room is the scroll view's own top content inset, not a SwiftUI
/// content margin: an inset changes where the list can scroll to and
/// nothing on screen, where a margin relays the rows out over two passes
/// (offset first, then the layout), one frame of them a field's height
/// off. It is changed before the update that shows or hides the field,
/// with no layout pending: a collection view that lays out after an inset
/// change keeps its rows where they were against the old one.
///
/// It was in the band, and went with an animation: the band's foot slid up
/// over ~0.4s while the finger held the rows, and every row ran ~42pt
/// ahead of the finger and back, the reported lurch.
@Observable @MainActor
final class BandCollapse {
    /// How far the field has gone up under the band: 0 … `room`.
    private(set) var covered: CGFloat = 0
    let room: CGFloat
    @ObservationIgnored weak var scrollView: UIScrollView? {
        didSet { if let s = scrollView, s !== oldValue { apply(to: s) } }
    }
    @ObservationIgnored private var roomMade = false
    /// What finds the list again when the one found is gone: a side switch
    /// builds the list anew, the old one goes with its weak reference, and
    /// nothing was there to show the field into (Discord: tuantuantrader).
    @ObservationIgnored weak var finder: ListScrollViewFinder.Probe?

    /// The list, looked for again when the one found has left the window.
    private var list: UIScrollView? {
        if scrollView?.window == nil { finder?.lookNow() }
        return scrollView
    }

    init(room: CGFloat) {
        self.room = room
    }

    /// The rows are `d` from where they rest under the field (negative:
    /// up). True once the field is all the way under the band.
    func follow(_ d: CGFloat) -> Bool {
        let c = min(max(-d, 0), room)
        if c != covered { covered = c }
        return c >= room
    }

    func reset() {
        if covered != 0 { covered = 0 }
    }

    /// A pull that shows the field is one the finger is making: a list
    /// flung back up bounces past its top on its own, and that is no pull.
    var pulledByFinger: Bool {
        guard let s = list else { return true }
        return s.isTracking
    }

    /// The list keeps room for the field at its top, or not.
    func makeRoom(_ on: Bool) {
        roomMade = on
        guard let s = list else { return }
        apply(to: s)
    }

    private func apply(to s: UIScrollView) {
        let want: CGFloat = roomMade ? room : 0
        guard s.contentInset.top != want else { return }
        // A layout pending from before (a row resized, the list updated)
        // has pinned the rows against the old inset, and would put them
        // back against the new one, the field's height off: it is done
        // first.
        s.layoutIfNeeded()
        let atTop = s.contentOffset.y <= -s.adjustedContentInset.top + 0.5
        // Under a finger, or still going, the rows stay where they are:
        // the room is given or taken where the list can scroll to (pulled
        // down past the top, as when the field is shown, the scroll view
        // keeps them as far past the new top, so they make room for it).
        // At rest (shown or put away by a tap) the list moves with it, at
        // the top when it was there.
        guard !s.isDragging, !s.isDecelerating else {
            s.contentInset.top = want
            return
        }
        UIView.animate(withDuration: 0.25, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: 0,
                       options: [.allowUserInteraction, .beginFromCurrentState]) {
            s.contentInset.top = want
            let top = -s.adjustedContentInset.top
            if atTop || s.contentOffset.y < top { s.contentOffset.y = top }
        }
    }

    /// Part way under when the list comes to rest: the list scrolls on to
    /// show it whole or put it away, as a system search bar settles.
    func settle() {
        guard covered > 0, covered < room, let s = list, !s.isDragging, !s.isDecelerating else { return }
        let by = covered > room / 2 ? room - covered : -covered
        s.setContentOffset(CGPoint(x: s.contentOffset.x, y: s.contentOffset.y + by), animated: true)
    }
}

/// The search field over the top of the list, at the band's foot (an
/// overlay on the list, which keeps to the band's safe area), going up
/// under the band as far as the rows have.
struct SearchFieldSlot<Field: View>: View {
    let collapse: BandCollapse
    let fill: Color
    @ViewBuilder let field: () -> Field

    var body: some View {
        let c: CGFloat = collapse.covered
        let shown: CGFloat = 1.0 - c / collapse.room
        field()
            .opacity(Double(shown))
            .frame(maxWidth: .infinity)
            .frame(height: collapse.room, alignment: .top)
            .background(fill)
            .offset(y: -c)
    }
}

/// The scroll view of the list this is behind (`.background` on a List
/// that has no row sure to be there for a `ScrollViewFinder`): the nearest
/// one, around this view, as wide as it and over its middle.
struct ListScrollViewFinder: UIViewRepresentable {
    let collapse: BandCollapse

    func makeUIView(context: Context) -> Probe {
        let v = Probe()
        v.collapse = collapse
        collapse.finder = v
        v.isUserInteractionEnabled = false
        return v
    }

    func updateUIView(_ v: Probe, context: Context) {
        v.collapse = collapse
        collapse.finder = v
    }

    final class Probe: UIView {
        weak var collapse: BandCollapse?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            look()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            look()
        }

        /// Not found yet: looked for again over the next frames. The list
        /// a side switch builds anew is laid out after this view moved to
        /// the window, and with nothing found the search field was shown
        /// over the rows with no room made for it (Discord: tuantuantrader).
        private var retries = 0

        private func look() {
            guard window != nil, bounds.width > 0 else { return }
            if find() { retries = 0; return }
            guard retries < 20 else { return }
            retries += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.look() }
        }

        /// Looked for at once, for a collapse whose list is gone.
        func lookNow() {
            guard window != nil, bounds.width > 0 else { return }
            _ = find()
        }

        private func find() -> Bool {
            guard let window else { return false }
            let mine = convert(bounds, to: window)
            var v = superview
            while let s = v {
                var queue: [UIView] = s.subviews
                while !queue.isEmpty {
                    let c = queue.removeFirst()
                    if let list = c as? UICollectionView {
                        let r = list.convert(list.bounds, to: window)
                        // Over its middle both ways: the chats' list beside
                        // herdr's, a page to the left, is as wide and as
                        // tall, and was found for it, so the room for the
                        // search field was made in the other list or none,
                        // and the field came to rest over the workspaces
                        // (Discord: tuantuantrader, "回到顶部，不展示工作区").
                        if abs(r.width - mine.width) < 1, r.minY <= mine.midY, r.maxY >= mine.midY,
                           r.minX <= mine.midX, r.maxX >= mine.midX {
                            if collapse?.scrollView !== list { collapse?.scrollView = list }
                            return true
                        }
                        continue
                    }
                    queue.append(contentsOf: c.subviews)
                }
                v = s.superview
            }
            return false
        }
    }
}
