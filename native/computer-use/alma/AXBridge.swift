import AppKit
import ApplicationServices
import Foundation

/// All interactions with the macOS Accessibility tree live here.
///
/// Design notes mirrored from Codex's `SkyComputerUseService`:
/// - Clicks are `AXUIElementPerformAction(kAXPressAction)`, NEVER `CGEventPost`.
///   This is why the user's cursor never moves.
/// - Window raising is `kAXRaiseAction` on the window element — raises the
///   window in the app's window list without activating the app, so keyboard
///   focus stays with the user's frontmost app.
/// - Electron/Chromium apps default to a reduced AX tree. We toggle
///   `AXEnhancedUserInterface` when inspecting them and restore it on exit.
enum AXBridge {

    // MARK: - Permission

    /// True if the current process can read/drive the AX tree.
    /// Pass `prompt: true` once when the user first asks Alma to do something;
    /// macOS will show the system TCC dialog.
    static func isTrusted(prompt: Bool) -> Bool {
        let key = "AXTrustedCheckOptionPrompt" as CFString
        let opts: [CFString: CFBoolean] = [key: prompt ? kCFBooleanTrue : kCFBooleanFalse]
        return AXIsProcessTrustedWithOptions(opts as CFDictionary)
    }

    // MARK: - App / window discovery

    struct AppInfo {
        let bundleId: String?
        let name: String
        let pid: pid_t
        let active: Bool
    }

    static func runningApps() -> [AppInfo] {
        let active = NSWorkspace.shared.frontmostApplication?.processIdentifier
        return NSWorkspace.shared.runningApplications
            .filter { $0.activationPolicy == .regular }
            .map {
                AppInfo(
                    bundleId: $0.bundleIdentifier,
                    name: $0.localizedName ?? "(unknown)",
                    pid: $0.processIdentifier,
                    active: $0.processIdentifier == active
                )
            }
            .sorted { $0.name.lowercased() < $1.name.lowercased() }
    }

    static func resolveApp(bundle: String?, pid: pid_t?) throws -> NSRunningApplication {
        if let p = pid, let app = NSRunningApplication(processIdentifier: p) {
            return app
        }
        if let b = bundle {
            let matches = NSRunningApplication.runningApplications(withBundleIdentifier: b)
            if let first = matches.first { return first }
            // Fallback: exact localized name.
            if let byName = NSWorkspace.shared.runningApplications.first(where: { $0.localizedName == b }) {
                return byName
            }
        }
        throw CUError.appNotFound(bundle ?? "pid=\(pid ?? 0)")
    }

    /// Restore a minimized window so ScreenCaptureKit can capture it.
    /// A minimized window draws nothing, so screenshots fail with an
    /// SCStream error. Setting `kAXMinimizedAttribute = false` un-hides
    /// the window WITHOUT activating its app — the window reappears in
    /// its prior position but does not come to front. Returns true if a
    /// restoration was performed, false otherwise (already visible).
    static func unminimizeIfNeeded(_ window: AXUIElement) -> Bool {
        var raw: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(window, kAXMinimizedAttribute as CFString, &raw)
        guard err == .success, let minimized = raw as? Bool, minimized else { return false }
        _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        // Give the window server a beat to redraw it so the next screenshot
        // catches content rather than a half-drawn frame.
        Thread.sleep(forTimeInterval: 0.2)
        return true
    }

    /// Launch `bundle` without bringing it to the foreground — the critical
    /// difference from `open -b <bundle>` (which defaults to activates=true).
    /// Codex's computer-use does the same via
    /// `openApplicationAtURL:configuration:` with `setActivates:NO` and
    /// `setAddsToRecentItems:NO`; we match that so the user's frontmost
    /// app and current Space are undisturbed while Alma drives the target
    /// in the background.
    ///
    /// If the app is already running, this is a no-op that returns the
    /// existing instance (including cases where the app would otherwise
    /// be brought forward).
    /// Launch an app. NEVER brings a running app to the foreground.
    ///
    /// `activates` is honoured only where macOS itself does it, as part of a
    /// COLD launch (`NSWorkspace.OpenConfiguration.activates`) — the same
    /// thing that happens when a user double-clicks an app. Alma never forces
    /// frontmost afterwards, and never touches an app that is ALREADY running:
    /// a previous version did (activate + CPS force-front), and that is
    /// exactly the focus theft this helper must not commit. Bringing a window
    /// forward and then putting it back is still stealing the user's focus.
    /// Every verb here works on background apps; nothing needs the foreground.
    static func launchApp(bundle: String, activates: Bool = false) async throws -> NSRunningApplication {
        if let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first {
            return existing
        }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else {
            throw CUError.appNotFound(bundle)
        }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = activates
        config.addsToRecentItems = false
        config.hides = false // don't hide it — we need to screenshot the window
        return try await NSWorkspace.shared.openApplication(at: url, configuration: config)
    }

    struct WindowInfo {
        let element: AXUIElement
        let id: CGWindowID
        let title: String
        let bounds: CGRect
        let minimized: Bool
        let focused: Bool
        /// False for a window on another Space (native full screen): its AX
        /// tree reads, but a screenshot or a pointer click cannot reach it.
        var onCurrentSpace: Bool = true
    }

    static func windows(of app: NSRunningApplication, timeout: Float? = nil) throws -> [WindowInfo] {
        let appEl = AXUIElementCreateApplication(app.processIdentifier)
        if let timeout { AXUIElementSetMessagingTimeout(appEl, timeout) }
        var windows = (try copyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement]) ?? []
        // A hidden app's windows are off screen too, and all in the list.
        let offSpace = app.isHidden ? [] : WindowList.otherSpaceWindows(for: app.processIdentifier)
        if !offSpace.isEmpty {
            let known = Set(windows.map { win -> CGWindowID in
                var wid: CGWindowID = 0
                _ = _AXUIElementGetWindow(win, &wid)
                return wid
            })
            windows += remoteWindows(pid: app.processIdentifier, ids: Set(offSpace.map(\.id)).subtracting(known))
        }
        let offSpaceIds = Set(offSpace.map(\.id))
        var focusedRaw: CFTypeRef?
        let fwErr = AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &focusedRaw)
        let focusedWin: AXUIElement? = (fwErr == .success) ? (focusedRaw as! AXUIElement) : nil
        return windows.compactMap { win -> WindowInfo? in
            let title = ((try? copyAttr(win, kAXTitleAttribute)) as? String) ?? ""
            let pos = axPoint(win) ?? .zero
            let size = axSize(win) ?? .zero
            let minimized = ((try? copyAttr(win, kAXMinimizedAttribute)) as? Bool) ?? false
            let focused = focusedWin.map { CFEqual($0, win) } ?? false
            var wid: CGWindowID = 0
            _ = _AXUIElementGetWindow(win, &wid)
            return WindowInfo(
                element: win,
                id: wid,
                title: title,
                bounds: CGRect(origin: pos, size: size),
                minimized: minimized,
                focused: focused,
                onCurrentSpace: minimized || !offSpaceIds.contains(wid)
            )
        }
    }

    /// The AX windows of `pid` whose CGWindowIDs are `ids`, found without
    /// kAXWindowsAttribute: that lists only the windows on the current Space,
    /// so an app in native full screen (a Space of its own) read as having
    /// no window at all. An app's AX elements are addressed by a remote
    /// token (pid, 0, "coco", element id); windows have small element ids,
    /// so walking them finds the rest, the way window switchers do. Capped
    /// in time: an id past the last window costs one round trip each.
    static func remoteWindows(pid: pid_t, ids: Set<CGWindowID>) -> [AXUIElement] {
        guard !ids.isEmpty else { return [] }
        var token = Data(count: 20)
        token.replaceSubrange(0..<4, with: withUnsafeBytes(of: Int32(pid)) { Data($0) })
        token.replaceSubrange(4..<8, with: withUnsafeBytes(of: Int32(0)) { Data($0) })
        token.replaceSubrange(8..<12, with: withUnsafeBytes(of: Int32(0x636f_636f)) { Data($0) })
        var found: [AXUIElement] = []
        var left = ids
        let deadline = Date().addingTimeInterval(0.3)
        for elementId: UInt64 in 0..<1000 {
            if left.isEmpty || Date() > deadline { break }
            token.replaceSubrange(12..<20, with: withUnsafeBytes(of: elementId) { Data($0) })
            guard let el = _AXUIElementCreateWithRemoteToken(token as CFData)?.takeRetainedValue() else { continue }
            AXUIElementSetMessagingTimeout(el, 0.1)
            var wid: CGWindowID = 0
            guard _AXUIElementGetWindow(el, &wid) == .success, left.contains(wid),
                  ((try? copyAttr(el, kAXRoleAttribute)) as? String) == kAXWindowRole
            else { continue }
            left.remove(wid)
            found.append(el)
        }
        return found
    }

    // MARK: - Snapshot

    struct SerializedElement {
        let ref: String
        let role: String
        let subrole: String?
        let roleDescription: String?
        let title: String?
        let value: String?
        let description: String?
        let bounds: CGRect?
        let actions: [String]
        let enabled: Bool
        let focused: Bool
        let selected: Bool?
        let childrenCount: Int

        func toDict() -> [String: Any?] {
            var out: [String: Any?] = [
                "ref": ref,
                "role": role,
                "enabled": enabled,
                "focused": focused,
                "actions": actions,
                "children_count": childrenCount,
            ]
            if let v = subrole { out["subrole"] = v }
            if let v = roleDescription { out["role_description"] = v }
            if let v = title { out["title"] = v }
            if let v = value { out["value"] = v }
            if let v = description { out["description"] = v }
            if let s = selected { out["selected"] = s }
            if let b = bounds {
                out["bounds"] = [
                    "x": Double(b.origin.x),
                    "y": Double(b.origin.y),
                    "w": Double(b.size.width),
                    "h": Double(b.size.height),
                ]
            }
            return out
        }
    }

    struct SnapshotResult {
        let snapshotId: String
        let app: NSRunningApplication
        let windowId: CGWindowID?
        let windowTitle: String?
        let windowBounds: CGRect?
        /// False when the window is on another Space (native full screen).
        var windowOnCurrentSpace: Bool = true
        var windowMinimized: Bool = false
        let elements: [SerializedElement]
        /// Number of walk attempts performed. 1 = populated on first try,
        /// ≥2 = had to wait for AX tree to wake up on an Electron/CEF app.
        let wakeupAttempts: Int
        /// Total ms spent sleeping between wake-up retries. Zero for apps
        /// that populated on first try or when no wake-up budget was given.
        let wakeupDurationMs: Int
        /// Classification of the final tree state:
        ///   "populated"         — has interactive elements, ready for AX click.
        ///   "woke_up"           — was empty initially, populated after wait.
        ///   "empty_after_wakeup"— still empty after full wake-up budget.
        ///   "no_wakeup_budget"  — empty, but caller didn't ask us to wait.
        let axStatus: String
    }

    static func snapshot(
        bundle: String?,
        pid: pid_t?,
        windowId: CGWindowID?,
        depth: Int,
        interactiveOnly: Bool,
        store: ElementStore,
        wakeupSeconds: Double = 0.0
    ) throws -> SnapshotResult {
        guard isTrusted(prompt: false) else { throw CUError.axDenied() }

        let app = try resolveApp(bundle: bundle, pid: pid)
        setEnhancedUI(app, on: true)

        // Walking the tree is the read; it populates `out`. We do one
        // pass, then if the result is empty AND the caller gave us a
        // wake-up budget, we wait + re-flip AX attrs + re-walk. This
        // catches Electron/CEF/Chromium apps that stream their AX tree
        // lazily (100-500ms after the `AXEnhancedUserInterface` flip).
        // Without this retry, those apps (Slack, Discord, VS Code, Notion,
        // 飞书, 钉钉, 微信, ...) would always appear AX-empty on the first
        // get_app_state and force Layer 3 synthesized clicks — which
        // flicker on exactly the apps we care about.
        //
        // Apps that genuinely disable AX (网易云音乐) stay empty through
        // the full budget, and the caller falls back to OCR + synth.

        let deadline = Date().addingTimeInterval(wakeupSeconds)
        let snapId = store.beginSnapshot()

        var out: [SerializedElement] = []
        var targetId: CGWindowID?
        var targetTitle: String?
        var targetBounds: CGRect?
        var targetOnSpace = true
        var targetMinimized = false
        var attempts = 0
        var waitedNs: UInt64 = 0

        func doWalk() {
            out.removeAll(keepingCapacity: true)
            targetId = nil; targetTitle = nil; targetBounds = nil; targetOnSpace = true; targetMinimized = false
            let wins = (try? windows(of: app)) ?? []
            if !wins.isEmpty {
                let target: WindowInfo = {
                    if let wid = windowId, let m = wins.first(where: { $0.id == wid }) { return m }
                    return wins.first(where: { $0.focused })
                        ?? wins.first(where: { $0.onCurrentSpace && !$0.minimized }) ?? wins[0]
                }()
                targetOnSpace = target.onCurrentSpace
                targetMinimized = target.minimized
                targetId = target.id
                targetTitle = target.title
                targetBounds = target.bounds
                var visited = 0
                walk(target.element, depth: depth, maxDepth: depth,
                     interactiveOnly: interactiveOnly,
                     pid: app.processIdentifier, windowId: target.id == 0 ? nil : target.id, snapId: snapId,
                     store: store, out: &out, visited: &visited)
            } else if let wlist = WindowList.topWindow(for: app.processIdentifier) {
                targetId = wlist.id
                targetTitle = wlist.title
                targetBounds = wlist.bounds
            } else if let off = WindowList.otherSpaceWindows(for: app.processIdentifier).first {
                targetId = off.id
                targetTitle = off.title
                targetBounds = off.bounds
                targetOnSpace = false
            }
        }

        // "Effectively empty" = nothing the agent can act on. A lone window
        // shell (out.count == 1, typically the AXWindow itself with an
        // AXRaise action) tells us nothing about what's inside — it's the
        // same as having no AX tree at all for targeting purposes. This
        // matches the heuristic `get_app_state` uses to trigger OCR fallback.
        func isEffectivelyEmpty(_ elems: [SerializedElement]) -> Bool {
            elems.count <= 1
        }

        doWalk()
        attempts = 1
        let startedEmpty = isEffectivelyEmpty(out)

        // Back-off schedule: 150, 250, 400ms. Typical Electron wake-up
        // happens on the first retry (150ms); the escalation gives slow
        // apps (Teams, some Qt wrappers) a fair chance without burning
        // too much wall-clock.
        let backoff: [TimeInterval] = [0.15, 0.25, 0.40]
        var i = 0
        while isEffectivelyEmpty(out), Date() < deadline, i < backoff.count {
            let sleepFor = min(backoff[i], max(0, deadline.timeIntervalSinceNow))
            if sleepFor <= 0 { break }
            let t0 = DispatchTime.now().uptimeNanoseconds
            Thread.sleep(forTimeInterval: sleepFor)
            waitedNs &+= DispatchTime.now().uptimeNanoseconds - t0
            // Re-assert the AX flags. Some CEF builds reset them silently.
            setEnhancedUI(app, on: true)
            doWalk()
            attempts += 1
            i += 1
        }

        let empty = isEffectivelyEmpty(out)
        let axStatus: String = {
            if !empty && !startedEmpty { return "populated" }
            if !empty && startedEmpty { return "woke_up" }
            // Say why, so an agent does not take it for "no window":
            // the window is on another Space (native full screen), and
            // macOS gives no AX tree to read there.
            if !targetOnSpace { return "other_space" }
            if wakeupSeconds > 0 { return "empty_after_wakeup" }
            return "no_wakeup_budget"
        }()

        return SnapshotResult(
            snapshotId: snapId,
            app: app,
            windowId: targetId,
            windowTitle: targetTitle,
            windowBounds: targetBounds,
            windowOnCurrentSpace: targetOnSpace,
            windowMinimized: targetMinimized,
            elements: out,
            wakeupAttempts: attempts,
            wakeupDurationMs: Int(waitedNs / 1_000_000),
            axStatus: axStatus
        )
    }

    /// Default node traversal budget for `walk()` so giant Chrome/Electron DOMs
    /// cannot stall snapshot for tens of seconds (override via `ALMA_CU_MAX_AX_NODES`).
    private static let maxWalkNodes: Int = {
        if let raw = ProcessInfo.processInfo.environment["ALMA_CU_MAX_AX_NODES"], let n = Int(raw), n > 0 {
            return n
        }
        return 2500
    }()

    private static let walkHeaderAttrs: CFArray = [
        kAXRoleAttribute as CFString,
        kAXChildrenAttribute as CFString,
    ] as CFArray

    private static let walkDetailAttrs: CFArray = [
        kAXSubroleAttribute as CFString,         // 0
        kAXRoleDescriptionAttribute as CFString, // 1
        kAXTitleAttribute as CFString,           // 2
        kAXTitleUIElementAttribute as CFString,  // 3
        "AXLabelValue" as CFString,              // 4
        kAXValueAttribute as CFString,           // 5
        kAXDescriptionAttribute as CFString,     // 6
        kAXHelpAttribute as CFString,            // 7
        kAXEnabledAttribute as CFString,         // 8
        kAXFocusedAttribute as CFString,         // 9
        kAXSelectedAttribute as CFString,        // 10
        kAXIdentifierAttribute as CFString,      // 11
        kAXPositionAttribute as CFString,        // 12
        kAXSizeAttribute as CFString,            // 13
    ] as CFArray

    private static func copyMultiple(_ el: AXUIElement, _ attrs: CFArray) -> [Any?]? {
        var raw: CFArray?
        let err = AXUIElementCopyMultipleAttributeValues(el, attrs, [], &raw)
        guard err == .success, let cfArr = raw else { return nil }
        let count = CFArrayGetCount(cfArr)
        var out: [Any?] = []
        out.reserveCapacity(count)
        for i in 0..<count {
            guard let ptr = CFArrayGetValueAtIndex(cfArr, i) else {
                out.append(nil)
                continue
            }
            let obj = Unmanaged<AnyObject>.fromOpaque(ptr).takeUnretainedValue()
            if CFGetTypeID(obj) == AXValueGetTypeID() {
                let axVal = obj as! AXValue
                if AXValueGetType(axVal) == .axError {
                    out.append(nil)
                    continue
                }
            }
            out.append(obj)
        }
        return out
    }

    private static func walk(
        _ el: AXUIElement,
        depth: Int,
        maxDepth: Int,
        interactiveOnly: Bool,
        pid: pid_t,
        windowId: CGWindowID?,
        snapId: String,
        store: ElementStore,
        out: inout [SerializedElement],
        visited: inout Int,
        parentRoles: [String] = []
    ) {
        if visited >= maxWalkNodes { return }
        visited += 1

        let role: String
        let children: [AXUIElement]
        if let hdr = copyMultiple(el, walkHeaderAttrs), hdr.count == 2 {
            role = (hdr[0] as? String) ?? ""
            children = (hdr[1] as? [AXUIElement]) ?? []
        } else {
            role = (try? copyAttr(el, kAXRoleAttribute) as? String) ?? ""
            children = (try? copyAttr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        let actions = copyActionNames(el)
        let isInteractive = !actions.isEmpty || interactiveRoles.contains(role)

        if !interactiveOnly || isInteractive {
            let subrole: String?
            let roleDesc: String?
            let title: String?
            let value: String?
            let description: String?
            let enabled: Bool
            let focused: Bool
            let selected: Bool?
            let identifier: String?
            let bounds: CGRect?

            if let d = copyMultiple(el, walkDetailAttrs), d.count == 14 {
                subrole = d[0] as? String
                roleDesc = d[1] as? String
                if let s = d[2] as? String, !s.isEmpty {
                    title = s
                } else if let t = d[3], CFGetTypeID(t as AnyObject) == AXUIElementGetTypeID(),
                          let s = (try? copyAttr(t as! AXUIElement, kAXValueAttribute)) as? String, !s.isEmpty {
                    title = s
                } else if let s = d[4] as? String, !s.isEmpty {
                    title = s
                } else {
                    title = nil
                }
                if let s = d[5] as? String {
                    value = s
                } else if let n = d[5] as? NSNumber {
                    value = n.stringValue
                } else {
                    value = nil
                }
                description = (d[6] as? String) ?? (d[7] as? String)
                enabled = (d[8] as? Bool) ?? true
                focused = (d[9] as? Bool) ?? false
                selected = d[10] as? Bool
                identifier = d[11] as? String

                var pt = CGPoint.zero
                var sz = CGSize.zero
                if let pObj = d[12], let sObj = d[13],
                   CFGetTypeID(pObj as AnyObject) == AXValueGetTypeID(),
                   CFGetTypeID(sObj as AnyObject) == AXValueGetTypeID(),
                   AXValueGetValue(pObj as! AXValue, .cgPoint, &pt),
                   AXValueGetValue(sObj as! AXValue, .cgSize, &sz) {
                    bounds = CGRect(origin: pt, size: sz)
                } else {
                    bounds = nil
                }
            } else {
                subrole = (try? copyAttr(el, kAXSubroleAttribute)) as? String
                roleDesc = (try? copyAttr(el, kAXRoleDescriptionAttribute)) as? String
                title = {
                    if let s = (try? copyAttr(el, kAXTitleAttribute)) as? String, !s.isEmpty { return s }
                    if let t = (try? copyAttr(el, kAXTitleUIElementAttribute)) {
                        let titleEl = t as! AXUIElement
                        if let s = (try? copyAttr(titleEl, kAXValueAttribute)) as? String, !s.isEmpty { return s }
                    }
                    if let s = (try? copyAttr(el, "AXLabelValue")) as? String, !s.isEmpty { return s }
                    return nil
                }()
                value = readValueString(el)
                description = ((try? copyAttr(el, kAXDescriptionAttribute)) as? String)
                    ?? ((try? copyAttr(el, kAXHelpAttribute)) as? String)
                enabled = ((try? copyAttr(el, kAXEnabledAttribute)) as? Bool) ?? true
                focused = ((try? copyAttr(el, kAXFocusedAttribute)) as? Bool) ?? false
                selected = ((try? copyAttr(el, kAXSelectedAttribute)) as? Bool)
                identifier = (try? copyAttr(el, kAXIdentifierAttribute)) as? String
                bounds = boundsRect(el)
            }

            // Build the refetch descriptor from attrs we already read.
            // Keep the last 8 parent roles only — deeper chains don't
            // buy additional uniqueness in practice.
            let chain = Array(parentRoles.suffix(8))
            let descriptor = ElementDescriptor(
                role: role, subrole: subrole,
                title: title.flatMap(nonEmpty),
                identifier: identifier.flatMap(nonEmpty),
                roleDescription: roleDesc.flatMap(nonEmpty),
                parentRoles: chain
            )

            let ref = store.register(el, snapshotId: snapId, pid: pid, windowId: windowId, descriptor: descriptor)
            out.append(SerializedElement(
                ref: ref, role: role, subrole: subrole, roleDescription: roleDesc,
                title: title.flatMap(nonEmpty),
                value: value.flatMap(nonEmpty),
                description: description.flatMap(nonEmpty),
                bounds: bounds,
                actions: actions, enabled: enabled, focused: focused, selected: selected,
                childrenCount: children.count
            ))
        }

        if depth > 0 && visited < maxWalkNodes {
            // `el`'s role becomes part of the chain for its children.
            // Even skipped (non-interactive) nodes contribute to the
            // chain, so the descriptor's chain matches the live tree's
            // chain regardless of filtering.
            let childChain = parentRoles + [role]
            for child in children {
                if visited >= maxWalkNodes { break }
                walk(child, depth: depth - 1, maxDepth: maxDepth,
                     interactiveOnly: interactiveOnly, pid: pid, windowId: windowId, snapId: snapId,
                     store: store, out: &out, visited: &visited, parentRoles: childChain)
            }
        }
    }

    private static let interactiveRoles: Set<String> = [
        kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole,
        kAXMenuButtonRole, kAXMenuItemRole,
        // "AXTab" / "AXLink" have no header constants on macOS — use string literals.
        "AXTab", "AXLink",
        kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, kAXSliderRole,
        kAXIncrementorRole, kAXDisclosureTriangleRole, kAXCellRole, kAXRowRole,
    ]

    // MARK: - Actions (click / type / press / scroll / raise)

    /// Click strategy.
    /// `.auto` (default): AX action (AXPress/AXPick/AXConfirm) when the
    ///   element exposes one — this path routes through the accessibility
    ///   server, doesn't require the target app to be active, and doesn't
    ///   trigger the target's mouse-click handler (which many Cocoa / CEF
    ///   apps use as a cue to self-activate via `[NSApp activateIgnoringOtherApps:]`).
    ///   Falls back to CGEvent only when the element has NO AX action.
    /// `.physical`: always CGEvent (use when a specific click cannot be
    ///   done via AX — e.g. double-click to play a track in Music.app).
    /// `.ax`: force AX only; fail if no AX action exists.
    enum ClickStrategy: String { case auto, physical, ax }

    static func click(
        ref: String,
        store: ElementStore,
        strategy: ClickStrategy = .auto,
        button: EventDispatch.MouseButton = .left,
        clickCount: Int = 1,
        showCursor: Bool = true
    ) throws {
        let entry = try resolveRef(ref, store: store)
        let bounds = boundsRect(entry.element)
        let center = bounds.map { CGPoint(x: $0.midX, y: $0.midY) }
        let shouldRenderLens = showCursor
        if shouldRenderLens, let c = center { LensOverlay.shared.showAt(axPoint: c) }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }

        // Try AX first on `.auto` and `.ax`. AXPress via AXUIElementPerformAction
        // is routed through the accessibility server — it doesn't deliver a
        // mouse event to the app's event loop, so the app's click-handler
        // self-activation cue (NSApp.activateIgnoringOtherApps:) doesn't fire.
        // Net: target handles the click, stays backgrounded.
        //
        // `ALMA_CU_FORCE_SYNTH=1` forces the synthetic path unconditionally
        // so audit-sensitive deployments can prove the dlsym CGEventPost
        // path actually fires end-to-end.
        let effectiveStrategy: ClickStrategy = FeatureFlags.forceSynth ? .physical : strategy
        let wantAX = (effectiveStrategy != .physical) && button == .left && clickCount <= 1
        if wantAX {
            let actions = copyActionNames(entry.element)
            for a in [kAXPressAction, kAXPickAction, kAXConfirmAction] where actions.contains(a as String) {
                let err = AXUIElementPerformAction(entry.element, a as CFString)
                try throwIfAXError(err, context: "performing \(a)", ref: ref)
                if shouldRenderLens { LensOverlay.shared.clickPulse() }
                return
            }
            if effectiveStrategy == .ax {
                throw CUError.actionUnsupported("click with strategy=ax: no AXPress/AXPick/AXConfirm on element")
            }
            // .auto with no AX action → fall through to CGEvent below.
        }

        // CGEvent path. Used for:
        //   • `.physical` explicitly (double/triple click, right click)
        //   • `.auto` where the element has no AX action
        guard let c = center else {
            throw CUError.actionUnsupported("click: element has no AX action and no screen bounds for a physical click")
        }
        try EventDispatch.click(at: c, button: button, clickCount: clickCount, pid: entry.pid, windowId: windowId(of: entry))
        if shouldRenderLens { LensOverlay.shared.clickPulse() }
    }

    /// Pixel-coordinate click, no AX ref required. `pid` is required —
    /// without it we'd have no way to route the CGEvent without going
    /// through the global HID tap (which moves the real cursor).
    static func clickAtPoint(
        at point: CGPoint,
        pid: pid_t,
        windowId: CGWindowID?,
        button: EventDispatch.MouseButton = .left,
        clickCount: Int = 1,
        showCursor: Bool = true
    ) throws {
        let shouldRenderLens = showCursor
        if shouldRenderLens { LensOverlay.shared.showAt(axPoint: point) }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }

        try EventDispatch.click(at: point, button: button, clickCount: clickCount, pid: pid, windowId: windowId)
        if shouldRenderLens { LensOverlay.shared.clickPulse() }
    }

    /// Secondary (right) click. Codex exposes this as a first-class verb
    /// because lots of apps (Music, Finder, Notes) hide menus behind the
    /// context menu rather than AX actions. Try AXShowMenu first so the
    /// keyboard focus stays put when possible; fall back to a physical
    /// right-click if AXShowMenu isn't exposed.
    static func performSecondaryAction(
        ref: String,
        store: ElementStore,
        showCursor: Bool = true
    ) throws {
        let entry = try resolveRef(ref, store: store)
        let actions = copyActionNames(entry.element)
        let center = boundsRect(entry.element).map { CGPoint(x: $0.midX, y: $0.midY) }
        let shouldRenderLens = showCursor
        if shouldRenderLens, let c = center { LensOverlay.shared.showAt(axPoint: c) }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }

        if actions.contains(kAXShowMenuAction as String) {
            let err = AXUIElementPerformAction(entry.element, kAXShowMenuAction as CFString)
            try throwIfAXError(err, context: "performing AXShowMenu", ref: ref)
            if shouldRenderLens { LensOverlay.shared.clickPulse() }
            return
        }
        guard let c = center else {
            throw CUError.actionUnsupported("perform_secondary_action (no AXShowMenu and no bounds)")
        }
        try EventDispatch.secondaryClick(at: c, pid: entry.pid, windowId: windowId(of: entry))
        if shouldRenderLens { LensOverlay.shared.clickPulse() }
    }

    /// Drag between two pixel points. Currently coordinate-based only —
    /// Codex's `drag` is also coordinate-based; AX has no drag action to fall
    /// back to.
    static func drag(
        from start: CGPoint,
        to end: CGPoint,
        pid: pid_t,
        windowId: CGWindowID?,
        button: EventDispatch.MouseButton = .left,
        showCursor: Bool = true
    ) throws {
        let shouldRenderLens = showCursor
        if shouldRenderLens { LensOverlay.shared.showAt(axPoint: start) }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }
        try EventDispatch.drag(from: start, to: end, button: button, pid: pid, windowId: windowId)
        if shouldRenderLens { LensOverlay.shared.clickPulse() }
    }

    /// Directly set `AXValue` on an element (Codex's `set_value`). Unlike
    /// `type`, this skips the "focus first then set" dance and does not route
    /// through the keyboard simulator — good for sliders, steppers, and text
    /// fields where we want a clean overwrite rather than keystroke echo.
    static func setValue(ref: String, value: Any, store: ElementStore) throws {
        let entry = try resolveRef(ref, store: store)
        var settable: DarwinBoolean = false
        let q = AXUIElementIsAttributeSettable(entry.element, kAXValueAttribute as CFString, &settable)
        guard q == .success, settable.boolValue else {
            throw CUError.actionUnsupported("set_value (AXValue not settable on this element)")
        }
        let cfValue: CFTypeRef
        switch value {
        case let s as String: cfValue = s as CFString
        case let n as NSNumber: cfValue = n
        case let b as Bool: cfValue = b as CFBoolean
        default: cfValue = String(describing: value) as CFString
        }
        let err = AXUIElementSetAttributeValue(entry.element, kAXValueAttribute as CFString, cfValue)
        try throwIfAXError(err, context: "setting AXValue", ref: ref)
    }

    /// Select (or place the cursor around) a run of text inside an editable
    /// element — Codex's `select_text`, the one verb of its macOS window API
    /// that Alma was missing. Without it the agent can only replace a field
    /// wholesale (`set_value`) or fake selection with key chords, both of which
    /// lose the user's surrounding text.
    ///
    /// `prefix`/`suffix` disambiguate when the same text occurs more than once;
    /// `selectionType` chooses between selecting the match and collapsing the
    /// cursor to either side of it.
    static func selectText(
        ref: String,
        text: String,
        prefix: String?,
        suffix: String?,
        selectionType: String,
        store: ElementStore
    ) throws {
        let entry = try resolveRef(ref, store: store)

        // The element's full text. AXValue is the norm for text fields/areas —
        // but a RICH text view (TextEdit in RTF mode, Mail compose, Notes)
        // returns an NSAttributedString, which is why a plain `as? String` cast
        // silently fails there. Accept both.
        var rawValue: CFTypeRef?
        let vErr = AXUIElementCopyAttributeValue(entry.element, kAXValueAttribute as CFString, &rawValue)
        let haystackOpt: String? = {
            guard vErr == .success else { return nil }
            if let s = rawValue as? String { return s }
            if let attributed = rawValue as? NSAttributedString { return attributed.string }
            return nil
        }()
        guard let haystack = haystackOpt else {
            throw CUError.actionUnsupported("select_text (element has no readable AXValue text)")
        }

        // Locate the match, honouring prefix/suffix when given. Searching for the
        // decorated string and then offsetting keeps the indices in the SAME
        // UTF-16 space AX uses for ranges.
        let needle = (prefix ?? "") + text + (suffix ?? "")
        guard let r = haystack.range(of: needle) else {
            throw CUError.internalError("select_text: text not found in this element")
        }
        let utf16Start = haystack.utf16.distance(from: haystack.utf16.startIndex, to: r.lowerBound.samePosition(in: haystack.utf16)!)
        let prefixLen = (prefix ?? "").utf16.count
        let matchStart = utf16Start + prefixLen
        let matchLen = text.utf16.count

        let (loc, len): (Int, Int) = {
            switch selectionType {
            case "cursor_before": return (matchStart, 0)
            case "cursor_after": return (matchStart + matchLen, 0)
            default: return (matchStart, matchLen)
            }
        }()

        // Focusing an element can pull the whole app forward — many Cocoa apps
        // treat "my element became focused" as a cue to activate. So only write
        // AXFocused when the element is NOT already focused, which is the common
        // case for an agent that just read the app state and is editing the
        // field the user (or it) was already in. Never focus just to select.
        let alreadyFocused = ((try? copyAttr(entry.element, kAXFocusedAttribute)) as? Bool) ?? false
        if !alreadyFocused {
            _ = AXUIElementSetAttributeValue(entry.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }

        var range = CFRange(location: loc, length: len)
        guard let axRange = AXValueCreate(.cfRange, &range) else {
            throw CUError.internalError("select_text: could not build an AX range")
        }
        let err = AXUIElementSetAttributeValue(entry.element, kAXSelectedTextRangeAttribute as CFString, axRange)
        try throwIfAXError(err, context: "setting AXSelectedTextRange", ref: ref)
    }

    static func type(ref: String, text: String, replace: Bool, store: ElementStore, showCursor: Bool = true) throws {
        let entry = try resolveRef(ref, store: store)
        let center = boundsRect(entry.element).map { CGPoint(x: $0.midX, y: $0.midY) }
        let shouldRenderLens = showCursor
        if shouldRenderLens, let c = center {
            LensOverlay.shared.showAt(axPoint: c, slideMs: 140)
            LensOverlay.shared.typeBadge()
        }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }

        // Focus the element first so Cmd-Z etc. land correctly.
        _ = AXUIElementSetAttributeValue(entry.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)

        if replace {
            let err = AXUIElementSetAttributeValue(entry.element, kAXValueAttribute as CFString, text as CFString)
            try throwIfAXError(err, context: "setting AXValue", ref: ref)
            return
        }

        // Insert at current selection using kAXSelectedTextAttribute if supported,
        // otherwise append to kAXValue.
        var settable: DarwinBoolean = false
        let q = AXUIElementIsAttributeSettable(entry.element, kAXSelectedTextAttribute as CFString, &settable)
        if q == .success, settable.boolValue {
            let err = AXUIElementSetAttributeValue(entry.element, kAXSelectedTextAttribute as CFString, text as CFString)
            try throwIfAXError(err, context: "inserting at selection", ref: ref)
            return
        }
        // Fallback: append.
        let existing = ((try? copyAttr(entry.element, kAXValueAttribute)) as? String) ?? ""
        let err = AXUIElementSetAttributeValue(entry.element, kAXValueAttribute as CFString, (existing + text) as CFString)
        try throwIfAXError(err, context: "appending to AXValue", ref: ref)
    }

    static func press(ref: String, key: String, store: ElementStore, showCursor: Bool = true) throws {
        let entry = try resolveRef(ref, store: store)
        let center = boundsRect(entry.element).map { CGPoint(x: $0.midX, y: $0.midY) }
        let shouldRenderLens = showCursor
        if shouldRenderLens, let c = center { LensOverlay.shared.showAt(axPoint: c) }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }
        let actions = copyActionNames(entry.element)
        let mapped: String
        switch key.lowercased() {
        case "enter", "return": mapped = kAXConfirmAction as String
        case "escape", "esc": mapped = kAXCancelAction as String
        case "space":
            // Press is the nearest AX equivalent of space for buttons.
            mapped = kAXPressAction as String
        case "increment", "up":
            mapped = kAXIncrementAction as String
        case "decrement", "down":
            mapped = kAXDecrementAction as String
        case "showmenu", "menu":
            mapped = kAXShowMenuAction as String
        default:
            throw CUError.actionUnsupported("press \(key) (only Enter/Escape/Space/Increment/Decrement/ShowMenu are supported over AX in v1)")
        }
        guard actions.contains(mapped) else {
            throw CUError.actionUnsupported("press \(key) → \(mapped) not on element")
        }
        let err = AXUIElementPerformAction(entry.element, mapped as CFString)
        try throwIfAXError(err, context: "performing \(mapped)", ref: ref)
        if shouldRenderLens { LensOverlay.shared.clickPulse() }
    }

    static func scroll(ref: String, direction: String, pages: Int, store: ElementStore, showCursor: Bool = true) throws {
        let entry = try resolveRef(ref, store: store)
        let center = boundsRect(entry.element).map { CGPoint(x: $0.midX, y: $0.midY) }
        let shouldRenderLens = showCursor
        if shouldRenderLens, let c = center {
            LensOverlay.shared.showAt(axPoint: c, slideMs: 140)
            LensOverlay.shared.scrollBadge(direction: direction)
        }
        defer { if shouldRenderLens { LensOverlay.shared.hide() } }
        let action: String
        switch direction.lowercased() {
        case "up": action = "AXScrollUpByPage"
        case "down": action = "AXScrollDownByPage"
        case "left": action = "AXScrollLeftByPage"
        case "right": action = "AXScrollRightByPage"
        default: throw CUError.invalidArg("direction must be up|down|left|right")
        }
        let actions = copyActionNames(entry.element)
        guard actions.contains(action) else {
            throw CUError.actionUnsupported("\(action) not available on element (ref points at an unscrollable element — snap the parent ScrollArea)")
        }
        for _ in 0..<max(1, pages) {
            let err = AXUIElementPerformAction(entry.element, action as CFString)
            try throwIfAXError(err, context: "performing \(action)", ref: ref)
            if shouldRenderLens { LensOverlay.shared.clickPulse() }
        }
    }

    static func raise(bundle: String?, pid: pid_t?, windowId: CGWindowID?, timeout: Float? = nil) throws {
        let app = try resolveApp(bundle: bundle, pid: pid)
        let wins = try windows(of: app, timeout: timeout)
        let target: WindowInfo? = {
            if let wid = windowId, let m = wins.first(where: { $0.id == wid }) { return m }
            return wins.first(where: { $0.focused }) ?? wins.first
        }()
        guard let target else {
            throw CUError.internalError("window_closed: the window is no longer accessible")
        }
        if let timeout { AXUIElementSetMessagingTimeout(target.element, timeout) }
        _ = unminimizeIfNeeded(target.element)
        _ = AXUIElementSetAttributeValue(target.element, kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(target.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let err = AXUIElementPerformAction(target.element, kAXRaiseAction as CFString)
        try throwIfAXError(err, context: "raising window", ref: "(window \(target.id))")
    }

    /// Ask Accessibility to mark `pid` frontmost (`AXFrontmost = true`).
    static func setFrontmost(pid: pid_t) {
        let appEl = AXUIElementCreateApplication(pid)
        _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    }

    /// Whether `pid` currently exposes `windowId` in its AX window list (true
    /// for minimised or off-Space windows, false for closed/ordered-out ones).
    static func hasWindow(pid: pid_t, windowId: CGWindowID) -> Bool {
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return false }
        return ((try? windows(of: app)) ?? []).contains { $0.id == windowId }
    }

    /// The window's own close button pressed, as a click on it would: the
    /// app decides what that means (a document asks to save first, the last
    /// window of most Mac apps closes without quitting). The phone's
    /// Control panel's x on a window (Discord: Been).
    static func close(pid: pid_t, windowId: CGWindowID) throws {
        let app = try resolveApp(bundle: nil, pid: pid)
        guard let target = try windows(of: app).first(where: { $0.id == windowId }) else {
            throw CUError.internalError("window_closed: the window is no longer on screen")
        }
        guard let button = try copyAttr(target.element, kAXCloseButtonAttribute as String) else {
            throw CUError.actionUnsupported("This window has no close button")
        }
        let err = AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString)
        try throwIfAXError(err, context: "closing window", ref: "(window \(windowId))")
    }

    /// The window's frame (top-left global points, as CGWindowList's) set
    /// as a drag of its edges would, and where it really landed: an app
    /// keeps its own least size, and a full-screen window none at all.
    /// Position, size, then position again: a window grown past the
    /// screen's edge is pushed back by macOS before the second move.
    static func setFrame(pid: pid_t, windowId: CGWindowID, to frame: CGRect) throws -> CGRect {
        let app = try resolveApp(bundle: nil, pid: pid)
        guard let target = try windows(of: app).first(where: { $0.id == windowId }) else {
            throw CUError.internalError("window_closed: the window is no longer on screen")
        }
        var origin = frame.origin
        var size = frame.size
        guard let pos = AXValueCreate(.cgPoint, &origin), let sz = AXValueCreate(.cgSize, &size) else {
            throw CUError.internalError("could not encode the window's frame")
        }
        _ = AXUIElementSetAttributeValue(target.element, kAXPositionAttribute as CFString, pos)
        let err = AXUIElementSetAttributeValue(target.element, kAXSizeAttribute as CFString, sz)
        try throwIfAXError(err, context: "resizing window", ref: "(window \(windowId))")
        _ = AXUIElementSetAttributeValue(target.element, kAXPositionAttribute as CFString, pos)
        return CGRect(origin: axPoint(target.element) ?? origin, size: axSize(target.element) ?? size)
    }

    // MARK: - Visibility gating
    //
    // The lens overlay is a visual-feedback affordance. It must NEVER appear
    // when the user is working in another app — a floating ring over their
    // current window would be intrusive noise. So every action asks this
    // gate first; if the target isn't genuinely in front of the user, we
    // perform the AX action silently (matching Codex's background behaviour).
    //
    // "In front of the user" means:
    //   1. The target app is the frontmost application.
    //   2. The element lives under that app's focused window (not a minimised
    //      or background window of the same app).
    //   3. That window is on the user's current Space (the AX-reported bounds
    //      are on-screen).
    static func isTargetForeground(element: AXUIElement, pid: pid_t) -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }

        // Walk up to the enclosing window element.
        var cursor: AXUIElement? = element
        var window: AXUIElement?
        for _ in 0..<32 { // depth guard against cycles
            guard let cur = cursor else { break }
            let role = (try? copyAttr(cur, kAXRoleAttribute)) as? String
            if role == (kAXWindowRole as String) { window = cur; break }
            var raw: CFTypeRef?
            let err = AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &raw)
            if err == .success, let parent = raw { cursor = (parent as! AXUIElement) } else { break }
        }
        guard let win = window else { return false }

        // Compare against the app's focused window. Some apps (notably
        // browsers with side panels) may not set focus correctly; in that
        // case we accept any non-minimised window bound to a real Space.
        let appEl = AXUIElementCreateApplication(pid)
        var raw: CFTypeRef?
        let ferr = AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &raw)
        if ferr == .success, let focusedAny = raw {
            let focused = focusedAny as! AXUIElement
            if !CFEqual(win, focused) { return false }
        }

        // Minimised / off-screen guard.
        if let minimised = ((try? copyAttr(win, kAXMinimizedAttribute)) as? Bool), minimised { return false }

        // Space check: CGWindowID of zero means the window is not drawable on
        // the current Space (e.g. collapsed Finder desktop). Skip.
        var wid: CGWindowID = 0
        _ = _AXUIElementGetWindow(win, &wid)
        if wid == 0 { return false }

        return true
    }

    // MARK: - Enhanced UI toggle
    //
    // Two levers, both set when we first touch an app:
    //   • AXEnhancedUserInterface — Electron/Chromium heuristic. Setting true
    //     forces the renderer to stream the full AX tree to the platform.
    //   • AXManualAccessibility — what Codex also flips. Some apps (including
    //     certain Qt builds and Xcode) respond to this second toggle where the
    //     first is a no-op. Harmless on apps that ignore it.
    //
    // We restore both to their pre-daemon values on shutdown.
    private static var enhancedOriginal: [pid_t: (Bool, Bool)] = [:]
    private static let enhancedLock = NSLock()
    private static let axEnhanced = "AXEnhancedUserInterface"
    private static let axManual = "AXManualAccessibility"

    static func setEnhancedUI(_ app: NSRunningApplication, on: Bool) {
        enhancedLock.lock(); defer { enhancedLock.unlock() }
        let pid = app.processIdentifier
        let el = AXUIElementCreateApplication(pid)
        if on {
            if enhancedOriginal[pid] == nil {
                let prevE = (try? copyAttr(el, axEnhanced) as? Bool) ?? false
                let prevM = (try? copyAttr(el, axManual) as? Bool) ?? false
                enhancedOriginal[pid] = (prevE, prevM)
            }
            _ = AXUIElementSetAttributeValue(el, axEnhanced as CFString, kCFBooleanTrue)
            _ = AXUIElementSetAttributeValue(el, axManual as CFString, kCFBooleanTrue)
        } else {
            let (prevE, prevM) = enhancedOriginal[pid] ?? (false, false)
            _ = AXUIElementSetAttributeValue(el, axEnhanced as CFString,
                                             prevE ? kCFBooleanTrue : kCFBooleanFalse)
            _ = AXUIElementSetAttributeValue(el, axManual as CFString,
                                             prevM ? kCFBooleanTrue : kCFBooleanFalse)
            enhancedOriginal.removeValue(forKey: pid)
        }
    }

    static func restoreAllEnhancedUI() {
        enhancedLock.lock()
        let snapshot = enhancedOriginal
        enhancedOriginal.removeAll()
        enhancedLock.unlock()
        for (pid, pair) in snapshot {
            let el = AXUIElementCreateApplication(pid)
            _ = AXUIElementSetAttributeValue(el, axEnhanced as CFString,
                                             pair.0 ? kCFBooleanTrue : kCFBooleanFalse)
            _ = AXUIElementSetAttributeValue(el, axManual as CFString,
                                             pair.1 ? kCFBooleanTrue : kCFBooleanFalse)
        }
    }

    // MARK: - Helpers

    /// 控件实际所在的窗口；弹出层有自己的窗口，和观察的窗口不同。
    private static func windowId(of entry: ElementStore.Entry) -> CGWindowID? {
        var window: CGWindowID = 0
        guard _AXUIElementGetWindow(entry.element, &window) == .success, window != 0 else { return entry.windowId }
        return window
    }

    private static func resolveRef(_ ref: String, store: ElementStore) throws -> ElementStore.Entry {
        guard let entry = store.resolve(ref) else { throw CUError.elementNotFound(ref) }
        // Ambient fast-path: if the AXObserver already told us this
        // element is destroyed, skip the attribute probe and go
        // straight to descriptor refetch. Saves one AX round-trip
        // per stale ref and avoids the spurious `invalidUIElement`
        // error the probe would otherwise log.
        if entry.invalidated {
            if let fresh = store.refetchByDescriptor(ref) { return fresh }
            throw CUError.refStale(ref)
        }
        // Cheap liveness check — catches the window where the
        // AXObserver hasn't delivered the destroyed notification yet
        // (real but small: notifications are coalesced per run-loop
        // cycle, so between a destroy and the next cycle we'd read
        // `invalidated == false`).
        var raw: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(entry.element, kAXRoleAttribute as CFString, &raw)
        if err == .invalidUIElement {
            // Original element destroyed. Try to find an equivalent via
            // the identity descriptor captured at register time. Three
            // possible outcomes, mirroring Codex's RefetchableSkyshot
            // AXTree:
            //   • exactly 1 match  → silently rebind, agent never notices
            //   • 0 matches        → element is truly gone → ref_stale
            //   • ≥2 matches       → ambiguous → refuse, agent must re-snap
            //
            // The middle case (ambiguous) is safety-first: better to force
            // a re-snap than accidentally click the wrong button. Codex's
            // string `"Multiple existing equivalent elements; cannot
            // guarantee uniqueness"` encodes the same stance.
            if let fresh = store.refetchByDescriptor(ref) {
                return fresh
            }
            throw CUError.refStale(ref)
        }
        return entry
    }

    static func copyAttr(_ el: AXUIElement, _ name: String) throws -> Any? {
        var raw: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, name as CFString, &raw)
        switch err {
        case .success: return raw
        case .noValue, .attributeUnsupported: return nil
        case .apiDisabled: throw CUError.axDenied()
        default: return nil
        }
    }

    static func copyActionNames(_ el: AXUIElement) -> [String] {
        var raw: CFArray?
        let err = AXUIElementCopyActionNames(el, &raw)
        guard err == .success, let arr = raw as? [String] else { return [] }
        return arr
    }

    static func axPoint(_ el: AXUIElement) -> CGPoint? {
        guard let v = try? copyAttr(el, kAXPositionAttribute) else { return nil }
        let val = v as! AXValue
        var p = CGPoint.zero
        if AXValueGetValue(val, .cgPoint, &p) { return p }
        return nil
    }

    static func axSize(_ el: AXUIElement) -> CGSize? {
        guard let v = try? copyAttr(el, kAXSizeAttribute) else { return nil }
        let val = v as! AXValue
        var s = CGSize.zero
        if AXValueGetValue(val, .cgSize, &s) { return s }
        return nil
    }

    static func boundsRect(_ el: AXUIElement) -> CGRect? {
        if let p = axPoint(el), let s = axSize(el) {
            return CGRect(origin: p, size: s)
        }
        return nil
    }

    private static func readValueString(_ el: AXUIElement) -> String? {
        if let s = try? copyAttr(el, kAXValueAttribute) as? String { return s }
        if let n = try? copyAttr(el, kAXValueAttribute) as? NSNumber { return n.stringValue }
        return nil
    }

    private static func nonEmpty(_ s: String) -> String? { s.isEmpty ? nil : s }

    private static func throwIfAXError(_ err: AXError, context: String, ref: String) throws {
        switch err {
        case .success: return
        case .invalidUIElement: throw CUError.refStale(ref)
        case .actionUnsupported, .attributeUnsupported: throw CUError.actionUnsupported(context)
        case .apiDisabled: throw CUError.axDenied()
        default: throw CUError.axFailure(err, context: context)
        }
    }
}

// HIServices SPI: the AX element a remote token names (AXBridge.remoteWindows).
@_silgen_name("_AXUIElementCreateWithRemoteToken")
func _AXUIElementCreateWithRemoteToken(_ data: CFData) -> Unmanaged<AXUIElement>?

// Private CoreGraphics SPI present since 10.0; provides the CGWindowID for
// an AXUIElement window so we can cross-reference with ScreenCaptureKit / CGWindowList.
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ idOut: UnsafeMutablePointer<CGWindowID>) -> AXError
