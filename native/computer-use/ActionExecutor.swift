import AppKit
import ApplicationServices
import CoreGraphics

let setWindowLocationFn: (@convention(c) (CGEvent, CGPoint) -> Void)? = {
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
