import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// Biny 接在 Alma 守护进程上的部分：`alma/` 里的代码尽量保持原样，Biny 独有的命令都放在这里。
/// `Daemon.dispatch` 先问这里，返回 nil 的命令交给 Alma 处理。
enum BinyHost {
    struct Reply { let value: Any? }

    /// alma/ 里引擎的版本。
    private static let engineVersion = "alma-0.1.0"
    private static let startedAt = Date()
    private static let lock = NSLock()
    private static let requestKey = "com.biny.computer-use.request"
    private static var cancelled: [String] = []
    private static var ownedMirrors: [ObjectIdentifier: Set<CGWindowID>] = [:]

    // MARK: - 生命周期

    /// 调用方等到这一行才连接。另一端随时可能断开，写入已关闭的连接不能结束整个守护进程。
    static func announceReady() {
        signal(SIGPIPE, SIG_IGN)
        _ = startedAt
        print("ready"); fflush(stdout)
    }

    static func disconnected(_ ctx: Daemon.ConnectionContext) {
        lock.lock(); let mirrors = ownedMirrors.removeValue(forKey: ObjectIdentifier(ctx)) ?? []; lock.unlock()
        for window in mirrors {
            _ = PIPManager.shared.close(windowId: window)
            _ = PIPMinimizeArmer.shared.disarm(windowId: window)
        }
        RunLoop.main.perform(inModes: [.common]) {
            MainActor.assumeIsolated { if appshotMonitor.subscriber === ctx { appshotMonitor.disarm() } }
        }
    }

    // MARK: - 取消

    /// Alma 的守护进程按连接逐个处理请求，正在输入时读不到同一连接上的新消息，
    /// 所以取消从另一条连接发来，输入循环在每次投递前检查。
    static func begin(_ req: Request) { Thread.current.threadDictionary[requestKey] = req.id }

    static func end() {
        guard let id = Thread.current.threadDictionary[requestKey] as? String else { return }
        Thread.current.threadDictionary.removeObject(forKey: requestKey)
        lock.lock(); cancelled.removeAll { $0 == id }; lock.unlock()
    }

    static func checkCancelled() throws {
        guard let id = Thread.current.threadDictionary[requestKey] as? String else { return }
        lock.lock(); let stop = cancelled.contains(id); lock.unlock()
        if stop { throw CUError(code: "input_cancelled", message: "输入已取消，部分内容可能已经写入。", hint: nil) }
    }

    private static func cancel(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        cancelled.append(id)
        if cancelled.count > 256 { cancelled.removeFirst(cancelled.count - 256) }
    }

    // MARK: - 命令

    static func dispatch(_ req: Request, ctx: Daemon.ConnectionContext?, store: ElementStore) throws -> Reply? {
        let args = (req.args ?? [:]).compactMapValues { $0.value }
        switch req.cmd {
        case "cancel_input":
            guard let id = args["request_id"] as? String else { throw CUError.invalidArg("missing \"request_id\"") }
            cancel(id)
            return Reply(value: ["cancelled": id])
        case "daemon_info":
            return Reply(value: ["version": engineVersion, "uptime_s": Int(Date().timeIntervalSince(startedAt))])
        case "app_identity":
            return Reply(value: try identity(args))
        case "list_apps" where args["include_installed"] as? Bool == true:
            return Reply(value: ["apps": installedApplications(bundleIds: strings(args["bundle_ids"]))])
        case "shot" where args["pid"] != nil && args["window_id"] != nil:
            // 调用方指定了进程，窗口必须属于它，免得截到别的应用。
            guard let window = (args["window_id"] as? Int).flatMap({ CGWindowID(exactly: $0) }),
                  let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]])?.first,
                  info[kCGWindowOwnerPID as String] as? Int == args["pid"] as? Int else {
                throw CUError.internalError("capture_window_not_found")
            }
            return nil
        case "pip_open" where args["close_on_disconnect"] as? Bool == true,
             "pip_arm" where args["close_on_disconnect"] as? Bool == true:
            if let ctx, let window = args["window_id"] as? Int, let id = CGWindowID(exactly: window) {
                lock.lock(); ownedMirrors[ObjectIdentifier(ctx), default: []].insert(id); lock.unlock()
            }
            return nil
        case "remote_consent":
            return Reply(value: try onMain { remoteHost.consent(args) })
        case "remote_indicator":
            return Reply(value: try onMain { try remoteHost.indicator(args) })
        case "remote_status":
            return Reply(value: try onMain { remoteHost.status() })
        case "remote_host_input":
            return Reply(value: try onMain { try remoteHost.input(args) })
        case "appshot_monitor_start" where args["emit_events"] != nil:
            return Reply(value: try onMain { try appshotMonitor.start(args, connection: ctx) })
        case "appshot_monitor_stop":
            // 两种监听都停；Alma 的那一份由它自己的处理程序负责。
            _ = try onMain { appshotMonitor.stop(connection: ctx) }
            return nil
        case "appshot_status":
            return Reply(value: try onMain { appshotMonitor.status(connection: ctx) })
        case "appshot_capture" where args["bundle"] == nil && args["pid"] == nil && args["window_id"] == nil:
            return Reply(value: try captureAppshot(args, ctx: ctx))
        case "scroll_at":
            return Reply(value: try scroll(args))
        case "ax_action", "select_range", "insert_text":
            return Reply(value: try elementCommand(req.cmd, args, store: store))
        default:
            return nil
        }
    }

    private static func identity(_ args: [String: Any]) throws -> [String: Any] {
        let unavailable = CUError.internalError("computer_app_identity_unavailable")
        let requested = args["bundle"] as? String
        if let pid = args["pid"] as? Int {
            guard pid > 0, let exact = pid_t(exactly: pid),
                  let app = NSRunningApplication(processIdentifier: exact), !app.isTerminated,
                  let bundle = app.bundleIdentifier, !bundle.isEmpty,
                  requested == nil || requested == bundle else { throw unavailable }
            return ["pid": pid, "bundleId": bundle, "name": app.localizedName ?? bundle, "running": true]
        }
        guard let requested else { throw unavailable }
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: requested).filter { !$0.isTerminated }
        if let app = running.first {
            var result: [String: Any] = ["bundleId": requested, "name": app.localizedName ?? requested, "running": true]
            if running.count == 1 { result["pid"] = Int(app.processIdentifier) }
            return result
        }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: requested),
              let bundle = Bundle(url: url), bundle.bundleIdentifier == requested else { throw unavailable }
        return ["bundleId": requested, "name": displayName(bundle, url), "running": false]
    }

    private static func displayName(_ bundle: Bundle, _ url: URL) -> String {
        bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? url.deletingPathExtension().lastPathComponent
    }

    /// 正在运行的应用在前，其后是磁盘上找到的应用；同一标识只出现一次。
    private static func installedApplications(bundleIds: [String]) -> [[String: Any]] {
        var applications: [[String: Any]] = []
        var seen = Set<String>()
        for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
            var entry: [String: Any] = ["pid": Int(app.processIdentifier), "name": app.localizedName ?? app.bundleIdentifier ?? "Application", "running": true, "active": app.isActive]
            if let bundle = app.bundleIdentifier, !bundle.isEmpty { entry["bundleId"] = bundle; seen.insert(bundle) }
            if let url = app.bundleURL { entry["path"] = url.path }
            applications.append(entry)
        }
        func append(_ url: URL) {
            guard let bundle = Bundle(url: url), let identifier = bundle.bundleIdentifier,
                  !identifier.isEmpty, seen.insert(identifier).inserted else { return }
            applications.append(["bundleId": identifier, "name": displayName(bundle, url), "path": url.path, "running": false])
        }
        for identifier in bundleIds.prefix(256) {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier) { append(url) }
        }
        let roots = [URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
                     FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
        var inspected = 0
        for root in roots {
            guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil,
                options: [.skipsHiddenFiles], errorHandler: { _, _ in true }) else { continue }
            while let url = enumerator.nextObject() as? URL {
                inspected += 1
                if inspected > 10_000 || applications.count >= 2048 { break }
                if url.pathExtension.lowercased() == "app" {
                    enumerator.skipDescendants()
                    append(url)
                }
            }
        }
        return applications
    }

    private static func captureAppshot(_ args: [String: Any], ctx: Daemon.ConnectionContext?) throws -> [String: Any] {
        let captured = try runAsync { try await appshotMonitor.captureFrontmost(args) }
        if let ctx, let id = args["appshot_id"] as? String {
            try onMain { appshotMonitor.sendDeferredContext(captured, id: id, destination: ctx) }
        }
        return captured
    }

    /// Alma 的滚动只认控件引用。自绘界面没有引用，这里先找坐标下能翻页的控件，找不到再向该点投递滚轮事件。
    private static func scroll(_ args: [String: Any]) throws -> [String: Any] {
        guard let pid = (args["pid"] as? Int).flatMap({ pid_t(exactly: $0) }),
              let x = number(args["x"]), let y = number(args["y"]), let direction = args["direction"] as? String else {
            throw CUError.invalidArg("scroll_at requires pid, x, y and direction")
        }
        try ForbiddenTargets.check(pid: pid)
        guard AXBridge.isTrusted(prompt: false) else { throw CUError.axDenied() }
        let actions = ["up": "AXScrollUpByPage", "down": "AXScrollDownByPage", "left": "AXScrollLeftByPage", "right": "AXScrollRightByPage"]
        guard let action = actions[direction] else { throw CUError.invalidArg("direction must be up|down|left|right") }
        let pages = max(1, min(20, args["pages"] as? Int ?? 1))
        let point = CGPoint(x: x, y: y)
        let requested = (args["window_id"] as? Int).flatMap { $0 == 0 ? nil : CGWindowID(exactly: $0) }
        _ = try InputTargeting.window(requested: requested, at: point, in: WindowList.frontToBack(for: pid))
        var hit: AXUIElement?
        var hitWindow: CGWindowID = 0
        let app = AXUIElementCreateApplication(pid)
        // 命中的可能是盖在目标上面的另一个窗口，那时改为向指定窗口投递滚轮事件。
        if AXUIElementCopyElementAtPosition(app, Float(x), Float(y), &hit) == .success, let element = hit,
           requested == nil || _AXUIElementGetWindow(element, &hitWindow) == .success && hitWindow == requested {
            var candidate = hit
            for _ in 0..<12 {
                guard let element = candidate else { break }
                if AXBridge.copyActionNames(element).contains(action) {
                    for page in 0..<pages {
                        try checkCancelled()
                        let error = AXUIElementPerformAction(element, action as CFString)
                        guard error == .success else {
                            throw CUError.axFailure(error, context: "scrolling page \(page + 1)")
                        }
                    }
                    return ["scrolled": direction, "pages": pages, "via": "ax_page"]
                }
                candidate = parent(element)
            }
        }
        try EventDispatch.scroll(at: point, direction: direction, pages: pages, pid: pid, windowId: requested)
        return ["scrolled": direction, "pages": pages, "via": "wheel"]
    }

    private static func parent(_ element: AXUIElement) -> AXUIElement? {
        guard let raw = try? AXBridge.copyAttr(element, kAXParentAttribute as String),
              CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        return (raw as! AXUIElement)
    }

    /// 对引用控件执行指定的辅助功能动作、按位置选择文字、替换选区。Alma 没有对应命令。
    private static func elementCommand(_ command: String, _ args: [String: Any], store: ElementStore) throws -> [String: Any] {
        guard let ref = args["ref"] as? String else { throw CUError.invalidArg("missing \"ref\"") }
        guard AXBridge.isTrusted(prompt: false) else { throw CUError.axDenied() }
        guard let entry = store.resolve(ref) else { throw CUError.elementNotFound(ref) }
        guard !entry.invalidated else { throw CUError.refStale(ref) }
        try ForbiddenTargets.check(pid: entry.pid)
        let error: AXError
        var result: [String: Any] = ["ref": ref]
        switch command {
        case "ax_action":
            guard let action = args["action"] as? String else { throw CUError.invalidArg("missing \"action\"") }
            guard AXBridge.copyActionNames(entry.element).contains(action) else { throw CUError.actionUnsupported(action) }
            error = try EventDispatch.preservingUserFocus(pid: entry.pid) { AXUIElementPerformAction(entry.element, action as CFString) }
            result["action"] = action
        case "select_range":
            guard let location = args["location"] as? Int, location >= 0 else { throw CUError.invalidArg("missing \"location\"") }
            var range = CFRange(location: location, length: max(0, args["length"] as? Int ?? 0))
            guard let value = AXValueCreate(.cfRange, &range) else { throw CUError.invalidArg("invalid text range") }
            error = AXUIElementSetAttributeValue(entry.element, kAXSelectedTextRangeAttribute as CFString, value)
            result["location"] = range.location; result["length"] = range.length
        default:
            guard let text = args["text"] as? String else { throw CUError.invalidArg("missing \"text\"") }
            error = AXUIElementSetAttributeValue(entry.element, kAXSelectedTextAttribute as CFString, text as CFString)
            result["inserted"] = text.count
        }
        switch error {
        case .success: return result
        case .invalidUIElement: throw CUError.refStale(ref)
        case .actionUnsupported, .attributeUnsupported: throw CUError.actionUnsupported(command)
        case .apiDisabled: throw CUError.axDenied()
        default: throw CUError.axFailure(error, context: command)
        }
    }

    // MARK: - 镜像隐私

    /// 镜像窗显示时，电脑历史停止被动截屏；读取方见 src/computer/nativeMirrorPrivacy.ts。
    static func publishMirrorPrivacy(active: Bool) {
        let directory = NSTemporaryDirectory() + "biny-mirror-privacy-\(getuid())"
        do {
            try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let url = URL(fileURLWithPath: directory + "/\(getpid()).json")
            let data = try JSONSerialization.data(withJSONObject: ["pid": Int(getpid()), "active": active, "epoch": UUID().uuidString] as [String: Any])
            try data.write(to: url, options: .atomic)
            chmod(url.path, 0o600)
        } catch {
            FileHandle.standardError.write(Data("[computer-use] mirror privacy state not saved: \(error.localizedDescription)\n".utf8))
        }
    }

    // MARK: - 工具

    static func message(_ error: Error) -> String {
        guard let failure = error as? CUError else { return error.localizedDescription }
        return failure.code == "internal" ? failure.message : "\(failure.code): \(failure.message)"
    }

    static func strings(_ value: Any?) -> [String] {
        (value as? [Any?])?.compactMap { $0 as? String } ?? []
    }

    /// JSON 里的整数会解码成 Int，坐标和时长都要兼容。
    static func number(_ value: Any?) -> Double? {
        (value as? Double) ?? (value as? Int).map(Double.init)
    }

    /// 在主线程执行并等待结果。用 run loop 而不是主队列：授权弹窗会进入模态循环，
    /// 主队列在那期间不能被占住。
    static func onMain<T>(_ body: @escaping @MainActor () throws -> T) throws -> T {
        let box = MainResult<T>()
        let run: () -> Void = {
            MainActor.assumeIsolated {
                do { box.value = .success(try body()) } catch { box.value = .failure(error) }
            }
        }
        if Thread.isMainThread { run() } else {
            let done = DispatchSemaphore(value: 0)
            RunLoop.main.perform(inModes: [.common]) { run(); done.signal() }
            CFRunLoopWakeUp(CFRunLoopGetMain())
            done.wait()
        }
        return try box.value!.get()
    }
}

private final class MainResult<T>: @unchecked Sendable { var value: Result<T, Error>? }

@MainActor let appshotMonitor = AppshotMonitor()
