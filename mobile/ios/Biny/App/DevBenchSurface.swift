#if DEBUG
import QuartzCore
import SwiftUI

/// BINY_DEV_SCREEN=bench: a chat measured on its own, for a phone nobody
/// has to touch. BINY_DEV_BENCH is what it runs, in order, by commas:
/// `scroll` (the whole chat to its top and back), `prose` (a reply of
/// paragraphs, a few characters at a time), `links` (the same with links in
/// it) and `burst` (a reply with a list, code and a table, in chunks at
/// uneven gaps). Each run starts from a new
/// page with the same forty turns behind it and the same reply, so two runs
/// differ only in the code. BINY_DEV_BENCH_ROUNDS runs the list that many
/// times. Every run adds a line to Documents/bench.txt as it ends; the last
/// line is DONE.
///
/// A line says what the run cost (frames, main thread, process) and beside it
/// what it showed: characters sent and shown, and how many steps they took.
/// A reply that stalls costs little.
struct DevBenchSurface: View {
    @AppEnvironment private var app
    @State private var model: ThreadModel?
    @State private var run = 0
    @State private var started = false

    var body: some View {
        NavigationStack {
            if let model { ChatView(model: model).id(run) }
        }
        .task {
            guard !started else { return }
            started = true
            UIApplication.shared.isIdleTimerDisabled = true
            await play()
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    private func play() async {
        let env = ProcessInfo.processInfo.environment
        let plan = (env["BINY_DEV_BENCH"] ?? "scroll,prose,burst").split(separator: ",").map(String.init)
        let rounds = Int(env["BINY_DEV_BENCH_ROUNDS"] ?? "") ?? 3
        DevBenchLog.reset()
        let p = ProcessInfo.processInfo
        DevBenchLog.add("device=\(DevBenchLog.machine) ios=\(UIDevice.current.systemVersion) hz=\(UIScreen.main.maximumFramesPerSecond) lowPower=\(p.isLowPowerModeEnabled) thermal=\(p.thermalState.rawValue) plan=\(plan.joined(separator: ",")) rounds=\(rounds)")
        for round in 1...max(1, rounds) {
            for step in plan {
                let m = ThreadModel(threadId: "bench", app: app)
                m.devSeed(thread: ChatThread(["id": "bench", "title": "Bench", "isGenerating": false])!,
                          messages: DevBenchScript.history.compactMap(ChatMessage.init), generating: false)
                model = m
                run += 1
                // The page opens and what it builds ahead is done.
                try? await Task.sleep(for: .seconds(3))
                let meter = DevFrameMeter()
                let name = "r\(round) \(step)"
                switch step {
                case "scroll":
                    meter.begin()
                    let far = await DevBenchScroll().run()
                    DevBenchLog.add("\(name): \(meter.end()) scrolled=\(Int(far))pt")
                default:
                    let burst = step.hasPrefix("burst")
                    let text = burst ? DevBenchScript.mixed : step == "links" ? DevBenchScript.linked : DevBenchScript.prose
                    DevPerf.revealBegin()
                    meter.begin()
                    await DevBenchScript.stream(text, burst: burst, into: m)
                    let cost = meter.end()
                    DevBenchLog.add("\(name): \(cost) sent=\(text.count) \(DevPerf.revealEnd())")
                }
            }
        }
        DevBenchLog.add("thermal=\(ProcessInfo.processInfo.thermalState.rawValue)")
        DevBenchLog.add("DONE")
    }
}

/// Documents/bench.txt, a line at a time.
@MainActor
enum DevBenchLog {
    private static let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("bench.txt")
    private static var lines: [String] = []

    static func reset() { lines = []; try? FileManager.default.removeItem(at: file) }
    static func add(_ line: String) {
        lines.append(line)
        Log.view.info("bench \(line)")
        print("BENCH \(line)")
        try? (lines.joined(separator: "\n") + "\n").write(to: file, atomically: true, encoding: .utf8)
    }

    static var machine: String {
        var u = utsname()
        uname(&u)
        return withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}

/// How long each frame of a run took, and the processor time it used.
@MainActor
final class DevFrameMeter: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var frames: [Double] = []
    private var main = 0.0, process = 0.0, started: CFTimeInterval = 0

    func begin() {
        frames.reserveCapacity(4000)
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
        main = Self.mainCPU()
        process = Self.processCPU()
        started = CACurrentMediaTime()
    }

    @objc private func tick(_ l: CADisplayLink) {
        if last > 0 { frames.append(l.timestamp - last) }
        last = l.timestamp
    }

    func end() -> String {
        link?.invalidate()
        link = nil
        let secs = CACurrentMediaTime() - started
        let budget = 1.0 / Double(UIScreen.main.maximumFramesPerSecond)
        // Frames that took more than one, two and four beats of 120 Hz.
        func over(_ beats: Double) -> Int { frames.filter { $0 > (beats + 0.5) / 120 }.count }
        let late = frames.filter { $0 > budget * 1.5 }.reduce(0) { $0 + $1 - budget }
        return String(format: "secs=%.1f fps=%.1f >8.3=%d >16.7=%d >33=%d late=%.1fms/s worst=%.1fms main=%.0fms/s process=%.0fms/s",
                      secs, Double(frames.count) / secs, over(1), over(2), over(4), late * 1000 / secs, (frames.max() ?? 0) * 1000,
                      (Self.mainCPU() - main) * 1000 / secs, (Self.processCPU() - process) * 1000 / secs)
    }

    static func mainCPU() -> Double {
        var t = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)
        return Double(t.tv_sec) + Double(t.tv_nsec) / 1e9
    }

    static func processCPU() -> Double {
        var t = timespec()
        clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t)
        return Double(t.tv_sec) + Double(t.tv_nsec) / 1e9
    }
}

/// The chat to its top and back at 3600 pt a second: a hard flick that
/// never slows. By the clock, so a late frame moves further, as a fling does.
@MainActor
final class DevBenchScroll: NSObject {
    private weak var scroll: UIScrollView?
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var up = true
    private var far = 0.0
    private var done: CheckedContinuation<Double, Never>?

    func run() async -> Double {
        guard let sv = ScrollStress.longestScrollView() else { return 0 }
        scroll = sv
        sv.contentOffset.y = bottom(sv)
        return await withCheckedContinuation { c in
            done = c
            let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
            l.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            l.add(to: .main, forMode: .common)
            link = l
        }
    }

    private func bottom(_ sv: UIScrollView) -> CGFloat {
        max(-sv.adjustedContentInset.top, sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom)
    }

    @objc private func tick(_ l: CADisplayLink) {
        guard let sv = scroll else { finish(); return }
        let dt = last > 0 ? min(0.1, l.timestamp - last) : 0
        last = l.timestamp
        let step = 3600 * dt
        let top = -sv.adjustedContentInset.top
        var y = sv.contentOffset.y + (up ? -step : step)
        var ended = false
        if up, y <= top { y = top; up = false } else if !up, y >= bottom(sv) { y = bottom(sv); ended = true }
        far += abs(y - sv.contentOffset.y)
        sv.contentOffset.y = y
        if ended { finish() }
    }

    private func finish() {
        link?.invalidate()
        link = nil
        done?.resume(returning: far)
        done = nil
    }
}

enum DevBenchScript {
    /// Sends `text` into the chat as the Mac does: a new reply, its text in
    /// `text_append` deltas, `text_done`, the end of the turn; then waits for
    /// what is still flowing in. The sizes and gaps come from a fixed seed.
    @MainActor static func stream(_ text: String, burst: Bool, into m: ThreadModel) async {
        var rng = Seeded(state: 7)
        m.handle(.local("thread_generating", ["isGenerating": true]))
        m.handle(.local("message_added", ["id": "live", "threadId": "bench", "createdAt": "2026-12-24T10:00:00Z",
                                          "message": ["role": "assistant", "parts": [["type": "text", "text": "", "state": "streaming"]]]]))
        var rest = Substring(text), seq = 0.0
        let start = ContinuousClock.now
        var due = 0
        while !rest.isEmpty {
            let n = burst ? Int.random(in: 24...110, using: &rng) : Int.random(in: 3...11, using: &rng)
            seq += 1
            m.handle(.local("message_delta", ["messageId": "live", "threadId": "bench", "deltas": [
                ["type": "text_append", "seq": .number(seq), "partIndex": 0, "text": .string(String(rest.prefix(n)))],
            ]]))
            rest = rest.dropFirst(n)
            // By the clock from the start: a loaded main thread does not
            // slow the sender down.
            due += burst ? Int.random(in: 180...620, using: &rng) : Int.random(in: 20...60, using: &rng)
            try? await Task.sleep(until: start.advanced(by: .milliseconds(due)), tolerance: .zero, clock: .continuous)
        }
        seq += 1
        m.handle(.local("message_delta", ["messageId": "live", "threadId": "bench", "deltas": [
            ["type": "text_done", "seq": .number(seq), "partIndex": 0],
        ]]))
        m.handle(.local("thread_generating", ["isGenerating": false]))
        try? await Task.sleep(for: .seconds(1))
    }

    private struct Seeded: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
    }

    /// Forty turns: a question, and an answer with prose, a list, code or a
    /// table in turn.
    static let history: [JSONValue] = (0..<40).flatMap { i -> [JSONValue] in
        let blocks = [paragraphs[i % paragraphs.count], [list, code, table, quote][i % 4], paragraphs[(i + 2) % paragraphs.count]]
        return [
            ["id": .string("u\(i)"), "threadId": "bench", "createdAt": "2026-12-24T09:00:00Z", "message": ["role": "user", "parts": [
                ["type": "text", "text": .string("第 \(i + 1) 个问题：这一步为什么要这样做？")],
            ]]],
            ["id": .string("a\(i)"), "threadId": "bench", "createdAt": "2026-12-24T09:00:10Z", "message": ["role": "assistant", "parts": [
                ["type": "text", "text": .string("### 第 \(i + 1) 步\n\n" + blocks.joined(separator: "\n\n"))],
            ]]],
        ]
    }

    static let prose = "## 先说结论\n\n" + (paragraphs + paragraphs.prefix(3)).joined(separator: "\n\n")
    static let mixed = [paragraphs[0], list, paragraphs[1], code, paragraphs[2], table, quote, paragraphs[3], list, paragraphs[4]].joined(separator: "\n\n")

    static let linked = [
        "改动已经合进主干，说明写在[发布记录](https://github.com/apple/swift/releases)里；排版部分参考了 [swift-markdown 的文档](https://www.swift.org/documentation/)，还有 https://developer.apple.com/documentation/uikit 上关于文字布局的几页，读完大概需要十分钟。",
        "A few things worth reading before the next round:\n\n- [The layout notes](https://www.w3.org/TR/css-text-3/): why a line breaks where it does, and what may move it once more words arrive\n- [Unicode line breaking](https://www.unicode.org/reports/tr14/)：中文没有空格，规则都在这里\n- <https://en.wikipedia.org/wiki/Typesetting> for the history of it",
        "**[完整的对比表](https://docs.google.com/spreadsheets)** 放在表格里，每一行都标了机型和系统版本。如果数字对不上，先看 [the issue](https://github.com/apple/swift/issues) 里的讨论，再决定要不要重跑一遍。",
    ].joined(separator: "\n\n")

    private static let paragraphs = [
        "问题出在**排版的时机**上：每来一小段文字，整段都要重新解析、重新测量、重新画一遍。文字越长，这件事越慢，而手机每一帧只有 8.3 毫秒。把 `layout` 和 `reveal` 分开以后，新文字到了才排一次版，其余时间只需要决定露出多少。",
        "The renderer keeps one layout per block. When a delta arrives it extends the last paragraph and leaves the others alone, so the cost follows the size of the change and not the size of the reply. A frame in between only moves the edge of what is visible, which is cheap enough to run at the display's own rate.",
        "这里有一个容易忽略的细节：中文没有空格，换行的位置由标点和字宽决定，末尾多一个「，」就可能让上一行最后一个字挪到下一行。所以**不能**只量新增的那一截，要从这一段的开头重新断行，但前面已经写完的段落完全不用动。",
        "We also checked what happens when the network stalls. The text that has arrived keeps flowing at an even pace and then waits; when the next chunk lands it speeds up a little, never enough to look like a jump. Nothing is lost, and the *final* text is the same one the server stored.",
        "最后是收尾。回复写完以后，这一段会换成平时看到的样子，可以长按选字、点开链接、复制代码。换的那一刻位置和字形必须完全一致，否则读的人会看到文字跳一下。我们用逐像素比较来保证这一点，中文、英文、混排各跑一遍。",
    ]
    private static let list = "需要改的地方有这几处：\n\n- **解析**：只解析还在写的那一段，前面的结果直接复用\n- **排版**：同一段文字、同一个宽度只排一次\n- **绘制**：已经露出的行不再重画\n- 行高变化时才通知列表，每多一行通知一次"
    private static let code = "```swift\nfunc reveal(to count: Int, at now: CFTimeInterval) {\n    guard count > shown else { return }\n    let line = lines.last { $0.start <= count }\n    mask.frame = line.map { $0.rect(upTo: count) } ?? .zero\n    shown = count\n}\n```"
    private static let table = "| 场景 | 改前 | 改后 |\n| --- | --- | --- |\n| 快速滚动 | 7.2 ms | 5.1 ms |\n| 流式输出 | 9.8 ms | 2.4 ms |\n| 打开对话 | 31 ms | 28 ms |"
    private static let quote = "> 滚动时掉一帧，人会觉得卡；文字晚出来一帧，没有人看得出来。先保证前一件事。"
}
#endif
