// Deep-link routes opened from Biny's Home Screen and Lock Screen widgets.
// Compiled into both the app and the widget extension via Shared/ so neither
// needs App Groups or Keychain sharing to launch straight into a chat.

import Foundation

/// What a tap on a Biny widget asks the app to open.
enum BinyWidgetAction: String, CaseIterable, Sendable, Hashable {
    /// Start a new, empty conversation ready to type.
    case newChat = "new-chat"
    /// Open Biny's main personal conversation ready to type.
    case personalChat = "personal"
    /// Open Biny's main personal conversation already listening.
    case voiceChat = "voice"
    /// Open the Herdr / Agents list.
    case agents = "agents"

    static let scheme = "biny"
    static let host = "widget"

    var url: URL {
        URL(string: "\(Self.scheme)://\(Self.host)/\(rawValue)")!
    }

    static func parse(_ url: URL) -> BinyWidgetAction? {
        guard url.scheme?.lowercased() == Self.scheme,
              url.host?.lowercased() == Self.host else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 1 else { return nil }
        return BinyWidgetAction(rawValue: parts[0].lowercased())
    }
}
