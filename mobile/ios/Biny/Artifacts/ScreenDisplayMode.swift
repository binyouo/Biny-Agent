// Display scaling modes (Fit / Fill / 1:1), shortcut platform presets
// (Auto / macOS / Windows / Linux · Omarchy), and the bottom local text
// input bar for composing/editing CJK, pasted, or voice-dictated text
// before sending it to the remote computer.

import SwiftUI

// MARK: - Display scaling mode

/// How the remote desktop picture is scaled inside the stage's room.
enum ScreenScaleMode: String, CaseIterable, Identifiable, Sendable {
    case fit
    case fill
    case original

    static let key = "screen.scaleMode"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .fit: String(localized: "Fit")
        case .fill: String(localized: "Fill")
        case .original: String(localized: "1:1")
        }
    }

    var hint: String {
        switch self {
        case .fit: String(localized: "Show the entire screen without cropping.")
        case .fill: String(localized: "Fill the screen edge to edge; drag to pan cropped edges.")
        case .original: String(localized: "Show desktop pixels at native 1:1 scale; drag to pan.")
        }
    }

    /// SF Symbol for the compact top-bar button; nil for 1:1 which draws "1:1".
    var symbol: String? {
        switch self {
        case .fit: "aspectratio"
        case .fill: "arrow.up.left.and.arrow.down.right"
        case .original: nil
        }
    }

    var next: ScreenScaleMode {
        switch self {
        case .fit: .fill
        case .fill: .original
        case .original: .fit
        }
    }

    /// Base picture size at `zoom.scale == 1` inside `room` (points).
    /// Always preserves `aspect` so both JPEG stills and WebRTC video layers
    /// fill the picture box edge to edge without distortion or inner bars.
    nonisolated func contentSize(aspect: CGFloat, in room: CGSize, displaySize: CGSize) -> CGSize {
        guard room.width > 0, room.height > 0, aspect > 0, aspect.isFinite else { return .zero }
        switch self {
        case .fit:
            if room.width / room.height > aspect {
                return CGSize(width: room.height * aspect, height: room.height)
            }
            return CGSize(width: room.width, height: room.width / aspect)
        case .fill:
            if room.width / room.height > aspect {
                return CGSize(width: room.width, height: room.width / aspect)
            }
            return CGSize(width: room.height * aspect, height: room.height)
        case .original:
            guard displaySize.width > 0, displaySize.height > 0 else {
                return Self.fit.contentSize(aspect: aspect, in: room, displaySize: .zero)
            }
            let displayAspect = displaySize.width / displaySize.height
            if abs(displayAspect - aspect) <= aspect * 0.02 {
                return displaySize
            }
            return CGSize(width: displaySize.width, height: displaySize.width / aspect)
        }
    }

    /// Centered 1× zoom for `fit` inside `viewport`: zero for Fit (and for
    /// 1:1 when smaller than the screen), centered negative offset when Fill
    /// or 1:1 overflows the viewport.
    nonisolated static func defaultZoom(fit: CGSize, viewport: CGSize) -> PageZoom {
        let ox = min(0, (viewport.width - fit.width) / 2)
        let oy = min(0, (viewport.height - fit.height) / 2)
        return PageZoom(scale: 1, offset: CGSize(width: ox, height: oy))
    }
}

// MARK: - Shortcut presets

/// The resolved shortcut layout used by `ScreenQuickRow` and `ScreenMoreKeys`.
enum ScreenShortcutPlatform: String, Equatable, Sendable {
    case mac
    case windows
    case linux

    var title: String {
        switch self {
        case .mac: "macOS"
        case .windows: "Windows"
        case .linux: "Linux · Omarchy"
        }
    }
}

/// User-selectable shortcut preset (persisted in UserDefaults).
enum ScreenShortcutPreset: String, CaseIterable, Identifiable, Sendable {
    case auto
    case mac
    case windows
    case linux

    static let key = "screen.shortcutPreset"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .auto: String(localized: "Auto")
        case .mac: "macOS"
        case .windows: "Windows"
        case .linux: "Linux · Omarchy"
        }
    }

    var shortTitle: String {
        switch self {
        case .auto: String(localized: "Auto")
        case .mac: "macOS"
        case .windows: "Win"
        case .linux: "Linux"
        }
    }

    /// Resolves `.auto` from server status metadata, falling back cleanly for
    /// older servers that do not send `platform` or `desktop`.
    nonisolated func resolve(
        hostPlatform: String?,
        hostDesktop: String?,
        windowCloseKind: String?,
        hasWorkspaces: Bool,
        typeToUnlock: Bool
    ) -> ScreenShortcutPlatform {
        switch self {
        case .mac: return .mac
        case .windows: return .windows
        case .linux: return .linux
        case .auto:
            if let p = hostPlatform?.lowercased() {
                switch p {
                case "linux": return .linux
                case "windows", "win32": return .windows
                case "darwin", "macos": return .mac
                default: break
                }
            }
            if let d = hostDesktop?.lowercased(), !d.isEmpty {
                return .linux
            }
            if windowCloseKind == "windows" { return .windows }
            if hasWorkspaces || typeToUnlock { return .linux }
            return .mac
        }
    }
}

// MARK: - Display mode top-bar button

/// Cycles Fit → Fill → 1:1 on tap; long-press opens a menu to pick directly.
struct ScreenScaleModeButton: View {
    let live: ScreenLiveModel
    var floating = false

    var body: some View {
        let mode = live.scaleMode
        let highlighted = mode != .fit
        Button {
            Haptics.selection()
            withAnimation(Motion.snappy) { live.cycleScaleMode() }
        } label: {
            Group {
                if let symbol = mode.symbol {
                    Image(systemName: symbol)
                        .font(.footnote.weight(floating ? .semibold : .medium))
                        .contentTransition(.symbolEffect(.replace))
                } else {
                    Text("1:1")
                        .font(.system(size: 11, weight: .bold).monospacedDigit())
                        .lineLimit(1)
                }
            }
            .foregroundStyle(highlighted ? Theme.accent : Theme.Text.primary)
            .frame(width: floating ? 30 : 28, height: floating ? 30 : 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .floatingChrome(Circle(), interactive: false, when: floating)
        .contextMenu {
            ForEach(ScreenScaleMode.allCases) { m in
                Button {
                    Haptics.selection()
                    withAnimation(Motion.snappy) { live.setScaleMode(m) }
                } label: {
                    if m == mode {
                        Label(m.title, systemImage: "checkmark")
                    } else {
                        Text(m.title)
                    }
                }
            }
        }
        .accessibilityLabel(String(localized: "Display Mode"))
        .accessibilityValue(mode.title)
        .accessibilityIdentifier("screen.scaleMode")
    }
}

// MARK: - Bottom local text input bar

/// Splits composed local text into clean wire actions (`.text` per line and
/// `.enter` for line breaks / optional trailing Enter), ensuring reliable
/// multi-line and CJK delivery across macOS, Windows, and Linux Wayland/X11.
enum ScreenLocalInput {
    enum Action: Equatable, Sendable {
        case text(String)
        case enter
    }

    nonisolated static func actions(for raw: String, pressEnter: Bool) -> [Action] {
        guard !raw.isEmpty else { return [] }
        let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        var out: [Action] = []
        for (i, line) in lines.enumerated() {
            if i > 0 { out.append(.enter) }
            if !line.isEmpty { out.append(.text(String(line))) }
        }
        if pressEnter { out.append(.enter) }
        return out
    }
}

/// Local text composer sitting at the bottom of the remote desktop view:
/// lets users compose, edit, paste, or dictate Chinese/CJK/English text
/// natively on the phone before sending it to the remote computer.
struct ScreenLocalInputBar: View {
    let live: ScreenLiveModel
    var onClose: () -> Void

    @AppStorage(ScreenLiveModel.localInputEnterKey) private var sendWithEnter = false
    @FocusState private var focused: Bool

    private var draft: Binding<String> {
        Binding(get: { live.localInputDraft }, set: { live.localInputDraft = $0 })
    }

    private var canSend: Bool {
        live.bound && !live.localInputDraft.isEmpty
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Button {
                Haptics.selection()
                focused = false
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Text.secondary)
                    .frame(width: 28, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(String(localized: "Close Local Input"))
            .accessibilityIdentifier("screen.localInput.close")

            TextField(String(localized: "Type text to send…"), text: draft, axis: .vertical)
                .font(.subheadline)
                .foregroundStyle(Theme.Text.primary)
                .tint(Theme.accent)
                .lineLimit(1...4)
                .textInputAutocapitalization(.never)
                .focused($focused)
                .padding(.vertical, 6)
                .accessibilityIdentifier("screen.localInput.field")

            if !live.localInputDraft.isEmpty {
                Button {
                    Haptics.selection()
                    live.localInputDraft = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(Theme.Text.tertiary)
                        .frame(width: 24, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Clear"))
                .accessibilityIdentifier("screen.localInput.clear")
            }

            Button {
                Haptics.selection()
                sendWithEnter.toggle()
            } label: {
                Image(systemName: "return")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(sendWithEnter ? Theme.accent : Theme.Text.secondary)
                    .frame(width: 30, height: 32)
                    .background(
                        Circle().fill(sendWithEnter ? Theme.accent.opacity(0.22) : Color.white.opacity(0.10))
                    )
                    .overlay {
                        Circle().strokeBorder(sendWithEnter ? Theme.accent.opacity(0.6) : .clear, lineWidth: 1)
                    }
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(sendWithEnter ? String(localized: "Send + Enter: On") : String(localized: "Send + Enter: Off"))
            .accessibilityIdentifier("screen.localInput.enterToggle")

            Button(action: send) {
                Image(systemName: "paperplane.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.Palette.primaryForeground)
                    .frame(width: 32, height: 32)
                    .background(Theme.accent, in: Circle())
                    .opacity(canSend ? 1 : 0.38)
            }
            .buttonStyle(.pressable)
            .disabled(!canSend)
            .accessibilityLabel(String(localized: "Send"))
            .accessibilityIdentifier("screen.localInput.send")
        }
        .padding(.leading, 8)
        .padding(.trailing, 8)
        .padding(.vertical, 6)
        .background(Color(red: 0x14 / 255, green: 0x14 / 255, blue: 0x18 / 255).opacity(0.88),
                    in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .floatingChrome(RoundedRectangle(cornerRadius: 20, style: .continuous), interactive: false, clear: true)
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("screen.localInputBar")
        .onAppear {
            DispatchQueue.main.async { focused = true }
        }
        .onDisappear {
            focused = false
        }
    }

    private func send() {
        let text = live.localInputDraft
        guard live.bound, !text.isEmpty else { return }
        Haptics.impact(.light)
        live.sendLocalText(text, pressEnter: sendWithEnter)
        live.localInputDraft = ""
    }
}
