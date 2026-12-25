// The remote screen's video presets, after Airhand's presets.ts: how many
// pixels (the picture's short edge), frames and bits the Mac may spend.
// The Mac also never sends more pixels than the phone shows the picture
// in (`noteView`), so a preset is a ceiling, not a promise.

import SwiftUI

enum ScreenQuality: String, CaseIterable, Identifiable {
    case saver, balanced, smooth, hd, native

    static let key = "screen.quality"
    static var stored: ScreenQuality {
        UserDefaults.standard.string(forKey: key).flatMap(ScreenQuality.init(rawValue:)) ?? .smooth
    }

    /// The last preset that wasn't Data Saver: what Automatic goes back to.
    static let lastFullKey = "screen.qualityFull"
    /// Whether the preset is held (HD, Native) rather than left to the link.
    static let holdKey = "screen.qualityHold"
    static var lastFull: ScreenQuality? {
        UserDefaults.standard.string(forKey: lastFullKey).flatMap(ScreenQuality.init(rawValue:))
    }

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .saver: "Data Saver"
        case .balanced: "Balanced"
        case .smooth: "Smooth"
        case .hd: "HD"
        case .native: "Native"
        }
    }

    /// Its pixels, frames and bits per second, the bits shown too so a
    /// choice reads as what it costs (Discord: deepdream).
    var detail: String { "\(shape) · \(Self.mbps(kbps))" }

    /// 1200 → "1.2 Mbps", 8000 → "8 Mbps".
    static func mbps(_ kbps: Int) -> String {
        kbps % 1000 == 0 ? "\(kbps / 1000) Mbps" : "\(kbps / 1000).\((kbps % 1000) / 100) Mbps"
    }

    private var shape: String {
        switch self {
        case .saver: "720p · 24 fps"
        case .balanced: "1080p · 30 fps"
        case .smooth: "1080p · 60 fps"
        case .hd: "1440p · 60 fps"
        case .native: String(localized: "Full · 60 fps")
        }
    }

    /// The short edge's ceiling in pixels; 0 is the Mac's own size.
    var maxShort: Int {
        switch self {
        case .saver: 720
        case .balanced, .smooth: 1080
        case .hd: 1440
        case .native: 0
        }
    }

    var fps: Int {
        switch self {
        case .saver: 24
        case .balanced: 30
        default: 60
        }
    }

    var kbps: Int {
        switch self {
        case .saver: 1200
        case .balanced: 4000
        case .smooth: 8000
        case .hd: 16000
        case .native: 30000
        }
    }

    func json(hold: Bool = false) -> JSONValue {
        var o: [String: JSONValue] = ["fps": .number(Double(fps)), "kbps": .number(Double(kbps)), "maxShort": .number(Double(maxShort))]
        if hold { o["hold"] = .bool(true) }
        return .object(o)
    }
}

/// The preset picker on the status line, while video streams.
struct ScreenQualityMenu: View {
    let live: ScreenLiveModel
    var floating = false

    var body: some View {
        Menu {
            ForEach(ScreenQuality.allCases) { q in
                Button {
                    Haptics.selection()
                    live.quality = q
                } label: {
                    if q == live.quality {
                        Label { Text(q.title); Text(q.detail) } icon: { Image(systemName: "checkmark") }
                    } else {
                        Text(q.title)
                        Text(q.detail)
                    }
                }
            }
        } label: {
            Image(systemName: "gauge.with.dots.needle.33percent")
                .font(.footnote.weight(floating ? .semibold : .medium))
                .foregroundStyle(Theme.Text.primary)
                .frame(width: floating ? 30 : 28, height: floating ? 30 : 28)
                .contentShape(Rectangle())
        }
        .menuOrder(.fixed)
        .buttonStyle(.plain)
        .floatingChrome(Circle(), interactive: false, when: floating)
        .accessibilityLabel("Quality")
        .accessibilityValue(Text(live.quality.title))
    }
}
