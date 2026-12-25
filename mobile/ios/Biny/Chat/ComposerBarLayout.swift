import SwiftUI

/// The composer's bar. As a pill (Biny's own chat, at every length of the
/// draft): the leading button (+) on the left, the field, then the other
/// buttons on the right, bottoms aligned (Discord: Alex), so a longer
/// draft only makes the field taller. As a card (a conversation, always):
/// the field across the whole width, and under it the leading buttons
/// (+, the conversation's tools) on the left, the rest on the right. The
/// same views either way, so the field keeps its focus through a hold,
/// which turns the card into the pill, and the change animates as a move.
struct ComposerBarLayout: Layout {
    var card: Bool
    var spacing: CGFloat = 2
    /// Between the field and the buttons' row, as a card.
    var rowGap: CGFloat = 2

    /// Marks the button that sits on the left of the card's lower row.
    struct Leading: LayoutValueKey {
        static let defaultValue = false
    }

    /// Marks the leading button that, as a card, takes the room the row
    /// has left: the model, whose name wraps to a second line or ends in
    /// an ellipsis rather than leave the row. A line of its own between the
    /// field and the row read as a stray (X: @iamforu_, then the owner).
    struct Flexible: LayoutValueKey {
        static let defaultValue = false
    }

    /// Marks a leading button that gives up its words first when the
    /// `Flexible` one has too little room: reasoning effort, down to its
    /// glyph (a `ViewThatFits` that takes the narrowest proposal).
    struct Yields: LayoutValueKey {
        static let defaultValue = false
    }

    /// As a card: the row's buttons, each with the proposal it is placed
    /// with, and the row's height.
    private struct Row {
        var proposals: [ProposedViewSize]
        var widths: [CGFloat]
        var height: CGFloat
    }

    private func row(width: CGFloat, buttons: [LayoutSubview]) -> Row {
        var proposals = buttons.map { _ in ProposedViewSize.unspecified }
        var widths = buttons.map { $0.sizeThatFits(.unspecified).width }
        func used() -> CGFloat { widths.reduce(0) { $0 + $1 + ($1 > 0 ? spacing : 0) } }
        if let flex = buttons.firstIndex(where: { $0[Flexible.self] }), used() > width {
            for i in buttons.indices where buttons[i][Yields.self] {
                let narrow = ProposedViewSize(width: 0, height: nil)
                proposals[i] = narrow
                widths[i] = buttons[i].sizeThatFits(narrow).width
            }
            let others = used() - widths[flex] - (widths[flex] > 0 ? spacing : 0)
            let room = max(0, width - others - spacing)
            if widths[flex] > room {
                proposals[flex] = ProposedViewSize(width: room, height: nil)
                widths[flex] = min(room, buttons[flex].sizeThatFits(proposals[flex]).width)
            } else {
                proposals[flex] = .unspecified
            }
        }
        let height = buttons.indices.map { buttons[$0].sizeThatFits(proposals[$0]).height }.max() ?? 0
        return Row(proposals: proposals, widths: widths, height: height)
    }

    /// The field at its own height, or, where the page has less room than
    /// that, in what is left: its words scroll, and the buttons stay in the
    /// bar (iPhone Duo's outer screen, the keyboard up and a photo attached:
    /// send hung out of the card).
    private func fit(_ field: LayoutSubview, width: CGFloat, room: CGFloat?) -> (proposal: ProposedViewSize, height: CGFloat) {
        let own = ProposedViewSize(width: width, height: nil)
        let height = field.sizeThatFits(own).height
        guard let room, height > room + 0.5 else { return (own, height) }
        let less = ProposedViewSize(width: width, height: max(0, room))
        return (less, field.sizeThatFits(less).height)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let field = subviews.first else { return .zero }
        let buttons = subviews.dropFirst().map { $0.sizeThatFits(.unspecified) }
        let buttonsHeight = buttons.map(\.height).max() ?? 0
        let width = proposal.width ?? 320
        if card {
            let r = row(width: width, buttons: Array(subviews.dropFirst()))
            let under = buttons.isEmpty ? 0 : rowGap + r.height
            let fh = fit(field, width: width, room: proposal.height.map { $0 - under }).height
            return CGSize(width: width, height: fh + under)
        }
        // A slot with nothing in it (send, between sends) takes no spacing.
        let taken = buttons.reduce(0) { $0 + $1.width + ($1.width > 0 ? spacing : 0) }
        let fh = fit(field, width: max(0, width - taken), room: proposal.height).height
        return CGSize(width: width, height: max(fh, buttonsHeight))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let field = subviews.first else { return }
        let buttons = Array(subviews.dropFirst())
        if card {
            let r = row(width: bounds.width, buttons: buttons)
            let under = buttons.isEmpty ? 0 : rowGap + r.height
            field.place(at: bounds.origin, anchor: .topLeading,
                        proposal: fit(field, width: bounds.width, room: bounds.height - under).proposal)
            // The rest on the right, from send leftwards; the leading ones
            // (+, then a conversation's tools) left to right.
            var x = bounds.maxX
            for i in buttons.indices.reversed() where !buttons[i][Leading.self] {
                buttons[i].place(at: CGPoint(x: x, y: bounds.maxY), anchor: .bottomTrailing, proposal: r.proposals[i])
                x -= r.widths[i] + (r.widths[i] > 0 ? spacing : 0)
            }
            var left = bounds.minX
            for i in buttons.indices where buttons[i][Leading.self] {
                buttons[i].place(at: CGPoint(x: left, y: bounds.maxY), anchor: .bottomLeading, proposal: r.proposals[i])
                left += r.widths[i] + (r.widths[i] > 0 ? spacing : 0)
            }
            return
        }
        var x = bounds.maxX
        for b in buttons.reversed() where !b[Leading.self] {
            let size = b.sizeThatFits(.unspecified)
            b.place(at: CGPoint(x: x, y: bounds.maxY), anchor: .bottomTrailing, proposal: .unspecified)
            x -= size.width + (size.width > 0 ? spacing : 0)
        }
        var left = bounds.minX
        for b in buttons where b[Leading.self] {
            let size = b.sizeThatFits(.unspecified)
            b.place(at: CGPoint(x: left, y: bounds.maxY), anchor: .bottomLeading, proposal: .unspecified)
            left += size.width + (size.width > 0 ? spacing : 0)
        }
        let fieldWidth = max(0, x - left)
        let fh = fit(field, width: fieldWidth, room: bounds.height).height
        field.place(at: CGPoint(x: left, y: bounds.maxY - fh), anchor: .topLeading,
                    proposal: ProposedViewSize(width: fieldWidth, height: fh))
    }
}
