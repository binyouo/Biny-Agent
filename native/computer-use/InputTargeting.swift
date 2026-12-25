import CoreGraphics
import Foundation

/// 输入投递前的两项判断：落到哪个窗口、目标自己跳到前台时要不要换回来。只做判断，便于单独测试。
enum InputTargeting {
    /// `windows` 是目标进程在屏幕上的窗口，从前到后排列。指定了窗口就只认它，不能改投同一应用的其他窗口。
    static func window(requested: CGWindowID?, at point: CGPoint, in windows: [WindowList.Entry]) throws -> CGWindowID? {
        guard let requested else {
            return windows.first { $0.bounds.contains(point) }?.id ?? windows.first { $0.layer == 0 }?.id ?? windows.first?.id
        }
        guard let target = windows.first(where: { $0.id == requested }) else {
            throw CUError.windowUnavailable("window \(requested) of the target app is not on screen (minimized, hidden, closed or on another Space). Nothing was sent.")
        }
        guard target.bounds.contains(point) else {
            throw CUError.windowUnavailable("the point is outside window \(requested). Nothing was sent; observe the window again.")
        }
        return requested
    }

    /// 控件引用必须属于调用方指定的进程和窗口，否则应用审批会被别的应用的引用绕过。
    static func checkRef(_ ref: String, owner: (pid: pid_t, window: CGWindowID?), pid: pid_t?, window: CGWindowID?) throws {
        if let pid, pid != owner.pid {
            throw CUError(code: "ref_target_mismatch", message: "Element \(ref) belongs to another app. Nothing was sent; observe the target app again.", hint: nil)
        }
        if let window, let owned = owner.window, window != owned {
            throw CUError(code: "ref_target_mismatch", message: "Element \(ref) belongs to window \(owned), not window \(window). Nothing was sent; observe the target window again.", hint: nil)
        }
    }

    /// 只撤销我们的输入引起的切换：跳出来的是目标应用，而且从输入前一秒起用户没有碰过鼠标或键盘。
    /// 用户的切换（点击、程序坞、Cmd-Tab）都会先留下硬件输入；分不清时按用户操作处理。
    static func shouldRevertActivation(ofTarget: Bool, sinceInput: TimeInterval, sinceUserInput: TimeInterval) -> Bool {
        ofTarget && sinceUserInput > sinceInput + 1
    }

    /// 投递给指定进程的合成事件不计入硬件状态，不会被当成用户操作。
    static func secondsSinceUserInput() -> TimeInterval {
        let types: [CGEventType] = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .otherMouseDown, .keyDown, .keyUp, .flagsChanged]
        return types.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 0
    }
}
