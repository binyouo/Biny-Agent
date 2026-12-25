// Terminal colour schemes. The table itself is generated from the desktop's
// base46 themes (TerminalSchemes.generated.swift) so a theme chosen here paints
// the same palette the Mac's terminal shows for that theme; "Same as Computer"
// follows whichever theme the Mac has picked for the current appearance.

import Foundation
import UIKit

struct TerminalScheme: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let isDark: Bool
    let background: UInt32
    let foreground: UInt32
    let selection: UInt32
    /// The 16 ANSI colours: black, red, green, yellow, blue, magenta, cyan,
    /// white, then their bright variants.
    let ansi: [UInt32]

    /// The desktop's stock look with no base46 theme active
    /// (src/index.css `:root` / `.dark` fed through buildTerminalThemeFromCSS).
    static let binyLight = TerminalScheme(
        id: "biny-light", title: "Biny", isDark: false, background: 0xffffff, foreground: 0x1a1a1a, selection: 0xadd6ff,
        ansi: [0x000000, 0xe45649, 0x50a14f, 0xc18401, 0x4078f2, 0xa626a4, 0x0184bc, 0x1a1a1a,
               0xa0a1a7, 0xe45649, 0x50a14f, 0xc18401, 0x4078f2, 0xa626a4, 0x0184bc, 0x1a1a1a])
    static let binyDark = TerminalScheme(
        id: "biny-dark", title: "Biny", isDark: true, background: 0x282c34, foreground: 0xdcdfe4, selection: 0x3e4451,
        ansi: [0x282c34, 0xe06c75, 0x98c379, 0xe5c07b, 0x61afef, 0xc678dd, 0x56b6c2, 0xdcdfe4,
               0x5c6370, 0xe06c75, 0x98c379, 0xe5c07b, 0x61afef, 0xc678dd, 0x56b6c2, 0xffffff])

    static func biny(dark: Bool) -> TerminalScheme { dark ? binyDark : binyLight }
    static func base46(named id: String?) -> TerminalScheme? {
        guard let id else { return nil }
        return base46.first { $0.id == id }
    }
    static var darkSchemes: [TerminalScheme] { base46.filter(\.isDark) }
    static var lightSchemes: [TerminalScheme] { base46.filter { !$0.isDark } }

    // MARK: Choice

    enum Choice: Equatable, Sendable {
        /// The Mac's own base46 theme for the current appearance (Biny's stock
        /// look when it has none, or one the phone does not know).
        case mac
        /// Biny's stock look, following the phone's appearance.
        case biny
        case scheme(String)

        var rawValue: String {
            switch self {
            case .mac: "mac"
            case .biny: "biny"
            case .scheme(let id): "scheme:\(id)"
            }
        }

        init(rawValue: String) {
            if rawValue == "biny" { self = .biny }
            else if rawValue.hasPrefix("scheme:") { self = .scheme(String(rawValue.dropFirst(7))) }
            else { self = .mac }
        }
    }

    static let defaultsKey = "terminal.scheme"
    static let changed = Notification.Name("TerminalScheme.changed")

    static var choice: Choice {
        get { Choice(rawValue: Stored.string(defaultsKey) ?? "mac") }
        set {
            guard newValue != choice else { return }
            UserDefaults.standard.set(newValue.rawValue, forKey: defaultsKey)
            NotificationCenter.default.post(name: changed, object: nil)
        }
    }

    /// The Mac's configured theme names, refreshed whenever settings load.
    private static let macDarkKey = "terminal.macDarkTheme"
    private static let macLightKey = "terminal.macLightTheme"
    static var macDarkTheme: String? { Stored.string(macDarkKey) }
    static var macLightTheme: String? { Stored.string(macLightKey) }

    static func noteMacThemes(dark: String?, light: String?) {
        guard dark != macDarkTheme || light != macLightTheme else { return }
        UserDefaults.standard.set(dark, forKey: macDarkKey)
        UserDefaults.standard.set(light, forKey: macLightKey)
        NotificationCenter.default.post(name: changed, object: nil)
    }

    /// What the terminal should paint right now.
    static func resolved(dark: Bool) -> TerminalScheme {
        switch choice {
        case .mac: base46(named: dark ? macDarkTheme : macLightTheme) ?? biny(dark: dark)
        case .biny: biny(dark: dark)
        case .scheme(let id): base46(named: id) ?? biny(dark: dark)
        }
    }

    /// Settings row value.
    static func title(of choice: Choice) -> String {
        switch choice {
        case .mac: String(localized: "Same as Computer")
        case .biny: "Biny"
        case .scheme(let id): base46(named: id)?.title ?? "Biny"
        }
    }

    // MARK: Colours

    func uiColor(_ hex: UInt32) -> UIColor { UIColor(hex: hex) }
    var backgroundColor: UIColor { uiColor(background) }
    var foregroundColor: UIColor { uiColor(foreground) }
    var selectionColor: UIColor { uiColor(selection) }
    /// red, green, yellow, blue, magenta, cyan — the swatch dots.
    var accents: [UIColor] { (1...6).map { uiColor(ansi[$0]) } }
}
