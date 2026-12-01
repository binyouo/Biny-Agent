import AppKit
import ApplicationServices

/// 手机远程查看与控制这台电脑时的原生界面与输入。
///
/// - 确认框用 NSAlert，由守护进程弹出：Electron 在 macOS 上没有父窗口的对话框会同步阻塞主进程，
///   而手机连接的中继隧道就在主进程里。
/// - 查看或控制期间显示不抢焦点的悬浮提示和菜单栏图标，两处都能停止；它们不会出现在截屏里。
/// - 这里的输入是**全局**键鼠事件，会移动用户的真实光标。只在用户允许的远程控制会话里由宿主调用，
///   和 Biny 自己操作电脑时的后台投递是两条路。
@MainActor final class RemoteControl: NSObject {
    private var indicatorTexts: [String: String] = [:]
    private var panel: NSPanel?
    private var label: NSTextField?
    private var statusItem: NSStatusItem?
    private var statusTitle: NSMenuItem?
    private var consentOpen = false
    private var consentTimedOut = false
    /// 每次点「停止」加一；宿主记下会话开始时的值，变大就结束会话。多个手机会话共用一个停止入口。
    private(set) var stopEpoch = 0
    private var lastInjectedAt = Date.distantPast

    private func failure(_ code: String, _ message: String) -> NSError {
        NSError(domain: "remote", code: 64, userInfo: [NSLocalizedDescriptionKey: "\(code): \(message)"])
    }

    // MARK: - 确认

    /// 弹出「是否允许这台手机控制电脑」。超时视为拒绝；同一时间只允许一个确认框。
    func consent(_ args: [String: Any]) -> [String: Any] {
        let device = (args["device"] as? String).map { String($0.prefix(80)) } ?? "手机"
        let timeout = min(120, max(5, (args["timeout_ms"] as? Double ?? 30_000) / 1000))
        guard !consentOpen else { return ["allowed": false, "always": false, "busy": true] }
        consentOpen = true
        defer { consentOpen = false }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "「\(device)」想要控制这台电脑"
        alert.informativeText = "允许后，这台手机能看到整个屏幕并操作鼠标和键盘。随时可以点屏幕上的「停止」或菜单栏里的远程控制图标结束。"
        alert.addButton(withTitle: "允许")
        alert.addButton(withTitle: "拒绝")
        alert.showsSuppressionButton = true
        alert.suppressionButton?.title = "以后始终允许这台手机"
        alert.suppressionButton?.state = .off
        NSApp.activate(ignoringOtherApps: true)
        alert.window.level = .modalPanel
        consentTimedOut = false
        // runModal 期间主运行循环处于 modalPanel 模式，计时器必须挂在这个模式上才会触发。
        let timer = Timer(timeInterval: timeout, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.consentTimedOut = true
                NSApp.abortModal()
            }
        }
        RunLoop.main.add(timer, forMode: .modalPanel)
        let response = alert.runModal()
        timer.invalidate()
        let allowed = !consentTimedOut && response == .alertFirstButtonReturn
        return ["allowed": allowed, "always": allowed && alert.suppressionButton?.state == .on, "timed_out": consentTimedOut]
    }

    // MARK: - 提示

    /// 按会话登记提示文字；text 为空表示该会话结束。只要还有会话，就显示最新一条。
    func indicator(_ args: [String: Any]) throws -> [String: Any] {
        guard let key = args["key"] as? String, !key.isEmpty, key.count <= 200 else { throw failure("remote_indicator_needs_key", "缺少会话标识") }
        if let text = args["text"] as? String, !text.isEmpty {
            indicatorTexts[key] = String(text.prefix(120))
        } else {
            indicatorTexts.removeValue(forKey: key)
        }
        if let text = indicatorTexts.values.sorted().last { show(text) } else { hide() }
        return ["active": indicatorTexts.count, "stop_epoch": stopEpoch]
    }

    func status() -> [String: Any] {
        // 只统计真实硬件输入；自己刚注入过的事件也会刷新这个计数，所以要排除注入后的短暂时间。
        let anyInput = CGEventType(rawValue: ~0)!
        let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: anyInput)
        let injectedRecently = Date().timeIntervalSince(lastInjectedAt) < 1.5
        return ["stop_epoch": stopEpoch, "local_active": idle < 1.5 && !injectedRecently]
    }

    @objc private func stopFromUser() {
        stopEpoch += 1
        indicatorTexts.removeAll()
        hide()
    }

    private func show(_ text: String) {
        if panel == nil { buildPanel() }
        guard let panel, let label else { return }
        label.stringValue = text
        let width = min(560, max(240, label.intrinsicContentSize.width + 110))
        if let screen = NSScreen.main {
            let visible = screen.visibleFrame
            panel.setFrame(NSRect(x: visible.midX - width / 2, y: visible.maxY - 46, width: width, height: 36), display: true)
        }
        panel.orderFrontRegardless()
        if statusItem == nil {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            item.button?.image = NSImage(systemSymbolName: "iphone.radiowaves.left.and.right", accessibilityDescription: "手机远程控制")
            let menu = NSMenu()
            let title = NSMenuItem(title: text, action: nil, keyEquivalent: "")
            title.isEnabled = false
            menu.addItem(title)
            menu.addItem(.separator())
            let stop = NSMenuItem(title: "停止", action: #selector(stopFromUser), keyEquivalent: "")
            stop.target = self
            menu.addItem(stop)
            item.menu = menu
            statusItem = item
            statusTitle = title
        }
        statusTitle?.title = text
    }

    private func hide() {
        panel?.orderOut(nil)
        if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }
        statusItem = nil
        statusTitle = nil
    }

    private func buildPanel() {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 320, height: 36), styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        // 提示本身不进截屏，手机上看到的画面里不会有它。
        panel.sharingType = .none
        let effect = NSVisualEffectView()
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 18
        effect.layer?.masksToBounds = true
        let dot = NSView()
        dot.wantsLayer = true
        dot.layer?.backgroundColor = NSColor.systemRed.cgColor
        dot.layer?.cornerRadius = 4
        dot.translatesAutoresizingMaskIntoConstraints = false
        dot.widthAnchor.constraint(equalToConstant: 8).isActive = true
        dot.heightAnchor.constraint(equalToConstant: 8).isActive = true
        let label = NSTextField(labelWithString: "")
        label.font = .systemFont(ofSize: 12)
        label.textColor = .labelColor
        label.lineBreakMode = .byTruncatingMiddle
        let stop = NSButton(title: "停止", target: self, action: #selector(stopFromUser))
        stop.bezelStyle = .rounded
        stop.controlSize = .small
        let stack = NSStackView(views: [dot, label, stop])
        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 0, left: 14, bottom: 0, right: 8)
        stack.translatesAutoresizingMaskIntoConstraints = false
        effect.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: effect.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
            stack.topAnchor.constraint(equalTo: effect.topAnchor),
            stack.bottomAnchor.constraint(equalTo: effect.bottomAnchor)
        ])
        panel.contentView = effect
        self.panel = panel
        self.label = label
    }

    // MARK: - 全局输入

    /// 坐标是主显示器上的比例（0…1），在这里换算成屏幕点。
    func input(_ args: [String: Any]) throws -> [String: Any] {
        guard axTrusted() else { throw axNotGranted() }
        let source = CGEventSource(stateID: .combinedSessionState)
        let bounds = CGDisplayBounds(CGMainDisplayID())
        func point() throws -> CGPoint {
            guard let x = args["x"] as? Double, let y = args["y"] as? Double, (0...1).contains(x), (0...1).contains(y) else {
                throw failure("remote_input_needs_point", "点按、移动和滚动需要 0 到 1 之间的 x、y")
            }
            return CGPoint(x: bounds.minX + x * bounds.width, y: bounds.minY + y * bounds.height)
        }
        func post(_ event: CGEvent?) throws {
            guard let event else { throw failure("remote_input_event_failed", "无法生成输入事件") }
            event.post(tap: .cghidEventTap)
        }
        func keyStroke(_ combo: String) throws {
            guard let parsed = parseKeyCombo(combo) else { throw failure("remote_input_unknown_key", "不认识的按键：\(combo)") }
            let (code, flags) = parsed
            let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)
            let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
            down?.flags = flags
            up?.flags = flags
            try post(down)
            try post(up)
        }
        let kind = args["kind"] as? String ?? ""
        switch kind {
        case "move":
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: try point(), mouseButton: .left))
        case "click":
            let at = try point()
            let right = args["button"] as? String == "right"
            let clicks = max(1, min(3, args["clicks"] as? Int ?? 1))
            let (downType, upType, button): (CGEventType, CGEventType, CGMouseButton) = right ? (.rightMouseDown, .rightMouseUp, .right) : (.leftMouseDown, .leftMouseUp, .left)
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: button))
            for count in 1...clicks {
                let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: at, mouseButton: button)
                let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: at, mouseButton: button)
                down?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                up?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                try post(down)
                try post(up)
            }
        case "scroll":
            let dx = Int32(max(-2000, min(2000, args["dx"] as? Double ?? 0)))
            let dy = Int32(max(-2000, min(2000, args["dy"] as? Double ?? 0)))
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: try point(), mouseButton: .left))
            try post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
        case "text":
            guard let text = args["text"] as? String, !text.isEmpty, text.count <= 2000 else { throw failure("remote_input_needs_text", "缺少要输入的文字") }
            let units = Array(text.utf16)
            var index = 0
            while index < units.count {
                let chunk = Array(units[index..<min(units.count, index + 20)])
                let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)
                let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
                down?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                up?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                try post(down)
                try post(up)
                index += 20
            }
        case "key":
            guard let combo = args["key"] as? String, !combo.isEmpty else { throw failure("remote_input_needs_key", "缺少按键") }
            try keyStroke(combo)
        case "paste":
            guard let text = args["text"] as? String, !text.isEmpty, text.count <= 100_000 else { throw failure("remote_input_needs_text", "缺少要粘贴的文字") }
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            pasteboard.setString(text, forType: .string)
            try keyStroke("cmd+v")
        default:
            throw failure("remote_input_unknown_kind", "不支持的输入类型：\(kind)")
        }
        lastInjectedAt = Date()
        return ["ok": true]
    }
}

@MainActor let remoteControl = RemoteControl()
