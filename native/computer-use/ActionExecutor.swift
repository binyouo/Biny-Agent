import AppKit
import ApplicationServices
import CoreGraphics

// 输入原语；动作前后的反馈时序见 ActionFeedback.swift。

// MARK: - 输入合成

// 全部走 PostToPid，不抢焦点、不动真实光标。
// 窗口局部事件需要私有坐标定位符号；不可用时拒绝，不能改走全局鼠标事件。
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

/// 发一个组合键。
///
/// 默认投给目标进程（后台应用也能收，且不动前台）。`global` 走全局 HID 流，
/// 落到**当前焦点**上 —— 有些键（系统级快捷键、必须经过窗口服务器的那类）
/// 投给进程是表达不出来的。代价是它会被前台应用收到，所以要显式选择。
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


/// 合成一次点击序列。
///
/// 双击**不是"发两次单击"**：系统靠 mouseEventClickState 认这是第几下，
/// 每次都带对序号、中间留出能被认作连续点击的间隔，才会被当成双击。
/// 少了这个，在 Finder 里点两下文件只会被选中两次，永远不会打开它。
/// 点击始终使用窗口局部事件，不移动全局鼠标。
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


/// 拖拽：AX 没有拖这个动作，只能合成鼠标序列（按下 → 若干拖动点 → 抬起）。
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
