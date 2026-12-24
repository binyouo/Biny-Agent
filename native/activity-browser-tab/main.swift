// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/browserAppleScript.ts（BROWSER_TAB_SWIFT_SOURCE），提交 bc925c3。
// 常驻进程：读取浏览器标签，以及用辅助功能读取前台窗口标题。内容未改。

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
// For browsers AppleScript can't read (Kaze and other Electron browsers,
// Firefox, Zen) and for every other app's window title: the focused
// window's title and, in a browser, the URL + title of its page.

func axValue(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success else { return nil }
    return v
}

func axString(_ el: AXUIElement, _ name: String) -> String {
    guard let v = axValue(el, name) else { return "" }
    if let s = v as? String { return s }
    if let u = v as? URL { return u.absoluteString }
    return ""
}

func axElement(_ el: AXUIElement, _ name: String) -> AXUIElement? {
    guard let v = axValue(el, name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

func axArea(_ el: AXUIElement) -> Double {
    guard let v = axValue(el, kAXSizeAttribute as String), CFGetTypeID(v) == AXValueGetTypeID() else { return 0 }
    var size = CGSize.zero
    AXValueGetValue(v as! AXValue, .cgSize, &size)
    return Double(size.width * size.height)
}

// A browser is an app that opens https links: Kaze, Firefox and Zen are,
// Slack and VS Code (web views with https pages) are not. Asking
// LaunchServices for those apps can take a minute on a cold or busy Mac,
// far past a request's budget: asked on the request path, every request
// timed out, Alma restarted the helper and the next one asked again, for
// ever. So it is asked here, off the main thread, once at launch and every
// half hour after; until the first answer no app counts as a browser (its
// window title is still read).
let webAppsLock = NSLock()
var webApps: Set<String>? = nil
func refreshWebApps() {
    DispatchQueue.global(qos: .utility).async {
        var found = Set<String>()
        if #available(macOS 12.0, *), let probe = URL(string: "https://example.com") {
            for url in NSWorkspace.shared.urlsForApplications(toOpen: probe) {
                if let id = Bundle(url: url)?.bundleIdentifier { found.insert(id) }
            }
        }
        webAppsLock.lock()
        webApps = found
        webAppsLock.unlock()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1800) { refreshWebApps() }
    }
}
refreshWebApps()
func isBrowser(_ bundleId: String) -> Bool {
    webAppsLock.lock()
    defer { webAppsLock.unlock() }
    return webApps?.contains(bundleId) ?? false
}

// One front-window read gets frontWindowBudget in all; each Accessibility
// call axCallTimeout (an app that does not answer is not waited on).
let axCallTimeout: Float = 0.5
let frontWindowBudget: TimeInterval = 1.5
var readDeadline = Date.distantFuture
func pastDeadline() -> Bool { Date() >= readDeadline }

// The page areas of a window, without walking into any page.
func webAreas(_ window: AXUIElement) -> [AXUIElement] {
    var found: [AXUIElement] = []
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var i = 0
    while i < queue.count && i < 800 && !pastDeadline() {
        let (el, depth) = queue[i]
        i += 1
        if axString(el, kAXRoleAttribute as String) == "AXWebArea" {
            found.append(el)
            continue
        }
        if depth >= 30 { continue }
        for c in (axValue(el, kAXChildrenAttribute as String) as? [AXUIElement]) ?? [] {
            queue.append((c, depth + 1))
        }
    }
    return found
}

func axBool(_ el: AXUIElement, _ name: String) -> Bool {
    (axValue(el, name) as? Bool) ?? false
}

func isPage(_ web: AXUIElement) -> Bool {
    let url = axString(web, "AXURL")
    return url.hasPrefix("http://") || url.hasPrefix("https://")
}

// The web page holding the focused element, when the focus is in one: the
// tab the user is on, whatever else the window keeps in its tree.
func focusedPage(_ app: AXUIElement) -> AXUIElement? {
    var el = axElement(app, kAXFocusedUIElementAttribute as String)
    var depth = 0
    while let cur = el, depth < 60, !pastDeadline() {
        if axString(cur, kAXRoleAttribute as String) == "AXWebArea" {
            return isPage(cur) && axArea(cur) > 0 ? cur : nil
        }
        el = axElement(cur, kAXParentAttribute as String)
        depth += 1
    }
    return nil
}

// Electron and Chromium build their accessibility tree only once asked to.
var askedForTree = Set<pid_t>()

func frontWindow(_ expected: String) -> [String: Any] {
    readDeadline = Date().addingTimeInterval(frontWindowBudget)
    defer { readDeadline = Date.distantFuture }
    let system = AXUIElementCreateSystemWide()
    // On the system-wide element this is every element's timeout.
    AXUIElementSetMessagingTimeout(system, axCallTimeout)
    guard let app = axElement(system, kAXFocusedApplicationAttribute as String) else {
        return ["trusted": AXIsProcessTrusted()]
    }
    AXUIElementSetMessagingTimeout(app, axCallTimeout)
    var pid: pid_t = 0
    AXUIElementGetPid(app, &pid)
    let bundleId = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
    var out: [String: Any] = ["bundleId": bundleId]
    if bundleId != expected { return out }
    guard let window = axElement(app, kAXFocusedWindowAttribute as String) ?? axElement(app, kAXMainWindowAttribute as String) else {
        return out
    }
    out["windowTitle"] = axString(window, kAXTitleAttribute as String)
    guard isBrowser(bundleId), !pastDeadline() else { return out }
    out["browser"] = true
    if !askedForTree.contains(pid) {
        askedForTree.insert(pid)
        AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }
    func page(_ web: AXUIElement) {
        var title = axString(web, kAXTitleAttribute as String)
        if title.isEmpty { title = axString(web, kAXDescriptionAttribute as String) }
        out["url"] = axString(web, "AXURL")
        out["title"] = title
    }
    if let web = focusedPage(app) {
        page(web)
    } else {
        // The page is the largest web area (an agent sidebar or a panel is
        // smaller). Background tabs may stay in the tree as large as the
        // one on screen (Kaze hides them, AXHidden 0): the one drawn on
        // top comes last among its siblings, so a tie goes to the later.
        var bestArea = -1.0
        for web in webAreas(window) where isPage(web) {
            if axBool(web, "AXHidden") { continue }
            let area = axArea(web)
            if area < bestArea { continue }
            bestArea = area
            page(web)
        }
    }
    if out["url"] == nil {
        let doc = axString(window, kAXDocumentAttribute as String)
        if doc.hasPrefix("http://") || doc.hasPrefix("https://") { out["url"] = doc }
    }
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
