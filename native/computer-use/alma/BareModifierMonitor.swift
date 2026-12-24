import AppKit
import CoreGraphics
import Foundation

/// "Double modifier" hotkey detector — Alma's equivalent of Codex's
/// `bare-modifier-monitor` helper binary. Detects either:
///   - both left + right of a modifier going down simultaneously, OR
///   - the same side tapped twice within 350ms
/// and fires an `appshot.monitor` event with `{type: "down", hotkey}`.
///
/// Threading model (the important part — earlier versions hung the daemon
/// because we called `CGEvent.tapCreate` from a serial DispatchQueue worker
/// that had no CFRunLoop, and that combination intermittently blocks
/// indefinitely waiting for a runloop the kernel can't deliver into):
///   - On first use, we lazily spin up `MonitorThread` — a dedicated
///     Thread that runs `CFRunLoopRun()` forever, kept alive by a no-op
///     run-loop source. All `CGEvent.tapCreate`, `tapEnable`,
///     `CFRunLoopAddSource`, `invalidate` calls execute *on that thread*
///     via `CFRunLoopPerformBlock` + `CFRunLoopWakeUp`. They're guaranteed
///     to have a working runloop in their thread-local context.
///   - The Daemon's `appshot_monitor_start` handler now submits the work
///     and returns immediately — no synchronous wait, no chance of stalling
///     the daemon's read pump. State (success / error) is reported back
///     out-of-band through the same `appshot.monitor` event channel
///     ("ready" or "error" events) so the renderer can react.
///
/// Side-of-modifier detection uses CGEvent's device-dependent flag bits
/// (kCGEventFlagMaskLeft*/Right*, lower 16 bits of CGEventFlags) which
/// expose left/right separately. The device-independent `.maskCommand`
/// only tells us "some command is down", not which side.
final class BareModifierMonitor {
    enum Hotkey: String {
        case doubleCommand = "DoubleCommand"
        case doubleOption  = "DoubleOption"
        case doubleShift   = "DoubleShift"
        // Both sides held together only: no double-tap fallback, for people
        // who tap a modifier twice in normal typing (Discord: Lutra.x).
        case bothCommand   = "BothCommand"
        case bothOption    = "BothOption"
        case bothShift     = "BothShift"

        var chordOnly: Bool {
            switch self {
            case .bothCommand, .bothOption, .bothShift: return true
            default: return false
            }
        }
    }

    static let shared = BareModifierMonitor()

    /// 350ms — feels deliberate yet quick. Matches macOS's "double-tap
    /// shift for caps" ballpark.
    private let doubleTapWindow: TimeInterval = 0.35

    /// Cooldown after firing "down" to avoid double-fires on held keys.
    private let cooldown: TimeInterval = 0.5

    // State protected by `stateLock`. Only the monitor thread mutates the
    // CG-related pieces (eventTap, runLoopSource); other threads only read
    // currentHotkey and submit work blocks via the monitor thread's runloop.
    private let stateLock = NSLock()
    private var currentHotkey: Hotkey?
    private var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?

    // Per-side latches reconstructed from device-dependent flag bits.
    // Touched only on the monitor thread (where the tap callback fires),
    // so no lock needed.
    private var leftDown = false
    private var rightDown = false
    private var firstTapAt: Date?
    private var lastFireAt: Date?

    // Monitor-thread infrastructure.
    private var monitorRunLoop: CFRunLoop?
    private var monitorRunLoopSourceKeepalive: CFRunLoopSource?
    private var monitorThread: Thread?
    private let monitorReadyGate = DispatchSemaphore(value: 0)

    // Device-dependent CGEvent flag bits (lower 16 bits). Stable across
    // macOS releases — confirmed in WebKit, Chromium, Karabiner.
    private static let bitLeftShift:   UInt64 = 0x00000002
    private static let bitRightShift:  UInt64 = 0x00000004
    private static let bitLeftCmd:     UInt64 = 0x00000008
    private static let bitRightCmd:    UInt64 = 0x00000010
    private static let bitLeftOption:  UInt64 = 0x00000020
    private static let bitRightOption: UInt64 = 0x00000040

    func isSupported() -> Bool {
        return AXIsProcessTrusted()
    }

    func currentHotkeyName() -> String? {
        stateLock.lock(); defer { stateLock.unlock() }
        return currentHotkey?.rawValue
    }

    /// Start or switch the active hotkey. Returns immediately — the actual
    /// CGEventTap work runs asynchronously on the monitor thread. The
    /// `appshot.monitor` channel receives a `ready` event on success or
    /// `error` on failure (see emitReady / emitError). `nil` disables.
    @discardableResult
    func start(hotkey: Hotkey?) -> (started: Bool, error: String?) {
        guard isSupported() else { return (false, "Accessibility permission not granted") }

        // Bring up the monitor thread on first use. After it's up,
        // `monitorRunLoop` is non-nil and all subsequent ops hop onto it.
        ensureMonitorThread()
        guard let rl = monitorRunLoop else {
            return (false, "Failed to start Appshots monitor thread")
        }

        // Hop the actual work to the monitor thread — fire-and-forget.
        // The handler can return immediately to the socket without
        // stalling on tap creation.
        let target = hotkey
        CFRunLoopPerformBlock(rl, CFRunLoopMode.commonModes.rawValue) { [weak self] in
            self?.applyHotkeyOnMonitorThread(target)
        }
        CFRunLoopWakeUp(rl)
        return (true, nil)
    }

    func stop() {
        guard let rl = monitorRunLoop else { return }
        CFRunLoopPerformBlock(rl, CFRunLoopMode.commonModes.rawValue) { [weak self] in
            self?.teardownTapOnMonitorThread()
        }
        CFRunLoopWakeUp(rl)
    }

    // MARK: - Monitor thread lifecycle

    private func ensureMonitorThread() {
        stateLock.lock()
        let alreadyUp = monitorThread != nil
        stateLock.unlock()
        if alreadyUp { return }

        let t = Thread { [weak self] in
            self?.monitorThreadMain()
        }
        t.name = "alma-appshot-monitor"
        stateLock.lock()
        monitorThread = t
        stateLock.unlock()
        t.start()
        // Wait briefly so the runloop reference is published before the
        // first start() call tries to use it. 1s is plenty; the thread
        // signals as soon as it has the runloop + keepalive source.
        _ = monitorReadyGate.wait(timeout: .now() + 1.0)
    }

    private func monitorThreadMain() {
        let rl = CFRunLoopGetCurrent()!
        // A no-op source keeps the runloop alive when there's no tap
        // attached — without one, CFRunLoopRun() returns immediately as
        // soon as we invalidate the tap, and we'd have to rebuild the
        // thread on every start/stop cycle.
        var ctx = CFRunLoopSourceContext()
        ctx.version = 0
        let keepalive = CFRunLoopSourceCreate(kCFAllocatorDefault, 0, &ctx)
        if let keepalive = keepalive {
            CFRunLoopAddSource(rl, keepalive, CFRunLoopMode.commonModes)
        }

        stateLock.lock()
        monitorRunLoop = rl
        monitorRunLoopSourceKeepalive = keepalive
        stateLock.unlock()
        monitorReadyGate.signal()

        // Run forever. start/stop submit blocks via CFRunLoopPerformBlock.
        CFRunLoopRun()
    }

    // MARK: - On-monitor-thread tap management

    private func applyHotkeyOnMonitorThread(_ hotkey: Hotkey?) {
        // Tear down any existing tap first.
        teardownTapOnMonitorThread()

        guard let hk = hotkey else {
            stateLock.lock()
            currentHotkey = nil
            stateLock.unlock()
            return
        }

        // Subscribe to flagsChanged AND the tap-disabled notifications.
        // macOS auto-disables a tap when it observes the callback running
        // too long, or if some system-level state demands it. Without
        // handling the disabled event, the hotkey would silently stop
        // working until alma is restarted — exactly the "occasionally
        // the hotkey doesn't work" symptom the user is hitting.
        let mask: CGEventMask =
            (1 << CGEventType.flagsChanged.rawValue) |
            (1 << CGEventType.tapDisabledByTimeout.rawValue) |
            (1 << CGEventType.tapDisabledByUserInput.rawValue)
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, userInfo in
                guard let userInfo = userInfo else { return Unmanaged.passRetained(event) }
                let m = Unmanaged<BareModifierMonitor>.fromOpaque(userInfo).takeUnretainedValue()
                if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    m.handleTapDisabled(type: type)
                } else {
                    m.handle(type: type, flags: event.flags)
                }
                return Unmanaged.passRetained(event)
            },
            userInfo: selfPtr
        ) else {
            emitError("CGEvent.tapCreate returned nil — Accessibility not granted to Biny Computer Use, or a higher-priority tap claimed the slot")
            return
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        let rl = CFRunLoopGetCurrent()!
        CFRunLoopAddSource(rl, source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)

        stateLock.lock()
        currentHotkey = hk
        eventTap = tap
        runLoopSource = source
        leftDown = false; rightDown = false
        firstTapAt = nil; lastFireAt = nil
        stateLock.unlock()

        emitReady(hk)
    }

    private func teardownTapOnMonitorThread() {
        stateLock.lock()
        let tap = eventTap
        let source = runLoopSource
        eventTap = nil
        runLoopSource = nil
        currentHotkey = nil
        leftDown = false; rightDown = false
        firstTapAt = nil; lastFireAt = nil
        stateLock.unlock()

        if let tap = tap {
            CGEvent.tapEnable(tap: tap, enable: false)
        }
        if let source = source {
            CFRunLoopSourceInvalidate(source)
        }
    }

    // MARK: - Event emission

    private func emitReady(_ hk: Hotkey) {
        AppshotEvents.shared.broadcast(topic: "appshot.monitor", payload: [
            "type": "ready",
            "hotkey": hk.rawValue,
        ])
    }

    private func emitError(_ msg: String) {
        FileHandle.standardError.write(Data("[appshot-monitor] \(msg)\n".utf8))
        AppshotEvents.shared.broadcast(topic: "appshot.monitor", payload: [
            "type": "error",
            "message": msg,
        ])
    }

    // MARK: - Tap callback (runs on monitor thread)

    private func handle(type: CGEventType, flags: CGEventFlags) {
        guard type == .flagsChanged else { return }

        let hk: Hotkey? = {
            stateLock.lock(); defer { stateLock.unlock() }
            return currentHotkey
        }()
        guard let hk = hk else { return }

        let bits = flags.rawValue
        let (leftMask, rightMask): (UInt64, UInt64) = {
            switch hk {
            case .doubleCommand, .bothCommand: return (Self.bitLeftCmd,    Self.bitRightCmd)
            case .doubleOption, .bothOption:   return (Self.bitLeftOption, Self.bitRightOption)
            case .doubleShift, .bothShift:     return (Self.bitLeftShift,  Self.bitRightShift)
            }
        }()

        let nowLeft  = (bits & leftMask) != 0
        let nowRight = (bits & rightMask) != 0
        let leftPressed  =  nowLeft  && !leftDown
        let rightPressed =  nowRight && !rightDown

        leftDown = nowLeft
        rightDown = nowRight

        // Abort if any *other* modifier is down — the user is doing a real
        // shortcut, not arming Appshot.
        let otherMask: UInt64 = {
            let all = Self.bitLeftCmd | Self.bitRightCmd
                | Self.bitLeftOption | Self.bitRightOption
                | Self.bitLeftShift | Self.bitRightShift
            return all & ~(leftMask | rightMask)
        }()
        if (bits & otherMask) != 0 {
            firstTapAt = nil
            return
        }

        let now = Date()
        if let last = lastFireAt, now.timeIntervalSince(last) < cooldown {
            if !nowLeft && !nowRight { lastFireAt = nil }
            return
        }

        // Fire on first observation of *both* sides being down
        // simultaneously — Codex's primary "press both ⌘ keys" gesture.
        if nowLeft && nowRight {
            fire(hk)
            firstTapAt = nil
            return
        }

        if hk.chordOnly {
            firstTapAt = nil
            return
        }

        // Fall-back: double-tap of either side within `doubleTapWindow`.
        if leftPressed || rightPressed {
            if let first = firstTapAt, now.timeIntervalSince(first) <= doubleTapWindow {
                fire(hk)
                firstTapAt = nil
            } else {
                firstTapAt = now
            }
        }

        if let first = firstTapAt, now.timeIntervalSince(first) > doubleTapWindow {
            firstTapAt = nil
        }
    }

    /// macOS disables the tap when our callback runs too long OR when the
    /// system decides it's misbehaving. Re-enable it so the hotkey
    /// keeps working through long pauses, sleep/wake cycles, etc.
    private func handleTapDisabled(type: CGEventType) {
        FileHandle.standardError.write(
            Data("[appshot-monitor] tap disabled (\(type == .tapDisabledByTimeout ? "timeout" : "user-input")) — re-enabling\n".utf8)
        )
        // Re-enable from the same thread that owns the tap.
        stateLock.lock()
        let tap = eventTap
        stateLock.unlock()
        if let tap = tap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
    }

    private func fire(_ hk: Hotkey) {
        lastFireAt = Date()
        // Hop off the tap callback (runs on the monitor thread's runloop)
        // so subscribers can do whatever, including grabbing locks the
        // callback holds.
        //
        // CRITICAL: capture the user's frontmost window NOW, at the
        // exact instant the hotkey fires. Sending this data inline in
        // the 'down' event lets the main process skip a second daemon
        // round-trip AND avoids the race where focus changes between
        // hotkey press and frontmost query (e.g. alma starts coming
        // forward in the background, becomes frontmost, and we end
        // up appshotting ourselves). Excluding com.yetone.alma here
        // is belt + suspenders.
        DispatchQueue.global(qos: .userInitiated).async {
            var payload: [String: Any] = [
                "type": "down",
                "hotkey": hk.rawValue,
            ]
            if let front = Appshot.frontmostWindow(excludeBundleId: "com.biny.desktop") {
                payload["frontmost"] = front.toDict()
            }
            AppshotEvents.shared.broadcast(topic: "appshot.monitor", payload: payload)
        }
    }
}
