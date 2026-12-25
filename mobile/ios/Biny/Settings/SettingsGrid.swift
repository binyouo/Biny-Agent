// The settings grid on the phone: every gap a Settings page is laid out by.
// The desktop's is desktop-native/internal/app/settings_grid.go; Android's
// is design/SettingsGrid.kt, the same names with the same values.
//
// The pages are system Lists (inset grouped), so the system already lays
// out the grid that matters most and keeps it the same on every page:
//
//   ┌ screen ───────────────────────────────────────┐
//   │← pageMarginX →┌ card (cardRadius) ─────┐←    →│
//   │               │← cardPadX title  ctl →│      │
//   │               ├─ rule, from the text ──┤      │
//   │               │ row: rowMinHeight      │      │
//   │               └────────────────────────┘      │
//   │                 ↕ sectionGap                  │
//
// Those numbers are the system's and stay the system's (they follow
// Dynamic Type, the readable width on an iPad, and the OS release): they
// are written here so the pieces Biny draws itself inside a row, and
// Android's hand-drawn lists, line up with them. Everything below them is
// Biny's own and is used by name, never as a number.

import SwiftUI

enum SettingsGrid {
    // The system's, as measured on iOS 26 (iPhone, compact width).
    /// The screen's edge → a card's edge.
    static let pageMarginX: CGFloat = 16
    /// A card's edge → its rows' text and controls.
    static let cardPadX: CGFloat = 16
    /// A card's corners.
    static let cardRadius: CGFloat = 26
    /// A row's least height.
    static let rowMinHeight: CGFloat = 52

    // Biny's, inside a row.
    /// A row's pieces side by side: an icon → its title, a title → its
    /// check (HStack spacing).
    static let rowGapX: CGFloat = 12
    /// The least room between a row's title and what trails it.
    static let trailingMinX: CGFloat = 8
    /// A spinner → its label.
    static let inlineGapX: CGFloat = 8
    /// A row's leading icon column, so titles after icons line up.
    static let iconWidth: CGFloat = 24
    /// A row's title → the line under it (a subtitle, a status).
    static let subtitleGapY: CGFloat = 3
    /// A row's title → a preview of what it picks (a font's sample line).
    static let sampleGapY: CGFloat = 5
    /// A row's title → a progress bar or field under it.
    static let stackGapY: CGFloat = 8
    /// A footer's lines.
    static let footerGapY: CGFloat = 4

    // A plain list (the connection log), edge to edge.
    /// A plain list row's top and bottom.
    static let plainRowPadY: CGFloat = 6
    /// A plain list row's pieces side by side.
    static let plainRowGapX: CGFloat = 6
    /// A plain list row's lines.
    static let plainRowGapY: CGFloat = 2

    // Pieces inside controls.
    /// A tag's sides and top (the connection log's category).
    static let tagPadX: CGFloat = 5
    static let tagPadY: CGFloat = 1
    static let tagRadius: CGFloat = 4

    /// A colour scheme's swatch.
    enum Swatch {
        static let width: CGFloat = 66
        static let height: CGFloat = 38
        static let padX: CGFloat = 8
        static let radius: CGFloat = 8
        static let lineGapY: CGFloat = 5
        static let dot: CGFloat = 6
        static let dotGapX: CGFloat = 3
    }
}
