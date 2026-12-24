import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// What a phone driving this Mac needs to know beyond the picture.
///
/// - The pointer: in the phone's mouse mode the phone draws the pointer
///   itself, where the finger put it, at once. The Mac's own cursor is then
///   hidden, or the picture shows a second one trailing behind by the
///   video's delay — and the user aims with the wrong one.
/// - The keyboard focus: whether it is in something that takes text, so
///   the phone can raise its keyboard on its own when a field is clicked
///   (and put it away again), the way remote-desktop apps do.
enum RemoteSession {

    // MARK: - Cursor

    private static let cursorLock = NSLock()
    private static var cursorHidden = false
    private static var cursorDeadline: DispatchWorkItem?
    /// A hide lasts this long unless renewed: the app renews it while the
    /// phone is in mouse mode, so a phone or app that goes away without
    /// saying so never leaves the Mac without a cursor.
    private static let cursorLease: TimeInterval = 6

    static func setCursorHidden(_ hidden: Bool) {
        let apply = {
            cursorLock.lock(); defer { cursorLock.unlock() }
            cursorDeadline?.cancel()
            cursorDeadline = nil
            if hidden {
                if !cursorHidden {
                    allowCursorChangesInBackground()
                    CGDisplayHideCursor(CGMainDisplayID())
                    cursorHidden = true
                }
                let expire = DispatchWorkItem { setCursorHidden(false) }
                cursorDeadline = expire
                DispatchQueue.main.asyncAfter(deadline: .now() + cursorLease, execute: expire)
            } else if cursorHidden {
                CGDisplayShowCursor(CGMainDisplayID())
                cursorHidden = false
            }
        }
        if Thread.isMainThread { apply() } else { DispatchQueue.main.sync(execute: apply) }
    }

    /// A background process may hide the cursor only with this set on its
    /// window-server connection (otherwise the call is ignored).
    private static func allowCursorChangesInBackground() {
        typealias MainConnection = @convention(c) () -> Int32
        typealias SetProperty = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> Int32
        let h = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_NOW)
        guard let h,
              let mainSym = dlsym(h, "_CGSDefaultConnection"),
              let setSym = dlsym(h, "CGSSetConnectionProperty")
        else { return }
        let cid = unsafeBitCast(mainSym, to: MainConnection.self)()
        _ = unsafeBitCast(setSym, to: SetProperty.self)(cid, cid, "SetsCursorInBackground" as CFString, kCFBooleanTrue)
    }

    // MARK: - Cursor shape

    struct CursorShape {
        /// Changes whenever the picture does; the same shape keeps it.
        var id: String
        /// PNG at twice the cursor's point size (straight alpha).
        var png: Data?
        /// Size and hotspot in the Mac's points.
        var width: Double
        var height: Double
        var hotX: Double
        var hotY: Double
        /// Accessibility's pointer size (Display → Pointer size, 1–4): the
        /// window server draws the cursor this many times its image.
        var scale: Double
    }

    /// Accessibility's pointer size, 1 when unset.
    private static func pointerSizeScale() -> Double {
        let v = CFPreferencesCopyAppValue("mouseDriverCursorSize" as CFString, "com.apple.universalaccess" as CFString)
        guard let n = v as? NSNumber, n.doubleValue >= 1, n.doubleValue <= 16 else { return 1 }
        return n.doubleValue
    }

    private static let shapeLock = NSLock()
    private static var lastShape: CursorShape?

    /// The cursor the Mac is showing right now — an I-beam over text, a
    /// hand over a link, a resize arrow at a window's edge — so the phone,
    /// which draws the pointer itself in mouse mode, draws that one. The
    /// system knows it even while the cursor is hidden for the phone.
    /// `known` is the id the caller already has: the same shape comes back
    /// without its picture.
    static func cursorShape(known: String?) -> CursorShape? {
        var out: CursorShape?
        let read = {
            guard let cursor = NSCursor.currentSystem else { return }
            let image = cursor.image
            let size = image.size
            guard size.width > 0, size.height > 0, size.width < 512, size.height < 512 else { return }
            let scale: CGFloat = 2
            let pw = Int((size.width * scale).rounded()), ph = Int((size.height * scale).rounded())
            guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pw, pixelsHigh: ph,
                                             bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                             colorSpaceName: .deviceRGB, bytesPerRow: pw * 4, bitsPerPixel: 32)
            else { return }
            rep.size = size
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
            image.draw(in: NSRect(origin: .zero, size: size), from: .zero, operation: .copy, fraction: 1)
            NSGraphicsContext.restoreGraphicsState()
            guard let bytes = rep.bitmapData else { return }
            var hasher = Hasher()
            hasher.combine(bytes: UnsafeRawBufferPointer(start: bytes, count: pw * ph * 4))
            hasher.combine(cursor.hotSpot.x)
            hasher.combine(cursor.hotSpot.y)
            let pointerScale = pointerSizeScale()
            hasher.combine(pointerScale)
            let id = String(UInt64(bitPattern: Int64(hasher.finalize())), radix: 36)
            shapeLock.lock(); defer { shapeLock.unlock() }
            if let last = lastShape, last.id == id {
                out = last
            } else {
                guard let png = rep.representation(using: .png, properties: [:]) else { return }
                out = CursorShape(id: id, png: png, width: size.width, height: size.height,
                                  hotX: cursor.hotSpot.x, hotY: cursor.hotSpot.y, scale: pointerScale)
                lastShape = out
            }
        }
        if Thread.isMainThread { read() } else { DispatchQueue.main.sync(execute: read) }
        if var shape = out, shape.id == known { shape.png = nil; return shape }
        return out
    }

    // MARK: - Keyboard focus

    struct Focus {
        /// The focused element takes typed text.
        var editable: Bool
        /// …and it is a password field.
        var secure: Bool
    }

    private static let textRoles: Set<String> = [
        kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String,
        "AXSearchField",
    ]

    /// Where the keyboard goes now. Asks Accessibility for the focused
    /// element and whether it is text-like; a slow app answers "no".
    static func focus() -> Focus {
        if LockScreen.isLocked { return Focus(editable: true, secure: true) }
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.25)
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &raw) == .success,
              let raw, CFGetTypeID(raw) == AXUIElementGetTypeID()
        else { return Focus(editable: false, secure: false) }
        let el = raw as! AXUIElement
        AXUIElementSetMessagingTimeout(el, 0.25)
        let role = string(el, kAXRoleAttribute)
        let subrole = string(el, kAXSubroleAttribute)
        let secure = subrole == (kAXSecureTextFieldSubrole as String)
        if secure { return Focus(editable: true, secure: true) }
        if let role, textRoles.contains(role) {
            // A read-only text area (a log, a label) is not somewhere to type.
            var settable: DarwinBoolean = false
            if AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable) == .success, !settable.boolValue,
               role == (kAXTextAreaRole as String), !hasEditableAncestor(el) {
                // Terminals and code editors report their text area's value
                // as read-only but take keys; a caret says they do.
                return Focus(editable: hasCaret(el), secure: false)
            }
            return Focus(editable: true, secure: false)
        }
        // Web content: a contenteditable region (Docs, Notion, a chat box)
        // marks its parts with an editable ancestor.
        if hasEditableAncestor(el) { return Focus(editable: true, secure: false) }
        return Focus(editable: false, secure: false)
    }

    private static func string(_ el: AXUIElement, _ attr: String) -> String? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success else { return nil }
        return v as? String
    }

    private static func hasEditableAncestor(_ el: AXUIElement) -> Bool {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(el, "AXEditableAncestor" as CFString, &v) == .success && v != nil
    }

    private static func hasCaret(_ el: AXUIElement) -> Bool {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, &v) == .success && v != nil
    }
}
