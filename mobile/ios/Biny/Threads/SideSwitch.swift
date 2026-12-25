// A phone's chat list and herdr's list are laid out as the desktop's
// sidebar (Discord: Alex): the computer's name on top, then one switch for
// Biny, herdr and the computer's screen (the desktop's SidebarSideToggle,
// hds_toggle.go), the list, and along the foot Settings and the layout on
// the left, a new chat on the right.

import SwiftUI

enum SidebarSide: Hashable {
    case biny, herdr, screen
}

extension EnvironmentValues {
    /// Set over herdr's list on a phone: picks the other side of the
    /// switch (the chats, or the computer's screen).
    @Entry var sidebarSidePick: ((SidebarSide) -> Void)? = nil
    /// …and opens Settings, and pairs one more computer, as the chats' foot
    /// and title do: herdr's list keeps them where the chats have them.
    @Entry var sidebarSettings: SidebarAction? = nil
    @Entry var sidebarAddMac: SidebarAction? = nil
}

/// An action handed down the environment that counts as the same one each
/// time it is set: a bare closure there is never equal to the last, so
/// every pass of the environment (three a tab switch) ran herdr's whole
/// list again (PM-393). What it does only sets state that outlives it.
struct SidebarAction: Equatable {
    let run: () -> Void
    init(_ run: @escaping () -> Void) { self.run = run }
    func callAsFunction() { run() }
    static func == (_: SidebarAction, _: SidebarAction) -> Bool { true }
}

/// A phone's search field over the list, shown by pulling the list down
/// past its top (the chats' and herdr's alike).
struct SidebarSearchField: View {
    @Binding var query: String
    var focused: FocusState<Bool>.Binding
    var identifier: String
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search", text: $query)
                    .focused(focused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .onSubmit { focused.wrappedValue = false }
                    .accessibilityIdentifier(identifier)
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear Search")
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(Color(.tertiarySystemFill), in: Capsule())
            .contentShape(Capsule())
            .onTapGesture { focused.wrappedValue = true }
            if focused.wrappedValue || !query.isEmpty {
                Button("Cancel", action: cancel)
                    .transition(.opacity)
            }
        }
        .animation(Motion.snappy, value: focused.wrappedValue)
    }
}

/// The gear at the foot of a phone's list, on the left.
struct SidebarSettingsButton: View {
    let settings: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            settings()
        } label: {
            Image(systemName: "gearshape").desktopUpdateDot()
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Settings")
        .accessibilityIdentifier("threadsSettings")
    }
}

/// Biny | herdr | Remote Desktop as a phone's top tabs: the names alone on
/// the band, the picked one in the label colour and heavier, a short bar
/// under it that slides to the next. No track and no thumb: a capsule
/// switch here read as a desktop toolbar, and over the chats' Recents |
/// Projects | GTD as two of the same control stacked (Discord: yetone,
/// "看起来很不像是一个手机端该有的东西", "这块还是丑死了"). The icons the
/// desktop's switch carries (hds_toggle.go) come back only where no name
/// fits. The side shown stays picked; picking another hands it to `pick`,
/// which goes there. A finger can drag along the row, the bar following it
/// 1:1, with live Biny↔herdr progress for the list's slide.
struct SideSwitch: View {
    let side: SidebarSide
    /// herdr is set up on the computer.
    var herdr = true
    /// Biny's side: off when the computer is set to Use herdr only.
    var biny = true
    /// The computer has a screen to show (AppModel.hasScreen).
    var desktop = true
    /// Live drag progress between Biny (0) and herdr (1) while dragging; nil when idle.
    var onDragProgress: ((CGFloat?) -> Void)? = nil
    let pick: (SidebarSide) -> Void

    @State private var dragX: CGFloat? = nil
    @State private var hoveredIndex: Int? = nil
    @Environment(\.dynamicTypeSize) private var typeSize

    /// What each tab says: its full name, a short one, or only its icon.
    /// All tabs say the same kind, so one never reads cut off beside
    /// another that doesn't (Discord: yetone, "远程桌面" clipped in an open
    /// Duo's narrow list, "也太丑了").
    enum Labels: String { case full, short, icons }

    /// Space a tab needs around its words: a margin each side.
    static let segmentChrome: CGFloat = 2 * 8

    /// The bar under the picked tab.
    private static let barSize = CGSize(width: 18, height: 3)

    /// The longest kind of name that fits every tab whole at `width`,
    /// measured in `font` (the picked tab's weight, the wider one).
    static func labels(segmentWidth width: CGFloat, full: [String], short: [String], font: UIFont) -> Labels {
        func fits(_ titles: [String]) -> Bool {
            titles.allSatisfy { ceil(($0 as NSString).size(withAttributes: [.font: font]).width) + segmentChrome <= width }
        }
        if fits(full) { return .full }
        if fits(short) { return .short }
        return .icons
    }

    static func labelFont(_ typeSize: DynamicTypeSize) -> UIFont {
        let base = UIFont.preferredFont(forTextStyle: .subheadline,
                                        compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize)))
        return .systemFont(ofSize: base.pointSize, weight: .semibold)
    }

    private var sides: [SidebarSide] {
        (biny || side == .biny ? [.biny] : []) + (herdr || side == .herdr ? [.herdr] : []) + (desktop ? [.screen] : [])
    }

    private var activeIndex: Int {
        sides.firstIndex(of: side) ?? 0
    }

    var body: some View {
        let items = sides
        let count = max(1, items.count)
        let currentIdx = activeIndex
        GeometryReader { geo in
            let segW = max(1, geo.size.width) / CGFloat(count)
            let maxX = geo.size.width - segW
            let restingX = CGFloat(currentIdx) * segW
            let barX = min(max(dragX ?? restingX, 0), maxX)
            let highlightedIdx = hoveredIndex ?? currentIdx
            let labels = Self.labels(segmentWidth: segW, full: items.map(title), short: items.map(shortTitle), font: Self.labelFont(typeSize))

            ZStack(alignment: .bottomLeading) {
                HStack(spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element) { idx, s in
                        segment(s, labels: labels, highlighted: idx == highlightedIdx, selected: s == side)
                    }
                }

                Capsule()
                    .fill(.primary)
                    .frame(width: Self.barSize.width, height: Self.barSize.height)
                    .offset(x: barX + (segW - Self.barSize.width) / 2)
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
                        if items.first == .biny, items.contains(.herdr), segW > 0 {
                            onDragProgress?(min(max(clampedX / segW, 0), 1))
                        }
                    }
                    .onEnded { value in
                        let idx = min(max(Int(value.location.x / segW), 0), count - 1)
                        let target = items[idx]
                        withAnimation(Motion.snappy) {
                            dragX = nil
                            hoveredIndex = nil
                        }
                        onDragProgress?(nil)
                        if target != side {
                            pick(target)
                        }
                    }
            )
        }
        .frame(height: 36)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sidebarSideSwitch")
    }

    private func segment(_ s: SidebarSide, labels: Labels, highlighted: Bool, selected: Bool) -> some View {
        Button {
            guard !selected else { return }
            Haptics.selection()
            pick(s)
        } label: {
            Group {
                switch labels {
                case .full: Text(title(s)).lineLimit(1)
                case .short: Text(shortTitle(s)).lineLimit(1)
                case .icons: icon(s)
                }
            }
            .font(.subheadline.weight(highlighted ? .semibold : .regular))
            .foregroundStyle(highlighted ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
            .animation(.easeOut(duration: 0.15), value: highlighted)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.bottom, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title(s)))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("side.\(s)")
    }

    private func title(_ s: SidebarSide) -> String {
        switch s {
        case .biny: "Biny"
        case .herdr: "herdr"
        case .screen: String(localized: "Remote Desktop")
        }
    }

    /// A narrower name where the full one doesn't fit: the computer's
    /// screen is just "Desktop" beside Biny and herdr.
    private func shortTitle(_ s: SidebarSide) -> String {
        switch s {
        case .screen: String(localized: "Desktop")
        default: title(s)
        }
    }

    @ViewBuilder
    private func icon(_ s: SidebarSide) -> some View {
        switch s {
        case .biny:
            Image(AppIconStore.shared.current.displayAssetName)
                .resizable()
                .scaledToFit()
                .frame(width: 16, height: 16)
                .clipShape(RoundedRectangle(cornerRadius: 3.6, style: .continuous))
        case .herdr:
            Image("HerdrMark")
                .resizable()
                .scaledToFit()
                .frame(width: 15, height: 15)
        case .screen:
            Image(systemName: "display")
                .font(.system(size: 12, weight: .semibold))
                .frame(width: 16, height: 16)
        }
    }
}

extension ThreadsLayout {
    var symbol: String {
        switch self {
        case .recents: "clock"
        case .projects: "folder"
        case .gtd: "checklist"
        }
    }
}
