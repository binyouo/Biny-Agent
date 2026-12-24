import AVFoundation
import XCTest
@testable import Biny

/// What the on-device engines do to the words they hear.
final class LocalASRTests: XCTestCase {
    func testFireRedCapitalsAreLowerCasedButAcronymsKept() {
        XCTAssertEqual(OfflineASR.lowercasingShouts("昨天是 MONDAY TODAY IS礼拜二"), "昨天是 monday today is礼拜二")
        XCTAssertEqual(OfflineASR.lowercasingShouts("讨论一下 PR的事情"), "讨论一下 PR的事情")
        XCTAssertEqual(OfflineASR.lowercasingShouts("加了 E S是一般现在时"), "加了 E S是一般现在时", "spelled-out letters stay")
        XCTAssertEqual(OfflineASR.lowercasingShouts("用 iPhone 打开 API"), "用 iPhone 打开 API", "mixed case is left alone")
        XCTAssertEqual(OfflineASR.lowercasingShouts("THE DAY AFTER TOMORROW是星期三"), "the day after tomorrow是星期三")
        XCTAssertEqual(OfflineASR.lowercasingShouts("看 DAY 一下"), "看 DAY 一下", "a short word alone may be an acronym")
        XCTAssertEqual(OfflineASR.lowercasingShouts(""), "")
    }

    func testEveryOnDeviceEngineNamesItsModels() {
        XCTAssertEqual(DictationEngine.streaming.models, [.paraformer, .punctuation])
        XCTAssertEqual(DictationEngine.fireRed.models, [.fireRed, .punctuation])
        XCTAssertEqual(DictationEngine.senseVoice.models, [.senseVoice])
        XCTAssertTrue(DictationEngine.apple.models.isEmpty)
        XCTAssertEqual(DictationEngine.biny.models, [.senseVoice])
        XCTAssertTrue(DictationEngine.biny.usesApple)
        XCTAssertFalse(DictationEngine.senseVoice.usesApple)
        XCTAssertEqual(ASRModel.senseVoice.folder, "SenseVoice/int8-2024-07-17", "existing downloads stay where they are")
    }

    // MARK: Rescorer

    private static let rate = Rescorer.rate
    private static func loud(_ seconds: Double) -> [Float] { [Float](repeating: 0.1, count: Int(seconds * Double(rate))) }
    private static func quiet(_ seconds: Double) -> [Float] { [Float](repeating: 0, count: Int(seconds * Double(rate))) }

    /// Reads each stretch as the next of 甲, 乙, 丙…, remembering how long each was.
    private final class Labels: @unchecked Sendable {
        let lock = NSLock()
        var lengths: [Double] = []
        let delay: TimeInterval
        init(delay: TimeInterval = 0) { self.delay = delay }
        func read(_ samples: [Float]) -> String {
            if delay > 0 { Thread.sleep(forTimeInterval: delay) }
            return lock.withLock {
                lengths.append(Double(samples.count) / Double(LocalASRTests.rate))
                return ["甲", "乙", "丙", "丁"][lengths.count - 1]
            }
        }
    }

    private func loaded(_ r: Rescorer) async {
        r.begin()
        try? await Task.sleep(for: .milliseconds(50))
    }

    func testAStretchIsReadAtAPauseAndTheRestOnFinish() async {
        let labels = Labels()
        let r = Rescorer(softCut: 6, hardCut: 20, pause: 0.4) { { labels.read($0) } }
        await loaded(r)
        r.take(Self.loud(5))
        r.take(Self.quiet(0.5))
        XCTAssertTrue(labels.lengths.isEmpty, "a pause before the stretch is long enough leaves it whole")
        r.take(Self.loud(2))
        r.take(Self.quiet(0.5))
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(labels.lengths, [8], "the stretch is read at the first pause past six seconds")
        r.take(Self.loud(3))
        let words = await r.finish(within: .seconds(1))
        XCTAssertEqual(words, "甲乙")
        XCTAssertEqual(labels.lengths, [8, 3], "letting go reads only the audio after the cut")
    }

    func testALongRunWithoutAPauseIsCutAnyway() async {
        let labels = Labels()
        let r = Rescorer(softCut: 6, hardCut: 20, pause: 0.4) { { labels.read($0) } }
        await loaded(r)
        for _ in 0..<22 { r.take(Self.loud(1)) }
        let words = await r.finish(within: .seconds(1))
        XCTAssertEqual(words, "甲乙")
        XCTAssertEqual(labels.lengths, [20, 2])
    }

    func testAudioBeforeTheModelLoadsIsKept() async {
        let labels = Labels()
        let r = Rescorer { { labels.read($0) } }
        r.take(Self.loud(2))
        r.begin()
        r.take(Self.loud(1))
        let words = await r.finish(within: .seconds(1))
        XCTAssertEqual(words, "甲")
        XCTAssertEqual(labels.lengths, [3])
    }

    func testTooSlowGivesNothingInTimeButKeepsTheLateWords() async {
        let labels = Labels(delay: 0.5)
        let r = Rescorer { { labels.read($0) } }
        await loaded(r)
        r.take(Self.loud(2))
        let start = Date()
        let words = await r.finish(within: .milliseconds(100))
        XCTAssertNil(words)
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.4, "the deadline doesn't wait for the reader")
        XCTAssertNil(r.late)
        try? await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(r.late, "甲")
    }

    func testAModelThatWontLoadGivesNothing() async {
        let r = Rescorer { throw NSError(domain: "test", code: 1) }
        r.begin()
        r.take(Self.loud(2))
        let words = await r.finish(within: .seconds(1))
        XCTAssertNil(words)
    }

    func testPunctuationAloneIsNotWords() {
        XCTAssertFalse(Rescorer.hasWords("。"))
        XCTAssertFalse(Rescorer.hasWords(""))
        XCTAssertTrue(Rescorer.hasWords("好。"))
        XCTAssertTrue(Rescorer.hasWords("OK"))
    }

    func testInt16AudioAtSixteenKilohertzIsTaken() async {
        let labels = Labels()
        let r = Rescorer { { labels.read($0) } }
        await loaded(r)
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16000)!
        buffer.frameLength = 16000
        for i in 0..<16000 { buffer.int16ChannelData![0][i] = 3000 }
        r.take(buffer)
        let mic = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false)!
        let b48 = AVAudioPCMBuffer(pcmFormat: mic, frameCapacity: 48000)!
        b48.frameLength = 48000
        for i in 0..<48000 { b48.floatChannelData![0][i] = 0.1 }
        r.take(b48)
        _ = await r.finish(within: .seconds(1))
        XCTAssertEqual(labels.lengths.count, 1)
        XCTAssertEqual(labels.lengths[0], 2, accuracy: 0.05, "48 kHz audio arrives as 16 kHz")
    }

    // MARK: Letting the model go

    func testAHeldModelGoesWithTheLastRelease() throws {
        let m = ASRModel(id: "test.release", title: "", repo: "", folder: "", files: [])
        _ = try LocalRecognizers.get(m, recognizer: false) { NSObject() }
        LocalRecognizers.hold(m)
        LocalRecognizers.hold(m)
        LocalRecognizers.release(m)
        XCTAssertTrue(LocalRecognizers.isLoaded(m), "another dictation still holds it")
        LocalRecognizers.release(m)
        XCTAssertFalse(LocalRecognizers.isLoaded(m), "gone at once, no grace period")
    }

    private final class Model: @unchecked Sendable {}
    private final class Weak: @unchecked Sendable { weak var model: Model? }

    private final class Count: @unchecked Sendable {
        let lock = NSLock()
        var n = 0
        func bump() { lock.withLock { n += 1 } }
        var value: Int { lock.withLock { n } }
    }

    func testStoppingLetsTheModelGoBehindTheLastRead() async {
        let unloads = Count()
        let watch = Weak()
        let r = Rescorer(unload: { unloads.bump() }) {
            let model = Model()
            watch.model = model
            return { _ in
                _ = model
                Thread.sleep(forTimeInterval: 0.3)
                return "甲"
            }
        }
        await loaded(r)
        XCTAssertNotNil(watch.model)
        r.take(Self.loud(2))
        let words = await r.finish(within: .milliseconds(50))
        XCTAssertNil(words, "still reading")
        r.stop()
        XCTAssertEqual(unloads.value, 0, "not under the read in flight")
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(unloads.value, 1)
        XCTAssertNil(watch.model, "nothing keeps the model once dictation ends")
        XCTAssertTrue(LogStore.shared.snapshot().contains { $0.category == "dictation" && $0.message.hasPrefix("SenseVoice loaded in") },
                      "the log says what the dictation cost")
        XCTAssertEqual(r.late, "甲")
        r.stop()
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(unloads.value, 1, "once")
    }

    /// FireRedASR's pipe lets its model go once the dictation stops, so
    /// the next one starts from what a fresh load costs rather than on top
    /// of the last one's grown arena.
    func testTheOfflinePipeLetsItsModelGoOnceWhenStopped() async {
        let unloads = Count()
        let loads = Count()
        let p = OfflinePipe.testing(unload: { unloads.bump() }) {
            loads.bump()
            throw NSError(domain: "test", code: 1)
        }
        do {
            try await p.prepare(onText: { _ in })
            XCTFail("the stand-in load throws")
        } catch {}
        XCTAssertEqual(loads.value, 1)
        p.stop()
        p.stop()
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(unloads.value, 1, "once, however often it is stopped")
    }

    func testAnOfflinePipeStoppedBeforeLoadingHoldsNothing() async {
        let unloads = Count()
        let loads = Count()
        let p = OfflinePipe.testing(unload: { unloads.bump() }) {
            loads.bump()
            throw NSError(domain: "test", code: 1)
        }
        p.stop()
        do {
            try await p.prepare(onText: { _ in })
            XCTFail("a stopped pipe doesn't load")
        } catch {}
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(loads.value, 0)
        XCTAssertEqual(unloads.value, 0)
    }

    func testStoppingBeforeBeginningLetsNothingGo() async {
        let unloads = Count()
        let r = Rescorer(unload: { unloads.bump() }) { { _ in "" } }
        r.stop()
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(unloads.value, 0)
    }


    /// Apple's recognizer stand-in: settles on "apple" after `settle`.
    private final class FakeLive: DictationPipe, AudioSharing, @unchecked Sendable {
        var onAudio: (@Sendable (AVAudioPCMBuffer) -> Void)?
        let settle: Duration
        init(settle: Duration) { self.settle = settle }
        func start(onText: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Double) -> Void,
                   onError: @escaping @Sendable (String) -> Void) async throws {}
        func finish() async -> String? {
            try? await Task.sleep(for: settle)
            return "apple"
        }
        func stop() {}
    }

    private func pipe(settle: Duration, readDelay: TimeInterval) async -> (RescoredPipe, Rescorer) {
        let labels = Labels(delay: readDelay)
        let r = Rescorer { { labels.read($0) } }
        let p = RescoredPipe(live: FakeLive(settle: settle), rescorer: r)
        try? await p.start(onText: { _ in }, onLevel: { _ in }, onError: { _ in })
        try? await Task.sleep(for: .milliseconds(50))
        r.take(Self.loud(2))
        return (p, r)
    }

    func testSenseVoiceWordsAreSentWhenReadyInTime() async {
        let (p, _) = await pipe(settle: .milliseconds(500), readDelay: 0.05)
        let start = Date()
        let words = await p.finish()
        XCTAssertEqual(words, "甲")
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.4, "doesn't wait for Apple once SenseVoice has answered")
    }

    func testAppleWordsAreSentWhenSenseVoiceIsLate() async {
        let (p, _) = await pipe(settle: .milliseconds(10), readDelay: 1)
        let start = Date()
        let words = await p.finish()
        XCTAssertEqual(words, "apple")
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.6)
    }

    func testSenseVoiceMayTakeAsLongAsAppleSettles() async {
        let (p, _) = await pipe(settle: .milliseconds(800), readDelay: 0.5)
        let words = await p.finish()
        XCTAssertEqual(words, "甲", "Apple settling for longer than the deadline leaves SenseVoice the time")
    }

    func testAppleWasTheDefaultAndMovesToBinyOnce() {
        let defaults = UserDefaults(suiteName: "LocalASRTests.migrate")!
        defaults.removePersistentDomain(forName: "LocalASRTests.migrate")
        defaults.set("apple", forKey: DictationEngine.defaultsKey)
        DictationEngine.migrate(defaults)
        XCTAssertEqual(defaults.string(forKey: DictationEngine.defaultsKey), "biny")
        defaults.set("apple", forKey: DictationEngine.defaultsKey)
        DictationEngine.migrate(defaults)
        XCTAssertEqual(defaults.string(forKey: DictationEngine.defaultsKey), "apple", "choosing Apple afterwards sticks")
        defaults.removePersistentDomain(forName: "LocalASRTests.migrate")
        defaults.set("doubao", forKey: DictationEngine.defaultsKey)
        DictationEngine.migrate(defaults)
        XCTAssertEqual(defaults.string(forKey: DictationEngine.defaultsKey), "doubao")
    }

    /// The real model over a real recording, fed as the microphone would
    /// (48 kHz float, 100 ms buffers, in real time). Runs only when the
    /// test runner is pointed at a recording and the model:
    /// TEST_RUNNER_BINY_ASR_WAV=… TEST_RUNNER_BINY_ASR_MODEL=<SenseVoice folder>.
    func testSenseVoiceRereadsARealRecording() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let wav = env["BINY_ASR_WAV"], let model = env["BINY_ASR_MODEL"] else {
            throw XCTSkip("no recording given")
        }
        let m = ASRModel.senseVoice
        try FileManager.default.createDirectory(at: m.directory, withIntermediateDirectories: true)
        for f in m.files where !FileManager.default.fileExists(atPath: m.path(f.name)) {
            try FileManager.default.copyItem(atPath: model + "/" + f.name, toPath: m.path(f.name))
        }
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: wav))
        let pcm = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: pcm)
        let source = Array(UnsafeBufferPointer(start: pcm.floatChannelData![0], count: Int(pcm.frameLength)))
        let mic = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false)!

        let r = Rescorer.senseVoice()
        let loadStart = Date()
        r.begin()
        let step = 1600
        for at in stride(from: 0, to: source.count, by: step) {
            let chunk = source[at..<min(at + step, source.count)]
            let b = AVAudioPCMBuffer(pcmFormat: mic, frameCapacity: AVAudioFrameCount(chunk.count * 3))!
            b.frameLength = AVAudioFrameCount(chunk.count * 3)
            for (i, x) in chunk.enumerated() { for j in 0..<3 { b.floatChannelData![0][i * 3 + j] = x } }
            r.take(b)
            try await Task.sleep(for: .milliseconds(100))
        }
        let released = Date()
        let words = await r.finish(within: .seconds(5))
        let wait = Date().timeIntervalSince(released)
        print("BINY_ASR load-from \(loadStart) wait \(Int(wait * 1000)) ms: \(words ?? "nil")")
        r.stop()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(LocalRecognizers.isLoaded(.senseVoice), "the model goes when dictation ends")
        print("BINY_ASR " + (LogStore.shared.snapshot().last { $0.message.hasPrefix("SenseVoice") }?.message ?? "no log"))
        XCTAssertNotNil(words)
        XCTAssertTrue(words?.contains("黑白颠倒") ?? false)
        XCTAssertLessThan(wait, 0.3, "letting go reads only the tail")
    }
}
