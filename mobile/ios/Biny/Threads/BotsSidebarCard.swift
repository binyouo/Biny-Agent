// Biny, Bots and Rooms on top of the chat list, the layout tabs, and the
// bottom search fade.

import SwiftUI

/// Biny, Bots and Rooms on top of the chat list. They sit on the page as
/// the chats under them do: the same left and right edges, the same title
/// size and section headers, nothing drawn behind them. On a card of their
/// own (a fill, an edge, big corners, pills and tiles inside) they looked
/// stuck onto the page (yetone, "狗皮膏药似的").
enum TopHubStyle {
    /// How far a picked or pressed row's highlight reaches past its content.
    static let highlightOutset: CGFloat = 8
    static let highlightRadius: CGFloat = 10
    /// The leading column: a bot's face or a room's #.
    static let iconColumn: CGFloat = 26

    /// The same mark a picked chat has.
    static func highlight(_ opacity: Double) -> some View { TopHubHighlight(opacity: opacity) }

    /// Among Projects' and GTD's cards a row is cut off at its section's
    /// edge, so there the section is made wider by the outset. Before iOS 26
    /// it can't be, and the highlight stops at the row's edge.
    static var sectionsWiden: Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }
}

private struct TopHubHighlight: View {
    let opacity: Double
    @Environment(\.topHubHighlightOutset) private var outset

    var body: some View {
        RoundedRectangle(cornerRadius: TopHubStyle.highlightRadius, style: .continuous)
            .fill(OrientationLock.isDuo ? Theme.Surface.composer : Theme.Palette.pillHover)
            .opacity(opacity)
            .padding(.horizontal, -outset)
    }
}

private struct TopHubHighlightOutsetKey: EnvironmentKey {
    static let defaultValue = TopHubStyle.highlightOutset
}

extension EnvironmentValues {
    var topHubHighlightOutset: CGFloat {
        get { self[TopHubHighlightOutsetKey.self] }
        set { self[TopHubHighlightOutsetKey.self] = newValue }
    }
}

extension View {
    /// The hub's section among cards: its rows reach past the cards by the
    /// highlight's outset, and hubPiece puts their content back in line.
    @ViewBuilder
    func topHubSection(trailingSafe: CGFloat) -> some View {
        if #available(iOS 26.0, *) {
            listSectionMargins(.leading, Theme.Spacing.gutter - TopHubStyle.highlightOutset)
                .listSectionMargins(.trailing, Theme.Spacing.gutter + trailingSafe - TopHubStyle.highlightOutset)
        } else {
            self
        }
    }
}

/// Clean underline tab strip for Recents | Projects | GTD beside a page
/// (iPad, Duo), matching `SideSwitch`'s calm typographic language instead
/// of a heavy capsule segmented control. Supports tap and interactive
/// horizontal drag across all tabs.
struct LayoutTabBar: View {
    @Binding var selection: ThreadsLayout

    @State private var dragX: CGFloat? = nil
    @State private var hoveredIndex: Int? = nil

    private static let barSize = CGSize(width: 24, height: 2.5)
    private var items: [ThreadsLayout] { ThreadsLayout.allCases }
    private var activeIndex: Int { items.firstIndex(of: selection) ?? 0 }

    var body: some View {
        let tabs = items
        let count = max(1, tabs.count)
        let currentIdx = activeIndex
        GeometryReader { geo in
            let segW = max(1, geo.size.width) / CGFloat(count)
            let maxX = max(0, geo.size.width - segW)
            let restingX = CGFloat(currentIdx) * segW
            let barX = min(max(dragX ?? restingX, 0), maxX)
            let highlightedIdx = hoveredIndex ?? currentIdx

            ZStack(alignment: .bottomLeading) {
                HStack(spacing: 0) {
                    ForEach(Array(tabs.enumerated()), id: \.element) { idx, tab in
                        let selected = tab == selection
                        let highlighted = idx == highlightedIdx
                        Button {
                            guard !selected else { return }
                            selection = tab
                        } label: {
                            Text(tab.label)
                                .font(.subheadline.weight(highlighted ? .semibold : .regular))
                                .foregroundStyle(highlighted ? Theme.Text.primary : Theme.Text.secondary)
                                .lineLimit(1)
                                .animation(.easeOut(duration: 0.15), value: highlighted)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .padding(.bottom, 6)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(tab.label))
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }

                Capsule()
                    .fill(Theme.Text.primary)
                    .frame(width: Self.barSize.width, height: Self.barSize.height)
                    .offset(x: barX + (segW - Self.barSize.width) / 2, y: -1)
                    .animation(dragX == nil ? Motion.snappy : nil, value: currentIdx)
                    .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            .simultaneousGesture(
                DragGesture(minimumDistance: 8, coordinateSpace: .local)
                    .onChanged { value in
                        let clampedX = min(max(value.location.x - segW / 2, 0), maxX)
                        dragX = clampedX
                        let idx = min(max(Int(value.location.x / segW), 0), count - 1)
                        if hoveredIndex != idx {
                            hoveredIndex = idx
                            Haptics.selection()
                        }
                    }
                    .onEnded { value in
                        let idx = min(max(Int(value.location.x / segW), 0), count - 1)
                        let target = tabs[idx]
                        withAnimation(Motion.snappy) {
                            dragX = nil
                            hoveredIndex = nil
                        }
                        if target != selection {
                            selection = target
                        }
                    }
            )
        }
        .frame(height: 36)
        .accessibilityElement(children: .contain)
    }
}

/// The Bots or Rooms header: set as the list's own "Chats" header, with a
/// count, the fold's chevron, and its action as a bare word or glyph.
struct BotsSidebarHeader: View {
    let title: String
    /// Bots or rooms in this group, shown quietly beside the title.
    let count: Int
    /// Draws a subtle warm indicator when pending proposals need attention.
    var badgeDot = false
    /// nil: nothing to fold (a header on its own).
    let open: Bool?
    let toggle: () -> Void
    var newRoom: (() -> Void)? = nil
    var manage: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 6) {
            Button(action: toggle) {
                HStack(spacing: 5) {
                    Text(title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Text.tertiary)
                        .lineLimit(1)
                    if count > 0 {
                        Text(count, format: .number)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(Theme.Text.tertiary)
                    }
                    if badgeDot {
                        Circle()
                            .fill(Theme.Personal.ochre)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    if let open {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9.5, weight: .bold))
                            .foregroundStyle(Theme.Text.tertiary)
                            .rotationEffect(.degrees(open ? 90 : 0))
                            .frame(width: 12)
                    }
                    Spacer(minLength: 4)
                }
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressableRow)
            .allowsHitTesting(open != nil)
            .accessibilityLabel(Text(title))
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(open == true ? Text("Expanded") : open == false ? Text("Collapsed") : Text(verbatim: ""))

            if let newRoom {
                Button(action: newRoom) {
                    Image(systemName: "plus")
                        .font(.system(size: 15, weight: .medium))
                        .frame(width: 44, height: 28, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(HubActionStyle())
                .accessibilityLabel("New Room")
            }
            if let manage {
                Button(action: manage) {
                    Text("Manage")
                        .font(.footnote)
                        .frame(minWidth: 44, minHeight: 28, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(HubActionStyle())
            }
        }
        .padding(.top, 8)
        .padding(.bottom, open == true ? 2 : 0)
    }
}

/// A header's action (`+`, Manage): the word or glyph alone.
private struct HubActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(configuration.isPressed ? Theme.Text.primary : Theme.Text.secondary)
            .animation(.easeOut(duration: configuration.isPressed ? 0.06 : 0.16), value: configuration.isPressed)
    }
}

/// A bot or a room: one line, sized as a chat's.
struct BotsSidebarCardRow<Label: View>: View {
    var picked = false
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) { label() }
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(BotsSidebarRowStyle(picked: picked))
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}

private struct BotsSidebarRowStyle: ButtonStyle {
    let picked: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background { TopHubStyle.highlight(picked ? 1 : configuration.isPressed ? 0.65 : 0) }
            .animation(.easeOut(duration: configuration.isPressed ? 0.06 : 0.18), value: configuration.isPressed)
    }
}

/// A room's #, in the column the bots' faces stand in.
struct RoomHashBadge: View {
    var body: some View {
        Image(systemName: "number")
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(Theme.Text.tertiary)
            .frame(width: TopHubStyle.iconColumn, height: TopHubStyle.iconColumn)
            .accessibilityHidden(true)
    }
}

/// "main", quiet beside the name.
struct BotsSidebarTag: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(Theme.Text.tertiary)
    }
}

/// Quiet teal pulse for an active bot, room, or working chat — unmistakably
/// alive, never mistaken for a stray grey punctuation dot.
struct BotActivityDot: View {
    var body: some View {
        BreathingDot(color: Theme.Personal.teal, size: 6.5, breathing: true)
    }
}

/// A room's members, the first three faces side by side, then +n.
struct BotsSidebarFaces: View {
    let members: [BotRoomMember]

    var body: some View {
        let shown = members.prefix(3)
        HStack(spacing: 4) {
            ForEach(shown) { m in
                BotAvatarCircle(avatar: m.avatar, fallback: m.slug, colorHex: m.color, size: 18)
            }
            if members.count > shown.count {
                Text(verbatim: "+\(members.count - shown.count)")
                    .font(.caption2.weight(.medium).monospacedDigit())
                    .foregroundStyle(Theme.Text.tertiary)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Smooth eased fade placed behind the floating bottom search capsule so
/// scrolling thread rows dissolve completely above the search bar instead
/// of ghosting behind the translucent search glass.
struct ListSearchBottomFade: View {
    let color: Color

    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(
                stops: [
                    .init(color: color.opacity(0), location: 0),
                    .init(color: color.opacity(0.38), location: 0.35),
                    .init(color: color.opacity(0.82), location: 0.72),
                    .init(color: color, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 28)
            color
        }
        .padding(.top, -20)
        .padding(.bottom, -60)
        .ignoresSafeArea(edges: [.bottom, .horizontal])
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
