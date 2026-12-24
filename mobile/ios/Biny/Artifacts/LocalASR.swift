// Speech recognition on the phone, by sherpa-onnx, with models the reader
// downloads once from Settings → Voice Input. Three engines:
//
// - SenseVoice-Small (240 MB): Chinese, English, Japanese, Korean and
//   Cantonese, with punctuation. It hears a whole stretch of audio at a
//   time rather than a stream, so while the reader talks the stretch so far
//   is decoded again every moment, and a long dictation is cut at a pause.
// - Streaming Paraformer (bilingual Chinese/English, 237 MB): a true
//   streaming model, so words appear as they are spoken, the way the Doubao
//   keyboard types. It writes no punctuation, so at each pause the finished
//   sentence goes through CT-Transformer (294 MB).
// - FireRedASR-AED-L (1.7 GB): the most accurate Mandarin model here, and
//   the slowest; it is decoded like SenseVoice, in shorter stretches, and
//   punctuated like Paraformer.
//
// No number-formatting rule (sherpa-onnx's itn_zh_number.fst): it turns
// 一下 into 1下 and 第一种 into 第1种, which reads worse than 二零二六.

import AVFoundation
import Foundation
import Observation
import SherpaOnnxC
import UIKit

// MARK: - The model files

/// One model's files on Hugging Face and where they live on the phone.
struct ASRModel: Sendable, Hashable, Identifiable {
    struct File: Sendable, Hashable {
        let name: String
        let size: Int64
    }

    let id: String
    let title: String
    let repo: String
    let folder: String
    /// Smallest first: a partial download is resumed file by file, and the
    /// big file arriving last means "done".
    let files: [File]

    var downloadSize: Int64 { files.reduce(0) { $0 + $1.size } }
    var directory: URL { URL.applicationSupportDirectory.appendingPathComponent(folder, isDirectory: true) }
    func path(_ name: String) -> String { directory.appendingPathComponent(name).path }
    var isInstalled: Bool { !files.isEmpty && files.allSatisfy { FileManager.default.fileExists(atPath: path($0.name)) } }

    /// The July 2024 export: the September 2025 one drops punctuation and
    /// number formatting, and clips the first syllable.
    static let senseVoice = ASRModel(
        id: "senseVoice", title: "SenseVoice-Small",
        repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
        folder: "SenseVoice/int8-2024-07-17",
        files: [File(name: "tokens.txt", size: 315_894), File(name: "model.int8.onnx", size: 239_233_841)])

    static let paraformer = ASRModel(
        id: "paraformer", title: String(localized: "Streaming Paraformer"),
        repo: "csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en",
        folder: "Paraformer/streaming-bilingual-zh-en-int8",
        files: [File(name: "tokens.txt", size: 75_756), File(name: "decoder.int8.onnx", size: 71_664_561),
                File(name: "encoder.int8.onnx", size: 165_462_184)])

    static let fireRed = ASRModel(
        id: "fireRed", title: "FireRedASR-AED-L",
        repo: "csukuangfj/sherpa-onnx-fire-red-asr-large-zh_en-2025-02-16",
        folder: "FireRedASR/large-zh_en-int8-2025-02-16",
        files: [File(name: "tokens.txt", size: 71_448), File(name: "decoder.int8.onnx", size: 445_469_383),
                File(name: "encoder.int8.onnx", size: 1_293_430_814)])

    static let punctuation = ASRModel(
        id: "punctuation", title: String(localized: "CT-Transformer Punctuation"),
        repo: "csukuangfj/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12",
        folder: "Punctuation/ct-transformer-zh-en-2024-04-12",
        files: [File(name: "model.onnx", size: 294_372_519)])
}

/// Downloads of the model files, and what each model's state is.
@MainActor @Observable
final class ASRDownloads {
    static let shared = ASRDownloads()

    enum Status: Equatable {
        case missing
        case downloading(Double)
        case ready
        case failed(String)
    }

    private var states: [String: Status] = [:]
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]

    /// Hugging Face first, its mirror when that is out of reach.
    nonisolated private static let hosts = ["https://huggingface.co", "https://hf-mirror.com"]

    func status(_ model: ASRModel) -> Status {
        states[model.id] ?? (model.isInstalled ? .ready : .missing)
    }

    /// `quietly`: started by a dictation rather than a tap, so only on
    /// Wi-Fi (or another network that isn't metered), and a failure leaves
    /// the model missing, to be tried again by the next dictation, rather
    /// than showing an error in Settings.
    func start(_ model: ASRModel, quietly: Bool = false) {
        guard tasks[model.id] == nil, status(model) != .ready else { return }
        let session = quietly ? Self.unmetered : URLSession.shared
        states[model.id] = .downloading(0)
        tasks[model.id] = Task { [weak self] in
            do {
                try FileManager.default.createDirectory(at: model.directory, withIntermediateDirectories: true)
                var dir = model.directory
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try? dir.setResourceValues(values)
                let total = Double(max(model.downloadSize, 1))
                var done: Int64 = 0
                for file in model.files {
                    let destination = model.directory.appendingPathComponent(file.name)
                    if !FileManager.default.fileExists(atPath: destination.path) {
                        let before = done
                        try await Self.fetch(model.repo, file.name, to: destination, session: session) { fraction in
                            let overall = (Double(before) + fraction * Double(file.size)) / total
                            Task { @MainActor in
                                if case .downloading = self?.states[model.id] { self?.states[model.id] = .downloading(overall) }
                            }
                        }
                    }
                    done += file.size
                }
                self?.states[model.id] = .ready
            } catch is CancellationError {
                self?.states[model.id] = model.isInstalled ? .ready : .missing
            } catch {
                self?.states[model.id] = quietly ? (model.isInstalled ? .ready : .missing) : .failed(error.localizedDescription)
            }
            self?.tasks[model.id] = nil
        }
    }

    func cancel(_ model: ASRModel) {
        tasks[model.id]?.cancel()
    }

    func remove(_ model: ASRModel) {
        tasks[model.id]?.cancel()
        LocalRecognizers.unloadAll()
        try? FileManager.default.removeItem(at: model.directory)
        states[model.id] = .missing
    }

    /// Never over cellular or Low Data Mode.
    nonisolated private static let unmetered: URLSession = {
        let config = URLSessionConfiguration.default
        config.allowsExpensiveNetworkAccess = false
        config.allowsConstrainedNetworkAccess = false
        return URLSession(configuration: config)
    }()

    nonisolated private static func fetch(_ repo: String, _ name: String, to destination: URL, session: URLSession,
                                          progress: @escaping @Sendable (Double) -> Void) async throws {
        var lastError: Error?
        for host in hosts {
            try Task.checkCancellation()
            let url = URL(string: "\(host)/\(repo)/resolve/main/\(name)")!
            do {
                try await fetch(url, to: destination, session: session, progress: progress)
                return
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                lastError = error
            }
        }
        throw lastError ?? URLError(.cannotLoadFromNetwork)
    }

    /// A download task rather than `URLSession.download(from:)`, for its
    /// progress; the file is moved into place inside the completion
    /// handler, before the system deletes it.
    nonisolated private static func fetch(_ url: URL, to destination: URL, session: URLSession, progress: @escaping @Sendable (Double) -> Void) async throws {
        let box = TaskBox()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                let task = session.downloadTask(with: url) { file, response, error in
                    if let error {
                        c.resume(throwing: (error as? URLError)?.code == .cancelled ? CancellationError() : error)
                        return
                    }
                    guard let file, let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                        c.resume(throwing: URLError(.badServerResponse))
                        return
                    }
                    do {
                        try? FileManager.default.removeItem(at: destination)
                        try FileManager.default.moveItem(at: file, to: destination)
                        c.resume()
                    } catch {
                        c.resume(throwing: error)
                    }
                }
                box.task = task
                box.watch = task.progress.observe(\.fractionCompleted) { p, _ in progress(p.fractionCompleted) }
                task.resume()
            }
        } onCancel: {
            box.task?.cancel()
        }
    }

    private final class TaskBox: @unchecked Sendable {
        var task: URLSessionDownloadTask?
        var watch: NSKeyValueObservation?
    }
}

// MARK: - Loaded models

/// Loaded models, shared by every dictation: loading one takes a second or
/// more and hundreds of MB, so it stays until memory runs short, a model is
/// removed, or another recognizer is loaded (only one at a time, beside the
/// punctuation model). A model taken with `hold` goes as soon as the last
/// `release` of it.
enum LocalRecognizers {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: AnyObject] = [:]
    nonisolated(unsafe) private static var memoryWatch: NSObjectProtocol?

    /// Slow on first use: call off the main thread.
    static func get<T: AnyObject>(_ model: ASRModel, recognizer: Bool = true, make: () -> T?) throws -> T {
        lock.lock()
        defer { lock.unlock() }
        if let hit = cache[model.id] as? T { return hit }
        if recognizer {
            cache = cache.filter { $0.key == ASRModel.punctuation.id }
        }
        guard let made = make() else {
            throw NSError(domain: "Dictation", code: 3, userInfo: [NSLocalizedDescriptionKey:
                String(localized: "The \(model.title) model couldn't be loaded. Download it again in Settings → Voice Input.")])
        }
        cache[model.id] = made
        if memoryWatch == nil {
            memoryWatch = NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { _ in
                LocalRecognizers.unloadAll()
            }
        }
        return made
    }

    static func unloadAll() {
        lock.lock()
        cache = [:]
        lock.unlock()
    }

    /// Per model, the dictations using it now.
    nonisolated(unsafe) private static var holds: [String: Int] = [:]

    /// A dictation is about to use the model: keep it while it does.
    static func hold(_ model: ASRModel) {
        lock.withLock { holds[model.id, default: 0] += 1 }
    }

    /// The dictation is over: the model goes as soon as nothing holds it.
    static func release(_ model: ASRModel) {
        lock.withLock {
            let left = max(holds[model.id, default: 0] - 1, 0)
            holds[model.id] = left
            if left == 0 { cache[model.id] = nil }
        }
    }

    static func isLoaded(_ model: ASRModel) -> Bool {
        lock.withLock { cache[model.id] != nil }
    }
}

/// C strings for a sherpa-onnx config: the C side copies the config, so
/// they only need to live until the recognizer is made.
private final class CStrings {
    private var owned: [UnsafeMutablePointer<CChar>] = []
    func callAsFunction(_ s: String) -> UnsafePointer<CChar> {
        let p = strdup(s)!
        owned.append(p)
        return UnsafePointer(p)
    }
    deinit { owned.forEach { free($0) } }
}

/// A model that hears a whole stretch of audio at once.
final class OfflineASR: @unchecked Sendable {
    private let handle: OpaquePointer

    private init?(threads: Int32, _ configure: (inout SherpaOnnxOfflineRecognizerConfig, CStrings) -> Void) {
        let c = CStrings()
        var config = SherpaOnnxOfflineRecognizerConfig()
        config.feat_config.sample_rate = 16000
        config.feat_config.feature_dim = 80
        config.model_config.num_threads = threads
        config.model_config.provider = c("cpu")
        config.model_config.debug = 0
        config.decoding_method = c("greedy_search")
        configure(&config, c)
        guard let handle = SherpaOnnxCreateOfflineRecognizer(&config) else { return nil }
        self.handle = handle
    }

    static func senseVoice() throws -> OfflineASR {
        let m = ASRModel.senseVoice
        return try LocalRecognizers.get(m) {
            OfflineASR(threads: 2) { config, c in
                config.model_config.sense_voice.model = c(m.path("model.int8.onnx"))
                config.model_config.sense_voice.language = c("auto")
                config.model_config.sense_voice.use_itn = 1
                config.model_config.tokens = c(m.path("tokens.txt"))
            }
        }
    }

    static func fireRed() throws -> OfflineASR {
        let m = ASRModel.fireRed
        return try LocalRecognizers.get(m) {
            OfflineASR(threads: 4) { config, c in
                config.model_config.fire_red_asr.encoder = c(m.path("encoder.int8.onnx"))
                config.model_config.fire_red_asr.decoder = c(m.path("decoder.int8.onnx"))
                config.model_config.tokens = c(m.path("tokens.txt"))
            }
        }
    }

    deinit {
        SherpaOnnxDestroyOfflineRecognizer(handle)
    }

    /// FireRedASR writes English in capitals (昨天是 MONDAY TODAY IS…):
    /// lower-case an all-capital word unless it reads as an acronym (PR,
    /// E S, API), that is, up to three letters, not a common word, and not
    /// inside a run of words being lower-cased (THE DAY AFTER).
    static func lowercasingShouts(_ text: String) -> String {
        // Words and what lies between them, alternating, starting with a gap.
        var gaps = [""]
        var words: [String] = []
        for ch in text {
            if ch.isASCII, ch.isLetter {
                if words.count < gaps.count { words.append("") }
                words[words.count - 1].append(ch)
            } else {
                if gaps.count == words.count { gaps.append("") }
                gaps[gaps.count - 1].append(ch)
            }
        }
        let shouting = words.map { $0 == $0.uppercased() }
        var lower = words.indices.map { shouting[$0] && (words[$0].count >= 4 || commonShort.contains(words[$0])) }
        // Spread along a phrase: neighbours apart by spaces alone.
        var changed = true
        while changed {
            changed = false
            for i in words.indices where !lower[i] && shouting[i] {
                let joinedBefore = i > 0 && lower[i - 1] && gaps[i].allSatisfy { $0 == " " }
                let joinedAfter = i + 1 < words.count && lower[i + 1] && gaps[i + 1].allSatisfy { $0 == " " }
                if joinedBefore || joinedAfter {
                    lower[i] = true
                    changed = true
                }
            }
        }
        var out = ""
        for i in gaps.indices {
            out += gaps[i]
            if i < words.count { out += lower[i] ? words[i].lowercased() : words[i] }
        }
        return out
    }

    private static let commonShort: Set<String> = [
        "A", "I", "AN", "AM", "AS", "AT", "BE", "BY", "DO", "GO", "HE", "IF", "IN", "IS", "IT", "ME", "MY", "NO",
        "OF", "OK", "ON", "OR", "SO", "TO", "UP", "US", "WE", "AND", "ARE", "BUT", "CAN", "DID", "FOR", "GET",
        "HAS", "HOW", "ITS", "LET", "NOT", "NOW", "OUR", "OUT", "SEE", "SHE", "THE", "TOO", "TRY", "USE", "WAS",
        "WHO", "WHY", "YES", "YOU",
    ]

    /// 16 kHz mono samples in, words out.
    func transcribe(_ samples: [Float]) -> String {
        guard let stream = SherpaOnnxCreateOfflineStream(handle) else { return "" }
        defer { SherpaOnnxDestroyOfflineStream(stream) }
        samples.withUnsafeBufferPointer { buf in
            SherpaOnnxAcceptWaveformOffline(stream, 16000, buf.baseAddress, Int32(buf.count))
        }
        SherpaOnnxDecodeOfflineStream(handle, stream)
        guard let result = SherpaOnnxGetOfflineStreamResult(stream) else { return "" }
        defer { SherpaOnnxDestroyOfflineRecognizerResult(result) }
        guard let text = result.pointee.text else { return "" }
        return String(cString: text).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Punctuation for a model that writes none.
final class Punctuator: @unchecked Sendable {
    private let handle: OpaquePointer

    private init?() {
        let c = CStrings()
        var config = SherpaOnnxOfflinePunctuationConfig()
        config.model.ct_transformer = c(ASRModel.punctuation.path("model.onnx"))
        config.model.num_threads = 1
        config.model.provider = c("cpu")
        config.model.debug = 0
        guard let handle = SherpaOnnxCreateOfflinePunctuation(&config) else { return nil }
        self.handle = handle
    }

    static func shared() throws -> Punctuator {
        try LocalRecognizers.get(ASRModel.punctuation, recognizer: false) { Punctuator() }
    }

    deinit {
        SherpaOnnxDestroyOfflinePunctuation(handle)
    }

    func punctuate(_ text: String) -> String {
        guard !text.isEmpty, let out = SherpaOfflinePunctuationAddPunct(handle, text) else { return text }
        defer { SherpaOfflinePunctuationFreeText(out) }
        return String(cString: out)
    }
}

/// A streaming model: audio goes in as it arrives, words come out as they
/// are recognized, and it says where a sentence ends.
final class StreamingASR: @unchecked Sendable {
    let handle: OpaquePointer

    private init?() {
        let m = ASRModel.paraformer
        let c = CStrings()
        var config = SherpaOnnxOnlineRecognizerConfig()
        config.feat_config.sample_rate = 16000
        config.feat_config.feature_dim = 80
        config.model_config.paraformer.encoder = c(m.path("encoder.int8.onnx"))
        config.model_config.paraformer.decoder = c(m.path("decoder.int8.onnx"))
        config.model_config.tokens = c(m.path("tokens.txt"))
        config.model_config.num_threads = 2
        config.model_config.provider = c("cpu")
        config.model_config.debug = 0
        config.decoding_method = c("greedy_search")
        config.enable_endpoint = 1
        // A sentence ends at a pause of over a second after speech; a long
        // run without a pause is cut at 20 s.
        config.rule1_min_trailing_silence = 2.4
        config.rule2_min_trailing_silence = 1.2
        config.rule3_min_utterance_length = 20
        guard let handle = SherpaOnnxCreateOnlineRecognizer(&config) else { return nil }
        self.handle = handle
    }

    static func shared() throws -> StreamingASR {
        try LocalRecognizers.get(ASRModel.paraformer) { StreamingASR() }
    }

    deinit {
        SherpaOnnxDestroyOnlineRecognizer(handle)
    }
}

/// Stretches of Chinese run together; stretches of a spaced language get a
/// space between them.
private func joinStretches(_ a: String, _ b: String) -> String {
    guard !a.isEmpty else { return b }
    guard !b.isEmpty else { return a }
    let spaced = a.last.map { $0.isASCII } == true && b.first.map { $0.isASCII } == true
    return spaced ? a + " " + b : a + b
}

// MARK: - Whole-stretch pipe (SenseVoice, FireRedASR)

final class OfflinePipe: DictationPipe, @unchecked Sendable {
    private static let rate = 16000

    private let load: @Sendable () throws -> (OfflineASR, Punctuator?)
    private let unload: (@Sendable () -> Void)?
    private let tidy: @Sendable (String) -> String
    private let interval: Duration
    /// A stretch longer than this is closed at the next pause…
    private let softCut: Int
    /// …and at this length regardless (the models are trained on short clips).
    private let hardCut: Int
    private let mic = MicTap()
    private let queue = DispatchQueue(label: "com.biny.mobile.offline-asr", qos: .userInitiated)
    private let lock = NSLock()
    private var recognizer: OfflineASR?
    private var punctuator: Punctuator?
    /// The current stretch, and what is settled before it.
    private var samples: [Float] = []
    private var settled = ""
    private var decodedCount = 0
    private var decoding = false
    private var ticker: Task<Void, Never>?
    private var onText: (@Sendable (String) -> Void)?
    private var stopped = false
    private var began = false

    /// `interval` is how often the stretch so far is decoded again; a pass
    /// still running when the next is due skips it, so a slow model simply
    /// updates less often. A slow model also gets shorter stretches, so the
    /// last one, decoded after the reader stops, comes back soon.
    private init(interval: Duration, softCut: Double, hardCut: Double,
                 tidy: @escaping @Sendable (String) -> String = { $0 },
                 unload: (@Sendable () -> Void)? = nil,
                 load: @escaping @Sendable () throws -> (OfflineASR, Punctuator?)) {
        self.interval = interval
        self.unload = unload
        self.softCut = Int(softCut * Double(Self.rate))
        self.hardCut = Int(hardCut * Double(Self.rate))
        self.tidy = tidy
        self.load = load
    }

    static func senseVoice() -> OfflinePipe {
        OfflinePipe(interval: .milliseconds(600), softCut: 12, hardCut: 25) { (try OfflineASR.senseVoice(), nil) }
    }

    /// FireRedASR is held for one dictation and let go after it:
    /// onnxruntime takes about 2.4 GB to load it, and every pass grows its
    /// arena (3.2 GB after one, 3.5 GB after two) without ever giving any
    /// back, so a model kept from one dictation to the next went over the
    /// phone's memory limit on the second (Discord: Been).
    static func fireRed() -> OfflinePipe {
        OfflinePipe(interval: .milliseconds(900), softCut: 7, hardCut: 15, tidy: OfflineASR.lowercasingShouts,
                    unload: { LocalRecognizers.release(.fireRed) }) {
            LocalRecognizers.hold(.fireRed)
            return (try OfflineASR.fireRed(), try Punctuator.shared())
        }
    }

    /// For tests: a pipe over a stand-in load and unload.
    static func testing(unload: @escaping @Sendable () -> Void,
                        load: @escaping @Sendable () throws -> (OfflineASR, Punctuator?)) -> OfflinePipe {
        OfflinePipe(interval: .milliseconds(900), softCut: 7, hardCut: 15, unload: unload, load: load)
    }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        // The microphone first: audio gathers while the model loads (the
        // decoder waits for it), so the meter moves at once.
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Self.rate), channels: 1, interleaved: false)!
        try mic.start(format: format, onLevel: onLevel, onLost: onError) { [weak self] buffer in
            guard let self, let data = buffer.floatChannelData?[0] else { return }
            self.take(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength)))
        }
        do {
            try await prepare(onText: onText)
        } catch {
            mic.stop()
            throw error
        }
        guard !lock.withLock({ stopped }) else { return }
        let interval = self.interval
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                self?.tick()
            }
        }
    }

    /// Load the models. Apart from the microphone, for tests.
    func prepare(onText: @escaping @Sendable (String) -> Void) async throws {
        self.onText = onText
        let queue = self.queue
        let load = self.load
        let before = AppMemory.footprint
        // A stop() before this has nothing to let go: hold nothing.
        guard lock.withLock({ () -> Bool in
            if stopped { return false }
            began = true
            return true
        }) else { throw CancellationError() }
        let (recognizer, punctuator) = try await withCheckedThrowingContinuation { c in
            queue.async { c.resume(with: Result { try load() }) }
        }
        Log.dictation.info("Offline model ready: \(before) MB before, \(AppMemory.footprint) MB loaded")
        // Stopped while loading: stop() has let go already, behind the load.
        lock.withLock {
            guard !stopped else { return }
            self.recognizer = recognizer
            self.punctuator = punctuator
        }
    }

    /// 16 kHz audio, from the microphone or a test.
    func take<C: Collection>(_ chunk: C) where C.Element == Float {
        lock.lock()
        samples.append(contentsOf: chunk)
        lock.unlock()
    }

    private func words(_ samples: [Float]) -> String {
        guard let recognizer else { return "" }
        let text = tidy(recognizer.transcribe(samples))
        return punctuator?.punctuate(text) ?? text
    }

    /// Decode the stretch so far, unless a pass is already running.
    private func tick() {
        lock.lock()
        guard !stopped, !decoding, recognizer != nil, samples.count > decodedCount, samples.count >= Self.rate / 3 else {
            lock.unlock()
            return
        }
        decoding = true
        let snapshot = samples
        lock.unlock()
        queue.async { [weak self] in
            guard let self else { return }
            let text = self.words(snapshot)
            self.lock.lock()
            self.decoding = false
            guard !self.stopped else {
                self.lock.unlock()
                return
            }
            self.decodedCount = snapshot.count
            let cut = snapshot.count >= self.hardCut || (snapshot.count >= self.softCut && Self.endsQuiet(snapshot))
            if cut {
                self.settled = joinStretches(self.settled, text)
                self.samples.removeFirst(snapshot.count)
                self.decodedCount = 0
            }
            let shown = cut ? self.settled : joinStretches(self.settled, text)
            let onText = self.onText
            self.lock.unlock()
            onText?(shown)
        }
    }

    func finish() async -> String? {
        mic.stop()
        ticker?.cancel()
        ticker = nil
        let (snapshot, settled) = lock.withLock { (samples, self.settled) }
        guard lock.withLock({ recognizer != nil }) else { return nil }
        // Behind any pass still running, on the same queue.
        return await withCheckedContinuation { c in
            queue.async {
                let tail = snapshot.count >= Self.rate / 5 ? self.words(snapshot) : ""
                c.resume(returning: joinStretches(settled, tail))
            }
        }
    }

    func stop() {
        let unload = lock.withLock {
            stopped = true
            defer { began = false }
            return began ? self.unload : nil
        }
        mic.stop()
        ticker?.cancel()
        ticker = nil
        // Behind the load and any pass still running; the recognizer goes
        // too, or it would keep the model alive.
        queue.async { [weak self] in
            let held = AppMemory.footprint
            self?.lock.withLock {
                self?.recognizer = nil
                self?.punctuator = nil
            }
            guard let unload else { return }
            unload()
            Log.dictation.info("Offline model let go: \(held) MB while dictating, \(AppMemory.footprint) MB after")
        }
    }

    /// The last third of a second is near silence: a place to cut.
    private static func endsQuiet(_ s: [Float]) -> Bool {
        let n = rate / 3
        guard s.count > n else { return false }
        var sum: Float = 0
        for v in s[(s.count - n)...] { sum += v * v }
        return sqrt(sum / Float(n)) < 0.01
    }
}

// MARK: - Streaming pipe (Paraformer)

/// Audio is fed to the stream as it arrives, on one serial queue that owns
/// the stream and the words; each sentence is punctuated once it ends.
final class StreamingPipe: DictationPipe, @unchecked Sendable {
    private static let rate = 16000

    private let mic = MicTap()
    private let queue = DispatchQueue(label: "com.biny.mobile.streaming-asr", qos: .userInitiated)
    private let lock = NSLock()
    private var stopped = false
    // Owned by `queue`.
    private var recognizer: StreamingASR?
    private var punctuator: Punctuator?
    private var stream: OpaquePointer?
    private var settled = ""
    private var shown = ""
    private var onText: (@Sendable (String) -> Void)?

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        try await prepare(onText: onText)
        guard !lock.withLock({ stopped }) else { return }
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Self.rate), channels: 1, interleaved: false)!
        try mic.start(format: format, onLevel: onLevel, onLost: onError) { [weak self] buffer in
            guard let self, let data = buffer.floatChannelData?[0] else { return }
            self.take(Array(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength))))
        }
    }

    /// Load the models and open the stream. Apart from the microphone, for
    /// tests.
    func prepare(onText: @escaping @Sendable (String) -> Void) async throws {
        let queue = self.queue
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            queue.async {
                c.resume(with: Result {
                    let recognizer = try StreamingASR.shared()
                    self.punctuator = try Punctuator.shared()
                    guard let stream = SherpaOnnxCreateOnlineStream(recognizer.handle) else {
                        throw NSError(domain: "Dictation", code: 4, userInfo: [NSLocalizedDescriptionKey: String(localized: "Speech recognition couldn't start.")])
                    }
                    self.recognizer = recognizer
                    self.stream = stream
                    self.onText = onText
                })
            }
        }
    }

    /// 16 kHz audio, from the microphone or a test.
    func take(_ chunk: [Float]) {
        queue.async { self.feed(chunk) }
    }

    /// On `queue`: take audio, decode what is ready, and close the sentence
    /// at a pause.
    private func feed(_ chunk: [Float]) {
        guard let recognizer, let stream, !lock.withLock({ stopped }) else { return }
        chunk.withUnsafeBufferPointer { buf in
            SherpaOnnxOnlineStreamAcceptWaveform(stream, Int32(Self.rate), buf.baseAddress, Int32(buf.count))
        }
        decode(recognizer, stream)
        let text = current(recognizer, stream)
        if SherpaOnnxOnlineStreamIsEndpoint(recognizer.handle, stream) != 0 {
            if !text.isEmpty { settled = joinStretches(settled, punctuator?.punctuate(text) ?? text) }
            SherpaOnnxOnlineStreamReset(recognizer.handle, stream)
            report(settled)
        } else {
            report(joinStretches(settled, text))
        }
    }

    private func decode(_ recognizer: StreamingASR, _ stream: OpaquePointer) {
        while SherpaOnnxIsOnlineStreamReady(recognizer.handle, stream) != 0 {
            SherpaOnnxDecodeOnlineStream(recognizer.handle, stream)
        }
    }

    private func current(_ recognizer: StreamingASR, _ stream: OpaquePointer) -> String {
        guard let result = SherpaOnnxGetOnlineStreamResult(recognizer.handle, stream) else { return "" }
        defer { SherpaOnnxDestroyOnlineRecognizerResult(result) }
        guard let text = result.pointee.text else { return "" }
        return String(cString: text).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func report(_ text: String) {
        guard text != shown else { return }
        shown = text
        onText?(text)
    }

    func finish() async -> String? {
        mic.stop()
        return await withCheckedContinuation { c in
            queue.async {
                guard let recognizer = self.recognizer, let stream = self.stream else {
                    c.resume(returning: nil)
                    return
                }
                // Paraformer looks ahead: a little silence lets it emit the
                // last words before the input closes.
                let tail = [Float](repeating: 0, count: Self.rate * 4 / 5)
                tail.withUnsafeBufferPointer { buf in
                    SherpaOnnxOnlineStreamAcceptWaveform(stream, Int32(Self.rate), buf.baseAddress, Int32(buf.count))
                }
                SherpaOnnxOnlineStreamInputFinished(stream)
                self.decode(recognizer, stream)
                let text = self.current(recognizer, stream)
                let words = text.isEmpty ? self.settled : joinStretches(self.settled, self.punctuator?.punctuate(text) ?? text)
                c.resume(returning: words)
            }
        }
    }

    func stop() {
        lock.lock()
        stopped = true
        lock.unlock()
        mic.stop()
        queue.async {
            if let stream = self.stream { SherpaOnnxDestroyOnlineStream(stream) }
            self.stream = nil
            self.recognizer = nil
        }
    }
}

// MARK: - Re-reading Apple's words (the Biny engine)

enum AppMemory {
    /// What the system counts against the app (Xcode's memory gauge, and
    /// what jetsam goes by), in MB.
    static var footprint: Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS ? Int(info.phys_footprint >> 20) : -1
    }

    static func ms(_ d: Duration) -> Int {
        Int(d.components.seconds * 1000 + d.components.attoseconds / 1_000_000_000_000_000)
    }
}

/// SenseVoice reading the same audio Apple's transcriber hears, so the
/// words that are sent are SenseVoice's: on 100 clips of real speech
/// (WenetSpeech test_net and ASCEND's Mandarin–English mix) it got 8.7% of
/// the characters wrong where Apple's SpeechTranscriber got 10.7%, and
/// 15.9% against 18.5% on the mixed ones.
///
/// Apple's words stay the ones shown while the reader talks: they arrive
/// as each word is spoken. SenseVoice reads a whole stretch at once, so
/// the audio is cut at pauses and each finished stretch read while the
/// reader goes on; letting go leaves only the last stretch to read, a few
/// seconds of audio at most in the usual case. What isn't read by the
/// deadline is dropped, and Apple's words are sent instead.
///
/// The model is loaded when dictation starts and let go as soon as it ends:
/// onnxruntime holds about 900 MB for it.
final class Rescorer: @unchecked Sendable {
    typealias Reader = @Sendable ([Float]) -> String
    static let rate = 16000

    private let load: @Sendable () throws -> Reader
    private let unload: @Sendable () -> Void
    private let softCut: Int
    private let hardCut: Int
    private let pause: Int
    private let queue = DispatchQueue(label: "com.biny.mobile.rescore", qos: .userInitiated)
    private let lock = NSLock()
    // Under `lock`.
    private var reader: Reader?
    private var pending: [Float] = []
    private var quiet = 0
    private var settled = ""
    private var reading = false
    private var closed = false
    private var final: String?
    private var converter: (format: AVAudioFormat, converter: AVAudioConverter)?
    private var began = false
    // What a dictation cost, for the log: memory in MB before the model
    // and at its height, how long loading and the last stretch took.
    private var memoryBefore = 0
    private var memoryHeld = 0
    private var loadTime: Duration?
    private var tail = 0.0

    /// A stretch is closed at a pause of `pause` seconds once it is
    /// `softCut` seconds long, and at `hardCut` seconds regardless.
    /// `unload` runs once after `stop`, behind any reading still going.
    init(softCut: Double = 6, hardCut: Double = 20, pause: Double = 0.4,
         unload: @escaping @Sendable () -> Void = {},
         load: @escaping @Sendable () throws -> Reader) {
        self.softCut = Int(softCut * Double(Self.rate))
        self.hardCut = Int(hardCut * Double(Self.rate))
        self.pause = Int(pause * Double(Self.rate))
        self.load = load
        self.unload = unload
    }

    static func senseVoice() -> Rescorer {
        Rescorer(unload: { LocalRecognizers.release(.senseVoice) }) {
            LocalRecognizers.hold(.senseVoice)
            let asr = try OfflineASR.senseVoice()
            return { asr.transcribe($0) }
        }
    }

    /// Load the model, behind the microphone: audio gathers meanwhile.
    func begin() {
        let load = self.load
        let before = AppMemory.footprint
        lock.withLock {
            began = true
            memoryBefore = before
        }
        queue.async { [weak self] in
            let clock = ContinuousClock()
            let start = clock.now
            Log.dictation.info("SenseVoice: loading (\(LocalRecognizers.isLoaded(.senseVoice) ? "still loaded" : "from disk"))")
            let reader = try? load()
            let took = clock.now - start
            Log.dictation.info("SenseVoice: \(reader == nil ? "failed to load" : "ready") in \(AppMemory.ms(took)) ms, \(AppMemory.footprint) MB")
            let held = AppMemory.footprint
            guard let self else { return }
            self.lock.withLock {
                self.reader = reader
                self.loadTime = reader == nil ? nil : took
                self.memoryHeld = max(self.memoryHeld, held)
            }
            self.cutIfDue()
        }
    }

    /// Audio as the live recognizer gets it, in its format.
    func take(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        let format = buffer.format
        if format.sampleRate == Double(Self.rate), format.commonFormat == .pcmFormatFloat32, let data = buffer.floatChannelData?[0] {
            take(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength)))
            return
        }
        if format.sampleRate == Double(Self.rate), format.commonFormat == .pcmFormatInt16, let data = buffer.int16ChannelData?[0] {
            take(UnsafeBufferPointer(start: data, count: Int(buffer.frameLength)).map { Float($0) / 32768 })
            return
        }
        let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Self.rate), channels: 1, interleaved: false)!
        let converter: AVAudioConverter? = lock.withLock {
            if let c = self.converter, c.format == format { return c.converter }
            guard let made = AVAudioConverter(from: format, to: target) else { return nil }
            self.converter = (format, made)
            return made
        }
        guard let converter else { return }
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * target.sampleRate / format.sampleRate).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
        nonisolated(unsafe) var fed = false
        nonisolated(unsafe) let source = buffer
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return source
        }
        if error == nil, out.frameLength > 0, let data = out.floatChannelData?[0] {
            take(UnsafeBufferPointer(start: data, count: Int(out.frameLength)))
        }
    }

    /// 16 kHz mono audio, from `take(_ buffer:)` or a test.
    func take<C: Collection>(_ chunk: C) where C.Element == Float {
        guard !chunk.isEmpty else { return }
        var sum: Float = 0
        for v in chunk { sum += v * v }
        let loud = sqrt(sum / Float(chunk.count)) >= 0.01
        lock.withLock {
            guard !closed else { return }
            pending.append(contentsOf: chunk)
            quiet = loud ? 0 : quiet + chunk.count
        }
        cutIfDue()
    }

    /// Read the stretch so far once it is long enough and the reader has
    /// paused, one stretch at a time.
    private func cutIfDue() {
        let stretch: [Float]? = lock.withLock {
            guard !closed, !reading, reader != nil,
                  pending.count >= hardCut || (pending.count >= softCut && quiet >= pause) else { return nil }
            reading = true
            defer { pending.removeAll(keepingCapacity: true) }
            return pending
        }
        guard let stretch else { return }
        queue.async { [weak self] in
            guard let self, let reader = self.lock.withLock({ self.reader }) else { return }
            let text = reader(stretch)
            self.lock.withLock {
                self.settled = joinStretches(self.settled, text)
                self.reading = false
            }
            self.cutIfDue()
        }
    }

    /// The audio has ended: SenseVoice's words for all of it, or nil when
    /// they aren't ready within `limit` (or the model didn't load, or heard
    /// nothing). A late answer is kept for `late`.
    func finish(within limit: Duration) async -> String? {
        let tail: [Float] = lock.withLock {
            closed = true
            self.tail = Double(pending.count) / Double(Self.rate)
            return pending
        }
        return await withCheckedContinuation { (c: CheckedContinuation<String?, Never>) in
            let once = OnceResume(c)
            // Behind any stretch still being read, on the same queue.
            queue.async { [weak self] in
                guard let self else { return once.resume(nil) }
                let (reader, settled) = self.lock.withLock { (self.reader, self.settled) }
                guard let reader else { return once.resume(nil) }
                let text = joinStretches(settled, tail.count >= Self.rate / 5 ? reader(tail) : "")
                let words = Self.hasWords(text) ? text : nil
                self.lock.withLock { self.final = words }
                once.resume(words)
            }
            Task {
                try? await Task.sleep(for: limit)
                once.resume(nil)
            }
        }
    }

    /// Seconds of audio left to read when the reader let go.
    var tailSeconds: Double { lock.withLock { tail } }

    /// SenseVoice's words, if they arrived after `finish(within:)` gave up.
    var late: String? { lock.withLock { final } }

    func stop() {
        let unload = lock.withLock {
            closed = true
            pending = []
            defer { began = false }
            return began ? self.unload : nil
        }
        // Behind the load and any reading in flight; the reader goes too,
        // or it would keep the model alive.
        queue.async { [weak self] in
            let held = AppMemory.footprint
            let costs = self.map { me in
                me.lock.withLock {
                    me.reader = nil
                    return (me.memoryBefore, max(me.memoryHeld, held), me.loadTime)
                }
            }
            unload?()
            guard unload != nil, let (before, peak, loadTime) = costs else { return }
            let load = loadTime.map { "loaded in \(AppMemory.ms($0)) ms" } ?? "not loaded"
            Log.dictation.info("SenseVoice \(load); memory \(before) MB before, \(peak) MB while dictating, \(AppMemory.footprint) MB after letting it go")
        }
    }

    /// More than punctuation: SenseVoice writes "。" for a cough.
    static func hasWords(_ text: String) -> Bool {
        text.contains { $0.isLetter || $0.isNumber }
    }
}
