import AVFoundation
import Observation
import Speech

/// 一次按住说话的结果：识别出的文字，以及开启「附带原声」时录下的语音（16 kHz 单声道 AAC）。
struct Dictation {
    let text: String
    let audio: URL?
}

/// 按住说话：录音期间实时转写，松开后返回最终文字。
/// 识别方式见 DictationEngine：系统识别、仅本机的系统识别，或离线模型（录音不离开手机）。
/// 离线模型按停顿分段识别：最近约 1/3 秒的音量足够低就把这一段交给模型，松开时识别剩下的部分。
@MainActor
@Observable
final class SpeechRecognizer {
    private(set) var transcript = ""
    private(set) var isRecording = false
    /// 最近一段录音的音量（0…1），按时间先后排列，供波形显示。
    private(set) var levels: [Float] = []
    static let levelCount = 40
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
    /// 判定停顿：最近这么多采样的均方根低于阈值。
    private static let pauseSamples = 5_333
    private static let pauseLevel: Float = 0.01
    /// 一段至少这么长才在停顿处提前识别，太短的留到下一段。
    private static let minimumSegment = 16_000

    /// 开始录音；没有权限或识别不可用时返回 false 并写入 error。keepAudio 为 true 时同时录下原声。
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
        levels = []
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
                let level = Self.level(of: buffer)
                Task { @MainActor in self?.receive(level: level) }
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

    /// 停止录音并等待识别补齐最后一段，返回去掉首尾空白的文字与原声文件。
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
            // 等待中的分段先识别完，再识别松开前剩下的部分。
            await decoding?.value
            let rest = Array(samples[segmentStart...])
            if !rest.isEmpty, let piece = try? await transcribe(rest) { committed = Self.join(committed, piece) }
            text = committed
        } else {
            request?.endAudio()
            // 识别结果在结束音频后还会再回调一次；短暂等待，避免丢掉最后几个字。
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

    private func receive(level: Float) {
        guard isRecording else { return }
        levels = Array((levels + [level]).suffix(Self.levelCount))
    }

    /// 均方根换算成分贝后映射到 0…1：-50 dB 以下算安静，-10 dB 以上算最响。
    nonisolated static func level(of buffer: AVAudioPCMBuffer) -> Float {
        guard let channel = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        let samples = UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))
        let rms = (samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
        return min(max((20 * log10(max(rms, 1e-6)) + 50) / 40, 0), 1)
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

    /// 中文分段直接相连；两边都是英文字母或数字时补一个空格。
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

/// 把麦克风输入转成 16 kHz 单声道浮点采样；在录音线程上调用。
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

/// 把录音写成 AAC（m4a）语音文件；写入在录音线程，结束后在主线程关闭。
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

    /// 关闭文件并返回路径；没有录到内容时删除并返回 nil。
    func close() -> URL? {
        lock.lock()
        let length = file?.length ?? 0
        file = nil
        lock.unlock()
        guard length > 0 else { try? FileManager.default.removeItem(at: url); return nil }
        return url
    }
}
