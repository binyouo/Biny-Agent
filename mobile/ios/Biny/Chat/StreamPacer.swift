// How hard a streaming reply may work the main thread. Every redraw of a
// reply still being written lays it out again, and a long reply on an older
// phone took the main thread whole: keys typed into the composer while a
// task ran waited behind it (Discord: yaoqianxuL, iOS 18 over the relay).
// While someone types, or the main thread is already busy, the reply redraws
// a few times a second and its characters stop fading in one by one; the
// rest of the time it streams as before.

import Foundation

@MainActor
enum StreamPacer {
    /// The usual pace of a streaming reply's redraws.
    static let normal: TimeInterval = 0.033
    /// The pace when the text is let out between redraws (ProseFlow): they
    /// need not come as often as it moves.
    static let flowing: TimeInterval = 0.1
    /// The pace while the user types or the main thread is loaded.
    static let held: TimeInterval = 0.25

    private static var typedAt: TimeInterval = -.infinity
    /// Keys typed within this long ago hold the reply back.
    private static let typingWindow: TimeInterval = 1.2

    /// A key went into a composer.
    static func noteTyping() {
        typedAt = ProcessInfo.processInfo.systemUptime
        installMeter()
    }

    /// How long a streaming reply waits between redraws now.
    static var interval: TimeInterval { holding ? held : ProseFlow.enabled && !PlainEffects.now ? flowing : normal }

    /// Redraw sparingly and show the reply as it is, without the fade-in.
    static var holding: Bool {
        installMeter()
        return ProcessInfo.processInfo.systemUptime - typedAt < typingWindow || loaded
    }

    // MARK: main-thread load

    /// The main run loop was busy for most of the last moments: held from
    /// above `enter` until it falls under `leave`, so it does not flap.
    private static var loaded = false
    private static let enter = 0.7
    private static let leave = 0.4
    private static var busySince: TimeInterval = 0
    private static var busy: TimeInterval = 0
    private static var windowStart: TimeInterval = 0
    private static let window: TimeInterval = 0.3
    private static var installed = false

    private static func installMeter() {
        guard !installed else { return }
        installed = true
        let now = ProcessInfo.processInfo.systemUptime
        windowStart = now
        busySince = now
        let activities = CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue
        let observer = CFRunLoopObserverCreateWithHandler(nil, activities, true, Int.max) { _, activity in
            MainActor.assumeIsolated { tick(activity) }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }

    private static func tick(_ activity: CFRunLoopActivity) {
        let now = ProcessInfo.processInfo.systemUptime
        if activity == .afterWaiting {
            busySince = now
            return
        }
        busy += now - busySince
        let span = now - windowStart
        guard span >= window else { return }
        let share = busy / span
        loaded = loaded ? share > leave : share > enter
        busy = 0
        windowStart = now
    }
}
