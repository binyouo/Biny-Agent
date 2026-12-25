// Speak, and the words are typed on the Mac. Typing is the slow part of
// driving a desktop from a phone, so the keyboard bar and the full-screen
// page both carry a microphone: tap it, talk, watch the words appear in
// the pill, tap send (or the microphone again) and they land in whatever
// has focus on the Mac, through the same `text` input a typed message
// uses. The agent chat's composer takes the words the same way.
//
// The engines, picked in Settings → Voice Input (DictationEngine):
// Biny's, the default, which shows Apple's words as they come and sends
// SenseVoice's reading of the same audio (RescoredPipe, Rescorer);
// Apple's, in the phone's own language (SpeechAnalyzer on iOS 26 and later,
// on the device with no model to ship, SFSpeechRecognizer before it);
// SenseVoice, streaming Paraformer and FireRedASR, run locally by
// sherpa-onnx once their models are downloaded (LocalASR.swift); and
// Doubao, Volcengine's streaming recognizer, with the reader's own keys
// (DoubaoASR.swift).

import AVFoundation
import Observation
import Speech
import SwiftUI

@MainActor @Observable
final class Dictation {
    enum State: Equatable {
        case idle
        case starting
        case listening
        /// Stopped listening; the engine is settling the last words.
        case finishing
        case failed(String)
    }

    private(set) var state: State = .idle {
        didSet { if state != oldValue { ChristmasMusic.shared.refresh() } }
    }
    /// The words so far, revised as recognition catches up.
    private(set) var transcript = ""
    /// Loudness of the last stretch of audio, 0…1, for the meter.
    private(set) var level: Double = 0

    var isActive: Bool { state == .starting || state == .listening || state == .finishing }
    /// The last start failed because the microphone (or speech
    /// recognition) is turned off for Biny in Settings.
    private(set) var accessDenied = false

    @ObservationIgnored private var pipe: (any DictationPipe)?
    /// Bumped by every start and cancel: a start that awaited the
    /// permission prompt while a hold was let go must not open the
    /// microphone afterwards.
    @ObservationIgnored private var attempt = 0
    @ObservationIgnored private var sample: Task<Void, Never>?
    /// The pipe's start() has returned. The meter goes live earlier, on
    /// the microphone's first audio, while the recognizer may still be
    /// loading behind it.
    @ObservationIgnored private var ready = false
    @ObservationIgnored nonisolated(unsafe) private var observers: [NSObjectProtocol] = []
    /// Tests: a pipe in place of the chosen engine (no permission asked).
    @ObservationIgnored var testPipe: (() -> any DictationPipe)?
    @ObservationIgnored var startTimeout: Duration = .seconds(12)
    /// The audio being kept as a voice message (`start(recordingVoice:)`).
    @ObservationIgnored private var recorder: VoiceNoteRecorder?
    #if DEBUG
    /// The sample dictation stands in a recording too (no microphone).
    @ObservationIgnored private var sampleRecords = false
    #endif
    @ObservationIgnored var settleTimeout: Duration = .seconds(3)

    /// Every dictation alive, for `anyActive`.
    private static let all = NSHashTable<Dictation>.weakObjects()

    /// Some dictation has the microphone (or is about to): reading aloud
    /// (VoiceOut) must not take the audio session from it.
    static var anyActive: Bool { all.allObjects.contains { $0.isActive } }

    init() {
        Self.all.add(self)
        // A call, Siri or another app taking the microphone stops the
        // engine under us; without this the pill sat "listening" to
        // nothing and the next tap was ignored as already active.
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                guard raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
                MainActor.assumeIsolated { self?.lost(String(localized: "Stopped: a call or another app took the microphone.")) }
            },
            center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                if #available(iOS 26, *) { Task { await AnalyzerCache.shared.reset() } }
                MainActor.assumeIsolated { self?.lost(String(localized: "The phone's audio restarted. Try again.")) }
            },
        ]
    }

    deinit {
        for o in observers { NotificationCenter.default.removeObserver(o) }
    }

    // MARK: Lifecycle

    /// `recordingVoice`: also keep the audio, for a voice message
    /// (`finishRecorded`). The recognizer hears exactly the same.
    func start(recordingVoice: Bool = false) async {
        guard !isActive else { return }
        // Talking over her reading stops it, and any voice message playing;
        // the session goes to the microphone.
        VoiceOut.shared.stop()
        VoiceNotePlayer.shared.stop()
        stopSample()
        discardRecorder()
        transcript = ""
        level = 0
        accessDenied = false
        ready = false
        state = .starting
        attempt &+= 1
        let mine = attempt
        watchStart(mine)
        let engine = DictationEngine.current
        // Asking again is a round trip through the permission daemon on
        // every tap; once granted, a status read is enough.
        let allowed = testPipe != nil || Self.authorized(speech: engine.usesApple) ? true : await Self.authorize(speech: engine.usesApple)
        guard mine == attempt else { return }
        guard allowed else {
            accessDenied = true
            state = .failed(engine.usesApple
                ? String(localized: "Allow Biny to use the microphone and speech recognition in Settings.")
                : String(localized: "Allow Biny to use the microphone in Settings."))
            return
        }
        let pipe: any DictationPipe
        if let testPipe {
            pipe = testPipe()
        } else if engine.usesApple {
            guard let live = await Self.applePipe() else {
                guard mine == attempt else { return }
                state = .failed(String(localized: "Speech recognition isn't available right now."))
                return
            }
            guard mine == attempt else { return }
            if engine == .biny, Self.canRescore {
                pipe = RescoredPipe(live: live, rescorer: .senseVoice())
            } else {
                pipe = live
                // The Biny engine before its model is here: Apple's words
                // alone, and the model fetched on Wi-Fi meanwhile.
                if engine == .biny, !ASRModel.senseVoice.isInstalled { ASRDownloads.shared.start(.senseVoice, quietly: true) }
            }
        } else if let missing = engine.models.first(where: { !$0.isInstalled }) {
            state = .failed(String(localized: "Download the \(missing.title) model in Settings → Voice Input."))
            return
        } else if engine == .senseVoice {
            pipe = OfflinePipe.senseVoice()
        } else if engine == .streaming {
            pipe = StreamingPipe()
        } else if engine == .fireRed {
            pipe = OfflinePipe.fireRed()
        } else if engine == .doubao {
            guard let keys = DoubaoKeys.load() else {
                state = .failed(String(localized: "Add your Doubao keys in Settings → Voice Input."))
                return
            }
            pipe = DoubaoPipe(keys: keys)
        } else {
            state = .failed(String(localized: "Speech recognition isn't available right now."))
            return
        }
        self.pipe = pipe
        // Where a dictation got to, in the log that survives a relaunch: a
        // crash on the phone often comes back with no crash log at all.
        Log.dictation.info("Dictation \(mine): \(engine.rawValue), \(String(describing: type(of: pipe)))\(recordingVoice ? ", recording" : ""), \(AppMemory.footprint) MB")
        if recordingVoice, let r = try? VoiceNoteRecorder() {
            recorder = r
            MicTee.shared.attach(r)
        }
        do {
            try await pipe.start(
                onText: { [weak self] text in Task { @MainActor in self?.transcript = text } },
                onLevel: { [weak self] level in
                    Task { @MainActor in
                        guard let self, self.pipe === pipe else { return }
                        self.level = level
                        // The microphone is open: the meter and the clock
                        // answer now.
                        if self.state == .starting { self.state = .listening }
                    }
                },
                onError: { [weak self] message in
                    Task { @MainActor in
                        guard let self, self.pipe === pipe, self.isActive else { return }
                        self.pipe = nil
                        self.discardRecorder()
                        self.state = .failed(message)
                    }
                }
            )
        } catch {
            pipe.stop()
            if self.pipe === pipe {
                self.pipe = nil
                discardRecorder()
                state = .failed(error.localizedDescription)
            }
            return
        }
        // start() may have been cancelled meanwhile.
        if self.pipe === pipe {
            ready = true
            if state == .starting { state = .listening }
        }
    }

    /// Stop listening and hand back what was heard, once the engine has
    /// settled the last words. Empty if dictation was cancelled meanwhile.
    func finish() async -> String { await finishRecorded().text }

    /// `finish()`, and the voice message recorded alongside (when started
    /// with `recordingVoice`): nil when nothing was heard or nothing kept.
    func finishRecorded() async -> (text: String, voice: VoiceRecording?) {
        // Let go while the recognizer was still loading behind an open
        // microphone: give it a moment to take the audio it has buffered.
        let mine = attempt
        let rec = recorder
        func dropped() -> (text: String, voice: VoiceRecording?) {
            if let rec, recorder === rec { discardRecorder() }
            return ("", nil)
        }
        #if DEBUG
        let sampled = sample != nil && sampleRecords
        #endif
        var waited = 0
        while state == .listening, !ready, pipe != nil, waited < 100 {
            try? await Task.sleep(for: .milliseconds(30))
            waited += 1
        }
        guard mine == attempt else { return dropped() }
        if state == .listening, ready, let pipe {
            state = .finishing
            // A recognizer that never settles must not hold the words (or
            // the next start) hostage: after a few seconds, keep what was shown.
            let settled = await Self.settle(pipe, within: settleTimeout)
            guard self.pipe === pipe, state == .finishing else { return dropped() }
            if let settled { transcript = settled }
        }
        let text = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        // The microphone has stopped feeding it; cancel() must not throw it away.
        let kept = recorder
        recorder = nil
        if let kept { MicTee.shared.detach(kept) }
        cancel()
        #if DEBUG
        if sampled, !text.isEmpty { return (text, await VoiceNoteRecorder.sample()) }
        #endif
        guard let kept else { return (text, nil) }
        guard !text.isEmpty else {
            kept.discard()
            return (text, nil)
        }
        return (text, await kept.finish())
    }

    private func discardRecorder() {
        guard let r = recorder else { return }
        recorder = nil
        MicTee.shared.detach(r)
        r.discard()
    }

    func cancel() {
        attempt &+= 1
        stopSample()
        discardRecorder()
        pipe?.stop()
        pipe = nil
        state = .idle
        transcript = ""
        level = 0
    }

    func dismissFailure() {
        if case .failed = state { state = .idle }
        accessDenied = false
    }

    /// The audio went away under an active dictation.
    private func lost(_ message: String) {
        guard isActive, sample == nil else { return }
        attempt &+= 1
        discardRecorder()
        pipe?.stop()
        pipe = nil
        transcript = ""
        level = 0
        state = .failed(message)
    }

    /// A start that hasn't got the microphone going in a while is stuck
    /// (a hung permission or model request): fail it, so the next tap
    /// starts afresh instead of being ignored as already active.
    private func watchStart(_ mine: Int) {
        let timeout = startTimeout
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: timeout)
            guard let self, self.attempt == mine, !self.ready, self.isActive, self.level == 0 else { return }
            self.lost(String(localized: "Dictation didn't start. Try again."))
        }
    }

    nonisolated private static func settle(_ pipe: any DictationPipe, within limit: Duration) async -> String? {
        await withCheckedContinuation { (c: CheckedContinuation<String?, Never>) in
            let once = OnceResume(c)
            Task { once.resume(await pipe.finish()) }
            Task {
                try? await Task.sleep(for: limit)
                once.resume(nil)
            }
        }
    }

    /// Apple's recognizer: SpeechAnalyzer on iOS 26 and later,
    /// SFSpeechRecognizer before it.
    private static func applePipe() async -> (any DictationPipe & AudioSharing)? {
        if #available(iOS 26, *), SpeechTranscriber.isAvailable, let locale = await AnalyzerCache.shared.locale() {
            return AnalyzerPipe(locale: locale)
        }
        if let recognizer = recognizer(), recognizer.isAvailable { return AudioPipe(recognizer: recognizer) }
        return nil
    }

    /// SenseVoice can re-read Apple's words: its model is here, and the
    /// phone has the memory for it (about 900 MB while dictating; phones
    /// with 6 GB report a little under it).
    nonisolated static var canRescore: Bool {
        ASRModel.senseVoice.isInstalled && ProcessInfo.processInfo.physicalMemory >= 5 << 30
    }

    /// Get the chosen engine ready before the first tap, so pressing the
    /// microphone opens it at once: Apple's transcriber with its model
    /// loaded and an analyzer prepared, or a local model loaded. Only for
    /// a reader who has already allowed dictation: it never prompts, and
    /// never fetches a model nobody asked for.
    static func prewarm() {
        // Authorization and model-file checks touch TCC and the filesystem; run
        // off the main thread so switching chats never stalls on ComposerView.onAppear.
        Task.detached(priority: .utility) {
            let engine = DictationEngine.current
            guard authorized(speech: engine.usesApple) else { return }
            switch engine {
            case .apple, .biny:
                if #available(iOS 26, *), SpeechTranscriber.isAvailable {
                    await AnalyzerCache.shared.prewarm()
                }
            case .fireRed:
                // Loaded for each dictation and let go after it (OfflinePipe.fireRed):
                // 2.4 GB kept idle would leave the dictation no room.
                break
            case .senseVoice, .streaming:
                guard !engine.models.isEmpty, engine.models.allSatisfy(\.isInstalled) else { return }
                switch engine {
                case .senseVoice: _ = try? OfflineASR.senseVoice()
                default: _ = try? StreamingASR.shared(); _ = try? Punctuator.shared()
                }
            case .doubao:
                break
            }
        }
    }

    // MARK: Setup

    nonisolated private static func authorized(speech: Bool) -> Bool {
        (!speech || SFSpeechRecognizer.authorizationStatus() == .authorized)
            && AVAudioApplication.shared.recordPermission == .granted
    }

    /// Nonisolated on purpose: the TCC reply arrives on a background
    /// queue, and a closure created inside a main-actor method would be
    /// inferred main-actor and trip the executor check (crashed in 1.47).
    nonisolated private static func authorize(speech: Bool) async -> Bool {
        if speech {
            let allowed: Bool = await withCheckedContinuation { c in
                SFSpeechRecognizer.requestAuthorization { @Sendable status in
                    c.resume(returning: status == .authorized)
                }
            }
            guard allowed else { return false }
        }
        return await AVAudioApplication.requestRecordPermission()
    }

    /// The phone's language when Apple recognizes it, otherwise English.
    private static func recognizer() -> SFSpeechRecognizer? {
        let supported = SFSpeechRecognizer.supportedLocales()
        let wanted = Locale.preferredLanguages.map(Locale.init(identifier:)) + [Locale.current]
        for l in wanted {
            if let r = SFSpeechRecognizer(locale: l), supported.contains(where: { $0.identifier == l.identifier }) { return r }
            // "zh-Hans-CN" asks for "zh-CN"; match on language + region.
            if let match = supported.first(where: { $0.language.languageCode == l.language.languageCode && $0.region == l.region }),
               let r = SFSpeechRecognizer(locale: match) { return r }
        }
        return SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    }

    /// The phone's first language the on-device transcriber knows,
    /// otherwise English.
    @available(iOS 26, *)
    nonisolated static func analyzerLocale() async -> Locale? {
        let wanted = Locale.preferredLanguages.map(Locale.init(identifier:)) + [Locale.current]
        for l in wanted {
            if let match = await SpeechTranscriber.supportedLocale(equivalentTo: l) { return match }
        }
        return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
    }

    #if DEBUG
    /// A listening pill with words arriving, for screenshot runs on a
    /// simulator that has no microphone.
    func startSample(_ text: String = "帮我把这个页面的标题改成深色模式下也能看清", recordingVoice: Bool = false) {
        cancel()
        sampleRecords = recordingVoice
        state = .listening
        sample = Task { @MainActor [weak self] in
            var shown = 0
            var tick = 0
            while !Task.isCancelled {
                if shown < text.count, tick % 3 == 0 {
                    shown += 1
                    self?.transcript = String(text.prefix(shown))
                }
                self?.level = 0.25 + 0.6 * abs(sin(Double(tick) * 0.7)) * (shown < text.count ? 1 : 0.2)
                tick += 1
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }
    #endif

    private func stopSample() {
        sample?.cancel()
        sample = nil
    }
}

/// Resumes a continuation with whichever answer comes first.
final class OnceResume: @unchecked Sendable {
    private let lock = NSLock()
    private var c: CheckedContinuation<String?, Never>?
    init(_ c: CheckedContinuation<String?, Never>) { self.c = c }
    func resume(_ value: String?) {
        let pending = lock.withLock { () -> CheckedContinuation<String?, Never>? in
            defer { c = nil }
            return c
        }
        pending?.resume(returning: value)
    }
}

/// What Apple's transcriber needs before it can take audio, worked out
/// once instead of on every tap: the language, its model on the phone,
/// the audio format, and a spare analyzer already prepared for the next
/// dictation (its model kept loaded for the life of the app). Building
/// these per tap is what kept the pill on "Starting…" for a second or more.
@available(iOS 26, *)
actor AnalyzerCache {
    static let shared = AnalyzerCache()

    private var cachedLocale: Locale?
    private var installed: Set<String> = []
    private var formats: [String: AVAudioFormat] = [:]
    private var spare: (locale: Locale, analyzer: SpeechAnalyzer, transcriber: SpeechTranscriber)?
    private var warming: Task<Void, Never>?

    func locale() async -> Locale? {
        if let cachedLocale { return cachedLocale }
        let found = await Dictation.analyzerLocale()
        cachedLocale = found
        return found
    }

    /// The audio format, if a dictation in this language has been set up before.
    func format(for locale: Locale) -> AVAudioFormat? { formats[locale.identifier] }

    /// A transcriber and its analyzer, ready for audio: the spare when
    /// there is one, otherwise made now.
    func take(_ locale: Locale) async throws -> (SpeechAnalyzer, SpeechTranscriber, AVAudioFormat) {
        await acquire()
        defer { release() }
        if let s = spare, s.locale == locale, let format = formats[locale.identifier] {
            spare = nil
            return (s.analyzer, s.transcriber, format)
        }
        return try await make(locale)
    }

    /// A dictation let go before it used its analyzer: the next one takes it.
    func giveBack(_ locale: Locale, _ analyzer: SpeechAnalyzer, _ transcriber: SpeechTranscriber) {
        keep(locale, analyzer, transcriber)
    }

    func prewarm() async {
        if let warming { return await warming.value }
        let task = Task {
            await self.acquire()
            defer { self.release() }
            guard self.spare == nil, let locale = await self.locale(),
                  let made = try? await self.make(locale) else { return }
            self.keep(locale, made.0, made.1)
        }
        warming = task
        await task.value
        warming = nil
    }

    /// The phone's audio was reset; what was prepared against it is stale.
    func reset() {
        spare = nil
        formats = [:]
    }

    private func keep(_ locale: Locale, _ analyzer: SpeechAnalyzer, _ transcriber: SpeechTranscriber) {
        if spare == nil { spare = (locale, analyzer, transcriber) }
    }

    // One analyzer is made at a time. The actor lets a second caller in at
    // every await, and a hold let go mid-setup (its stop prewarms) or the
    // composer's prewarm racing the first hold had two installing the
    // language's model and preparing analyzers at once: TestFlight
    // AIKHIKIoM9 and APosvPJZ, right after dictation was first allowed.
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    private func acquire() async {
        guard busy else {
            busy = true
            return
        }
        // Woken by release(), which hands the turn over with busy still set.
        await withCheckedContinuation { waiters.append($0) }
    }

    private func release() {
        if waiters.isEmpty { busy = false } else { waiters.removeFirst().resume() }
    }

    private func make(_ locale: Locale) async throws -> (SpeechAnalyzer, SpeechTranscriber, AVAudioFormat) {
        // Volatile results for the words as they come; no fastResults,
        // which trades accuracy for speed and made the settled words worse.
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
        if !installed.contains(locale.identifier) {
            // The language's model, once per phone; the system keeps it.
            if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                try await install.downloadAndInstall()
            }
            installed.insert(locale.identifier)
        }
        let format: AVAudioFormat
        if let known = formats[locale.identifier] {
            format = known
        } else {
            guard let best = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
                throw NSError(domain: "Dictation", code: 2, userInfo: [NSLocalizedDescriptionKey: String(localized: "Speech recognition can't take this audio.")])
            }
            formats[locale.identifier] = best
            format = best
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        try? await analyzer.prepareToAnalyze(in: format)
        return (analyzer, transcriber, format)
    }
}

// MARK: - Audio → recognizer

/// The microphone feeding a recognizer. Audio taps and recognition
/// callbacks arrive off the main actor, so pipes live outside it and
/// report through plain closures.
protocol DictationPipe: AnyObject, Sendable {
    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws
    /// Stop the microphone and return the final words, for engines that
    /// settle them only after the audio ends; nil keeps what was shown.
    /// `stop()` still follows.
    func finish() async -> String?
    func stop()
}

extension DictationPipe {
    func finish() async -> String? { nil }
}

/// Loudness for the meter, every few buffers: enough for a meter, not a flood.
struct LevelGauge {
    private var smoothed: Float = 0
    private var buffers = 0

    mutating func take(_ buffer: AVAudioPCMBuffer) -> Double? {
        buffers &+= 1
        guard buffers % 3 == 0, let data = buffer.floatChannelData?[0] else { return nil }
        let n = Int(buffer.frameLength)
        guard n > 0 else { return nil }
        var sum: Float = 0
        for i in 0..<n { sum += data[i] * data[i] }
        let rms = sqrt(sum / Float(n))
        // Speech sits around -40…-10 dBFS; map that onto 0…1.
        let db = 20 * log10(max(rms, 1e-6))
        let norm = min(1, max(0, (db + 45) / 35))
        smoothed = smoothed * 0.6 + norm * 0.4
        return Double(smoothed)
    }
}

private func startRecordingSession() throws {
    // The Mac's sound in the Screen tab steps aside while the microphone listens.
    ScreenAudioOut.shared.dictationStarted()
    let session = AVAudioSession.sharedInstance()
    if session.category != .record || session.mode != .measurement {
        try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
    }
    do {
        try session.setActive(true, options: .notifyOthersOnDeactivation)
    } catch {
        // A session an interruption left half-active refuses until it is
        // let go once; a call still holding the microphone refuses again.
        try? session.setActive(false)
        do {
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            ScreenAudioOut.shared.dictationEnded()
            throw NSError(domain: "Dictation", code: 5, userInfo: [NSLocalizedDescriptionKey:
                String(localized: "The microphone is busy with a call or another app.")])
        }
    }
    guard session.isInputAvailable else {
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        ScreenAudioOut.shared.dictationEnded()
        throw NSError(domain: "Dictation", code: 1, userInfo: [NSLocalizedDescriptionKey: String(localized: "No microphone input.")])
    }
}

/// The microphone, converted to the format a recognizer takes, with the
/// meter's level on the side. Buffers arrive on the audio thread.
final class MicTap: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var gauge = LevelGauge()
    private var running = false
    private var format: AVAudioFormat?
    private var onLevel: (@Sendable (Double) -> Void)?
    private var onBuffer: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private var onLost: (@Sendable (String) -> Void)?
    private var changes: NSObjectProtocol?
    private static let rerouting = DispatchQueue(label: "com.biny.mobile.mic.reroute", qos: .userInitiated)

    func start(format: AVAudioFormat,
               onLevel: @escaping @Sendable (Double) -> Void,
               onLost: (@Sendable (String) -> Void)? = nil,
               onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
        try startRecordingSession()
        lock.lock()
        self.format = format
        self.onLevel = onLevel
        self.onBuffer = onBuffer
        self.onLost = onLost
        running = true
        do {
            try install()
            engine.prepare()
            try engine.start()
        } catch {
            lock.unlock()
            stop()
            throw error
        }
        // Off the posting thread: the change can be posted from inside
        // engine.start() while `lock` (not recursive) is held.
        changes = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            Self.rerouting.async { self?.reroute() }
        }
        lock.unlock()
    }

    /// AirPods connecting, a headset pulled: the engine stops itself and
    /// the microphone's format may change. Pick up the new one and go on;
    /// before, the words simply stopped coming.
    private func reroute() {
        lock.lock()
        guard running else {
            lock.unlock()
            return
        }
        engine.inputNode.removeTap(onBus: 0)
        do {
            try install()
            engine.prepare()
            try engine.start()
            lock.unlock()
        } catch {
            let onLost = self.onLost
            lock.unlock()
            stop()
            onLost?(String(localized: "The microphone stopped. Try again."))
        }
    }

    /// Called with the lock held.
    private func install() throws {
        let mic = engine.inputNode
        let micFormat = mic.outputFormat(forBus: 0)
        // A second tap on the bus raises an Objective-C exception; never
        // leave one there to collide with.
        mic.removeTap(onBus: 0)
        guard let format, let onLevel, let onBuffer, micFormat.sampleRate > 0, micFormat.channelCount > 0,
              let converter = AVAudioConverter(from: micFormat, to: format) else {
            throw NSError(domain: "Dictation", code: 1, userInfo: [NSLocalizedDescriptionKey: String(localized: "No microphone input.")])
        }
        mic.installTap(onBus: 0, bufferSize: 1024, format: micFormat) { [weak self] buffer, _ in
            guard let self, self.running else { return }
            MicTee.shared.feed(buffer)
            if let level = self.gauge.take(buffer) { onLevel(level) }
            let ratio = format.sampleRate / micFormat.sampleRate
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
            guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            // The converter asks for input inside convert(), on this thread.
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
            if error == nil, out.frameLength > 0 { onBuffer(out) }
        }
    }

    func stop() {
        lock.lock()
        guard running else {
            lock.unlock()
            return
        }
        running = false
        if let changes { NotificationCenter.default.removeObserver(changes) }
        changes = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        lock.unlock()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        ScreenAudioOut.shared.dictationEnded()
    }
}

/// iOS 26's on-device transcriber: words arrive while they are still being
/// revised, then settle.
@available(iOS 26, *)
private final class AnalyzerPipe: DictationPipe, AudioSharing, @unchecked Sendable {
    private let locale: Locale
    var onAudio: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private let mic = MicTap()
    // Under `lock`. start() runs on its own, finish() in a task of its
    // own, and stop() comes from the main actor: with SenseVoice answering
    // first (RescoredPipe), stop() lands while finish() is still settling.
    private let lock = NSLock()
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzer: SpeechAnalyzer?
    private var results: Task<String, Never>?
    private var stopped = false
    private var isStopped: Bool { lock.withLock { stopped } }

    init(locale: Locale) { self.locale = locale }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
        guard lock.withLock({ () -> Bool in
            if !stopped { self.input = input }
            return !stopped
        }) else { return }
        // The audio thread yields to its own copy of the continuation:
        // finish() and stop() clear `input` from another thread, and a
        // reference read while it is being released crashes. Yielding after
        // finish() is a no-op.
        let onAudio = self.onAudio
        let feed: @Sendable (AVAudioPCMBuffer) -> Void = { buffer in
            input.yield(AnalyzerInput(buffer: buffer))
            onAudio?(buffer)
        }
        // The format is known from an earlier dictation: open the
        // microphone first, the stream holding the audio until the analyzer
        // takes it, so the meter moves at once.
        // Let go while this was still being set up (stop() came during an
        // await): the microphone must not open after it, with nobody left
        // to close it.
        var open = false
        if let format = await AnalyzerCache.shared.format(for: locale) {
            guard !isStopped else { return }
            try mic.start(format: format, onLevel: onLevel, onLost: onError, onBuffer: feed)
            open = true
            Log.dictation.info("Apple: microphone open, taking an analyzer")
            guard !isStopped else { return mic.stop() }
        }
        let (analyzer, transcriber, format) = try await AnalyzerCache.shared.take(locale)
        let results = Task { [weak self] in
            var settled = AttributedString()
            do {
                for try await result in transcriber.results {
                    if result.isFinal {
                        settled += result.text
                        onText(String(settled.characters))
                    } else {
                        onText(String((settled + result.text).characters))
                    }
                }
            } catch {
                if self?.isStopped == false { onError(error.localizedDescription) }
            }
            return String(settled.characters)
        }
        guard lock.withLock({ () -> Bool in
            if !stopped {
                self.analyzer = analyzer
                self.results = results
            }
            return !stopped
        }) else {
            results.cancel()
            mic.stop()
            // Unused: the next dictation takes it rather than making another.
            await AnalyzerCache.shared.giveBack(locale, analyzer, transcriber)
            return
        }

        if !open { try mic.start(format: format, onLevel: onLevel, onLost: onError, onBuffer: feed) }
        guard !isStopped else { return mic.stop() }
        try await analyzer.start(inputSequence: stream)
        Log.dictation.info("Apple: analyzer started")
    }

    /// Ends the audio and waits for the transcriber to settle every word:
    /// the revised, final words are better than the last ones shown.
    func finish() async -> String? {
        mic.stop()
        let (input, analyzer, results) = lock.withLock { () -> (AsyncStream<AnalyzerInput>.Continuation?, SpeechAnalyzer?, Task<String, Never>?) in
            defer { self.input = nil }
            return (self.input, self.analyzer, self.results)
        }
        input?.finish()
        guard let analyzer, let results else { return nil }
        do {
            try await analyzer.finalizeAndFinishThroughEndOfInput()
        } catch {
            return nil
        }
        let text = await results.value
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
    }

    func stop() {
        let taken = lock.withLock { () -> (AsyncStream<AnalyzerInput>.Continuation?, SpeechAnalyzer?, Task<String, Never>?)? in
            guard !stopped else { return nil }
            stopped = true
            defer {
                input = nil
                analyzer = nil
                results = nil
            }
            return (input, analyzer, results)
        }
        guard let (input, analyzer, results) = taken else { return }
        Log.dictation.info("Apple: stopped\(analyzer == nil ? " before its analyzer" : "")")
        mic.stop()
        input?.finish()
        results?.cancel()
        // The next analyzer is made only once this one has let go: made
        // beside one still settling (the hold was let go a moment ago),
        // it is the one the next hold takes.
        Task.detached(priority: .utility) {
            if let analyzer { await analyzer.cancelAndFinishNow() }
            await AnalyzerCache.shared.prewarm()
        }
    }
}

/// A live recognizer that hands on the audio it hears.
protocol AudioSharing: AnyObject {
    /// Set before `start`; called on the audio thread.
    var onAudio: (@Sendable (AVAudioPCMBuffer) -> Void)? { get set }
}

/// The Biny engine: Apple's words while the reader talks, SenseVoice's
/// (Rescorer) once they let go, if those are ready in time.
final class RescoredPipe: DictationPipe, @unchecked Sendable {
    /// How long letting go may wait for SenseVoice beyond Apple's own
    /// settling: past it, Apple's words are sent.
    static let deadline: Duration = .milliseconds(300)

    private let live: any DictationPipe & AudioSharing
    private let rescorer: Rescorer

    init(live: any DictationPipe & AudioSharing, rescorer: Rescorer) {
        self.live = live
        self.rescorer = rescorer
    }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        let rescorer = self.rescorer
        rescorer.begin()
        live.onAudio = { rescorer.take($0) }
        try await live.start(onText: onText, onLevel: onLevel, onError: onError)
    }

    func finish() async -> String? {
        // Both at once: Apple settling its last words, SenseVoice reading
        // the last stretch.
        let live = self.live
        let clock = ContinuousClock()
        let start = clock.now
        let settling = Task { () -> (String?, Duration) in
            let words = await live.finish()
            return (words, clock.now - start)
        }
        let rescorer = self.rescorer
        if let words = await rescorer.finish(within: Self.deadline) {
            settling.cancel()
            Log.dictation.info("Let go: SenseVoice in \(AppMemory.ms(clock.now - start)) ms (last \(String(format: "%.1f", rescorer.tailSeconds)) s), sent SenseVoice's words")
            return words
        }
        let (apple, settled) = await settling.value
        let late = rescorer.late
        Log.dictation.info("Let go: SenseVoice not ready in \(AppMemory.ms(clock.now - start)) ms (last \(String(format: "%.1f", rescorer.tailSeconds)) s), Apple settled in \(AppMemory.ms(settled)) ms, sent \(late == nil ? "Apple's" : "SenseVoice's") words")
        return late ?? apple
    }

    func stop() {
        live.stop()
        rescorer.stop()
    }
}

private final class AudioPipe: DictationPipe, AudioSharing, @unchecked Sendable {
    private let recognizer: SFSpeechRecognizer
    var onAudio: (@Sendable (AVAudioPCMBuffer) -> Void)?
    private let engine = AVAudioEngine()
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?
    private var stopped = false
    private var gauge = LevelGauge()
    private let lock = NSLock()
    private var settled: CheckedContinuation<String?, Never>?

    init(recognizer: SFSpeechRecognizer) { self.recognizer = recognizer }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        try startRecordingSession()

        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw NSError(domain: "Dictation", code: 1, userInfo: [NSLocalizedDescriptionKey: String(localized: "No microphone input.")])
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self, !self.stopped else { return }
            self.request.append(buffer)
            self.onAudio?(buffer)
            MicTee.shared.feed(buffer)
            if let level = self.gauge.take(buffer) { onLevel(level) }
        }
        engine.prepare()
        try engine.start()

        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self, !self.stopped else { return }
            if let result {
                onText(result.bestTranscription.formattedString)
                if result.isFinal { self.resumeSettled(result.bestTranscription.formattedString) }
            }
            if let error {
                self.resumeSettled(nil)
                // Ending the audio ourselves also comes back as an error.
                let ns = error as NSError
                let cancelled = ns.domain == "kLSRErrorDomain" && ns.code == 301
                if !cancelled { onError(error.localizedDescription) }
            }
        }
    }

    /// Ends the audio and waits for the recognizer's final words.
    /// Deadlock-free: resumes nil on task cancellation or if already stopped.
    func finish() async -> String? {
        guard !stopped, task != nil else { return nil }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { c in
                let alreadyStopped: Bool = lock.withLock {
                    if stopped { return true }
                    settled = c
                    return false
                }
                if alreadyStopped {
                    c.resume(returning: nil)
                } else {
                    request.endAudio()
                }
            }
        } onCancel: { [weak self] in
            self?.resumeSettled(nil)
        }
    }

    private func resumeSettled(_ text: String?) {
        let c = lock.withLock { () -> CheckedContinuation<String?, Never>? in
            defer { settled = nil }
            return settled
        }
        c?.resume(returning: text)
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        request.endAudio()
        task?.cancel()
        task = nil
        resumeSettled(nil)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        ScreenAudioOut.shared.dictationEnded()
    }
}

// MARK: - The pill

/// What the reader sees while dictating: a small level meter, the words
/// as they arrive, cancel and send. `prominent` puts it on dark chrome
/// (the full-screen page); otherwise it sits in the keyboard bar.
struct DictationPill: View {
    let dictation: Dictation
    let onSend: (String) -> Void
    var prominent = false
    /// What the round button does with the words: type them on the
    /// computer, or put them in a composer.
    var sendSymbol = "arrow.up"
    var sendLabel: LocalizedStringKey = "Type on the computer"
    /// Drawn inside a field that has its own background.
    var plain = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var canSend: Bool {
        dictation.state == .listening && !dictation.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    private var fg: Color { prominent ? .white : Theme.Text.primary }
    private var fgDim: Color { prominent ? .white.opacity(0.55) : Theme.Text.secondary }

    var body: some View {
        HStack(spacing: 10) {
            LevelMeter(level: dictation.level, active: dictation.state == .listening || dictation.state == .starting, tint: prominent ? .white : Theme.accent)
                .frame(width: 22, height: 18)
                .padding(.leading, 12)

            Group {
                switch dictation.state {
                case .starting:
                    Text("Starting…").foregroundStyle(fgDim)
                case .finishing:
                    Text(dictation.transcript.isEmpty ? String(localized: "Finishing…") : dictation.transcript)
                        .foregroundStyle(fgDim)
                        .truncationMode(.head)
                case .failed(let message):
                    Text(message).foregroundStyle(Theme.Text.destructive)
                case .listening, .idle:
                    if dictation.transcript.isEmpty {
                        Text("Listening…").foregroundStyle(fgDim)
                    } else {
                        Text(dictation.transcript)
                            .foregroundStyle(fg)
                            .truncationMode(.head)
                    }
                }
            }
            .font(.subheadline)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(reduceMotion ? nil : Motion.snappy, value: dictation.transcript.isEmpty)

            Button {
                Haptics.selection()
                dictation.cancel()
            } label: {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(fgDim)
                    .frame(width: 30, height: 30)
                    .contentShape(Circle())
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Cancel dictation")

            Button {
                Task {
                    let text = await dictation.finish()
                    guard !text.isEmpty else { return }
                    Haptics.impact(.light)
                    onSend(text)
                }
            } label: {
                ZStack {
                    if dictation.state == .finishing {
                        ProgressView()
                            .controlSize(.small)
                            .tint(prominent ? Color(white: 0.07) : .white)
                    } else {
                        Image(systemName: sendSymbol)
                            .font(.footnote.weight(.bold))
                            .foregroundStyle(prominent ? Color(white: 0.07) : Theme.Palette.primaryForeground)
                    }
                }
                .frame(width: 30, height: 30)
                .background(prominent ? Color.white : Theme.accent, in: Circle())
                .opacity(canSend || dictation.state == .finishing ? 1 : 0.35)
            }
            .buttonStyle(.pressable)
            .disabled(!canSend)
            .animation(Motion.snappy, value: canSend)
            .accessibilityLabel(sendLabel)
            .padding(.trailing, 4)
        }
        .frame(minHeight: 36)
        .padding(.vertical, 2)
        .background {
            if prominent || plain {
                Color.clear
            } else {
                Capsule().fill(Theme.Surface.composer)
            }
        }
    }
}

/// Four thin bars that rise with the voice.
struct LevelMeter: View {
    let level: Double
    let active: Bool
    let tint: Color

    private static let weights: [Double] = [0.55, 1, 0.8, 0.4]

    var body: some View {
        HStack(alignment: .center, spacing: 3) {
            ForEach(0..<4, id: \.self) { i in
                Capsule()
                    .fill(tint)
                    .frame(width: 3, height: active ? 4 + 14 * min(1, level * Self.weights[i] + 0.1) : 4)
            }
        }
        .animation(.easeOut(duration: 0.12), value: level)
        .opacity(active ? 1 : 0.5)
        .accessibilityHidden(true)
    }
}
