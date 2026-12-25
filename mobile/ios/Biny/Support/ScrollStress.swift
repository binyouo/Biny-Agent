// DEBUG-only scroll benchmark for long conversations. With
// BINY_DEV_SCROLL_STRESS=<points per frame> the open chat is driven from
// its end to its start and back by a display link, and every frame's
// duration is recorded: the summary (frames, hitches, worst frame) goes to
// the log and to Documents/scroll-stress.txt, so a headless simulator run
// can compare builds without a finger on the glass.
// BINY_DEV_SCROLL_STRESS_FINGER=1 also slides a finger through the chat's
// water (TouchRipple) with the page, as a real drag stirs it. Each leg
// reports the main thread's CPU time per frame too (`main=`), which a
// busy test host disturbs far less than frame times.
// BINY_DEV_SCROLL_STRESS_DELAY=<seconds> waits that long before the run
// (4 by default), e.g. for pages loaded with BINY_DEV_LOAD_OLDER; the run
// starts from the end wherever the chat was left.
// BINY_DEV_SCROLL_STRESS_LIST=1 runs it on the chat list instead, with no
// chat opened.

#if DEBUG
import QuartzCore
import UIKit

@MainActor
final class ScrollStress: NSObject {
    static let speed = Double(ProcessInfo.processInfo.environment["BINY_DEV_SCROLL_STRESS"] ?? "") ?? 0
    static let finger = ProcessInfo.processInfo.environment["BINY_DEV_SCROLL_STRESS_FINGER"] == "1"
    static let delay = Double(ProcessInfo.processInfo.environment["BINY_DEV_SCROLL_STRESS_DELAY"] ?? "") ?? 4
    private static var running: ScrollStress?
    /// The run is over (StreamStress may follow it).
    static var done = false

    /// Starts once per launch, a few seconds after the chat has opened.
    static func startIfAsked() {
        guard speed > 0, running == nil else { return }
        let s = ScrollStress()
        running = s
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(delay))
            s.begin()
        }
    }

    private weak var scroll: UIScrollView?
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var frames: [Double] = []
    private var goingUp = true
    private var legs: [String] = []
    private var started: CFTimeInterval = 0
    private var cpuAtLeg = ScrollStress.mainCPU()
    /// The simulated finger, in window space; it lifts and lands again
    /// when it nears the window's edge, as a reader's next swipe.
    private var fingerAt: CGPoint?

    private func begin() {
        guard let sv = Self.longestScrollView() else {
            Log.view.error("scroll stress: no scroll view")
            return
        }
        scroll = sv
        sv.contentOffset.y = max(-sv.adjustedContentInset.top, sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom)
        Log.view.info("scroll stress: content=\(Int(sv.contentSize.height)) speed=\(Self.speed)")
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
        started = CACurrentMediaTime()
        cpuAtLeg = Self.mainCPU()
        TouchRippleLeaf.devBodies = 0
    }

    @objc private func tick(_ l: CADisplayLink) {
        guard let sv = scroll else { finish(); return }
        if last > 0 { frames.append(l.timestamp - last) }
        last = l.timestamp
        let top = -sv.adjustedContentInset.top
        let bottom = max(top, sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom)
        var y = sv.contentOffset.y + (goingUp ? -Self.speed : Self.speed)
        if goingUp, y <= top {
            y = top
            report("up")
            goingUp = false
        } else if !goingUp, y >= bottom {
            y = bottom
            report("down")
            finish()
            return
        }
        let moved = y - sv.contentOffset.y
        sv.contentOffset.y = y
        if Self.finger, let ripples = TouchRipples.devLatest, let w = sv.window {
            var at = fingerAt ?? CGPoint(x: w.bounds.midX, y: w.bounds.height * (goingUp ? 0.3 : 0.7))
            at.y -= moved
            if at.y < w.bounds.height * 0.2 || at.y > w.bounds.height * 0.8 {
                ripples.devFinger(nil)
                fingerAt = nil
            } else {
                ripples.devFinger(at)
                fingerAt = at
            }
        }
        if CACurrentMediaTime() - started > 120 { report(goingUp ? "up (timeout)" : "down (timeout)"); finish() }
    }

    private func report(_ leg: String) {
        let expected = 1.0 / Double(UIScreen.main.maximumFramesPerSecond)
        let hitches = frames.filter { $0 > expected * 1.5 }
        let hitchTime = hitches.reduce(0) { $0 + ($1 - expected) }
        let total = frames.reduce(0, +)
        let cpu = Self.mainCPU()
        let perFrame = frames.isEmpty ? 0 : (cpu - cpuAtLeg) * 1000 / Double(frames.count)
        cpuAtLeg = cpu
        let lines = frames.isEmpty ? 0 : Double(TouchRippleLeaf.devBodies) / Double(frames.count)
        TouchRippleLeaf.devBodies = 0
        let line = String(format: "%@: frames=%d time=%.2fs hitches=%d hitchTime=%.0fms hitchRatio=%.1fms/s worst=%.0fms main=%.2fms/frame wetLines=%.0f/frame",
                          leg, frames.count, total, hitches.count, hitchTime * 1000,
                          total > 0 ? hitchTime * 1000 / total : 0, (frames.max() ?? 0) * 1000, perFrame, lines)
        Log.view.info("scroll stress \(line)")
        legs.append(line)
        frames = []
    }

    private func finish() {
        link?.invalidate()
        link = nil
        Self.done = true
        let out = legs.joined(separator: "\n") + "\n"
        if let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
            try? out.write(to: dir.appendingPathComponent("scroll-stress.txt"), atomically: true, encoding: .utf8)
        }
    }

    /// CPU seconds the main thread has used (it runs this, on the main thread).
    private static func mainCPU() -> Double {
        var t = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)
        return Double(t.tv_sec) + Double(t.tv_nsec) / 1e9
    }

    static func longestScrollView() -> UIScrollView? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        var best: UIScrollView?
        func walk(_ v: UIView) {
            if let s = v as? UIScrollView, s.contentSize.height > (best?.contentSize.height ?? 0), s.contentSize.width <= s.bounds.width + 1,
               onScreen(s) {
                best = s
            }
            v.subviews.forEach(walk)
        }
        windows.forEach(walk)
        return best
    }

    /// Shown, and mostly inside its window: not the page a pager keeps
    /// alive beside the one on show.
    private static func onScreen(_ v: UIView) -> Bool {
        guard let w = v.window, !v.isHidden, v.alpha > 0.01 else { return false }
        let f = v.convert(v.bounds, to: w).intersection(w.bounds)
        return !f.isNull && f.width >= w.bounds.width * 0.5
    }
}
#endif
