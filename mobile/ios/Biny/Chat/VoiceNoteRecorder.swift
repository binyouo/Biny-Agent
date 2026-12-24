// The audio of a hold-to-talk in Biny's conversation, kept as a voice
// message: the dictation's own microphone tap hands each buffer here too
// (MicTee), and it is written as AAC (.m4a, mono, 24 kHz, 32 kbps) with a
// loudness level per 50 ms for the capsule's waveform. Encoding happens on
// a queue of its own, never on the audio thread.

import AVFoundation
import Foundation

/// A finished recording, ready to upload.
struct VoiceRecording: Sendable, Equatable {
    let file: URL
    let durationMs: Int
    let waveform: [Double]

    /// The capsule its bubble shows until the Mac has the clip.
    var note: VoiceNote { VoiceNote(url: file.absoluteString, mediaType: "audio/mp4", durationMs: durationMs, waveform: waveform) }
}

/// Where the microphone taps (MicTap, the SFSpeechRecognizer pipe) send a
/// copy of every buffer while a voice message is being recorded. Nothing
/// is attached for any other dictation, which goes on exactly as before.
final class MicTee: @unchecked Sendable {
    static let shared = MicTee()
    private let lock = NSLock()
    private var sink: VoiceNoteRecorder?

    func attach(_ recorder: VoiceNoteRecorder) { lock.withLock { sink = recorder } }

    func detach(_ recorder: VoiceNoteRecorder) {
        lock.withLock { if sink === recorder { sink = nil } }
    }

    /// Called on the audio thread with the microphone's own buffer.
    func feed(_ buffer: AVAudioPCMBuffer) {
        let sink = lock.withLock { self.sink }
        sink?.take(buffer)
    }
}

final class VoiceNoteRecorder: @unchecked Sendable {
    static let sampleRate: Double = 24_000
    static let bitRate = 32_000
    /// One waveform level per this many seconds of audio.
    static let levelWindow: Double = 0.05

    let url: URL
    private let target: AVAudioFormat
    private let queue = DispatchQueue(label: "com.biny.mobile.voice-note")
    private let lock = NSLock()
    // Audio thread, under the lock.
    private var closed = false
    private var converter: AVAudioConverter?
    private var converterInput: AVAudioFormat?
    // The queue's.
    private var file: AVAudioFile?
    private var frames: AVAudioFramePosition = 0
    private var failed = false
    private var windowSum: Float = 0
    private var windowCount = 0
    private var levels: [Double] = []

    init(url: URL = VoiceNoteFiles.newRecording()) throws {
        self.url = url
        guard let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Self.sampleRate, channels: 1, interleaved: false) else {
            throw NSError(domain: "VoiceNote", code: 1, userInfo: [NSLocalizedDescriptionKey: "No audio format"])
        }
        self.target = target
        var settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: Self.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: Self.bitRate,
        ]
        do {
            file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        } catch {
            // An encoder that won't take the bit rate: its own default.
            settings[AVEncoderBitRateKey] = nil
            file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        }
    }

    /// A buffer from the microphone (any format), on the audio thread:
    /// converted to mono 24 kHz here, encoded on the queue.
    func take(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        let out: AVAudioPCMBuffer? = lock.withLock {
            guard !closed else { return nil }
            if converter == nil || converterInput != buffer.format {
                converter = AVAudioConverter(from: buffer.format, to: target)
                converter?.downmix = true
                converterInput = buffer.format
            }
            guard let converter else { return nil }
            return Self.convert(buffer, with: converter, to: target)
        }
        guard let out else { return }
        // Handed from the audio thread to the queue, and only touched there.
        nonisolated(unsafe) let owned = out
        queue.async { [self] in write(owned) }
    }

    /// Feed already-converted audio (tests, the DEBUG sample).
    func takeConverted(_ buffer: AVAudioPCMBuffer) {
        nonisolated(unsafe) let owned = buffer
        queue.async { [self] in write(owned) }
    }

    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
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
        return error == nil && out.frameLength > 0 ? out : nil
    }

    /// On the queue.
    private func write(_ buffer: AVAudioPCMBuffer) {
        guard let file, !failed else { return }
        do {
            try file.write(from: buffer)
        } catch {
            failed = true
            return
        }
        frames += AVAudioFramePosition(buffer.frameLength)
        guard let data = buffer.floatChannelData?[0] else { return }
        let window = Int(Self.sampleRate * Self.levelWindow)
        for i in 0..<Int(buffer.frameLength) {
            windowSum += data[i] * data[i]
            windowCount += 1
            if windowCount == window { closeWindow() }
        }
    }

    private func closeWindow() {
        guard windowCount > 0 else { return }
        levels.append(VoiceWaveform.level(rms: sqrt(windowSum / Float(windowCount))))
        windowSum = 0
        windowCount = 0
    }

    /// Stop taking audio and close the file. Nil when nothing was written.
    func finish() async -> VoiceRecording? {
        lock.withLock { closed = true }
        return await withCheckedContinuation { (c: CheckedContinuation<VoiceRecording?, Never>) in
            queue.async { [self] in
                // A last stretch of at least half a window still counts.
                if windowCount >= Int(Self.sampleRate * Self.levelWindow) / 2 { closeWindow() }
                // Releasing the file writes out its last packets and header.
                file = nil
                guard frames > 0, !failed else {
                    try? FileManager.default.removeItem(at: url)
                    c.resume(returning: nil)
                    return
                }
                let ms = Int((Double(frames) / Self.sampleRate * 1000).rounded())
                c.resume(returning: VoiceRecording(file: url, durationMs: ms, waveform: VoiceWaveform.downsample(levels)))
            }
        }
    }

    /// Stop and throw the recording away.
    func discard() {
        lock.withLock { closed = true }
        queue.async { [self] in
            file = nil
            try? FileManager.default.removeItem(at: url)
        }
    }

    #if DEBUG
    /// A few seconds of a voice-like hum, for the simulator (no microphone)
    /// and screenshot runs: it goes through the same encoder.
    static func sample(seconds: Double = 4) async -> VoiceRecording? {
        guard let r = try? VoiceNoteRecorder(), let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else { return nil }
        let chunk = 2400
        let total = Int(seconds * sampleRate)
        var t = 0
        while t < total {
            let n = min(chunk, total - t)
            guard let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n)), let d = b.floatChannelData?[0] else { break }
            b.frameLength = AVAudioFrameCount(n)
            for i in 0..<n {
                let s = Double(t + i) / sampleRate
                // Syllables: an envelope rising and falling a few times a second.
                let envelope = max(0, sin(s * 2 * .pi * 1.7)) * (0.35 + 0.65 * abs(sin(s * 0.9)))
                d[i] = Float(envelope * 0.3 * (sin(2 * .pi * 180 * s) + 0.4 * sin(2 * .pi * 360 * s)))
            }
            r.takeConverted(b)
            t += n
        }
        return await r.finish()
    }
    #endif
}
