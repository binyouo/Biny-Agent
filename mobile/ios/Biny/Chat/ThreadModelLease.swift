// A chat page's hold on its ThreadModel, kept in the page's @State so it
// lives exactly as long as the page does: through a page pushed over it
// and back, and gone when the page is popped or replaced.

import Foundation

@MainActor
final class ThreadModelLease {
    private var held: (app: AppModel, model: ThreadModel)?

    /// Idempotent: the page calls it on every appearance. A page handed a
    /// different model gives the old one back.
    func bind(_ model: ThreadModel, app: AppModel) {
        if let held, held.model === model { return }
        release()
        held = (app, model)
        app.holdThreadModel(model)
    }

    func release() {
        guard let held else { return }
        self.held = nil
        held.app.dropThreadModel(held.model)
    }

    // @State builds a throwaway instance on every init of the view; those
    // never bound anything and drop nothing.
    deinit {
        guard let held else { return }
        Task { @MainActor in held.app.dropThreadModel(held.model) }
    }
}
