// The scrubber at the Agents list's right edge: hold its handle and a grid
// of time × project opens under the finger. Up and down picks a stretch of
// time, left picks a project; letting go lands the list there.

import SwiftUI

struct AgentScrubber: View {
    let grid: AgentScrubGrid
    /// The chat to land on, and the project to show (nil: every project).
    let pick: (_ tabID: String, _ row: AgentScrubGrid.Row, _ column: AgentScrubGrid.Column) -> Void

    @State private var active = false
    @State private var cell: Cell?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Cell: Equatable { var row: Int; var column: Int }

    private static let allWidth: CGFloat = 128
    private static let columnWidth: CGFloat = 30
    private static let gap: CGFloat = 4
    private static let pad: CGFloat = 6
    private static let headerHeight: CGFloat = 22
    private static let radius: CGFloat = 20
    /// Real Liquid Glass; before it, the thin material stands in.
    private static var glass: Bool { if #available(iOS 26.1, *) { true } else { false } }

    /// Project names over their columns; none when the times are the only
    /// column.
    private var head: CGFloat { grid.columns.count > 1 ? Self.headerHeight : 0 }

    var body: some View {
        GeometryReader { box in
            let layout = layout(in: box.size)
            ZStack(alignment: .topLeading) {
                if active {
                    panel(layout)
                        .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: .trailing)))
                    if let cell { bubble(cell, layout) }
                }
                handle(layout, box.size)
            }
            .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.2), value: active)
        }
        .sensoryFeedback(.selection, trigger: cell)
        #if DEBUG
        // BINY_DEV_HERDR_SCRUB=<row>,<column>: the panel open on that cell.
        .onAppear {
            let v = ProcessInfo.processInfo.environment["BINY_DEV_HERDR_SCRUB"]?.split(separator: ",").compactMap { Int($0) } ?? []
            guard v.count == 2, grid.rows.indices.contains(v[0]), grid.columns.indices.contains(v[1]) else { return }
            active = true
            cell = grid.nearestFilled(row: v[0], column: v[1]).map { Cell(row: $0, column: v[1]) }
        }
        #endif
    }

    private struct Layout {
        var frame: CGRect
        var rowHeight: CGFloat
    }

    private func layout(in size: CGSize) -> Layout {
        let projects = CGFloat(grid.columns.count - 1)
        let width = 2 * Self.pad + Self.allWidth + (projects > 0 ? Self.gap + projects * Self.columnWidth : 0)
        let rowHeight = min(30, max(18, (size.height - 80 - head) / CGFloat(max(grid.rows.count, 1))))
        let height = 2 * Self.pad + head + rowHeight * CGFloat(grid.rows.count)
        let y = max(8, (size.height - height) / 2)
        return Layout(frame: CGRect(x: size.width - width - 6, y: y, width: width, height: min(height, size.height - 16)), rowHeight: rowHeight)
    }

    private func handle(_ layout: Layout, _ size: CGSize) -> some View {
        Capsule()
            .fill(Theme.Text.secondary.opacity(active ? 0 : 0.45))
            .frame(width: 4, height: 40)
            .frame(width: 22, height: 72)
            .contentShape(Rectangle())
            .position(x: size.width - 11, y: size.height / 2)
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .named("agentScrub"))
                    .onChanged { g in
                        if !active { active = true }
                        cell = hit(g.location, layout)
                    }
                    .onEnded { g in
                        let at = hit(g.location, layout)
                        active = false
                        cell = nil
                        guard let at, let tab = grid.first[at.row][at.column] else { return }
                        pick(tab, grid.rows[at.row], grid.columns[at.column])
                    }
            )
            .accessibilityLabel("Jump by Time and Project")
    }

    /// The cell under the finger: the row by height, the column by how far
    /// left of the edge; an empty cell gives way to the nearest one filled.
    private func hit(_ p: CGPoint, _ layout: Layout) -> Cell? {
        let f = layout.frame
        let row = Int(((p.y - f.minY - Self.pad - head) / layout.rowHeight).rounded(.down))
        let beyond = f.maxX - Self.pad - Self.allWidth - Self.gap - p.x
        let column = beyond < 0 || grid.columns.count < 2 ? 0 : min(grid.columns.count - 1, 1 + Int((beyond / Self.columnWidth).rounded(.down)))
        guard let r = grid.nearestFilled(row: row, column: column) else { return nil }
        return Cell(row: r, column: column)
    }

    /// Columns right to left: the times at the edge (every project), then
    /// each project, the busiest nearest.
    private func x(ofColumn c: Int, _ f: CGRect) -> CGFloat {
        let times = f.maxX - Self.pad - Self.allWidth
        return c == 0 ? times : times - Self.gap - CGFloat(c) * Self.columnWidth
    }

    private func rowY(_ r: Int, _ layout: Layout) -> CGFloat {
        layout.frame.minY + Self.pad + head + CGFloat(r) * layout.rowHeight
    }

    /// Reads like a menu: a row per stretch of time with its count, the row
    /// under the finger lit across the panel, and a small heat square per
    /// project where that project had chats.
    private func panel(_ layout: Layout) -> some View {
        let f = layout.frame
        let peak = Double(max(grid.counts.flatMap { $0.dropFirst() }.max() ?? 0, 1))
        let square = min(layout.rowHeight - 12, Self.columnWidth - 14)
        return ZStack(alignment: .topLeading) {
            // Liquid Glass (a light material before iOS 26.1): the list
            // shows through it, so it floats over the page, not on a slab.
            Color.clear
                .frame(width: f.width, height: f.height)
                .floatingChrome(RoundedRectangle(cornerRadius: Self.radius, style: .continuous), interactive: false, clear: !Self.glass)
                .shadow(color: Theme.shade(0.08), radius: 12, y: 4)
                .offset(x: f.minX, y: f.minY)
            if let cell {
                RoundedRectangle(cornerRadius: min(Self.radius - Self.pad, layout.rowHeight / 2), style: .continuous)
                    .fill(Theme.Text.primary.opacity(0.07))
                    .frame(width: f.width - 2 * Self.pad, height: layout.rowHeight)
                    .offset(x: f.minX + Self.pad, y: rowY(cell.row, layout))
                    .animation(reduceMotion ? nil : .timingCurve(0.77, 0, 0.175, 1, duration: 0.09), value: cell)
            }
            ForEach(Array(grid.columns.enumerated()), id: \.element.id) { c, col in
                let x0 = x(ofColumn: c, f)
                let onColumn = cell?.column == c
                if head > 0 {
                    Text(c == 0 ? col.title : Self.short(col.title))
                        .font(.caption2.weight(onColumn ? .semibold : .regular))
                        .foregroundStyle(onColumn ? Theme.Text.primary : Theme.Text.secondary)
                        .lineLimit(1)
                        .frame(width: c == 0 ? Self.allWidth - 20 : Self.columnWidth, height: head, alignment: c == 0 ? .leading : .center)
                        .offset(x: c == 0 ? x0 + 10 : x0, y: f.minY + Self.pad)
                }
                ForEach(Array(grid.rows.enumerated()), id: \.element.id) { r, row in
                    let n = grid.counts[r][c]
                    let y0 = rowY(r, layout)
                    if c == 0 {
                        HStack(spacing: 8) {
                            Text(row.title)
                                .font(.footnote.weight(cell?.row == r && onColumn ? .semibold : .regular))
                                .foregroundStyle(n == 0 ? Theme.Text.secondary : Theme.Text.primary)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            if n > 0 {
                                Text("\(n)")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(Theme.Text.secondary)
                            }
                        }
                        .padding(.horizontal, 10)
                        .frame(width: Self.allWidth, height: layout.rowHeight)
                        .offset(x: x0, y: y0)
                    } else {
                        ZStack {
                            if n == 0 {
                                Circle().fill(Theme.Text.secondary.opacity(0.3)).frame(width: 3, height: 3)
                            } else {
                                RoundedRectangle(cornerRadius: square * 0.3, style: .continuous)
                                    .fill(Theme.accent.opacity(0.22 + 0.6 * Double(n) / peak))
                                    .overlay {
                                        if cell == Cell(row: r, column: c) {
                                            RoundedRectangle(cornerRadius: square * 0.3, style: .continuous).strokeBorder(Theme.Text.primary, lineWidth: 1.5)
                                        }
                                    }
                                    .frame(width: square, height: square)
                            }
                        }
                        .frame(width: Self.columnWidth, height: layout.rowHeight)
                        .offset(x: x0, y: y0)
                    }
                }
            }
        }
        .allowsHitTesting(false)
    }

    /// A project's name in a column 30pt wide: two characters of Chinese or
    /// Japanese, three letters otherwise, the first in capitals.
    static func short(_ name: String) -> String {
        let wide = name.unicodeScalars.contains { $0.properties.isIdeographic || (0x3040...0x30FF).contains($0.value) }
        let s = String(name.prefix(wide ? 2 : 3))
        return wide ? s : s.prefix(1).uppercased() + s.dropFirst()
    }

    /// On a project, the bubble left of the panel names it in full (its
    /// header holds a short name); on the times the row says it all.
    @ViewBuilder
    private func bubble(_ cell: Cell, _ layout: Layout) -> some View {
        if cell.column > 0 {
            let f = layout.frame
            let col = grid.columns[cell.column]
            let n = grid.counts[cell.row][cell.column]
            let y = rowY(cell.row, layout) + layout.rowHeight / 2
            Text("\(col.title) · \(n) chats")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .floatingChrome(Capsule(), interactive: false, clear: !Self.glass)
                .shadow(color: Theme.shade(0.08), radius: 8, y: 3)
                .fixedSize()
                .frame(width: max(f.minX - 10, 0), alignment: .trailing)
                .position(x: max(f.minX - 10, 0) / 2 + 2, y: y)
                .allowsHitTesting(false)
                .animation(reduceMotion ? nil : .timingCurve(0.77, 0, 0.175, 1, duration: 0.12), value: cell)
        }
    }
}
