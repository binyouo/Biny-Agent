// DEBUG-only measure of an agent chat while the agent writes into it. With
// BINY_DEV_STREAM_STRESS=<seconds> the open chat is watched that long,
// BINY_DEV_STREAM_STRESS_DELAY seconds after it opened (8 by default), with
// no finger on it: every frame's duration, the main thread's CPU time, and
// how many times the chat's page and its rows were drawn again (DevPerf).
// The summary goes to the log and to Documents/stream-stress.txt, so
// builds can be compared on a headless simulator. BINY_DEV_STREAM_STRESS_
// AFTER_SCROLL=1 starts it once a ScrollStress run is done, for a chat
// whose history has been scrolled through.

#if DEBUG
import QuartzCore
import UIKit

/// Counters the chat bumps as it draws.
enum DevPerf {
    nonisolated(unsafe) static var chatBodies = 0
    nonisolated(unsafe) static var composerBodies = 0
    nonisolated(unsafe) static var rowBodies = 0
    nonisolated(unsafe) static var derived = 0
    nonisolated(unsafe) static var derivedTime: Double = 0
    nonisolated(unsafe) static var transcriptTime: Double = 0
    nonisolated(unsafe) static var appends = 0
    nonisolated(unsafe) static var items: () -> Int = { 0 }
    /// Rows drawn again, by kind: steps, assistant, user, tool.
    nonisolated(unsafe) static var kinds = [0, 0, 0, 0]

    @inline(__always) static func row(_ kind: Int) { rowBodies += 1; kinds[kind] += 1 }
    @inline(__always) static func chat() { chatBodies += 1 }
    @inline(__always) static func composer() { composerBodies += 1 }

    // What a streaming reply showed, beside what it cost (DevBenchSurface):
    // how far the reveal is, and when it last moved.
    nonisolated(unsafe) private static var revealing = false
    nonisolated(unsafe) private static var shown = 0
    nonisolated(unsafe) private static var steps: [(at: CFTimeInterval, by: Int)] = []

    static func revealBegin() { revealing = true; shown = 0; steps = [] }
    static func reveal(_ count: Int) {
        guard revealing, count > shown else { return }
        steps.append((CACurrentMediaTime(), count - shown))
        shown = count
    }
    /// `shown` is what the reader has at the end; `steps`, how many times the
    /// text moved on; `gap90`, the time between two of them, nine in ten.
    static func revealEnd() -> String {
        revealing = false
        let gaps = zip(steps.dropFirst(), steps).map { $0.at - $1.at }.sorted()
        let g = gaps.isEmpty ? 0 : gaps[min(gaps.count - 1, gaps.count * 9 / 10)]
        return String(format: "shown=%d steps=%d biggest=%d gap90=%.0fms", shown, steps.count, steps.map(\.by).max() ?? 0, g * 1000)
    }
}

@MainActor
final class StreamStress: NSObject {
    static let seconds = Double(ProcessInfo.processInfo.environment["BINY_DEV_STREAM_STRESS"] ?? "") ?? 0
    static let delay = Double(ProcessInfo.processInfo.environment["BINY_DEV_STREAM_STRESS_DELAY"] ?? "") ?? 8
    static let afterScroll = ProcessInfo.processInfo.environment["BINY_DEV_STREAM_STRESS_AFTER_SCROLL"] == "1"
    private static var running: StreamStress?

    static func startIfAsked() {
        guard seconds > 0, running == nil else { return }
        let s = StreamStress()
        running = s
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(delay))
            if afterScroll { while !ScrollStress.done { try? await Task.sleep(for: .milliseconds(200)) } }
            s.begin()
        }
    }

    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var frames: [Double] = []
    private var started: CFTimeInterval = 0
    private var cpuAt = 0.0
    private var itemsAt = 0

    private func begin() {
        DevPerf.chatBodies = 0
        DevPerf.rowBodies = 0
        DevPerf.derived = 0
        DevPerf.derivedTime = 0
        DevPerf.transcriptTime = 0
        DevPerf.appends = 0
        DevPerf.kinds = [0, 0, 0, 0]
        itemsAt = DevPerf.items()
        cpuAt = Self.mainCPU()
        started = CACurrentMediaTime()
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.add(to: .main, forMode: .common)
        link = l
        Log.view.info("stream stress: begin items=\(self.itemsAt)")
    }

    private var windows: [String] = []
    private var windowAt: (t: CFTimeInterval, cpu: Double, appends: Int, frames: Int, rows: Int) = (0, 0, 0, 0, 0)

    @objc private func tick(_ l: CADisplayLink) {
        if last > 0 { frames.append(l.timestamp - last) }
        last = l.timestamp
        let now = CACurrentMediaTime()
        // Every 5 s: how the cost goes as the chat grows.
        if windowAt.t == 0 { windowAt = (now, Self.mainCPU(), DevPerf.appends, frames.count, DevPerf.rowBodies) }
        if now - windowAt.t >= 5 {
            let cpu = (Self.mainCPU() - windowAt.cpu) * 1000, n = DevPerf.appends - windowAt.appends
            windows.append(String(format: "  window items=%d appends=%d main=%.0fms/s perAppend=%.1fms fps=%.0f rows=%d",
                                  DevPerf.items(), n, cpu / (now - windowAt.t), cpu / Double(max(n, 1)),
                                  Double(frames.count - windowAt.frames) / (now - windowAt.t), DevPerf.rowBodies - windowAt.rows))
            windowAt = (now, Self.mainCPU(), DevPerf.appends, frames.count, DevPerf.rowBodies)
        }
        if now - started >= Self.seconds { finish() }
    }

    private func finish() {
        link?.invalidate()
        link = nil
        let elapsed = CACurrentMediaTime() - started
        let expected = 1.0 / Double(UIScreen.main.maximumFramesPerSecond)
        let hitches = frames.filter { $0 > expected * 1.5 }
        let hitchTime = hitches.reduce(0) { $0 + ($1 - expected) }
        let cpu = (Self.mainCPU() - cpuAt) * 1000
        let appends = max(DevPerf.appends, 1)
        let line = String(
            format: "stream: items=%d→%d secs=%.1f frames=%d hitches=%d hitchTime=%.0fms worst=%.0fms main=%.0fms/s mainPerAppend=%.1fms appends=%d chatBodies=%d rowBodies=%d rowsPerChatBody=%.1f derived=%d derivedAvg=%.2fms steps/assistant/user/tool=%@ transcriptPerBody=%.2fms",
            itemsAt, DevPerf.items(), elapsed, frames.count, hitches.count, hitchTime * 1000, (frames.max() ?? 0) * 1000,
            cpu / elapsed, cpu / Double(appends), DevPerf.appends, DevPerf.chatBodies, DevPerf.rowBodies,
            Double(DevPerf.rowBodies) / Double(max(DevPerf.chatBodies, 1)), DevPerf.derived,
            DevPerf.derived > 0 ? DevPerf.derivedTime * 1000 / Double(DevPerf.derived) : 0,
            DevPerf.kinds.map(String.init).joined(separator: "/"),
            DevPerf.transcriptTime * 1000 / Double(max(DevPerf.chatBodies, 1)))
        Log.view.info("stream stress \(line)")
        if let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
            try? ([line] + windows).joined(separator: "\n").appending("\n").write(to: dir.appendingPathComponent("stream-stress.txt"), atomically: true, encoding: .utf8)
        }
    }

    private static func mainCPU() -> Double {
        var t = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)
        return Double(t.tv_sec) + Double(t.tv_nsec) / 1e9
    }
}
#endif
