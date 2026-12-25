import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// High-level "take an Appshot" pipeline.
///
/// Codex's equivalent is `SkyComputerUseService` — it owns the frontmost-window
/// query, the ScreenCaptureKit shot, and the AX-text extraction in one
/// process. We do the same thing inside the existing `AlmaComputerUse` daemon
/// so we don't have to ship a second helper bundle.
///
/// Returned shape matches Codex's `target` / capture-update protocol so the
/// renderer-side code reads exactly like theirs.
enum Appshot {

    // MARK: - Frontmost window

    struct FrontmostWindow {
        let bundleIdentifier: String?
        let name: String
        let pid: pid_t
        let windowId: CGWindowID?
        let windowTitle: String?
        let windowFrame: CGRect?
        let iconDataURL: String?
        let scaleFactor: Double

        func toDict() -> [String: Any?] {
            return [
                "bundleIdentifier": bundleIdentifier as Any?,
                "name": name,
                "pid": Int(pid),
                "windowId": windowId.map { Int($0) } as Any?,
                "windowTitle": windowTitle as Any?,
                "windowFrame": windowFrame.map { rectToDict($0) } as Any?,
                "iconDataURL": iconDataURL as Any?,
                "scaleFactor": scaleFactor,
            ]
        }
    }

    /// Return the user's frontmost window. Source of truth is
    /// `CGWindowListCopyWindowInfo` (the window server's z-order),
    /// NOT `NSWorkspace.shared.frontmostApplication`.
    ///
    /// Why bypass NSWorkspace: it's updated via AppKit's NSNotification
    /// pump and trails the WindowServer by 1-2 frames when focus
    /// switches via cmd-tab or a click. That tiny lag was enough to
    /// make Appshots capture the user's PREVIOUS window when they
    /// pressed the hotkey right after switching. CGWindowList reflects
    /// the actual on-screen z-order at the moment of the call — same
    /// data the user is looking at when they hit the keys.
    static func frontmostWindow(excludeBundleId: String? = nil) -> FrontmostWindow? {
        let opts: CGWindowImageOption = []
        _ = opts // silence unused
        // .excludeDesktopElements drops the Dock / menubar / wallpaper.
        // .optionOnScreenOnly drops minimised / occluded apps. The
        // result is ordered front-to-back; the first layer-0 window is
        // what the user is currently focused on.
        let listOpts: CGWindowListOption = [.excludeDesktopElements, .optionOnScreenOnly]
        guard let raw = CGWindowListCopyWindowInfo(listOpts, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        func boundsOf(_ info: [String: Any]) -> CGRect? {
            guard let d = info[kCGWindowBounds as String] as? [String: Any] else { return nil }
            return CGRect(
                x: (d["X"] as? CGFloat) ?? 0, y: (d["Y"] as? CGFloat) ?? 0,
                width: (d["Width"] as? CGFloat) ?? 0, height: (d["Height"] as? CGFloat) ?? 0
            )
        }
        let arr = raw.filter { ((($0[kCGWindowLayer as String] as? Int) ?? 0) == 0) }
        for (i, first) in arr.enumerated() {
            guard let pid = first[kCGWindowOwnerPID as String] as? pid_t, pid > 0 else { continue }
            guard let runningApp = NSRunningApplication(processIdentifier: pid) else { continue }
            if let excl = excludeBundleId, runningApp.bundleIdentifier == excl { continue }
            // Skip windows the user can't see / interact with — tooltips,
            // small palettes, etc. (boundaries below 40px tall are usually
            // not the "main" window).
            guard let firstBounds = boundsOf(first) else { continue }
            if firstBounds.width < 40 || firstBounds.height < 40 { continue }
            // A strip over a bigger window of the same app is part of that
            // window: Chrome in native full screen puts its 41pt toolbar in
            // a window of its own, in front of the page (GitHub
            // alma-releases#899).
            let sameApp = arr[(i + 1)...].filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid }
            let info = mainWindowIndex(
                front: firstBounds, behind: sameApp.map { boundsOf($0) ?? .zero }, screen: displayBounds(at: firstBounds)
            ).map { sameApp[$0] } ?? first
            let bounds = boundsOf(info) ?? firstBounds

            let windowId = info[kCGWindowNumber as String] as? CGWindowID
            let windowTitle = info[kCGWindowName as String] as? String

            // Try AX for a richer title (sometimes CGWindowList returns ""
            // even when the AX title is set). Don't fail if AX is empty.
            var betterTitle: String? = windowTitle?.isEmpty == false ? windowTitle : nil
            if betterTitle == nil,
               let axApp = try? AXBridge.resolveApp(bundle: runningApp.bundleIdentifier, pid: pid),
               let wins = try? AXBridge.windows(of: axApp),
               let m = wins.first(where: { $0.id == windowId })
            {
                betterTitle = m.title.isEmpty ? nil : m.title
            }

            let icon = encodeAppIcon(app: runningApp)
            let scale = NSScreen.main?.backingScaleFactor ?? 2.0
            return FrontmostWindow(
                bundleIdentifier: runningApp.bundleIdentifier,
                name: runningApp.localizedName ?? "Unknown",
                pid: pid,
                windowId: windowId,
                windowTitle: betterTitle,
                windowFrame: bounds,
                iconDataURL: icon,
                scaleFactor: Double(scale)
            )
        }
        return nil
    }

    /// When the app's front window is a strip (a toolbar or bar under
    /// 120pt across) and the same app has a window at least four times its
    /// size under it or on the same screen, the index in `behind` of the
    /// largest such window, which is the one the user is looking at; nil
    /// keeps the front window. Chrome in native full screen stacks its
    /// windows without overlap — a 41pt strip at y 33, the 81pt toolbar at
    /// y 74, the page at y 155 — so the page never covers the strip's
    /// centre (GitHub alma-releases#899, bounds from flydream42).
    static func mainWindowIndex(front: CGRect, behind: [CGRect], screen: CGRect? = nil) -> Int? {
        guard min(front.width, front.height) < 120 else { return nil }
        let center = CGPoint(x: front.midX, y: front.midY)
        let area = front.width * front.height
        var best: Int?
        var bestArea: CGFloat = 0
        for (i, r) in behind.enumerated() {
            let a = r.width * r.height
            guard a >= area * 4, a > bestArea else { continue }
            let onScreen = screen.map { $0.contains(CGPoint(x: r.midX, y: r.midY)) } ?? false
            guard r.contains(center) || onScreen else { continue }
            best = i
            bestArea = a
        }
        return best
    }

    /// The bounds, in window-list coordinates, of the display under the
    /// centre of `rect`.
    static func displayBounds(at rect: CGRect) -> CGRect? {
        var id: CGDirectDisplayID = 0
        var count: UInt32 = 0
        guard CGGetDisplaysWithPoint(CGPoint(x: rect.midX, y: rect.midY), 1, &id, &count) == .success, count > 0 else {
            return nil
        }
        return CGDisplayBounds(id)
    }

    // MARK: - Capture

    struct CaptureResult {
        let imagePath: String
        let width: Int
        let height: Int
        let scaleFactor: Double
        let axText: String
        let app: FrontmostWindow

        func toDict() -> [String: Any?] {
            return [
                "imagePath": imagePath,
                "width": width,
                "height": height,
                "scaleFactor": scaleFactor,
                "axText": axText,
                "app": app.toDict(),
            ]
        }
    }

    /// One-shot Appshot capture: ScreenCaptureKit window image + AX text
    /// outline. Returns a result the renderer can attach as a chat input.
    static func capture(
        bundle: String?,
        pid: pid_t?,
        windowId: CGWindowID?,
        outDir: String,
        store: ElementStore,
        maxWidth: Int? = nil
    ) async throws -> CaptureResult {
        // Deliberately do NOT block on AX-trust check here.
        // CGWindowListCreateImage only needs Screen Recording perm; AX is
        // best-effort for the text outline. If AX isn't granted we just
        // skip the AX-text emission later and still deliver the screenshot.

        let app = try AXBridge.resolveApp(bundle: bundle, pid: pid)
        // Resolve a real CGWindowID. AVOIDS calling AXBridge.windows(of:)
        // synchronously here — that walk hangs the entire daemon on
        // Mail/Outlook (deep AX trees). CGWindowList is sync but
        // microsecond-bounded.
        let targetWindowId: CGWindowID
        if let wid = windowId {
            targetWindowId = wid
        } else if let top = WindowList.topWindow(for: app.processIdentifier) {
            targetWindowId = top.id
        } else {
            throw CUError.internalError("Target app has no on-screen window to appshot")
        }

        // Output directory must exist.
        try? FileManager.default.createDirectory(
            at: URL(fileURLWithPath: outDir),
            withIntermediateDirectories: true
        )
        let stamp = Int(Date().timeIntervalSince1970 * 1000)
        let imagePath = (outDir as NSString).appendingPathComponent("appshot-\(stamp)-\(targetWindowId).jpg")

        // Fast path: CGWindowListCreateImage is synchronous (microseconds)
        // and gets us "instant" perception, vs SCK's 200-500ms async wait
        // for a frame. Fall back to SCK only if the sync API returns nil
        // (very rare — typically only on permission errors that SCK would
        // also surface).
        let shot: Capture.Result
        if let fast = Capture.captureWindowFast(
            windowId: targetWindowId,
            outputPath: imagePath,
            maxWidth: maxWidth
        ) {
            shot = fast
        } else {
            shot = try await Capture.captureWindow(
                windowId: targetWindowId,
                outputPath: imagePath,
                maxWidth: maxWidth
            )
        }

        // AX snapshot runs ASYNCHRONOUSLY on a background queue and
        // emits the result via the `appshot.update` broadcast channel
        // once it's done. This is THE KEY decoupling from Codex's
        // protocol — Mail / Outlook / massive Electron apps can take
        // 500ms+ for AX traversal, and blocking the capture RPC on that
        // is what made the user perceive a "screenshot delay". The
        // visual half (screenshot + animation) lands within ~50ms; the
        // AX text drops into the composer's hidden context whenever it
        // resolves.
        //
        // Caller-side correlation: the renderer holds the request by
        // imagePath; when the late `appshot.update` arrives the hidden
        // context map is updated (only if the chip still exists).
        // Window frame + title — strictly from CGWindowList. Sync, can't
        // hang. AXBridge.windows(of:) was tempting for a richer title
        // but in Mail/Outlook it deadlocks the daemon's serve loop,
        // killing the hotkey for the rest of the session.
        var winFrame: CGRect? = nil
        var winTitle: String? = nil
        if let entry = WindowList.windows(for: app.processIdentifier).first(where: { $0.id == targetWindowId }) {
            winFrame = entry.bounds
            winTitle = entry.title
        }
        let icon = encodeAppIcon(
            app: NSRunningApplication(processIdentifier: app.processIdentifier) ?? app
        )

        // AX snapshot is async + watchdogged. Multi-stage update protocol,
        // 1:1 with Codex. Two safeguards:
        //   - Skip entirely if AX trust isn't granted (no point throwing).
        //   - 3-second watchdog: in Mail / Outlook / Electron apps with
        //     deep AX trees the walk can effectively hang indefinitely.
        //     Without this ceiling, repeated hotkey presses would leak a
        //     blocked thread each time and quickly starve the dispatch
        //     pool. After timeout we publish an empty axText and let
        //     the AX worker die in the background.
        let pidForAx = app.processIdentifier
        let imagePathForRpc = imagePath
        if AXBridge.isTrusted(prompt: false) {
            DispatchQueue.global(qos: .userInitiated).async {
                var axText = ""
                let done = DispatchSemaphore(value: 0)
                let worker = DispatchQueue(label: "alma-appshot-ax-worker-\(stamp)")
                worker.async {
                    do {
                        let snap = try AXBridge.snapshot(
                            bundle: nil,
                            pid: pidForAx,
                            windowId: targetWindowId,
                            depth: 12,
                            interactiveOnly: false,
                            store: store,
                            wakeupSeconds: 0.2
                        )
                        axText = renderAxOutline(elements: snap.elements, title: snap.windowTitle)
                    } catch {
                        axText = ""
                    }
                    done.signal()
                }
                if done.wait(timeout: .now() + 3.0) == .timedOut {
                    FileHandle.standardError.write(
                        Data("[appshot] AX snapshot timed out (pid=\(pidForAx))\n".utf8)
                    )
                }
                AppshotEvents.shared.broadcast(topic: "appshot.update", payload: [
                    "type": "axText",
                    "imagePath": imagePathForRpc,
                    "axText": axText,
                ])
            }
        }

        let frontmost = FrontmostWindow(
            bundleIdentifier: app.bundleIdentifier,
            name: app.localizedName ?? "Unknown",
            pid: app.processIdentifier,
            windowId: targetWindowId,
            windowTitle: winTitle,
            windowFrame: winFrame,
            iconDataURL: icon,
            scaleFactor: Double(NSScreen.main?.backingScaleFactor ?? 2.0)
        )

        return CaptureResult(
            imagePath: shot.path,
            width: shot.width,
            height: shot.height,
            scaleFactor: Double(NSScreen.main?.backingScaleFactor ?? 2.0),
            axText: "", // populated async via appshot.update event
            app: frontmost
        )
    }

    // MARK: - Helpers

    private static func renderAxOutline(elements: [AXBridge.SerializedElement], title: String?) -> String {
        // Flatten the SerializedElement list into a Markdown-ish outline of
        // "role · title · value" lines. Codex's `axTree` field is a similar
        // text representation that gets fed into the LLM context.
        var lines: [String] = []
        if let title = title, !title.isEmpty {
            lines.append("# \(title)")
            lines.append("")
        }
        for el in elements {
            var parts: [String] = []
            if !el.role.isEmpty { parts.append(el.role) }
            if let t = el.title, !t.isEmpty { parts.append(t) }
            if let v = el.value, !v.isEmpty, v != el.title { parts.append(v) }
            else if let d = el.description, !d.isEmpty { parts.append(d) }
            if parts.isEmpty { continue }
            lines.append("- " + parts.joined(separator: " · "))
        }
        return lines.joined(separator: "\n")
    }

    private static func encodeAppIcon(app: NSRunningApplication) -> String? {
        guard let icon = app.icon else { return nil }
        // Resize to 64×64 — Codex caps at the same size.
        let targetSize = NSSize(width: 64, height: 64)
        let resized = NSImage(size: targetSize)
        resized.lockFocus()
        icon.draw(in: NSRect(origin: .zero, size: targetSize),
                  from: NSRect(origin: .zero, size: icon.size),
                  operation: .sourceOver,
                  fraction: 1.0)
        resized.unlockFocus()
        guard let tiff = resized.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:])
        else { return nil }
        return "data:image/png;base64," + png.base64EncodedString()
    }

    private static func rectToDict(_ r: CGRect) -> [String: Any] {
        return [
            "x": r.origin.x,
            "y": r.origin.y,
            "width": r.size.width,
            "height": r.size.height,
        ]
    }
}
