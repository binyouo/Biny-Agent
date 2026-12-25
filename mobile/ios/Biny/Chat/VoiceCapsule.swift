// The voice capsule: a round play button, the clip's waveform (played
// bars in the tint, the rest dimmed; a tap seeks) and its time. One plays
// at a time across the app (VoiceNotePlayer); starting one stops Biny
// reading aloud, and dictation starting stops it. Nothing ever plays by
// itself.

import AVFoundation
import SwiftUI
import UIKit

@MainActor @Observable
final class VoiceNotePlayer {
    static let shared = VoiceNotePlayer()

    enum Phase: Equatable { case idle, loading, playing, paused }

    /// The clip playing, paused or loading (its url).
    private(set) var activeURL: String?
    private(set) var phase: Phase = .idle
    /// Seconds into the active clip.
    private(set) var elapsed: Double = 0
    /// Lengths learnt from the files, for clips sent without one.
    private(set) var durations: [String: Double] = [:]

    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var delegate: Delegate?
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var load: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored nonisolated(unsafe) private var observers: [NSObjectProtocol] = []

    init() {
        // A call takes the audio, and the app has none in the background.
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                guard raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
                MainActor.assumeIsolated { self?.stop() }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.stop() }
            },
        ]
    }

    deinit {
        for o in observers { NotificationCenter.default.removeObserver(o) }
    }

    func phase(of note: VoiceNote) -> Phase { activeURL == note.url ? phase : .idle }

    /// The clip's length in seconds: what the message says, else what the
    /// file said once played.
    func duration(of note: VoiceNote) -> Double {
        if note.durationMs > 0 { return Double(note.durationMs) / 1000 }
        return durations[note.url] ?? 0
    }

    /// 0…1 through the clip; 0 for any clip not active.
    func progress(of note: VoiceNote) -> Double {
        guard activeURL == note.url else { return 0 }
        let total = player?.duration ?? duration(of: note)
        guard total > 0 else { return 0 }
        return min(1, max(0, elapsed / total))
    }

    /// The play button.
    func toggle(_ note: VoiceNote, api: BinyAPI?) {
        guard activeURL == note.url else {
            start(note, api: api, at: 0)
            return
        }
        switch phase {
        case .playing:
            player?.pause()
            stopTicker()
            phase = .paused
        case .paused:
            if player?.play() == true {
                phase = .playing
                startTicker()
            } else {
                stop()
            }
        case .loading:
            stop()
        case .idle:
            start(note, api: api, at: 0)
        }
    }

    /// A tap on the waveform: jump there (and play, if it wasn't).
    func seek(_ note: VoiceNote, fraction: Double, api: BinyAPI?) {
        let f = min(1, max(0, fraction))
        guard activeURL == note.url, let player else {
            start(note, api: api, at: f)
            return
        }
        player.currentTime = f * player.duration
        elapsed = player.currentTime
    }

    func stop() {
        generation &+= 1
        load?.cancel()
        load = nil
        stopTicker()
        let had = player != nil
        player?.stop()
        player = nil
        delegate = nil
        activeURL = nil
        phase = .idle
        elapsed = 0
        if had { Self.release() }
    }

    private func start(_ note: VoiceNote, api: BinyAPI?, at fraction: Double) {
        stop()
        VoiceOut.shared.stop()
        // The microphone has the session; a clip would cut the dictation.
        guard !Dictation.anyActive else { return }
        generation &+= 1
        let mine = generation
        activeURL = note.url
        phase = .loading
        elapsed = fraction * duration(of: note)
        load = Task { [weak self] in
            let file = await VoiceNotePlayer.file(for: note, api: api)
            guard let self, mine == self.generation else { return }
            self.load = nil
            guard let file, let p = try? AVAudioPlayer(contentsOf: file), Self.acquire() else {
                self.stop()
                Haptics.notify(.error)
                return
            }
            let d = Delegate { [weak self] in
                Task { @MainActor in self?.ended(mine) }
            }
            p.delegate = d
            p.prepareToPlay()
            if p.duration > 0 { self.durations[note.url] = p.duration }
            p.currentTime = fraction * p.duration
            self.player = p
            self.delegate = d
            guard p.play() else {
                self.stop()
                return
            }
            self.elapsed = p.currentTime
            self.phase = .playing
            self.startTicker()
        }
    }

    /// The end of the clip: back to the start, ready to play again.
    private func ended(_ mine: Int) {
        guard mine == generation else { return }
        stop()
    }

    private func startTicker() {
        stopTicker()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let p = self.player else { return }
                self.elapsed = p.currentTime
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
    }

    private func stopTicker() {
        ticker?.cancel()
        ticker = nil
    }

    private static func acquire() -> Bool {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try session.setActive(true)
            return true
        } catch {
            return false
        }
    }

    private static func release() {
        guard !Dictation.anyActive, VoiceOut.shared.activeId == nil else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The clip on the phone: the recording itself for a bubble not yet
    /// sent, else the cached copy, fetched through the Mac (or its relay).
    private static func file(for note: VoiceNote, api: BinyAPI?) async -> URL? {
        if let local = note.localFile {
            return FileManager.default.fileExists(atPath: local.path) ? local : nil
        }
        let dest = VoiceNoteFiles.cached(note.url, mediaType: note.mediaType)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }
        guard let api, let data = try? await api.voiceNoteData(url: note.url), !data.isEmpty else { return nil }
        do {
            try data.write(to: dest, options: .atomic)
            return dest
        } catch {
            return nil
        }
    }

    /// AVAudioPlayer calls back on a thread of its own.
    private final class Delegate: NSObject, AVAudioPlayerDelegate, @unchecked Sendable {
        let onEnd: @Sendable () -> Void
        init(onEnd: @escaping @Sendable () -> Void) { self.onEnd = onEnd }
        func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) { onEnd() }
        func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?) { onEnd() }
    }
}

/// One row: play/pause, the waveform, the time.
struct VoiceCapsule: View {
    let voice: VoiceNote
    /// Button fill, played bars and time.
    var tint: Color = Theme.Personal.ink
    /// The glyph on the button.
    var onTint: Color = Theme.Personal.onPrimary

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    nonisolated static let button: CGFloat = 36
    nonisolated static let barWidth: CGFloat = 2.5
    nonisolated static let barGap: CGFloat = 2
    nonisolated static let barMin: CGFloat = 3
    nonisolated static let height: CGFloat = 24

    /// Her voice arriving after her words (message_updated): it grows in
    /// from her bubble's corner; under reduced motion it only fades.
    static let arrival = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)
    static func arrivalTransition(reduceMotion: Bool) -> AnyTransition {
        reduceMotion ? .opacity : .scale(scale: 0.95, anchor: .bottomLeading).combined(with: .opacity)
    }

    /// Longer clips get a longer waveform, within a bubble's reach.
    nonisolated static func waveformWidth(seconds: Double) -> CGFloat {
        min(168, max(96, 64 + 5 * CGFloat(seconds)))
    }

    nonisolated static func barCount(width: CGFloat) -> Int {
        max(1, Int((width + barGap) / (barWidth + barGap)))
    }

    private var player: VoiceNotePlayer { .shared }

    var body: some View {
        let phase = player.phase(of: voice)
        let total = player.duration(of: voice)
        let width = Self.waveformWidth(seconds: total)
        let shown = phase == .idle ? total : player.elapsed
        HStack(spacing: 10) {
            Button {
                Haptics.selection()
                player.toggle(voice, api: app?.api)
            } label: {
                ZStack {
                    Circle().fill(tint)
                    glyph(phase)
                }
                .frame(width: Self.button, height: Self.button)
                .contentShape(Circle())
            }
            .buttonStyle(PressableStyle(scale: 0.97))
            .accessibilityLabel(phase == .playing ? Text("Pause") : Text("Play"))

            VoiceWaveformView(waveform: voice.waveform, progress: player.progress(of: voice), tint: tint)
                .frame(width: width, height: Self.height)
                .contentShape(Rectangle())
                .gesture(SpatialTapGesture().onEnded { v in
                    player.seek(voice, fraction: Double(v.location.x / width), api: app?.api)
                })
                .accessibilityHidden(true)

            Text(VoiceNote.clock(shown))
                .font(.caption.monospacedDigit())
                .foregroundStyle(tint.opacity(0.7))
                .lineLimit(1)
                .fixedSize()
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func glyph(_ phase: VoiceNotePlayer.Phase) -> some View {
        ZStack {
            if phase == .loading {
                VoiceSpinner(color: onTint)
                    .frame(width: 16, height: 16)
                    .transition(.opacity)
            } else {
                Image(systemName: phase == .playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(onTint)
                    // The play triangle's weight sits left of its frame.
                    .offset(x: phase == .playing ? 0 : 1.5)
                    .id(phase == .playing)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.9)))
            }
        }
        .animation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.18), value: phase)
    }
}

/// Bars for the waveform: the played part in the tint, the rest dimmed.
struct VoiceWaveformView: View {
    let waveform: [Double]
    let progress: Double
    let tint: Color

    var body: some View {
        Canvas { ctx, size in
            let count = VoiceCapsule.barCount(width: size.width)
            let heights = VoiceWaveform.bars(waveform, count: count)
            let step = VoiceCapsule.barWidth + VoiceCapsule.barGap
            let played = tint
            let rest = tint.opacity(0.3)
            for i in 0..<count {
                let h = max(VoiceCapsule.barMin, CGFloat(heights[i]) * size.height)
                let rect = CGRect(x: CGFloat(i) * step, y: (size.height - h) / 2, width: VoiceCapsule.barWidth, height: h)
                let path = Path(roundedRect: rect, cornerRadius: VoiceCapsule.barWidth / 2)
                let center = (Double(i) + 0.5) / Double(count)
                ctx.fill(path, with: .color(progress > 0 && center <= progress ? played : rest))
            }
        }
    }
}

/// A ring that turns once every 0.8s; under reduced motion it breathes
/// (a fade) instead of turning.
struct VoiceSpinner: View {
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View { RingSpinner(color: color, still: reduceMotion) }
}
