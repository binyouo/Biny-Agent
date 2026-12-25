import SwiftUI
import UIKit

@main
struct BinyApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var app: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("appearance") private var appearance = "system"

    init() {
        // First: this launch is counted before anything else can hang it.
        _ = LaunchGuard.shared
        AppPresence.observeLifecycle(
            background: UIApplication.didEnterBackgroundNotification,
            foreground: [UIApplication.willEnterForegroundNotification, UIApplication.didBecomeActiveNotification]
        )
        #if DEBUG
        // A screen test starts with the keys shut, whatever the last run left.
        if ProcessInfo.processInfo.environment.keys.contains(where: { $0.hasPrefix("BINY_DEV_SCREEN") }) {
            UserDefaults.standard.removeObject(forKey: "screen.keysShown")
            // And the laptop's deck at its keys, in the page's look.
            UserDefaults.standard.removeObject(forKey: "screen.deckMode")
            UserDefaults.standard.removeObject(forKey: "screen.deckLook")
        }
        // A saved theme to start from (AppearanceUITests), as written by
        // the picker: not the launch-argument domain, which would pin it.
        if let saved = ProcessInfo.processInfo.environment["BINY_DEV_APPEARANCE"] {
            UserDefaults.standard.set(saved, forKey: "appearance")
        }
        #endif
        let model = AppModel()
        _app = State(initialValue: model)
        // The delegate exists before any view does; push callbacks route here.
        AppDelegate.app = model
        // Observe the keyboard before anything can raise it, so hideKeyboard() knows.
        KeyboardPresence.shared.start()
        DictationEngine.migrate()
        #if DEBUG
        DevIntent.runFromEnvironment()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                // A thread link tapped in a message opens over its page.
                .environment(\.openURL, OpenURLAction { ThreadLink.open($0) })
                // Settings → Appearance → Text Size.
                .modifier(TextSizeOverride())
                .modifier(PhoneWidth())
                // The window's override is the one place light/dark is
                // decided (see Appearance); set as the window first holds
                // the root, so a saved Light or Dark is there from frame one.
                .background(WindowAppearanceAnchor())
                .onAppear {
                    #if DEBUG
                    // Pair a simulator run without the confirm alert: BINY_DEV_PAIR=<biny://connect link>.
                    if let raw = ProcessInfo.processInfo.environment["BINY_DEV_PAIR"], let link = PairingLink.parse(raw) { try? app.pair(with: link) }
                    if let url = URL(string: DevFlags.openURL), !DevFlags.openURL.isEmpty {
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(2))
                            InAppBrowser.open(url)
                        }
                    }
                    // BINY_DEV_ORIENTATION=landscape|landscape-left: held
                    // sideways (a Duo's rail, a phone on its side), on a
                    // simulator nobody can rotate headless.
                    if let side = ProcessInfo.processInfo.environment["BINY_DEV_ORIENTATION"],
                       side.hasPrefix("landscape") {
                        let mask: UIInterfaceOrientationMask = side == "landscape-left" ? .landscapeLeft : .landscapeRight
                        // Once the scene is up: asked as it connects, UIKit
                        // leaves a phone upright.
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(800))
                            for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
                                scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask))
                            }
                        }
                    }
                    #endif
                }
                .onChange(of: appearance) { _, raw in Appearance.apply(raw) }
                .onOpenURL { url in
                    if let link = PairingLink.parse(url.absoluteString) {
                        app.pendingPairingLink = link
                    } else if url.scheme == "biny", url.host == "share" {
                        app.takeShares()
                    } else if let action = BinyWidgetAction.parse(url) {
                        app.pendingIntent = PendingIntent(action: action.intentAction)
                    } else if let compose = ComposeLink.parse(url) {
                        app.composeLink = compose
                    } else if let id = ThreadLink.id(url) {
                        // An `biny://thread/<id>` link from outside the app.
                        app.requestedThreadId = id
                    }
                }
        }
        .commands { BinyCommands(app: app) }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                AppPresence.becameActive()
                AppIconStore.shared.refresh()
                app.resume()
                app.takeShares()
            }
            switch phase {
            case .active: LaunchGuard.shared.sceneActive()
            case .background:
                ComposerDrafts.flush()
                AgentComposerDrafts.flush()
                AppPresence.wentToBackground()
                LaunchGuard.shared.sceneLeft(toBackground: true)
            default: LaunchGuard.shared.sceneLeft(toBackground: false)
            }
        }
    }
}

/// The theme setting lives in UserDefaults ("system", "light", "dark"), and
/// one thing carries it: each window's `overrideUserInterfaceStyle`. Every
/// presentation in the window (the open Settings sheet, sheets opened
/// later, menus, the keyboard) inherits it, and `.unspecified` hands the
/// choice back to the OS, so System follows Control Center live.
///
/// Never `.preferredColorScheme(Appearance-derived value)` on top of this
/// (X: hiQianFan, postmortem 354): on a sheet SwiftUI writes the scheme
/// into the presentation controller's `overrideTraitCollection` and leaves
/// it there when the value turns nil, so with the Settings sheet open, System stayed on whichever of
/// Light/Dark was picked before, and the sheet and the window behind it
/// could disagree. Fixed `.preferredColorScheme(.dark)` on a cover is fine:
/// it never goes back to nil.
enum Appearance {
    static let key = "appearance"

    static func style(_ raw: String?) -> UIUserInterfaceStyle {
        switch raw {
        case "light": .light
        case "dark": .dark
        default: .unspecified
        }
    }

    static var saved: UIUserInterfaceStyle { style(UserDefaults.standard.string(forKey: key)) }

    @MainActor static func apply(_ raw: String) {
        let style = style(raw)
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows where window.overrideUserInterfaceStyle != style {
                window.overrideUserInterfaceStyle = style
            }
        }
    }
}

/// Puts the saved theme on the window the app's root joins, before that
/// window is first drawn (each iPad scene has its own).
struct WindowAppearanceAnchor: UIViewRepresentable {
    final class Anchor: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window else { return }
            let style = Appearance.saved
            if window.overrideUserInterfaceStyle != style { window.overrideUserInterfaceStyle = style }
        }
    }

    func makeUIView(context: Context) -> Anchor {
        let v = Anchor()
        v.isUserInteractionEnabled = false
        v.isAccessibilityElement = false
        return v
    }

    func updateUIView(_ view: Anchor, context: Context) {}
}
