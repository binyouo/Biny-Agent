import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("native pointer binds to the target window, glides before acting, ripples after dispatch and respects reduced motion", { skip: process.platform !== "darwin" }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-indicator-"));
  try {
    const source = path.join(directory, "main.swift"), executable = path.join(directory, "test");
    await writeFile(source, `import AppKit
import QuartzCore
import ImageIO
let main = CGRect(x: 0, y: 0, width: 1600, height: 900)
let left = CGRect(x: -1200, y: 0, width: 1200, height: 700)
let above = CGRect(x: 0, y: 900, width: 1600, height: 900)
let right = CGRect(x: 1600, y: -300, width: 1200, height: 1000)
precondition(ActionCursorGeometry.screenPoint(CGPoint(x: 300, y: 200), screen: main, desktopTop: 900) == CGPoint(x: 300, y: 200))
precondition(ActionCursorGeometry.screenPoint(CGPoint(x: -600, y: 350), screen: left, desktopTop: 900) == CGPoint(x: 600, y: 150))
precondition(ActionCursorGeometry.screenPoint(CGPoint(x: 400, y: -200), screen: above, desktopTop: 900) == CGPoint(x: 400, y: 700))
precondition(ActionCursorGeometry.screenPoint(CGPoint(x: 1700, y: 600), screen: right, desktopTop: 900) == CGPoint(x: 100, y: 400))
precondition(ActionCursorGeometry.screenPoint(CGPoint(x: -600, y: 350), screen: main, desktopTop: 900) == nil)
let bounds = CGRect(x: 0, y: 0, width: 400, height: 300), point = CGPoint(x: 0.25, y: 0.5)
precondition(ActionCursorGeometry.imagePoint(point, image: CGSize(width: 800, height: 400), bounds: bounds) == CGPoint(x: 100, y: 150))
precondition(ActionCursorGeometry.imagePoint(point, image: CGSize(width: 400, height: 800), bounds: bounds) == CGPoint(x: 162.5, y: 150))
precondition(ActionCursorGeometry.imagePoint(point, image: .zero, bounds: bounds) == nil)
precondition(ActionCursorGeometry.imagePoint(CGPoint(x: 2, y: 0), image: CGSize(width: 400, height: 800), bounds: bounds) == nil)
func window(_ pid: Int, _ id: Int, layer: Int = 0, alpha: Double = 1) -> [String: Any] {
    [kCGWindowOwnerPID as String: pid, kCGWindowNumber as String: id, kCGWindowLayer as String: layer, kCGWindowAlpha as String: alpha,
     kCGWindowBounds as String: ["X": 0, "Y": 0, "Width": 400, "Height": 300]]
}
let source = window(12, 42), other = window(13, 43), own = window(99, 44)
precondition(ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [source, other], ignoringPID: 99))
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [other, source], ignoringPID: 99))
precondition(ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [own, window(13, 45, alpha: 0), source], ignoringPID: 99))
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [], ignoringPID: 99))
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [window(13, 42)], ignoringPID: 99))
let display = CGRect(x: 0, y: 0, width: 400, height: 300)
precondition(ActionCursorGeometry.overlayFrame(window: CGRect(x: 100, y: 50, width: 400, height: 300), desktopTop: 900, margin: 40) == CGRect(x: 60, y: 510, width: 480, height: 380), "the overlay covers the target window plus its margin in AppKit coordinates")
let overlayWindow = window(99, 90), helperWindow = window(99, 91)
precondition(ActionCursorGeometry.isDirectlyAbove(overlay: 90, target: 42, windows: [overlayWindow, helperWindow, source, other], ownPID: 99))
precondition(!ActionCursorGeometry.isDirectlyAbove(overlay: 90, target: 42, windows: [overlayWindow, other, source], ownPID: 99), "another app between the overlay and its target means the pointer would float over it")
precondition(!ActionCursorGeometry.isDirectlyAbove(overlay: 90, target: 42, windows: [source, overlayWindow], ownPID: 99))
precondition(!ActionCursorGeometry.isDirectlyAbove(overlay: 90, target: 42, windows: [overlayWindow], ownPID: 99))
let dockBackdrop = window(55, 71, layer: Int(CGWindowLevelForKey(.dockWindow)))
precondition(ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [dockBackdrop, source], ignoringPID: 99, dockPID: 55, displays: [display]), "the system Dock display backdrop must not hide a visible action pointer")
var dockBar = dockBackdrop
dockBar[kCGWindowBounds as String] = ["X": 0, "Y": 100, "Width": 400, "Height": 100]
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [dockBar, source], ignoringPID: 99, dockPID: 55, displays: [display]), "the visible Dock bar still occludes the target")
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [other, dockBackdrop, source], ignoringPID: 99, dockPID: 55, displays: [display]), "an application in front must still hide the desktop pointer")
precondition(!ActionCursorGeometry.windowVisible(at: CGPoint(x: 100, y: 150), pid: 12, windowID: 42, windows: [dockBackdrop, source], ignoringPID: 99, dockPID: 56, displays: [display]), "an unrelated process cannot claim the Dock exception")
var now: TimeInterval = 10
let cursor = ActionCursor(now: { now }), frame = CGRect(x: 300, y: 200, width: 800, height: 400)
_ = cursor.mark(pid: 12, windowID: 42, owner: "a", point: CGPoint(x: 500, y: 400), action: .click)
let first = cursor.snapshot(pid: 12, windowID: 42, frame: frame)!
precondition(first.point == point && first.action == .click && first.remainingMs == 8000)
precondition(cursor.snapshot(pid: 12, windowID: 43, frame: frame) == nil)
precondition(cursor.snapshot(pid: 12, windowID: 42, frame: frame)!.eventID == first.eventID)
_ = cursor.mark(pid: 12, windowID: 42, owner: "a", point: nil, action: .scroll, symbol: "arrow.down")
let second = cursor.snapshot(pid: 12, windowID: 42, frame: frame)!
precondition(second.point == point && second.eventID > first.eventID && second.symbol == "arrow.down")
cursor.clear(pid: 99, windowID: 42)
precondition(cursor.snapshot(pid: 12, windowID: 42, frame: frame) != nil)
cursor.clear(pid: 12, windowID: 42)
precondition(cursor.snapshot(pid: 12, windowID: 42, frame: frame) == nil)
precondition(cursor.mark(pid: 12, windowID: 42, owner: "a", point: nil) == nil)
_ = cursor.mark(pid: 12, windowID: 42, owner: "a", point: CGPoint(x: 500, y: 400))
now = 19
precondition(cursor.snapshot(pid: 12, windowID: 42, frame: frame) == nil)
MainActor.assumeIsolated {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let view = ActionIndicatorView(frame: bounds)
    // 指针采用系统箭头：尺寸和热点跟随系统图像与「指针大小」倍数。
    let system = NSCursor.arrow
    let scaled = ActionIndicatorView.makeAppearance(scale: 2)
    precondition(scaled.size == CGSize(width: system.image.size.width * 2, height: system.image.size.height * 2) && scaled.hotspot == CGPoint(x: system.hotSpot.x * 2, y: system.hotSpot.y * 2), "the system pointer size setting scales the arrow and its hotspot")
    precondition(scaled.image?.width == Int(system.image.size.width * 4), "the arrow is rendered at 2x for Retina displays")
    let appearance = ActionIndicatorView.appearance
    precondition(appearance.scale == ActionIndicatorView.systemCursorScale() && appearance.hotspot == CGPoint(x: system.hotSpot.x * appearance.scale, y: system.hotSpot.y * appearance.scale))
    precondition(view.isFlipped && view.hitTest(CGPoint(x: 100, y: 150)) == nil)
    view.show(at: CGPoint(x: 100, y: 150), action: .click, symbol: nil, eventID: 1, reduceMotion: false)
    precondition(view.cursorLayer.contents != nil && view.cursorLayer.position == CGPoint(x: 100, y: 150))
    let expiry = Mirror(reflecting: view).descendant("hideTimer") as? Timer
    precondition((expiry?.fireDate.timeIntervalSinceNow ?? 0) > 7, "the desktop character must remain visible between actions instead of flashing for one second")
    precondition(view.pulseLayer.animation(forKey: "click") != nil)
    view.pulseLayer.removeAnimation(forKey: "click")
    view.show(at: CGPoint(x: 100, y: 150), action: .click, symbol: nil, eventID: 1, reduceMotion: false)
    precondition(view.pulseLayer.animation(forKey: "click") == nil)
    precondition(view.cursorLayer.animation(forKey: "move") == nil, "repainting the same action must not restart travel")
    view.show(at: CGPoint(x: 200, y: 150), action: .scroll, symbol: "arrow.down", eventID: 2, reduceMotion: false)
    let travel = view.cursorLayer.animation(forKey: "move") as? CABasicAnimation
    precondition(travel?.keyPath == "position" && (travel?.fromValue as? NSValue)?.pointValue == CGPoint(x: 100, y: 150) && (travel?.toValue as? NSValue)?.pointValue == CGPoint(x: 200, y: 150), "the pointer glides straight from the previous point to the new one")
    func points(_ timing: CAMediaTimingFunction?) -> [Float] {
        (1...2).flatMap { index -> [Float] in var value: [Float] = [0, 0]; timing?.getControlPoint(at: index, values: &value); return value }
    }
    precondition(travel?.timingFunction != nil && points(travel?.timingFunction) == points(CAMediaTimingFunction(name: .easeOut)) && travel!.duration <= ActionIndicatorView.maximumTravel, "the pointer decelerates into the target")
    precondition(view.badgeLayer.animation(forKey: "move") != nil && view.label == "Biny · 滚动 ↓", "the action label travels with the pointer")
    precondition(view.pulseLayer.animation(forKey: "click") == nil, "only clicks ripple")
    precondition(ActionIndicatorView.travelDuration(distance: 0) == 0 && ActionIndicatorView.travelDuration(distance: 10) == 0.12 && ActionIndicatorView.travelDuration(distance: 4000) == ActionIndicatorView.maximumTravel)
    // 动作执行前先移动和显示标签，派发后才播放落点波纹。
    let glide = view.prepare(at: CGPoint(x: 300, y: 100), label: "点击", highlight: CGRect(x: 280, y: 90, width: 40, height: 20), eventID: 4, reduceMotion: false)
    precondition(glide > 0 && glide <= ActionIndicatorView.maximumTravel && view.pulseLayer.animation(forKey: "click") == nil)
    precondition(view.highlightLayer.opacity == 1 && view.highlightLayer.path?.boundingBox == CGRect(x: 277, y: 87, width: 46, height: 26), "the target control is outlined")
    view.land(action: .click, reduceMotion: false)
    precondition(view.pulseLayer.animation(forKey: "click") != nil)
    precondition(view.prepare(at: CGPoint(x: 300, y: 100), label: "输入", highlight: nil, eventID: 5, reduceMotion: false) == 0 && view.highlightLayer.opacity == 0, "an action at the same point does not move")
    view.relocate(to: CGPoint(x: 320, y: 120), highlight: nil)
    precondition(view.cursorLayer.position == CGPoint(x: 320, y: 120) && view.cursorLayer.animation(forKey: "move") == nil, "following a moved window does not replay travel")
    view.badgeLayer.bounds = CGRect(x: 0, y: 0, width: 60, height: 18)
    view.relocate(to: CGPoint(x: 380, y: 120), highlight: nil)
    precondition(view.badgeLayer.position.x < 380, "the label flips left near the overlay edge")
    view.show(at: CGPoint(x: 250, y: 150), action: .click, symbol: nil, eventID: 3, reduceMotion: true)
    precondition(view.cursorLayer.animationKeys() == nil && view.pulseLayer.animationKeys() == nil)
    precondition(view.cursorLayer.opacity == 1 && view.pulseLayer.opacity > 0)
    precondition(view.cursorLayer.bounds.size == appearance.size)
    let image = appearance.feedbackFields["image"] as? [String: String]
    precondition(image?["mimeType"] == "image/png")
    let frames = CGImageSourceCreateWithData(Data(base64Encoded: image!["dataBase64"]!)! as CFData, nil)!
    precondition(CGImageSourceGetCount(frames) == 1, "the pointer is a still arrow without idle animation frames")
    let unit = ActionIndicatorView.makeAppearance(scale: 1)
    let bitmap = NSBitmapImageRep(cgImage: unit.image!)
    precondition(bitmap.pixelsWide == Int(system.image.size.width * 2) && bitmap.pixelsHigh == Int(system.image.size.height * 2))
    // 2x 位图中的点位：从左上方斜着走向热点，先是透明，再是白色描边；箭身内部为强调色 #D97757。描边伸出热点多少随系统版本变化。
    let hot = CGPoint(x: system.hotSpot.x * 2, y: system.hotSpot.y * 2)
    let approach = (0...6).map { bitmap.colorAt(x: Int(hot.x) - 6 + $0, y: Int(hot.y) - 6 + $0)! }
    let body = bitmap.colorAt(x: Int(hot.x) + 4, y: Int(hot.y) + 12)!
    precondition(approach[0].alphaComponent < 0.1, "nothing is drawn above and left of the tip")
    let tip = approach.first { $0.alphaComponent > 0.9 }
    precondition(tip != nil && tip!.redComponent > 0.95 && tip!.greenComponent > 0.95 && tip!.blueComponent > 0.95, "a white outline keeps the arrow visible on dark and accent backgrounds")
    precondition(body.alphaComponent > 0.99 && abs(body.redComponent - 217.0/255) < 0.02 && abs(body.greenComponent - 119.0/255) < 0.02 && abs(body.blueComponent - 87.0/255) < 0.02, "the arrow is filled with the agent color")
    view.hide()
    precondition(view.cursorLayer.opacity == 0 && view.pulseLayer.opacity == 0)
}
print("pointer behavior passed")
`);
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "native/computer-use/ActionCursor.swift", "native/computer-use/ActionIndicator.swift", source, "-o", executable], { timeout: 30_000 });
    assert.match(execFileSync(executable, { encoding: "utf8", timeout: 10_000 }), /pointer behavior passed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
