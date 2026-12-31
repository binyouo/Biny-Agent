import Foundation
import AppKit
import ApplicationServices

func emit(_ value: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: value), let text = String(data: data, encoding: .utf8) { print(text); fflush(stdout) }
}
func requestPermission(_ permission: String) {
    if permission == "screen-recording" { _ = CGRequestScreenCaptureAccess() }
    if permission == "accessibility" { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
}
// 设置页可在未启用记录时查询权限，不启动事件监听，也不请求授权。
if CommandLine.arguments.contains("--permissions") {
    emit(["screenRecordingGranted": CGPreflightScreenCaptureAccess(), "accessibilityGranted": AXIsProcessTrusted()])
    exit(0)
}
// 授权引导按固定间隔调用：授权结果，以及系统设置窗口在屏幕上的位置（左上角原点）。读取窗口位置不需要屏幕录制权限。
if CommandLine.arguments.contains("--permission-guide") {
    var value: [String: Any] = ["screenRecordingGranted": CGPreflightScreenCaptureAccess(), "accessibilityGranted": AXIsProcessTrusted()]
    let owners = Set(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").map { $0.processIdentifier })
    let windows = owners.isEmpty ? [] : CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let frames = windows.compactMap { info -> CGRect? in
        guard let owner = info[kCGWindowOwnerPID as String] as? pid_t, owners.contains(owner), info[kCGWindowLayer as String] as? Int == 0,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds) else { return nil }
        return frame.width > 320 && frame.height > 240 ? frame : nil
    }
    if let frame = frames.max(by: { $0.width * $0.height < $1.width * $1.height }) {
        value["settingsWindow"] = ["x": Int(frame.minX), "y": Int(frame.minY), "width": Int(frame.width), "height": Int(frame.height)]
    }
    emit(value)
    exit(0)
}
if CommandLine.arguments.contains("--request-permission") {
    requestPermission(CommandLine.arguments.last ?? "")
    exit(0)
}
var settings: [String: Any] = [:]
var monitors: [Any] = []
var observers: [NSObjectProtocol] = []
var locked = false
var statusTimer: Timer?
func timestamp() -> String { let format = ISO8601DateFormatter(); format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return format.string(from: Date()) }
func context() -> [String: Any] {
    let app = NSWorkspace.shared.frontmostApplication
    var result: [String: Any] = [:]
    if let name = app?.localizedName { result["application"] = name }
    if let bundle = app?.bundleIdentifier { result["bundleId"] = bundle }
    return result
}
func event(_ kind: String, _ values: [String: Any] = [:]) {
    var value = context()
    let sensitive = settings["sensitiveApplications"] as? [String] ?? []
    if let bundle = value["bundleId"] as? String, sensitive.contains(bundle) {
        value.removeValue(forKey: "windowTitle")
        value["fallbackReason"] = "sensitive_app"
    } else { value.merge(values) { _, new in new } }
    value["type"] = "event"; value["eventType"] = kind; value["occurredAt"] = timestamp()
    emit(value)
}
func status() {
    var value = context()
    value["currentApplication"] = value.removeValue(forKey: "application")
    value["type"] = "status"; value["status"] = "running"
    value["screenRecordingGranted"] = CGPreflightScreenCaptureAccess()
    value["accessibilityGranted"] = AXIsProcessTrusted()
    value["screenLocked"] = locked
    value["thermalThrottled"] = ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    if let anyInput = CGEventType(rawValue: ~0) {
        value["systemIdleMs"] = Int(CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput) * 1000)
    }
    emit(value)
}
func start() {
    monitors.forEach { NSEvent.removeMonitor($0) }; monitors = []
    observers.forEach { NSWorkspace.shared.notificationCenter.removeObserver($0); DistributedNotificationCenter.default().removeObserver($0) }; observers = []
    statusTimer?.invalidate()
    status()
    if settings["inputMonitoringEnabled"] as? Bool != false {
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown], handler: { input in
            guard !locked else { return }
            if input.type == .keyDown { event("keypress", ["keyCode": Int(input.keyCode), "keyModifiers": input.modifierFlags.rawValue, "inputEventCount": 1]) }
            else { event("click", ["mouseX": input.locationInWindow.x, "mouseY": input.locationInWindow.y, "mouseButton": String(input.buttonNumber), "inputEventCount": 1]) }
        }) { monitors.append(monitor) }
    }
    observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { _ in event("app_focus") })
    observers.append(DistributedNotificationCenter.default().addObserver(forName: NSNotification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { _ in locked = true; event("lock"); status() })
    observers.append(DistributedNotificationCenter.default().addObserver(forName: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { _ in locked = false; event("unlock"); status() })
    statusTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in status() }
    event("app_focus")
}
DispatchQueue.global().async {
    while let line = readLine() {
        guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async {
            switch command["type"] as? String {
            case "start": settings = command["settings"] as? [String: Any] ?? [:]; start()
            case "stop": exit(0)
            case "request_permission":
                requestPermission(command["permission"] as? String ?? "")
                status()
            default: break
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
RunLoop.main.run()
