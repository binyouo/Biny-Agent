import SwiftUI
import UIKit

/// What the first chat of a launch stopped to make, made while nobody waits
/// for it. The first symbol opens the system's symbol catalogue, the first
/// text view loads TextKit, and the first page with a bar at its foot put
/// the keyboard's guide into the window and laid the whole window out for
/// it, all inside the frame the page was to slide in (postmortem/467).
@MainActor
enum FirstUse {
    private static var begun = false

    /// Once a launch, from the root view.
    static func ready() async {
        guard !begun else { return }
        begun = true
        if UIApplication.shared.applicationState != .active {
            for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification).map({ _ in }) { break }
        }
        symbols()
        // The list's own first frames come before this.
        try? await Task.sleep(for: .milliseconds(700))
        guard let window, await atRest(window, { _ = KeyboardGuideTracker.install(in: window) }) else { return }
        // A page opened meanwhile has made its own.
        guard !PastingTextView.made else { return }
        _ = await atRest(window, textView)
    }

    static var window: UIWindow? {
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }

    /// A step on its own turn of the run loop: not while a list is under a
    /// finger or still sliding, nor under a sheet. Whoever keeps one open
    /// for long has the page itself do it, as before.
    static func atRest(_ window: UIWindow, _ step: @escaping @MainActor () -> Void) async -> Bool {
        for _ in 0..<20 {
            let done = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
                RunLoop.main.perform(inModes: [.default]) {
                    MainActor.assumeIsolated {
                        let clear = window.rootViewController?.presentedViewController == nil
                        if clear { step() }
                        done.resume(returning: clear)
                    }
                }
            }
            try? await Task.sleep(for: .milliseconds(done ? 250 : 500))
            if done { return true }
        }
        return false
    }

    /// Those of a chat's bars, its composer and the list's menus.
    nonisolated static let symbolNames = [
        "chevron.left", "chevron.down", "plus", "mic.fill", "arrow.up", "ellipsis", "keyboard.chevron.compact.down",
        "waveform", "stop.fill", "square.and.pencil", "xmark", "checkmark", "folder", "folder.badge.plus", "archivebox",
        "trash", "pencil", "star", "display", "desktopcomputer", "person.2", "person.2.fill", "magnifyingglass",
    ]

    /// Off the main thread: an image of a symbol may be made on any.
    private static func symbols() {
        Task.detached(priority: .utility) {
            let look = UIImage.SymbolConfiguration(pointSize: 17, weight: .medium)
            for name in symbolNames {
                _ = UIImage(systemName: name, withConfiguration: look)?.cgImage
            }
            // What a composer says it takes when pasted, asked of UIKit once.
            _ = ClipboardImagePaste.textAndImageTypeIdentifiers
        }
    }

    /// The composer's kind, given a word to lay out, and let go.
    private static func textView() {
        let view = PastingTextView()
        view.font = .preferredFont(forTextStyle: .body)
        view.isScrollEnabled = false
        view.text = "A"
        _ = view.sizeThatFits(CGSize(width: 200, height: 1000))
    }
}
