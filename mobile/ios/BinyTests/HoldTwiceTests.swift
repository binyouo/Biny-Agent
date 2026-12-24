import AVFoundation
import Speech
import XCTest
@testable import Biny

/// Hold to talk, twice in a row, with the real engines (no microphone: a
/// recording fed as the microphone would). Runs only when pointed at a
/// recording and the SenseVoice model:
/// TEST_RUNNER_BINY_ASR_WAV=… TEST_RUNNER_BINY_ASR_MODEL=<SenseVoice folder>.
final class HoldTwiceTests: XCTestCase {
    private func recording() throws -> [Float] {
        let env = ProcessInfo.processInfo.environment
        guard let wav = env["BINY_ASR_WAV"], let model = env["BINY_ASR_MODEL"] else { throw XCTSkip("no recording given") }
        let m = ASRModel.senseVoice
        try FileManager.default.createDirectory(at: m.directory, withIntermediateDirectories: true)
        for f in m.files where !FileManager.default.fileExists(atPath: m.path(f.name)) {
            try FileManager.default.copyItem(atPath: model + "/" + f.name, toPath: m.path(f.name))
        }
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: wav))
        let pcm = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: pcm)
        return Array(UnsafeBufferPointer(start: pcm.floatChannelData![0], count: Int(pcm.frameLength)))
    }

    /// FireRedASR, three holds in a row: each loads the model afresh and
    /// lets it go after, so memory comes back down between them. Needs
    /// BINY_ASR_WAV and BINY_FIRERED_MODEL (+ BINY_PUNCT_MODEL).
    func testFireRedIsLetGoAfterEachHold() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let wav = env["BINY_ASR_WAV"], let fr = env["BINY_FIRERED_MODEL"], let pu = env["BINY_PUNCT_MODEL"] else {
            throw XCTSkip("no FireRedASR model given")
        }
        for (m, dir) in [(ASRModel.fireRed, fr), (ASRModel.punctuation, pu)] {
            try FileManager.default.createDirectory(at: m.directory, withIntermediateDirectories: true)
            for f in m.files where !FileManager.default.fileExists(atPath: m.path(f.name)) {
                try FileManager.default.copyItem(atPath: dir + "/" + f.name, toPath: m.path(f.name))
            }
        }
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: wav))
        let pcm = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: pcm)
        let source = Array(UnsafeBufferPointer(start: pcm.floatChannelData![0], count: Int(pcm.frameLength)))
        let base = AppMemory.footprint
        for round in 1...3 {
            let p = OfflinePipe.fireRed()
            try await p.prepare(onText: { _ in })
            p.take(source)
            let words = await p.finish()
            print("HOLDTWICE firered round \(round): \(words ?? "nil") footprint \(AppMemory.footprint) MB")
            XCTAssertFalse((words ?? "").isEmpty, "round \(round)")
            p.stop()
            try await Task.sleep(for: .milliseconds(500))
            let after = AppMemory.footprint
            print("HOLDTWICE firered round \(round) after stop: \(after) MB loaded \(LocalRecognizers.isLoaded(.fireRed))")
            XCTAssertFalse(LocalRecognizers.isLoaded(.fireRed), "round \(round)")
            XCTAssertLessThan(after, base + 1200, "round \(round): the model's memory came back")
        }
    }

    /// SenseVoice is loaded for every hold and let go after it: the
    /// second and third loads read as well as the first.
    func testSenseVoiceLoadsAgainForEachHold() async throws {
        let source = try recording()
        for round in 1...3 {
            let r = Rescorer.senseVoice()
            r.begin()
            for at in stride(from: 0, to: source.count, by: 1600) {
                r.take(source[at..<min(at + 1600, source.count)])
                try await Task.sleep(for: .milliseconds(20))
            }
            let words = await r.finish(within: .seconds(10))
            print("HOLDTWICE sensevoice round \(round): \(words ?? "nil") footprint \(AppMemory.footprint) MB")
            r.stop()
            try await Task.sleep(for: .milliseconds(500))
            print("HOLDTWICE sensevoice round \(round) after stop: footprint \(AppMemory.footprint) MB loaded \(LocalRecognizers.isLoaded(.senseVoice))")
            XCTAssertNotNil(words, "round \(round)")
        }
    }

    /// Apple's analyzer as AnalyzerPipe drives it, with RescoredPipe's
    /// early return: the settling is cancelled and stop() runs while it is
    /// still going, then the next hold takes the spare made meanwhile.
    func testAppleAnalyzerTwiceWithTheSettlingCut() async throws {
        guard #available(iOS 26, *) else { throw XCTSkip("iOS 26") }
        guard SpeechTranscriber.isAvailable else { throw XCTSkip("no SpeechTranscriber here") }
        let source = try recording()
        let src = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let locale = Locale(identifier: "zh-CN")
        await AnalyzerCache.shared.prewarm()
        for round in 1...3 {
            let (analyzer, transcriber, format) = try await AnalyzerCache.shared.take(locale)
            print("HOLDTWICE apple round \(round) format \(format)")
            let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
            let converter = AVAudioConverter(from: src, to: format)!
            let results = Task { () -> String in
                var settled = AttributedString()
                do {
                    for try await r in transcriber.results where r.isFinal { settled += r.text }
                } catch { print("HOLDTWICE results error \(error)") }
                return String(settled.characters)
            }
            for at in stride(from: 0, to: source.count, by: 1600) {
                let n = min(1600, source.count - at)
                let b = AVAudioPCMBuffer(pcmFormat: src, frameCapacity: AVAudioFrameCount(n))!
                b.frameLength = AVAudioFrameCount(n)
                for i in 0..<n { b.floatChannelData![0][i] = source[at + i] }
                let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(n) * format.sampleRate / 16000) + 16)!
                nonisolated(unsafe) var fed = false
                var err: NSError?
                converter.convert(to: out, error: &err) { _, status in
                    if fed { status.pointee = .noDataNow; return nil }
                    fed = true
                    status.pointee = .haveData
                    return b
                }
                input.yield(AnalyzerInput(buffer: out))
            }
            try await analyzer.start(inputSequence: stream)
            try await Task.sleep(for: .seconds(1))
            // Let go: finish() starts settling…
            input.finish()
            let settling = Task { () -> String? in
                do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch {
                    print("HOLDTWICE finalize error \(error)")
                    return nil
                }
                return await results.value
            }
            // …SenseVoice answers first: the settling is cut and stop() runs.
            try await Task.sleep(for: .milliseconds(50))
            settling.cancel()
            results.cancel()
            Task { await analyzer.cancelAndFinishNow() }
            Task.detached(priority: .utility) { await AnalyzerCache.shared.prewarm() }
            print("HOLDTWICE apple round \(round) settled: \(await settling.value ?? "nil")")
            try await Task.sleep(for: .milliseconds(300))
            print("HOLDTWICE apple round \(round) footprint \(AppMemory.footprint) MB")
        }
    }

    /// Two holds back to back through Dictation, as the composer makes
    /// them: SenseVoice answers before Apple has settled, so stop() comes
    /// while the live recognizer's finish() is still going. The second
    /// hold is heard like the first.
    @MainActor func testTwoHoldsWithSenseVoiceAnsweringFirst() async throws {
        let source = try recording()
        let d = Dictation()
        var lives: [SlowSettlingLive] = []
        d.testPipe = {
            let live = SlowSettlingLive(source)
            lives.append(live)
            return RescoredPipe(live: live, rescorer: .senseVoice())
        }
        for round in 1...2 {
            await d.start(recordingVoice: true)
            XCTAssertEqual(d.state, .listening, "round \(round)")
            let live = try XCTUnwrap(lives.last)
            let end = Date().addingTimeInterval(10)
            while !live.fedAll, Date() < end { try await Task.sleep(for: .milliseconds(20)) }
            let (words, _) = await d.finishRecorded()
            print("HOLDTWICE dictation round \(round): \(words) stopped while settling \(live.stoppedWhileSettling)")
            XCTAssertTrue(words.contains("时间"), "round \(round): \(words)")
            XCTAssertEqual(d.state, .idle)
            XCTAssertTrue(live.stopped)
        }
    }
}

/// Apple's recognizer as RescoredPipe sees it: the microphone's audio
/// handed on from an audio thread, and a settling that takes a while.
private final class SlowSettlingLive: DictationPipe, AudioSharing, @unchecked Sendable {
    var onAudio: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private let source: [Float]
    private let lock = NSLock()
    private var settling = false
    private var _fedAll = false
    private var _stopped = false
    private var _stoppedWhileSettling = false
    var fedAll: Bool { lock.withLock { _fedAll } }
    var stopped: Bool { lock.withLock { _stopped } }
    var stoppedWhileSettling: Bool { lock.withLock { _stoppedWhileSettling } }

    init(_ source: [Float]) { self.source = source }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        onLevel(0.5)
        onText("开放")
        let onAudio = self.onAudio
        let source = self.source
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        Thread.detachNewThread { [self] in
            for at in stride(from: 0, to: source.count, by: 1600) {
                if self.stopped { return }
                let n = min(1600, source.count - at)
                let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n))!
                b.frameLength = AVAudioFrameCount(n)
                for i in 0..<n { b.floatChannelData![0][i] = source[at + i] }
                MicTee.shared.feed(b)
                onAudio?(b)
                Thread.sleep(forTimeInterval: 0.02)
            }
            self.lock.withLock { self._fedAll = true }
        }
    }

    func finish() async -> String? {
        lock.withLock { settling = true }
        defer { lock.withLock { settling = false } }
        try? await Task.sleep(for: .milliseconds(1500))
        return "开放时间"
    }

    func stop() {
        lock.withLock {
            _stopped = true
            if settling { _stoppedWhileSettling = true }
        }
    }
}

