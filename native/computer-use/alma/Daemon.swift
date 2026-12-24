import AppKit
import Darwin
import Foundation
import ScreenCaptureKit

/// Long-running daemon: accepts connections on a Unix domain socket, reads
/// newline-delimited JSON requests, dispatches to handlers, writes JSON back.
///
/// The v1 concurrency model is intentionally simple: one client at a time is
/// typical (the Electron main process is the only caller). We run accept() on a
/// background queue so the main RunLoop stays free for AX callbacks.
final class Daemon {
    private let socketPath: String
    private let store = ElementStore()
    private var listenFd: Int32 = -1
    private var isShuttingDown = false
    private let acceptQueue = DispatchQueue(label: "com.yetone.alma.cu.accept")
    // CONCURRENT on purpose. `serve()` is a long-lived per-connection read loop,
    // so a serial queue lets the FIRST client's connection monopolise it forever:
    // every later client (the Computer Use MCP server the agent actually calls,
    // the CLI) would connect, never be served, and time out — while requests over
    // the already-connected Electron main process kept working. That asymmetry is
    // exactly the "agent's computer-use calls always time out" bug.
    private let handleQueue = DispatchQueue(label: "com.yetone.alma.cu.handle", attributes: .concurrent)
    private let idleTimeoutSec: TimeInterval
    private var lastActivity: Date = Date()
    private var idleTimer: DispatchSourceTimer?
    private var wedgeTimer: DispatchSourceTimer?

    /// Records the window bounds (in points) and screenshot dimensions (in
    /// pixels) for the last screenshot taken of each target app. Used to
    /// translate coord_space="screenshot" click coordinates to the screen
    /// points CGEvent expects. Keyed by pid.
    ///
    /// Codex's equivalent is `cursorPositionInScaledCoordinates` /
    /// `pointPixelScale` — the helper does the translation so the model
    /// can stop worrying about Retina factors or sips downsampling.
    private struct ScreenshotMapping {
        let windowOrigin: CGPoint   // screen points
        let windowSize: CGSize       // screen points
        let imageSize: CGSize         // screenshot pixels
        let windowId: CGWindowID      // so the lens can orderWindow:relativeTo:
    }
    private var lastMapping: [pid_t: ScreenshotMapping] = [:]
    private let mappingLock = NSLock()

    /// Fallback-indexing (P8): when AX tree is empty, get_app_state runs
    /// Vision OCR on the screenshot and registers each text region as a
    /// `v*` visual-ref. Clicks can target these refs the same way they
    /// target AX `e*` refs — the click handler resolves the bounds and
    /// converts the centre to screen points.
    private var visualRefs: [pid_t: [String: CGRect]] = [:]
    private let visualLock = NSLock()

    /// NSApplication holds its delegate weakly.
    private var appDelegate: DaemonAppDelegate?

    init(socketPath: String, idleTimeoutSec: TimeInterval = 600) {
        self.socketPath = socketPath
        self.idleTimeoutSec = idleTimeoutSec
    }

    func run() throws {
        try bindListener()
        startIdleTimer()
        startWedgeWatchdog()
        acceptQueue.async { [weak self] in self?.acceptLoop() }
        setupSignalHandlers()
        log("computer-use daemon listening on \(socketPath)")
        BinyHost.announceReady()
        // NSApp.run(), not RunLoop.main.run(): the daemon is an
        // NSApplication with a WindowServer connection, and WindowServer
        // queues events for it — pings among them — that only AppKit's
        // event loop takes off the queue. RunLoop.main.run() serviced the
        // main queue and timers but never dequeued an event, so every ping
        // timed out ("pid N failed to act on a ping it dequeued before
        // timing out"), the PIP panel's events (its background drag) went
        // nowhere, and the queue grew. main.swift already set the
        // activation policy to .prohibited, so running the app neither
        // shows a Dock icon nor activates it.
        let app = NSApplication.shared
        let delegate = DaemonAppDelegate { [weak self] in self?.shutdown() }
        appDelegate = delegate
        app.delegate = delegate
        app.run()
    }

    // MARK: - Socket

    private func bindListener() throws {
        // Create the socket directory if needed.
        let dir = (socketPath as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        // Remove stale socket file.
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw CUError.internalError("socket() failed: \(errnoMsg())") }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        if pathBytes.count >= MemoryLayout.size(ofValue: addr.sun_path) {
            close(fd)
            throw CUError.internalError("Socket path too long (macOS limit ~104 chars): \(socketPath)")
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: pathBytes.count + 1) { p in
                for i in 0..<pathBytes.count { p[i] = CChar(pathBytes[i]) }
                p[pathBytes.count] = 0
            }
        }
        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            close(fd)
            throw CUError.internalError("bind() failed: \(errnoMsg())")
        }
        // Socket file only readable by owner.
        chmod(socketPath, 0o600)
        guard listen(fd, 4) == 0 else {
            close(fd)
            throw CUError.internalError("listen() failed: \(errnoMsg())")
        }
        self.listenFd = fd
    }

    private func acceptLoop() {
        while listenFd >= 0 {
            var caddr = sockaddr_un()
            var clen = socklen_t(MemoryLayout<sockaddr_un>.size)
            let cfd: Int32 = withUnsafeMutablePointer(to: &caddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { sp in
                    accept(listenFd, sp, &clen)
                }
            }
            if cfd < 0 {
                if errno == EINTR { continue }
                if !isShuttingDown { log("accept() failed: \(errnoMsg())") }
                break
            }
            handleQueue.async { [weak self] in self?.serve(clientFd: cfd) }
        }
    }

    // MARK: - Per-connection loop

    /// Per-connection context passed to handlers that need server-push
    /// (currently just `appshot_monitor_start`). Owns the connection's
    /// write queue + list of event subscriptions; both are cleaned up when
    /// the client disconnects.
    final class ConnectionContext {
        let fd: Int32
        let writeQueue: DispatchQueue
        weak var daemon: Daemon?
        var subscriptions: [(String, UInt64)] = []
        var alive = true
        let writeLock = NSLock()

        init(fd: Int32, daemon: Daemon) {
            self.fd = fd
            self.daemon = daemon
            self.writeQueue = DispatchQueue(label: "com.yetone.alma.cu.write.\(fd)")
        }

        /// Push a pre-framed NDJSON line (with trailing newline) out the
        /// socket. Safe to call from any thread; the writeQueue serialises.
        func send(line: Data) {
            writeQueue.async { [weak self] in
                guard let self, self.alive, let d = self.daemon else { return }
                self.writeLock.lock()
                defer { self.writeLock.unlock() }
                if d.writeAll(self.fd, line) < 0 {
                    self.alive = false
                }
            }
        }

        func teardown() {
            alive = false
            BinyHost.disconnected(self)
            if !subscriptions.isEmpty {
                AppshotEvents.shared.unsubscribeAll(tokens: subscriptions)
                subscriptions.removeAll()
            }
        }
    }

    private func serve(clientFd fd: Int32) {
        let ctx = ConnectionContext(fd: fd, daemon: self)
        defer {
            ctx.teardown()
            close(fd)
        }
        var buffer = Data()
        let chunkSize = 8192
        var tmp = [UInt8](repeating: 0, count: chunkSize)

        while true {
            let n = tmp.withUnsafeMutableBufferPointer { recv(fd, $0.baseAddress, chunkSize, 0) }
            if n == 0 { return }              // peer closed
            if n < 0 {
                if errno == EINTR { continue }
                log("recv() err: \(errnoMsg())")
                return
            }
            buffer.append(tmp, count: n)
            // Process any complete lines.
            while let nl = buffer.firstIndex(of: 0x0A) {
                let line = buffer.subdata(in: 0..<nl)
                buffer.removeSubrange(0...nl)
                if line.isEmpty { continue }
                let respData = processLine(line, ctx: ctx)
                var toSend = respData
                toSend.append(0x0A)
                ctx.send(line: toSend)
            }
        }
    }

    fileprivate func writeAll(_ fd: Int32, _ data: Data) -> Int {
        var written = 0
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            while written < data.count {
                let n = send(fd, base.advanced(by: written), data.count - written, 0)
                if n < 0 {
                    if errno == EINTR { continue }
                    written = -1; return
                }
                written += n
            }
        }
        return written
    }

    // MARK: - Dispatch

    private func processLine(_ line: Data, ctx: ConnectionContext? = nil) -> Data {
        lastActivity = Date()
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]

        let req: Request
        do {
            req = try decoder.decode(Request.self, from: line)
        } catch {
            let err = CUError.invalidArg("malformed JSON: \(error.localizedDescription)")
            return encodeResp(Response.failure("?", err), encoder: encoder)
        }

        let resp: Response
        do {
            let data = try dispatch(req, ctx: ctx)
            resp = Response.success(req.id, data)
        } catch let e as CUError {
            resp = Response.failure(req.id, e)
        } catch {
            resp = Response.failure(req.id, CUError.internalError(error.localizedDescription))
        }
        return encodeResp(resp, encoder: encoder)
    }

    private func encodeResp(_ r: Response, encoder: JSONEncoder) -> Data {
        (try? encoder.encode(r)) ?? Data("{\"ok\":false,\"error\":{\"code\":\"internal\",\"message\":\"encode failure\"}}".utf8)
    }

    /// Package-internal so `MCPServer` in the same binary can tools/call
    /// directly into the dispatcher without round-tripping through the
    /// unix socket. External callers still go through the socket.
    ///
    /// `ctx` is only used by handlers that need server-push (e.g. the
    /// appshot bare-modifier monitor); MCPServer passes nil.
    func dispatch(_ req: Request, ctx: ConnectionContext? = nil) throws -> Any? {
        // V2: for any action that targets a pid, prime the lens overlay
        // with the last-known window id so it orders above that specific
        // window rather than floating globally-topmost. Read-only commands
        // are exempt (they don't show the lens).
        let actionCmds: Set<String> = [
            "click", "perform_secondary_action", "drag",
            "type", "type_text", "press", "press_key",
            "scroll", "set_value",
        ]
        // Layer-1 cmds that target a bundle directly — include in the
        // forbidden-target gate too, so an agent can't route around AX
        // blocks by using `intent` to LSOpen a URL into System Settings.
        let layer1Cmds: Set<String> = ["intent", "open_url"]
        if actionCmds.contains(req.cmd) {
            primeLensTargetWindow(pid: resolveActionPid(req))
        }

        // Forbidden-target guard: refuse to drive privacy UI, login
        // prompts, Dock/LaunchPad, etc. `force_forbidden: true` in
        // args is the explicit opt-out. Runs BEFORE any handler so
        // there's no partial-state risk.
        let forceForbidden = req.args.bool("force_forbidden") ?? false
        if actionCmds.contains(req.cmd) {
            try ForbiddenTargets.check(
                pid: resolveActionPid(req),
                allowOverride: forceForbidden
            )
        } else if layer1Cmds.contains(req.cmd) {
            try ForbiddenTargets.check(
                bundleId: req.args.str("bundle"),
                allowOverride: forceForbidden
            )
        }

        // Biny: host-only commands and cancellation, see BinyHost.swift.
        BinyHost.begin(req)
        defer { BinyHost.end() }
        try BinyHost.checkCancelled()
        if let handled = try BinyHost.dispatch(req, ctx: ctx, store: store) { return handled.value }

        switch req.cmd {
        case "ping":
            return ["pong": true, "version": version, "uptime_s": Int(ProcessInfo.processInfo.systemUptime)]

        case "permissions":
            // focus_guard reports whether focus-steal prevention has actually
            // armed. It used to fail silently, which is exactly what "Computer
            // Use steals my cursor and focus" feels like from the outside.
            let guardHealth = FocusStealPreventer.health()
            return [
                "accessibility": AXBridge.isTrusted(prompt: false),
                // Best-effort probe: try listing shareable content; any failure
                // is assumed to mean screen recording is not granted.
                "screen_recording": SCPermissionProbe.check(),
                "focus_guard": [
                    "armed": guardHealth.armed,
                    "arm_failures": guardHealth.failures,
                ],
            ]

        case "grant":
            // Fire the system AX prompt. Returns current state immediately; the
            // dialog is async so the agent should poll `permissions` after.
            let current = AXBridge.isTrusted(prompt: true)
            return ["prompted": true, "accessibility": current]

        case "apps":
            let apps = AXBridge.runningApps()
            return [
                "apps": apps.map { app in
                    [
                        "bundle": app.bundleId as Any?,
                        "name": app.name,
                        "pid": Int(app.pid),
                        "active": app.active,
                    ] as [String: Any?]
                }
            ]

        case "list_apps":
            // Codex-compatible: running + recently-used (14 days default) with
            // usage frequency. Agents are expected to use this instead of
            // `apps` when they need to pick between several candidate apps.
            //
            // We also attach each app's registered Layer-1 `intents` (from
            // AppCommandRegistry) so the agent can pick a flicker-free
            // URL-scheme dispatch over a Layer-2 click when one exists —
            // e.g. "launch" NetEase via `orpheus://` instead of clicking
            // its Dock icon.
            let days = req.args.int("days") ?? 14
            let apps = AppUsage.listApps(days: days)
            return [
                "apps": apps.map { a in
                    let intents = a.bundleId.map { AppCommandRegistry.intents(for: $0) } ?? []
                    return [
                        "bundle": a.bundleId as Any?,
                        "name": a.name,
                        "pid": a.pid.map { Int($0) } as Any?,
                        "active": a.active,
                        "running": a.running,
                        "path": a.path as Any?,
                        "use_count": a.useCount as Any?,
                        "last_used_at": a.lastUsedAt.map { ISO8601DateFormatter().string(from: $0) } as Any?,
                        "intents": intents.map { intent in
                            [
                                "name": intent.name,
                                "description": intent.description,
                                "required_params": intent.requiredParams,
                                "optional_params": intent.optionalParams,
                            ] as [String: Any?]
                        },
                    ] as [String: Any?]
                }
            ]

        case "windows":
            let bundle = req.args.str("bundle")
            let pid = req.args.int("pid").map { pid_t($0) }
            let app = try AXBridge.resolveApp(bundle: bundle, pid: pid)
            let wins = try AXBridge.windows(of: app)
            return [
                "app": ["bundle": app.bundleIdentifier as Any?, "pid": Int(app.processIdentifier)],
                "windows": wins.map {
                    [
                        "id": Int($0.id),
                        "title": $0.title,
                        "bounds": ["x": $0.bounds.origin.x, "y": $0.bounds.origin.y,
                                   "w": $0.bounds.size.width, "h": $0.bounds.size.height],
                        "minimized": $0.minimized,
                        "focused": $0.focused,
                    ] as [String: Any?]
                },
            ]

        case "snap":
            let bundle = req.args.str("bundle")
            let pid = req.args.int("pid").map { pid_t($0) }
            let windowId = req.args.int("window_id").map { CGWindowID($0) }
            let depth = req.args.int("depth") ?? 6
            let interactiveOnly = req.args.bool("interactive_only") ?? true
            // Wake-up budget: how long to wait for an initially-empty AX
            // tree to populate after the AXEnhancedUserInterface flip.
            // Default 0 here (opt-in for `snap`); `get_app_state` is where
            // it defaults to 1.5s for agent convenience.
            let wakeup = req.args.double("wakeup_seconds") ?? 0.0
            let snap = try AXBridge.snapshot(
                bundle: bundle, pid: pid, windowId: windowId,
                depth: depth, interactiveOnly: interactiveOnly, store: store,
                wakeupSeconds: wakeup
            )
            return snapToDict(snap)

        case "launch_app":
            // Launch an app without bringing it to the foreground — matches
            // Codex's behaviour. If already running, returns the existing
            // instance. By default, the user's frontmost app is preserved.
            let bundle = try requireStr(req, "bundle")
            let activates = req.args.bool("activates") ?? false
            let app = try runAsync {
                try await AXBridge.launchApp(bundle: bundle, activates: activates)
            }
            // Give the app a brief moment to register an AX tree before we
            // return, so the next get_app_state call doesn't race.
            Thread.sleep(forTimeInterval: 0.2)
            return [
                "launched": true,
                "activates": activates,
                "app": [
                    "bundle": app.bundleIdentifier as Any?,
                    "name": app.localizedName as Any?,
                    "pid": Int(app.processIdentifier),
                ] as [String: Any?],
            ]

        case "open_url":
            // Layer-1 primitive: open any URL via LaunchServices without
            // activating the handling app. Use this when you already know
            // the exact URL to send (mailto, https, app-scheme). For
            // known-app shortcuts, prefer `intent` which looks the URL
            // template up from the registry.
            //
            // Optional `bundle` forces the URL to a specific handling app
            // (useful when e.g. you want an https URL opened in Safari
            // specifically, not the user's default browser).
            let urlStr = try requireStr(req, "url")
            guard let u = URL(string: urlStr) else {
                throw CUError.invalidArg("invalid url: \(urlStr)")
            }
            let bundle = req.args.str("bundle")
            try AppCommandRegistry.openQuietly(url: u, preferredBundleId: bundle)
            return [
                "opened": urlStr,
                "via": bundle as Any?,
            ] as [String: Any?]

        case "intent":
            // Layer-1 primary: look up a registered intent for a given
            // bundle and dispatch it. Zero flicker, zero synthesized
            // input — the target app receives the URL via its own URL
            // scheme handler. Call `list_apps` to see which intents are
            // registered for which bundles.
            //
            // Args:
            //   bundle: string (required) — bundle id, e.g. "com.netease.163music"
            //   intent: string (required) — name from list_apps, e.g. "play_song"
            //   params: object (optional) — per-intent parameter map;
            //           required keys are listed in `list_apps`.
            let targetBundle = try requireStr(req, "bundle")
            let intentName = try requireStr(req, "intent")
            // `params` is a nested dict. AnyCodable decodes nested objects
            // as `[String: Any?]`; we flatten to `[String: String]` since
            // URL templates only need string params.
            var params: [String: String] = [:]
            if let raw = req.args?["params"]?.value as? [String: Any?] {
                for (k, v) in raw {
                    switch v {
                    case let s as String: params[k] = s
                    case let n as Int: params[k] = String(n)
                    case let n as Double: params[k] = String(n)
                    case let b as Bool: params[k] = b ? "true" : "false"
                    case .none: continue
                    case .some(let any): params[k] = String(describing: any)
                    }
                }
            }
            let opened = try AppCommandRegistry.dispatch(
                bundleId: targetBundle,
                intent: intentName,
                params: params
            )
            return [
                "bundle": targetBundle,
                "intent": intentName,
                "url": opened.absoluteString,
            ]

        case "get_app_state":
            // Codex-compatible combo: AX snapshot + window screenshot in one
            // round trip. This is what agents should call at the start of
            // every turn. On apps with no AX tree (Qt / custom-drawn) the
            // elements list is empty but the screenshot is still captured so
            // the model can pick coordinates.
            //
            // Auto-launch: if `bundle` is given and the app isn't running,
            // launch it in the BACKGROUND (activates=false). This mirrors
            // Codex's "Start an app use session if needed" behaviour and is
            // the key reason Alma previously foregrounded apps — the skill
            // had no launch path, so models resorted to `open -b` which
            // activates by default.
            let bundle = req.args.str("bundle")
            let pid = req.args.int("pid").map { pid_t($0) }
            let windowId = req.args.int("window_id").map { CGWindowID($0) }
            let depth = req.args.int("depth") ?? 6
            let interactiveOnly = req.args.bool("interactive_only") ?? true
            let maxW = req.args.int("screenshot_max_width") ?? 1600
            let wantShot = req.args.bool("include_screenshot") ?? true
            let autoLaunch = req.args.bool("auto_launch") ?? true
            // Default wake-up budget for CEF/Electron apps whose AX tree
            // streams 100-500ms after the AXEnhancedUserInterface flip.
            // 1.5s covers the common case (Slack, Discord, VS Code,
            // Notion, 飞书, 钉钉, 微信); agents can override with
            // `wakeup_seconds` — pass 0 to skip and go straight to OCR
            // fallback for apps known to be AX-empty (网易云音乐).
            let wakeup = req.args.double("wakeup_seconds") ?? 1.5

            if autoLaunch, let b = bundle, pid == nil,
               NSRunningApplication.runningApplications(withBundleIdentifier: b).isEmpty,
               NSWorkspace.shared.runningApplications.first(where: { $0.localizedName == b }) == nil
            {
                // Launch in background WITH a PreserveFrontmostWatcher so
                // the CEF/Electron startup's self-activation
                // ([NSApp activateIgnoringOtherApps:] in its
                // applicationDidFinishLaunching) doesn't visibly bring
                // it forward. The watcher snaps the user's real
                // frontmost back the instant the target tries to take
                // focus — before Dock / menu bar / window chrome
                // redraw. Then waitUntilReady polls content stability
                // in its normal way.
                if let launched = launchWithFrontmostPreserved(bundle: b) {
                    waitUntilReady(app: launched, timeout: 10.0)
                }
            }

            var snap = try AXBridge.snapshot(
                bundle: bundle, pid: pid, windowId: windowId,
                depth: depth, interactiveOnly: interactiveOnly, store: store,
                wakeupSeconds: wakeup
            )
            // Cross-Space + minimized handling: ScreenCaptureKit captures
            // any windowID regardless of Mission Control Space, but a
            // minimized window draws nothing. If the target is minimized,
            // un-hide it silently (no activation) so subsequent screenshots
            // and clicks actually land.
            if wantShot, let wins = try? AXBridge.windows(of: snap.app),
               let targetWin = wins.first(where: { $0.id == snap.windowId })
            {
                if AXBridge.unminimizeIfNeeded(targetWin.element) {
                    // Re-snapshot so bounds reflect the restored window.
                    // Skip wake-up retry here — the first call already
                    // paid that cost.
                    snap = (try? AXBridge.snapshot(
                        bundle: bundle, pid: pid, windowId: windowId,
                        depth: depth, interactiveOnly: interactiveOnly, store: store,
                        wakeupSeconds: 0.0
                    )) ?? snap
                }
            }
            var out = snapToDictDiffed(snap, disableDiff: req.args.bool("disable_diff") ?? false)

            // Enumerate menu-bar keyboard shortcuts (Codex-parity):
            // the model can prefer press_key over clicking menus when a
            // shortcut exists. Cheap — bounded at 200 items.
            let shortcuts = MenuShortcuts.collect(for: snap.app)
            if !shortcuts.isEmpty {
                out["menu_shortcuts"] = shortcuts.map {
                    ["path": $0.path, "combo": $0.combo] as [String: Any?]
                }
            }
            if wantShot, let wid = snap.windowId {
                let outPath = req.args.str("screenshot_path")
                    ?? "/tmp/biny-cu-state-\(Int(Date().timeIntervalSince1970 * 1000)).jpg"
                do {
                    let shot = try runAsync {
                        try await Capture.captureWindow(windowId: wid, outputPath: outPath, maxWidth: maxW)
                    }
                    out["screenshot"] = [
                        "path": shot.path,
                        "width": shot.width,
                        "height": shot.height,
                    ] as [String: Any?]
                    // Record the window-point / image-pixel mapping so
                    // subsequent actions can accept coord_space="screenshot".
                    if let bounds = snap.windowBounds, let wid = snap.windowId {
                        mappingLock.lock()
                        lastMapping[snap.app.processIdentifier] = ScreenshotMapping(
                            windowOrigin: bounds.origin,
                            windowSize: bounds.size,
                            imageSize: CGSize(width: shot.width, height: shot.height),
                            windowId: wid
                        )
                        mappingLock.unlock()
                    }
                    // Fallback visual indexing: if the AX tree is empty /
                    // useless, run OCR and expose each text region as a
                    // `v*` ref the model can click by. Only triggered when
                    // AX yielded 0 or 1 (just the window shell) elements,
                    // to avoid double-paying cost on rich AX apps.
                    if snap.elements.count <= 1 {
                        let regions = VisualIndex.index(imagePath: shot.path, maxResults: 80)
                        if !regions.isEmpty {
                            visualLock.lock()
                            var bounds: [String: CGRect] = [:]
                            for r in regions { bounds[r.ref] = r.bounds }
                            visualRefs[snap.app.processIdentifier] = bounds
                            visualLock.unlock()
                            out["visual_refs"] = regions.map { r in
                                [
                                    "ref": r.ref,
                                    "text": r.text,
                                    "bounds": [
                                        "x": Double(r.bounds.origin.x),
                                        "y": Double(r.bounds.origin.y),
                                        "w": Double(r.bounds.size.width),
                                        "h": Double(r.bounds.size.height),
                                    ] as [String: Any?],
                                    "confidence": Double(r.confidence),
                                ] as [String: Any?]
                            }
                        }
                    }
                } catch {
                    // Screenshot failure shouldn't break the whole call —
                    // surface it alongside the tree so the agent can decide.
                    out["screenshot_error"] = String(describing: error)
                }
            }
            return out

        case "click":
            // Three modes:
            //   • by ref (existing behaviour)
            //   • by pixel (x, y) with optional pid — for apps with no usable
            //     AX tree, matches Codex's `click` coordinate form
            let button = EventDispatch.MouseButton(rawValue: req.args.str("button") ?? "left") ?? .left
            let clickCount = req.args.int("click_count") ?? 1
            let show = req.args.bool("show_cursor") ?? true
            let strategy = AXBridge.ClickStrategy(rawValue: req.args.str("strategy") ?? "auto") ?? .auto
            let settleMs = req.args.int("settle_ms") ?? 600
            if req.args.double("x") != nil {
                guard let pid = resolveActionPid(req) else {
                    throw CUError.invalidArg("click by pixel requires either `pid` or `bundle` of a running app — without a target we'd have to post globally and move the real cursor.")
                }
                guard let p = resolvePoint(req, pid: pid) else {
                    throw CUError.invalidArg("click --pixel requires both x and y")
                }
                let settleTok = settlePrelude(pid: pid)
                try AXBridge.clickAtPoint(
                    at: p, pid: pid,
                    button: button, clickCount: clickCount, showCursor: show
                )
                settlePostlude(settleTok, budgetMs: settleMs)
                return [
                    "clicked_at": ["x": p.x, "y": p.y],
                    "button": button.rawValue,
                    "clicks": clickCount,
                    "coord_space": req.args.str("coord_space") ?? "screenshot",
                ]
            }
            let ref = try requireStr(req, "ref")
            // Visual refs (v*) resolve to screenshot-pixel bounds from the
            // last get_app_state. Route through clickAtPoint so the focus
            // stealth + coord translation apply consistently.
            if ref.hasPrefix("v") {
                guard let p = resolveActionPid(req) else {
                    throw CUError.invalidArg("visual refs (v*) require `pid` or `bundle`")
                }
                visualLock.lock()
                let bounds = visualRefs[p]?[ref]
                visualLock.unlock()
                guard let b = bounds else {
                    throw CUError.elementNotFound(ref)
                }
                guard let translated = translateScreenshotCoord(pid: p, x: Double(b.midX), y: Double(b.midY)) else {
                    throw CUError.internalError("no screenshot mapping for pid \(p); run get_app_state first")
                }
                let settleTok = settlePrelude(pid: p)
                try AXBridge.clickAtPoint(
                    at: CGPoint(x: translated.0, y: translated.1), pid: p,
                    button: button, clickCount: clickCount, showCursor: show
                )
                settlePostlude(settleTok, budgetMs: settleMs)
                return [
                    "clicked": ref,
                    "clicked_at": ["x": translated.0, "y": translated.1],
                    "button": button.rawValue,
                    "clicks": clickCount,
                ]
            }
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.click(
                ref: ref, store: store, strategy: strategy,
                button: button, clickCount: clickCount, showCursor: show
            )
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["clicked": ref, "strategy": strategy.rawValue,
                    "button": button.rawValue, "clicks": clickCount]

        case "type":
            // Legacy "type into a ref" — kept for backward compat.
            let ref = try requireStr(req, "ref")
            let text = try requireStr(req, "text")
            let replace = req.args.bool("replace") ?? true
            let show = req.args.bool("show_cursor") ?? true
            let settleMs = req.args.int("settle_ms") ?? 600
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.type(ref: ref, text: text, replace: replace, store: store, showCursor: show)
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["typed": ref, "length": text.count]

        case "type_text":
            // Codex-compatible: keyboard text entry without targeting a ref.
            // The text goes to whatever has keyboard focus in the target app
            // (caller is responsible for focusing first via click or AX).
            let text = try requireStr(req, "text")
            let inputMethod = (req.args.str("input_method") ?? "auto").lowercased()
            guard ["auto", "physical", "keyboard", "unicode", "cg_event", "ax"].contains(inputMethod) else {
                throw CUError.invalidArg("input_method must be auto|physical|unicode|ax")
            }
            let settleMs = req.args.int("settle_ms") ?? 600
            let show = req.args.bool("show_cursor") ?? true

            if let ref = req.args.str("ref"), inputMethod == "auto" || inputMethod == "ax" {
                let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
                try AXBridge.type(ref: ref, text: text, replace: false, store: store, showCursor: show)
                settlePostlude(settleTok, budgetMs: settleMs)
                return ["typed": true, "length": text.count, "method": "ax_ref"]
            }

            guard let pid = resolveActionPid(req) else {
                throw CUError.invalidArg("type_text requires `pid`, `bundle`, or `ref`.")
            }

            let settleTok = settlePrelude(pid: pid)
            if inputMethod == "ax" {
                throw CUError.invalidArg("input_method=ax requires `ref`.")
            }

            // Key events posted to a process with no key window are DISCARDED
            // silently, so "no exception" proves nothing. Snapshot what has
            // focus, type, then check whether the text actually landed —
            // reporting typed:true for keystrokes that reached nobody is the
            // bug this guards (and AX `focused` cannot be used as the check: it
            // stays true precisely when the app is inactive).
            let verifyBaseline = TypeVerification.baseline(pid: pid)

            let method: String
            if ["unicode", "cg_event"].contains(inputMethod) {
                try EventDispatch.typeUnicodeText(text, pid: pid)
                method = "unicode_events"
            } else if ["physical", "keyboard"].contains(inputMethod) {
                try EventDispatch.typePhysicalText(text, pid: pid)
                method = "physical_key_events"
            } else {
                try EventDispatch.typeText(text, pid: pid)
                method = "auto_key_events"
            }
            settlePostlude(settleTok, budgetMs: settleMs)

            switch TypeVerification.check(baseline: verifyBaseline, typed: text, pid: pid) {
            case .landed:
                return ["typed": true, "length": text.count, "method": method, "verified": true]
            case .failed:
                throw CUError.internalError(
                    "type_text delivered no text: the target app has no key window, so the keystrokes were discarded "
                        + "(its AX element still reports focused=true — that only means it is the app's first responder). "
                        + "Use set_value with the element's ref to write the field directly. Do NOT bring the app "
                        + "forward to make typing land — Biny never takes the user's foreground."
                )
            case .unverifiable(let reason):
                // Do NOT claim success we cannot see: say it was sent and why we
                // could not confirm, so a caller that cares can re-read state.
                return [
                    "typed": true,
                    "length": text.count,
                    "method": method,
                    "verified": false,
                    "verification_note": "sent, but could not confirm it landed — \(reason)",
                ]
            }

        case "press":
            // Legacy ref-scoped AX "press Enter/Escape/Increment" — unchanged.
            let ref = try requireStr(req, "ref")
            let key = try requireStr(req, "key")
            let show = req.args.bool("show_cursor") ?? true
            let settleMs = req.args.int("settle_ms") ?? 600
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.press(ref: ref, key: key, store: store, showCursor: show)
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["pressed": key]

        case "press_key":
            // Codex-compatible: xdotool-style combo ("cmd+s", "ctrl+shift+t",
            // "Return", "Escape"). Dispatched via CGEvent; supports any
            // modifier combination — the thing Alma's v1 explicitly didn't.
            let combo = try requireStr(req, "key")
            guard let pid = resolveActionPid(req) else {
                throw CUError.invalidArg("press_key requires `pid` or `bundle` of a running app.")
            }
            let settleMs = req.args.int("settle_ms") ?? 600
            let disabledMenu = EventDispatch.disabledMenuPath(for: combo, pid: pid)
            let settleTok = settlePrelude(pid: pid)
            let delivery = try EventDispatch.pressKey(combo, pid: pid)
            settlePostlude(settleTok, budgetMs: settleMs)
            // A chord has no readable side effect to verify, so report the
            // delivery outcome instead of a flat "pressed". A suppressed chord
            // was never posted at all: with no key window and no enabled menu
            // item claiming it, posting would only make AppKit play the system
            // alert sound on the user's speakers.
            switch delivery {
            case .keyWindow, .activeApp:
                // Posting means the key event went out, not that the app
                // acted on it. When the menu item owning this chord is greyed
                // out, say so: Save with nothing to save returns the same
                // receipt as a real save otherwise.
                if let path = disabledMenu {
                    return ["pressed": combo, "delivered": true, "menu_disabled": path]
                }
                return ["pressed": combo, "delivered": true]
            case .menuAction:
                return ["pressed": combo, "delivered": true, "via": delivery.rawValue]
            case .suppressed:
                // The owner is known and greyed out: say which, so the
                // caller learns the command is unavailable, not merely that
                // nothing was posted (Been: a background app's disabled
                // File › Save came back as "no ENABLED menu item").
                if let path = disabledMenu {
                    return [
                        "pressed": combo,
                        "delivered": false,
                        "menu_disabled": path,
                        "delivery_note": "its menu item \"\(path)\" is disabled, so the command is unavailable right now "
                            + "and nothing was posted. Act on the element directly or report this to the user; "
                            + "NEVER bring the app to the foreground to force it.",
                    ]
                }
                return [
                    "pressed": combo,
                    "delivered": false,
                    "delivery_note": "the target app is in the background and no ENABLED menu item owns this chord, "
                        + "so nothing was posted — a background app is not listening to the keyboard and macOS would "
                        + "have answered with the system alert beep. Often the command is simply unavailable right now "
                        + "(macOS greys out window-scoped commands when the app has no usable window). "
                        + "Act on the element directly (click or set_value with a ref) or report this to the user. "
                        + "NEVER bring the app to the foreground to force a keypress through — "
                        + "Biny absolutely must not steal the user's focus.",
                ]
            }

        case "perform_secondary_action":
            // Codex: right-click / AXShowMenu. Accepts either a ref or a point.
            let show = req.args.bool("show_cursor") ?? true
            let settleMs = req.args.int("settle_ms") ?? 600
            if req.args.double("x") != nil {
                guard let pid = resolveActionPid(req) else {
                    throw CUError.invalidArg("perform_secondary_action by pixel requires `pid` or `bundle`.")
                }
                guard let p = resolvePoint(req, pid: pid) else {
                    throw CUError.invalidArg("perform_secondary_action --pixel requires both x and y")
                }
                let settleTok = settlePrelude(pid: pid)
                try AXBridge.clickAtPoint(
                    at: p, pid: pid,
                    button: .right, clickCount: 1, showCursor: show
                )
                settlePostlude(settleTok, budgetMs: settleMs)
                return ["opened_menu_at": ["x": p.x, "y": p.y]]
            }
            let ref = try requireStr(req, "ref")
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.performSecondaryAction(ref: ref, store: store, showCursor: show)
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["opened_menu": ref]

        case "drag":
            let fx = try requireDouble(req, "start_x")
            let fy = try requireDouble(req, "start_y")
            let tx = try requireDouble(req, "end_x")
            let ty = try requireDouble(req, "end_y")
            guard let pid = resolveActionPid(req) else {
                throw CUError.invalidArg("drag requires `pid` or `bundle` of a running app.")
            }
            let button = EventDispatch.MouseButton(rawValue: req.args.str("button") ?? "left") ?? .left
            let show = req.args.bool("show_cursor") ?? true
            // Apply coord_space translation to BOTH endpoints consistently.
            let space = req.args.str("coord_space")
            let fromP: CGPoint = {
                if space == "screen" { return CGPoint(x: fx, y: fy) }
                if let t = translateScreenshotCoord(pid: pid, x: fx, y: fy) {
                    return CGPoint(x: t.0, y: t.1)
                }
                return CGPoint(x: fx, y: fy)
            }()
            let toP: CGPoint = {
                if space == "screen" { return CGPoint(x: tx, y: ty) }
                if let t = translateScreenshotCoord(pid: pid, x: tx, y: ty) {
                    return CGPoint(x: t.0, y: t.1)
                }
                return CGPoint(x: tx, y: ty)
            }()
            let settleMs = req.args.int("settle_ms") ?? 600
            let settleTok = settlePrelude(pid: pid)
            try AXBridge.drag(
                from: fromP, to: toP,
                pid: pid, button: button, showCursor: show
            )
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["dragged": [
                "from": ["x": fromP.x, "y": fromP.y],
                "to": ["x": toP.x, "y": toP.y],
                "button": button.rawValue,
                "coord_space": space ?? "screenshot",
            ]]

        case "set_value":
            let ref = try requireStr(req, "ref")
            guard let value = req.args.any("value") else {
                throw CUError.invalidArg("missing \"value\"")
            }
            let settleMs = req.args.int("settle_ms") ?? 600
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.setValue(ref: ref, value: value, store: store)
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["set": ref]

        case "select_text":
            // Codex parity: select a run of text (or park the cursor beside it)
            // inside an editable element without clobbering the rest of it.
            let ref = try requireStr(req, "ref")
            let text = try requireStr(req, "text")
            let selectionType = req.args.str("selection_type") ?? "text"
            let settleMs = req.args.int("settle_ms") ?? 300
            let selectPid = resolveSettlePid(req, ref: ref)
            let settleTok = settlePrelude(pid: selectPid)
            // Under the same focus guard as the click path: selecting text must
            // never pull the user's frontmost window away.
            // No resolvable pid means we cannot arm the per-pid guard; run the
            // action plainly rather than skipping it (it is AX-only and does not
            // synthesize events), but never silently pretend it was guarded.
            let selectStore = store
            let selectPrefix = req.args.str("prefix")
            let selectSuffix = req.args.str("suffix")
            let guardedSelect: () throws -> Void = {
                try AXBridge.selectText(
                    ref: ref,
                    text: text,
                    prefix: selectPrefix,
                    suffix: selectSuffix,
                    selectionType: selectionType,
                    store: selectStore
                )
            }
            if let pid = selectPid {
                try EventDispatch.preservingUserFocus(pid: pid, guardedSelect)
            } else {
                try guardedSelect()
            }
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["selected": text, "selection_type": selectionType]

        case "scroll":
            let ref = try requireStr(req, "ref")
            let dir = try requireStr(req, "direction")
            let pages = req.args.int("pages") ?? 1
            let show = req.args.bool("show_cursor") ?? true
            let settleMs = req.args.int("settle_ms") ?? 600
            let settleTok = settlePrelude(pid: resolveSettlePid(req, ref: ref))
            try AXBridge.scroll(ref: ref, direction: dir, pages: pages, store: store, showCursor: show)
            settlePostlude(settleTok, budgetMs: settleMs)
            return ["scrolled": dir, "pages": pages]

        case "lens":
            // Runtime toggles — useful for the CLI and scripted runs.
            // Optional `enabled`: master on/off for the whole lens overlay.
            // Optional `fog`: toggle the V5 radial-vignette fog backdrop.
            if let on = req.args.bool("enabled") {
                LensOverlay.shared.setEnabled(on)
            }
            if let fog = req.args.bool("fog") {
                LensOverlay.shared.setFogEnabled(fog)
            }
            return [
                "enabled": LensOverlay.shared.isEnabled,
                "fog": LensOverlay.shared.isFogEnabled,
            ]

        case "pip_open":
            // Resolve to a single CGWindowID. Three input shapes:
            //   { window_id: N }                 — explicit
            //   { pid: N, title?: "…" }          — pick window by pid (+ optional title match)
            //   { bundle: "com.…", title?: "…" } — resolve bundle → pid → window
            let explicitWid = req.args.int("window_id").map { CGWindowID($0) }
            let wantedTitle = req.args.str("title")
            let resolved: (wid: CGWindowID, pid: pid_t?, title: String) = try {
                if let wid = explicitWid {
                    // Best-effort enrichment so status reports are useful.
                    let providedPid = req.args.int("pid").map { pid_t($0) }
                    return (wid, providedPid, wantedTitle ?? "")
                }
                let bundle = req.args.str("bundle")
                let pid = req.args.int("pid").map { pid_t($0) }
                let app = try AXBridge.resolveApp(bundle: bundle, pid: pid)
                let wins = (try? AXBridge.windows(of: app)) ?? []
                guard !wins.isEmpty else {
                    throw CUError.internalError("App has no windows to mirror.")
                }
                let pick: AXBridge.WindowInfo = {
                    if let t = wantedTitle, !t.isEmpty,
                       let m = wins.first(where: { $0.title == t })
                        ?? wins.first(where: { $0.title.contains(t) })
                    {
                        return m
                    }
                    return wins.first(where: { $0.focused }) ?? wins[0]
                }()
                return (pick.id, app.processIdentifier, pick.title)
            }()
            // Optional preferred size.
            var preferred: NSSize?
            if let w = req.args.double("width"), let h = req.args.double("height"), w > 0, h > 0 {
                preferred = NSSize(width: w, height: h)
            }
            let status = try PIPManager.shared.open(
                windowId: resolved.wid, pid: resolved.pid,
                title: resolved.title.isEmpty ? nil : resolved.title,
                preferredSize: preferred
            )
            return ["opened": true, "session": status]

        case "pip_close":
            // Either { window_id: N } to close one, or { all: true } to close them all.
            if req.args.bool("all") == true {
                PIPManager.shared.closeAll()
                return ["closed": "all"]
            }
            guard let widInt = req.args.int("window_id") else {
                throw CUError.invalidArg("missing \"window_id\" (or pass \"all\": true)")
            }
            let wid = CGWindowID(widInt)
            let did = PIPManager.shared.close(windowId: wid)
            return ["closed": did, "window_id": Int(wid)]

        case "pip_status":
            return [
                "sessions": PIPManager.shared.statusList(),
                "armed": PIPMinimizeArmer.shared.statusList(),
            ]

        case "pip_arm":
            // Subsystem-3 minimise-hijack: register an AX observer on the
            // given window so that when the user clicks its minimise
            // button, Alma auto-opens a PIP mirror. Same argument shape
            // as pip_open: either { window_id, pid? } or
            // { bundle | pid, title? } to resolve.
            let explicitWid = req.args.int("window_id").map { CGWindowID($0) }
            let wantedTitle = req.args.str("title")
            let resolved: (wid: CGWindowID, pid: pid_t, title: String) = try {
                if let wid = explicitWid, let p = req.args.int("pid").map({ pid_t($0) }) {
                    return (wid, p, wantedTitle ?? "")
                }
                let bundle = req.args.str("bundle")
                let pid = req.args.int("pid").map { pid_t($0) }
                let app = try AXBridge.resolveApp(bundle: bundle, pid: pid)
                let wins = (try? AXBridge.windows(of: app)) ?? []
                guard !wins.isEmpty else {
                    throw CUError.internalError("App has no windows to arm.")
                }
                let pick: AXBridge.WindowInfo = {
                    if let t = wantedTitle, !t.isEmpty,
                       let m = wins.first(where: { $0.title == t })
                        ?? wins.first(where: { $0.title.contains(t) })
                    {
                        return m
                    }
                    return wins.first(where: { $0.focused }) ?? wins[0]
                }()
                return (pick.id, app.processIdentifier, pick.title)
            }()
            try PIPMinimizeArmer.shared.arm(
                windowId: resolved.wid, pid: resolved.pid,
                title: resolved.title.isEmpty ? nil : resolved.title
            )
            return ["armed": ["window_id": Int(resolved.wid), "pid": Int(resolved.pid), "title": resolved.title]]

        case "pip_disarm":
            if req.args.bool("all") == true {
                PIPMinimizeArmer.shared.disarmAll()
                return ["disarmed": "all"]
            }
            guard let widInt = req.args.int("window_id") else {
                throw CUError.invalidArg("missing \"window_id\" (or pass \"all\": true)")
            }
            let did = PIPMinimizeArmer.shared.disarm(windowId: CGWindowID(widInt))
            return ["disarmed": did, "window_id": widInt]

        case "mcp_start":
            // Optional `port` — when absent the OS assigns an ephemeral
            // free port. Optional `token_path` — useful for CI or when
            // the caller wants to place the token under a specific
            // sandbox-readable path. See MCPServer.swift for the v1/v2
            // auth story.
            let port = req.args.int("port").flatMap { UInt16(exactly: $0) }
            let tokenPath = req.args.str("token_path")
            return try MCPServer.shared.start(daemon: self, port: port, tokenFilePath: tokenPath)

        case "mcp_stop":
            MCPServer.shared.stop()
            return ["stopped": true]

        case "mcp_status":
            return MCPServer.shared.statusSnapshot()

        case "mcp_allow":
            // Whitelist an MCP peer by any of: team_id, bundle_id, pid.
            // Optional ttl_seconds makes the entry ephemeral (auto-drops
            // after expiry). An entry with NO fields set is rejected so
            // we never accidentally create a match-anything rule.
            let teamId = req.args.str("team_id")
            let bundleId = req.args.str("bundle_id")
            let pid = req.args.int("pid").map { pid_t($0) }
            let ttl = req.args.double("ttl_seconds")
            if teamId == nil && bundleId == nil && pid == nil {
                throw CUError.invalidArg("need at least one of team_id / bundle_id / pid")
            }
            MCPServer.shared.addWhitelist(teamId: teamId, bundleId: bundleId, pid: pid, ttlSeconds: ttl)
            return [
                "allowed": true,
                "team_id": teamId as Any?,
                "bundle_id": bundleId as Any?,
                "pid": pid.map { Int($0) } as Any?,
                "ttl_seconds": ttl as Any?,
            ] as [String: Any?]

        case "mcp_deny_all":
            // Blunt instrument: wipe the whole whitelist.
            MCPServer.shared.clearWhitelist()
            return ["cleared": true]

        case "mcp_whitelist":
            return ["entries": MCPServer.shared.whitelistList()]

        case "mcp_arm_peer":
            // Convenience shorthand for the common "let THIS specific
            // pid complete the OAuth flow" case. Equivalent to
            // `mcp_allow { pid: P, ttl_seconds: T }`.
            guard let pidInt = req.args.int("pid") else {
                throw CUError.invalidArg("missing `pid`")
            }
            let ttl = req.args.double("ttl_seconds") ?? 120
            MCPServer.shared.addWhitelist(teamId: nil, bundleId: nil, pid: pid_t(pidInt), ttlSeconds: ttl)
            return ["armed": true, "pid": pidInt, "ttl_seconds": ttl]

        case "raise":
            let bundle = req.args.str("bundle")
            let pid = req.args.int("pid").map { pid_t($0) }
            let windowId = req.args.int("window_id").map { CGWindowID($0) }
            try AXBridge.raise(bundle: bundle, pid: pid, windowId: windowId)
            return ["raised": true]

        case "shot":
            let out = try requireStr(req, "out")
            let maxW = req.args.int("max_width")
            let windowId: CGWindowID
            if let wid = req.args.int("window_id") {
                windowId = CGWindowID(wid)
            } else {
                // Derive from bundle/pid: first window of the app.
                let bundle = req.args.str("bundle")
                let pid = req.args.int("pid").map { pid_t($0) }
                let app = try AXBridge.resolveApp(bundle: bundle, pid: pid)
                guard let first = (try AXBridge.windows(of: app)).first else {
                    throw CUError.internalError("App has no windows to capture.")
                }
                windowId = first.id
            }
            let result = try runAsync { try await Capture.captureWindow(windowId: windowId, outputPath: out, maxWidth: maxW) }
            // Where the agent last acted, as 0…1 fractions of this capture, so
            // the PIP can draw the pointer inside its own panel instead of the
            // user's desktop (Codex's model — see ActionCursor).
            var reply: [String: Any] = ["path": result.path, "width": result.width, "height": result.height]
            if let rect = EventDispatch.windowBounds(cgWindowId: windowId),
               let c = ActionCursor.normalized(in: rect)
            {
                reply["cursor"] = ["x": c.x, "y": c.y]
            }
            return reply

        case "shot_display":
            // Full-display screenshot for the Activity Recorder. Capture + JPEG
            // encode run in this daemon, keeping the Electron main process free.
            let out = try requireStr(req, "out")
            let maxW = req.args.int("max_width")
            let displayId = req.args.int("display_id").map { CGDirectDisplayID($0) }
            let quality = req.args.double("quality") ?? 0.6
            // The phone's mouse mode draws its own pointer: the Mac's stays out.
            let showsCursor = req.args.bool("shows_cursor") ?? true
            // The recorder's pictures: one WindowServer copy, no SCStream.
            let oneShot = req.args.bool("one_shot") ?? false
            // Inline JPEG skips atomic temp-file write/fsync + Node readFile on live streams.
            let inline = req.args.bool("inline") ?? false
            let result = try runAsync {
                try await Capture.captureDisplay(displayID: displayId, outputPath: out, maxWidth: maxW, quality: quality, showsCursor: showsCursor, oneShot: oneShot, inline: inline)
            }
            var reply: [String: Any] = ["path": result.path, "width": result.width, "height": result.height]
            if let jpegData = result.jpegData { reply["data"] = jpegData.base64EncodedString() }
            // Said only when honoured, so the server knows this helper can
            // leave the cursor out (an older one never says).
            if let shown = result.showsCursor { reply["shows_cursor"] = shown }
            let screenRect = CGDisplayBounds(displayId ?? CGMainDisplayID())
            if let c = ActionCursor.normalized(in: screenRect) {
                reply["cursor"] = ["x": c.x, "y": c.y]
            }
            return reply

        case "remote_input":
            // Human remote control from the phone (`/ws/screen`). Posts
            // through the global HID tap and moves the real cursor on
            // purpose — see RemoteControl.swift. Not an agent action, so
            // no lens priming and no forbidden-target gate.
            let kind = try requireStr(req, "kind")
            var d = RemoteControl.display(req.args.int("display_id"))
            // One window rather than the desktop: fractions are of the
            // window, wherever it sits now.
            var target: RemoteWindows.Info?
            if let wid = req.args.int("window_id") {
                guard let w = RemoteWindows.find(CGWindowID(wid)) else {
                    throw CUError.internalError("window_closed: the window is no longer on screen")
                }
                target = w
                d = RemoteControl.Display(id: RemoteWindows.displayID(for: w.bounds), bounds: w.bounds)
            }
            switch kind {
            case "pointer":
                guard let fx = req.args.double("x"), let fy = req.args.double("y") else {
                    throw CUError.invalidArg("remote_input pointer requires x and y (0…1 fractions)")
                }
                let actionRaw = req.args.str("action") ?? "click"
                guard let action = RemoteControl.PointerAction(rawValue: actionRaw) else {
                    throw CUError.invalidArg("unknown pointer action \"\(actionRaw)\"")
                }
                let button = EventDispatch.MouseButton(rawValue: req.args.str("button") ?? "left") ?? .left
                let at = RemoteControl.point(fx: fx, fy: fy, on: d)
                if let target, action != .move, action != .up { RemoteWindows.ensureFront(target, at: at) }
                try RemoteControl.pointer(action, at: at, button: button, fresh: req.args.bool("fresh") ?? false)
            case "scroll":
                guard let fx = req.args.double("x"), let fy = req.args.double("y") else {
                    throw CUError.invalidArg("remote_input scroll requires x and y (0…1 fractions)")
                }
                // A window's capture shows it whole even where another
                // window covers it, and a wheel event goes to whatever is
                // on top at the point: bring it forward first, as a press
                // does, or the phone scrolls the window over it (Discord:
                // Been, System Settings picked from the Dock).
                let at = RemoteControl.point(fx: fx, fy: fy, on: d)
                if let target { RemoteWindows.ensureFront(target, at: at) }
                try RemoteControl.scroll(at: at, dx: req.args.double("dx") ?? 0, dy: req.args.double("dy") ?? 0)
            case "scroll_to":
                // The phone's mirrored scrollbar (RemoteScroll.swift): the
                // scroll area at the point goes to `value` (0…1).
                guard let fx = req.args.double("x"), let fy = req.args.double("y"), let value = req.args.double("value") else {
                    throw CUError.invalidArg("remote_input scroll_to requires x, y and value")
                }
                let at = RemoteControl.point(fx: fx, fy: fy, on: d)
                if let target { RemoteWindows.ensureFront(target, at: at) }
                let after = try RemoteScroll.scroll(at: at, to: value)
                return ["ok": true, "display": ["id": Int(d.id), "width": Int(d.bounds.width), "height": Int(d.bounds.height)],
                        "scroll": RemoteScroll.json(after)] as [String: Any?]
            case "key", "text":
                // A password prompt (an authorization dialog, a sheet's
                // secure field) or the lock screen has the keyboard: keys
                // go there, rather than the target window being brought
                // back in front of the prompt that asked for them.
                if let target, !RemoteControl.passwordEntry { RemoteWindows.ensureFrontmostApp(target) }
                if kind == "key", let phase = req.args.str("phase") {
                    // A held key's halves: the window was brought forward
                    // on the way down; the way up goes wherever it is.
                    try RemoteControl.keyPhase(try requireStr(req, "key"), down: phase == "down")
                } else if kind == "key" {
                    try RemoteControl.key(try requireStr(req, "key"))
                } else {
                    try RemoteControl.text(try requireStr(req, "text"))
                }
            default:
                throw CUError.invalidArg("unknown remote_input kind \"\(kind)\"")
            }
            return ["ok": true, "display": ["id": Int(d.id), "width": Int(d.bounds.width), "height": Int(d.bounds.height)]]

        case "remote_scroll_info":
            // The scrollbar under the phone's pointer, for the phone's own to
            // mirror (RemoteScroll.swift). `scroll` is absent where there is
            // none to be found.
            guard let fx = req.args.double("x"), let fy = req.args.double("y") else {
                throw CUError.invalidArg("remote_scroll_info requires x and y (0…1 fractions)")
            }
            var d = RemoteControl.display(req.args.int("display_id"))
            if let wid = req.args.int("window_id") {
                guard let w = RemoteWindows.find(CGWindowID(wid)) else {
                    throw CUError.internalError("window_closed: the window is no longer on screen")
                }
                d = RemoteControl.Display(id: RemoteWindows.displayID(for: w.bounds), bounds: w.bounds)
                // Covered there: the scrollbar under the point is another
                // window's, not one to mirror. The phone's strip scrolls
                // as a trackpad's edge until a scroll brings it forward.
                let at = RemoteControl.point(fx: fx, fy: fy, on: d)
                guard WindowList.isWindowVisibleAtPoint(windowId: w.id, point: at) else { return [:] as [String: Any] }
                return ["scroll": RemoteScroll.json(RemoteScroll.info(at: at))] as [String: Any?]
            }
            return ["scroll": RemoteScroll.json(RemoteScroll.info(at: RemoteControl.point(fx: fx, fy: fy, on: d)))] as [String: Any?]

        case "remote_cursor":
            // The phone draws the pointer itself (mouse mode): hide the
            // Mac's, renewed every few seconds or it comes back on its own.
            RemoteSession.setCursorHidden(req.args.bool("hidden") ?? false)
            return ["ok": true]

        case "remote_cursor_shape":
            // What the Mac's cursor looks like now, for the pointer the
            // phone draws itself (mouse mode).
            guard let shape = RemoteSession.cursorShape(known: req.args.str("known")) else {
                return ["ok": false]
            }
            var out: [String: Any] = [
                "ok": true, "id": shape.id, "width": shape.width, "height": shape.height,
                "hot_x": shape.hotX, "hot_y": shape.hotY, "scale": shape.scale,
            ]
            if let png = shape.png { out["png"] = png.base64EncodedString() }
            return out

        case "remote_dock":
            // The phone's own display (Fit to phone): the Dock comes onto
            // it, as it does when a person pushes the pointer against
            // that display's edge. It stays on the Mac's main display
            // otherwise, and the phone showed a desktop with no Dock
            // (Discord: EC).
            guard let id = req.args.int("display_id") else {
                throw CUError.invalidArg("remote_dock requires display_id")
            }
            let moved = try RemoteControl.dock(to: RemoteControl.display(id))
            return ["ok": true, "moved": moved]

        case "remote_focus":
            // Whether the keyboard focus takes text: the phone raises or
            // lowers its keyboard by it.
            let f = RemoteSession.focus()
            return ["editable": f.editable, "secure": f.secure]

        case "screen_windows":
            // The phone's window picker: every ordinary on-screen window,
            // front to back, with its app's icon and a small snapshot.
            let wantIcons = req.args.bool("icons") ?? true
            let thumbWidth = req.args.int("thumb_width") ?? 0
            var icons: [pid_t: String] = [:]
            let front = frontProcessPid() ?? NSWorkspace.shared.frontmostApplication?.processIdentifier
            var seenFront = false
            let wins = Array(RemoteWindows.list().prefix(40))
            // Capture thumbnails concurrently (bounded to 6 workers) so a 20–40
            // window desktop picker loads ~5x faster without stalling WindowServer.
            var thumbs = [(data: String, width: Int, height: Int)?](repeating: nil, count: wins.count)
            if thumbWidth > 0 && !wins.isEmpty {
                let lock = NSLock()
                let sem = DispatchSemaphore(value: 6)
                let group = DispatchGroup()
                let q = DispatchQueue.global(qos: .userInitiated)
                for (idx, w) in wins.enumerated() {
                    sem.wait()
                    group.enter()
                    q.async {
                        let t = RemoteWindows.thumbnail(w.id, maxWidth: thumbWidth)
                        if let t {
                            lock.lock()
                            thumbs[idx] = t
                            lock.unlock()
                        }
                        sem.signal()
                        group.leave()
                    }
                }
                group.wait()
            }
            let list: [[String: Any?]] = wins.enumerated().map { idx, w in
                var row: [String: Any?] = [
                    "id": Int(w.id), "pid": Int(w.pid), "app": w.app, "bundleId": w.bundleId, "title": w.title,
                    "x": w.bounds.minX, "y": w.bounds.minY, "width": w.bounds.width, "height": w.bounds.height,
                    "displayId": Int(RemoteWindows.displayID(for: w.bounds)),
                ]
                if w.pid == front, !seenFront { row["focused"] = true; seenFront = true }
                if wantIcons {
                    if icons[w.pid] == nil { icons[w.pid] = RemoteWindows.iconPNG(pid: w.pid) ?? "" }
                    if let icon = icons[w.pid], !icon.isEmpty { row["icon"] = icon }
                }
                if let t = thumbs[idx] {
                    row["thumb"] = t.data
                    row["thumbWidth"] = t.width
                    row["thumbHeight"] = t.height
                }
                return row
            }
            return ["windows": list]

        case "shot_window":
            // One window for the phone's remote control (screen-live.ts).
            let out = try requireStr(req, "out")
            let wid = CGWindowID(try requireInt(req, "window_id"))
            guard let w = RemoteWindows.find(wid) else {
                throw CUError.internalError("window_closed: the window is no longer on screen")
            }
            let inline = req.args.bool("inline") ?? false
            let r = try RemoteWindows.capture(wid, outputPath: out, maxWidth: req.args.int("max_width"), quality: req.args.double("quality") ?? 0.6, inline: inline)
            var outMap: [String: Any] = [
                "path": r.path, "width": r.width, "height": r.height,
                "window": ["x": w.bounds.minX, "y": w.bounds.minY, "width": w.bounds.width, "height": w.bounds.height,
                           "app": w.app, "title": w.title, "bundleId": w.bundleId as Any?,
                           "displayId": Int(RemoteWindows.displayID(for: w.bounds))] as [String: Any?],
            ]
            if let jpegData = r.jpegData { outMap["data"] = jpegData.base64EncodedString() }
            return outMap

        case "focus_window":
            let wid = CGWindowID(try requireInt(req, "window_id"))
            guard let w = RemoteWindows.find(wid, includeOffscreen: true) else {
                throw CUError.internalError("window_closed: the window is no longer on screen")
            }
            RemoteWindows.bringForward(w)
            return ["ok": true]

        case "close_window":
            let wid = CGWindowID(try requireInt(req, "window_id"))
            guard let w = RemoteWindows.find(wid) else {
                throw CUError.internalError("window_closed: the window is no longer on screen")
            }
            try RemoteWindows.close(w)
            return ["ok": true]

        case "fit_window":
            // The window shown alone at the phone's shape; `before` is where
            // it was, for `place_window` to put it back.
            let wid = CGWindowID(try requireInt(req, "window_id"))
            guard let w = RemoteWindows.find(wid) else {
                throw CUError.internalError("window_closed: the window is no longer on screen")
            }
            let want = CGSize(width: req.args.double("width") ?? 0, height: req.args.double("height") ?? 0)
            guard want.width >= 100, want.height >= 100 else { throw CUError.internalError("fit_window: no size") }
            let now = try RemoteWindows.fit(w, to: want)
            func dict(_ r: CGRect) -> [String: Any] { ["x": r.minX, "y": r.minY, "width": r.width, "height": r.height] }
            return ["before": dict(w.bounds), "frame": dict(now)]

        case "place_window":
            // Back where `fit_window` found it, if nobody at the Mac moved it since.
            let wid = CGWindowID(try requireInt(req, "window_id"))
            guard let w = RemoteWindows.find(wid) else { return ["placed": false] }
            // Flat numbers: frame_x/_y/_width/_height, the same for expect_.
            func rect(_ key: String) -> CGRect? {
                guard let x = req.args.double("\(key)_x"), let y = req.args.double("\(key)_y"),
                      let width = req.args.double("\(key)_width"), let height = req.args.double("\(key)_height")
                else { return nil }
                return CGRect(x: x, y: y, width: width, height: height)
            }
            guard let to = rect("frame") else { throw CUError.internalError("place_window: no frame") }
            let now = try RemoteWindows.place(w, at: to, expect: rect("expect"))
            return ["placed": now != nil]

        case "display_modes":
            // The remote screen's viewer asks what the shown display can be set to.
            return try DisplayModes.list(displayID: req.args.int("display_id"))

        case "set_display_mode":
            return try DisplayModes.set(
                displayID: req.args.int("display_id"),
                width: try requireInt(req, "width"), height: try requireInt(req, "height"),
                hidpi: req.args.bool("hidpi")
            )

        case "session_state":
            // `wake` lights a sleeping display first, so a phone that just
            // opened the screen sees the lock screen rather than black.
            if req.args.bool("wake") == true { LockScreen.wake() }
            return ["locked": LockScreen.isLocked]

        case "lock_screen":
            try LockScreen.lock()
            return ["ok": true]

        case "unlock_screen":
            // Remote control from the phone: the password arrives over the
            // E2E-encrypted relay, goes into loginwindow once and is never
            // kept or logged.
            let password = try requireStr(req, "password")
            let outcome = try LockScreen.unlock(password: password)
            return ["ok": outcome != .stillLocked, "outcome": outcome.rawValue, "locked": LockScreen.isLocked]

        case "stealth_stats":
            // Forensic counters from VictimObserver. Callers can use
            // this to verify a protected click caused zero observable
            // intrusions, and to watch for tap-disable recoveries which
            // indicate the callback was too slow (usually "main thread
            // blocked during click window").
            let reset = req.args.bool("reset") ?? false
            let s = VictimObserver.stats()
            if reset { VictimObserver.resetStats() }
            return ["stats": s, "reset": reset]

        case "turn_ended":
            // Called by the agent loop at the end of every turn. Mirrors
            // Codex's `ComputerUseIPCCodexTurnEndedRequest` — all
            // focus-suppression state that was set up for the turn's
            // actions is released HERE, not 5s-after-each-action. This
            // is the ONLY safe scope: if the agent hangs or crashes
            // mid-turn, the process-level watchdog / user cancellation
            // sends a `turn_ended` and the user's focus stops being
            // pinned.
            let released = FocusStealPreventer.releaseAll()
            return [
                "turn_ended": true,
                "released_disallowed": released.disallowedCount,
                "released_only_allow": released.hadOnlyAllow,
            ]

        case "shutdown":
            DispatchQueue.main.async { self.shutdown() }
            return ["shutting_down": true]

        // -- Appshots ---------------------------------------------------------
        // Codex-style "press double-modifier to grab the frontmost window
        // as a chat attachment". Three commands:
        //   appshot_monitor_start { hotkey: "DoubleCommand"|"DoubleOption"|"DoubleShift"|"BothCommand"|"BothOption"|"BothShift"|null }
        //     Long-lived: subscribes this connection to `appshot.monitor`
        //     events. Re-call to switch hotkey; pass null to disable.
        //   appshot_monitor_stop
        //     Unsubscribe + stop the CGEventTap if no one else is listening.
        //   appshot_frontmost
        //     One-shot: { bundleIdentifier, name, pid, windowId, windowTitle,
        //                  windowFrame, iconDataURL, scaleFactor }
        //   appshot_capture { bundle?, pid?, window_id?, out_dir, max_width? }
        //     Window screenshot + AX-text outline. Result has imagePath, axText, app.
        case "appshot_monitor_start":
            let hkRaw = req.args.str("hotkey")
            let hk: BareModifierMonitor.Hotkey? = {
                guard let s = hkRaw, !s.isEmpty else { return nil }
                return BareModifierMonitor.Hotkey(rawValue: s)
            }()
            if let raw = hkRaw, !raw.isEmpty, hk == nil {
                throw CUError.invalidArg("Unknown hotkey: \(raw). Valid: DoubleCommand, DoubleOption, DoubleShift, BothCommand, BothOption, BothShift")
            }

            if let ctx = ctx {
                // (Re-)subscribe this connection. Single sink per topic per
                // connection; switching hotkey reuses them. Two topics:
                //   appshot.monitor — `ready` / `down` / `error` events
                //                     from the hotkey watcher
                //   appshot.update  — async per-capture updates (e.g. axText
                //                     when the AX snapshot completes, which
                //                     can lag the screenshot by 100ms-1s).
                if !ctx.subscriptions.contains(where: { $0.0 == "appshot.monitor" }) {
                    let token = AppshotEvents.shared.subscribe(topic: "appshot.monitor") { [weak ctx] line in
                        ctx?.send(line: line)
                    }
                    ctx.subscriptions.append(("appshot.monitor", token))
                }
                if !ctx.subscriptions.contains(where: { $0.0 == "appshot.update" }) {
                    let token = AppshotEvents.shared.subscribe(topic: "appshot.update") { [weak ctx] line in
                        ctx?.send(line: line)
                    }
                    ctx.subscriptions.append(("appshot.update", token))
                }
            }
            let result = BareModifierMonitor.shared.start(hotkey: hk)
            return [
                "started": result.started,
                "hotkey": hk?.rawValue as Any?,
                "supported": BareModifierMonitor.shared.isSupported(),
                "error": result.error as Any?,
            ]

        case "appshot_monitor_stop":
            if let ctx = ctx {
                let tokens = ctx.subscriptions.filter { $0.0 == "appshot.monitor" }
                AppshotEvents.shared.unsubscribeAll(tokens: tokens)
                ctx.subscriptions.removeAll { $0.0 == "appshot.monitor" }
            }
            // Only fully stop the tap if no one else is subscribed.
            if AppshotEvents.shared.subscriberCount(topic: "appshot.monitor") == 0 {
                BareModifierMonitor.shared.stop()
            }
            return ["stopped": true]

        case "appshot_frontmost":
            let excl = req.args.str("exclude_bundle_id")
            guard let win = Appshot.frontmostWindow(excludeBundleId: excl) else {
                return ["found": false] as [String: Any?]
            }
            var out: [String: Any?] = ["found": true]
            for (k, v) in win.toDict() { out[k] = v }
            return out

        case "appshot_capture":
            let bundle = req.args.str("bundle")
            let pid = req.args.int("pid").map { pid_t($0) }
            let wid = req.args.int("window_id").map { CGWindowID($0) }
            let outDir = req.args.str("out_dir")
                ?? NSTemporaryDirectory().appending("biny-appshots")
            let maxW = req.args.int("max_width")
            // SCK + AX both want main-thread-adjacent work; dispatch sync.
            let result = try runAsync {
                try await Appshot.capture(
                    bundle: bundle, pid: pid, windowId: wid,
                    outDir: outDir, store: self.store, maxWidth: maxW
                )
            }
            return result.toDict()

        default:
            throw CUError.invalidArg("unknown cmd: \(req.cmd)")
        }
    }

    /// Wait for the target app's UI to stabilise after launch. Two-phase:
    ///   Phase A — wait for any usable window (AX or CGWindowList), up to 3s.
    ///   Phase B — wait for the AX element count OR screenshot pixel hash
    ///             to be equal across two consecutive samples, up to the
    ///             remaining budget. Samples every 350ms.
    /// Returns immediately when both phases pass or the timeout elapses.
    private func waitUntilReady(app: NSRunningApplication, timeout: TimeInterval) {
        let start = Date()
        let pid = app.processIdentifier

        // Phase A: any window
        while Date().timeIntervalSince(start) < min(3.0, timeout) {
            if let wins = try? AXBridge.windows(of: app), !wins.isEmpty { break }
            if WindowList.topWindow(for: pid) != nil { break }
            Thread.sleep(forTimeInterval: 0.15)
        }

        // Phase B: content stable (two consecutive equal signatures)
        var lastSig: UInt64 = 0
        var matchCount = 0
        while Date().timeIntervalSince(start) < timeout {
            let sig = signature(for: app)
            if sig != 0, sig == lastSig {
                matchCount += 1
                if matchCount >= 1 {
                    // Two consecutive equal → stable enough.
                    return
                }
            } else {
                matchCount = 0
            }
            lastSig = sig
            Thread.sleep(forTimeInterval: 0.35)
        }
    }

    /// Cheap scalar signature of the app's current UI state: combines AX
    /// element count with a quick CGImage pixel digest. Identical values
    /// across samples mean "content is no longer changing".
    private func signature(for app: NSRunningApplication) -> UInt64 {
        var elementCount: UInt64 = 0
        if let wins = try? AXBridge.windows(of: app), let first = wins.first {
            elementCount = UInt64(axSubtreeCount(first.element, cap: 200))
        }
        var pixelHash: UInt64 = 0
        if let wid = WindowList.topWindow(for: app.processIdentifier)?.id {
            pixelHash = UInt64(cheapWindowPixelHash(windowId: wid))
        }
        return (elementCount << 32) ^ pixelHash
    }

    /// Walk `el` and return a count of its descendants, bounded by `cap`
    /// so a deep tree doesn't cost more than a few ms per sample.
    private func axSubtreeCount(_ el: AXUIElement, cap: Int) -> Int {
        var stack: [AXUIElement] = [el]
        var count = 0
        while let next = stack.popLast() {
            count += 1
            if count >= cap { break }
            var raw: CFTypeRef?
            let err = AXUIElementCopyAttributeValue(next, kAXChildrenAttribute as CFString, &raw)
            if err == .success, let kids = raw as? [AXUIElement] {
                stack.append(contentsOf: kids)
            }
        }
        return count
    }

    /// A very cheap pixel hash of the given window — sample ~64 pixels
    /// across the captured CGImage. Good enough to spot "still loading"
    /// shimmer vs "content painted".
    private func cheapWindowPixelHash(windowId: CGWindowID) -> UInt32 {
        let opts: CGWindowListOption = [.optionIncludingWindow]
        guard let img = CGWindowListCreateImage(
            .null, opts, windowId,
            [.boundsIgnoreFraming, .nominalResolution]
        ) else { return 0 }
        guard let data = img.dataProvider?.data as Data? else { return 0 }
        var h: UInt32 = 0xDEAD_BEEF
        let count = data.count
        let step = max(1, count / 64)
        data.withUnsafeBytes { buf in
            var i = 0
            while i < count {
                h = (h &* 16777619) ^ UInt32(buf[i])
                i += step
            }
        }
        return h
    }

    // MARK: - Post-action settle
    //
    // The MCP wrapper's `respond(summary, target)` takes a post-action
    // screenshot by calling get_app_state again. That call races the
    // target's own redraw — AXPerformAction / CGEventPostToPid return
    // as soon as the target's runloop has *accepted* the event, but
    // the visible effect (button depressed, menu opened, text echoed)
    // lands one vsync or more later. Without any settle, ~60% of post-
    // action screenshots capture the pre-click frame.
    //
    // Pattern: snap a cheap pixel hash of the target window BEFORE the
    // action; after the action returns, poll the same hash every 40ms
    // until it differs (content visibly changed), or a budget expires.
    // Best-effort — if we can't resolve a window id for the target pid,
    // or the hash fails, we skip the wait entirely.

    /// Opaque handle paired between `settlePrelude` and `settlePostlude`.
    /// Empty (`windowId == nil`) when the pid couldn't be resolved to a
    /// CGWindow, in which case the postlude is a no-op.
    fileprivate struct SettleToken {
        let windowId: CGWindowID?
        let baselineHash: UInt32
    }

    /// Capture a pre-action baseline of the target window's content
    /// hash. Call BEFORE running the mutating action; pair with
    /// `settlePostlude` after.
    fileprivate func settlePrelude(pid: pid_t?) -> SettleToken {
        guard let p = pid else { return SettleToken(windowId: nil, baselineHash: 0) }
        let wid: CGWindowID? = {
            mappingLock.lock(); defer { mappingLock.unlock() }
            return lastMapping[p]?.windowId ?? WindowList.topWindow(for: p)?.id
        }()
        guard let w = wid else { return SettleToken(windowId: nil, baselineHash: 0) }
        return SettleToken(windowId: w, baselineHash: cheapWindowPixelHash(windowId: w))
    }

    /// Block until the target window's content has visibly changed
    /// versus the prelude baseline, or `budgetMs` elapses. No-op when
    /// the token is empty (prelude couldn't resolve a window).
    fileprivate func settlePostlude(_ token: SettleToken, budgetMs: Int = 600) {
        guard let w = token.windowId, token.baselineHash != 0, budgetMs > 0 else { return }
        let deadline = Date().addingTimeInterval(Double(budgetMs) / 1000.0)
        while Date() < deadline {
            let cur = cheapWindowPixelHash(windowId: w)
            if cur != 0 && cur != token.baselineHash { return }
            Thread.sleep(forTimeInterval: 0.04)
        }
    }

    /// Like `resolveActionPid` but falls back to looking up the pid
    /// recorded for a ref in the ElementStore. Used only for the settle
    /// path so ref-only calls (no explicit pid/bundle) still settle.
    fileprivate func resolveSettlePid(_ req: Request, ref: String? = nil) -> pid_t? {
        if let p = resolveActionPid(req) { return p }
        guard let r = ref else { return nil }
        return store.resolve(r)?.pid
    }

    /// Resolve the target pid from either `pid` or `bundle` in the
    /// request args. Action handlers should call this instead of
    /// reading `pid` directly — it lets the model pass EITHER:
    ///   • `pid: <int>` — explicit
    ///   • `bundle: <string>` — we look up the running app's pid; if
    ///     the app isn't running, we launch it in the background so
    ///     the caller doesn't have to orchestrate get_app_state + click
    ///     separately.
    /// Auto-launch path is WRAPPED IN A FRONTMOST-PRESERVE WATCHER so
    /// that if the launching CEF/Cocoa app calls
    /// `[NSApp activateIgnoringOtherApps:]` in its own startup code
    /// (very common), the activation notification is caught and the
    /// user's real frontmost is snapped back immediately — no visible
    /// flicker during cold-launch.
    private func resolveActionPid(_ req: Request) -> pid_t? {
        if let p = req.args.int("pid").map({ pid_t($0) }), p > 0 { return p }
        guard let bundle = req.args.str("bundle") else { return nil }
        if let app = try? AXBridge.resolveApp(bundle: bundle, pid: nil) {
            return app.processIdentifier
        }
        return launchWithFrontmostPreserved(bundle: bundle)?.processIdentifier
    }

    /// Launch a bundle in the background while a PreserveFrontmostWatcher
    /// is active. The watcher catches any app that tries to become
    /// frontmost during the launch (including the new app itself on its
    /// first NSApp.finishLaunching) and re-asserts the user's original
    /// frontmost via SetFrontProcessWithOptions. All in the same main-
    /// loop cycle, so Dock / menu bar / window chrome don't have time to
    /// redraw.
    fileprivate func launchWithFrontmostPreserved(bundle: String) -> NSRunningApplication? {
        // Capture the user's original frontmost app BEFORE we do anything.
        // We'll lock the tap to allow ONLY this pid's activations during
        // the launch window — everyone else is silenced. This is critical
        // because NSWorkspace.openApplication's completion fires AFTER
        // the new app's applicationDidFinishLaunching, so a reactive
        // pid-blacklist-after-launch is always too late to catch the
        // very first kCPSNotifyNewFront.
        let originalFrontPid: pid_t = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0

        // Install the CPS-notification tap + reactive snap-back watcher
        // BEFORE doing anything. The tap drops activation notifications
        // targeting anyone other than originalFrontPid; the watcher is
        // a belt-and-braces snap-back for activations that bypass the
        // tap (Electron's AppKit-layer self-activation sometimes does).
        let preventer = FocusStealPreventer()
        preventer.begin()
        var watcher: PreserveFrontmostWatcher?
        if originalFrontPid > 0 {
            FocusStealPreventer.setOnlyAllow(originalFrontPid)
            watcher = PreserveFrontmostWatcher(preservePid: originalFrontPid)
            watcher?.begin()
        }

        let app = try? runAsync({ try await AXBridge.launchApp(bundle: bundle, activates: false) })

        // Also mark the new pid as permanently disallowed for a short
        // window so trailing delayed self-activations (e.g. from async
        // startup work) are caught even after we release the only-allow
        // lock.
        let newPid: pid_t? = app?.processIdentifier
        if let p = newPid {
            FocusStealPreventer.addDisallowed(p)
        }

        // Give the app ~800ms to run its finishLaunching (where it typically
        // calls activateIgnoringOtherApps:). Any activation events it
        // triggers are swallowed by the tap + watcher.
        Thread.sleep(forTimeInterval: 0.8)

        // Hold guards for 8s post-launch — Electron's late self-activation
        // window (renderer → main IPC → activateIgnoringOtherApps) can
        // easily span several seconds. After that we tear everything down.
        let w = watcher
        DispatchQueue.main.asyncAfter(deadline: .now() + 8.0) {
            FocusStealPreventer.setOnlyAllow(nil)
            if let p = newPid {
                FocusStealPreventer.removeDisallowed(p)
            }
            preventer.end()
            w?.end()
        }

        return app
    }

    /// Before dispatching an action that targets `pid`, prime the lens
    /// overlay with the target's window id so it can order itself above
    /// that specific window (Codex V2 `.aboveTarget` mode). When the
    /// target moves to another Space / gets lowered, the lens goes with
    /// it — staying visually bound to the thing Alma is acting on,
    /// rather than floating on top of everything.
    ///
    /// No-op if we don't have a screenshot mapping yet (e.g. pure coord
    /// click without a prior get_app_state) — the lens falls back to
    /// plain overlay-level.
    private func primeLensTargetWindow(pid: pid_t?) {
        guard let p = pid else {
            LensOverlay.shared.setTargetWindow(id: nil)
            return
        }
        mappingLock.lock()
        let wid = lastMapping[p]?.windowId
        mappingLock.unlock()
        LensOverlay.shared.setTargetWindow(id: wid)
    }

    /// Translate a screenshot-pixel coordinate into a screen-point
    /// coordinate using the last recorded screenshot mapping for `pid`.
    /// Returns nil when no mapping is known.
    private func translateScreenshotCoord(pid: pid_t, x: Double, y: Double) -> (Double, Double)? {
        mappingLock.lock(); defer { mappingLock.unlock() }
        guard let m = lastMapping[pid] else { return nil }
        let sx = m.windowOrigin.x + CGFloat(x) * (m.windowSize.width / m.imageSize.width)
        let sy = m.windowOrigin.y + CGFloat(y) * (m.windowSize.height / m.imageSize.height)
        return (Double(sx), Double(sy))
    }

    /// Resolve `x`/`y` from a request, honouring `coord_space`:
    ///   "screenshot" (default when last mapping exists) — input is in
    ///     screenshot pixels; we map to screen points.
    ///   "screen" — input is already in screen points.
    private func resolvePoint(_ req: Request, pid: pid_t?) -> CGPoint? {
        guard let x = req.args.double("x"), let y = req.args.double("y") else { return nil }
        let space = req.args.str("coord_space")
        let resolved: (Double, Double)
        if space == "screen" {
            resolved = (x, y)
        } else if let p = pid, let translated = translateScreenshotCoord(pid: p, x: x, y: y) {
            resolved = translated
        } else {
            // No mapping available and no explicit "screen" hint — assume
            // screen points to match legacy behaviour.
            resolved = (x, y)
        }
        return CGPoint(x: resolved.0, y: resolved.1)
    }

    private func snapToDict(_ snap: AXBridge.SnapshotResult) -> [String: Any?] {
        return [
            "snapshot_id": snap.snapshotId,
            // AX tree status — agents should branch on this:
            //   "populated"          → use AX refs (e*) for clicking, Layer 2, no flicker.
            //   "woke_up"            → ditto; just shows it took a moment.
            //   "empty_after_wakeup" → AX tree really is empty (e.g. 网易云音乐);
            //                          use v* OCR refs or intent command.
            //   "no_wakeup_budget"   → caller didn't ask us to wait; retry with
            //                          wakeup_seconds>0 if AX matters.
            //   "other_space"        → the window is on another Space (native
            //                          full screen) and macOS gives no AX tree
            //                          there; the window still exists.
            "ax_status": snap.axStatus,
            "wakeup_attempts": snap.wakeupAttempts,
            "wakeup_duration_ms": snap.wakeupDurationMs,
            "app": [
                "bundle": snap.app.bundleIdentifier as Any?,
                "name": snap.app.localizedName as Any?,
                "pid": Int(snap.app.processIdentifier),
            ] as [String: Any?],
            "window": [
                "id": snap.windowId.map { Int($0) } as Any?,
                "title": snap.windowTitle as Any?,
                "bounds": snap.windowBounds.map {
                    ["x": $0.origin.x, "y": $0.origin.y, "w": $0.size.width, "h": $0.size.height]
                } as Any?,
                "on_current_space": snap.windowOnCurrentSpace,
            ] as [String: Any?],
            "elements": snap.elements.map { $0.toDict() },
        ]
    }

    /// `snapToDict` plus Codex's default diffing: only the elements that
    /// actually changed since the last read of this window, unless the caller
    /// asked for the full tree. Keeps a repeat read from costing a few hundred
    /// elements when three of them moved.
    private func snapToDictDiffed(_ snap: AXBridge.SnapshotResult, disableDiff: Bool) -> [String: Any?] {
        var dict = snapToDict(snap)
        let elements = snap.elements.map { $0.toDict() }
        let key = AppStateDiff.key(pid: Int(snap.app.processIdentifier), windowId: snap.windowId.map { Int($0) })
        let result = AppStateDiff.apply(elements: elements, key: key, disabled: disableDiff)
        dict["elements"] = result.elements
        if result.isDiff {
            // Say plainly that this is a delta, so an agent never mistakes a
            // short list for "the window only has three things in it".
            dict["elements_are_diff"] = true
            dict["unchanged_element_count"] = result.unchangedCount
            if !result.removedRefs.isEmpty {
                dict["removed_refs"] = result.removedRefs
            }
        }
        return dict
    }

    private func requireStr(_ req: Request, _ key: String) throws -> String {
        guard let v = req.args.str(key), !v.isEmpty else { throw CUError.invalidArg("missing \"\(key)\"") }
        return v
    }

    private func requireInt(_ req: Request, _ key: String) throws -> Int {
        guard let v = req.args.int(key) else { throw CUError.invalidArg("missing \"\(key)\"") }
        return v
    }

    private func requireDouble(_ req: Request, _ key: String) throws -> Double {
        guard let v = req.args.double(key) else { throw CUError.invalidArg("missing \"\(key)\"") }
        return v
    }

    // MARK: - Idle timeout + signals

    private func startIdleTimer() {
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + 30, repeating: 30)
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            // An armed Appshots hotkey is a persistent background service: the
            // CGEventTap that watches for the double-modifier press lives in
            // THIS process, and it never sends inbound RPCs (it only pushes
            // events out), so it can't bump `lastActivity`. Without this guard
            // the daemon idles out ~15min after the last RPC, silently taking
            // the user's hotkey down with it — the exact "快捷键老是按下去没用"
            // symptom. While a monitor is armed, treat the daemon as active.
            if BareModifierMonitor.shared.currentHotkeyName() != nil {
                self.lastActivity = Date()
                return
            }
            if Date().timeIntervalSince(self.lastActivity) > self.idleTimeoutSec {
                self.log("idle timeout reached; exiting")
                self.shutdown()
            }
        }
        t.resume()
        idleTimer = t
    }

    /// A ScreenCaptureKit call stuck past `SCKWatch.wedgedAfter` won't come
    /// back, and replayd keeps working for it. Exit so the next request starts
    /// a fresh daemon. Runs off the main queue, which a stuck handler may hold.
    private func startWedgeWatchdog() {
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        t.schedule(deadline: .now() + 5, repeating: 5)
        t.setEventHandler { [weak self] in
            guard let self, let o = SCKWatch.shared.oldest(), o.age > SCKWatch.wedgedAfter else { return }
            self.log("\(o.what) stuck for \(Int(o.age))s; screen capture is wedged, exiting")
            // shutdown()'s cleanup, without trusting main to be free.
            let restored = DispatchSemaphore(value: 0)
            DispatchQueue.main.async { AXBridge.restoreAllEnhancedUI(); restored.signal() }
            _ = restored.wait(timeout: .now() + 2)
            if self.listenFd >= 0 { close(self.listenFd); self.listenFd = -1 }
            unlink(self.socketPath)
            exit(75)
        }
        t.resume()
        wedgeTimer = t
    }

    private func setupSignalHandlers() {
        for sig in [SIGINT, SIGTERM, SIGHUP] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { [weak self] in self?.shutdown() }
            src.resume()
            // Retain by leaking; we never undo this — daemon lifecycle == process lifecycle.
            _ = Unmanaged.passRetained(src)
        }
    }

    private func shutdown() {
        if isShuttingDown { return }
        isShuttingDown = true
        log("shutting down")
        AXBridge.restoreAllEnhancedUI()
        if listenFd >= 0 { close(listenFd); listenFd = -1 }
        unlink(socketPath)
        exit(0)
    }

    // MARK: - Misc

    private var version: String { "0.1.0" }

    private func log(_ msg: String) {
        FileHandle.standardError.write(Data("[alma-cu] \(msg)\n".utf8))
    }

    private func errnoMsg() -> String {
        String(cString: strerror(errno))
    }
}

private final class AsyncResultBox<T>: @unchecked Sendable {
    let lock = NSLock()
    var result: Result<T, Error>?
}

/// Tiny bridge: synchronously wait on a Swift async function from a non-async
/// caller. The daemon's dispatch loop is sync (easier to reason about per-req
/// lifetimes), so we hop to a Task and block.
///
/// The wait is bounded. A ScreenCaptureKit call can hang for good; waiting
/// on it forever kept its connection's `serve()` thread blocked, so the
/// client's disconnect was never read and its fd never closed. Every reset
/// from the main process leaked one more (the report: 32 fds on the socket).
/// The abandoned task's late result is dropped.
func runAsync<T>(timeout: TimeInterval = 30, _ body: @escaping () async throws -> T) throws -> T {
    let box = AsyncResultBox<T>()
    let sem = DispatchSemaphore(value: 0)
    Task {
        let r: Result<T, Error>
        do { r = .success(try await body()) } catch { r = .failure(error) }
        box.lock.withLock { box.result = r }
        sem.signal()
    }
    if sem.wait(timeout: .now() + timeout) == .timedOut {
        throw CUError(code: "helper_timeout", message: "The helper gave up after \(Int(timeout))s waiting for the system.", hint: nil)
    }
    let result = box.lock.withLock { box.result! }
    switch result {
    case .success(let v): return v
    case .failure(let e):
        if let cu = e as? CUError { throw cu }
        throw CUError.internalError(e.localizedDescription)
    }
}

/// Probe Screen Recording permission without stealing focus. Cheapest reliable
/// signal: a SCShareableContent enumeration succeeded (recently, via the
/// shared cache); failure means not authorized.
enum SCPermissionProbe {
    static func check() -> Bool {
        // Bounded like runAsync: a hung enumeration must not hold the
        // connection. Undecided in time → the last answer we had.
        let ok = (try? runAsync(timeout: 5) { await ShareableContentCache.shared.permissionGranted() }) ?? lastAnswer
        lastAnswer = ok
        return ok
    }
    private static var lastAnswer = false
}

/// Routes AppKit's quit (a Quit Apple event, logout) through the daemon's own
/// shutdown, which restores the AX state it changed and removes the socket.
private final class DaemonAppDelegate: NSObject, NSApplicationDelegate {
    private let onQuit: () -> Void
    init(onQuit: @escaping () -> Void) { self.onQuit = onQuit }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        onQuit()
        return .terminateNow
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
}
