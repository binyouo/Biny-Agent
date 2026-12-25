// The Christmas music, as on desktop (cvXmasMusic in chatview_christmas.go):
// while it is Christmas and a chat with a stocking is on screen, Jingle Bells
// goes round, and the stocking has its switch. A phone is asked for less than
// a computer: the music that starts by itself keeps to the silent switch and
// never starts over another app's; only a tap on the switch does.

import AVFoundation
import SwiftUI
import UIKit

@MainActor @Observable
final class ChristmasMusic {
    static let shared = ChristmasMusic()
    static let mutedKey = "christmas-music-muted"

    /// What it asks of the phone; a test has its own.
    struct World {
        /// Another app plays something that ours would run into.
        var othersPlay: @MainActor () -> Bool = { AVAudioSession.sharedInstance().secondaryAudioShouldBeSilencedHint }
        /// Biny itself is reading, playing or listening.
        var busy: @MainActor () -> Bool = {
            let clip = VoiceNotePlayer.shared.phase
            return VoiceOut.shared.activeId != nil || clip == .playing || clip == .loading
                || Dictation.anyActive || ScreenAudioOut.shared.isPlaying
        }
        var front: @MainActor () -> Bool = { UIApplication.shared.applicationState != .background }
        /// The tune, fetched once; nil when it can't be now.
        var file: @MainActor (_ asked: Bool) async -> URL? = { await ChristmasTune.file(constrained: $0) }
        var volume: Float = 0.7
        /// How long the page gets to slide in, and another sound to end.
        var patience: Duration = .milliseconds(800)
    }

    /// The switch on the stocking: whether it plays, or is about to.
    var isOn: Bool { !muted && !held }

    /// The reader's choice, kept.
    private(set) var muted: Bool
    /// Not now, until the switch is tapped or the chat is opened again:
    /// another app was playing, or the headphones came out.
    private(set) var held = false

    @ObservationIgnored var world: World { didSet { refresh() } }
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let center: NotificationCenter
    @ObservationIgnored private var chats: Set<ObjectIdentifier> = []
    /// Turned on by hand: heard with the silent switch on, too.
    @ObservationIgnored private var asked = false
    /// Held by a call, which gives it back.
    @ObservationIgnored private var interrupted = false
    /// Pages over the chat with a sound of their own.
    @ObservationIgnored private var hushes = 0
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var starting: Task<Void, Never>?
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var watching = false
    @ObservationIgnored nonisolated(unsafe) private var observers: [NSObjectProtocol] = []

    var isPlaying: Bool { player?.isPlaying == true }

    init(world: World = World(), defaults: UserDefaults = .standard, center: NotificationCenter = .default) {
        self.world = world
        self.defaults = defaults
        self.center = center
        muted = defaults.bool(forKey: Self.mutedKey)
        observe()
    }

    deinit {
        for o in observers { center.removeObserver(o) }
    }

    /// A chat with a stocking in it came on screen, or left it.
    func show(_ chat: ObjectIdentifier, _ on: Bool) {
        guard on != chats.contains(chat) else { return }
        if on { chats.insert(chat) } else { chats.remove(chat) }
        if chats.isEmpty {
            if held { held = false }
            interrupted = false
        }
        watch()
        tick()
        refresh()
    }

    /// The switch.
    func toggle() {
        if isOn {
            muted = true
            asked = false
        } else {
            muted = false
            held = false
            interrupted = false
            asked = true
        }
        defaults.set(muted, forKey: Self.mutedKey)
        refresh(tapped: true)
    }

    /// A page with a sound of its own opened over the chat, or closed.
    func hush(_ on: Bool) {
        hushes += on ? 1 : -1
        refresh()
    }

    private var wanted: Bool { !chats.isEmpty && isOn && Christmas.isOn() && world.front() }
    private var clear: Bool { wanted && hushes == 0 && !world.busy() }

    /// Plays or stops, as things are now.
    func refresh(tapped: Bool = false) {
        guard clear else { return stop() }
        guard !isPlaying, tapped || starting == nil else { return }
        starting?.cancel()
        starting = Task { [weak self, patience = world.patience] in
            if !tapped { try? await Task.sleep(for: patience) }
            guard !Task.isCancelled else { return }
            await self?.start(tapped: tapped)
            if !Task.isCancelled { self?.starting = nil }
        }
    }

    private func start(tapped: Bool) async {
        if !tapped, world.othersPlay() { return hold() }
        guard let file = await world.file(asked), !Task.isCancelled, clear else { return }
        if !tapped, world.othersPlay() { return hold() }
        if player == nil {
            guard let p = try? AVAudioPlayer(contentsOf: file) else {
                try? FileManager.default.removeItem(at: file)
                return
            }
            p.numberOfLoops = -1
            player = p
        }
        let session = AVAudioSession.sharedInstance()
        do {
            // By itself, the silent switch is kept to; asked for, it is heard.
            try session.setCategory(asked ? .playback : .ambient, mode: .default)
            try session.setActive(true)
        } catch {
            Log.chat.error("christmas music: no audio session: \(error.localizedDescription)")
            return
        }
        player?.volume = 0
        guard player?.play() == true else { return player = nil }
        player?.setVolume(world.volume, fadeDuration: 0.6)
    }

    /// Not until the reader asks.
    private func hold() {
        held = true
        asked = false
        stop()
    }

    private func stop() {
        starting?.cancel()
        starting = nil
        guard let player, player.isPlaying else { return }
        player.pause()
        // Another sound of Biny's has the session now: leave it be. So has a
        // full-screen video, whose mode is its own.
        let session = AVAudioSession.sharedInstance()
        guard !world.busy(), session.category == .playback, session.mode == .default, session.categoryOptions.isEmpty else { return }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(.soloAmbient)
    }

    // MARK: What it listens for

    /// Biny reading aloud or playing a voice message, while a chat is on
    /// screen; dictation says so itself (Dictation.state).
    private func watch() {
        guard !chats.isEmpty, !watching else { return }
        watching = true
        withObservationTracking { _ = world.busy() } onChange: { [weak self] in
            Task { @MainActor in
                self?.watching = false
                self?.watch()
                self?.refresh()
            }
        }
    }

    /// Christmas begins and ends by the clock, and a tune that couldn't be
    /// fetched is tried again.
    private func tick() {
        guard !chats.isEmpty else {
            ticker?.cancel()
            ticker = nil
            return
        }
        guard ticker == nil else { return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled else { return }
                self?.refresh()
            }
        }
    }

    private func observe() {
        func on(_ name: Notification.Name, _ act: @escaping @MainActor @Sendable (ChristmasMusic, UInt?) -> Void, key: String = "") {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let raw = note.userInfo?[key] as? UInt
                MainActor.assumeIsolated { if let self { act(self, raw) } }
            })
        }
        on(UIApplication.didEnterBackgroundNotification, { m, _ in
            // Taken in another app, a call isn't always said to be over.
            if m.interrupted { m.held = false }
            m.interrupted = false
            m.refresh()
        })
        on(UIApplication.didBecomeActiveNotification, { m, _ in m.refresh() })
        on(AVAudioSession.mediaServicesWereResetNotification, { m, _ in
            m.player = nil
            m.refresh()
        })
        on(AVAudioSession.interruptionNotification, { m, raw in
            switch raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) {
            case .began: m.interrupt()
            case .ended: m.resume()
            default: break
            }
        }, key: AVAudioSessionInterruptionTypeKey)
        on(AVAudioSession.silenceSecondaryAudioHintNotification, { m, raw in
            if raw.flatMap(AVAudioSession.SilenceSecondaryAudioHintType.init(rawValue:)) == .begin, m.wanted { m.hold() }
        }, key: AVAudioSessionSilenceSecondaryAudioHintTypeKey)
        on(AVAudioSession.routeChangeNotification, { m, raw in
            // The headphones came out: not into the room.
            if raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:)) == .oldDeviceUnavailable, m.wanted { m.hold() }
        }, key: AVAudioSessionRouteChangeReasonKey)
    }

    private func interrupt() {
        guard wanted else { return }
        interrupted = true
        held = true
        stop()
    }

    private func resume() {
        guard interrupted else { return }
        interrupted = false
        held = false
        refresh()
    }
}

/// The tune, if a file of it is in the caches. Biny ships and downloads none.
@MainActor
enum ChristmasTune {
    static func file(constrained: Bool) async -> URL? {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("christmas", isDirectory: true)
        let file = dir.appendingPathComponent("jingle-bells.m4a")
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }
}

/// Tells the music whether the chat it lies in is on screen: pushed over, on
/// another tab or closed, a view is in no window.
struct ChristmasEar: UIViewRepresentable {
    /// The chat has a stocking.
    var hears: Bool

    func makeUIView(context: Context) -> Ear { Ear() }
    func updateUIView(_ view: Ear, context: Context) { view.hears = hears }
    static func dismantleUIView(_ view: Ear, coordinator: ()) { view.hears = false }

    final class Ear: UIView {
        var hears = false {
            didSet { if hears != oldValue { tell() } }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            tell()
        }

        private func tell() { ChristmasMusic.shared.show(ObjectIdentifier(self), hears && window != nil) }
    }
}

extension EnvironmentValues {
    /// False for a chat that is kept behind another tab of its page.
    @Entry var chatOnShow = true
}

/// The desktop's sound icon in a 24-point square: a speaker, and a wave or,
/// muted, a cross.
struct ChristmasSpeaker: Shape {
    var muted: Bool

    func path(in rect: CGRect) -> Path {
        var p = Path()
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x / 24 * rect.width, y: rect.minY + y / 24 * rect.height)
        }
        p.addLines([at(11, 5), at(6, 9), at(2, 9), at(2, 15), at(6, 15), at(11, 19)])
        p.closeSubpath()
        if muted {
            p.addLines([at(22, 9), at(16, 15)])
            p.addLines([at(16, 9), at(22, 15)])
        } else {
            p.move(to: at(15.54, 8.46))
            p.addArc(center: at(12, 12), radius: 5 / 24 * rect.width, startAngle: .degrees(-45), endAngle: .degrees(45), clockwise: false)
        }
        return p
    }
}
