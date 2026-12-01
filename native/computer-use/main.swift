import Foundation
import AppKit
import ScreenCaptureKit
import Darwin
import ApplicationServices
import CoreGraphics
import Carbon.HIToolbox

let observations = ComputerObservations<AXUIElement>()
let stableElementRefs = StableElementRefs<AXUIElement>()
enum NativeObservationContext {
    @TaskLocal static var current: ComputerObservation<AXUIElement>?
}
func observedElements(_ pid: pid_t) -> [String: AXUIElement] {
    guard let snapshot = NativeObservationContext.current, snapshot.pid == pid else { return [:] }
    return snapshot.elements
}
let driverVersion = "native-1"
let linesPerPage: Double = 20
let startedAt = Date()

@MainActor final class AppshotMonitor {
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private(set) var hotkey: String = ""
    private(set) var lastCapturePath: String?
    private var modifierTaps = ModifierDoubleTap()
    private(set) var eventsSeen = 0
    private(set) var disableCount = 0
    private(set) var recoveredCount = 0
    private(set) var captureError: String?
    private var capturing = false
    var subscriber: NativeConnection?
    var captureOptions: [String: Any] = [:]
    private var monitorEpoch = 0
    let outputDir: String

    init() {
        let base = NSTemporaryDirectory() + "biny-appshots"
        try? FileManager.default.createDirectory(atPath: base, withIntermediateDirectories: true)
        chmod(base, 0o700)
        outputDir = base
    }

    var isArmed: Bool { tap != nil }
    var isLive: Bool {
        guard let tap, let source else { return false }
        return CGEvent.tapIsEnabled(tap: tap) && CFRunLoopContainsSource(CFRunLoopGetMain(), source, .commonModes)
    }

    func arm(_ spec: HotkeySpec, raw: String) -> Bool {
        disarm()
        hotkey = raw
        let mask = (CGEventMask(1) << CGEventType.keyDown.rawValue)
                 | (CGEventMask(1) << CGEventType.flagsChanged.rawValue)
        guard let tap = CGEvent.tapCreate(
            tap: .cgAnnotatedSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                let monitor = Unmanaged<AppshotMonitor>.fromOpaque(refcon).takeUnretainedValue()
                monitor.handle(type: type, event: event)
                return Unmanaged.passUnretained(event)
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else { return false }
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
        self.source = source
        return true
    }

    func disarm() {
        monitorEpoch += 1; subscriber = nil; captureOptions = [:]
        if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        tap = nil; source = nil; modifierTaps = ModifierDoubleTap()
    }

    fileprivate func handle(type: CGEventType, event: CGEvent) {
        eventsSeen += 1
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            disableCount += 1
            if let tap {
                CGEvent.tapEnable(tap: tap, enable: true)
                if CGEvent.tapIsEnabled(tap: tap) { recoveredCount += 1 }
            }
            return
        }
        guard let spec = parseHotkey(hotkey) else { return }
        if let bare = spec.bareModifier {
            let modifiers: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]
            let flags = event.flags.intersection(modifiers)
            if modifierTaps.update(pressed: flags.contains(bare), both: spec.bothHeld(in: event.flags), interrupted: type == .keyDown || !flags.isSubset(of: bare), now: ProcessInfo.processInfo.systemUptime) { fire() }
            return
        }
        guard type == .keyDown, event.getIntegerValueField(.keyboardEventKeycode) == Int64(spec.keyCode ?? 0) else { return }
        let relevant: CGEventFlags = [.maskCommand, .maskControl, .maskAlternate, .maskShift]
        guard event.flags.intersection(relevant) == spec.flags else { return }
        fire()
    }

    private func fire() {
        let id = UUID().uuidString, epoch = monitorEpoch, destination = subscriber, options = captureOptions
        if let destination { reply(destination, ["event": "appshot", "data": ["type": "starting", "id": id]]) }
        Task { [weak self] in
            guard let self else { return }
            do {
                let data = try await self.captureFrontmost(options)
                if epoch != self.monitorEpoch { if let file = data["path"] as? String { try? FileManager.default.removeItem(atPath: file) }; return }
                if let destination {
                    if reply(destination, ["event": "appshot", "data": ["type": "captured", "id": id, "data": data]]) {
                        self.sendDeferredContext(data, id: id, destination: destination)
                    } else if let file = data["path"] as? String { try? FileManager.default.removeItem(atPath: file) }
                }
            } catch {
                self.captureError = error.localizedDescription
                if epoch == self.monitorEpoch, let destination { reply(destination, ["event": "appshot", "data": ["type": "failed", "id": id, "error": error.localizedDescription]]) }
            }
        }
    }

    func captureFrontmost(_ args: [String: Any]) async throws -> [String: Any] {
        guard !capturing else { throw NSError(domain: "appshot", code: 69, userInfo: [NSLocalizedDescriptionKey: "appshot_capture_busy"]) }
        capturing = true; defer { capturing = false }
        if args["wait_frontmost"] as? Bool == true {
            let deadline = Date().addingTimeInterval(1.2), excluded = args["exclude_bundles"] as? [String] ?? []
            while excluded.contains(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "") && Date() < deadline { try await Task.sleep(nanoseconds: 20_000_000) }
        }
        guard let front = NSWorkspace.shared.frontmostApplication,
              front.processIdentifier != getpid(), let bundle = front.bundleIdentifier else {
            throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey: "appshot_frontmost_unavailable"])
        }
        if let expected = args["expected_bundle"] as? String, expected != bundle {
            throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey: "appshot_frontmost_changed"])
        }
        if (args["exclude_bundles"] as? [String] ?? []).contains(bundle) {
            throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey: "appshot_application_excluded"])
        }
        let pid = front.processIdentifier
        guard let window = windowNumberForApp(Int(pid)) else {
            throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey: "appshot_no_window"])
        }
        let out = outputDir + "/appshot-\(UUID().uuidString).jpg"
        let result = try await captureAppshotSnapshot(screenshot: {
            await captureObservation(timeout: 3, describeError: { $0.localizedDescription }) {
                try await screenshot(["out": out, "pid": Int(pid), "window_id": window, "max_width": args["max_width"] ?? 1280])
            }
        }, validateTarget: {
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid && windowNumberForApp(Int(pid)) == window
        }, collectContext: {
            var details: [String: Any] = ["windowId": window, "appName": front.localizedName ?? bundle]
            if args["include_ax"] as? Bool == true {
                if args["async_context"] as? Bool == true { details["axPending"] = true }
                else { details.merge(await self.collectAppshotContext(pid: pid, window: window)) { _, new in new } }
            }
            if let icon = appshotIconDataURL(front.icon) { details["appIcon"] = icon }
            return details
        }, discard: { try? FileManager.default.removeItem(atPath: out) })
        chmod(out, 0o600)
        lastCapturePath = out; captureError = nil
        Task { try? await Task.sleep(nanoseconds: 300_000_000_000); try? FileManager.default.removeItem(atPath: out) }
        return result.merging(["bundleId": bundle, "pid": Int(pid)]) { _, new in new }
    }

    private func collectAppshotContext(pid: pid_t, window: Int) async -> [String: Any] {
        guard axTrusted() else { return ["axError": "accessibility_not_granted"] }
        let tree = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: collectAccessibility(pid: pid, maxDepth: 6, limit: 200, timeout: 3, interactiveOnly: false, windowId: window))
            }
        }
        guard tree.4 else { return ["axError": "accessibility_timeout"] }
        let text = String(data: (try? JSONSerialization.data(withJSONObject: tree.0)) ?? Data(), encoding: .utf8) ?? ""
        var details: [String: Any] = ["axText": String(text.prefix(24000))]
        if let warning = accessibilityObservationWarning(finished: true, maxDepth: 6, interactiveOnly: false, visibleCount: tree.0.count, rawCount: tree.1.count, wakeupAttempts: tree.2, issues: tree.5) { details["axError"] = warning }
        return details
    }

    func sendDeferredContext(_ captured: [String: Any], id: String, destination: NativeConnection) {
        guard captured["axPending"] as? Bool == true, let pid = captured["pid"] as? Int, let window = captured["windowId"] as? Int else { return }
        Task { [weak self] in
            guard let self else { return }
            let data = await self.collectAppshotContext(pid: pid_t(pid), window: window)
            reply(destination, ["event": "appshot", "data": ["type": "context", "id": id, "data": data]])
        }
    }
}

let appshotMonitor = MainActor.assumeIsolated { AppshotMonitor() }

let nativeIntents: [String: (bundle: String, url: (String?) -> String?)] = [
    "play_song":                  ("com.netease.163music", { id in id.map { "orpheus://song/?id=\($0)" } }),
    "play_playlist":              ("com.netease.163music", { id in id.map { "orpheus://playlist/?id=\($0)" } }),
    "netease_route":              ("com.netease.163music", { name in name.map { "orpheus://route/\($0)" } }),
    "play_daily_recommendation":  ("com.netease.163music", { _ in "orpheus://route/dailyRecommend" }),
    "open_history_recommend":     ("com.netease.163music", { _ in "orpheus://route/historyRecommend" }),
    "open_music_url":             ("com.apple.Music", { url in url }),
    "play_spotify_uri":           ("com.spotify.client", { uri in uri }),
    "compose_mail":               ("com.apple.mail", { mailto in mailto }),
]

let knownNeteaseRoutes = ["dailyRecommend", "historyRecommend", "historyPlaylist", "styleRecommend",
                          "similarArtist", "ranking", "playlist", "album", "artist", "albumlist",
                          "musicDesktop", "localMusic", "login"]

let lensOverlay = MainActor.assumeIsolated { LensOverlay() }
var lensEnabled = true
var lastIndicatorOutcome = "none"
let observationDiffs = ObservationDiffStore()

let actionCursor = ActionCursor()

func noteActionPoint(_ args: [String: Any], _ point: CGPoint?, symbol: String?, action: ActionCursor.Action = .click) {
    lastIndicatorOutcome = !lensEnabled ? "disabled" : ((args["show_cursor"] as? Bool ?? true) ? "shown" : "suppressed")
    let observation = NativeObservationContext.current
    let pid = (args["pid"] as? Int) ?? observation.map { Int($0.pid) }
    let windowID = (args["window_id"] as? Int) ?? observation?.windowID
    let owner = (args["client_id"] as? String) ?? observation?.owner ?? "direct-cli"
    guard lensEnabled, args["show_cursor"] as? Bool ?? true else {
        actionCursor.clear(pid: pid, windowID: windowID)
        DispatchQueue.main.async { lensOverlay.hide(); windowMirrors.hideIndicators() }
        return
    }
    let target: CGPoint?
    if let pid, let windowID, windowID > 0 { target = actionCursor.mark(pid: pid, windowID: windowID, owner: owner, point: point, action: action, symbol: symbol) }
    else { target = point }
    guard let target else { return }
    DispatchQueue.main.async {
        lensOverlay.show(at: target, action: action, symbol: symbol, pid: pid, windowID: windowID)
        if let pid, let windowID { windowMirrors.updateIndicator(pid: pid, windowID: windowID) }
    }
}

func actionPoint(_ args: [String: Any], element: AXUIElement?) -> CGPoint? {
    if let x = args["x"] as? Double, let y = args["y"] as? Double { return CGPoint(x: x, y: y) }
    if let element, let frame = axFrame(element) {
        return CGPoint(x: frame["x"]! + frame["w"]! / 2, y: frame["y"]! + frame["h"]! / 2)
    }
    return nil
}

func canArmEventTap() -> String {
    var perPidHits = 0, sessionHits = 0
    for _ in 0..<3 {
        let r = tryArmEventTapOnce()
        if r == "per-pid" { perPidHits += 1 }
        if r != "none" { sessionHits += 1 }
    }
    if perPidHits == 3 { return "per-pid" }
    if perPidHits == 0 && sessionHits == 3 { return "session-only" }
    if sessionHits == 0 { return "none" }
    return "intermittent(per-pid \(perPidHits)/3)"
}

private func tryArmEventTapOnce() -> String {
    let mask = CGEventMask(1) << CGEventType.leftMouseDown.rawValue
    let callback: CGEventTapCallBack = { _, _, event, _ in Unmanaged.passUnretained(event) }
    let perPid = CGEvent.tapCreateForPid(
        pid: getpid(), place: .headInsertEventTap, options: .defaultTap,
        eventsOfInterest: mask, callback: callback, userInfo: nil
    )
    let session = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
        eventsOfInterest: mask, callback: callback, userInfo: nil
    )
    for tap in [perPid, session].compactMap({ $0 }) {
        CGEvent.tapEnable(tap: tap, enable: false)
        CFMachPortInvalidate(tap)
    }
    if perPid != nil { return "per-pid" }
    if session != nil { return "session-only" }
    return "none"
}

func axTrusted() -> Bool { return AXIsProcessTrusted() }
func axNotGranted() -> NSError {
    NSError(domain: "ax", code: 1, userInfo: [NSLocalizedDescriptionKey:
        "ax_not_granted: 辅助功能权限没有授予「Biny Computer Use」。"
        + "请打开 系统设置 → 隐私与安全性 → 辅助功能，启用「Biny Computer Use」后重试。"
        + "（macOS 每次新构建都会重置这项授权，重装或改代码后需要重新勾选。）"])
}
func screenRecordingMissing() -> NSError {
    NSError(domain: "capture", code: 1, userInfo: [NSLocalizedDescriptionKey:
        "screen_recording_not_granted: 屏幕录制权限没有授予「Biny Computer Use」。"
        + "请打开 系统设置 → 隐私与安全性 → 屏幕录制与系统录音，启用「Biny Computer Use」后重试。"])
}

func screenTrusted() -> Bool { return CGPreflightScreenCaptureAccess() }

func axApp(_ pid: pid_t) -> AXUIElement {
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 1.0)
    return element
}
func axCopy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value
}
func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    return axCopy(element, attribute) as? String
}
func axFrame(_ element: AXUIElement) -> [String: Double]? {
    guard let position = axCopy(element, kAXPositionAttribute as String) else { return nil }
    return observationFrame(position: position, size: axCopy(element, kAXSizeAttribute as String))
}
func axChildren(_ element: AXUIElement) -> [AXUIElement] {
    return axElementArray(axCopy(element, kAXChildrenAttribute as String)) ?? []
}

func axObservedChildren(_ element: AXUIElement) -> AXChildrenRead<AXUIElement> {
    var raw: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &raw)
    return classifyAXChildren(status: status, values: axElementArray(raw))
}

func axObservationActions(_ element: AXUIElement) -> [String]? {
    var raw: CFArray?
    return AXUIElementCopyActionNames(element, &raw) == .success ? raw as? [String] : nil
}

func axObservationElement(_ element: AXUIElement, ref: String, role: String, actions: [String]?, children: [AXUIElement]?) -> [String: Any] {
    observationElement(ref: ref, role: role, read: { axCopy(element, $0) }, readTitleElementValue: { raw in
        observationTitleElementValue(raw) { linked in
            AXUIElementSetMessagingTimeout(linked, 0.5)
            return axCopy(linked, kAXValueAttribute as String)
        }
    }, actions: { actions }, childrenCount: children?.count, frame: { axFrame(element) })
}

func axWalk(children: [AXUIElement], interactiveOnly: Bool, depth: Int, maxDepth: Int, limit: Int, counter: inout Int, table: inout [String: AXUIElement], out: inout [[String: Any]], deadline: Date, issues: inout AXTraversalIssues) {
    guard depth <= maxDepth, !children.isEmpty else { return }
    for child in children {
        guard issues.permitsVisit(count: counter, limit: limit, now: Date(), deadline: deadline) else { return }
        AXUIElementSetMessagingTimeout(child, 0.5)
        counter += 1
        let ref = "e\(counter)"
        table[ref] = child
        let role = axString(child, kAXRoleAttribute as String) ?? ""
        let descendants: [AXUIElement]?
        switch axObservedChildren(child) {
        case .available(let values): descendants = values
        case .unsupported: descendants = nil
        case .failed: descendants = nil; issues.failedChildren += 1
        }
        let actions = axObservationActions(child)
        let visible = observationElementVisible(role: role, actions: actions, interactiveOnly: interactiveOnly, interactiveRoles: interactiveRoles)
        out.append(visible ? axObservationElement(child, ref: ref, role: role, actions: actions, children: descendants) : ["ref": ref, "role": role])
        if let descendants {
            axWalk(children: descendants, interactiveOnly: interactiveOnly, depth: depth + 1, maxDepth: maxDepth, limit: limit, counter: &counter, table: &table, out: &out, deadline: deadline, issues: &issues)
        }
    }
}

func resolvePid(_ parameters: [String: Any], fallbackPid: pid_t? = nil) throws -> pid_t {
    if let pid = parameters["pid"] as? Int { return pid_t(pid) }
    if let fallbackPid { return fallbackPid }
    if let ref = parameters["ref"] as? String, let pid = pidForRef(ref) { return pid }
    if let bundle = parameters["bundle"] as? String {
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first { return app.processIdentifier }
        if parameters["auto_launch"] as? Bool == false {
            throw NSError(domain: "app", code: 3, userInfo: [NSLocalizedDescriptionKey:
                "app_not_running: \(bundle) 没在运行，而这次显式要求 auto_launch=false。先自己起一个，或去掉这个参数让它后台自启。"])
        }
        guard let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else {
            throw NSError(domain: "app", code: 1, userInfo: [NSLocalizedDescriptionKey: "app_not_installed: \(bundle)"])
        }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        let ready = DispatchSemaphore(value: 0)
        var launched: NSRunningApplication?
        NSWorkspace.shared.openApplication(at: appURL, configuration: config) { app, _ in
            launched = app
            ready.signal()
        }
        _ = ready.wait(timeout: .now() + 5)
        if let launched { return launched.processIdentifier }
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first { return app.processIdentifier }
        throw NSError(domain: "app", code: 1, userInfo: [NSLocalizedDescriptionKey: "app_launch_failed: \(bundle) 没能在 5 秒内起来"])
    }
    throw NSError(domain: "app", code: 64, userInfo: [NSLocalizedDescriptionKey: "app_not_found: missing pid/bundle"])
}

private let setWindowLocationFn: (@convention(c) (CGEvent, CGPoint) -> Void)? = {
    guard let handle = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_NOW),
          let symbol = dlsym(handle, "CGEventSetWindowLocation") else { return nil }
    return unsafeBitCast(symbol, to: (@convention(c) (CGEvent, CGPoint) -> Void).self)
}()

func prepareMouseEvent(_ pid: pid_t, _ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, clickState: Int64 = 1, windowID: Int? = nil) throws -> CGEvent {
    guard let windowID, let setLocation = setWindowLocationFn,
          let origin = windowScreenBounds(pid: Int(pid), windowID: windowID) else {
        throw NSError(domain: "input", code: 64, userInfo: [NSLocalizedDescriptionKey: "background_window_unavailable: exact window-local delivery is required; input was not dispatched"])
    }
    let event = try BackgroundInput.mouseEvent(pid: pid, windowID: windowID, type: type, point: point, button: button, clickState: clickState)
    setLocation(event, CGPoint(x: point.x - (origin["x"] ?? 0), y: point.y - (origin["y"] ?? 0)))
    return event
}

func postMouse(_ pid: pid_t, _ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, clickState: Int64 = 1, windowID: Int? = nil) throws {
    let event = try prepareMouseEvent(pid, type, point, button, clickState: clickState, windowID: windowID)
    try NativeInputDispatch.beginInput()
    event.postToPid(pid)
}

func postKey(_ pid: pid_t, keyCode: CGKeyCode, flags: CGEventFlags, global: Bool = false, windowID: Int? = nil) throws {
    if let windowID { try validateActiveInputTarget(pid, windowID, foreground: global) }
    let (down, up) = try keyboardEventPair { CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: $0) }
    down.flags = flags; up.flags = flags
    try NativeInputDispatch.beginInput()
    if global { down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap) }
    else { down.postToPid(pid); up.postToPid(pid) }
}
func postUnicode(_ pid: pid_t, _ text: String, windowID: Int? = nil) throws {
    for scalar in text.unicodeScalars {
        if let windowID { try validateActiveInputTarget(pid, windowID, foreground: false) }
        let units = Array(String(scalar).utf16)
        let (down, up) = try keyboardEventPair { CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: $0) }
        units.withUnsafeBufferPointer { buffer in
            down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
            up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
        }
        try NativeInputDispatch.beginInput()
        down.postToPid(pid); up.postToPid(pid)
    }
}

typealias AXGetWindowFn = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
let axWindowIdFn: AXGetWindowFn? = {
    guard let handle = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY),
          let symbol = dlsym(handle, "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: AXGetWindowFn.self)
}()

func axWindow(pid: pid_t, matching windowId: Int) -> AXUIElement? {
    guard let lookup = axWindowIdFn,
          let windows = axElementArray(axCopy(axApp(pid), kAXWindowsAttribute as String)) else { return nil }
    for window in windows {
        var id: CGWindowID = 0
        if lookup(window, &id) == .success, Int(id) == windowId { return window }
    }
    return nil
}

func activateViaAppleEvents(_ bundleId: String) -> String? {
    guard !bundleId.isEmpty else { return "bundle_unknown" }
    var result: String? = "timeout_waiting_for_app"
    let done = DispatchSemaphore(value: 0)
    let thread = Thread {
        let script = NSAppleScript(source: "tell application id \"\(bundleId)\" to activate")
        var error: NSDictionary?
        _ = script?.executeAndReturnError(&error)
        result = error.map { "\($0[NSAppleScript.errorNumber] ?? "?")" }
        done.signal()
    }
    thread.stackSize = 1 << 20
    thread.start()
    guard done.wait(timeout: .now() + 3) == .success else { return result }
    return result
}

func windowsForApp(_ pid: Int) throws -> [[String: Any]] {
    let app = axApp(pid_t(pid))
    var rawWindows: CFTypeRef?
    let readStatus = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &rawWindows)
    let windows = try windowListElements(readStatus, elements: axElementArray(rawWindows))
    let focused = axElementValue(axCopy(app, kAXFocusedWindowAttribute as String))
    var axEntries: [[String: Any]] = []
    if let windows {
        for (index, window) in windows.enumerated() {
            var windowID: CGWindowID = 0
            let identified = axWindowIdFn?(window, &windowID) == .success && windowID > 0
            var entry: [String: Any] = [
                "window_id": identified ? Int(windowID) : 0,
                "title": axString(window, kAXTitleAttribute as String) ?? "",
                "index": index,
            ]
            entry["frame"] = axFrame(window)
            if let focused { entry["focused"] = CFEqual(window, focused) }
            entry["minimized"] = axCopy(window, kAXMinimizedAttribute as String) as? Bool
            axEntries.append(entry)
        }
    }
    return try mergeApplicationWindows(pid: pid, axEntries: windows == nil ? nil : axEntries, screenWindows: CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]])
}

func mouseButton(_ name: String?) -> CGMouseButton {
    switch name {
    case "right": return .right
    case "middle": return .center
    default: return .left
    }
}

func postClick(_ pid: pid_t, _ point: CGPoint, button: CGMouseButton, clicks: Int, windowID: Int? = nil) throws {
    let down: CGEventType = button == .right ? .rightMouseDown : button == .center ? .otherMouseDown : .leftMouseDown
    let up: CGEventType = button == .right ? .rightMouseUp : button == .center ? .otherMouseUp : .leftMouseUp
    let total = max(1, clicks)
    for index in 1...total {
        let press = try prepareMouseEvent(pid, down, point, button, clickState: Int64(index), windowID: windowID)
        let release = try prepareMouseEvent(pid, up, point, button, clickState: Int64(index), windowID: windowID)
        try NativeInputDispatch.beginInput()
        press.postToPid(pid)
        release.postToPid(pid)
        if index < total { usleep(60_000) }
    }
}

let backgroundFocusGuard = BackgroundFocusGuard()
func withFocusGuard<T>(_ pid: pid_t, _ body: () async throws -> T) async rethrows -> T {
    backgroundFocusGuard.block(pid)
    defer { backgroundFocusGuard.release(pid) }
    let value = try await body()
    try? await Task.sleep(nanoseconds: 75_000_000)
    return value
}

let accessibilityEnablement = AccessibilityEnablement()

func collectAccessibility(pid: pid_t, maxDepth: Int, limit: Int, timeout: Double, interactiveOnly: Bool = true, windowId: Int? = nil) -> ([[String: Any]], [String: AXUIElement], Int, Int, Bool, AXTraversalIssues) {
    if maxDepth == 0 { return ([], [:], 0, 0, true, AXTraversalIssues()) }
    let box = AXCollectBox(interactiveRoles: interactiveRoles)
    let thread = Thread {
        let app = axApp(pid)
        let collected = accessibilityEnablement.withEnabled(pid: pid, read: { axCopy(app, $0) as? Bool }, write: { key, value in
            AXUIElementSetAttributeValue(app, key as CFString, value ? kCFBooleanTrue : kCFBooleanFalse)
        }) {
            func walkOnce() -> ([[String: Any]], [String: AXUIElement], AXTraversalIssues) {
                var elements: [[String: Any]] = []
                var table: [String: AXUIElement] = [:]
                var counter = 0
                var issues = AXTraversalIssues()
                let selected = windowId.flatMap { axWindow(pid: pid, matching: $0) }
                    ?? (windowId == nil ? axElementArray(axCopy(app, kAXWindowsAttribute as String))?.first : nil)
                if let main = selected {
                    let children: [AXUIElement]?
                    switch axObservedChildren(main) {
                    case .available(let values): children = values
                    case .unsupported: children = nil
                    case .failed: children = nil; issues.failedChildren += 1
                    }
                    elements.append(axObservationElement(main, ref: "e0", role: "AXWindow", actions: axObservationActions(main), children: children))
                    table["e0"] = main
                    if let children {
                        axWalk(children: children, interactiveOnly: interactiveOnly, depth: 0, maxDepth: maxDepth, limit: limit, counter: &counter, table: &table, out: &elements, deadline: Date().addingTimeInterval(2), issues: &issues)
                    }
                } else { issues.windowUnavailable = true }
                return (elements, table, issues)
            }

            let wakeupBudget = 2
            var wakeupAttempts = 0
            let wakeupStart = Date()
            var result = walkOnce()
            while result.0.count <= 1 && wakeupAttempts < wakeupBudget {
                wakeupAttempts += 1
                AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
                usleep(150_000)
                result = walkOnce()
            }
            let wakeupDurationMs = Int(Date().timeIntervalSince(wakeupStart) * 1000)
            return (result.0, result.1, wakeupAttempts, wakeupDurationMs, result.2)
        }
        box.store(collected.0, collected.1, wakeupAttempts: collected.2, wakeupDurationMs: collected.3, issues: collected.4, interactiveOnly: interactiveOnly)
    }
    thread.stackSize = 1 << 20
    thread.start()
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if box.done { break }
        Thread.sleep(forTimeInterval: 0.02)
    }
    return box.take()
}

func screenPoint(_ pid: pid_t, _ x: Double, _ y: Double, screenSpace: Bool) -> CGPoint {
    var sx = x, sy = y
    if !screenSpace, let snapshot = NativeObservationContext.current, snapshot.pid == pid,
       let scale = snapshot.geometry["scale"], scale > 0 {
        sx = (snapshot.geometry["x"] ?? 0) + x / scale
        sy = (snapshot.geometry["y"] ?? 0) + y / scale
    }
    return CGPoint(x: sx, y: sy)
}

func validateCoordinateObservation(_ snapshot: ComputerObservation<AXUIElement>, args: [String: Any]) throws {
    guard args["x"] != nil || args["x1"] != nil else { return }
    guard let frame = windowScreenBounds(pid: Int(snapshot.pid), windowID: snapshot.windowID) else {
        throw NSError(domain: "observation", code: 65, userInfo: [NSLocalizedDescriptionKey: "observation_window_unavailable: 目标窗口当前不在屏幕上，未派发输入；请重新观察"])
    }
    guard ["x", "y", "w", "h"].allSatisfy({ key in
        guard let before = snapshot.geometry[key], let current = frame[key] else { return false }
        return abs(before - current) < 1
    }) else {
        throw NSError(domain: "observation", code: 65, userInfo: [NSLocalizedDescriptionKey: "observation_geometry_changed: 窗口位置或尺寸已变化，未派发输入；请重新观察"])
    }
}

func postDrag(_ pid: pid_t, from: CGPoint, to: CGPoint, button: CGMouseButton = .left, windowID: Int? = nil) throws {
    let (down, dragged, up) = BackgroundInput.dragTypes(button: button)
    let release = try prepareMouseEvent(pid, up, to, button, windowID: windowID)
    try postMouse(pid, down, from, button, windowID: windowID)
    defer { release.postToPid(pid) }
    let steps = 8
    for step in 1...steps {
        let progress = Double(step) / Double(steps)
        try postMouse(pid, dragged, CGPoint(x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress), button, windowID: windowID)
    }
}

func installedApplications(bundleIds: [String]) -> [[String: Any]] {
    var applications: [[String: Any]] = []
    var seen = Set<String>()
    func append(_ url: URL) {
        guard let bundle = Bundle(url: url), let identifier = bundle.bundleIdentifier,
              !identifier.isEmpty, seen.insert(identifier).inserted else { return }
        let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? url.deletingPathExtension().lastPathComponent
        applications.append(["bundleId": identifier, "name": name, "path": url.path, "running": false])
    }
    for identifier in bundleIds.prefix(256) {
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier) { append(url) }
    }
    let roots = [URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
                 FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    var inspected = 0
    for root in roots {
        guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles], errorHandler: { _, _ in true }) else { continue }
        while let url = enumerator.nextObject() as? URL {
            inspected += 1
            if inspected > 10_000 || applications.count >= 2048 { break }
            if url.pathExtension.lowercased() == "app" {
                enumerator.skipDescendants()
                append(url)
            }
        }
    }
    return applications
}

func recentlyUsedApplications(withinDays days: Int) -> [[String: Any]] {
    var collected: [[String: Any]] = []
    let resultLock = NSLock()
    let finished = DispatchSemaphore(value: 0)
    DispatchQueue.main.async {
        defer { finished.signal() }
        var results: [[String: Any]] = []
        let query = NSMetadataQuery()
        query.searchScopes = ["/Applications", "/System/Applications", NSHomeDirectory() + "/Applications"]
        query.predicate = NSPredicate(format: "kMDItemContentTypeTree == 'com.apple.application-bundle'")
        query.valueListAttributes = [kMDItemLastUsedDate as String, kMDItemCFBundleIdentifier as String, kMDItemDisplayName as String, kMDItemPath as String, "kMDItemUseCount"]
        query.sortDescriptors = [NSSortDescriptor(key: kMDItemLastUsedDate as String, ascending: false)]
        query.start()
        let deadline = Date().addingTimeInterval(2)
        while query.isGathering && Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        let cutoff = Date().addingTimeInterval(-Double(days) * 86_400)
        let formatter = ISO8601DateFormatter()
        for index in 0..<query.resultCount {
            guard let item = query.result(at: index) as? NSMetadataItem else { continue }
            guard let used = item.value(forAttribute: kMDItemLastUsedDate as String) as? Date, used >= cutoff else { continue }
            guard let bundle = item.value(forAttribute: kMDItemCFBundleIdentifier as String) as? String, !bundle.isEmpty else { continue }
            if let path = item.value(forAttribute: kMDItemPath as String) as? String,
               let info = Bundle(path: path)?.infoDictionary,
               (info["LSUIElement"] as? Bool == true) || (info["LSBackgroundOnly"] as? Bool == true) { continue }
            let name = item.value(forAttribute: kMDItemDisplayName as String) as? String ?? bundle
            var entry: [String: Any] = ["bundleId": bundle, "name": name.replacingOccurrences(of: ".app", with: ""), "running": false, "lastUsed": formatter.string(from: used)]
            entry["useCount"] = recentApplicationUseCount(item.value(forAttribute: "kMDItemUseCount"))
            results.append(entry)
        }
        query.stop()
        resultLock.lock(); collected = results; resultLock.unlock()
    }
    _ = finished.wait(timeout: .now() + 3)
    resultLock.lock(); defer { resultLock.unlock() }
    return collected
}

func findScrollArea(_ root: AXUIElement, depth: Int = 0) -> AXUIElement? {
    if depth > 12 { return nil }
    if axString(root, kAXRoleAttribute as String) == "AXScrollArea" { return root }
    for child in axChildren(root).prefix(40) {
        if let found = findScrollArea(child, depth: depth + 1) { return found }
    }
    return nil
}

func pageFraction(_ area: AXUIElement, vertical: Bool) -> Double? {
    let dimension = vertical ? "h" : "w"
    guard let areaFrame = axFrame(area), let viewport = areaFrame[dimension], viewport > 0 else { return nil }
    var content: Double = 0
    for child in axChildren(area) where axString(child, kAXRoleAttribute as String) != "AXScrollBar" {
        if let frame = axFrame(child), let extent = frame[dimension], extent > content { content = extent }
    }
    return scrollPageFraction(viewport: viewport, content: content)
}

func pidForRef(_ ref: String) -> pid_t? {
    guard let snapshot = NativeObservationContext.current, snapshot.elements[ref] != nil else { return nil }
    return snapshot.pid
}

let interactiveRoles: Set<String> = [
    "AXButton", "AXCell", "AXCheckBox", "AXComboBox", "AXDisclosureTriangle", "AXIncrementor",
    "AXLink", "AXMenuButton", "AXMenuItem", "AXPopUpButton", "AXRadioButton", "AXRow",
    "AXSlider", "AXTab", "AXTextArea", "AXTextField"
]

func scrollAreaAncestor(of element: AXUIElement) -> AXUIElement? {
    var current: AXUIElement? = element
    for _ in 0..<8 {
        guard let node = current else { return nil }
        if axString(node, kAXRoleAttribute as String) == "AXScrollArea" { return node }
        guard let parentRef = axCopy(node, kAXParentAttribute as String), CFGetTypeID(parentRef) == AXUIElementGetTypeID() else { return nil }
        current = unsafeBitCast(parentRef, to: AXUIElement.self)
    }
    return nil
}

func axScroll(_ pid: pid_t, direction: String, notches: Int, pages: Double? = nil, refArea: AXUIElement? = nil) throws -> [String: Any]? {
    let wantsVertical = direction == "up" || direction == "down"
    let forward = direction == "down" || direction == "right"
    guard let area = scrollAreaForTarget(reference: refArea, focusedWindow: {
        guard let raw = axCopy(axApp(pid), kAXFocusedWindowAttribute as String), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return unsafeBitCast(raw, to: AXUIElement.self)
    }, ancestor: { scrollAreaAncestor(of: $0) }, findArea: { findScrollArea($0) }) else { return nil }
    let children = axChildren(area)
    func matchesAxis(_ element: AXUIElement) -> Bool {
        guard axString(element, kAXRoleAttribute as String) == "AXScrollBar" else { return true }
        let orientation = axString(element, kAXOrientationAttribute as String)
        return orientation == (wantsVertical ? "AXVerticalOrientation" : "AXHorizontalOrientation")
    }
    if let pages, pages >= 1, pages.rounded(.down) == pages, pages <= 20 {
        let pageAction: String
        switch direction {
        case "down": pageAction = "AXScrollDownByPage"
        case "up": pageAction = "AXScrollUpByPage"
        case "left": pageAction = "AXScrollLeftByPage"
        default: pageAction = "AXScrollRightByPage"
        }
        let candidates = scrollPageCandidates(reference: refArea, area: area, children: children, includeChild: matchesAxis, same: { CFEqual($0, $1) })
        switch try performPageScroll(pages: Int(pages), candidates: candidates, perform: { accessibilityActionResult(try NativeInputDispatch.action(AXUIElementPerformAction($0, pageAction as CFString))) }) {
        case .complete(let completed):
            return ["scrolled": direction, "route": "ax-page", "unit": "pages", "completedPages": completed]
        case .partial(let completed):
            return ["scrolled": direction, "route": "ax-page", "unit": "pages", "completedPages": completed, "outcome": "partial", "warning": "Page scroll stopped after a partial or uncertain result. Observe before deciding what to do next; do not repeat automatically."]
        case .unknown(let completed, let code):
            throw NSError(domain: "scroll", code: 65, userInfo: [NSLocalizedDescriptionKey: "scroll_action_outcome_unknown: 已确认 \(completed) 页，后续滚动结果未知 (\(code))；不要重试，先观察目标"])
        case .unavailable:
            break
        }
    }
    for bar in children where axString(bar, kAXRoleAttribute as String) == "AXScrollBar" && matchesAxis(bar) {
        guard let current = axCopy(bar, kAXValueAttribute as String) as? Double else { continue }
        let fraction: Double
        let unit: String
        if let pages {
            let measured = pageFraction(area, vertical: wantsVertical)
            fraction = (measured ?? 0.1) * pages
            unit = measured == nil ? "pages(estimated)" : "pages"
        } else {
            fraction = Double(notches) * 0.1
            unit = "notches(estimated)"
        }
        let step = fraction * (forward ? 1 : -1)
        let target = min(1.0, max(0.0, current + step))
        switch accessibilityAttributeResult(try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, target as CFTypeRef))) {
        case .success: break
        case .unsupported: continue
        case .unknown(let code):
            throw NSError(domain: "scroll", code: 65, userInfo: [NSLocalizedDescriptionKey: "scroll_action_outcome_unknown: 滚动条写入结果未知 (\(code))；不要重试，先观察目标"])
        }
        return ["scrolled": direction, "route": "ax", "unit": unit, "fraction": fraction, "from": current, "to": target]
    }
    return nil
}

func keyDeliveryWarning(_ pid: pid_t) -> String? {
    if NSRunningApplication(processIdentifier: pid)?.isActive == true { return nil }
    let axApp = axApp(pid)
    if axCopy(axApp, kAXFocusedUIElementAttribute as String) != nil { return nil }
    return "keystrokes_may_be_dropped: 目标应用不在前台，且没有任何聚焦的 UI 元素，这些按键很可能已被系统丢弃。"
        + "先重新观察确认目标状态，别把它当成写进去了。"
        + "要真的写进那个控件，用 set_value（带 ref 直接写值）或 type_text 的 input_method=ax（同样按元素走）。"
        + "不要自动重放或切前台。"
}

func validateActiveInputTarget(_ pid: pid_t, _ windowID: Int, foreground: Bool) throws {
    var focusedID: CGWindowID = 0
    let focusedWindow = axElementValue(axCopy(axApp(pid), kAXFocusedWindowAttribute as String))
    let identified = focusedWindow.map { axWindowIdFn?($0, &focusedID) == .success } ?? false
    if foreground {
        try validateForegroundTarget(pid: Int(pid), windowID: windowID,
            frontmostPID: NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) },
            focusedWindowID: identified ? Int(focusedID) : nil)
    } else {
        try validateBackgroundKeyboardWindow(windowID: windowID, focusedWindowID: identified ? Int(focusedID) : nil)
    }
}

func requireFocusedTextTarget(_ pid: pid_t, _ target: AXUIElement) throws {
    let focused = axElementValue(axCopy(axApp(pid), kAXFocusedUIElementAttribute as String))
    let matches = focusedElementBelongsToTarget(focused: focused, target: target, equals: { CFEqual($0, $1) }, parent: { element in
        AXUIElementSetMessagingTimeout(element, 0.25)
        return axElementValue(axCopy(element, kAXParentAttribute as String))
    })
    guard matches else {
        throw NSError(domain: "type_text", code: 64, userInfo: [NSLocalizedDescriptionKey: "text_input_target_not_focused: 无法确认目标控件已有键盘焦点；请先聚焦该控件并重新观察。"])
    }
}

func performBackgroundMenuShortcut(_ pid: pid_t, windowID: Int, keyCode: CGKeyCode, flags: CGEventFlags) throws -> Bool {
    let app = axApp(pid)
    func matchesObservedMainWindow() -> Bool {
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focused) == .noValue,
              let main = axCopy(app, kAXMainWindowAttribute as String),
              CFGetTypeID(main) == AXUIElementGetTypeID(), let getWindowID = axWindowIdFn else { return false }
        var actual: CGWindowID = 0
        return getWindowID(unsafeBitCast(main, to: AXUIElement.self), &actual) == .success && Int(actual) == windowID
    }
    return try performMenuShortcut(keyCode: keyCode, flags: flags, targetValid: matchesObservedMainWindow, discover: {
        guard let rawBar = axCopy(app, kAXMenuBarAttribute as String), CFGetTypeID(rawBar) == AXUIElementGetTypeID() else { return nil }
        var pending = [unsafeBitCast(rawBar, to: AXUIElement.self)]
        var shortcuts: [MenuShortcut<AXUIElement>] = []
        let deadline = Date().addingTimeInterval(2)
        var visited = 0
        while visited < 500, Date() < deadline, let element = pending.popLast() {
            visited += 1
            let children = axChildren(element)
            pending.append(contentsOf: children.reversed())
            guard (axCopy(element, kAXEnabledAttribute as String) as? Bool) == true else { continue }
            var rawModifiers: CFTypeRef?
            let modifiersStatus = AXUIElementCopyAttributeValue(element, kAXMenuItemCmdModifiersAttribute as CFString, &rawModifiers)
            let modifiers: UInt32
            if modifiersStatus == .success, let number = rawModifiers as? NSNumber { modifiers = number.uint32Value }
            else if modifiersStatus == .noValue || modifiersStatus == .attributeUnsupported { modifiers = 0 }
            else { continue }
            let character = axString(element, kAXMenuItemCmdCharAttribute as String)
            let charCode = character.flatMap { parseKeyCombo($0)?.0 }
            let virtualCode = (axCopy(element, kAXMenuItemCmdVirtualKeyAttribute as String) as? NSNumber)?.intValue
            guard let code = charCode ?? virtualCode.flatMap({ (0...127).contains($0) ? CGKeyCode($0) : nil }) else { continue }
            shortcuts.append(MenuShortcut(element: element, keyCode: code, modifiers: modifiers, enabled: true))
        }
        return pending.isEmpty ? shortcuts : nil
    }, perform: { try NativeInputDispatch.action(AXUIElementPerformAction($0, kAXPressAction as CFString)) })
}

let focusGuardLock = NSLock()
var lastFocusGuardWarnAt = Date.distantPast
func focusGuardWarning() -> String? {
    if backgroundFocusGuard.status["armed"] as? Bool == true { return nil }
    focusGuardLock.lock(); defer { focusGuardLock.unlock() }
    let now = Date()
    if now.timeIntervalSince(lastFocusGuardWarnAt) < 30 { return nil }
    lastFocusGuardWarnAt = now
    return "focus_guard_unavailable: 事前激活拦截不可用，后台输入将拒绝派发；请检查 Computer Use helper 的辅助功能权限。"
}

func describeCaptureFailure(_ error: Error) -> String {
    let described = (error as NSError)
    if described.domain == "capture" && described.code == 64 {
        return "capture_missing_output: 内部调用没给输出路径（不该发生，报出来）。"
    }
    if described.localizedDescription.hasPrefix("screen_recording_not_granted:") {
        return described.localizedDescription
    }
    if described.domain == SCStreamErrorDomain && described.code == SCStreamError.Code.userDeclined.rawValue {
        return screenRecordingMissing().localizedDescription
    }
    if described.localizedDescription.hasPrefix("capture_window_not_found") {
        return "capture_window_not_found: 指定窗口不在当前可捕获列表中，可能已隐藏、最小化或关闭；请重新列出窗口并检查 onscreen、minimized 状态。"
    }
    return "capture_failed: \(described.localizedDescription)（domain=\(described.domain) code=\(described.code)）。"
}

func screenshot(_ parameters: [String: Any]) async throws -> [String: Any] {
    guard let output = parameters["out"] as? String else { throw NSError(domain: "capture", code: 64) }
    guard screenTrusted() else { throw screenRecordingMissing() }
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    try validateCaptureTarget(pid: parameters["pid"] as? Int, windowID: parameters["window_id"] as? Int,
        applications: Set(content.applications.map { Int($0.processID) }),
        windows: Dictionary(content.windows.compactMap { window in
            window.owningApplication.map { (Int(window.windowID), Int($0.processID)) }
        }, uniquingKeysWith: { first, _ in first }))
    let config = SCStreamConfiguration()
    config.showsCursor = false
    if let pid = parameters["pid"] as? Int,
       content.applications.contains(where: { Int($0.processID) == pid }),
       let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first {
        let screenBounds = windowScreenBounds(pid: pid, windowID: parameters["window_id"] as? Int)
        let requestedWindow = parameters["window_id"] as? Int
        let others = content.applications.filter { Int($0.processID) != pid }
        var filter: SCContentFilter
        var capturedWindow: Int?
        if let requestedWindow,
           let match = content.windows.first(where: { Int($0.windowID) == requestedWindow }) {
            filter = SCContentFilter(desktopIndependentWindow: match)
            capturedWindow = requestedWindow
        } else {
            filter = SCContentFilter(display: display, excludingApplications: others, exceptingWindows: [])
        }
        let rect = filter.contentRect
        let width = min(Int(rect.width), max(1, parameters["max_width"] as? Int ?? 1280))
        config.width = width
        config.height = max(1, Int((rect.height * CGFloat(width) / max(1, rect.width)).rounded()))
        let contentFrame: [String: Double] = screenBounds ?? ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "w": Double(rect.width), "h": Double(rect.height)]
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let bitmap = NSBitmapImageRep(cgImage: image)
        guard let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: parameters["quality"] as? Double ?? 0.55]) else { throw NSError(domain: "capture", code: 2) }
        try data.write(to: URL(fileURLWithPath: output), options: .atomic)
        if capturedWindow == nil { capturedWindow = windowNumberForApp(pid) }
        var result: [String: Any] = ["path": output, "width": config.width, "height": config.height,
                                     "screenFrame": contentFrame, "frame": contentFrame]
        if let capturedWindow { result["windowId"] = capturedWindow }
        return result
    }
    guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
        throw NSError(domain: "capture", code: 65, userInfo: [NSLocalizedDescriptionKey: "capture_display_unavailable: 当前没有可捕获显示器；请先解锁当前桌面并确认显示器可用。"])
    }
    let width = min(display.width, max(1, parameters["max_width"] as? Int ?? 1280))
    config.width = width
    config.height = max(1, Int((Double(display.height) * Double(width) / Double(display.width)).rounded()))
    let mirrors = content.applications.filter { $0.bundleIdentifier == "com.biny.computer-use" || $0.processID == getpid() }
    let filter = SCContentFilter(display: display, excludingApplications: mirrors, exceptingWindows: [])
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    let bitmap = NSBitmapImageRep(cgImage: image)
    guard let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: parameters["quality"] as? Double ?? 0.55]) else { throw NSError(domain: "capture", code: 2) }
    try data.write(to: URL(fileURLWithPath: output), options: .atomic)
    let frame = windowScreenBounds(pid: parameters["pid"] as? Int ?? 0)
    return ["path": output, "width": config.width, "height": config.height, "screenFrame": frame as Any, "frame": frame as Any]
}
let activityLock = NSLock()
var lastRequestAt = Date()
let idleIndex = CommandLine.arguments.firstIndex(of: "--idle-seconds")
let idleSeconds = idleIndex.flatMap { $0 + 1 < CommandLine.arguments.count ? Double(CommandLine.arguments[$0 + 1]) : nil } ?? 900
let idleTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
    activityLock.lock(); let elapsed = Date().timeIntervalSince(lastRequestAt); activityLock.unlock()
    if elapsed >= max(1, idleSeconds) && MainActor.assumeIsolated({ windowMirrors.isEmpty }) { exit(0) }
}
let usage = """
biny-computer-use \(driverVersion) — macOS 桌面自动化 helper（AX + ScreenCaptureKit）

用法:
  computer-use daemon [--socket PATH] [--idle-seconds N]
      启动常驻进程，开一个 Unix domain socket，按 NDJSON 收发。
      N 秒无活动后自退（默认 \(Int(idleSeconds))）。
  computer-use version
      打印版本后退出。

守护进程正常情况下由 Biny 自动拉起，用户不需要手动运行。
"""

let subcommand = CommandLine.arguments.dropFirst().first { !$0.hasPrefix("--") } ?? "daemon"
switch subcommand {
case "version":
    print(driverVersion); exit(0)
case "daemon":
    break
default:
    FileHandle.standardError.write("unknown subcommand: \(subcommand)\n\n".data(using: .utf8)!)
    print(usage); exit(64)
}

let socketIndex = CommandLine.arguments.firstIndex(of: "--socket")
let defaultSocket = (NSHomeDirectory() as NSString)
    .appendingPathComponent("Library/Application Support/biny/biny-computer-use-manual.sock")
let socketPath = socketIndex.flatMap { $0 + 1 < CommandLine.arguments.count ? CommandLine.arguments[$0 + 1] : nil } ?? defaultSocket
signal(SIGPIPE, SIG_IGN)
let server = socket(AF_UNIX, SOCK_STREAM, 0)
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
let bytes = Array(socketPath.utf8CString)
if bytes.count > MemoryLayout.size(ofValue: address.sun_path) { exit(64) }
withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes.map { UInt8(bitPattern: $0) }) }
unlink(socketPath)
let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(server, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
if bound != 0 || listen(server, 8) != 0 { exit(1) }
chmod(socketPath, 0o600)
print("ready"); fflush(stdout)
DispatchQueue.global().async {
    while true {
        let fd = accept(server, nil, nil)
        if fd < 0 { continue }
        let connection = NativeConnection(fd)
        DispatchQueue.global().async {
            defer { connection.disconnect(); Task { @MainActor in if appshotMonitor.subscriber === connection { appshotMonitor.disarm() } } }
            var buffer = Data(); var chunk = [UInt8](repeating: 0, count: 4096)
            while true {
                let count = Darwin.read(fd, &chunk, chunk.count)
                if count <= 0 { return }
                buffer.append(contentsOf: chunk.prefix(count))
                if buffer.count > 1_048_576 { return }
                while let newline = buffer.firstIndex(of: 10) {
                    let line = Data(buffer.prefix(upTo: newline))
                    buffer.removeSubrange(...newline)
                    guard let request = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { return }
                    if request["cmd"] as? String == "cancel" {
                        if let args = request["args"] as? [String: Any], let requestID = args["request_id"] as? String { connection.cancelInput(requestID: requestID) }
                        continue
                    }
                    activityLock.lock(); lastRequestAt = Date(); activityLock.unlock()
                    let inputCommands = ["click", "type_text", "press_key", "scroll", "drag", "perform_secondary_action", "set_value", "select_text", "type", "press"]
                    let isInput = inputCommands.contains(request["cmd"] as? String ?? "")
                    let requestID = request["id"] as? String ?? UUID().uuidString
                    let dispatch = isInput ? NativeInputDispatch() : nil
                    if let dispatch, !connection.registerInput(requestID: requestID, state: dispatch) { return }
                    Task {
                        defer { if let dispatch { connection.completeInput(requestID: requestID, state: dispatch) } }
                        let id = request["id"] ?? NSNull()
                        await NativeInputDispatch.$current.withValue(dispatch) {
                        do {
                            try NativeInputDispatch.checkCancellation()
                            let args = request["args"] as? [String: Any] ?? [:]
                            if isInput && args["delivery"] != nil { throw NSError(domain: "input", code: 64, userInfo: [NSLocalizedDescriptionKey: "input_delivery_unsupported: 输入始终后台投递，不接受 delivery 参数"]) }
                            var snapshot: ComputerObservation<AXUIElement>?
                            if isInput, let owner = args["client_id"] as? String {
                                guard let captureID = args["capture_id"] as? String, let pid = args["pid"] as? Int, let windowID = args["window_id"] as? Int else {
                                    throw NSError(domain: "observation", code: 64, userInfo: [NSLocalizedDescriptionKey: "observation_required: 输入前须观察准确窗口"])
                                }
                                snapshot = try observations.take(id: captureID, owner: owner, pid: pid_t(pid), windowID: windowID)
                            } else if isInput { snapshot = observations.direct(pid: (args["pid"] as? Int).map { pid_t($0) }) }
                            if let snapshot { try validateCoordinateObservation(snapshot, args: args) }
                            await NativeObservationContext.$current.withValue(snapshot) {
                        var guardedPID: pid_t?
                        defer {
                            if let guardedPID {
                                Task {
                                    try? await Task.sleep(nanoseconds: 75_000_000)
                                    backgroundFocusGuard.release(guardedPID)
                                }
                            }
                        }
                        do {
                            let cmd = request["cmd"] as? String ?? ""
                            let args = request["args"] as? [String: Any] ?? [:]
                            if isInput {
                                let targetPID = try resolvePid(args)
                                try await backgroundFocusGuard.arm()
                                backgroundFocusGuard.block(targetPID)
                                guardedPID = targetPID
                            }
                            switch cmd {
                            case "ping":
                                reply(connection, ["id": id, "ok": true, "data": ["ok": true] as [String: Any]] as [String: Any])
                            case "pip_open":
                                reply(connection, ["id": id, "ok": true, "data": try await windowMirrors.open(args)])
                            case "pip_frame":
                                reply(connection, ["id": id, "ok": true, "data": try await windowMirrors.frame(args)])
                            case "remote_consent":
                                reply(connection, ["id": id, "ok": true, "data": await remoteControl.consent(args)])
                            case "remote_indicator":
                                reply(connection, ["id": id, "ok": true, "data": try await remoteControl.indicator(args)])
                            case "remote_status":
                                reply(connection, ["id": id, "ok": true, "data": await remoteControl.status()])
                            case "remote_input":
                                reply(connection, ["id": id, "ok": true, "data": try await remoteControl.input(args)])
                            case "pip_list":
                                reply(connection, ["id": id, "ok": true, "data": await windowMirrors.list()])
                            case "pip_close":
                                guard args["all"] as? Bool == true || (args["window_id"] as? Int).map({ $0 > 0 && $0 <= Int(UInt32.max) }) == true else {
                                    throw NSError(domain: "pip", code: 64, userInfo: [NSLocalizedDescriptionKey: "pip_close_requires_target: window_id or all=true"])
                                }
                                reply(connection, ["id": id, "ok": true, "data": await windowMirrors.close(args)])
                            case "shot_display":
                                var shot = try await captureRequestedScreenshot(args, timeout: 3, resolveTarget: { Int(try resolvePid($0)) }, describeError: describeCaptureFailure, capture: screenshot)
                                if let pid = args["pid"] as? Int, let windowID = args["window_id"] as? Int,
                                   let frame = shot["screenFrame"] as? [String: Double],
                                   let x = frame["x"], let y = frame["y"], let width = frame["w"], let height = frame["h"] {
                                    let appearance = await MainActor.run { (ActionIndicatorView.cursorPayload, ActionIndicatorView.hotspot) }
                                    if var cursor = actionCursor.snapshot(pid: pid, windowID: windowID, frame: CGRect(x: x, y: y, width: width, height: height))?.payload {
                                        cursor["image"] = appearance.0
                                        cursor["hotspot"] = ["x": appearance.1.x, "y": appearance.1.y]
                                        shot["cursor"] = cursor
                                    }
                                }
                                reply(connection, ["id": id, "ok": true, "data": shot])
                            case "grant":
                                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                                let granted = AXIsProcessTrustedWithOptions(options)
                                reply(connection, ["id": id, "ok": true, "data": ["accessibility": granted ? "granted" : "denied", "prompted": !granted] as [String: Any]])
                            case "app_identity":
                                if let pid = args["pid"] as? Int {
                                    guard pid > 0, pid <= Int(Int32.max),
                                          let app = NSRunningApplication(processIdentifier: pid_t(pid)), !app.isTerminated,
                                          let bundleId = app.bundleIdentifier, !bundleId.isEmpty,
                                          args["bundle"] == nil || args["bundle"] as? String == bundleId else {
                                        throw NSError(domain: "identity", code: 66, userInfo: [NSLocalizedDescriptionKey: "computer_app_identity_unavailable"])
                                    }
                                    reply(connection, ["id": id, "ok": true, "data": ["pid": pid, "bundleId": bundleId,
                                        "name": app.localizedName ?? bundleId, "running": true] as [String: Any]])
                                    return
                                }
                                guard let bundleId = args["bundle"] as? String else {
                                    throw NSError(domain: "identity", code: 66, userInfo: [NSLocalizedDescriptionKey: "computer_app_identity_unavailable"])
                                }
                                let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).filter { !$0.isTerminated }
                                if let app = running.first {
                                    var identity: [String: Any] = ["bundleId": bundleId, "name": app.localizedName ?? bundleId, "running": true]
                                    if running.count == 1 { identity["pid"] = Int(app.processIdentifier) }
                                    reply(connection, ["id": id, "ok": true, "data": identity])
                                    return
                                }
                                guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId),
                                      let bundle = Bundle(url: url), bundle.bundleIdentifier == bundleId else {
                                    throw NSError(domain: "identity", code: 66, userInfo: [NSLocalizedDescriptionKey: "computer_app_identity_unavailable"])
                                }
                                let name = (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                                    ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? url.deletingPathExtension().lastPathComponent
                                reply(connection, ["id": id, "ok": true, "data": ["bundleId": bundleId, "name": name, "running": false] as [String: Any]])
                            case "launch_app":
                                guard let bundle = args["bundle"] as? String else {
                                    throw NSError(domain: "app", code: 64, userInfo: [NSLocalizedDescriptionKey: "launch_app requires a bundle id"])
                                }
                                let wantsActivation = args["activates"] as? Bool ?? false
                                if let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first {
                                    if wantsActivation { _ = activateViaAppleEvents(bundle) }
                                    reply(connection, ["id": id, "ok": true, "data": ["pid": Int(running.processIdentifier), "alreadyRunning": true, "activated": wantsActivation] as [String: Any]])
                                    return
                                }
                                let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle)
                                guard let appURL = url else {
                                    throw NSError(domain: "app", code: 1, userInfo: [NSLocalizedDescriptionKey: "app_not_installed: \(bundle)"])
                                }
                                let config = NSWorkspace.OpenConfiguration()
                                config.activates = args["activates"] as? Bool ?? false
                                let launched: NSRunningApplication? = await withCheckedContinuation { continuation in
                                    NSWorkspace.shared.openApplication(at: appURL, configuration: config) { app, _ in
                                        continuation.resume(returning: app)
                                    }
                                }
                                reply(connection, ["id": id, "ok": true, "data": ["pid": Int(launched?.processIdentifier ?? 0), "alreadyRunning": false, "activated": config.activates] as [String: Any]])
                            case "doctor":
                                reply(connection, ["id": id, "ok": true, "data": [
                                    "accessibility": axTrusted() ? "granted" : "denied",
                                    "focusTap": canArmEventTap(),
                                    "screenRecording": screenTrusted() ? "granted" : "denied",
                                    "version": driverVersion,
                                    "uptime": Int(Date().timeIntervalSince(startedAt)),
                                    "focusGuard": axTrusted() ? "armed" : "unavailable",
                                ] as [String: Any]])
                            case "list_apps":
                                var apps: [[String: Any]] = []
                                for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
                                    var entry: [String: Any] = [
                                        "pid": Int(app.processIdentifier),
                                        "name": app.localizedName ?? app.bundleIdentifier ?? "Application",
                                        "running": true,
                                        "active": app.isActive,
                                    ]
                                    if let bundle = app.bundleIdentifier, !bundle.isEmpty { entry["bundleId"] = bundle }
                                    if let url = app.bundleURL { entry["path"] = url.path }
                                    apps.append(entry)
                                }
                                if let onlyPid = args["pid"] as? Int {
                                    apps = apps.filter { ($0["pid"] as? Int) == onlyPid }
                                    for index in apps.indices {
                                        apps[index]["windows"] = try windowsForApp(onlyPid)
                                    }
                                    reply(connection, ["id": id, "ok": true, "data": ["apps": apps] as [String: Any]])
                                    return
                                }
                                let days = args["recent_days"] as? Int ?? 14
                                let candidates = args["include_installed"] as? Bool == true
                                    ? installedApplications(bundleIds: args["bundle_ids"] as? [String] ?? [])
                                    : recentlyUsedApplications(withinDays: days)
                                apps = mergeRecentApplications(running: apps, recent: candidates)
                                reply(connection, ["id": id, "ok": true, "data": ["apps": apps] as [String: Any]])
                            case "raise":
                                let pid = try resolvePid(args)
                                let requested = args["window_id"] as? Int
                                var raised: [String: Any] = ["raised": Int(pid)]
                                let runningApp = NSRunningApplication(processIdentifier: pid)
                                let bundleId = args["bundle"] as? String ?? runningApp?.bundleIdentifier ?? ""
                                if let scriptError = activateViaAppleEvents(bundleId) {
                                    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
                                    raised["via"] = "local-activate"
                                    raised["warning"] = "apple_events_unavailable: 通过 Apple Events 请求激活失败（-\(scriptError)）。请在 系统设置 → 隐私与安全性 → 自动化 里允许 Biny Computer Use 控制该应用；本地激活对后台进程无效，窗口可能没被提到前面。"
                                } else {
                                    raised["via"] = "apple-events"
                                }
                                if let requested, let window = axWindow(pid: pid, matching: requested) {
                                    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
                                    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
                                    raised["window_id"] = requested
                                } else if let requested {
                                    raised["warning"] = "window_not_found: 没有编号为 \(requested) 的窗口，已只把应用提到前面。"
                                }
                                reply(connection, ["id": id, "ok": true, "data": raised] as [String: Any])
                            case "appshot_monitor_start":
                                guard let raw = args["hotkey"] as? String else {
                                    throw NSError(domain: "appshot", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "hotkey_missing: 需要 hotkey 参数，写法如 Ctrl+Alt+C、Ctrl+Shift+Space，或 double-cmd"])
                                }
                                guard let spec = parseHotkey(raw) else {
                                    throw NSError(domain: "appshot", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "invalid_hotkey: 写法如 Ctrl+Alt+C、Ctrl+Shift+Space，或 double-cmd"])
                                }
                                let armed = try await MainActor.run { () throws -> Bool in
                                    guard let armed = try connection.withOpen({
                                        if let owner = appshotMonitor.subscriber, owner !== connection {
                                            if owner.withOpen({ true }) == nil { appshotMonitor.disarm() }
                                            else { throw NSError(domain: "appshot", code: 69, userInfo: [NSLocalizedDescriptionKey: "appshot_monitor_owned"]) }
                                        }
                                        let armed = appshotMonitor.arm(spec, raw: raw)
                                        if armed && args["emit_events"] as? Bool == true { appshotMonitor.subscriber = connection; appshotMonitor.captureOptions = args }
                                        return armed
                                    }) else { throw NSError(domain: "appshot", code: 69, userInfo: [NSLocalizedDescriptionKey: "appshot_connection_closed"]) }
                                    return armed
                                }
                                guard armed else {
                                    throw NSError(domain: "appshot", code: 65, userInfo: [NSLocalizedDescriptionKey:
                                        "appshot_tap_unavailable: 会话级事件 tap 建不起来（需要辅助功能权限）"])
                                }
                                reply(connection, ["id": id, "ok": true, "data": ["hotkey": raw, "armed": true] as [String: Any]])
                            case "appshot_monitor_stop":
                                await MainActor.run { _ = connection.withOpen { if appshotMonitor.subscriber == nil || appshotMonitor.subscriber === connection { appshotMonitor.disarm() } } }
                                reply(connection, ["id": id, "ok": true, "data": ["armed": false] as [String: Any]])
                            case "appshot_status":
                                let status: [String: Any] = await MainActor.run { [
                                    "armed": appshotMonitor.isArmed,
                                    "hotkey": appshotMonitor.hotkey,
                                    "owned": appshotMonitor.subscriber === connection,
                                    "lastCapture": appshotMonitor.lastCapturePath ?? "",
                                    "live": appshotMonitor.isLive,
                                    "eventsSeen": appshotMonitor.eventsSeen,
                                    "tapDisables": appshotMonitor.disableCount,
                                    "tapDisablesRecovered": appshotMonitor.recoveredCount,
                                    "captureError": appshotMonitor.captureError as Any? ?? NSNull(),
                                ] }
                                reply(connection, ["id": id, "ok": true, "data": status])
                            case "appshot_frontmost":
                                guard let front = NSWorkspace.shared.frontmostApplication else {
                                    throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey:
                                        "appshot_frontmost_unavailable: 取不到前台应用（系统查询失败）。稍后再试。"])
                                }
                                guard front.processIdentifier != getpid() else {
                                    throw NSError(domain: "appshot", code: 66, userInfo: [NSLocalizedDescriptionKey:
                                        "appshot_frontmost_is_self: 前台是守护进程自己，没有可拍的应用。先让用户切到目标窗口。"])
                                }
                                reply(connection, ["id": id, "ok": true, "data": [
                                    "pid": Int(front.processIdentifier),
                                    "bundleId": front.bundleIdentifier ?? "",
                                    "name": front.localizedName ?? "",
                                ] as [String: Any]])
                            case "appshot_capture":
                                let captured = try await appshotMonitor.captureFrontmost(args)
                                if reply(connection, ["id": id, "ok": true, "data": captured]) {
                                    if let appshotID = args["appshot_id"] as? String { await appshotMonitor.sendDeferredContext(captured, id: appshotID, destination: connection) }
                                } else if let file = captured["path"] as? String { try? FileManager.default.removeItem(atPath: file) }
                            case "intent":
                                let name = args["intent"] as? String ?? "open_url"
                                let intentArgs = args["args"] as? [String: Any]
                                let intentArgId = (intentArgs?["id"] ?? intentArgs?["url"]).map { "\($0)" }
                                var targetBundle = args["bundle"] as? String
                                var urlString: String?
                                if name == "compose_mail" {
                                    let params = args["args"] as? [String: Any] ?? [:]
                                    var parts: [String] = []
                                    for key in ["cc", "bcc", "subject", "body"] where params[key] != nil {
                                        let raw = String(describing: params[key]!)
                                        let encoded = raw.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? raw
                                        parts.append("\(key)=\(encoded)")
                                    }
                                    urlString = "mailto:\((params["to"] as? String) ?? "")" + (parts.isEmpty ? "" : "?\(parts.joined(separator: "&"))")
                                } else if name == "open_url" {
                                    urlString = args["url"] as? String ?? intentArgId
                                } else if let spec = nativeIntents[name] {
                                    targetBundle = targetBundle ?? spec.bundle
                                    urlString = spec.url(intentArgId)
                                }
                                let isKnown = name == "open_url" || nativeIntents[name] != nil
                                guard isKnown else {
                                    let known = (["open_url"] + nativeIntents.keys.sorted()).joined(separator: "/")
                                    throw NSError(domain: "intent", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "unknown_intent: \" \(name) \" 不是已注册的意图。可用：\(known)；netease_route 的 route 取其一：\(knownNeteaseRoutes.joined(separator: "/"))"])
                                }
                                guard let urlString else {
                                    throw NSError(domain: "intent", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "intent_missing_url: 意图 \(name) 需要 URL，把它放在 args.id 或 args.url 里"])
                                }
                                guard let url = URL(string: urlString) else {
                                    throw NSError(domain: "intent", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "intent_bad_url: \" \(urlString) \" 不是合法 URL"])
                                }
                                let config = NSWorkspace.OpenConfiguration()
                                config.activates = false
                                var handler: URL?
                                if let targetBundle {
                                    handler = NSWorkspace.shared.urlForApplication(withBundleIdentifier: targetBundle)
                                    guard handler != nil else {
                                        throw NSError(domain: "intent", code: 66, userInfo: [NSLocalizedDescriptionKey:
                                            "intent_handler_not_installed: 没有处理 \(targetBundle) 的应用"])
                                    }
                                } else {
                                    handler = NSWorkspace.shared.urlForApplication(toOpen: url)
                                    guard handler != nil else {
                                        throw NSError(domain: "intent", code: 67, userInfo: [NSLocalizedDescriptionKey:
                                            "intent_no_handler: 系统里没有处理 \(url.scheme ?? "该 URL") 的应用"])
                                    }
                                }
                                if let handler {
                                    NSWorkspace.shared.open([url], withApplicationAt: handler, configuration: config, completionHandler: nil)
                                }
                                reply(connection, ["id": id, "ok": true, "data": ["intent": name, "url": urlString, "activates": false, "handler": handler?.lastPathComponent ?? "?"] as [String: Any]])
                            case "lens":
                                switch args["mode"] as? String ?? args["enabled"] as? String {
                                case "status", "report", "get":
                                    reply(connection, ["id": id, "ok": true, "data": ["enabled": lensEnabled, "lastIndicator": lastIndicatorOutcome] as [String: Any]])
                                    return
                                case "on", "true", "1": lensEnabled = true
                                case "off", "false", "0": lensEnabled = false
                                default: lensEnabled.toggle()
                                }
                                if !lensEnabled { actionCursor.clear(); DispatchQueue.main.async { lensOverlay.hide(); windowMirrors.hideIndicators() } }
                                reply(connection, ["id": id, "ok": true, "data": ["enabled": lensEnabled, "lastIndicator": lastIndicatorOutcome] as [String: Any]])
                            case "status":
                                let executable = ((Bundle.main.executableURL?.path ?? CommandLine.arguments.first ?? "") as NSString).resolvingSymlinksInPath
                                var helper = executable
                                for _ in 0..<3 { helper = (helper as NSString).deletingLastPathComponent }
                                if !helper.hasSuffix(".app") { helper = executable }
                                reply(connection, ["id": id, "ok": true, "data": [
                                    "helper": helper,
                                    "helperPresent": FileManager.default.fileExists(atPath: helper),
                                    "version": driverVersion,
                                    "uptimeSeconds": Int(Date().timeIntervalSince(startedAt)),
                                    "idleSeconds": Int(idleSeconds),
                                    "socket": socketPath,
                                    "accessibility": axTrusted(),
                                    "screenRecording": CGPreflightScreenCaptureAccess(),
                                ] as [String: Any]])
                            case "shutdown":
                                reply(connection, ["id": id, "ok": true, "data": ["stopping": true] as [String: Any]])
                                DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) {
                                    unlink(socketPath)
                                    exit(0)
                                }
                            case "capture_screen":
                                var shotArgs = args
                                shotArgs["out"] = args["out"] ?? "/tmp/biny-cu-screen-\(Int(Date().timeIntervalSince1970 * 1000)).jpg"
                                let shot = try await captureRequestedScreenshot(shotArgs, timeout: 5, resolveTarget: { Int(try resolvePid($0)) }, describeError: describeCaptureFailure, capture: screenshot)
                                reply(connection, ["id": id, "ok": true, "data": shot])
                            case "get_app_state":
                                guard axTrusted() else { throw axNotGranted() }
                                let pid = try resolvePid(args)
                                let selectedWindow = try selectObservationWindow(args["window_id"]) { try windowsForApp(Int(pid)) }
                                let maxDepth = args["max_depth"] as? Int ?? 20
                                let limit = args["max_elements"] as? Int ?? 300
                                let interactiveOnly = args["interactive_only"] as? Bool ?? true
                                let collected: ([[String: Any]], [String: AXUIElement], Int, Int, Bool, AXTraversalIssues) = await withCheckedContinuation { continuation in
                                    DispatchQueue.global(qos: .userInitiated).async {
                                        continuation.resume(returning: collectAccessibility(
                                            pid: pid, maxDepth: maxDepth, limit: limit, timeout: 4.0,
                                            interactiveOnly: interactiveOnly, windowId: selectedWindow))
                                    }
                                }
                                var elements = collected.0
                                var table = collected.1
                                let wakeupAttempts = collected.2
                                let wakeupDurationMs = collected.3
                                let axFinished = collected.4
                                let skipShot = args["no_shot"] as? Bool ?? false
                                var shotArgs: [String: Any] = ["out": args["out"] ?? "/tmp/biny-cu-state-\(UUID().uuidString).jpg", "pid": Int(pid)]
                                if let maxWidth = args["max_width"] { shotArgs["max_width"] = maxWidth }
                                shotArgs["window_id"] = selectedWindow
                                let shot = skipShot ? [:] : await captureObservation(timeout: 3, describeError: describeCaptureFailure) {
                                    try await screenshot(shotArgs)
                                }
                                let screenshotError = shot["screenshot_error"] as? String
                                let captureID = args["capture_id"] as? String ?? UUID().uuidString
                                let observedWindow = selectedWindow
                                var geometry: [String: Double] = [:]
                                if let f = shot["screenFrame"] as? [String: Double], let sw = shot["width"] as? Int, sw > 0 {
                                    geometry = ["scale": Double(sw) / max(1, f["w"] ?? 1), "x": f["x"] ?? 0, "y": f["y"] ?? 0, "w": f["w"] ?? 0, "h": f["h"] ?? 0]
                                }
                                if args["client_id"] == nil || (screenshotError == nil && !geometry.isEmpty && observedWindow > 0) {
                                    let owner = args["client_id"] as? String ?? "direct-cli"
                                    let refs = stableElementRefs.assign(owner: owner, pid: pid, windowID: observedWindow, elements: table,
                                                                        hash: { Int(bitPattern: CFHash($0)) }, equals: { CFEqual($0, $1) })
                                    table = Dictionary(uniqueKeysWithValues: table.compactMap { ref, element in refs[ref].map { ($0, element) } })
                                    elements = elements.map { element in
                                        var item = element
                                        if let ref = item["ref"] as? String { item["ref"] = refs[ref] }
                                        return item
                                    }
                                    observations.save(id: captureID, owner: owner, pid: pid,
                                                      windowID: observedWindow, elements: table, geometry: geometry)
                                }
                                var data: [String: Any] = ["pid": Int(pid), "elements": elements, "capture_id": captureID]
                                data["bundleId"] = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier
                                if let path = shot["path"] { data["screenshot"] = path }
                                if let screenshotError { data["screenshot_error"] = screenshotError }
                                data["screen_recording"] = screenTrusted() ? "granted" : "not_granted"
                                data["observed_activations"] = backgroundFocusGuard.status["observed_activations"]
                                data["focus_guard"] = backgroundFocusGuard.status
                                data["tap_disables_recovered"] = await MainActor.run { appshotMonitor.recoveredCount }
                                data["screenshotWidth"] = shot["width"] ?? 0
                                data["screenshotHeight"] = shot["height"] ?? 0
                                data["windowId"] = selectedWindow
                                if wakeupAttempts > 0 {
                                    data["wakeupAttempts"] = wakeupAttempts
                                    data["wakeupDurationMs"] = wakeupDurationMs
                                }
                                let diff = observationDiffs.compare(owner: args["client_id"] as? String ?? "direct-cli", pid: pid,
                                                                    windowID: data["windowId"] as? Int ?? 0, elements: elements)
                                data["unchanged_element_count"] = diff.unchanged
                                data["elements_are_diff"] = diff.changed
                                data["interactiveOnly"] = interactiveOnly
                                data["warning"] = accessibilityObservationWarning(finished: axFinished, maxDepth: maxDepth, interactiveOnly: interactiveOnly, visibleCount: elements.count, rawCount: table.count, wakeupAttempts: wakeupAttempts, issues: collected.5)
                                if let frame = shot["frame"] { data["windowFrame"] = frame }
                                if let screenFrame = shot["screenFrame"] { data["screenFrame"] = screenFrame }
                                reply(connection, ["id": id, "ok": true, "data": data as [String: Any]])
                            case "click":
                                guard axTrusted() else { throw axNotGranted() }
                                if args["ref"] == nil, args["x"] != nil, args["y"] == nil {
                                    throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "click_pixel_needs_both_xy: 像素点击要同时给 x 和 y（现在只给了 x）"])
                                }
                                if args["ref"] == nil, args["x"] == nil, args["y"] != nil {
                                    throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "click_pixel_needs_both_xy: 像素点击要同时给 x 和 y（现在只给了 y）"])
                                }
                                if args["ref"] == nil, args["x"] != nil, args["pid"] == nil, args["bundle"] == nil {
                                    throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "click_pixel_needs_target: 像素点击需要一个正在运行的目标（pid 或 bundle）。没有目标就只能全局投递，那会**移动用户的真实光标** —— 所以这里不做。"])
                                }
                                let refPid = (args["pid"] as? Int).map { pid_t($0) }
                                if let ref = args["ref"] as? String, let pid = refPid ?? pidForRef(ref) {
                                    guard let element = observedElements(pid_t(pid))[ref] else {
                                        throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "element_ref_not_observed: ref \(ref) 不在 pid \(pid) 的最近一次观察里，先 snap 一次"])
                                    }
                                    let strategy = args["strategy"] as? String ?? "auto"
                                    let refButton = mouseButton(args["button"] as? String)
                                    let refClicks = max(1, min(3, args["clicks"] as? Int ?? 1))
                                    let axCannotExpress = refClicks > 1 || refButton != .left

                                    func physicalAtElement() async throws -> Bool {
                                        guard let frame = axFrame(element) else { return false }
                                        let point = CGPoint(x: frame["x"]! + frame["w"]!/2, y: frame["y"]! + frame["h"]!/2)
                                        try await withFocusGuard(pid_t(pid)) {
                                            try postClick(pid_t(pid), point, button: refButton, clicks: refClicks, windowID: args["window_id"] as? Int)
                                        }
                                        noteActionPoint(args, point, symbol: nil)
                                        return true
                                    }

                                    let route = try await performElementClick(strategy: strategy, requiresPhysical: axCannotExpress,
                                        physical: physicalAtElement, accessibility: {
                                            try performAccessibilityActions([kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]) {
                                                try NativeInputDispatch.action(AXUIElementPerformAction(element, $0 as CFString))
                                            }
                                        })
                                    var data: [String: Any] = ["clicked": ref, "route": route]
                                    if route == "physical" {
                                        data["clicks"] = refClicks
                                        data["clickPipeline"] = "window-local"
                                    } else {
                                        noteActionPoint(args, actionPoint(args, element: element), symbol: nil)
                                    }
                                    reply(connection, ["id": id, "ok": true, "data": data])
                                } else if let x = args["x"] as? Double, let y = args["y"] as? Double {
                                    if (args["strategy"] as? String) == "ax" {
                                        throw NSError(domain: "click", code: 65, userInfo: [NSLocalizedDescriptionKey: "strategy_ax_needs_ref: 传了坐标就只能合成鼠标事件；要 AX 点击请用 ref"])
                                    }
                                    let pid = try resolvePid(args)
                                    let point = screenPoint(pid, x, y, screenSpace: args["coord_space"] as? String == "screen")
                                    let pixelButton = mouseButton(args["button"] as? String)
                                    let pixelClicks = max(1, min(3, args["clicks"] as? Int ?? 1))
                                    try await withFocusGuard(pid) {
                                        try postClick(pid, point, button: pixelButton, clicks: pixelClicks, windowID: args["window_id"] as? Int)
                                    }
                                    noteActionPoint(args, point, symbol: nil)
                                    reply(connection, ["id": id, "ok": true, "data": ["clicked": "@\(Int(x)),\(Int(y))", "clicks": pixelClicks] as [String: Any]] as [String: Any])
                                } else {
                                    let hasX = args["x"] != nil, hasY = args["y"] != nil
                                    if hasX || hasY {
                                        throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "click_pixel_needs_both_xy: 像素点击要同时给 x 和 y（现在只有 \(hasX ? "x" : "y")）"])
                                    }
                                    if let ref = args["ref"] as? String {
                                        throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "element_ref_not_located: ref \(ref) 不在最近一次观察里（或跨了多个应用，无法唯一定位）—— 先 snap 那个应用再点"])
                                    }
                                    throw NSError(domain: "click", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "click_needs_ref_or_pixel: 要么给一个来自最近一次观察的 ref，要么给 x/y 坐标"])
                                }
                            case "drag":
                                let missingCoords = ["x1", "y1", "x2", "y2"].filter { args[$0] as? Double == nil }
                                guard missingCoords.isEmpty,
                                      let x1 = args["x1"] as? Double, let y1 = args["y1"] as? Double,
                                      let x2 = args["x2"] as? Double, let y2 = args["y2"] as? Double else {
                                    throw NSError(domain: "drag", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "drag_missing_coordinate: 缺 \(missingCoords.joined(separator: "、"))（拖拽需要 x1、y1、x2、y2 四个坐标）"])
                                }
                                let pid = try resolvePid(args)
                                let screenSpace = args["coord_space"] as? String == "screen"
                                let from = screenPoint(pid, x1, y1, screenSpace: screenSpace)
                                let to = screenPoint(pid, x2, y2, screenSpace: screenSpace)
                                try await withFocusGuard(pid) { try postDrag(pid, from: from, to: to, button: mouseButton(args["button"] as? String), windowID: args["window_id"] as? Int) }
                                noteActionPoint(args, to, symbol: nil, action: .drag)
                                reply(connection, ["id": id, "ok": true, "data": ["dragged": "@\(Int(x1)),\(Int(y1))→@\(Int(x2)),\(Int(y2))"] as [String: Any]] as [String: Any])
                            case "perform_secondary_action":
                                let pid = try resolvePid(args)
                                if let ref = args["ref"] as? String {
                                    guard let element = observedElements(pid)[ref] else {
                                        throw NSError(domain: "menu", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "element_ref_not_observed: ref \(ref) 不在 pid \(Int(pid)) 的最近一次观察里，先 snap 一次"])
                                    }
                                    let requested = args["secondary_action"] as? String ?? (kAXShowMenuAction as String)
                                    let status = accessibilityActionResult(try NativeInputDispatch.action(AXUIElementPerformAction(element, requested as CFString)))
                                    if requested != (kAXShowMenuAction as String) {
                                        if case .unknown(let code) = status {
                                            throw NSError(domain: "action", code: 65, userInfo: [NSLocalizedDescriptionKey:
                                                "secondary_action_outcome_unknown: 无障碍动作结果未知 (\(code))，不要重试；先观察目标"])
                                        }
                                        guard status == .success else {
                                            throw NSError(domain: "action", code: 65, userInfo: [NSLocalizedDescriptionKey: "secondary_action_unsupported: 控件不支持指定的无障碍动作"])
                                        }
                                        noteActionPoint(args, actionPoint(args, element: element), symbol: nil)
                                        reply(connection, ["id": id, "ok": true, "data": ["action": requested, "ref": ref, "route": "ax"] as [String: Any]])
                                    } else {
                                        if case .unknown(let code) = status {
                                            throw NSError(domain: "menu", code: 65, userInfo: [NSLocalizedDescriptionKey:
                                                "secondary_action_outcome_unknown: 菜单动作结果未知 (\(code))，不要重试；先观察目标"])
                                        }
                                        if status != .success && axFrame(element) == nil {
                                            throw NSError(domain: "menu", code: 65, userInfo: [NSLocalizedDescriptionKey:
                                                "element_has_no_context_menu: 这个元素既不响应 AXShowMenu，也没有可点击的坐标（可能是个容器）。改用它的子元素，或先 snap 看清结构"])
                                        }
                                        if status != .success, let frame = axFrame(element) {
                                            let point = CGPoint(x: frame["x"]! + frame["w"]!/2, y: frame["y"]! + frame["h"]!/2)
                                            try await withFocusGuard(pid) {
                                                try postClick(pid, point, button: .right, clicks: 1, windowID: args["window_id"] as? Int)
                                            }
                                        }
                                        noteActionPoint(args, actionPoint(args, element: element), symbol: nil)
                                        reply(connection, ["id": id, "ok": true, "data": ["menu": ref, "route": status == .success ? "ax" : "physical"] as [String: Any]] as [String: Any])
                                    }
                                } else if let x = args["x"] as? Double, let y = args["y"] as? Double {
                                    guard args["secondary_action"] == nil else {
                                        throw NSError(domain: "action", code: 64, userInfo: [NSLocalizedDescriptionKey: "secondary_action_requires_ref"])
                                    }
                                    let point = screenPoint(pid, x, y, screenSpace: args["coord_space"] as? String == "screen")
                                    try await withFocusGuard(pid) {
                                        try postClick(pid, point, button: .right, clicks: 1, windowID: args["window_id"] as? Int)
                                    }
                                    noteActionPoint(args, point, symbol: nil)
                                    reply(connection, ["id": id, "ok": true, "data": ["menu": "@\(Int(x)),\(Int(y))"] as [String: Any]] as [String: Any])
                                } else { throw NSError(domain: "menu", code: 64, userInfo: [NSLocalizedDescriptionKey: "menu_needs_ref_or_pixel: 要么给一个来自最近一次观察的 ref，要么给 x/y 坐标"]) }
                            case "type":
                                guard let ref = args["ref"] as? String, let pid = args["pid"] as? Int, let text = args["text"] as? String else {
                                    throw NSError(domain: "type", code: 64, userInfo: [NSLocalizedDescriptionKey: "type_missing_argument: 需要 ref、pid 和 text"])
                                }
                                guard let element = observedElements(pid_t(pid))[ref] else {
                                    throw NSError(domain: "type", code: 64, userInfo: [NSLocalizedDescriptionKey: "element_ref_not_observed: ref \(ref) 不在 pid \(pid) 的最近一次观察里，先 snap 一次"])
                                }
                                let mode = args["mode"] as? String ?? ((args["append"] as? Bool ?? false) ? "append" : "replace")
                                if mode == "insert" {
                                    let expected = accessibilityTextAfterInsertion(axCopy(element, kAXValueAttribute as String) as? String,
                                        range: accessibilityTextRange(axCopy(element, kAXSelectedTextRangeAttribute as String)), text: text)
                                    let insertStatus = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFTypeRef))
                                    try requireAccessibilityAttributeWrite(insertStatus, unsupported: "text_input_ax_unsupported", unknown: "text_input_outcome_unknown")
                                    var data: [String: Any] = ["inserted": text.count, "mode": "insert", "route": "ax"]
                                    data.merge(accessibilityAttributeWriteEvidence(expected: expected.map { $0 as CFTypeRef }, actual: axCopy(element, kAXValueAttribute as String))) { _, new in new }
                                    reply(connection, ["id": id, "ok": true, "data": data])
                                    return
                                }
                                let append = mode == "append"
                                let current = append ? axCopy(element, kAXValueAttribute as String) as? String : nil
                                let next = try accessibilityTextValue(current, text: text, append: append)
                                let typeStatus = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, next as CFTypeRef))
                                try requireAccessibilityAttributeWrite(typeStatus, unsupported: "element_value_unsupported", unknown: "value_action_outcome_unknown")
                                var data: [String: Any] = ["typed": next.count, "appended": append, "route": "ax"]
                                data.merge(accessibilityAttributeWriteEvidence(expected: next as CFTypeRef, actual: axCopy(element, kAXValueAttribute as String))) { _, new in new }
                                reply(connection, ["id": id, "ok": true, "data": data])
                            case "press":
                                guard let ref = args["ref"] as? String, let pid = args["pid"] as? Int, let key = args["key"] as? String else {
                                    throw NSError(domain: "press", code: 64, userInfo: [NSLocalizedDescriptionKey: "press_missing_argument: 需要 ref、pid 和 key"])
                                }
                                guard let element = observedElements(pid_t(pid))[ref] else {
                                    throw NSError(domain: "press", code: 64, userInfo: [NSLocalizedDescriptionKey: "element_ref_not_observed: ref \(ref) 不在 pid \(pid) 的最近一次观察里，先 snap 一次"])
                                }
                                let actions: [String: String] = [
                                    "Enter": kAXConfirmAction as String,
                                    "Escape": kAXCancelAction as String,
                                    "Space": kAXPressAction as String,
                                    "Increment": kAXIncrementAction as String,
                                    "Decrement": kAXDecrementAction as String,
                                    "ShowMenu": kAXShowMenuAction as String,
                                ]
                                guard let action = actions[key] else {
                                    throw NSError(domain: "press", code: 64, userInfo: [NSLocalizedDescriptionKey: "unknown_press_key: 只支持 \(actions.keys.sorted().joined(separator: "/"))"])
                                }
                                let pressStatus = try NativeInputDispatch.action(AXUIElementPerformAction(element, action as CFString))
                                switch accessibilityActionResult(pressStatus) {
                                case .success: break
                                case .unsupported:
                                    throw NSError(domain: "press", code: 66, userInfo: [NSLocalizedDescriptionKey: "element_action_unsupported: 这个控件不接受 \(key)"])
                                case .unknown(let code):
                                    throw NSError(domain: "press", code: 65, userInfo: [NSLocalizedDescriptionKey: "press_action_outcome_unknown: 控件动作结果未知 (\(code))，不要重试；先观察目标"])
                                }
                                reply(connection, ["id": id, "ok": true, "data": ["pressed": key, "action": action, "route": "ax"] as [String: Any]])
                            case "set_value":
                                guard let ref = args["ref"] as? String, let pid = args["pid"] as? Int, let value = args["value"] else {
                                    throw NSError(domain: "value", code: 64, userInfo: [NSLocalizedDescriptionKey: "set_value_missing_argument: 需要 ref、pid 和 value"])
                                }
                                guard let element = observedElements(pid_t(pid))[ref] else {
                                    throw NSError(domain: "value", code: 64, userInfo: [NSLocalizedDescriptionKey: "element_ref_not_observed: ref \(ref) 不在 pid \(pid) 的最近一次观察里，先 snap 一次"])
                                }
                                let status = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef))
                                try requireAccessibilityAttributeWrite(status, unsupported: "element_value_unsupported", unknown: "value_action_outcome_unknown")
                                var data = accessibilityAttributeWriteEvidence(expected: value as CFTypeRef, actual: axCopy(element, kAXValueAttribute as String))
                                data["ref"] = ref
                                noteActionPoint(args, actionPoint(args, element: element), symbol: "keyboard", action: .type)
                                reply(connection, ["id": id, "ok": true, "data": data])
                            case "select_text":
                                guard let ref = args["ref"] as? String, let pid = args["pid"] as? Int else {
                                    throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "select_text_missing_argument: 需要 ref 和 pid"])
                                }
                                guard let element = observedElements(pid_t(pid))[ref] else {
                                    throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "element_ref_not_observed: ref \(ref) 不在 pid \(pid) 的最近一次观察里，先 snap 一次"])
                                }
                                if let match = args["match_text"] as? String {
                                    guard args["text"] == nil, args["location"] == nil, args["length"] == nil else {
                                        throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "text_match_invalid"])
                                    }
                                    guard let value = axCopy(element, kAXValueAttribute as String) as? String else {
                                        throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "text_match_unavailable"])
                                    }
                                    let selected = try matchingTextRange(in: value, match: match, prefix: args["prefix"] as? String, suffix: args["suffix"] as? String, selectionType: args["selection_type"] as? String ?? "text")
                                    guard axCopy(element, kAXValueAttribute as String) as? String == value else {
                                        throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "text_match_changed"])
                                    }
                                    var range = CFRange(location: selected.location, length: selected.length)
                                    guard let axRange = AXValueCreate(.cfRange, &range) else { throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "selection_range_invalid"]) }
                                    try requireAccessibilityAttributeWrite(NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, axRange)), unsupported: "selection_unsupported", unknown: "selection_outcome_unknown")
                                    var data: [String: Any] = ["location": selected.location, "length": selected.length, "matched": true]
                                    data.merge(accessibilityAttributeWriteEvidence(expected: axRange, actual: axCopy(element, kAXSelectedTextRangeAttribute as String))) { _, new in new }
                                    noteActionPoint(args, actionPoint(args, element: element), symbol: "keyboard", action: .type)
                                    reply(connection, ["id": id, "ok": true, "data": data])
                                } else if let text = args["text"] as? String {
                                    let expected = accessibilityTextAfterInsertion(axCopy(element, kAXValueAttribute as String) as? String,
                                        range: accessibilityTextRange(axCopy(element, kAXSelectedTextRangeAttribute as String)), text: text)
                                    let status = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFTypeRef))
                                    try requireAccessibilityAttributeWrite(status, unsupported: "selection_unsupported", unknown: "selection_outcome_unknown")
                                    var data = accessibilityAttributeWriteEvidence(expected: expected.map { $0 as CFTypeRef }, actual: axCopy(element, kAXValueAttribute as String))
                                    data["ref"] = ref
                                    noteActionPoint(args, actionPoint(args, element: element), symbol: "keyboard", action: .type)
                                    reply(connection, ["id": id, "ok": true, "data": data])
                                } else if let location = args["location"] as? Int {
                                    let length = args["length"] as? Int ?? 0
                                    var range = CFRange(location: location, length: length)
                                    guard let axRange = AXValueCreate(.cfRange, &range) else {
                                        throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "selection_range_invalid"])
                                    }
                                    let status = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, axRange))
                                    try requireAccessibilityAttributeWrite(status, unsupported: "selection_unsupported", unknown: "selection_outcome_unknown")
                                    var data = accessibilityAttributeWriteEvidence(expected: axRange, actual: axCopy(element, kAXSelectedTextRangeAttribute as String))
                                    data["cursor"] = location
                                    noteActionPoint(args, actionPoint(args, element: element), symbol: "keyboard", action: .type)
                                    reply(connection, ["id": id, "ok": true, "data": data])
                                } else {
                                    throw NSError(domain: "select", code: 64, userInfo: [NSLocalizedDescriptionKey: "select_text requires text or location"])
                                }
                            case "type_text":
                                let pid = try resolvePid(args)
                                let text = args["text"] as? String ?? ""
                                var method = args["input_method"] as? String ?? "auto"
                                var plannedStrokes: [PhysicalStroke]?
                                var automaticTarget: AXUIElement?
                                var insertedByAutomaticAX = false
                                var writeEvidence: [String: Any]?
                                if method == "auto" {
                                    if let ref = args["ref"] as? String {
                                        guard let element = observedElements(pid)[ref] else {
                                            throw NSError(domain: "type_text", code: 64, userInfo: [NSLocalizedDescriptionKey: "element_ref_not_observed: observe again before typing"])
                                        }
                                        automaticTarget = element
                                    }
                                    insertedByAutomaticAX = try automaticAccessibilityTextInsert(target: automaticTarget, writable: { element in
                                        var writable = DarwinBoolean(false)
                                        return AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &writable) == .success && writable.boolValue
                                    }, write: { element in
                                        let expected = accessibilityTextAfterInsertion(axCopy(element, kAXValueAttribute as String) as? String,
                                            range: accessibilityTextRange(axCopy(element, kAXSelectedTextRangeAttribute as String)), text: text)
                                        let status = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFTypeRef))
                                        if status == .success { writeEvidence = accessibilityAttributeWriteEvidence(expected: expected.map { $0 as CFTypeRef }, actual: axCopy(element, kAXValueAttribute as String)) }
                                        return status
                                    })
                                    if !insertedByAutomaticAX { plannedStrokes = try? await MainActor.run { try PhysicalInput.currentLayoutPlan(text) } }
                                    method = PhysicalInput.autoRoute(axWritable: insertedByAutomaticAX, physicalAvailable: plannedStrokes != nil)
                                }
                                switch method {
                                case "unicode":
                                    try await withFocusGuard(pid) {
                                        if let automaticTarget { try requireFocusedTextTarget(pid, automaticTarget) }
                                        try postUnicode(pid, text, windowID: args["window_id"] as? Int)
                                    }
                                case "ax":
                                    if insertedByAutomaticAX { break }
                                    guard let ref = args["ref"] as? String else {
                                        throw NSError(domain: "type_text", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "input_method_requires_ref: input_method=ax 需要 ref（AX 写入是按元素走的，不是按焦点）。要按焦点输入就用 auto 或 unicode。"])
                                    }
                                    guard let element = observedElements(pid)[ref] else {
                                        throw NSError(domain: "type_text", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                            "element_ref_not_observed: ref \(ref) 不在 pid \(Int(pid)) 的最近一次观察里，先 snap 一次"])
                                    }
                                    let expected = accessibilityTextAfterInsertion(axCopy(element, kAXValueAttribute as String) as? String,
                                        range: accessibilityTextRange(axCopy(element, kAXSelectedTextRangeAttribute as String)), text: text)
                                    let writeStatus = try NativeInputDispatch.attribute(AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFTypeRef))
                                    try requireAccessibilityAttributeWrite(writeStatus, unsupported: "text_input_ax_unsupported", unknown: "text_input_outcome_unknown")
                                    writeEvidence = accessibilityAttributeWriteEvidence(expected: expected.map { $0 as CFTypeRef }, actual: axCopy(element, kAXValueAttribute as String))
                                case "physical":
                                    let strokes: [PhysicalStroke]
                                    if let plannedStrokes { strokes = plannedStrokes }
                                    else { strokes = try await MainActor.run { try PhysicalInput.currentLayoutPlan(text) } }
                                    try await withFocusGuard(pid) {
                                        if let automaticTarget { try requireFocusedTextTarget(pid, automaticTarget) }
                                        for stroke in strokes {
                                            try postKey(pid, keyCode: stroke.keyCode, flags: stroke.flags, windowID: args["window_id"] as? Int)
                                        }
                                    }
                                default:
                                    throw NSError(domain: "type_text", code: 64, userInfo: [NSLocalizedDescriptionKey:
                                        "unknown_input_method: \"\(method)\"。可用：auto | physical | unicode | ax"])
                                }
                                let typedElement: AXUIElement? = (args["ref"] as? String).flatMap { observedElements(pid)[$0] }
                                noteActionPoint(args, actionPoint([:], element: typedElement), symbol: "keyboard", action: .type)
                                var typed: [String: Any] = ["typed": text.count, "inputMethod": method]
                                if let writeEvidence { typed.merge(writeEvidence) { _, new in new } }
                                if method != "ax", let warning = keyDeliveryWarning(pid) {
                                    typed["warning"] = warning
                                    typed["verification_note"] = "sent, but could not confirm it landed"
                                }
                                if let guardWarning = focusGuardWarning() { typed["focusGuardWarning"] = guardWarning }
                                reply(connection, ["id": id, "ok": true, "data": typed])
                            case "press_key":
                                let pid = try resolvePid(args)
                                let combo = args["key"] as? String ?? ""
                                guard let (keyCode, flags) = parseKeyCombo(combo) else { throw NSError(domain: "key", code: 64, userInfo: [NSLocalizedDescriptionKey: "unknown_key"]) }
                                let global = args["global"] as? Bool ?? false
                                var viaMenu = false
                                try await withFocusGuard(pid) {
                                    if !global, let windowID = args["window_id"] as? Int {
                                        viaMenu = try performBackgroundMenuShortcut(pid, windowID: windowID, keyCode: keyCode, flags: flags)
                                    }
                                    if !viaMenu { try postKey(pid, keyCode: keyCode, flags: flags, global: global, windowID: args["window_id"] as? Int) }
                                }
                                noteActionPoint(args, nil, symbol: "keyboard", action: .type)
                                var pressed: [String: Any] = ["pressed": combo, "global": global]
                                if viaMenu { pressed["via"] = "menu_ax_press"; pressed["route"] = "ax" }
                                else if let warning = keyDeliveryWarning(pid) { pressed["warning"] = warning }
                                reply(connection, ["id": id, "ok": true, "data": pressed])
                            case "scroll":
                                let scrollRefOnlyPid: pid_t? = (args["ref"] as? String).flatMap { pidForRef($0) }
                                let pid = try resolvePid(args, fallbackPid: scrollRefOnlyPid)
                                let direction = args["direction"] as? String ?? "down"
                                let amount = args["amount"] as? Int ?? 3
                                let route = args["x"] != nil ? "wheel" : (args["route"] as? String ?? "auto")
                                let wheelDirection = args["wheel_direction"] as? String ?? direction
                                let refArea: AXUIElement? = try scrollReference(args["ref"] as? String, lookup: { observedElements(pid)[$0] })
                                let scrollPoint: CGPoint?
                                if let x = args["x"] as? Double, let y = args["y"] as? Double {
                                    scrollPoint = screenPoint(pid, x, y, screenSpace: args["coord_space"] as? String == "screen")
                                } else if let refArea {
                                    scrollPoint = actionPoint([:], element: refArea)
                                } else {
                                    scrollPoint = windowScreenBounds(pid: Int(pid), windowID: args["window_id"] as? Int).map {
                                        CGPoint(x: $0["x"]! + $0["w"]! / 2, y: $0["y"]! + $0["h"]! / 2)
                                    }
                                }
                                noteActionPoint(args, scrollPoint, symbol: "arrow." + direction, action: .scroll)
                                let pagesArg = (args["pages"] as? Double) ?? (args["pages"] as? Int).map(Double.init)
                                var data = route == "wheel" ? nil : try await withFocusGuard(pid) { try axScroll(pid, direction: direction, notches: amount, pages: pagesArg, refArea: refArea) }
                                if data == nil && route != "ax" {
                                    try await withFocusGuard(pid) {
                                        let windowID = (args["window_id"] as? Int) ?? NativeObservationContext.current?.windowID
                                        guard let windowID, let setLocation = setWindowLocationFn,
                                              let origin = windowScreenBounds(pid: Int(pid), windowID: windowID) else {
                                            throw NSError(domain: "scroll", code: 64, userInfo: [NSLocalizedDescriptionKey: "scroll_target_unavailable: exact target window is unavailable; observe again"])
                                        }
                                        let notches = pagesArg.map { max(1, Int(($0 * linesPerPage).rounded())) } ?? amount
                                        let wheelSign: Int32 = {
                                            switch wheelDirection {
                                            case "up", "left": return Int32(notches)
                                            default: return Int32(-notches)
                                            }
                                        }()
                                        let event = try scrollWheelEvent(pid: pid, windowID: windowID, point: scrollPoint,
                                            vertical: (wheelDirection == "up" || wheelDirection == "down") ? wheelSign : 0,
                                            horizontal: (wheelDirection == "left" || wheelDirection == "right") ? wheelSign : 0)
                                        setLocation(event, CGPoint(x: event.location.x - (origin["x"] ?? 0), y: event.location.y - (origin["y"] ?? 0)))
                                        try NativeInputDispatch.beginInput()
                                        event.postToPid(pid)
                                    }
                                    data = ["scrolled": direction, "route": "wheel", "unit": pagesArg == nil ? "notches" : "pages(estimated as \(max(1, Int(((pagesArg ?? 1) * linesPerPage).rounded()))) notches)"]
                                }
                                if var result = data {
                                    if let guardWarning = focusGuardWarning() { result["guardWarning"] = guardWarning }
                                    reply(connection, ["id": id, "ok": true, "data": result] as [String: Any])
                                } else {
                                    reply(connection, ["id": id, "ok": false, "error": ["code": "scroll_route_unavailable", "message": "这个滚动区既不暴露 AXScrollBar，也不接受滚轮事件。"] as [String: Any]] as [String: Any])
                                }
                            default:
                                throw NSError(domain: "method", code: 64, userInfo: [NSLocalizedDescriptionKey: "unknown_cmd"])
                            }
                        } catch let error as NSError {
                            reply(connection, ["id": id, "ok": false, "error": ["code": error.userInfo[NSLocalizedDescriptionKey] as? String ?? "action_failed", "message": error.localizedDescription]])
                        }
                            }
                        } catch {
                            reply(connection, ["id": id, "ok": false, "error": ["code": error.localizedDescription]])
                        }
                        }
                    }
                }
            }
        }
    }
}
_ = NSApplication.shared
NSApp.setActivationPolicy(.accessory)
NSApp.finishLaunching()
NSApp.run()
