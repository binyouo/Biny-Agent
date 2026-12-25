// What the phone controls on the computer: the whole desktop (one of its
// displays), or a single app's window. The status line carries a small
// pill naming the current target; tapping it opens a panel with the
// displays as rows and the Mac's windows as a grid of snapshots, front
// to back. Only for a Mac that offers window targets (`windows` in its
// status); an older one keeps the plain display menu.

import SwiftUI
import UIKit

// MARK: - Target pill

/// The current target in the status line: the app's icon and name while a
/// window fills the picture, a display and "Desktop" otherwise.
struct ScreenTargetButton: View {
    let live: ScreenLiveModel
    /// On the full-screen page's floating chrome rather than the status line.
    var floating = false
    /// The glyph alone, a round button (the laptop's deck, beside the trackpad).
    var compact = false
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            Log.view.info("screen: Control pressed (\(floating ? "full screen" : "page"))")
            action()
        } label: {
            if compact {
                glyph
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(width: 30, height: 30)
                    .contentShape(Circle())
            } else {
                HStack(spacing: 6) {
                    glyph
                    Text(label)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Theme.Text.secondary)
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.Text.primary)
                .padding(.leading, 8)
                .padding(.trailing, 10)
                .frame(height: floating ? 30 : 26)
                .background {
                    if !floating { Capsule().fill(Theme.Surface.composer) }
                }
                .contentShape(Capsule())
                .animation(Motion.snappy, value: label)
            }
        }
        .buttonStyle(.pressable)
        .floatingChrome(Capsule(), interactive: false, when: floating && !compact)
        .floatingChrome(Circle(), interactive: false, when: compact)
        .accessibilityLabel("Control")
        .accessibilityValue(label)
        .accessibilityHint("Choose the whole desktop or one window")
    }

    private var label: String {
        live.targetWindowName?.app ?? String(localized: "Desktop")
    }

    @ViewBuilder private var glyph: some View {
        if let id = live.windowTarget {
            if let icon = live.icon(forWindow: id) {
                Image(uiImage: icon)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 16, height: 16)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
            } else {
                Image(systemName: "macwindow")
            }
        } else {
            Image(systemName: live.displays.count > 1 ? "display.2" : "display")
        }
    }
}

// MARK: - Picker panel

/// The picker over the page: a dimmed page and a panel up from the bottom,
/// drawn in the page's own tree. Not a `.sheet`: presented, it hung off the
/// chats list's page sheet (or cover) and the full-screen cover, and any of
/// those being rebuilt or flipping size class took the picker away a moment
/// after it opened, with no motion, however often it was pressed (Discord:
/// jym; postmortem 350). Shown while `live.targetPickerOn` is this page.
struct ScreenTargetPanel: View {
    let live: ScreenLiveModel
    let host: ScreenPickerHost

    private var shown: Bool { live.targetPickerOn == host }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geo in
            let height = min(max(geo.size.height * 0.62, 320), geo.size.height - 24)
            ZStack(alignment: .bottom) {
                if shown {
                    Color.black.opacity(0.4)
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture { live.closeTargetPicker() }
                        .accessibilityHidden(true)
                        .transition(.opacity)
                    ScreenTargetPicker(live: live, height: height)
                        .transition(reduceMotion ? .opacity : .move(edge: .bottom))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .allowsHitTesting(shown)
        // In from the bottom with a strong ease-out; out faster.
        .animation(shown
                   ? .timingCurve(0.23, 1, 0.32, 1, duration: 0.3)
                   : .timingCurve(0.23, 1, 0.32, 1, duration: 0.2),
                   value: shown)
    }
}

struct ScreenTargetPicker: View {
    let live: ScreenLiveModel
    let height: CGFloat
    /// The window orb's wall: the Mac's windows alone, and a tap brings one
    /// forward on the desktop rather than showing it alone.
    var wall = false

    private func close() {
        if wall { live.closeWindowWall() } else { live.closeTargetPicker() }
    }

    @Environment(\.horizontalSizeClass) private var sizeClass
    @AppStorage(ScreenLiveModel.fitPhoneKey) private var fitPhone = ScreenLiveModel.fitPhoneDefault
    /// The panel pulled down by its top, this far.
    @State private var pull: CGFloat = 0
    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    if wall {
                        windows
                    } else {
                        section("Entire Screen") { screens }
                        section("Windows", busy: live.windowsLoading && !live.windowChoices.isEmpty) { windows }
                    }
                }
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, 6)
                .padding(.bottom, 28)
                .readableColumn()
            }
            .refreshable { await live.refreshWindows() }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height, alignment: .top)
        .background {
            UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous)
                .fill(Theme.Surface.background)
                .overlay { UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous).stroke(Theme.Surface.separator, lineWidth: 0.5) }
                .ignoresSafeArea(edges: .bottom)
                .shadow(color: Theme.shade(0.25), radius: 20, y: -2)
        }
        .offset(y: pull)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { close() }
        .accessibilityIdentifier(wall ? "screen.windowWall" : "screen.control.picker")
    }

    /// The grabber, the title and Done; pulled down, the panel follows the
    /// finger and goes past a point (or flicked).
    private var header: some View {
        VStack(spacing: 0) {
            Capsule()
                .fill(Theme.Text.tertiary.opacity(0.6))
                .frame(width: 36, height: 5)
                .padding(.top, 6)
            ZStack {
                Text(wall ? "Windows" : "Control")
                    .font(.headline)
                    .foregroundStyle(Theme.Text.primary)
                    .accessibilityAddTraits(.isHeader)
                HStack {
                    Spacer()
                    Button("Done") { close() }
                        .font(.body.weight(.semibold))
                        .buttonStyle(.pressable)
                        .foregroundStyle(Theme.Text.primary)
                        .padding(.horizontal, 14)
                        .frame(height: 34)
                        .background(Theme.Surface.composer, in: Capsule())
                }
                .padding(.horizontal, 16)
            }
            .frame(height: 48)
        }
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 4)
                .onChanged { pull = max(0, $0.translation.height) }
                .onEnded { v in
                    if v.translation.height > 110 || v.predictedEndTranslation.height > 260 {
                        close()
                        // Gone with the panel's own exit from where it was let go.
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(250))
                            pull = 0
                        }
                    } else {
                        withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25)) { pull = 0 }
                    }
                }
        )
    }

    private func section<Content: View>(_ title: LocalizedStringKey, busy: Bool = false,
                                        @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                if busy {
                    ProgressView()
                        .controlSize(.mini)
                        .transition(.opacity)
                }
            }
            .padding(.leading, 4)
            .animation(Motion.snappy, value: busy)
            content()
        }
    }

    // MARK: Screens

    /// The displays, or the one desktop when the Mac has a single display
    /// (its status lists none then).
    private struct ScreenEntry: Identifiable {
        let id: Int?
        let name: String
        let size: CGSize
        let builtIn: Bool
        let selected: Bool
    }

    private var onFitPhone: Bool {
        live.windowTarget == nil && live.phoneDisplayOffered && (live.phoneDisplayShown || fitPhone)
    }

    private var screenEntries: [ScreenEntry] {
        let onDesktop = live.windowTarget == nil && !onFitPhone
        if live.displays.isEmpty {
            return [ScreenEntry(id: nil, name: String(localized: "Desktop"), size: onFitPhone ? .zero : live.desktopSize, builtIn: false, selected: onDesktop)]
        }
        let shown = live.displayId ?? live.displays.first(where: \.primary)?.id
        return live.displays.map { d in
            ScreenEntry(id: d.id, name: d.name, size: CGSize(width: d.width, height: d.height),
                        builtIn: d.name.localizedCaseInsensitiveContains("built-in"), selected: onDesktop && d.id == shown)
        }
    }

    private var screens: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 240), spacing: 10)], spacing: 10) {
            ForEach(screenEntries) { e in
                Button {
                    pick { live.chooseDesktop(display: e.id) }
                } label: {
                    ScreenDisplayCard(name: e.name, size: e.size, builtIn: e.builtIn, selected: e.selected)
                }
                .buttonStyle(PressableStyle(scale: 0.97, dim: 0.9))
                .accessibilityAddTraits(e.selected ? .isSelected : [])
            }
            if live.phoneDisplayOffered {
                Button {
                    pick { live.chooseFitPhone() }
                } label: {
                    ScreenDisplayCard(
                        name: String(localized: "Fit to phone screen"),
                        size: live.phoneDisplayShown ? live.displaySize : .zero,
                        builtIn: false,
                        selected: onFitPhone,
                        symbol: "rectangle.inset.filled",
                        fallbackSubtitle: String(localized: "Virtual display")
                    )
                }
                .buttonStyle(PressableStyle(scale: 0.97, dim: 0.9))
                .accessibilityAddTraits(onFitPhone ? .isSelected : [])
            }
        }
    }

    // MARK: Windows

    private var columns: [GridItem] {
        [GridItem(.adaptive(minimum: sizeClass == .regular ? 200 : 150), spacing: 12, alignment: .top)]
    }

    @ViewBuilder private var windows: some View {
        if live.windowChoices.isEmpty, live.windowsLoading {
            LazyVGrid(columns: columns, spacing: 18) {
                ForEach(0..<4, id: \.self) { _ in ScreenWindowSkeleton() }
            }
            .transition(.opacity)
            .accessibilityLabel("Loading windows")
        } else if live.windowChoices.isEmpty, let error = live.windowsError {
            ContentUnavailableView {
                Label("Couldn't List Windows", systemImage: "macwindow.badge.plus")
            } description: {
                Text(error)
            } actions: {
                Button("Try Again") { live.requestWindows() }
            }
            .frame(maxWidth: .infinity, minHeight: 200)
        } else if live.windowChoices.isEmpty {
            ContentUnavailableView {
                Label("No Windows", systemImage: "macwindow")
            } description: {
                Text("Open an app on the computer, then pull to refresh.")
            }
            .frame(maxWidth: .infinity, minHeight: 200)
        } else {
            LazyVGrid(columns: columns, spacing: 18) {
                let front = ScreenWindowOrb.front(live.windowChoices)?.id
                ForEach(live.windowChoices) { w in
                    let selected = wall ? front == w.id : live.windowTarget == w.id
                    // The x where that computer has it: a Mac's at the top
                    // left, Windows' at the top right (the tick goes across).
                    let closeLeading = live.windowCloseKind == "mac"
                    Button {
                        if wall {
                            pick { live.bringForward(window: w.id) }
                        } else {
                            pick { live.choose(window: w) }
                        }
                    } label: {
                        ScreenWindowCard(window: w, selected: selected,
                                         badgeLeading: live.windowCloseKind != nil && !closeLeading)
                    }
                    .buttonStyle(PressableStyle(scale: 0.97, dim: 0.9))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(w.title.isEmpty ? w.app : "\(w.app), \(w.title)")
                    .accessibilityHint(wall ? "Brings this window to the front" : "Controls this window only")
                    .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
                    .accessibilityActions {
                        if live.windowCloseKind != nil {
                            Button("Close Window") { live.close(window: w.id) }
                        }
                    }
                    .overlay(alignment: closeLeading ? .topLeading : .topTrailing) {
                        if live.windowCloseKind != nil {
                            ScreenWindowCloseButton(mac: closeLeading) {
                                Haptics.selection()
                                live.close(window: w.id)
                            }
                            .transition(.opacity)
                        }
                    }
                }
            }
            .animation(Motion.settle, value: live.windowChoices.map(\.id))
            .transition(.opacity)
        }
    }

    /// Tap: a tick, the panel goes, and the picture switches under it.
    private func pick(_ choose: () -> Void) {
        Haptics.selection()
        choose()
        close()
    }
}

// MARK: - Cards

/// One display as a row: its kind, name and size; ringed when shown.
private struct ScreenDisplayCard: View {
    let name: String
    let size: CGSize
    let builtIn: Bool
    let selected: Bool
    var symbol: String? = nil
    var fallbackSubtitle: String? = nil

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol ?? (builtIn ? "laptopcomputer" : "display"))
                .font(.title3.weight(.regular))
                .foregroundStyle(selected ? Theme.accent : Theme.Text.secondary)
                .frame(width: 40, height: 40)
                .background(selected ? Theme.accent.opacity(0.14) : Theme.Surface.background,
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                Text(size.width > 0 ? "\(Int(size.width)) × \(Int(size.height))" : (fallbackSubtitle ?? String(localized: "Whole desktop")))
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.Text.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            ScreenCheckBadge()
                .opacity(selected ? 1 : 0)
                .scaleEffect(selected ? 1 : 0.5)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Theme.Surface.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Theme.accent, lineWidth: 2)
                .opacity(selected ? 1 : 0)
        }
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .animation(Motion.snappy, value: selected)
    }
}

/// One window: its snapshot on a quiet plate, then the app and the title.
private struct ScreenWindowCard: View {
    let window: ScreenWindowChoice
    let selected: Bool
    /// The tick at the top left, the top right being the window's x.
    var badgeLeading = false

    private static let plate = RoundedRectangle(cornerRadius: 12, style: .continuous)

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Self.plate
                .fill(Theme.Surface.card)
                .aspectRatio(4 / 3, contentMode: .fit)
                .overlay { snapshot.padding(10) }
                .overlay {
                    Self.plate
                        .strokeBorder(Theme.accent, lineWidth: 2)
                        .opacity(selected ? 1 : 0)
                }
                .overlay(alignment: badgeLeading ? .topLeading : .topTrailing) {
                    ScreenCheckBadge()
                        .padding(7)
                        .opacity(selected ? 1 : 0)
                        .scaleEffect(selected ? 1 : 0.5, anchor: badgeLeading ? .topLeading : .topTrailing)
                }
            HStack(spacing: 7) {
                appIcon
                VStack(alignment: .leading, spacing: 1) {
                    Text(window.app)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.Text.primary)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(window.title.isEmpty ? Theme.Text.tertiary : Theme.Text.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 2)
        }
        .contentShape(Rectangle())
        .animation(Motion.snappy, value: selected)
    }

    private var subtitle: String {
        if !window.title.isEmpty { return window.title }
        return window.width > 0 ? "\(window.width) × \(window.height)" : window.app
    }

    @ViewBuilder private var snapshot: some View {
        if let thumb = window.thumb {
            Image(uiImage: thumb)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .strokeBorder(Theme.Surface.separator.opacity(0.8), lineWidth: 0.5)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let icon = window.icon {
            Image(uiImage: icon)
                .resizable()
                .frame(width: 40, height: 40)
                .opacity(0.9)
        } else {
            Image(systemName: "macwindow")
                .font(.title2)
                .foregroundStyle(Theme.Text.tertiary)
        }
    }

    @ViewBuilder private var appIcon: some View {
        if let icon = window.icon {
            Image(uiImage: icon)
                .resizable()
                .interpolation(.high)
                .frame(width: 20, height: 20)
        } else {
            Image(systemName: "app.dashed")
                .font(.footnote)
                .foregroundStyle(Theme.Text.tertiary)
                .frame(width: 20, height: 20)
        }
    }
}

/// A window card's x, drawn as that computer draws it: a Mac's red close
/// button, or Windows' plain cross. The disc is small; the press area is a
/// finger's.
private struct ScreenWindowCloseButton: View {
    let mac: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: mac ? 8 : 9, weight: .heavy))
                .foregroundStyle(mac ? Color(red: 0.45, green: 0.05, blue: 0.04).opacity(0.8) : Theme.Text.primary)
                .frame(width: 20, height: 20)
                .background(mac ? Color(red: 1, green: 0.373, blue: 0.341) : Theme.Surface.composer, in: Circle())
                .overlay(Circle().strokeBorder(Theme.Surface.background, lineWidth: 2).padding(-2))
                .padding(7)
                .frame(width: 44, height: 44, alignment: mac ? .topLeading : .topTrailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(scale: 0.9, dim: 0.8))
        .accessibilityLabel("Close Window")
    }
}

/// The selected card's tick: a small accent disc, cut out from what it sits on.
private struct ScreenCheckBadge: View {
    var body: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 10, weight: .heavy))
            .foregroundStyle(Theme.Palette.primaryForeground)
            .frame(width: 20, height: 20)
            .background(Theme.accent, in: Circle())
            .overlay(Circle().strokeBorder(Theme.Surface.background, lineWidth: 2).padding(-2))
            .accessibilityHidden(true)
    }
}

/// A window card's shape with nothing in it yet, breathing softly while
/// the Mac gathers its windows.
private struct ScreenWindowSkeleton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Theme.Surface.card)
                .aspectRatio(4 / 3, contentMode: .fit)
            HStack(spacing: 7) {
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(Theme.Surface.composer)
                    .frame(width: 20, height: 20)
                VStack(alignment: .leading, spacing: 5) {
                    Capsule().fill(Theme.Surface.composer).frame(width: 64, height: 8)
                    Capsule().fill(Theme.Surface.composer.opacity(0.7)).frame(width: 96, height: 7)
                }
            }
            .padding(.horizontal, 2)
        }
        .breathing(!reduceMotion, low: 0.5, period: 0.9)
        .accessibilityHidden(true)
    }
}
