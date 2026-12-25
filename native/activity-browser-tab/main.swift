// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/browserAppleScript.ts（BROWSER_TAB_SWIFT_SOURCE），提交 bc925c3。
// 常驻进程：读取浏览器标签，以及用辅助功能读取前台窗口标题。
// 改动：是否为浏览器改为读取应用自己的 Info.plist；浏览器只报告身份，不读取标题和网页。

import ApplicationServices
import Cocoa
import Foundation

// Background-only, like the input monitor: macOS 27 registers a bare
// executable spawned by Alma under Alma's bundle id, and anything but
// .prohibited can surface as an extra Alma icon in the Dock.
NSApplication.shared.setActivationPolicy(.prohibited)
setbuf(stdout, nil)

func reply(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let line = String(data: data, encoding: .utf8) {
        print(line)
    }
}

// ── Front window over Accessibility ──
// The focused window's title, for apps that are not browsers.

func axValue(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success else { return nil }
    return v
}

func axString(_ el: AXUIElement, _ name: String) -> String {
    (axValue(el, name) as? String) ?? ""
}

func axElement(_ el: AXUIElement, _ name: String) -> AXUIElement? {
    guard let v = axValue(el, name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

// 声明能打开 https 的应用算浏览器。直接读 Info.plist：LaunchServices 首次查询可能要一分钟，期间无痕标题会被当成普通标题。
// 读不到时返回 nil，调用方不能当作普通应用处理。
let linkHandlers: Set<String> = ["com.googlecode.iterm2"]
func isBrowser(_ app: NSRunningApplication?) -> Bool? {
    guard let app = app, let url = app.bundleURL else { return nil }
    if let id = app.bundleIdentifier, linkHandlers.contains(id) { return false }
    // iPhone、iPad 应用的 Info.plist 在 WrappedBundle 里。
    for location in [url, url.appendingPathComponent("WrappedBundle")] {
        guard let info = Bundle(url: location)?.infoDictionary, info["CFBundleIdentifier"] != nil else { continue }
        let types = info["CFBundleURLTypes"] as? [[String: Any]] ?? []
        return types.contains { (($0["CFBundleURLSchemes"] as? [String]) ?? []).contains { $0.lowercased() == "https" } }
    }
    return nil
}

// Each Accessibility call gets axCallTimeout (an app that does not answer is not waited on).
let axCallTimeout: Float = 0.5

func frontWindow(_ expected: String) -> [String: Any] {
    let system = AXUIElementCreateSystemWide()
    // On the system-wide element this is every element's timeout.
    AXUIElementSetMessagingTimeout(system, axCallTimeout)
    guard let app = axElement(system, kAXFocusedApplicationAttribute as String) else {
        return ["trusted": AXIsProcessTrusted()]
    }
    AXUIElementSetMessagingTimeout(app, axCallTimeout)
    var pid: pid_t = 0
    AXUIElementGetPid(app, &pid)
    let running = NSRunningApplication(processIdentifier: pid)
    let bundleId = running?.bundleIdentifier ?? ""
    var out: [String: Any] = ["bundleId": bundleId]
    guard bundleId == expected, let browser = isBrowser(running) else { return out }
    out["browser"] = browser
    guard !browser, let window = axElement(app, kAXFocusedWindowAttribute as String) ?? axElement(app, kAXMainWindowAttribute as String) else {
        return out
    }
    out["windowTitle"] = axString(window, kAXTitleAttribute as String)
    return out
}

// One request per line: a base64 script, or "ax:<bundle id>" for the front
// window. One JSON reply per line.
func handle(_ line: String) {
    if line.hasPrefix("ax:") {
        let info = frontWindow(String(line.dropFirst(3)))
        if let data = try? JSONSerialization.data(withJSONObject: info),
           let json = String(data: data, encoding: .utf8) {
            reply(["ok": true, "out": json])
        } else {
            reply(["ok": false, "code": 0, "error": "bad reply"])
        }
        return
    }
    guard let data = Data(base64Encoded: line),
          let source = String(data: data, encoding: .utf8),
          let script = NSAppleScript(source: source) else {
        reply(["ok": false, "code": 0, "error": "bad request"])
        return
    }
    var info: NSDictionary?
    let result = script.executeAndReturnError(&info)
    if let info = info {
        let code = (info[NSAppleScript.errorNumber] as? Int) ?? 0
        let message = (info[NSAppleScript.errorMessage] as? String) ?? "AppleScript error"
        reply(["ok": false, "code": code, "error": message])
    } else {
        reply(["ok": true, "out": result.stringValue ?? ""])
    }
}

// Requests are read on a thread of their own and answered on the main
// thread (NSAppleScript wants it), which runs the app's event loop. Reading
// stdin on the main thread left a process macOS knows as an app never
// answering its events: listed as not responding, for force quit (X:
// @zhangwj9991). Alma closing stdin still ends it.
Thread.detachNewThread {
    while let line = readLine() {
        DispatchQueue.main.sync { handle(line) }
    }
    exit(0)
}
NSApplication.shared.run()
