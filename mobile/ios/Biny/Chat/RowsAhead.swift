import SwiftUI
import UIKit

/// Rows of the conversation built before the page reaches them.
///
/// A reply with a code block, a table and a picture takes several frames to
/// build, lay out and draw, and the list builds a row in the very frame it
/// scrolls in, so the page stopped under the finger once for every long
/// reply. While the page is still, the rows of the next screen, on the side
/// it was last scrolled towards, are built here one at a time and wait
/// beside the list, in the window, so that they are laid out and drawn. A
/// cell that comes to show one takes it as it is (BuiltRowView); a row that
/// is not here, or has changed since, is built by its cell as ever.
@MainActor
final class RowsAhead {
    /// How far ahead rows are built, in heights of the page.
    static let reach: CGFloat = 1
    /// No more rows than this wait, however short they are.
    static let most = 24
    /// How long the page has to have been still.
    static let still: TimeInterval = 0.12
    /// How long after a chat is opened, or shown again.
    static let settled: TimeInterval = 0.6

    /// Rows built: waiting here, or in a cell and gone with it.
    private(set) var rows: [AnyHashable: BuiltRow] = [:]
    let room = RowRoom()
    /// What the rows left until the page is still.
    let rest = PageRest()

    /// Whether the page goes down. A chat opens at its end: up it is.
    private(set) var down = false
    private var lastY: CGFloat = 0
    private var quietAt: CFTimeInterval = 0
    private var due = false

    /// Builds or lets go of what the page now needs, a row or a slice of one
    /// at most (RowSlices); whether there is more to do. `moving`: the page
    /// is being scrolled.
    var step: ((_ moving: Bool) -> Bool)?
    /// A slice is due once this frame is on its way to the screen.
    private var sliceDue = false
    /// Where the page was when there was nothing left to build.
    private var doneAt: CGFloat?

    /// The rows on the screen.
    private var shown: () -> Set<AnyHashable> = { [] }

    func attach(to page: UIView, list: UIScrollView, shown: @escaping () -> Set<AnyHashable>) {
        room.list = list
        self.shown = shown
        page.addSubview(room)
        // Not `wake`: a row made with a table in it would put off the next.
        rest.asked = { [weak self] in self?.comeBy(after: Self.still) }
    }

    /// The page moved to `y`: rows are built once it is still. Only a page
    /// scrolled there says where it goes next, not one put there (older
    /// messages loaded above, a jump).
    func moved(to y: CGFloat, scrolled: Bool) {
        if !scrolled {
            lastY = y
        } else if abs(y - lastY) > 8 {
            down = y > lastY
            lastY = y
        }
        if scrolled, doneAt.map({ abs(y - $0) > 100 }) ?? true { sliceAfterFrame(at: y) }
        wake(after: Self.still)
    }

    /// While the page moves, a slice of the next long reply a frame, in what
    /// the frame leaves over: after Core Animation's commit (its observer's
    /// order is 2000000), so the frame itself is never late for it.
    private func sliceAfterFrame(at y: CGFloat) {
        guard !sliceDue else { return }
        sliceDue = true
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, 2_000_001) { [weak self] _, _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.sliceDue = false
                self.doneAt = self.step?(true) == true ? nil : y
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }

    func wake(after seconds: TimeInterval) {
        quietAt = max(quietAt, CACurrentMediaTime() + seconds)
        comeBy(after: seconds)
    }

    private func comeBy(after seconds: TimeInterval) {
        guard !due else { return }
        due = true
        fire(after: seconds)
    }

    // One call is under way at a time: a frame of scrolling costs a date.
    private func fire(after seconds: TimeInterval) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            MainActor.assumeIsolated { self?.fired() }
        }
    }

    private func fired() {
        let wait = quietAt - CACurrentMediaTime()
        if wait > 0.001 { return fire(after: wait) }
        // A frame between two rows, for whatever else is waiting.
        // Between two slices of one row, less: there are several to it.
        if step?(false) == true { return fire(after: rows.values.contains { !$0.isReady } ? 1.0 / 120 : 1.0 / 40) }
        // The rows come first: the page may move on any moment. Not under a
        // finger, which may be about to move it.
        if !rest.isEmpty {
            if room.list?.isTracking == true { return fire(after: 0.1) }
            // Only on the screen. A row that waits here, or in a cell that
            // has left, may never be seen.
            let shown = shown()
            if rest.next(shown: shown.contains) { return fire(after: 1.0 / 40) }
        }
        due = false
    }

    /// Whether something on the screen still waits for the page to be still.
    var restIsWaiting: Bool {
        let shown = shown()
        return rest.waits(shown: shown.contains)
    }

    /// Opens at the end again.
    func reset() {
        letGoAll()
        down = false
        lastY = 0
        doneAt = nil
    }

    /// Lists a row its cell has just built.
    func list(_ row: BuiltRow) {
        letGo(row.item)
        rows[row.item] = row
        row.cellLeft = { [weak self] row in
            if self?.rows[row.item] === row { self?.rows[row.item] = nil }
        }
    }

    /// Has a row wait, laid out as in a cell `width` wide.
    func add(_ row: BuiltRow, width: CGFloat) {
        list(row)
        row.content.translatesAutoresizingMaskIntoConstraints = true
        room.addSubview(row.content)
        row.isMeasured = false
        guard row.slices != nil else { return measure(row, width: width) }
        // Built and measured at once it takes as long as two slices do: laid
        // out as high as the page now, measured by a later step.
        row.content.frame = CGRect(x: 0, y: 0, width: width, height: room.list?.bounds.height ?? 0)
        row.content.layoutIfNeeded()
    }

    private func measure(_ row: BuiltRow, width: CGFloat) {
        let size = row.content.systemLayoutSizeFitting(
            CGSize(width: width, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
        row.content.frame = CGRect(x: 0, y: 0, width: width, height: size.height)
        row.content.layoutIfNeeded()
        row.isMeasured = true
    }

    private func draw(_ row: BuiltRow) {
        row.content.setNeedsLayout()
        row.content.layoutIfNeeded()
    }

    /// A row in a cell stays there and goes with it.
    func letGo(_ item: AnyHashable) {
        guard let row = rows.removeValue(forKey: item) else { return }
        if row.content.superview === room { row.content.removeFromSuperview() }
    }

    func keep(only items: Set<AnyHashable>) {
        for item in rows.keys where !items.contains(item) { letGo(item) }
    }

    func letGoAll() { keep(only: []) }

    /// Builds the nearest row of the next screen that is not there yet, and
    /// lets go of those the page has left behind; whether one was built.
    /// `row` gives the row of an index, the one that waits if nothing of it
    /// has changed or a new one, and nil for a row that is not built ahead.
    func buildNext(in list: UICollectionView, items: Int, atBottom: Bool, item: (Int) -> AnyHashable, row: (Int) -> BuiltRow?) -> Bool {
        let bounds = list.bounds
        let shown = list.indexPathsForVisibleItems.map(\.item).sorted()
        guard let first = shown.first, let last = shown.last, last < items,
              let width = list.cellForItem(at: IndexPath(item: first, section: 0))?.bounds.width, width > 0 else { return false }
        // At either end there is one way to go.
        let down = first == 0 || self.down && !atBottom
        guard let edge = list.layoutAttributesForItem(at: IndexPath(item: down ? last : first, section: 0))?.frame else { return false }
        var keep = Set(shown.map(item))
        var far = down ? edge.maxY - bounds.maxY : bounds.minY - edge.minY
        var i = down ? last + 1 : first - 1
        var count = 0
        var next: BuiltRow?
        while (0..<items).contains(i), far < bounds.height * Self.reach, count < Self.most {
            let at = i
            i += down ? 1 : -1
            if next != nil {
                // Those that wait farther on stay as they are. The list takes
                // the nearest for a cell it makes ahead again and again, and
                // each time the others were let go of and built anew.
                let key = item(at)
                if let row = rows[key] {
                    keep.insert(key)
                    far += row.height
                }
                count += 1
                continue
            }
            guard let row = row(at) else { continue }
            keep.insert(row.item)
            if row.content.superview !== room || !row.isReady {
                // New, or in a cell the page does not show: one the list
                // made ahead, one it has left. Out of the window it would
                // be drawn when it is shown.
                next = row
            }
            far += row.height
            count += 1
        }
        self.keep(only: keep)
        guard let next else { return false }
        if next.content.superview === room {
            if next.isWhole {
                // How high it is, only once it is all there: the row's own
                // layout does not go by the height it is given. A step after
                // it was drawn: a view asked before says how high it was,
                // and the two do not fit in what one frame leaves over.
                measure(next, width: width)
            } else {
                next.slices?.grow()
                draw(next)
            }
        } else {
            add(next, width: width)
        }
        return true
    }

    /// The row built ahead for `item`, if nothing of it has changed since,
    /// or a new one, which goes with its cell. Listed too: the list has
    /// cells made ahead of its own (prefetching), whose rows are then not
    /// built a second time. A new one takes the view of the row the cell
    /// showed until now, as cells do, which is quicker than a new view.
    func rowToShow(_ item: AnyHashable, in cell: UICollectionViewCell, isCurrent: (BuiltRow) -> Bool, make: (BuiltRow?) -> BuiltRow?) -> BuiltRow? {
        if let row = rows[item], isCurrent(row) {
            let ready = row.isReady
            row.slices?.finish()
            // The page got here first: the rest of it now.
            if !ready, row.content.superview === room {
                draw(row)
                measure(row, width: row.content.bounds.width)
            }
            // What it left until it is seen.
            if !rest.isEmpty { comeBy(after: Self.still) }
            return row
        }
        letGo(item)
        let last = Self.row(in: cell).flatMap { !$0.spent && $0.content.isDescendant(of: cell) ? $0 : nil }
        guard let row = make(last) else { return nil }
        list(row)
        return row
    }

    static func row(in cell: UICollectionViewCell) -> BuiltRow? {
        (cell.contentConfiguration as? BuiltRowConfiguration)?.row
    }

    /// A cell about to be shown as it was may have lost its row in the
    /// meantime, to another cell or to wait for the page; whether it had.
    @discardableResult
    static func takeBack(_ cell: UICollectionViewCell) -> Bool {
        guard let shown = cell.contentConfiguration as? BuiltRowConfiguration, !shown.row.content.isDescendant(of: cell) else { return false }
        cell.contentConfiguration = shown
        return true
    }
}

/// Where rows wait: far beside the list, not in it, where every one of them
/// moved with each scrolled frame and was placed again. A scroll view too,
/// for it takes the safe area in, as the list does: in a plain view a row
/// was laid out with the navigation bar's height on top of its own, and once
/// more, without it, in its cell.
final class RowRoom: UIScrollView {
    /// The list its rows are of, for a row that looks for it (SwipeReply).
    weak var list: UIScrollView?

    init() {
        super.init(frame: CGRect(x: 20_000, y: 0, width: 1, height: 1))
        contentInsetAdjustmentBehavior = .always
        scrollsToTop = false
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        isScrollEnabled = false
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) { fatalError("not used") }
}

/// How much of a row's replies is built, for a row built ahead a block at a
/// time (PM-439). A long reply takes as long to build as eight frames last.
/// Built whole, it stopped the page once for every reply that came in; a
/// block of it fits in what one frame leaves over.
@MainActor @Observable
final class RowSlices {
    /// How many of the first slices of each reply in the row are there. None
    /// at first: what is around them takes as long to build as a block does.
    @ObservationIgnored private var there = 0
    /// The longest reply in the row, in slices, once it is laid out: a block
    /// is one, a table one for every few of its rows (PlainTable.Slices).
    @ObservationIgnored private var most = 0
    /// Something comes under the replies (BuiltLast).
    @ObservationIgnored private var hasEnd = false
    /// Read by a reply that is cut short, and by no other: a row that is
    /// whole is not drawn again to hear so.
    private var grown = 0

    /// How many slices the replies are: one that is a single one is there
    /// from the first.
    private var blocks: Int { most < 2 ? 0 : most }
    var isWhole: Bool { there >= blocks + (hasEnd ? 1 : 0) }

    /// What is there of a reply's blocks.
    func head(_ all: [MarkdownBlock]) -> [MarkdownBlock] {
        guard there < .max else { return all }
        let parts = all.map(PlainTable.Slices.init), total = parts.reduce(0) { $0 + $1.count }
        most = max(most, total)
        // One block is no more than a slice.
        guard total > max(there, 1) else { return all }
        _ = grown
        var left = there, head: [MarkdownBlock] = []
        for (block, parts) in zip(all, parts) where left > 0 {
            head.append(block)
            if left < parts.count { head[head.count - 1].rows = parts.rows(left) }
            left -= parts.count
        }
        return head
    }

    /// Whether what comes under the replies is there: a slice of its own,
    /// after all of them.
    func end() -> Bool {
        hasEnd = true
        if there > blocks { return true }
        _ = grown
        return false
    }

    func grow() {
        there += 1
        grown += 1
    }

    /// All of it, and all it may come to hold.
    func finish() {
        guard there < .max else { return }
        there = .max
        grown += 1
    }
}

extension EnvironmentValues {
    @Entry var rowSlices: RowSlices?
}

/// What comes under a row's replies. Its buttons take as long to build as a
/// block of a reply does: in a row built ahead they are a slice of their own.
struct BuiltLast<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.rowSlices) private var slices

    var body: some View {
        if slices?.end() ?? true { content }
    }
}

/// A row of the conversation, built.
@MainActor
final class BuiltRow {
    /// What the list knows it by (ChatListItem, an agent chat's row id).
    let item: AnyHashable
    /// What its content reads (CellPayloadBox, MoreCell, AgentRowBox).
    let box: AnyObject
    let content: UIView & UIContentView
    /// Its cell went on to show another row: it is not kept, so that a long
    /// scroll leaves no rows behind.
    var cellLeft: ((BuiltRow) -> Void)?
    /// Its view shows another row by now.
    private(set) var spent = false
    /// None until it is measured: how far ahead the page has rows goes by it.
    var height: CGFloat { isMeasured ? content.bounds.height : 0 }
    /// Laid out as high as it is. One a cell built by itself is by the list.
    fileprivate(set) var isMeasured = true
    /// How much of its replies is there, for one built a slice at a time.
    let slices: RowSlices?
    var isWhole: Bool { slices?.isWhole ?? true }
    /// Nothing is left to do before a cell shows it.
    var isReady: Bool { isWhole && isMeasured }

    init(item: AnyHashable, box: AnyObject, content: UIView & UIContentView, slices: RowSlices? = nil) {
        self.item = item
        self.box = box
        self.content = content
        self.slices = slices
    }

    func giveView() -> UIView & UIContentView {
        cellLeft?(self)
        spent = true
        return content
    }

    /// The view of `configuration`: the one of `last`, or a new one.
    static func view(of configuration: some UIContentConfiguration, from last: BuiltRow?) -> UIView & UIContentView {
        guard let last, last.content.supports(configuration) else { return configuration.makeContentView() }
        let view = last.giveView()
        view.configuration = configuration
        return view
    }
}

/// Has a cell show a row already built.
struct BuiltRowConfiguration: UIContentConfiguration {
    let row: BuiltRow

    @MainActor func makeContentView() -> UIView & UIContentView { BuiltRowView(self) }
    nonisolated func updated(for state: UIConfigurationState) -> BuiltRowConfiguration { self }
}

final class BuiltRowView: UIView, UIContentView {
    private var shown: BuiltRowConfiguration
    var configuration: UIContentConfiguration {
        get { shown }
        set {
            guard let next = newValue as? BuiltRowConfiguration else { return }
            if next.row !== shown.row {
                leave()
                let last = shown.row.content
                if last !== next.row.content, last.superview === self { last.removeFromSuperview() }
                invalidateIntrinsicContentSize()
            }
            shown = next
            take()
        }
    }

    func supports(_ configuration: UIContentConfiguration) -> Bool { configuration is BuiltRowConfiguration }

    init(_ configuration: BuiltRowConfiguration) {
        shown = configuration
        super.init(frame: configuration.row.content.bounds)
        take()
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// As high as its row. The list may ask while the row waits for the
    /// page, and it stays there.
    override func systemLayoutSizeFitting(_ target: CGSize, withHorizontalFittingPriority h: UILayoutPriority, verticalFittingPriority v: UILayoutPriority) -> CGSize {
        let content = shown.row.content
        if content.superview !== self {
            if content.bounds.width == target.width, content.bounds.height > 0 { return content.bounds.size }
            take()
        }
        return content.systemLayoutSizeFitting(target, withHorizontalFittingPriority: h, verticalFittingPriority: v)
    }

    private func take() {
        let content = shown.row.content
        guard content.superview !== self, !shown.row.spent else { return }
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: leadingAnchor),
            content.trailingAnchor.constraint(equalTo: trailingAnchor),
            content.topAnchor.constraint(equalTo: topAnchor),
            content.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    /// Another cell may have the row by now.
    private func leave() {
        if shown.row.content.superview === self { shown.row.cellLeft?(shown.row) }
    }

    override func willMove(toSuperview next: UIView?) {
        super.willMove(toSuperview: next)
        if next == nil { leave() }
    }
}
