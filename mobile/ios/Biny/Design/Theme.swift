// Design tokens: Magpie's look, token for token (magpie
// internal/gui/assets/app.css), as the desktop app draws it — white
// canvas, a pale grey for what sits behind, hairlines in place of
// shadows, graphite text and a graphite accent with no hue. Type and
// spacing stay system so Dynamic Type still applies.

import SwiftUI
import UIKit

enum Theme {
    /// Magpie's `--accent` as Biny draws it: graphite, a soft silver in dark.
    static let accent = Color("AccentColor")

    /// Raw Magpie tokens. Prefer the semantic groups below at call sites.
    enum Palette {
        static let background = dyn(0xffffff, 0x1a1a1e) // the canvas; --bg in dark
        static let foreground = dyn(0x1c1c21, 0xededf1) // --fg
        static let foreground2 = dyn(0x4b4b53, 0xb9b9c1) // --fg-2
        static let card = dyn(0xffffff, 0x232327) // --card
        static let popover = dyn(0xffffff, 0x26262b) // --pop-bg
        static let primary = dyn(0x45474e, 0xc6c8ce) // --accent
        static let primaryForeground = dyn(0xffffff, 0x17181b) // --accent-fg
        static let secondary = dyn(0xf1f1f4, 0x2d2d33) // --pill
        static let muted = dyn(0xf1f1f4, 0x2d2d33) // --pill
        static let pillHover = dyn(0xe9e9ee, 0x36363d) // --pill-hover
        static let mutedForeground = dyn(0x85858d, 0x8b8b94) // --muted
        static let control = dyn(0x63636b, 0xa1a1aa) // --ctl-fg
        static let border = dyn(0xe3e3e8, 0x333339) // --line
        static let line2 = dyn(0xececf0, 0x2c2c32) // --line-2
        static let input = dyn(0xe3e3e8, 0x333339)
        static let selection = dyn(0xececef, 0x2f3035) // --sel
        static let destructive = dyn(0xd64545, 0xf28b82) // --red
        static let chatUser = dyn(0xf1f1f4, 0x2d2d33) // the reader's turn: --pill
        static let chatUserForeground = dyn(0x1c1c21, 0xededf1)
    }

    enum Bubble {
        static let user = Palette.chatUser
        static let userText = Palette.chatUserForeground
    }

    enum Text {
        static let primary = Palette.foreground
        static let secondary = Palette.mutedForeground
        static let tertiary = Palette.mutedForeground.opacity(0.7)
        static let destructive = Palette.destructive
    }

    enum Surface {
        static let background = Palette.background
        /// Grouped lists (settings, pickers): Magpie's window grey, white
        /// cells on it.
        static let grouped = dyn(0xf4f4f6, 0x1a1a1e) // --bg
        static let cell = Palette.card
        /// A card on the white page (the Projects list's groups): the
        /// window grey, a step back from the canvas.
        static let card = dyn(0xf4f4f6, 0x232327)
        static let composer = Palette.muted
        /// A quiet fill for chips, tool rows and placeholders: --pill.
        static let code = Palette.muted
        /// A code block: --card-2 inside a --line-2 hairline.
        static let codeBlock = dyn(0xf9f9fb, 0x1f1f23)
        static let codeEdge = Palette.line2
        /// An inline `code` span: a wash of the text colour, so it shows on
        /// the white thread and on the grey personal page alike.
        static let inlineCode = dynA(0x1c1c21, 0.07, 0xffffff, 0.1)
        static let separator = Palette.border
    }

    /// What a mark says about work: waiting on the reader, done, failed.
    /// The desktop's quiet tones (hdsOrange500, hdsEmerald500, hdsRed500),
    /// a step deeper in light so a small number still reads. Never the
    /// system's orange, green and red: side by side in a list they shout.
    enum Status {
        static let waiting = dyn(0xae7d53, 0xcba887)
        static let done = dyn(0x5b8a74, 0x7ba791)
        static let failed = dyn(0xa9605a, 0xc98a84)
        /// A merged pull request: done with, a lavender that steps back.
        static let merged = dyn(0x786ba3, 0x9e94c2)
    }

    /// Swipe actions: Magpie has no rainbow, so what isn't a warning is
    /// graphite. Each is dark enough for the action's white label.
    enum Swipe {
        static let neutral = dyn(0x63636b, 0x4a4a52) // later, move, read, restore
        static let quiet = dyn(0x85858d, 0x3f3f46) // archive
        static let pin = dyn(0xc9923a, 0x9c7535) // pin, favorite
        static let done = dyn(0x4f9a6b, 0x3f7d57) // handled, accept
        static let destructive = dyn(0xd64545, 0xb44a45)
    }

    /// No shadow in the light look: a hairline sets an edge. Dark keeps a
    /// shadow where a floating thing needs lifting off what's under it.
    static func shade(_ darkAlpha: Double) -> Color {
        dynA(0x000000, 0, 0x000000, darkAlpha)
    }

    /// The personal-agent look (home, chat, routines, memory): the white
    /// canvas, solid cards on it with a hairline edge, the reader's turn in
    /// the pill grey, ink as the only accent. No glass, no shadow.
    enum Personal {
        static let page = dyn(0xffffff, 0x1a1a1e) // the canvas, as the chat pane on desktop
        static let ink = dyn(0x1c1c21, 0xededf1) // --fg
        /// Secondary text on a card.
        static let muted = dyn(0x4b4b53, 0xb9b9c1) // --fg-2
        /// Secondary text straight on the page.
        static let mutedOnPage = dyn(0x4b4b53, 0xb9b9c1)
        /// The flat disc the mascot sits in.
        static let mascotDisc = dyn(0xe9e9ee, 0x2d2d33)
        /// A card, and the reader's own bubble (a pill a step down).
        static let glass = dyn(0xffffff, 0x232327) // --card
        static let glassLight = dyn(0xf1f1f4, 0x2d2d33) // --pill: the user's turn
        static let glassEdge = dyn(0xe3e3e8, 0x333339) // --line
        static let shadow = Color.clear
        static let shadowNear = Color.clear
        /// A well inside a card (numbers, short lists), and the raised chip
        /// / selected segment.
        static let well = dyn(0xf4f4f6, 0x1f1f23)
        static let chip = dyn(0xffffff, 0x36363d)
        static let chipEdge = dyn(0xe3e3e8, 0x3c3c44)
        static let hairline = dyn(0xe3e3e8, 0x333339) // --line
        /// Biny's card on top of the chat list: white, its hairline edge.
        static let entryCard = dyn(0xffffff, 0x232327)
        static let entryEdge = dyn(0xe3e3e8, 0x333339)
        static let entryShadowNear = Color.clear
        static let entryShadow = Color.clear
        /// The primary button: a graphite capsule (--accent).
        static let primary = dyn(0x45474e, 0xc6c8ce)
        static let onPrimary = dyn(0xffffff, 0x17181b)

        /// What a tile is about: hues taken down a step, quiet beside the
        /// graphite.
        static let blue = dyn(0x5b7fbf, 0x6f8fcc)
        static let amber = dyn(0xc9923a, 0xc99a4c)
        static let violet = dyn(0x7e72c4, 0x8f84cf)
        static let graphite = dyn(0x45474e, 0x5a5c63)
        static let coral = dyn(0xc8705a, 0xcf7f6a)
        static let teal = dyn(0x4e9a8c, 0x5ea597)
        static let navy = dyn(0x3a4f80, 0x51679a)
        static let red = dyn(0xc9574f, 0xd9685f)
        /// Something went wrong, said quietly: not an alarm.
        static let rust = Status.failed
        /// Waiting on the user.
        static let ochre = Status.waiting
    }

    /// The laptop deck under a folded phone's picture: a pale grey base,
    /// white keys standing a hair off it; graphite keys on near-black in
    /// dark. The deck picks its own look (◐ on its strip), so these follow
    /// the deck's colour scheme, not the app's.
    enum Deck {
        static let base = dyn(0xe8e8ed, 0x161619)
        static let key = dyn(0xffffff, 0x2d2d33)
        static let keyEdge = dyn(0xcfcfd6, 0x0b0b0d)
        static let keyDown = dyn(0xc9c9d0, 0x4a4a52)
        static let legend = dyn(0x1c1c21, 0xededf1)
        static let onLocked = dyn(0xffffff, 0x17181b)
        /// The strip's and the dock's round buttons, a step off the base.
        static let control = dyn(0xffffff, 0x26262b)
        static let controlFg = dyn(0x45474e, 0xc6c8ce)
        /// The trackpad standing in for the keys.
        static let pad = dyn(0xf4f4f7, 0x1f1f23)
        static let padEdge = dyn(0xd9d9df, 0x2c2c32)
        static let hint = dyn(0x85858d, 0x8b8b94)
        /// The mic, the one filled button: graphite, as Biny's primary.
        static let mic = dyn(0x45474e, 0xc6c8ce)
        static let onMic = dyn(0xffffff, 0x17181b)
    }

    enum Radius {
        static let bubble: CGFloat = 20
        static let composer: CGFloat = 22
        static let code: CGFloat = 12
        static let chip: CGFloat = 14
    }

    enum Spacing {
        static let gutter: CGFloat = 16
        static let messageGap: CGFloat = 18
        /// The widest a conversation runs: on an iPad's full width a
        /// line of text would cross the whole screen.
        static let readable: CGFloat = 780
    }

    /// A colour that resolves per trait collection, like a CSS custom property
    /// that flips under `.dark`.
    static func dyn(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
        })
    }

    /// `dyn` with an alpha per appearance, for glass and hairlines.
    static func dynA(_ light: UInt32, _ lightAlpha: CGFloat, _ dark: UInt32, _ darkAlpha: CGFloat) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark).withAlphaComponent(darkAlpha)
                : UIColor(hex: light).withAlphaComponent(lightAlpha)
        })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xff) / 255,
            green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255,
            alpha: 1
        )
    }
}

extension Font {
    /// Message body: the system text style so Dynamic Type applies.
    static let message = Font.body
    static let code = Font.system(.callout, design: .monospaced)
}

extension View {
    /// A reading column: at most `Theme.Spacing.readable` wide, centred.
    /// Narrower than that (every iPhone) it changes nothing.
    func readableColumn() -> some View {
        frame(maxWidth: Theme.Spacing.readable).frame(maxWidth: .infinity)
    }
}
