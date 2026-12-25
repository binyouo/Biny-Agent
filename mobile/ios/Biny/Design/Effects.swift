import SwiftUI

/// Settings → Appearance → Visual effects. Off (or under the system's
/// Reduce Motion) the app keeps its look but stops what only decorates:
/// the chat's water (the send wave, the finger's wake and the light), the
/// shimmer over working labels, the thinking orb, the working drop, the
/// busy sprites and pulsing dots, the reply's fade-in, and the blur under
/// the composer (the page's own colour instead). Most of those draw a
/// frame many times a second, often for as long as an agent works, and a
/// phone left on a busy chat got hot (X: @Neil5173). Off, the glass also
/// holds still under the finger instead of swelling and wobbling, which
/// made some dizzy (X: @jiejiejohnny). Discord: DownLost first asked for
/// the water alone ("can the mobile animations be turned off, it feels
/// laggy"); the key is still that switch's, so a choice made there
/// carries over.
enum VisualEffects {
    static let key = "chat.water"
    static let defaultOn = true
}

/// True when the decorative effects are off: the Settings switch, or the
/// system's Reduce Motion.
///
///     @PlainEffects private var plain
@propertyWrapper
struct PlainEffects: DynamicProperty {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init() {}

    @MainActor var wrappedValue: Bool { reduceMotion || !EffectsPrefs.shared.visualEffects }

    /// The same outside a view.
    @MainActor static var now: Bool { UIAccessibility.isReduceMotionEnabled || !EffectsPrefs.shared.visualEffects }
}

/// Settings → Appearance → Chat water: the chat's water alone (the send
/// wave, the finger's wake and the light), for those who keep the other
/// effects but not the water. Visual effects off stills it too.
enum ChatWater {
    static let key = "chat.waterEffect"
    static let defaultOn = false
}

/// True when the chat's water is still: Visual effects off, Reduce Motion,
/// or the Chat water switch off.
///
///     @StillWater private var plain
@propertyWrapper
struct StillWater: DynamicProperty {
    @PlainEffects private var plain

    init() {}

    @MainActor var wrappedValue: Bool { plain || !EffectsPrefs.shared.chatWater }
}

/// The two switches above, read from UserDefaults once and then kept in
/// memory. `@AppStorage` reads UserDefaults on every access, and each
/// message row, the composer and the chat page read these in their bodies:
/// opening a chat writes its read mark first, and a read right after a
/// write is slow, about a third of the chat page's first body (PM-390).
/// Settings writes through here, so every reader still updates at once.
@MainActor @Observable
final class EffectsPrefs {
    static let shared = EffectsPrefs()

    var visualEffects: Bool {
        didSet { if visualEffects != oldValue { defaults.set(visualEffects, forKey: VisualEffects.key) } }
    }
    var chatWater: Bool {
        didSet { if chatWater != oldValue { defaults.set(chatWater, forKey: ChatWater.key) } }
    }

    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        // bool(forKey:) also reads a launch argument's "NO" (UI tests).
        func read(_ key: String, _ fallback: Bool) -> Bool {
            defaults.object(forKey: key) == nil ? fallback : defaults.bool(forKey: key)
        }
        visualEffects = read(VisualEffects.key, VisualEffects.defaultOn)
        chatWater = read(ChatWater.key, ChatWater.defaultOn)
    }
}
