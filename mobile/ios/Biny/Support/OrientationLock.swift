// A phone-width window turns with the phone, upside down aside. A page may
// narrow that while it is on show (the simulator view stays upright, the
// Mac screen's rotate button pins landscape) and hands it back to `base`
// when it goes. UIKit asks the app delegate what the window may show; this
// is that answer.
//
// A window of regular width is free to turn every way: an iPad, and the
// inner display of an iPhone Duo, which lies landscape when it is open. The
// size class decides, not the idiom: the Duo is an iPhone either way, and
// folding it hands the same window to the narrow outer display.

import UIKit

@MainActor
enum OrientationLock {
    /// What a phone-width window allows when no page narrows it.
    static let base: UIInterfaceOrientationMask = .allButUpsideDown

    /// What the phone-width pages allow (see `supported`).
    private(set) static var mask: UIInterfaceOrientationMask = base

    /// The window's answer: everything for a regular-width window, else
    /// what the pages on show allow.
    static func supported(for window: UIWindow?) -> UIInterfaceOrientationMask {
        return isFree(window?.windowScene) ? .all : mask
    }

    /// A window that turns freely: an iPad, or an iPhone Duo.
    /// The iPad stays free in a compact Slide Over or split too, as before.
    static func isFree(_ scene: UIWindowScene?) -> Bool {
        if UIDevice.current.userInterfaceIdiom == .pad { return true }
        // An iPhone Duo is never locked. Opening it, UIKit asks while the
        // window is still the outer display's compact one, and any portrait
        // answer then (or a turn upright on the size class change) set the
        // inner display upright under a phone held sideways.
        if isDuo { return true }
        // Any other iPhone keeps its phone rules: a Pro Max held sideways
        // reports regular width too, and is still a phone (see PhoneWidth).
        return false
    }

    static let isDuo: Bool = {
        #if targetEnvironment(simulator)
        // BINY_DEV_DUO: an iPad simulator stands in for the Duo opened out.
        if ProcessInfo.processInfo.environment["BINY_DEV_DUO"] != nil { return true }
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
        #else
        var info = utsname()
        uname(&info)
        let model = withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
        #endif
        return model == "iPhone19,4"
    }()

    /// The window's width class changed (an iPhone Duo folded or opened):
    /// UIKit asks again what it may show. Folded back to the outer display,
    /// a phone held sideways turns upright unless a page allows otherwise.
    static func sizeClassChanged() {
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            noteChange(in: scene)
            if !isFree(scene), mask == .portrait {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait))
            }
        }
    }

    /// Full-screen Computer pages on show (appeared and not yet gone).
    /// Their onDisappear only hands the orientation back once none is.
    static var screenPagesShown = 0

    static func describe(_ m: UIInterfaceOrientationMask) -> String {
        switch m {
        case .portrait: return "portrait"
        case .landscape: return "landscape"
        case .landscapeRight: return "landscapeRight"
        case .landscapeLeft: return "landscapeLeft"
        case .allButUpsideDown: return "allButUpsideDown"
        case .all: return "all"
        default: return "\(m.rawValue)"
        }
    }

    static func allow(_ m: UIInterfaceOrientationMask) {
        guard m != mask else { return }
        Log.view.info("orientation: allow \(describe(m)) (was \(describe(mask)))")
        mask = m
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            noteChange(in: scene)
            // Back to portrait-only: a phone lying on its side turns
            // upright now rather than on its next move. Not a free window:
            // an open Duo stays the way it is held.
            if m == .portrait, !isFree(scene) {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait))
            }
        }
    }

    /// Every controller on show re-answers, the presented one included: a
    /// full-screen cover is what UIKit asks, not the root beneath it.
    private static func noteChange(in scene: UIWindowScene) {
        for window in scene.windows {
            var vc = window.rootViewController
            while let v = vc {
                v.setNeedsUpdateOfSupportedInterfaceOrientations()
                vc = v.presentedViewController
            }
        }
    }

    /// Whether the window is wider than tall right now, read from the
    /// scene's bounds rather than a size class a view may still hold from
    /// before the turn (or an orientation, which an iPhone Duo's inner
    /// display, landscape by nature, does not report as the shape).
    static var isSideways: Bool {
        guard let b = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.windows.first?.bounds }).first else { return false }
        return b.width > b.height
    }

    /// Turn the interface now, whatever the phone's rotation lock says: the
    /// rotate button on the Mac screen, and screenshot runs on a simulator
    /// nobody rotates.
    static func request(_ m: UIInterfaceOrientationMask) {
        Log.view.info("orientation: request \(describe(m)) (sideways \(isSideways))")
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) where !isFree(scene) {
            noteChange(in: scene)
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: m)) { err in
                NSLog("[OrientationLock] request failed: %@", err.localizedDescription)
            }
        }
    }
}

/// The app's window, for code that sizes things outside a view's layout.
/// Not `UIScreen.main`: an iPhone Duo has two displays, and the window is
/// on whichever one is in use.
@MainActor
enum AppWindow {
    static var current: UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.lazy.compactMap(\.keyWindow).first ?? scenes.lazy.compactMap(\.windows.first).first
    }
    static var size: CGSize { current?.bounds.size ?? CGSize(width: 393, height: 852) }
    static var scale: CGFloat { current?.traitCollection.displayScale ?? 3 }
}

import SwiftUI

/// A phone stays a phone on its side. A Pro Max or Plus held sideways
/// reports regular width, which switched the chats to the iPad's two
/// columns: the conversation on screen went, the field with it, and turning
/// back rebuilt the whole page (Discord: shizuku-keop). Below the root,
/// every iPhone but the Duo is compact; an iPad and the Duo keep the real
/// width class.
struct PhoneWidth: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass

    static let applies = UIDevice.current.userInterfaceIdiom == .phone && !OrientationLock.isDuo

    func body(content: Content) -> some View {
        content.environment(\.horizontalSizeClass, Self.applies ? .compact : sizeClass)
    }
}
