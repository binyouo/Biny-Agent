import AVFoundation
import Observation
import Speech

/// 按住说话：录音期间实时转写，松开后返回最终文字。音频不保存，也不经过 Biny 主机。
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

    /// 开始录音；没有权限或识别不可用时返回 false 并写入 error。
    func start() async -> Bool {
        error = nil
        guard await Self.authorize() else {
            error = "需要在系统设置里允许 Biny 使用麦克风和语音识别。"
            return false
        }
        guard let recognizer, recognizer.isAvailable else {
            error = "语音识别暂时不可用。"
            return false
        }
        stop()
        transcript = ""
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            self.request = request
            let input = engine.inputNode
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
                request.append(buffer)
            }
            engine.prepare()
            try engine.start()
            task = recognizer.recognitionTask(with: request) { [weak self] result, _ in
                guard let text = result?.bestTranscription.formattedString else { return }
                Task { @MainActor in self?.transcript = text }
            }
            isRecording = true
            return true
        } catch {
            self.error = "无法开始录音：\(error.localizedDescription)"
            stop()
            return false
        }
    }

    /// 停止录音并等待识别补齐最后一段，返回去掉首尾空白的文字。
    func finish() async -> String {
        guard isRecording else { return "" }
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        // 识别结果在结束音频后还会再回调一次；短暂等待，避免丢掉最后几个字。
        try? await Task.sleep(for: .milliseconds(350))
        let text = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        stop()
        return text
    }

    func cancel() {
        stop()
        transcript = ""
    }

    private func stop() {
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        isRecording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private static func authorize() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
        guard speech else { return false }
        return await withCheckedContinuation { continuation in
            AVAudioApplication.requestRecordPermission { continuation.resume(returning: $0) }
        }
    }
}
