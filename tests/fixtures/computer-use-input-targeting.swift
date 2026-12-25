import AppKit

/// 两个重叠窗口的测试目标。从不激活；标准输入收命令，标准输出回状态。
var log: [String] = []
func send(_ value: [String: Any]) { print(String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!); fflush(stdout) }

final class Pad: NSView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { log.append("down \(window!.title)") }
}

final class Fixture: NSObject, NSApplicationDelegate {
    let big = NSWindow(contentRect: NSRect(x: 80, y: 120, width: 560, height: 420), styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
    let small = NSWindow(contentRect: NSRect(x: 240, y: 200, width: 260, height: 190), styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
    let field = NSTextField(frame: NSRect(x: 10, y: 10, width: 160, height: 24))

    func applicationDidFinishLaunching(_ notification: Notification) {
        for (window, title) in [(big, "big"), (small, "small")] {
            window.title = title
            window.contentView!.addSubview(Pad(frame: NSRect(x: 0, y: 44, width: window.contentView!.bounds.width, height: window.contentView!.bounds.height - 90)))
        }
        let button = NSButton(title: "Press", target: self, action: #selector(press))
        button.frame = NSRect(x: 10, y: 150, width: 100, height: 30)
        small.contentView!.addSubview(button)
        field.target = self; field.action = #selector(entered); (field.cell as! NSTextFieldCell).sendsActionOnEndEditing = false
        small.contentView!.addSubview(field); small.makeFirstResponder(field)
        big.orderBack(nil); small.order(.above, relativeTo: big.windowNumber)
        let frame = small.frame, top = NSScreen.screens[0].frame.maxY
        send(["pid": Int(getpid()), "big": big.windowNumber, "small": small.windowNumber, "x": frame.midX, "y": top - frame.midY])
        Thread.detachNewThread {
            while let line = readLine() { DispatchQueue.main.async { self.handle(line) } }
            exit(0)
        }
    }

    @objc func press() { log.append("press") }
    @objc func entered() { log.append("return") }

    func handle(_ command: String) {
        if command == "minimize" { small.miniaturize(nil) }
        send(["log": log, "minimized": small.isMiniaturized, "active": NSApp.isActive])
        log.removeAll()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let fixture = Fixture(); app.delegate = fixture
app.run()
