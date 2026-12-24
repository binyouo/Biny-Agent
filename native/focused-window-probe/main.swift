import AppKit
import ApplicationServices
import Foundation

let textBudget = 8000
let maxDepth = 30
let maxChildren = 80

struct FrontPayload: Encodable {
    let ok: Bool
    let pid: Int
    let appName: String
    let bundleId: String
    let appPath: String
    let windowTitle: String?
    let focusedValue: String?
    let textSelection: String?
    let permissionDenied: Bool
}

struct TraversalPayload: Encodable {
    let ok: Bool
    let pid: Int
    let windowTitle: String?
    let content: String
    let truncated: Bool
    let source: String
}

func emit<T: Encodable>(_ payload: T) {
    let data = try! JSONEncoder().encode(payload)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

func elementAttribute(_ element: AXUIElement, _ attribute: CFString) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success, let value else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}

func stringAttribute(_ element: AXUIElement, _ attribute: CFString) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success, let value else { return nil }
    if let string = value as? String { return string }
    if let attributed = value as? NSAttributedString { return attributed.string }
    return nil
}

func childrenAttribute(_ element: AXUIElement) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success,
          let value else { return [] }
    if let children = value as? [AXUIElement] { return children }
    return []
}

func modeFront() {
    guard let front = NSWorkspace.shared.frontmostApplication else {
        print("{\"ok\":false}")
        return
    }
    let pid = front.processIdentifier
    let trusted = AXIsProcessTrusted()
    let application = AXUIElementCreateApplication(pid)
    let window = trusted ? elementAttribute(application, kAXFocusedWindowAttribute as CFString) : nil
    let focused = trusted ? elementAttribute(application, kAXFocusedUIElementAttribute as CFString) : nil
    emit(FrontPayload(
        ok: true,
        pid: Int(pid),
        appName: front.localizedName ?? "",
        bundleId: front.bundleIdentifier ?? "",
        appPath: front.bundleURL?.path ?? "",
        windowTitle: window.flatMap { stringAttribute($0, kAXTitleAttribute as CFString) },
        focusedValue: focused.flatMap { stringAttribute($0, kAXValueAttribute as CFString) },
        textSelection: focused.flatMap { stringAttribute($0, kAXSelectedTextAttribute as CFString) },
        permissionDenied: !trusted
    ))
}

func modeTraverse() {
    guard CommandLine.arguments.count > 2, let pid = Int32(CommandLine.arguments[2]), pid > 0 else {
        print("{\"ok\":false}")
        return
    }
    guard AXIsProcessTrusted() else {
        emit(TraversalPayload(ok: true, pid: Int(pid), windowTitle: nil, content: "", truncated: false, source: "empty"))
        return
    }
    let application = AXUIElementCreateApplication(pid)
    let window = elementAttribute(application, kAXFocusedWindowAttribute as CFString)
    var chunks: [String] = []
    var characterCount = 0
    var truncated = false

    func append(_ value: String) {
        let normalized = value.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return }
        if characterCount + normalized.count > textBudget {
            let remaining = max(0, textBudget - characterCount)
            if remaining > 0 { chunks.append(String(normalized.prefix(remaining))) }
            characterCount = textBudget
            truncated = true
            return
        }
        chunks.append(normalized)
        characterCount += normalized.count
    }

    func walk(_ element: AXUIElement, _ depth: Int) {
        if depth > maxDepth || characterCount >= textBudget { truncated = true; return }
        let role = stringAttribute(element, kAXRoleAttribute as CFString)
        let title = stringAttribute(element, kAXTitleAttribute as CFString)
        let value = stringAttribute(element, kAXValueAttribute as CFString)
        let description = stringAttribute(element, kAXDescriptionAttribute as CFString)
        let line = [title, value, description].compactMap { $0 }.joined(separator: " ")
        if !line.isEmpty { append((role.map { "[\($0)] " } ?? "") + line) }
        for child in childrenAttribute(element).prefix(maxChildren) { walk(child, depth + 1) }
    }

    if let window {
        walk(window, 0)
        emit(TraversalPayload(
            ok: true,
            pid: Int(pid),
            windowTitle: stringAttribute(window, kAXTitleAttribute as CFString),
            content: chunks.joined(separator: "\n"),
            truncated: truncated,
            source: chunks.isEmpty ? "empty" : "ax"
        ))
    } else {
        emit(TraversalPayload(ok: true, pid: Int(pid), windowTitle: nil, content: "", truncated: false, source: "empty"))
    }
}

if CommandLine.arguments.dropFirst().first == "traverse" { modeTraverse() } else { modeFront() }
