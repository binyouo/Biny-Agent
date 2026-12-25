import AppKit
import CoreGraphics
import Foundation

private func appshotFailure(_ message: String) -> CUError { CUError.internalError(message) }

/// 把外部只会回调一次的结果交给 continuation；超时和正常完成谁先到用谁。
private final class ContextBox: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<[String: Any], Never>?
    init(_ continuation: CheckedContinuation<[String: Any], Never>) { self.continuation = continuation }
    func finish(_ value: [String: Any]) {
        lock.lock(); let pending = continuation; continuation = nil; lock.unlock()
        pending?.resume(returning: value)
    }
}

/// 窗口截取的热键监听。Alma 的监听只支持双击修饰键，Biny 的设置还允许组合键，所以热键由这里处理，
/// 截图和辅助功能读取都用 Alma 的实现。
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
    var subscriber: Daemon.ConnectionContext?
    var captureOptions: [String: Any] = [:]
    private var monitorEpoch = 0
    /// 与控件引用分开存放，截取窗口不影响正在进行的操作。
    private let store = ElementStore()
    private let outputDir: String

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

    func start(_ args: [String: Any], connection: Daemon.ConnectionContext?) throws -> [String: Any] {
        guard let raw = args["hotkey"] as? String, let spec = parseHotkey(raw) else {
            throw appshotFailure("invalid_hotkey: 写法如 Ctrl+Alt+C、Ctrl+Shift+Space，或 double-cmd")
        }
        if let owner = subscriber, owner !== connection {
            guard !owner.alive else { throw appshotFailure("appshot_monitor_owned") }
            disarm()
        }
        guard connection?.alive != false else { throw appshotFailure("appshot_connection_closed") }
        guard arm(spec, raw: raw) else {
            throw appshotFailure("appshot_tap_unavailable: 会话级事件 tap 建不起来（需要辅助功能权限）")
        }
        if args["emit_events"] as? Bool == true { subscriber = connection; captureOptions = args }
        return ["hotkey": raw, "armed": true]
    }

    func stop(connection: Daemon.ConnectionContext?) -> [String: Any] {
        if subscriber == nil || subscriber === connection { disarm() }
        return ["armed": false]
    }

    func status(connection: Daemon.ConnectionContext?) -> [String: Any?] {
        [
            "armed": isArmed, "hotkey": hotkey, "owned": connection != nil && subscriber === connection,
            "lastCapture": lastCapturePath ?? "", "live": isLive, "eventsSeen": eventsSeen,
            "tapDisables": disableCount, "tapDisablesRecovered": recoveredCount, "captureError": captureError
        ]
    }

    private func arm(_ spec: HotkeySpec, raw: String) -> Bool {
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
                MainActor.assumeIsolated { monitor.handle(type: type, event: event) }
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

    private func handle(type: CGEventType, event: CGEvent) {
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
        let modifiers: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]
        let flags = event.flags.intersection(modifiers)
        if let bare = spec.bareModifier {
            if modifierTaps.update(pressed: flags.contains(bare), both: spec.bothHeld(in: event.flags), interrupted: type == .keyDown || !flags.isSubset(of: bare), now: ProcessInfo.processInfo.systemUptime) { fire() }
            return
        }
        guard type == .keyDown, event.getIntegerValueField(.keyboardEventKeycode) == Int64(spec.keyCode ?? 0), flags == spec.flags else { return }
        fire()
    }

    private func push(_ destination: Daemon.ConnectionContext, _ data: [String: Any]) -> Bool {
        guard destination.alive, var line = try? JSONSerialization.data(withJSONObject: ["event": "appshot", "data": data]) else { return false }
        line.append(0x0A)
        destination.send(line: line)
        return true
    }

    private func fire() {
        guard let destination = subscriber else { return }
        let id = UUID().uuidString, epoch = monitorEpoch, options = captureOptions
        _ = push(destination, ["type": "starting", "id": id])
        Task {
            do {
                let data = try await captureFrontmost(options)
                guard epoch == monitorEpoch, push(destination, ["type": "captured", "id": id, "data": data]) else {
                    if let file = data["path"] as? String { try? FileManager.default.removeItem(atPath: file) }
                    return
                }
                sendDeferredContext(data, id: id, destination: destination)
            } catch {
                captureError = BinyHost.message(error)
                if epoch == monitorEpoch { _ = push(destination, ["type": "failed", "id": id, "error": BinyHost.message(error)]) }
            }
        }
    }

    func captureFrontmost(_ args: [String: Any]) async throws -> [String: Any] {
        guard !capturing else { throw appshotFailure("appshot_capture_busy") }
        capturing = true; defer { capturing = false }
        let excluded = BinyHost.strings(args["exclude_bundles"])
        if args["wait_frontmost"] as? Bool == true {
            let deadline = Date().addingTimeInterval(1.2)
            while excluded.contains(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "") && Date() < deadline { try await Task.sleep(nanoseconds: 20_000_000) }
        }
        guard let front = NSWorkspace.shared.frontmostApplication,
              front.processIdentifier != getpid(), let bundle = front.bundleIdentifier else {
            throw appshotFailure("appshot_frontmost_unavailable")
        }
        if let expected = args["expected_bundle"] as? String, expected != bundle { throw appshotFailure("appshot_frontmost_changed") }
        if excluded.contains(bundle) { throw appshotFailure("appshot_application_excluded") }
        guard CGPreflightScreenCaptureAccess() else { throw CUError.scDenied() }
        let pid = front.processIdentifier
        guard let window = WindowList.topWindow(for: pid) else { throw appshotFailure("appshot_no_window") }
        let out = outputDir + "/appshot-\(UUID().uuidString).jpg"
        let maxWidth = args["max_width"] as? Int ?? 1280
        let result = try await captureAppshotSnapshot(screenshot: {
            do {
                var shot = Capture.captureWindowFast(windowId: window.id, outputPath: out, maxWidth: maxWidth)
                if shot == nil { shot = try await Capture.captureWindow(windowId: window.id, outputPath: out, maxWidth: maxWidth) }
                guard let shot else { return ["screenshot_error": "appshot_capture_failed"] }
                return ["path": shot.path, "width": shot.width, "height": shot.height]
            } catch { return ["screenshot_error": BinyHost.message(error)] }
        }, validateTarget: {
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid && WindowList.topWindow(for: pid)?.id == window.id
        }, collectContext: {
            let bounds = window.bounds
            var details: [String: Any] = [
                "windowId": Int(window.id), "appName": front.localizedName ?? bundle,
                "frame": ["x": Double(bounds.minX), "y": Double(bounds.minY), "w": Double(bounds.width), "h": Double(bounds.height)]
            ]
            if let title = window.title, !title.isEmpty { details["title"] = title }
            if args["include_ax"] as? Bool == true {
                if args["async_context"] as? Bool == true { details["axPending"] = true }
                else { details.merge(await self.collectContext(pid: pid, window: window.id)) { _, new in new } }
            }
            if let icon = appshotIconDataURL(front.icon) { details["appIcon"] = icon }
            return details
        }, discard: { try? FileManager.default.removeItem(atPath: out) })
        chmod(out, 0o600)
        lastCapturePath = out; captureError = nil
        Task { try? await Task.sleep(nanoseconds: 300_000_000_000); try? FileManager.default.removeItem(atPath: out) }
        return result.merging(["bundleId": bundle, "pid": Int(pid)]) { _, new in new }
    }

    private func collectContext(pid: pid_t, window: CGWindowID) async -> [String: Any] {
        guard AXBridge.isTrusted(prompt: false) else { return ["axError": "accessibility_not_granted"] }
        let store = self.store
        return await withCheckedContinuation { continuation in
            let box = ContextBox(continuation)
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let snap = try AXBridge.snapshot(bundle: nil, pid: pid, windowId: window, depth: 12, interactiveOnly: false, store: store, wakeupSeconds: 0.2)
                    let elements = snap.elements.prefix(200).map { $0.toDict().compactMapValues { $0 } }
                    let data = try JSONSerialization.data(withJSONObject: Array(elements), options: [.withoutEscapingSlashes])
                    box.finish(["axText": String((String(data: data, encoding: .utf8) ?? "").prefix(24000))])
                } catch { box.finish(["axError": BinyHost.message(error)]) }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + 3) { box.finish(["axError": "accessibility_timeout"]) }
        }
    }

    func sendDeferredContext(_ captured: [String: Any], id: String, destination: Daemon.ConnectionContext) {
        guard captured["axPending"] as? Bool == true, let pid = captured["pid"] as? Int, let window = captured["windowId"] as? Int else { return }
        Task {
            let data = await collectContext(pid: pid_t(pid), window: CGWindowID(window))
            _ = push(destination, ["type": "context", "id": id, "data": data])
        }
    }
}
