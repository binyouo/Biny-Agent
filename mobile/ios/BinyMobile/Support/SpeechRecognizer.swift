import AVFoundation
import Observation
import Speech

struct Dictation {
    let text: String
    let audio: URL?
}

@MainActor
@Observable
final class SpeechRecognizer {
    private(set) var transcript = ""
    private(set) var isRecording = false
    var error: String?
    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")) ?? SFSpeechRecognizer()
    @ObservationIgnored private var mode = DictationEngine.system
    @ObservationIgnored private var samples: [Float] = []
    @ObservationIgnored private var segmentStart = 0
    @ObservationIgnored private var committed = ""
    @ObservationIgnored private var decoding: Task<Void, Never>?
    @ObservationIgnored private var note: VoiceNoteWriter?

    private static let sampleRate = 16_000.0
    private static let pauseSamples = 5_333
    private static let pauseLevel: Float = 0.01
    private static let minimumSegment = 16_000

    func start(keepAudio: Bool = false) async -> Bool {
        error = nil
        mode = DictationEngine.current
        guard await Self.authorize(speech: mode != .offline) else {
            error = mode == .offline ? "需要在系统设置里允许 Biny 使用麦克风。" : "需要在系统设置里允许 Biny 使用麦克风和语音识别。"
            return false
        }
        if mode == .offline, SpeechModelStore.shared.state != .ready {
            error = "离线识别模型还没下载，请在设置的「语音」里下载，或换用系统识别。"
            return false
        }
        if mode != .offline {
            guard let recognizer, recognizer.isAvailable else { error = "语音识别暂时不可用。"; return false }
            if mode == .onDevice, !recognizer.supportsOnDeviceRecognition {
                error = "这台手机暂不支持仅本机识别中文，可以在设置里换用系统识别或离线模型。"
                return false
            }
        }
        stop()
        transcript = ""
        samples = []
        segmentStart = 0
        committed = ""
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            let needsSamples = mode == .offline || keepAudio
            let resampler = needsSamples ? Resampler(from: format) : nil
            note = keepAudio ? try VoiceNoteWriter() : nil
            let writer = note
            var request: SFSpeechAudioBufferRecognitionRequest?
            if mode != .offline {
                let speech = SFSpeechAudioBufferRecognitionRequest()
                speech.shouldReportPartialResults = true
                speech.requiresOnDeviceRecognition = mode == .onDevice
                request = speech
            }
            self.request = request
            let offline = mode == .offline
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                request?.append(buffer)
                guard let resampler, let converted = resampler.convert(buffer) else { return }
                writer?.write(converted)
                guard offline, let channel = converted.floatChannelData?[0] else { return }
                let chunk = Array(UnsafeBufferPointer(start: channel, count: Int(converted.frameLength)))
                Task { @MainActor in self?.receive(chunk) }
            }
            engine.prepare()
            try engine.start()
            if let request, let recognizer {
                task = recognizer.recognitionTask(with: request) { [weak self] result, _ in
                    guard let text = result?.bestTranscription.formattedString else { return }
                    Task { @MainActor in self?.transcript = text }
                }
            }
            isRecording = true
            return true
        } catch {
            self.error = "无法开始录音：\(error.localizedDescription)"
            stop()
            return false
        }
    }

    func finish() async -> Dictation {
        guard isRecording else { return Dictation(text: "", audio: nil) }
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        let audio = note?.close()
        note = nil
        var text: String
        if mode == .offline {
            await decoding?.value
            let rest = Array(samples[segmentStart...])
            if !rest.isEmpty, let piece = try? await transcribe(rest) { committed = Self.join(committed, piece) }
            text = committed
        } else {
            request?.endAudio()
            try? await Task.sleep(for: .milliseconds(350))
            text = transcript
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        stop()
        return Dictation(text: text, audio: audio)
    }

    func cancel() {
        if let url = note?.close() { try? FileManager.default.removeItem(at: url) }
        note = nil
        stop()
        transcript = ""
    }

    private func receive(_ chunk: [Float]) {
        guard isRecording, mode == .offline else { return }
        samples.append(contentsOf: chunk)
        guard decoding == nil, samples.count - segmentStart >= Self.minimumSegment, samples.count >= Self.pauseSamples else { return }
        let tail = samples[(samples.count - Self.pauseSamples)...]
        let level = (tail.reduce(Float(0)) { $0 + $1 * $1 } / Float(tail.count)).squareRoot()
        guard level < Self.pauseLevel else { return }
        let segment = Array(samples[segmentStart...])
        segmentStart = samples.count
        decoding = Task { [weak self] in
            guard let self else { return }
            if let piece = try? await self.transcribe(segment) {
                self.committed = Self.join(self.committed, piece)
                self.transcript = self.committed
            }
            self.decoding = nil
        }
    }

    private func transcribe(_ segment: [Float]) async throws -> String {
        let store = SpeechModelStore.shared
        return try await OfflineTranscriber.shared.transcribe(segment, model: store.modelPath, tokens: store.tokensPath)
    }

    private static func join(_ left: String, _ right: String) -> String {
        guard let last = left.last, let first = right.first else { return left + right }
        return last.isASCII && last.isLetter && first.isASCII && (first.isLetter || first.isNumber) ? "\(left) \(right)" : left + right
    }

    private func stop() {
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        decoding?.cancel()
        decoding = nil
        request = nil
        task = nil
        isRecording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private static func authorize(speech: Bool) async -> Bool {
        if speech {
            let allowed = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
            }
            guard allowed else { return false }
        }
        return await withCheckedContinuation { continuation in
            AVAudioApplication.requestRecordPermission { continuation.resume(returning: $0) }
        }
    }
}

private final class Resampler: @unchecked Sendable {
    static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
    private let converter: AVAudioConverter?
    private let ratio: Double

    init(from input: AVAudioFormat) {
        converter = AVAudioConverter(from: input, to: Self.format)
        ratio = Self.format.sampleRate / input.sampleRate
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32) else { return nil }
        var consumed = false
        var failure: NSError?
        converter.convert(to: output, error: &failure) { _, status in
            if consumed { status.pointee = .noDataNow; return nil }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        return failure == nil && output.frameLength > 0 ? output : nil
    }
}

private final class VoiceNoteWriter: @unchecked Sendable {
    let url: URL
    private var file: AVAudioFile?
    private let lock = NSLock()

    init() throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000
        ], commonFormat: .pcmFormatFloat32, interleaved: false)
    }

    func write(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        try? file?.write(from: buffer)
    }

    func close() -> URL? {
        lock.lock()
        let length = file?.length ?? 0
        file = nil
        lock.unlock()
        guard length > 0 else { try? FileManager.default.removeItem(at: url); return nil }
        return url
    }
}
