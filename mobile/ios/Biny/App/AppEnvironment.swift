import SwiftUI

/// The app model from the environment, never a trap when it isn't there.
/// `@Environment(AppModel.self)` force-unwraps, and SwiftUI can update a
/// view in a hosting context that hasn't been handed the environment yet:
/// an iPad on iPadOS 18 crashed in the background as the system resized the
/// window for its app-switcher snapshot (build 202611051829). There is one
/// model per launch, so the one `BinyApp` made stands in.
@MainActor
@propertyWrapper
struct AppEnvironment: DynamicProperty {
    @Environment(AppModel.self) private var injected: AppModel?

    var wrappedValue: AppModel { injected ?? AppDelegate.app ?? Self.stray }

    private static let stray = AppModel()
}
