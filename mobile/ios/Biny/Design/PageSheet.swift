import SwiftUI

// A sheet that is a page of its own: on a phone the usual sheet, on an
// iPad the whole screen. A regular-width .sheet is a small form card in
// the middle, which shrinks a remote desktop to a postage stamp.

extension View {
    func pageSheet<Item: Identifiable, Content: View>(item: Binding<Item?>, @ViewBuilder content: @escaping (Item) -> Content) -> some View {
        modifier(PageSheetItem(item: item, page: content))
    }

    func pageSheet<Content: View>(isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content) -> some View {
        modifier(PageSheetFlag(isPresented: isPresented, onDismiss: onDismiss, page: content))
    }
}

// One tree whatever the width. Choosing the presentation with an if/else
// on the size class put the page under two different views: when the size
// class flipped SwiftUI threw the whole page away and built it again, its
// state and scroll position with it. Both presentations stay attached.
//
// And the width that chose the presentation holds it until the page goes.
// Following the size class while the page is up handed the page from one
// presentation to the other on any flip, rebuilt from scratch, with any
// sheet open on it gone: on an iPhone Duo the list column under a
// full-screen page has left the screen, and a column off the screen of an
// iPhone reads compact for a moment whenever UIKit lays it out (presenting
// the window picker over the computer's screen did it), so the picker shut
// the moment it opened. Each new page takes the width as it is then.
private struct PageSheetItem<Item: Identifiable, Page: View>: ViewModifier {
    @Binding var item: Item?
    let page: (Item) -> Page
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// The presentation the page on show came up in.
    @State private var heldWide: Bool?

    private var wide: Bool { heldWide ?? (sizeClass == .regular) }

    private func shown(_ asWide: Bool) -> Binding<Item?> {
        Binding(get: { wide == asWide ? item : nil },
                set: { if wide == asWide { item = $0 } })
    }

    func body(content: Content) -> some View {
        content
            .fullScreenCover(item: shown(true)) { page($0).environment(\.pageSheetFillsScreen, true) }
            .sheet(item: shown(false), content: page)
            .onChange(of: item == nil, initial: true) { _, gone in
                heldWide = gone ? nil : (heldWide ?? (sizeClass == .regular))
            }
    }
}

private struct PageSheetFlag<Page: View>: ViewModifier {
    @Binding var isPresented: Bool
    let onDismiss: (() -> Void)?
    let page: () -> Page
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// The presentation the page on show came up in.
    @State private var heldWide: Bool?

    private var wide: Bool { heldWide ?? (sizeClass == .regular) }

    private func shown(_ asWide: Bool) -> Binding<Bool> {
        Binding(get: { wide == asWide && isPresented },
                set: { if wide == asWide { isPresented = $0 } })
    }

    func body(content: Content) -> some View {
        content
            .fullScreenCover(isPresented: shown(true), onDismiss: { onDismiss?() }) {
                page().environment(\.pageSheetFillsScreen, true)
            }
            .sheet(isPresented: shown(false), onDismiss: { onDismiss?() }, content: page)
            .onChange(of: isPresented, initial: true) { _, on in
                heldWide = on ? (heldWide ?? (sizeClass == .regular)) : nil
            }
    }
}

extension EnvironmentValues {
    /// The page is presented as a cover: it is the whole screen (an iPad,
    /// an opened-out iPhone Duo), and whatever it wants over the whole
    /// screen it can draw in its own tree instead of presenting it on top.
    @Entry var pageSheetFillsScreen = false
}
