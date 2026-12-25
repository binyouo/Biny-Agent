import SwiftUI
import UIKit

/// One row of a composer menu (+, More, the effort level), or of a bar's
/// (LazyMenuButton).
struct AttachMenuItem {
    var title: String
    var image: String?
    /// A picture that is not a symbol, in place of `image`.
    var icon: UIImage? = nil
    var subtitle: String? = nil
    var disabled = false
    var destructive = false
    /// Starts a group of its own, under a line.
    var startsGroup = false
    /// The words over the group it starts.
    var groupTitle: String? = nil
    /// Ticked: the level in use, a mode that is on.
    var checked = false
    /// A submenu of these rows instead of an action.
    var children: [AttachMenuItem]? = nil
    var action: () -> Void = {}
}

/// A composer menu (+, More, the effort level), on a UIKit button laid
/// over its label. UIKit says when the menu opens and closes, which
/// SwiftUI's Menu doesn't: while it is open the field's interactive glass,
/// under the menu's lowest row, has to stand still, or it takes the taps on
/// that row's words (Discord: Been).
///
/// The menu hangs from a hairline just above the button rather than from
/// the button itself. Grown from the button, it covered it (iOS 26 and
/// later), so a second tap there picked the menu's lowest row — + opened
/// the photo picker — where it should close the menu, as on the desktop
/// (X: @iamforu_). Clear of the button, the second tap closes it.
struct AttachMenuButton: UIViewRepresentable {
    var label: String
    var value: String? = nil
    var identifier: String? = nil
    /// Read as the menu opens, so the rows are the current ones.
    var items: () -> [AttachMenuItem]
    @Binding var open: Bool
    @Binding var pressed: Bool

    func makeUIView(context: Context) -> MenuHost { MenuHost() }

    func updateUIView(_ host: MenuHost, context: Context) {
        host.accessibilityLabel = label
        host.accessibilityValue = value
        host.accessibilityIdentifier = identifier
        host.anchor.items = items
        let open = $open, pressed = $pressed
        host.anchor.onOpen = { if open.wrappedValue != $0 { open.wrappedValue = $0 } }
        host.onPress = { if pressed.wrappedValue != $0 { pressed.wrappedValue = $0 } }
    }

    /// The button the finger meets. A tap opens the menu, from `anchor`;
    /// while it is open, or as it closes under this same tap, it does
    /// nothing more, so the tap that closes the menu never opens it again.
    final class MenuHost: UIButton {
        let anchor = MenuAnchor(type: .custom)
        var onPress: (Bool) -> Void = { _ in }
        /// How far above the button the menu's edge sits.
        static let gap: CGFloat = 6

        override init(frame: CGRect) {
            super.init(frame: frame)
            isAccessibilityElement = true
            accessibilityTraits = .button
            anchor.showsMenuAsPrimaryAction = true
            anchor.isAccessibilityElement = false
            anchor.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak anchor] done in
                done(anchor?.rows() ?? [])
            }])
            addSubview(anchor)
            addAction(UIAction { [weak self] _ in self?.tapped() }, for: .primaryActionTriggered)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            anchor.frame = CGRect(x: bounds.minX, y: bounds.minY - Self.gap - 1, width: bounds.width, height: 1)
        }

        private func tapped() {
            guard !anchor.isOpen, Date().timeIntervalSince(anchor.closedAt) > 0.35 else { return }
            if #available(iOS 17.4, *) {
                anchor.performPrimaryAction()
            }
        }

        override var isHighlighted: Bool {
            didSet { if isHighlighted != oldValue { onPress(isHighlighted) } }
        }

        // Before iOS 17.4 a menu cannot be opened by code: the button
        // carries it itself, as before.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if #unavailable(iOS 17.4), anchor.superview != nil {
                anchor.removeFromSuperview()
                menu = anchor.menu
                showsMenuAsPrimaryAction = true
            }
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                             willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                             animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
            anchor.onOpen(true)
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                             willEndFor configuration: UIContextMenuConfiguration,
                                             animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
            anchor.onOpen(false)
        }
    }

    /// Where the menu hangs from: a hairline above the button, never touched.
    final class MenuAnchor: UIButton {
        var items: () -> [AttachMenuItem] = { [] }
        var onOpen: (Bool) -> Void = { _ in }
        private(set) var isOpen = false
        private(set) var closedAt = Date.distantPast

        func rows() -> [UIMenuElement] { Self.elements(items()) }

        /// `tint`: the symbols' colour, where it is not the menu's own.
        static func elements(_ items: [AttachMenuItem], tint: UIColor? = nil) -> [UIMenuElement] {
            var groups: [(title: String, rows: [UIMenuElement])] = [("", [])]
            for item in items {
                if item.startsGroup, !(groups.last?.rows.isEmpty ?? true) { groups.append(("", [])) }
                if let title = item.groupTitle { groups[groups.count - 1].title = title }
                groups[groups.count - 1].rows.append(element(item, tint: tint))
            }
            if groups.count == 1, groups[0].title.isEmpty { return groups[0].rows }
            return groups.map { UIMenu(title: $0.title, options: .displayInline, children: $0.rows) }
        }

        private static func element(_ item: AttachMenuItem, tint: UIColor?) -> UIMenuElement {
            let image = item.icon ?? item.image.flatMap { name in
                let symbol = UIImage(systemName: name)
                guard let tint, !item.destructive else { return symbol }
                return symbol?.withTintColor(tint, renderingMode: .alwaysOriginal)
            }
            if var children = item.children {
                if item.disabled { children = children.map { var c = $0; c.disabled = true; return c } }
                let menu = UIMenu(title: item.title, image: image,
                                  options: children.contains { $0.checked } ? .singleSelection : [],
                                  children: elements(children, tint: tint))
                menu.subtitle = item.subtitle
                return menu
            }
            var attributes: UIMenuElement.Attributes = item.disabled ? .disabled : []
            if item.destructive { attributes.insert(.destructive) }
            let action = UIAction(title: item.title, image: image,
                                  attributes: attributes,
                                  state: item.checked ? .on : .off) { _ in item.action() }
            action.subtitle = item.subtitle
            return action
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                             willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                             animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
            isOpen = true
            onOpen(true)
        }

        override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                             willEndFor configuration: UIContextMenuConfiguration,
                                             animator: (any UIContextMenuInteractionAnimating)?) {
            super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
            isOpen = false
            closedAt = Date()
            onOpen(false)
        }
    }
}
