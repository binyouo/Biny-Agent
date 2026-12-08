import CryptoKit
import Foundation
import Observation
import SherpaOnnxC

/// 按住说话的识别方式。
enum DictationEngine: String, CaseIterable, Identifiable {
    /// 系统语音识别，可能经 Apple 服务器处理。
    case system
    /// 系统语音识别，只在手机上处理；需要系统已下载对应语言。
    case onDevice
    /// 本机离线模型（SenseVoice，中英日韩粤），录音不离开手机；首次使用需下载模型。
    case offline

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: return "系统识别"
        case .onDevice: return "系统识别 · 仅本机"
        case .offline: return "离线模型 · SenseVoice"
        }
    }

    static let key = "dictation.engine"
    static var current: DictationEngine { UserDefaults.standard.string(forKey: key).flatMap(DictationEngine.init(rawValue:)) ?? .system }
}

/// 离线识别模型：从 Hugging Face 下载（不通时换镜像），按大小与 SHA-256 校验后放在应用支持目录，不进 iCloud 备份。
@MainActor
@Observable
final class SpeechModelStore {
    enum State: Equatable { case missing, downloading(Double), ready, failed(String) }

    static let shared = SpeechModelStore()

    private struct File { let name: String; let size: Int64; let sha256: String }
    private static let repository = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
    private static let revision = "2365baeacb507f821a0c8120fcee3d484dba7a07"
    private static let hosts = ["https://huggingface.co", "https://hf-mirror.com"]
    private static let files = [
        File(name: "model.int8.onnx", size: 239_233_841, sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"),
        File(name: "tokens.txt", size: 315_894, sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc")
    ]
    /// 下载体积，设置页据此提示。
    static let downloadBytes = files.reduce(Int64(0)) { $0 + $1.size }

    private(set) var state: State = .missing
    @ObservationIgnored private var task: Task<Void, Never>?

    let directory: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("speech/sense-voice", isDirectory: true)
    }()

    var modelPath: String { directory.appendingPathComponent("model.int8.onnx").path }
    var tokensPath: String { directory.appendingPathComponent("tokens.txt").path }

    private init() {
        state = Self.files.allSatisfy { file in
            (try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent(file.name).path)[.size] as? Int64) == file.size
        } ? .ready : .missing
    }

    func download() {
        guard task == nil, state != .ready else { return }
        state = .downloading(0)
        task = Task { [weak self] in
            guard let self else { return }
            do {
                try await self.fetchAll()
                self.state = .ready
            } catch is CancellationError {
                self.state = .missing
            } catch {
                self.state = .failed(error.localizedDescription)
            }
            self.task = nil
        }
    }

    func cancel() { task?.cancel() }

    func remove() {
        task?.cancel()
        try? FileManager.default.removeItem(at: directory)
        state = .missing
    }

    private func fetchAll() async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var folder = directory
        try? folder.setResourceValues(values)
        var done: Int64 = 0
        for file in Self.files {
            let target = directory.appendingPathComponent(file.name)
            if (try? FileManager.default.attributesOfItem(atPath: target.path)[.size] as? Int64) == file.size { done += file.size; continue }
            var lastError: Error?
            for host in Self.hosts {
                do {
                    let url = URL(string: "\(host)/\(Self.repository)/resolve/\(Self.revision)/\(file.name)")!
                    let base = done
                    let temporary = try await Self.fetch(url) { [weak self] received in
                        Task { @MainActor in self?.state = .downloading(Double(base + received) / Double(Self.downloadBytes)) }
                    }
                    try Self.verify(temporary, file)
                    try? FileManager.default.removeItem(at: target)
                    try FileManager.default.moveItem(at: temporary, to: target)
                    lastError = nil
                    break
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    lastError = error
                }
            }
            if let lastError { throw lastError }
            done += file.size
        }
    }

    nonisolated private static func fetch(_ url: URL, progress: @escaping @Sendable (Int64) -> Void) async throws -> URL {
        let (downloaded, response) = try await URLSession.shared.download(from: url, delegate: DownloadProgress(progress))
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            try? FileManager.default.removeItem(at: downloaded)
            throw SpeechModelError("下载失败（HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)）。")
        }
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.moveItem(at: downloaded, to: temporary)
        return temporary
    }

    nonisolated private static func verify(_ url: URL, _ file: File) throws {
        let size = (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int64) ?? 0
        guard size == file.size else { throw SpeechModelError("\(file.name) 大小不符，已丢弃。") }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        guard digest == file.sha256 else { throw SpeechModelError("\(file.name) 校验失败，已丢弃。") }
    }
}

/// 把下载进度交给模型页面显示。
private final class DownloadProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    let report: @Sendable (Int64) -> Void
    init(_ report: @escaping @Sendable (Int64) -> Void) { self.report = report }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        report(totalBytesWritten)
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
}

struct SpeechModelError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// SenseVoice 离线识别：输入 16 kHz 单声道采样，返回文字。识别器创建一次后复用。
actor OfflineTranscriber {
    static let shared = OfflineTranscriber()
    private var recognizer: OpaquePointer?

    deinit { if let recognizer { SherpaOnnxDestroyOfflineRecognizer(recognizer) } }

    func transcribe(_ samples: [Float], model: String, tokens: String) throws -> String {
        guard !samples.isEmpty else { return "" }
        let recognizer = try loaded(model: model, tokens: tokens)
        guard let stream = SherpaOnnxCreateOfflineStream(recognizer) else { throw SpeechModelError("离线识别无法开始。") }
        defer { SherpaOnnxDestroyOfflineStream(stream) }
        samples.withUnsafeBufferPointer { buffer in
            SherpaOnnxAcceptWaveformOffline(stream, 16_000, buffer.baseAddress, Int32(buffer.count))
        }
        SherpaOnnxDecodeOfflineStream(recognizer, stream)
        guard let result = SherpaOnnxGetOfflineStreamResult(stream) else { return "" }
        defer { SherpaOnnxDestroyOfflineRecognizerResult(result) }
        return result.pointee.text.map { String(cString: $0) }?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private func loaded(model: String, tokens: String) throws -> OpaquePointer {
        if let recognizer { return recognizer }
        // C 字符串只需在创建识别器期间有效。
        let values: [String] = [model, tokens, "cpu", "auto", "greedy_search"]
        let strings = values.map { strdup($0) }
        defer { strings.forEach { free($0) } }
        var config = SherpaOnnxOfflineRecognizerConfig()
        config.feat_config.sample_rate = 16_000
        config.feat_config.feature_dim = 80
        config.model_config.sense_voice.model = UnsafePointer(strings[0])
        config.model_config.sense_voice.language = UnsafePointer(strings[3])
        config.model_config.sense_voice.use_itn = 1
        config.model_config.tokens = UnsafePointer(strings[1])
        config.model_config.num_threads = 2
        config.model_config.provider = UnsafePointer(strings[2])
        config.decoding_method = UnsafePointer(strings[4])
        guard let created = SherpaOnnxCreateOfflineRecognizer(&config) else { throw SpeechModelError("离线模型加载失败，请在设置里重新下载。") }
        recognizer = created
        return created
    }
}
