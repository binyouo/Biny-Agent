import AppKit
import ApplicationServices
import Foundation

/// Did the text the agent typed actually land?
///
/// Synthesized key events posted to a process that has no key window are
/// silently DISCARDED by the window server. Nothing throws, nothing logs — so a
/// typing call that reached nobody used to return `{"typed": true}` and the
/// agent moved on believing the field was filled. Reported from the field:
/// `type_text`答 typed:true while the target AXTextArea never changed and the
/// characters landed in no app at all.
///
/// Two traps this has to avoid:
///
///  - **AX `focused` lies about reachability.** An element stays
///    `AXFocused = true` while its app is not active: it is the app's internal
///    first responder, not the system's key target. Any precondition built on
///    it passes exactly when the failure happens.
///  - **Not every field is readable.** Terminals, canvases and password-ish
///    views expose no usable AXValue. "I could not read it" must never be
///    reported as "it failed" — the agent would retry a write that did land.
///
/// So verification reports three distinct outcomes, and the caller is expected
/// to treat `.failed` as an error rather than dressing it up as success.
enum TypeVerification {
    enum Outcome {
        /// The focused element's text grew by what we typed (or at least changed).
        case landed
        /// Readable, unchanged: the keystrokes went nowhere.
        case failed
        /// Nothing readable to compare — the write may well have worked.
        case unverifiable(reason: String)
    }

    /// Snapshot of what has keyboard focus inside `pid`, taken before typing.
    struct Baseline {
        let element: AXUIElement?
        let value: String?
    }

    private static func focusedElement(pid: pid_t) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &raw) == .success else { return nil }
        guard let el = raw, CFGetTypeID(el) == AXUIElementGetTypeID() else { return nil }
        // swiftlint:disable:next force_cast
        return (el as! AXUIElement)
    }

    /// Text of an element, accepting the attributed form rich text views return.
    private static func readValue(_ el: AXUIElement) -> String? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &raw) == .success else { return nil }
        if let s = raw as? String { return s }
        if let attributed = raw as? NSAttributedString { return attributed.string }
        return nil
    }

    static func baseline(pid: pid_t) -> Baseline {
        guard let el = focusedElement(pid: pid) else { return Baseline(element: nil, value: nil) }
        return Baseline(element: el, value: readValue(el))
    }

    /// Compare against `baseline` after typing `text`.
    static func check(baseline: Baseline, typed text: String, pid: pid_t) -> Outcome {
        if text.isEmpty { return .landed }
        guard let el = baseline.element else {
            return .unverifiable(reason: "the app reported no focused element to compare")
        }
        guard let before = baseline.value else {
            return .unverifiable(reason: "the focused element exposes no readable text")
        }
        // Re-read the SAME element: comparing against whatever is focused now
        // would call it a failure whenever typing legitimately moved focus.
        guard let after = readValue(el) else {
            return .unverifiable(reason: "the focused element stopped exposing readable text")
        }
        return after == before ? .failed : .landed
    }

    /// Whether `pid` currently owns a key window — the thing synthesized key
    /// events actually need, and the thing AX `focused` does not tell you.
    static func hasKeyWindow(pid: pid_t) -> Bool {
        let app = AXUIElementCreateApplication(pid)
        var raw: CFTypeRef?
        // AXFocusedWindow is present only while the app has a key window.
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &raw) == .success, raw != nil else { return false }
        return NSRunningApplication(processIdentifier: pid)?.isActive ?? false
    }
}
