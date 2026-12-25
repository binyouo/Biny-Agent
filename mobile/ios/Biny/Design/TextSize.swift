import MarkdownUI
import SwiftUI
import UIKit

/// Settings → Appearance → Text Size: Biny's text a step smaller or larger
/// than the phone's own size (Discord: Sam, EC). Standard leaves the phone's
/// size, and Biny's own in Control Center's Text Size, as they are.
enum TextSize: String, CaseIterable, Identifiable {
    case small, standard, large, xlarge

    static let defaultsKey = "textSize"
    var id: String { rawValue }

    /// Dynamic Type steps in ascending order (14 pt .. 53 pt).
    static let scale: [DynamicTypeSize] = [
        .xSmall, .small, .medium, .large, .xLarge, .xxLarge, .xxxLarge,
        .accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5,
    ]

    var title: LocalizedStringKey {
        switch self {
        case .small: "Small"
        case .standard: "Standard"
        case .large: "Large"
        case .xlarge: "Extra Large"
        }
    }

    static var current: TextSize {
        TextSize(rawValue: UserDefaults.standard.string(forKey: defaultsKey) ?? "") ?? .standard
    }

    /// Steps away from the phone's own Dynamic Type size. At iOS's default
    /// `.large` (17 pt), this lands on `.small` (15 pt), `.large` (17 pt),
    /// `.xLarge` (19 pt), and `.xxLarge` (21 pt).
    var stepOffset: Int {
        switch self {
        case .small: -2
        case .standard: 0
        case .large: 1
        case .xlarge: 2
        }
    }

    /// Resolves this choice relative to the device's own Dynamic Type size
    /// so `small <= standard <= large <= xlarge` holds at every system setting
    /// (previously `.small` hardcoded 15 pt, so on phones set to `.xSmall` 14 pt,
    /// Standard rendered smaller than Small).
    func resolvedDynamicType(from base: DynamicTypeSize) -> DynamicTypeSize {
        guard stepOffset != 0, let idx = Self.scale.firstIndex(of: base) else { return base }
        let target = min(max(idx + stepOffset, 0), Self.scale.count - 1)
        return Self.scale[target]
    }

    /// UIKit's name for this choice relative to the device's system category;
    /// `nil` for `.standard` so the window leaves the system category alone.
    func resolvedContentSize(from base: UIContentSizeCategory) -> UIContentSizeCategory? {
        guard stepOffset != 0 else { return nil }
        let baseType = DynamicTypeSize(base) ?? .large
        return UIContentSizeCategory(resolvedDynamicType(from: baseType))
    }

    /// UIKit's name for it at iOS's default `.large` size (or nil for Standard).
    var contentSize: UIContentSizeCategory? {
        resolvedContentSize(from: .large)
    }

    /// The Dynamic Type step at iOS's default `.large` size (body text 15, 19, 21 pt); nil for Standard.
    var dynamicType: DynamicTypeSize? {
        guard stepOffset != 0 else { return nil }
        return resolvedDynamicType(from: .large)
    }
}

/// The chosen Text Size, on everything under it: the root, so sheets too.
struct TextSizeOverride: ViewModifier {
    @AppStorage(TextSize.defaultsKey) private var raw = TextSize.standard.rawValue
    /// The device/app's own system category (never mutated by `window.traitOverrides`),
    /// so relative stepping cannot feed back into itself when `applyToWindows` runs.
    @State private var systemCategory: UIContentSizeCategory = UIApplication.shared.preferredContentSizeCategory

    func body(content: Content) -> some View {
        let size = TextSize(rawValue: raw) ?? .standard
        let base = DynamicTypeSize(systemCategory) ?? .large
        // Always the same modifier, so a change doesn't rebuild the app (and
        // close the Settings sheet it was made in).
        content.dynamicTypeSize(size.resolvedDynamicType(from: base))
            .onAppear {
                systemCategory = UIApplication.shared.preferredContentSizeCategory
                Self.applyToWindows(size, systemCategory: systemCategory)
            }
            .onChange(of: raw) { _, _ in
                Self.applyToWindows(TextSize.current, systemCategory: systemCategory)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIContentSizeCategory.didChangeNotification)) { _ in
                let latest = UIApplication.shared.preferredContentSizeCategory
                systemCategory = latest
                Self.applyToWindows(TextSize.current, systemCategory: latest)
            }
    }

    /// UIKit's half: text views (SelectableText) and their sheets.
    @MainActor static func applyToWindows(
        _ size: TextSize,
        systemCategory: UIContentSizeCategory = UIApplication.shared.preferredContentSizeCategory
    ) {
        let category = size.resolvedContentSize(from: systemCategory)
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows {
                if let category {
                    window.traitOverrides.preferredContentSizeCategory = category
                } else {
                    window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
                }
            }
        }
    }
}

extension UIFont {
    /// The body style at Settings → Text Size, for text measured or drawn
    /// in UIKit beside SwiftUI's.
    @MainActor static var binyBody: UIFont {
        let base = UIApplication.shared.preferredContentSizeCategory
        guard let category = TextSize.current.resolvedContentSize(from: base) else {
            return .preferredFont(forTextStyle: .body)
        }
        return .preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: category))
    }
}

extension DynamicTypeSize {
    /// A reply's body text at this size: UIKit's body style, so a reply is
    /// the size of the message it answers. The accessibility sizes stop at
    /// 28 pt, where code and tables still fit a phone.
    var markdownBody: CGFloat {
        switch self {
        case .xSmall: 14
        case .small: 15
        case .medium: 16
        case .large: 17
        case .xLarge: 19
        case .xxLarge: 21
        case .xxxLarge: 23
        default: 28
        }
    }

    /// What MarkdownUI scales a theme's text size by at this size: its
    /// Markdown view runs the theme's size through `@ScaledMetric(relativeTo:
    /// .body)` once more, so the size it is handed is drawn this many times
    /// larger. 1 at .large.
    var markdownUIScale: CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(self))
        return UIFontMetrics(forTextStyle: .body).scaledValue(for: 1000, compatibleWith: traits) / 1000
    }

    /// The size to give a MarkdownUI theme for text to be drawn at `points`
    /// at this size, with MarkdownUI's own scaling taken back out: the
    /// Text Size is applied once, in `markdownBody`, not twice (a reply
    /// was drawn 26 pt beside a 21 pt bubble at Extra Large).
    func markdownThemePoints(_ points: CGFloat) -> CGFloat {
        points / markdownUIScale
    }
}
