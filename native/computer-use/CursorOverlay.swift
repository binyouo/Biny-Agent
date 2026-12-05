import AppKit
import ApplicationServices

struct OverlayTarget: Equatable {
    let pid: Int
    let windowID: Int
}

private final class OverlayWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor private final class WindowTracker {
    enum Change { case geometry, order, gone }
    private var observer: AXObserver?
    private let app: AXUIElement
    private let window: AXUIElement
    private let onChange: (Change) -> Void
    private static let windowNotifications = [kAXMovedNotification, kAXResizedNotification, kAXWindowMiniaturizedNotification, kAXUIElementDestroyedNotification]
    private static let appNotifications = [kAXApplicationActivatedNotification, kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification]

    init?(pid: pid_t, window: AXUIElement, onChange: @escaping (Change) -> Void) {
        app = AXUIElementCreateApplication(pid); self.window = window; self.onChange = onChange
        var created: AXObserver?
        guard AXObserverCreate(pid, { _, _, notification, refcon in
            guard let refcon else { return }
            let tracker = Unmanaged<WindowTracker>.fromOpaque(refcon).takeUnretainedValue()
            MainActor.assumeIsolated { tracker.receive(notification as String) }
        }, &created) == .success, let created else { return nil }
        observer = created
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        for name in Self.windowNotifications { AXObserverAddNotification(created, window, name as CFString, refcon) }
        for name in Self.appNotifications { AXObserverAddNotification(created, app, name as CFString, refcon) }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .commonModes)
    }

    private func receive(_ notification: String) {
        switch notification {
        case kAXMovedNotification, kAXResizedNotification: onChange(.geometry)
        case kAXWindowMiniaturizedNotification, kAXUIElementDestroyedNotification: onChange(.gone)
        default: onChange(.order)
        }
    }

    func stop() {
        guard let observer else { return }
        for name in Self.windowNotifications { AXObserverRemoveNotification(observer, window, name as CFString) }
        for name in Self.appNotifications { AXObserverRemoveNotification(observer, app, name as CFString) }
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        self.observer = nil
    }
}

@MainActor final class CursorOverlayController {
    static let margin: CGFloat = 40
    private var window: OverlayWindow?
    private var indicator: ActionIndicatorView?
    private var target: OverlayTarget?
    private var windowFrame: CGRect?
    private var local: CGPoint?
    private var localHighlight: CGRect?
    private var bound = true
    private var eventID = 0
    private var hideTimer: Timer?
    private var visibilityTimer: Timer?
    private var tracker: WindowTracker?
    private var screenObserver: NSObjectProtocol?

    init() {
        screenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reposition() }
        }
    }

    private var desktopTop: CGFloat { NSScreen.screens.first?.frame.maxY ?? 0 }
    private func viewPoint(_ point: CGPoint) -> CGPoint { CGPoint(x: point.x + Self.margin, y: point.y + Self.margin) }
    private func viewRect(_ rect: CGRect?) -> CGRect? { rect?.offsetBy(dx: Self.margin, dy: Self.margin) }
    private func currentFrame(_ target: OverlayTarget) -> CGRect? {
        guard let bounds = windowScreenBounds(pid: target.pid, windowID: target.windowID),
              let width = bounds["w"], let height = bounds["h"], width > 0, height > 0 else { return nil }
        return CGRect(x: bounds["x"] ?? 0, y: bounds["y"] ?? 0, width: width, height: height)
    }

    private func ensureWindow() -> (OverlayWindow, ActionIndicatorView) {
        if let window, let indicator { return (window, indicator) }
        let created = OverlayWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
        created.isReleasedWhenClosed = false; created.isOpaque = false; created.backgroundColor = .clear; created.hasShadow = false
        created.ignoresMouseEvents = true; created.sharingType = .none
        created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let view = ActionIndicatorView(frame: .zero)
        view.autoresizingMask = [.width, .height]; created.contentView = view
        window = created; indicator = view
        return (created, view)
    }

    func willPerform(point: CGPoint?, target: OverlayTarget, label: String, highlight: CGRect?) -> TimeInterval {
        if self.target != target { hide(); self.target = target; local = nil; bound = true }
        guard let frame = currentFrame(target) else { hide(); return 0 }
        let previous = local
        if let point { local = CGPoint(x: point.x - frame.minX, y: point.y - frame.minY) }
        guard let local else { return 0 }
        localHighlight = highlight.map { $0.offsetBy(dx: -frame.minX, dy: -frame.minY) }
        let (window, indicator) = ensureWindow()
        windowFrame = frame
        window.setFrame(ActionCursorGeometry.overlayFrame(window: frame, desktopTop: desktopTop, margin: Self.margin), display: false)
        order()
        startTracking(target)
        eventID += 1
        let travel = indicator.prepare(at: viewPoint(local), from: previous.map(viewPoint), label: label, highlight: viewRect(localHighlight), eventID: eventID)
        scheduleHide()
        return travel
    }

    func didPerform(action: ActionCursor.Action, endPoint: CGPoint?, label: String) {
        guard let indicator, let frame = windowFrame, target != nil else { return }
        if let endPoint {
            local = CGPoint(x: endPoint.x - frame.minX, y: endPoint.y - frame.minY)
            eventID += 1
            indicator.prepare(at: viewPoint(local!), label: label, highlight: nil, eventID: eventID)
        }
        indicator.land(action: action)
    }

    private func order() {
        guard let window, let target else { return }
        if bound {
            let layer = windowLayer(target)
            window.level = NSWindow.Level(rawValue: layer)
            window.order(.above, relativeTo: target.windowID)
            stopVisibilityChecks()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self, weak window] in
                MainActor.assumeIsolated {
                    guard let self, let window, window.isVisible, self.target == target, self.bound else { return }
                    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
                    if !ActionCursorGeometry.isDirectlyAbove(overlay: window.windowNumber, target: target.windowID, windows: windows, ownPID: Int(getpid())) {
                        self.bound = false; self.order()
                    }
                }
            }
        } else {
            window.level = .screenSaver
            window.orderFrontRegardless()
            startVisibilityChecks()
        }
    }

    private func windowLayer(_ target: OverlayTarget) -> Int {
        let windows = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(target.windowID)) as? [[String: Any]] ?? []
        return windows.first?[kCGWindowLayer as String] as? Int ?? 0
    }

    private func startTracking(_ target: OverlayTarget) {
        guard tracker == nil, let element = axWindow(pid: pid_t(target.pid), matching: target.windowID) else { return }
        tracker = WindowTracker(pid: pid_t(target.pid), window: element) { [weak self] change in
            guard let self else { return }
            switch change {
            case .geometry: self.reposition()
            case .order: self.order()
            case .gone: self.hide()
            }
        }
    }

    private func reposition() {
        guard let target, let window, window.isVisible else { return }
        guard let frame = currentFrame(target) else { hide(); return }
        windowFrame = frame
        window.setFrame(ActionCursorGeometry.overlayFrame(window: frame, desktopTop: desktopTop, margin: Self.margin), display: false)
        if let local { indicator?.relocate(to: viewPoint(local), highlight: viewRect(localHighlight)) }
    }

    private func startVisibilityChecks() {
        guard visibilityTimer == nil else { return }
        let check = { [weak self] in
            guard let self, let target = self.target, let frame = self.windowFrame, let local = self.local, let window = self.window else { return }
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
            let dockPID = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first.map { Int($0.processIdentifier) }
            let displays = NSScreen.screens.map { CGRect(x: $0.frame.minX, y: self.desktopTop - $0.frame.maxY, width: $0.frame.width, height: $0.frame.height) }
            let visible = ActionCursorGeometry.windowVisible(at: CGPoint(x: frame.minX + local.x, y: frame.minY + local.y), pid: target.pid, windowID: target.windowID,
                windows: windows, ignoringPID: Int(getpid()), dockPID: dockPID, displays: displays)
            window.alphaValue = visible ? 1 : 0
        }
        check()
        visibilityTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in MainActor.assumeIsolated { check() } }
    }
    private func stopVisibilityChecks() {
        visibilityTimer?.invalidate(); visibilityTimer = nil
        window?.alphaValue = 1
    }

    private func scheduleHide() {
        hideTimer?.invalidate()
        hideTimer = Timer.scheduledTimer(withTimeInterval: ActionCursor.lifetime, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.hide() }
        }
    }

    func hide() {
        hideTimer?.invalidate(); hideTimer = nil
        stopVisibilityChecks()
        tracker?.stop(); tracker = nil
        indicator?.hide()
        window?.orderOut(nil)
    }

    deinit { if let screenObserver { NotificationCenter.default.removeObserver(screenObserver) } }
}
