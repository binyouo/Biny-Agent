// The chip strip above the Browser and Terminal tabs: one chip per tab or
// session on the Mac, the active one filled, a "+" at the end. Flat, the
// desktop sidebar's strip at phone size.

import SwiftUI

struct StripTab: Identifiable, Equatable {
    let id: String
    let title: String
    let symbol: String
    /// Marked with the agent glyph: the agent is driving this one.
    var agent = false
    var busy = false
}

struct WorkspaceTabStrip: View {
    let tabs: [StripTab]
    let activeId: String
    let onSelect: (String) -> Void
    let onClose: (String) -> Void
    let onAdd: () -> Void

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(tabs) { t in
                        chip(t, active: t.id == activeId)
                            .id(t.id)
                    }
                    Button {
                        Haptics.selection()
                        onAdd()
                    } label: {
                        Image(systemName: "plus")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.Text.secondary)
                            .frame(width: 30, height: 30)
                            .background(Theme.Surface.composer, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("New")
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.vertical, 8)
            }
            .background(Theme.Surface.background)
            .onChange(of: activeId, initial: true) { _, id in
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            }
        }
    }

    private func chip(_ t: StripTab, active: Bool) -> some View {
        HStack(spacing: 6) {
            if t.busy {
                ProgressView().controlSize(.mini)
            } else {
                Image(systemName: t.agent ? "cpu" : t.symbol)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(t.agent ? Theme.accent : (active ? Theme.Text.primary : Theme.Text.secondary))
            }
            Text(t.title)
                .font(.footnote.weight(active ? .medium : .regular))
                .foregroundStyle(active ? Theme.Text.primary : Theme.Text.secondary)
                .lineLimit(1)
                .frame(maxWidth: 140)
            if active {
                Button {
                    Haptics.impact(.light)
                    onClose(t.id)
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.Text.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close \(t.title)")
            }
        }
        .padding(.leading, 10)
        .padding(.trailing, active ? 4 : 10)
        .frame(height: 30)
        .background(active ? Theme.Surface.composer : Color.clear, in: Capsule())
        .overlay {
            if !active { Capsule().stroke(Theme.Surface.separator, lineWidth: 1) }
        }
        .contentShape(Capsule())
        .onTapGesture {
            guard !active else { return }
            Haptics.selection()
            onSelect(t.id)
        }
    }
}
