import SwiftUI
import UIKit

/// A bar's menu. On a phone its rows are made as it opens (LazyMenuButton).
/// Elsewhere it is SwiftUI's own: a Duo's rail takes only the buttons it
/// knows, and an iPad's bar folds them into its overflow menu.
struct BarMenu: View {
    let label: String
    let symbol: String
    var identifier: String? = nil
    /// In a header the page draws itself, beside its `pageHeaderGlyph()`s.
    var inHeader = false
    /// SwiftUI's own menu on a phone too.
    var system = false
    /// The glyph's and the symbols' colour, where it is not the accent.
    var tint = Theme.accent
    /// Alone in its glass, which the bar draws a little tighter.
    var alone = false
    let items: () -> [AttachMenuItem]

    var body: some View {
        if UIDevice.current.userInterfaceIdiom == .phone, !system {
            LazyMenuButton(label: label, symbol: symbol, identifier: identifier, inHeader: inHeader, alone: alone, tint: UIColor(tint), items: items)
        } else if inHeader {
            menu.pageHeaderGlyph().accessibilityLabel(label)
        } else {
            menu
        }
    }

    private var menu: some View {
        Menu(label, systemImage: symbol) { MenuRows(items: items()) }
            .accessibilityIdentifier(identifier ?? "")
    }
}

/// A menu button whose rows are made as it opens.
///
/// SwiftUI builds a toolbar `Menu` whole, closed or not, each time the
/// environment changes, and a push and a back both change it: every row,
/// submenu and symbol again. With a dozen workspaces under each agent of
/// New Tab, herdr's two menus were half of what opening a chat cost the
/// main thread, on a page that was leaving the screen (PM-398).
struct LazyMenuButton: UIViewRepresentable {
    let label: String
    let symbol: String
    var identifier: String? = nil
    var inHeader = false
    var alone = false
    /// What the glyph and the menu's symbols are tinted with.
    let tint: UIColor
    /// Read as the menu opens, so the rows are the current ones.
    let items: () -> [AttachMenuItem]

    func makeUIView(context: Context) -> Host {
        let b = Host(type: .system)
        b.showsMenuAsPrimaryAction = true
        b.menu = UIMenu()
        return b
    }

    func updateUIView(_ b: Host, context: Context) {
        b.items = items
        b.symbolTint = tint
        if b.symbol != symbol {
            b.symbol = symbol
            b.setImage(UIImage(systemName: symbol, withConfiguration: inHeader
                ? UIImage.SymbolConfiguration(pointSize: 17, weight: .medium)
                : UIImage.SymbolConfiguration(textStyle: .body, scale: .large)
                    .applying(UIImage.SymbolConfiguration(weight: .medium))), for: .normal)
        }
        let ink = inHeader ? UIColor(Theme.Personal.ink) : tint
        if b.tintColor != ink { b.tintColor = ink }
        if b.accessibilityLabel != label { b.accessibilityLabel = label }
        if b.accessibilityIdentifier != identifier { b.accessibilityIdentifier = identifier }
        if b.isEnabled != context.environment.isEnabled { b.isEnabled = context.environment.isEnabled }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Host, context: Context) -> CGSize? {
        // The bar puts its own room around a button, by the glyph's width.
        CGSize(width: inHeader ? 44 : (uiView.image(for: .normal)?.size.width ?? 24) + (alone ? 12 : 14), height: 44)
    }

    final class Host: UIButton {
        var items: () -> [AttachMenuItem] = { [] }
        var symbol = ""
        var symbolTint: UIColor?

        /// Whole before it opens. A deferred element opens the menu without
        /// its rows and swaps them in, seen as a flash halfway.
        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                             configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
            menu = UIMenu(children: AttachMenuButton.MenuAnchor.elements(items(), tint: symbolTint))
            return super.contextMenuInteraction(interaction, configurationForMenuAtLocation: location)
        }
    }
}

/// The same rows in a SwiftUI menu.
struct MenuRows: View {
    let items: [AttachMenuItem]

    var body: some View {
        let groups = Self.groups(items)
        ForEach(groups.indices, id: \.self) { i in
            Section {
                ForEach(groups[i].indices, id: \.self) { row(groups[i][$0]) }
            } header: {
                if let title = groups[i].first?.groupTitle { Text(title) }
            }
        }
    }

    static func groups(_ items: [AttachMenuItem]) -> [[AttachMenuItem]] {
        items.reduce(into: []) { groups, item in
            if groups.isEmpty || item.startsGroup { groups.append([]) }
            groups[groups.count - 1].append(item)
        }
    }

    @ViewBuilder private func row(_ item: AttachMenuItem) -> some View {
        Group {
            if let children = item.children {
                Menu { MenuRows(items: children) } label: { label(item) }
            } else if item.checked {
                Toggle(isOn: Binding { true } set: { _ in item.action() }) { label(item) }
            } else {
                Button(role: item.destructive ? .destructive : nil, action: item.action) { label(item) }
            }
        }
        .disabled(item.disabled)
    }

    @ViewBuilder private func label(_ item: AttachMenuItem) -> some View {
        if let icon = item.icon {
            Label { Text(item.title) } icon: { Image(uiImage: icon) }
        } else if let image = item.image {
            Label(item.title, systemImage: image)
        } else {
            Text(item.title)
        }
        if let subtitle = item.subtitle { Text(subtitle) }
    }
}
