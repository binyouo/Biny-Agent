import SwiftUI

/// What a row leaves until the page is still (PM-435).
///
/// Text that can be selected takes far longer to make than text that cannot,
/// and in a table every cell is a text of its own: five rows of four took a
/// frame more, in the frame the table scrolled in. Nobody selects a word of
/// a page on the move, so a table comes in without, and is given its
/// selection once the page has been still (RowsAhead), one table at a time.
/// So does a list, a heading and a paragraph (PM-453).
@MainActor
final class PageRest {
    @Observable
    final class Wait {
        fileprivate(set) var over = false
        nonisolated init() {}
    }

    /// A row of the page, for what waits in it.
    struct Row: Equatable {
        let rest: PageRest
        let item: AnyHashable

        static func == (a: Row, b: Row) -> Bool { a.rest === b.rest && a.item == b.item }
    }

    private struct Waiting {
        weak var wait: Wait?
        let item: AnyHashable?
    }
    private var waiting: [Waiting] = []
    /// Something waits: the page is to come by (`next`) once it is still.
    var asked: (() -> Void)?

    func row(_ item: AnyHashable) -> Row { Row(rest: self, item: item) }

    var isEmpty: Bool { !waiting.contains { $0.wait != nil } }

    func add(_ wait: Wait, in item: AnyHashable? = nil) {
        guard !wait.over, !waiting.contains(where: { $0.wait === wait }) else { return }
        waiting.append(Waiting(wait: wait, item: item))
        asked?()
    }

    func waits(shown: (AnyHashable) -> Bool) -> Bool {
        waiting.contains { $0.wait != nil && $0.item.map(shown) ?? true }
    }

    /// Lets the one that has waited longest go on, of those in a row that is
    /// `shown`; whether there was one. The others wait until theirs is. A
    /// row let go in the meantime waits no more.
    @discardableResult
    func next(shown: (AnyHashable) -> Bool = { _ in true }) -> Bool {
        waiting.removeAll { $0.wait == nil }
        guard let i = waiting.firstIndex(where: { $0.item.map(shown) ?? true }) else { return false }
        waiting.remove(at: i).wait?.over = true
        return true
    }
}

extension EnvironmentValues {
    /// The row of a page a view is in; none in a sheet or a view of its own.
    @Entry var pageRest: PageRest.Row? = nil
}

enum SelectionWait {
    /// From some ten thousand Latin letters in one text on, UIKit breaks its
    /// lines a word apart from where SwiftUI does: given its selection later,
    /// it would move under the reader. Well under that it is the same to the
    /// pixel. So a text this long is selectable from the start.
    static let pages = 4_000
}

/// Selectable as what is round it, on a page once that has been still.
struct SelectableOnceStill: ViewModifier {
    /// False for what is selectable from the start (SelectionWait.pages).
    var waits = true
    @Environment(\.pageRest) private var row
    @State private var wait = PageRest.Wait()

    func body(content: Content) -> some View {
        if waits, let row, !wait.over {
            content
                .textSelection(.disabled)
                .onAppear { row.rest.add(wait, in: row.item) }
        } else {
            content
        }
    }
}
