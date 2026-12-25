import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import IOKit.pwr_mgt

/// The Mac's lock screen, for remote control from the phone.
///
/// While the session is locked, ScreenCaptureKit lists no displays ("No
/// shareable display available"), so the picture comes from the older
/// display capture instead, which still sees the lock screen. Unlocking is
/// what remote-desktop apps do: wake the display, put the password in
/// loginwindow's password field (typed key by key, after a click raises
/// the lock UI), and watch the session flag flip. The password is used once
/// and never stored or logged here.
enum LockScreen {

    // MARK: - State

    static var isLocked: Bool {
        guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        if let b = d["CGSSessionScreenIsLocked"] as? Bool { return b }
        if let n = d["CGSSessionScreenIsLocked"] as? NSNumber { return n.boolValue }
        return false
    }

    // MARK: - Capture

    /// The display as the legacy capture sees it, lock screen included,
    /// scaled so the long edge is at most `maxWidth`.
    static func captureDisplay(displayID: CGDirectDisplayID?, maxWidth: Int?) throws -> CGImage {
        let id = displayID ?? CGMainDisplayID()
        // Looked up at run time: the SDK marks it obsoleted, but the
        // system still ships it and it is the one capture loginwindow allows.
        typealias Fn = @convention(c) (CGDirectDisplayID) -> Unmanaged<CGImage>?
        guard
            let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGDisplayCreateImage"),
            let full = unsafeBitCast(sym, to: Fn.self)(id)?.takeRetainedValue()
        else {
            throw CUError.internalError("The display could not be captured while the Mac is locked")
        }
        guard let cap = maxWidth, cap > 0, full.width > cap else { return full }
        let w = cap
        let h = max(1, Int(Double(full.height) * Double(cap) / Double(full.width)))
        guard let ctx = CGContext(
            data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        ) else { return full }
        ctx.interpolationQuality = .medium
        ctx.draw(full, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage() ?? full
    }

    // MARK: - Wake

    /// Light the display as a key press would: a locked Mac's display is
    /// usually asleep, and the password field exists only once it is up.
    static func wake() {
        var id: IOPMAssertionID = 0
        if IOPMAssertionDeclareUserActivity("Biny remote control" as CFString, kIOPMUserActiveLocal, &id) == kIOReturnSuccess {
            // The activity assertion times out on its own; release ours.
            DispatchQueue.global().asyncAfter(deadline: .now() + 5) { IOPMAssertionRelease(id) }
        }
    }

    // MARK: - Lock

    /// Lock now, as ⌃⌘Q does.
    static func lock() throws {
        guard
            let h = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_NOW),
            let sym = dlsym(h, "SACLockScreenImmediate")
        else { throw CUError.internalError("Locking the screen is not available on this Mac") }
        typealias Fn = @convention(c) () -> Int32
        _ = unsafeBitCast(sym, to: Fn.self)()
    }

    // MARK: - Unlock

    enum UnlockOutcome: String {
        case unlocked
        case notLocked = "not_locked"
        /// The password went in and the Mac stayed locked: most likely wrong.
        case stillLocked = "still_locked"
    }

    private static let axTimeout: Float = 0.25

    static func unlock(password: String) throws -> UnlockOutcome {
        guard isLocked else { return .notLocked }
        guard !password.isEmpty else { throw CUError.invalidArg("unlock requires a password") }
        guard AXIsProcessTrusted() else { throw CUError.axDenied() }

        wake()
        // Check first before clicking or sleeping: if the prompt is already
        // showing, skip the wake/click loop completely.
        var field = passwordField()
        if field == nil {
            // macOS 26's lock screen comes up idle (clock only): an Accessibility
            // "Confirm" never reaches loginwindow's login action until the UI is
            // raised, which a click on its background does — it shows and
            // focuses the password field, as a person's click would. A sleeping
            // display needs wake() + a harmless modifier tap before clicking.
            let promptDeadline = ProcessInfo.processInfo.systemUptime + 7.0
            var lastWakeNudge: TimeInterval = 0
            var lastPromptClick: TimeInterval = 0
            while ProcessInfo.processInfo.systemUptime < promptDeadline {
                if !isLocked { return .unlocked }
                let now = ProcessInfo.processInfo.systemUptime
                if CGDisplayIsAsleep(CGMainDisplayID()) != 0 {
                    if now - lastWakeNudge >= 0.8 {
                        wake()
                        tapShift()
                        lastWakeNudge = now
                    }
                } else if now - lastPromptClick >= 1.2 {
                    raisePasswordPrompt()
                    lastPromptClick = now
                }
                Thread.sleep(forTimeInterval: 0.08)
                field = passwordField()
                if field != nil { break }
            }
        }
        guard isLocked else { return .unlocked }

        if let field {
            ensureFocused(field)
            Thread.sleep(forTimeInterval: 0.06)
        } else {
            // Still try once in case loginwindow hid its AX tree, but never
            // report `.stillLocked` (wrong password) if we never saw a field.
            raisePasswordPrompt()
            Thread.sleep(forTimeInterval: 0.15)
        }

        // Typed key by key. Writing AXValue reports success while the field
        // stays empty (on macOS 26 it is hosted out of process), and then
        // nothing is submitted at all — which left the Mac "still locked".
        clearField()
        try RemoteControl.typePassword(password)
        // If loginwindow reports character count and the field stayed empty
        // (focus wasn't ready yet), re-focus/click the field and retry once
        // instead of submitting an empty password.
        if let field, characterCount(field) == 0 {
            Thread.sleep(forTimeInterval: 0.08)
            if characterCount(field) == 0 {
                focusFieldByClick(field)
                clearField()
                try RemoteControl.typePassword(password)
            }
        }
        Thread.sleep(forTimeInterval: 0.06)
        pressReturn()

        // Unlocking animates (and PAM/Directory/TouchID fallback can take a
        // few seconds); poll quickly so a fast unlock finishes immediately.
        for i in 0..<160 {
            Thread.sleep(forTimeInterval: 0.05)
            if !isLocked { return .unlocked }
            // Return landed before the field took the last key: the password
            // still sits there. A wrong one would have been cleared.
            if (i == 20 || i == 50), let field, (characterCount(field) ?? 0) > 0 { pressReturn() }
        }
        if field == nil {
            throw CUError.internalError("The lock screen password field was not ready; try again")
        }
        return .stillLocked
    }

    /// Click the lock screen's background directly via CGEvent (bypassing
    /// `RemoteControl.pointer`'s `activateUnder` spin, which does nothing on a
    /// locked screen and wastes up to 300ms per click).
    private static func raisePasswordPrompt() {
        let b = CGDisplayBounds(CGMainDisplayID())
        let p = CGPoint(x: b.midX, y: b.minY + b.height * 0.55)
        directClick(at: p)
    }

    private static func directClick(at p: CGPoint) {
        guard let src = CGEventSource(stateID: .hidSystemState) else { return }
        CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.015)
        CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    }

    private static func tapShift() {
        guard let src = CGEventSource(stateID: .hidSystemState) else { return }
        if let down = CGEvent(keyboardEventSource: src, virtualKey: 0x38, keyDown: true) {
            down.type = .flagsChanged
            down.flags = .maskShift
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: src, virtualKey: 0x38, keyDown: false) {
            up.type = .flagsChanged
            up.flags = []
            up.post(tap: .cghidEventTap)
        }
    }

    private static func isFocused(_ el: AXUIElement) -> Bool {
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXFocusedAttribute as CFString, &focused) == .success else { return false }
        return (focused as? Bool) == true || (focused as? NSNumber)?.boolValue == true
    }

    private static func ensureFocused(_ field: AXUIElement) {
        if isFocused(field) { return }
        AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        Thread.sleep(forTimeInterval: 0.04)
        if !isFocused(field) {
            focusFieldByClick(field)
        }
    }

    private static func focusFieldByClick(_ field: AXUIElement) {
        if let center = elementCenter(field) {
            directClick(at: center)
            Thread.sleep(forTimeInterval: 0.08)
        }
        AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        Thread.sleep(forTimeInterval: 0.04)
    }

    private static func elementCenter(_ el: AXUIElement) -> CGPoint? {
        var posRef: CFTypeRef?
        var sizeRef: CFTypeRef?
        guard
            AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
            AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
            let pVal = posRef, CFGetTypeID(pVal) == AXValueGetTypeID(),
            let sVal = sizeRef, CFGetTypeID(sVal) == AXValueGetTypeID()
        else { return nil }
        var pos = CGPoint.zero
        var size = CGSize.zero
        guard
            AXValueGetValue(pVal as! AXValue, .cgPoint, &pos),
            AXValueGetValue(sVal as! AXValue, .cgSize, &size),
            size.width > 1, size.height > 1
        else { return nil }
        return CGPoint(x: pos.x + size.width / 2, y: pos.y + size.height / 2)
    }

    /// Empty the field before typing, in case an earlier try left text:
    /// ⌘A, then Delete.
    private static func clearField() {
        guard let src = CGEventSource(stateID: .hidSystemState) else { return }
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: 0x00, keyDown: down)
            e?.flags = .maskCommand
            e?.post(tap: .cghidEventTap)
        }
        for down in [true, false] {
            CGEvent(keyboardEventSource: src, virtualKey: 0x33, keyDown: down)?.post(tap: .cghidEventTap)
        }
        Thread.sleep(forTimeInterval: 0.05)
    }

    /// How many characters a (secure) text field holds, when it says.
    private static func characterCount(_ field: AXUIElement) -> Int? {
        var n: CFTypeRef?
        guard AXUIElementCopyAttributeValue(field, kAXNumberOfCharactersAttribute as CFString, &n) == .success else { return nil }
        return (n as? NSNumber)?.intValue
    }

    private static func pressReturn() {
        guard let src = CGEventSource(stateID: .hidSystemState) else { return }
        CGEvent(keyboardEventSource: src, virtualKey: 0x24, keyDown: true)?.post(tap: .cghidEventTap)
        CGEvent(keyboardEventSource: src, virtualKey: 0x24, keyDown: false)?.post(tap: .cghidEventTap)
    }

    /// loginwindow's secure text field, if it is up. Every AX call uses a
    /// short messaging timeout (0.25s) so a waking loginwindow cannot stall
    /// `unlock` for macOS's default 6s IPC timeout.
    private static func passwordField() -> AXUIElement? {
        guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.apple.loginwindow" }) else {
            return nil
        }
        let appEl = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(appEl, axTimeout)
        // O(1) fast path: when loginwindow already focused the password box.
        var focusedRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
           let focused = focusedRef, CFGetTypeID(focused) == AXUIElementGetTypeID()
        {
            let el = focused as! AXUIElement
            AXUIElementSetMessagingTimeout(el, axTimeout)
            if isSecureField(el) { return el }
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 0.4
        return findSecureField(appEl, depth: 0, deadline: deadline)
    }

    private static func isSecureField(_ el: AXUIElement) -> Bool {
        var sub: CFTypeRef?
        AXUIElementCopyAttributeValue(el, kAXSubroleAttribute as CFString, &sub)
        return (sub as? String) == (kAXSecureTextFieldSubrole as String)
    }

    private static func findSecureField(_ el: AXUIElement, depth: Int, deadline: TimeInterval) -> AXUIElement? {
        if depth > 10 || ProcessInfo.processInfo.systemUptime >= deadline { return nil }
        AXUIElementSetMessagingTimeout(el, axTimeout)
        if isSecureField(el) { return el }
        var kids: CFTypeRef?
        AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &kids)
        for k in (kids as? [AXUIElement]) ?? [] {
            if let f = findSecureField(k, depth: depth + 1, deadline: deadline) { return f }
        }
        return nil
    }
}
