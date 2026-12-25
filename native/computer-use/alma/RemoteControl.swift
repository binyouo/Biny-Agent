import AppKit
import Carbon
import CoreGraphics
import Foundation

/// Remote control driven by a HUMAN on the phone (`/ws/screen`).
///
/// This is the one place in the helper that posts through the global HID
/// tap and moves the real cursor — on purpose. `EventDispatch` exists to
/// let the *agent* act without touching the user's pointer or focus; here
/// the user *is* the one acting, from another device, so the pointer must
/// move, windows must come to front, and keystrokes must land wherever the
/// Mac's keyboard focus currently is — exactly like a physical mouse and
/// keyboard. Events still carry `AlmaSyntheticEventSentinel` so the
/// focus-steal tap lets them through.
///
/// Coordinates arrive as fractions (0…1) of the display's bounds so the
/// phone never needs to know the Mac's point size or backing scale.
enum RemoteControl {
    private static let lock = NSLock()
    private static var lastPoint = CGPoint.zero
    private static var heldButton: EventDispatch.MouseButton?
    private static var lastClickAt: TimeInterval = 0
    private static var lastClickPoint = CGPoint.zero
    private static var clickState = 1

    struct Display {
        let id: CGDirectDisplayID
        let bounds: CGRect
    }

    static func display(_ raw: Int?) -> Display {
        if let raw {
            let id = CGDirectDisplayID(raw)
            let bounds = CGDisplayBounds(id)
            // A removed virtual display (or unplugged monitor) reports zero
            // bounds; mapping fractions into CGRect.zero would land every
            // click at (0, 0). Fall back to the main display instead.
            if bounds.width > 0, bounds.height > 0 {
                return Display(id: id, bounds: bounds)
            }
        }
        let main = CGMainDisplayID()
        return Display(id: main, bounds: CGDisplayBounds(main))
    }

    /// Map a fraction pair into global (CG, top-left origin) coordinates.
    static func point(fx: Double, fy: Double, on d: Display) -> CGPoint {
        let x = d.bounds.minX + min(max(fx, 0), 1) * d.bounds.width
        let y = d.bounds.minY + min(max(fy, 0), 1) * d.bounds.height
        return CGPoint(x: x, y: y)
    }

    // MARK: - Pointer

    enum PointerAction: String {
        case move, down, up, click, double, right, middle
    }

    /// `fresh`: a press that starts a new click sequence (a phone's
    /// tap-and-drag right after its tap selects by character, where the
    /// Mac would take it as the second click of a double and select words).
    static func pointer(_ action: PointerAction, at p: CGPoint, button: EventDispatch.MouseButton, fresh: Bool = false) throws {
        lock.lock(); defer { lock.unlock() }
        guard let src = CGEventSource(stateID: .combinedSessionState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        if action != .move, action != .up { activateUnder(p) }
        switch action {
        case .move:
            try move(src, to: p)
        case .down:
            releaseStaleHeldButton(src)
            try move(src, to: p)
            let n: Int
            if fresh {
                clickState = 1
                lastClickAt = ProcessInfo.processInfo.systemUptime
                lastClickPoint = p
                n = 1
            } else {
                n = nextClickState(at: p)
            }
            try press(src, button, at: p, clicks: n)
            heldButton = button
        case .up:
            let b = heldButton ?? button
            try move(src, to: p)
            try release(src, b, at: p, clicks: clickState)
            heldButton = nil
        case .click:
            releaseStaleHeldButton(src)
            try move(src, to: p)
            let n = nextClickState(at: p)
            try press(src, button, at: p, clicks: n)
            try release(src, button, at: p, clicks: n)
        case .double:
            releaseStaleHeldButton(src)
            try move(src, to: p)
            try press(src, .left, at: p, clicks: 1)
            try release(src, .left, at: p, clicks: 1)
            usleep(30_000)
            try press(src, .left, at: p, clicks: 2)
            try release(src, .left, at: p, clicks: 2)
            clickState = 2
            lastClickAt = ProcessInfo.processInfo.systemUptime
            lastClickPoint = p
        case .right:
            releaseStaleHeldButton(src)
            try move(src, to: p)
            try press(src, .right, at: p, clicks: 1)
            try release(src, .right, at: p, clicks: 1)
        case .middle:
            releaseStaleHeldButton(src)
            try move(src, to: p)
            try press(src, .middle, at: p, clicks: 1)
            try release(src, .middle, at: p, clicks: 1)
        }
    }

    /// Before a press: the app whose window is under the point made the
    /// front app, and the press sent once it is. A Mac takes the first
    /// click on another app's window as "come forward" and most views
    /// (a text view, a list, a web page) never see it, which at the Mac
    /// is a habit but from a phone is a tap that did nothing: the picture
    /// shows the window, the tap lands on it, nothing happens. A menu,
    /// the Dock or a panel (any layer but windows') takes its click as is.
    private static func activateUnder(_ p: CGPoint) {
        let me = ProcessInfo.processInfo.processIdentifier
        guard let w = WindowList.topWindow(at: p, skipping: me), w.layer == 0 else { return }
        guard let front = frontProcessPid(), front != w.pid else { return }
        guard restoreFrontProcess(pid: w.pid) else { return }
        let deadline = ProcessInfo.processInfo.systemUptime + 0.3
        while frontProcessPid() != w.pid, ProcessInfo.processInfo.systemUptime < deadline { usleep(5_000) }
        // The app's other windows came forward with it: the one under the
        // point goes back on top, as the click itself would have put it.
        if !WindowList.isWindowVisibleAtPoint(windowId: w.id, point: p), AXIsProcessTrusted() {
            try? AXBridge.raise(bundle: nil, pid: w.pid, windowId: w.id, timeout: 0.5)
            usleep(40_000)
        }
        // The app's own becoming-active (key window, first responder)
        // runs before the press reaches it.
        usleep(30_000)
    }

    /// If a previous drag ended without an `.up` (dropped socket/channel or
    /// cancelled gesture), release the orphaned button before posting a new
    /// press/click so macOS does not swallow subsequent clicks.
    private static func releaseStaleHeldButton(_ src: CGEventSource) {
        guard let held = heldButton else { return }
        heldButton = nil
        try? release(src, held, at: lastPoint, clicks: clickState)
    }

    /// Consecutive clicks within the system double-click window and a few
    /// points of each other escalate clickState (1 → 2 → 3) the way a real
    /// mouse does, so a phone double-tap selects a word and triple selects a
    /// line.
    private static func nextClickState(at p: CGPoint) -> Int {
        let now = ProcessInfo.processInfo.systemUptime
        let within = now - lastClickAt < NSEvent.doubleClickInterval
            && abs(p.x - lastClickPoint.x) < 4 && abs(p.y - lastClickPoint.y) < 4
        clickState = within ? min(clickState + 1, 3) : 1
        lastClickAt = now
        lastClickPoint = p
        return clickState
    }

    private static func move(_ src: CGEventSource, to p: CGPoint) throws {
        let type: CGEventType
        if let held = heldButton {
            type = held.draggedType
        } else {
            type = .mouseMoved
        }
        guard let ev = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p,
                               mouseButton: (heldButton ?? .left).cgButton)
        else { throw CUError.internalError("CGEvent creation failed (move)") }
        ev.flags = []
        if let held = heldButton {
            ev.setIntegerValueField(.mouseEventButtonNumber, value: Int64(held.fieldValue))
            ev.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        }
        post(ev)
        lastPoint = p
    }

    private static func press(_ src: CGEventSource, _ b: EventDispatch.MouseButton, at p: CGPoint, clicks: Int) throws {
        guard let ev = CGEvent(mouseEventSource: src, mouseType: b.downType, mouseCursorPosition: p, mouseButton: b.cgButton)
        else { throw CUError.internalError("CGEvent creation failed (down)") }
        ev.flags = []
        ev.setIntegerValueField(.mouseEventButtonNumber, value: Int64(b.fieldValue))
        ev.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        post(ev)
    }

    private static func release(_ src: CGEventSource, _ b: EventDispatch.MouseButton, at p: CGPoint, clicks: Int) throws {
        guard let ev = CGEvent(mouseEventSource: src, mouseType: b.upType, mouseCursorPosition: p, mouseButton: b.cgButton)
        else { throw CUError.internalError("CGEvent creation failed (up)") }
        ev.flags = []
        ev.setIntegerValueField(.mouseEventButtonNumber, value: Int64(b.fieldValue))
        ev.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        post(ev)
    }

    // MARK: - Scroll

    /// `dx`/`dy` are in pixels, positive = content moves like a finger drag
    /// on the phone (natural scrolling): dragging up scrolls the page down.
    static func scroll(at p: CGPoint, dx: Double, dy: Double) throws {
        lock.lock(); defer { lock.unlock() }
        guard let src = CGEventSource(stateID: .combinedSessionState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        if heldButton == nil, abs(p.x - lastPoint.x) > 1 || abs(p.y - lastPoint.y) > 1 {
            try move(src, to: p)
        }
        guard let ev = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 2,
                               wheel1: Int32(dy.rounded()), wheel2: Int32(dx.rounded()), wheel3: 0)
        else { throw CUError.internalError("CGEvent creation failed (scroll)") }
        ev.location = p
        ev.flags = []
        // Mark as a continuous (trackpad-style) gesture so apps apply
        // pixel-precise, non-accelerated scrolling.
        ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
        post(ev)
    }

    // MARK: - Keyboard

    /// The top row's keys that have no key code: sound, brightness and
    /// media go to the system as NX_SYSDEFINED events (ev_keymap.h's
    /// NX_KEYTYPE_*), as the Mac's own keyboard sends them.
    static let mediaKeys: [String: Int] = [
        "soundup": 0, "sounddown": 1, "brightnessup": 2, "brightnessdown": 3,
        "mute": 7, "play": 16, "next": 17, "previous": 18,
    ]

    /// The top row's keys that open a part of the system: Mission Control
    /// and the apps grid (Apps on macOS 26, Launchpad before it), opened as
    /// the apps they are. Their key codes are the Apple keyboard's own and
    /// nothing a synthetic key event is sure to reach.
    static let systemApps: [String: [String]] = [
        "missioncontrol": ["/System/Applications/Mission Control.app"],
        "launchpad": ["/System/Applications/Apps.app", "/System/Applications/Launchpad.app"],
    ]

    static func key(_ combo: String) throws {
        if let code = mediaKeys[combo.lowercased()] {
            lock.lock(); defer { lock.unlock() }
            media(code)
            return
        }
        if let paths = systemApps[combo.lowercased()] {
            guard let path = paths.first(where: { FileManager.default.fileExists(atPath: $0) }) else {
                throw CUError.actionUnsupported("\(combo) on this Mac")
            }
            NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: NSWorkspace.OpenConfiguration())
            return
        }
        let parsed = try KeyParser.parse(combo)
        lock.lock(); defer { lock.unlock() }
        if passwordEntry {
            // Hardware-keyboard keys into a password field: the modifiers
            // really held, so a secure field reads "shift+p" as "P".
            guard let src = CGEventSource(stateID: .hidSystemState) else {
                throw CUError.internalError("CGEventSource creation failed")
            }
            let ch = parsed.flags.isDisjoint(with: [.maskCommand, .maskControl])
                ? KeyboardLayoutTranslator.character(for: parsed.keyCode, flags: parsed.flags) : nil
            try press(parsed.keyCode, holding: parsed.flags, character: ch, src)
            return
        }
        guard let src = CGEventSource(stateID: .combinedSessionState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        guard
            let down = CGEvent(keyboardEventSource: src, virtualKey: parsed.keyCode, keyDown: true),
            let up = CGEvent(keyboardEventSource: src, virtualKey: parsed.keyCode, keyDown: false)
        else { throw CUError.internalError("CGEvent creation failed (key)") }
        // Always stated, never inherited: an event made from the combined
        // session state carries whatever modifiers that state last saw, and
        // a Shift from an earlier "A" or "?" turned the next "a" into "A".
        down.flags = parsed.flags
        up.flags = parsed.flags
        // The event's characters were worked out when it was created, from
        // whatever the session state held: "shift+a" could type "a" and,
        // with a Shift left over, "a" type "A". Without ⌘/⌃, a key that
        // makes a printable character carries that character itself.
        if parsed.flags.isDisjoint(with: [.maskCommand, .maskControl]),
           let ch = KeyboardLayoutTranslator.character(for: parsed.keyCode, flags: parsed.flags),
           ch.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F && !(0xF700...0xF8FF).contains($0.value) }) {
            let utf16 = Array(ch.utf16)
            utf16.withUnsafeBufferPointer { buf in
                down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
                up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            }
        }
        let open = parsed.keyCode == CGKeyCode(kVK_Space) && parsed.flags == .maskCommand && !SystemHotKeys.takesCommandSpace
            ? Self.openWindows() : nil
        post(down)
        post(up)
        if let open { openSpotlight(unlessAnsweredSince: open, src) }
    }

    // MARK: - Spotlight

    /// ⌘Space on a Mac whose Spotlight shortcut is off or moved: most often
    /// a launcher (Raycast, Alfred) has ⌘Space, and it got the press just
    /// now. With the launcher not running the press reached nothing, and the
    /// phone's search key did nothing. A launcher shows its window or puts it
    /// away; when neither happened, Spotlight opens by its own shortcut,
    /// switched on for that press alone (opening Spotlight.app only brings it
    /// forward, with no panel).
    private static func openSpotlight(unlessAnsweredSince before: Set<CGWindowID>, _ src: CGEventSource) {
        for _ in 0..<14 {
            usleep(25_000)
            if openWindows() != before { return }
        }
        guard let spot = SystemHotKeys.value(SystemHotKeys.spotlight), spot.keyCode != 0xFFFF,
              let down = CGEvent(keyboardEventSource: src, virtualKey: spot.keyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: src, virtualKey: spot.keyCode, keyDown: false)
        else { return }
        down.flags = spot.flags
        up.flags = spot.flags
        let off = !SystemHotKeys.enabled(SystemHotKeys.spotlight)
        if off { SystemHotKeys.set(SystemHotKeys.spotlight, enabled: true) }
        post(down)
        post(up)
        if off {
            // The window server matches the press as it comes to it.
            usleep(250_000)
            SystemHotKeys.set(SystemHotKeys.spotlight, enabled: false)
        }
    }

    /// The windows on screen big enough to be a launcher's, but for the
    /// system's own (a notification, the pointer).
    private static func openWindows() -> Set<CGWindowID> {
        let me = Int(ProcessInfo.processInfo.processIdentifier)
        let all = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        return Set(all.compactMap { w -> CGWindowID? in
            guard let id = w[kCGWindowNumber as String] as? Int, (w[kCGWindowOwnerPID as String] as? Int) != me,
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.05,
                  let b = (w[kCGWindowBounds as String] as? NSDictionary).flatMap({ CGRect(dictionaryRepresentation: $0) }),
                  b.width >= 200, b.height >= 40,
                  !["Window Server", "Dock", "Control Center", "Notification Center"]
                      .contains(w[kCGWindowOwnerName as String] as? String ?? "")
            else { return nil }
            return CGWindowID(id)
        })
    }

    /// One half of a key: down or up alone, for a key held as long as the
    /// phone's finger stays on it (a game's arrows and WASD). A game reads
    /// which keys are down, not their characters; the modifiers named in
    /// the combo ride along as flags.
    static func keyPhase(_ combo: String, down: Bool) throws {
        let parsed = try KeyParser.parse(combo)
        lock.lock(); defer { lock.unlock() }
        guard let src = CGEventSource(stateID: .hidSystemState),
              let ev = CGEvent(keyboardEventSource: src, virtualKey: parsed.keyCode, keyDown: down)
        else { throw CUError.internalError("CGEvent creation failed (key phase)") }
        ev.flags = parsed.flags
        post(ev)
    }

    static func text(_ text: String) throws {
        guard !text.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        // A password going in (the lock screen, or a secure field focused):
        // never the paste below, which would leave the password on the
        // clipboard and which loginwindow ignores anyway, and never a
        // unicode-only event for a character the layout can type.
        if passwordEntry {
            try typeSecurely(text)
            return
        }
        guard let src = CGEventSource(stateID: .combinedSessionState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        // The phone's keyboard already composed this text. If the Mac has
        // an input method on (Pinyin, Kana, Rime), key presses would be
        // composed a second time there: "ls" turns into a candidate list
        // and digits pick candidates. Paste it instead, through a transient
        // clipboard the Mac's own clipboard gets back afterwards.
        if inputMethodActive() {
            try paste(text, src)
            return
        }
        // Physical key presses through the current layout where possible —
        // shortcuts and IMEs see real keys. Characters the layout can't
        // produce (CJK from the phone keyboard, emoji) go as unicode
        // payload events, which every Cocoa text view accepts.
        if let presses = try? KeyboardLayoutTranslator.keyPresses(for: text) {
            for (press, character) in zip(presses, text) {
                guard
                    let down = CGEvent(keyboardEventSource: src, virtualKey: press.keyCode, keyDown: true),
                    let up = CGEvent(keyboardEventSource: src, virtualKey: press.keyCode, keyDown: false)
                else { throw CUError.internalError("CGEvent creation failed (text)") }
                // Stated even when empty: see key(). A lowercase letter
                // must not pick up a Shift left over from the one before.
                down.flags = press.flags
                up.flags = press.flags
                // The event's characters were worked out when it was created,
                // from whatever modifiers the session state held then: "A"
                // could type "a" (Discord: ylorn) and, with a Shift left
                // over, "a" type "A". Every key carries its character.
                let utf16 = Array(String(character).utf16)
                utf16.withUnsafeBufferPointer { buf in
                    down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
                    up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
                }
                post(down)
                post(up)
                usleep(3_000)
            }
            return
        }
        let scalars = Array(text.unicodeScalars)
        var idx = 0
        while idx < scalars.count {
            let end = min(idx + 20, scalars.count)
            let chunk = String(String.UnicodeScalarView(scalars[idx..<end]))
            guard
                let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true),
                let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
            else { throw CUError.internalError("CGEvent creation failed (unicode)") }
            down.flags = []
            up.flags = []
            let utf16 = Array(chunk.utf16)
            utf16.withUnsafeBufferPointer { buf in
                down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
                up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            }
            post(down)
            post(up)
            idx = end
        }
    }

    // MARK: - Password entry

    /// The keys from the phone are a password: the Mac sits behind its
    /// lock screen, or a secure text field has the keyboard (a password
    /// field, an authorization dialog — Secure Event Input is on and the
    /// focused element is a secure field).
    static var passwordEntry: Bool {
        if LockScreen.isLocked { return true }
        guard IsSecureEventInputEnabled() else { return false }
        return focusedElementIsSecure()
    }

    private static func focusedElementIsSecure() -> Bool {
        let system = AXUIElementCreateSystemWide()
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID()
        else { return false }
        var sub: CFTypeRef?
        AXUIElementCopyAttributeValue(focused as! AXUIElement, kAXSubroleAttribute as CFString, &sub)
        return (sub as? String) == (kAXSecureTextFieldSubrole as String)
    }

    /// The lock screen's own way in (LockScreen.unlock's fallback).
    static func typePassword(_ text: String) throws {
        lock.lock(); defer { lock.unlock() }
        try typeSecurely(text)
    }

    /// Type `text` key by key as a person would on the current layout,
    /// shift and option really pressed around the keys that need them.
    /// Secure fields (loginwindow's, SecurityAgent's) take neither a paste
    /// nor an input method's composition, and macOS turns input methods off
    /// in them, so physical keys are what they read. Characters the layout
    /// cannot type go as unicode payload events.
    private static func typeSecurely(_ text: String) throws {
        guard let src = CGEventSource(stateID: .hidSystemState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        let mapped = KeyboardLayoutTranslator.optionalKeyPresses(for: text)
        for (character, pressOpt) in zip(text, mapped) {
            let s = String(character)
            if let p = pressOpt {
                let printable = character.unicodeScalars.first.map { $0.value >= 0x20 && $0.value != 0x7F } ?? false
                try press(p.keyCode, holding: p.flags, character: printable ? s : nil, src)
            } else {
                guard
                    let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true),
                    let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
                else { throw CUError.internalError("CGEvent creation failed (unicode)") }
                setCharacters(s, down, up)
                post(down)
                post(up)
            }
            usleep(12_000)
        }
    }

    private static let modifierKeys: [(flag: CGEventFlags, keyCode: CGKeyCode)] = [
        (.maskCommand, 0x37), (.maskControl, 0x3B), (.maskAlternate, 0x3A), (.maskShift, 0x38),
    ]

    /// `keyCode` with `flags` held the way a keyboard holds them: each
    /// modifier key goes down first and up last, and the key itself carries
    /// `character`. Flags alone are not enough — an event's characters are
    /// worked out when it is created, with no shift down, so a secure field
    /// would read "A" as "a" and a password with a capital never matches.
    static func press(_ keyCode: CGKeyCode, holding flags: CGEventFlags, character: String?, _ src: CGEventSource) throws {
        let mods = modifierKeys.filter { flags.contains($0.flag) }
        var held: CGEventFlags = []
        for m in mods {
            held.insert(m.flag)
            guard let ev = CGEvent(keyboardEventSource: src, virtualKey: m.keyCode, keyDown: true) else { continue }
            ev.type = .flagsChanged
            ev.flags = held
            post(ev)
        }
        guard
            let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true),
            let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false)
        else { throw CUError.internalError("CGEvent creation failed (key)") }
        down.flags = held
        up.flags = held
        if let character { setCharacters(character, down, up) }
        post(down)
        post(up)
        for m in mods.reversed() {
            held.remove(m.flag)
            guard let ev = CGEvent(keyboardEventSource: src, virtualKey: m.keyCode, keyDown: false) else { continue }
            ev.type = .flagsChanged
            ev.flags = held
            post(ev)
        }
    }

    private static func setCharacters(_ s: String, _ events: CGEvent...) {
        let utf16 = Array(s.utf16)
        utf16.withUnsafeBufferPointer { buf in
            for e in events { e.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress) }
        }
    }

    // MARK: - Input method bypass

    /// True when the selected input source is an input method rather than
    /// a plain keyboard layout.
    static func inputMethodActive() -> Bool {
        let check = { () -> Bool in
            guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
                  let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceType)
            else { return false }
            let type = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue()
            return CFEqual(type, kTISTypeKeyboardInputMode) || CFEqual(type, kTISTypeKeyboardInputMethodWithoutModes)
                || CFEqual(type, kTISTypeKeyboardInputMethodModeEnabled)
        }
        return Thread.isMainThread ? check() : DispatchQueue.main.sync(execute: check)
    }

    private static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
    private static let concealedType = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    /// What the clipboard held before the first of a run of pastes, and
    /// the change count our last paste left — restored once typing pauses,
    /// unless someone copied something in between.
    private static var savedClipboard: [[NSPasteboard.PasteboardType: Data]]?
    private static var pastedChangeCount = 0
    private static var restoreWork: DispatchWorkItem?

    private static func paste(_ text: String, _ src: CGEventSource) throws {
        let pb = NSPasteboard.general
        restoreWork?.cancel()
        if savedClipboard == nil || pb.changeCount != pastedChangeCount {
            savedClipboard = (pb.pasteboardItems ?? []).map { item in
                var copy: [NSPasteboard.PasteboardType: Data] = [:]
                for t in item.types { if let d = item.data(forType: t) { copy[t] = d } }
                return copy
            }
        }
        pb.clearContents()
        // Clipboard managers skip transient/concealed items, so typing does
        // not fill their history with one entry per character.
        pb.declareTypes([.string, transientType, concealedType], owner: nil)
        pb.setString(text, forType: .string)
        pb.setData(Data(), forType: transientType)
        pb.setData(Data(), forType: concealedType)
        pastedChangeCount = pb.changeCount
        guard
            let down = CGEvent(keyboardEventSource: src, virtualKey: 0x09, keyDown: true),
            let up = CGEvent(keyboardEventSource: src, virtualKey: 0x09, keyDown: false)
        else { throw CUError.internalError("CGEvent creation failed (paste)") }
        down.flags = .maskCommand
        up.flags = .maskCommand
        post(down)
        post(up)
        // Give the app a moment to read the clipboard before the next
        // paste replaces it.
        usleep(40_000)
        let work = DispatchWorkItem {
            lock.lock(); defer { lock.unlock() }
            restoreWork = nil
            guard let saved = savedClipboard else { return }
            savedClipboard = nil
            guard pb.changeCount == pastedChangeCount else { return }
            pb.clearContents()
            let items = saved.map { entry -> NSPasteboardItem in
                let item = NSPasteboardItem()
                for (t, d) in entry { item.setData(d, forType: t) }
                return item
            }
            if !items.isEmpty { pb.writeObjects(items) }
        }
        restoreWork = work
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.8, execute: work)
    }

    // MARK: - Posting

    private static func media(_ code: Int) {
        for down in [true, false] {
            let state = down ? 0xA : 0xB
            guard let ev = NSEvent.otherEvent(
                with: .systemDefined, location: .zero,
                modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(state << 8)),
                timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                data1: (code << 16) | (state << 8), data2: -1),
                let cg = ev.cgEvent else { continue }
            post(cg)
        }
    }

    // MARK: - Dock

    /// Brings the Dock onto display `d` the way a hand does: the pointer
    /// pushes against the display's edge on the Dock's side for a moment
    /// (macOS moves the Dock to the display whose edge it is, with
    /// "Displays have separate Spaces" on, the default). Then the pointer
    /// goes to the display's middle, so a hidden Dock slides away again.
    /// False: the Dock is on the right, an edge the phone's display (left
    /// of the main one) shares with it, or `d` is no display.
    static func dock(to d: Display) throws -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard heldButton == nil, d.bounds.width > 40, d.bounds.height > 40 else { return false }
        guard let src = CGEventSource(stateID: .combinedSessionState) else {
            throw CUError.internalError("CGEventSource creation failed")
        }
        let side = UserDefaults(suiteName: "com.apple.dock")?.string(forKey: "orientation") ?? "bottom"
        let edge: CGPoint
        let push: (dx: Int64, dy: Int64)
        switch side {
        case "left":
            edge = CGPoint(x: d.bounds.minX, y: d.bounds.midY)
            push = (-6, 0)
        case "bottom":
            edge = CGPoint(x: d.bounds.midX, y: d.bounds.maxY - 1)
            push = (0, 6)
        default:
            return false
        }
        // Long enough for the Dock to take it as a push, not a pass.
        for _ in 0..<30 {
            guard let ev = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: edge, mouseButton: .left)
            else { throw CUError.internalError("CGEvent creation failed (dock)") }
            ev.flags = []
            ev.setIntegerValueField(.mouseEventDeltaX, value: push.dx)
            ev.setIntegerValueField(.mouseEventDeltaY, value: push.dy)
            post(ev)
            usleep(25_000)
        }
        try move(src, to: CGPoint(x: d.bounds.midX, y: d.bounds.midY))
        return true
    }

    private static func post(_ event: CGEvent) {
        event.setIntegerValueField(.eventSourceUserData, value: AlmaSyntheticEventSentinel)
        event.post(tap: .cghidEventTap)
    }
}

/// The system's own shortcuts (System Settings › Keyboard Shortcuts), read
/// and switched for this login session through the window server; what the
/// user set stays as it is on disk.
enum SystemHotKeys {
    static let spotlight: Int32 = 64
    /// "Select the previous / next input source", on ⌘Space on some Macs.
    private static let inputSources: [Int32] = [60, 61]

    private typealias IsEnabled = @convention(c) (Int32) -> Bool
    private typealias SetEnabled = @convention(c) (Int32, Bool) -> Int32
    private typealias GetValue = @convention(c) (Int32, UnsafeMutablePointer<UInt16>, UnsafeMutablePointer<UInt16>, UnsafeMutablePointer<UInt32>) -> Int32

    private static func symbol<T>(_ name: String, as type: T.Type) -> T? {
        guard let h = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY),
              let s = dlsym(h, name) else { return nil }
        return unsafeBitCast(s, to: type)
    }

    private static let isEnabled = symbol("CGSIsSymbolicHotKeyEnabled", as: IsEnabled.self)
    private static let setEnabled = symbol("CGSSetSymbolicHotKeyEnabled", as: SetEnabled.self)
    private static let getValue = symbol("CGSGetSymbolicHotKeyValue", as: GetValue.self)

    static func enabled(_ id: Int32) -> Bool { isEnabled?(id) ?? false }

    static func set(_ id: Int32, enabled: Bool) { _ = setEnabled?(id, enabled) }

    static func value(_ id: Int32) -> (keyCode: CGKeyCode, flags: CGEventFlags)? {
        var character: UInt16 = 0, code: UInt16 = 0, mods: UInt32 = 0
        guard let getValue, setEnabled != nil, getValue(id, &character, &code, &mods) == 0 else { return nil }
        return (code, CGEventFlags(rawValue: UInt64(mods)))
    }

    /// The system does something with ⌘Space itself: Spotlight, as a Mac
    /// comes, or the input source.
    static var takesCommandSpace: Bool {
        ([spotlight] + inputSources).contains { id in
            guard enabled(id), let v = value(id) else { return false }
            return v.keyCode == CGKeyCode(kVK_Space) && v.flags == .maskCommand
        }
    }
}
