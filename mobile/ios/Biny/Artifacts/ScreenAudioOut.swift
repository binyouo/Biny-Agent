// The phone's speaker for the Mac's sound in the Screen tab.
//
// WebRTC's stock iOS audio device is built for calls: it puts the app in
// .playAndRecord with voice processing, opens the microphone (the orange
// dot, a permission prompt) and plays through the earpiece. The Mac's
// desktop sound needs none of that, so the peer connection factory gets
// this device instead: playout only, an AVAudioEngine pulling 48 kHz
// stereo PCM from WebRTC, under .playback mixed with whatever else plays.
// Recording is refused; nothing here ever sends audio.
//
// WebRTC starts playout only when a remote audio track arrives, so the
// live browser and the simulator view, which never get one, leave the
// audio session alone.

import AVFoundation
import WebRTC

final class ScreenAudioOut: NSObject, RTCAudioDevice, @unchecked Sendable {
    static let shared = ScreenAudioOut()

    private static let sampleRate = 48_000.0
    private static let channels = 2
    /// The most frames one render call asks for (AVAudioEngine stays well under).
    private static let maxFrames = 4096

    private let lock = NSLock()
    /// The engine and the audio session change only here.
    private let queue = DispatchQueue(label: "biny.screen-audio")
    private var delegate: RTCAudioDeviceDelegate?
    private var engine: AVAudioEngine?
    private var initialized = false
    private var playoutInitialized = false
    private var playing = false
    private var changes: NSObjectProtocol?
    /// WebRTC's interleaved Int16 samples, before they become the engine's floats.
    private let scratch = UnsafeMutablePointer<Int16>.allocate(capacity: maxFrames * channels)

    // MARK: RTCAudioDevice — the input side is never used.

    var deviceInputSampleRate: Double { Self.sampleRate }
    var inputIOBufferDuration: TimeInterval { 0.01 }
    var inputNumberOfChannels: Int { 1 }
    var inputLatency: TimeInterval { 0 }
    var isRecordingInitialized: Bool { false }
    var isRecording: Bool { false }
    func initializeRecording() -> Bool { false }
    func startRecording() -> Bool { false }
    func stopRecording() -> Bool { true }

    // MARK: RTCAudioDevice — playout.

    var deviceOutputSampleRate: Double { Self.sampleRate }
    var outputIOBufferDuration: TimeInterval { 0.01 }
    var outputNumberOfChannels: Int { Self.channels }
    var outputLatency: TimeInterval { AVAudioSession.sharedInstance().outputLatency }
    var isInitialized: Bool { lock.withLock { initialized } }
    var isPlayoutInitialized: Bool { lock.withLock { playoutInitialized } }
    var isPlaying: Bool { lock.withLock { playing } }

    func initialize(with delegate: RTCAudioDeviceDelegate) -> Bool {
        lock.withLock {
            self.delegate = delegate
            initialized = true
        }
        return true
    }

    func terminateDevice() -> Bool {
        _ = stopPlayout()
        lock.withLock {
            delegate = nil
            initialized = false
            playoutInitialized = false
        }
        return true
    }

    func initializePlayout() -> Bool {
        lock.withLock { playoutInitialized = true }
        return true
    }

    func startPlayout() -> Bool {
        lock.withLock { playing = true }
        if changes == nil {
            // Dictation or a voice reply takes the session over and stops the
            // engine; the Mac's sound comes back once they let go.
            changes = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil
            ) { [weak self] _ in
                self?.resume()
            }
        }
        return queue.sync { startEngine() }
    }

    func stopPlayout() -> Bool {
        let wasPlaying = lock.withLock {
            let was = playing
            playing = false
            return was
        }
        if let changes {
            NotificationCenter.default.removeObserver(changes)
            self.changes = nil
        }
        queue.sync {
            stopEngine()
            if wasPlaying {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
        return true
    }

    /// Start the speaker again after something else used the audio session
    /// (dictation's .record, a voice reply), if WebRTC still wants to play.
    func resume() {
        queue.async { [self] in
            guard isPlaying else { return }
            // Dictation is listening right now: leave its session alone.
            if dictating { return }
            if engine?.isRunning == true, AVAudioSession.sharedInstance().category == .playback { return }
            stopEngine()
            _ = startEngine()
        }
    }

    /// Dictation holds the session (.record) between these two.
    func dictationStarted() { queue.async { [self] in dictating = true } }
    func dictationEnded() {
        queue.async { [self] in dictating = false }
        resume()
    }
    private var dictating = false

    private func startEngine() -> Bool {
        guard let getPlayoutData = lock.withLock({ delegate?.getPlayoutData }) else { return false }
        let session = AVAudioSession.sharedInstance()
        do {
            if session.category != .playback || !session.categoryOptions.contains(.mixWithOthers) {
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            }
            try session.setActive(true)
        } catch {
            NSLog("[ScreenAudio] session: %@", error.localizedDescription)
            return false
        }
        guard let format = AVAudioFormat(
            standardFormatWithSampleRate: Self.sampleRate, channels: AVAudioChannelCount(Self.channels)
        ) else { return false }
        let scratch = scratch
        let channels = Self.channels
        let maxFrames = Self.maxFrames
        let source = AVAudioSourceNode(format: format) { silence, timestamp, frameCount, output in
            let abl = UnsafeMutableAudioBufferListPointer(output)
            let frames = Int(min(frameCount, UInt32(maxFrames)))
            var pcm = AudioBufferList(
                mNumberBuffers: 1,
                mBuffers: AudioBuffer(
                    mNumberChannels: UInt32(channels),
                    mDataByteSize: UInt32(frames * channels * MemoryLayout<Int16>.size),
                    mData: UnsafeMutableRawPointer(scratch)
                )
            )
            var flags = AudioUnitRenderActionFlags()
            let status = getPlayoutData(&flags, timestamp, 0, UInt32(frames), &pcm)
            for (c, buffer) in abl.enumerated() {
                guard let out = buffer.mData?.assumingMemoryBound(to: Float.self) else { continue }
                if status != noErr {
                    out.update(repeating: 0, count: Int(frameCount))
                    continue
                }
                let from = min(c, channels - 1)
                for i in 0..<frames {
                    out[i] = Float(scratch[i * channels + from]) / 32768
                }
                if frames < Int(frameCount) {
                    (out + frames).update(repeating: 0, count: Int(frameCount) - frames)
                }
            }
            if status != noErr { silence.pointee = true }
            return noErr
        }
        let engine = AVAudioEngine()
        engine.attach(source)
        engine.connect(source, to: engine.mainMixerNode, format: format)
        do {
            try engine.start()
        } catch {
            NSLog("[ScreenAudio] engine: %@", error.localizedDescription)
            return false
        }
        self.engine = engine
        return true
    }

    private func stopEngine() {
        engine?.stop()
        engine = nil
    }
}
