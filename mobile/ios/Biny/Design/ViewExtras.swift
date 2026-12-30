import SwiftUI

extension AnyTransition {
    /// Floating chrome arriving from, and leaving toward, the bottom edge.
    static var floatUp: AnyTransition { .asymmetric(insertion: floatUpIn, removal: floatUpOut) }
    static var floatUpIn: AnyTransition { .offset(y: 24).combined(with: .opacity).combined(with: .scale(scale: 0.96, anchor: .bottom)) }
    static var floatUpOut: AnyTransition { .offset(y: 12).combined(with: .opacity) }
}

/// Content SwiftUI builds only when it shows it. `contextMenu` and
/// `swipeActions` call their builders when the row is made, so each of
/// ~480 agent rows built its whole menu and swipe buttons (lead pane,
/// permission menu, PR items…) every time the list was rebuilt (PM-376).
struct Deferred<Content: View>: View {
    let content: () -> Content
    init(@ViewBuilder _ content: @escaping () -> Content) { self.content = content }
    var body: some View { content() }
}
