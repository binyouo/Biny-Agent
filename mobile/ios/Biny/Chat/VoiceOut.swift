// Biny's replies, read out. In the personal conversation each reply has a
// speaker: tap it and she reads it, tap again and she stops. A message the
// reader said out loud (hold to talk) is answered out loud too, once the
// turn ends, unless Settings → Voice says not to.
//
// The voice is the Mac's (POST /api/tts/generate, the on-device sherpa
// voice the desktop reads with), so she sounds the same on both. The reply
// is cut into sentences and each is fetched while the one before it plays.
// A Mac that can't answer (unreachable, no voice installed, too slow)
// hands over to the phone's own voice for the rest, so reading works
// offline too.
//
// Sound goes out under .playback, mixing with (and ducking) whatever else
// is playing rather than stopping it. Dictation takes the same session for
// the microphone (.record), so starting to talk stops the reading, and a
// reading never starts while the microphone is open.

import AVFoundation
import Observation
import SwiftUI
import UIKit

// MARK: - Text

enum SpeechText {
    private static let fenceRe = try! NSRegularExpression(pattern: #"```[\s\S]*?(```|$)"#)
    private static let imageRe = try! NSRegularExpression(pattern: #"!\[[^\]]*\]\([^)]*\)"#)
    private static let linkRe = try! NSRegularExpression(pattern: #"@?\[([^\]]*)\]\([^)]*\)"#)
    private static let urlRe = try! NSRegularExpression(pattern: #"https?://[^\s)）]+"#)
    private static let htmlTagRe = try! NSRegularExpression(pattern: #"</?[A-Za-z][^>\n]*>"#)
    private static let inlineCodeRe = try! NSRegularExpression(pattern: #"`([^`\n]*)`"#)
    private static let tableRuleRe = try! NSRegularExpression(pattern: #"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$"#)
    private static let hrRe = try! NSRegularExpression(pattern: #"^\s*([-*_]\s*){3,}$"#)
    private static let headingRe = try! NSRegularExpression(pattern: #"^\s{0,3}#{1,6}\s+"#)
    private static let quoteRe = try! NSRegularExpression(pattern: #"^\s*>\s?"#)
    private static let bulletRe = try! NSRegularExpression(pattern: #"^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?"#)
    private static let emphRe = try! NSRegularExpression(pattern: #"(\*\*|__|~~|\*)"#)
    private static let horizSpaceRe = try! NSRegularExpression(pattern: #"[ \t]+"#)

    private static func sub(_ s: String, _ re: NSRegularExpression, _ template: String) -> String {
        re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: template)
    }

    private static func hasMatch(_ s: String, _ re: NSRegularExpression) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// Markdown as a voice says it: no code, no URLs, no markup.
    static func spoken(_ markdown: String) -> String {
        var s = markdown
        if s.contains("```") { s = sub(s, fenceRe, "\n") }
        if s.contains("![") { s = sub(s, imageRe, "") }
        if s.contains("[") { s = sub(s, linkRe, "$1") }
        if s.contains("http") { s = sub(s, urlRe, "") }
        if s.contains("<") { s = sub(s, htmlTagRe, "") }
        if s.contains("`") { s = sub(s, inlineCodeRe, "$1") }
        var lines: [String] = []
        for raw in s.components(separatedBy: "\n") {
            // Table rules and horizontal rules say nothing.
            if hasMatch(raw, tableRuleRe) || hasMatch(raw, hrRe) { continue }
            var line = raw
            if line.contains("#") { line = sub(line, headingRe, "") }
            if line.contains(">") { line = sub(line, quoteRe, "") }
            line = sub(line, bulletRe, "")
            if line.contains("|") { line = line.replacingOccurrences(of: "|", with: " ") }
            lines.append(line)
        }
        s = lines.joined(separator: "\n")
        s = sub(s, emphRe, "")
        s = sub(s, horizSpaceRe, " ")
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The longest piece fetched at once: a sentence longer than this is cut
    /// at a comma (or anywhere) so the first sound comes quickly. Mirrors
    /// the desktop's TTS_MAX_CHUNK_RUNES_ZH / _EN.
    static let maxHan = 30
    static let maxLatin = 80

    /// Sentence-sized pieces of already spoken text, in order.
    static func chunks(_ text: String) -> [String] {
        var out: [String] = []
        for sentence in sentences(text) {
            let max = isMostlyHan(sentence) ? maxHan : maxLatin
            for piece in cut(sentence, max: max) {
                let t = piece.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !t.isEmpty else { continue }
                if !hasContent(t) {
                    // A lone "……" or emoji rides with the sentence before it.
                    if let last = out.popLast() { out.append(last + t) }
                    continue
                }
                out.append(t)
            }
        }
        return out
    }

    private static let enders: Set<Character> = ["。", "！", "？", "!", "?", "；", ";", "…"]
    private static let closers: Set<Character> = ["”", "’", "」", "』", "）", ")", "\"", "'", "》", "】"]
    private static let softBreaks: Set<Character> = ["，", ",", "、", "：", ":", " "]

    static func sentences(_ text: String) -> [String] {
        let chars = Array(text)
        var out: [String] = []
        var current = ""
        var i = 0
        func emit() {
            let t = current.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { out.append(t) }
            current = ""
        }
        while i < chars.count {
            let c = chars[i]
            if c == "\n" {
                emit()
                i += 1
                continue
            }
            current.append(c)
            let next: Character? = i + 1 < chars.count ? chars[i + 1] : nil
            // A full stop ends a sentence only before a space or the end:
            // "3.14" and "v1.2" stay whole.
            let ends = enders.contains(c) || (c == "." && (next == nil || next!.isWhitespace))
            i += 1
            if ends {
                // "？！", "……" and a closing quote stay with their sentence.
                while i < chars.count, enders.contains(chars[i]) || closers.contains(chars[i]) || chars[i] == "." {
                    current.append(chars[i])
                    i += 1
                }
                emit()
            }
        }
        emit()
        return out
    }

    private static func cut(_ sentence: String, max: Int) -> [String] {
        var rest = Array(sentence)
        var out: [String] = []
        while rest.count > max {
            // The last comma (or space) inside the limit, not too early.
            var at = -1
            for j in stride(from: max - 1, through: max / 3, by: -1) where softBreaks.contains(rest[j]) {
                at = j
                break
            }
            let end = at >= 0 ? at + 1 : max
            out.append(String(rest[..<end]))
            rest = Array(rest[end...])
        }
        if !rest.isEmpty { out.append(String(rest)) }
        return out
    }

    static func hasContent(_ s: String) -> Bool {
        s.unicodeScalars.contains { CharacterSet.alphanumerics.contains($0) }
    }

    static func isHan(_ u: Unicode.Scalar) -> Bool {
        (0x4E00...0x9FFF).contains(u.value) || (0x3400...0x4DBF).contains(u.value) || (0x3040...0x30FF).contains(u.value)
    }

    static func isMostlyHan(_ s: String) -> Bool {
        var han = 0, latin = 0
        for u in s.unicodeScalars {
            if isHan(u) { han += 1 } else if CharacterSet.letters.contains(u) { latin += 1 }
        }
        // A Han character carries about a word; a Latin letter a fifth of one.
        return han * 5 >= latin && han > 0
    }

    /// The phone voice for a piece: Chinese unless it is plainly English.
    static func language(of s: String) -> String {
        if s.unicodeScalars.contains(where: { (0x3040...0x30FF).contains($0.value) }) { return "ja-JP" }
        if s.unicodeScalars.contains(where: isHan) { return "zh-CN" }
        return s.unicodeScalars.contains(where: { CharacterSet.letters.contains($0) }) ? "en-US" : "zh-CN"
    }
}

// MARK: - Seams

/// The Mac's voice: a piece of text in, a playable clip out.
protocol VoiceSource: Sendable {
    func audio(for text: String) async throws -> Data
}

/// Where the sound comes out. AVFoundation on a phone; a recorder in tests.
@MainActor protocol VoiceSink: AnyObject {
    /// Takes the audio session for playback; false if it can't be had.
    func begin() -> Bool
    /// Plays a clip to its end; false if it couldn't be played at all.
    func play(_ audio: Data) async -> Bool
    /// The phone's own voice, to the end of the text.
    func say(_ text: String) async
    /// Cuts off what is playing; a pending play or say returns at once.
    func halt()
    /// Done for now: lets the session go so other audio comes back up.
    func end()
}

struct MacVoice: VoiceSource {
    let backend: any Backend

    func audio(for text: String) async throws -> Data {
        let body = try JSONSerialization.data(withJSONObject: ["text": text])
        // The raw body: the reply is a WAV, not JSON.
        let r = try await backend.request("POST", "/api/tts/generate", headers: ["content-type": "application/json"], body: body)
        guard r.isOK, !r.body.isEmpty, r.headers["content-type"]?.hasPrefix("audio/") ?? true else {
            throw APIError(status: r.status, message: r.json?["error"]?.string ?? String(localized: "No voice from the Mac (HTTP \(r.status))"))
        }
        return r.body
    }
}

// MARK: - The reader

@MainActor @Observable
final class VoiceOut {
    enum Phase: Equatable {
        case idle
        /// Waiting for the first sound.
        case loading
        case speaking
    }

    static let shared = VoiceOut()

    /// Settings → Voice: answer a spoken message out loud. Off unless
    /// turned on (never set reads as off); off, only the speaker reads.
    static let autoReadKey = "voiceOut.autoRead"
    static var autoReadSetting: Bool { autoReadSetting(in: .standard) }
    static func autoReadSetting(in defaults: UserDefaults) -> Bool {
        defaults.object(forKey: autoReadKey) as? Bool ?? false
    }

    /// Settings → Voice: read with the phone's own voice, not the Mac's.
    /// Off (never set) means Biny's voice from the Mac, the phone's when the
    /// Mac can't.
    static let phoneFirstKey = "voiceOut.phoneFirst"

    /// The message being read (the last one of a turn read as one).
    private(set) var activeId: String?
    private(set) var phase: Phase = .idle

    func phase(of id: String) -> Phase { activeId == id ? phase : .idle }

    @ObservationIgnored private let sink: any VoiceSink
    @ObservationIgnored var micBusy: @MainActor () -> Bool = { Dictation.anyActive }
    @ObservationIgnored var autoRead: @MainActor () -> Bool = { VoiceOut.autoReadSetting }
    @ObservationIgnored var phoneFirst: @MainActor () -> Bool = { UserDefaults.standard.bool(forKey: VoiceOut.phoneFirstKey) }
    @ObservationIgnored var now: () -> Date = Date.init
    /// How long one piece may take on the Mac before the phone reads it.
    @ObservationIgnored var pieceTimeout: Duration = .seconds(12)
    /// Pieces fetched ahead of the one playing.
    @ObservationIgnored var lookahead = 2
    /// After the Mac fails, how long to go straight to the phone's voice
    /// instead of waiting on it again.
    @ObservationIgnored var macCooldown: TimeInterval = 120
    @ObservationIgnored private(set) var macQuietUntil: Date?
    @ObservationIgnored private var job: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var awaiting: [String: Awaiting] = [:]
    @ObservationIgnored nonisolated(unsafe) private var observers: [NSObjectProtocol] = []

    private struct Awaiting {
        var known: Set<String>
        var since: Date
    }

    /// A voice turn not answered within this long is not read when it is.
    static let replyWindow: TimeInterval = 15 * 60

    init(sink: (any VoiceSink)? = nil) {
        self.sink = sink ?? SystemVoiceSink()
        guard sink == nil else { return }
        // A call takes the audio, and an app in the background has none
        // (there is no background audio mode): stop rather than sit
        // "speaking" over silence.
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

    /// The speaker: reads the message, or stops it if it is the one reading.
    func toggle(id: String, text: String, source: (any VoiceSource)?) {
        if activeId == id {
            stop()
            return
        }
        speak(id: id, text: text, source: source)
    }

    @discardableResult
    func speak(id: String, text: String, source: (any VoiceSource)?) -> Bool {
        stop()
        // One voice at a time: reading aloud stops a voice message playing.
        VoiceNotePlayer.shared.stop()
        let pieces = SpeechText.chunks(SpeechText.spoken(text))
        guard !pieces.isEmpty, !micBusy(), sink.begin() else { return false }
        generation &+= 1
        let mine = generation
        activeId = id
        phase = .loading
        let mac = phoneFirst() || macQuietUntil.map { now() < $0 } == true ? nil : source
        job = Task { [weak self] in await self?.run(pieces, mac: mac, generation: mine) }
        return true
    }

    func stop() {
        guard activeId != nil || job != nil else { return }
        generation &+= 1
        job?.cancel()
        job = nil
        sink.halt()
        activeId = nil
        phase = .idle
        sink.end()
    }

    private func run(_ pieces: [String], mac: (any VoiceSource)?, generation mine: Int) async {
        var mac = mac
        var fetches: [Int: Task<Data?, Never>] = [:]
        defer { for t in fetches.values { t.cancel() } }
        let timeout = pieceTimeout
        for i in pieces.indices {
            if let source = mac {
                for j in i...min(i + lookahead, pieces.count - 1) where fetches[j] == nil {
                    let text = pieces[j]
                    fetches[j] = Task { await Self.fetch(text, from: source, timeout: timeout) }
                }
            }
            var played = false
            if mac != nil, let fetch = fetches[i] {
                let audio = await fetch.value
                guard mine == generation else { return }
                if let audio {
                    phase = .speaking
                    played = await sink.play(audio)
                    guard mine == generation else { return }
                }
                if !played {
                    // One voice for the whole reply: the phone's from here on.
                    mac = nil
                    macQuietUntil = now().addingTimeInterval(macCooldown)
                    for t in fetches.values { t.cancel() }
                    fetches = [:]
                }
            }
            if !played {
                phase = .speaking
                await sink.say(pieces[i])
                guard mine == generation else { return }
            }
        }
        guard mine == generation else { return }
        job = nil
        activeId = nil
        phase = .idle
        sink.end()
    }

    /// One piece from the Mac, or nil when it fails or takes too long.
    nonisolated static func fetch(_ text: String, from source: any VoiceSource, timeout: Duration) async -> Data? {
        await withTaskGroup(of: Data?.self) { group in
            group.addTask { try? await source.audio(for: text) }
            group.addTask {
                try? await Task.sleep(for: timeout)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }

    /// Mac failures are forgotten (a voice was just installed, the Mac is back).
    func forgetMacFailure() { macQuietUntil = nil }

    // MARK: Voice in, voice out

    /// The reader just said a message out loud in `thread`: the reply to it
    /// is read when the turn ends. Everything already there is not the reply.
    func expectReply(thread: String, messages: [ChatMessage]) {
        awaiting[thread] = Awaiting(known: Set(messages.lazy.filter { $0.role == .assistant }.map(\.id)), since: now())
    }

    /// A typed message: its reply is read only by the speaker.
    func forgetReply(thread: String) {
        awaiting[thread] = nil
    }

    func isAwaitingReply(thread: String) -> Bool { awaiting[thread] != nil }

    /// The turn in `thread` is over (or a message landed while it is idle):
    /// read what she said since the spoken message, if anything. Returns
    /// the id read under, nil if nothing started.
    @discardableResult
    func turnEnded(thread: String, messages: [ChatMessage], source: (any VoiceSource)?) -> String? {
        guard let wait = awaiting[thread] else { return nil }
        guard now().timeIntervalSince(wait.since) < Self.replyWindow else {
            awaiting[thread] = nil
            return nil
        }
        let replies = Self.replies(in: messages, after: wait.known)
        // Not answered yet (the turn hasn't really started): keep waiting.
        guard let last = replies.last else { return nil }
        awaiting[thread] = nil
        guard autoRead() else { return nil }
        let text = replies.map(\.plainText).joined(separator: "\n")
        return speak(id: last.id, text: text, source: source) ? last.id : nil
    }

    /// What she said that wasn't there before: her own words, not a notice
    /// of no output or a repeat the Mac hid.
    static func replies(in messages: [ChatMessage], after known: Set<String>) -> [ChatMessage] {
        messages.filter { m in
            m.role == .assistant && !known.contains(m.id) && !m.isOptimistic
                && !m.isSilentReply && !m.isHiddenRepeat && !m.metadata.isCompactionSummary
                && SpeechText.hasContent(m.plainText)
        }
    }

    /// Leaving the conversation (another page, another thread) ends both
    /// the reading and the wait.
    func leave(thread: String) {
        awaiting[thread] = nil
        stop()
    }
}

// MARK: - AVFoundation

/// Plays the Mac's clips with AVAudioPlayer and the phone's voice with
/// AVSpeechSynthesizer, both on the shared session under .playback.
@MainActor
final class SystemVoiceSink: NSObject, VoiceSink {
    private var player: AVAudioPlayer?
    /// The phone's voice, made when it is first to speak: making it asks the
    /// system's speech service and waits for the answer, and every reply's
    /// footer reaches this object, so the first chat of a launch waited for
    /// a voice nobody had asked for (postmortem/473).
    private var synth: AVSpeechSynthesizer?
    private let waiter = Waiter()
    /// What play() or say() is waiting on.
    private var current: AnyObject?
    private var active = false

    private func voice() -> AVSpeechSynthesizer {
        if let synth { return synth }
        let made = AVSpeechSynthesizer()
        made.delegate = waiter
        made.usesApplicationAudioSession = true
        synth = made
        return made
    }

    func begin() -> Bool {
        let session = AVAudioSession.sharedInstance()
        do {
            // Dictation leaves the session in .record: switch it back.
            if session.category != .playback || session.mode != .spokenAudio {
                try session.setCategory(.playback, mode: .spokenAudio, options: [.mixWithOthers, .duckOthers])
            }
            try session.setActive(true)
            active = true
            return true
        } catch {
            Log.chat.error("voice out: no audio session: \(error.localizedDescription)")
            return false
        }
    }

    func play(_ audio: Data) async -> Bool {
        guard let player = try? AVAudioPlayer(data: audio) else { return false }
        player.delegate = waiter
        guard player.prepareToPlay(), player.play() else { return false }
        self.player = player
        current = player
        await waiter.wait(for: player)
        if self.player === player { self.player = nil }
        if current === player { current = nil }
        return true
    }

    func say(_ text: String) async {
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice(language: SpeechText.language(of: text))
        u.rate = AVSpeechUtteranceDefaultSpeechRate
        current = u
        voice().speak(u)
        await waiter.wait(for: u)
        if current === u { current = nil }
    }

    func halt() {
        player?.stop()
        player = nil
        if let synth, synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        // AVAudioPlayer.stop() calls no delegate: end the wait by hand.
        if let current { waiter.finish(current) }
        current = nil
    }

    func end() {
        guard active else { return }
        active = false
        // The microphone may have the session now; leave it be.
        guard !Dictation.anyActive else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The delegate end of play() and say(). Each wait is for one clip or
    /// utterance, so a late callback from one that was cut off (didCancel
    /// arrives after the next has started) can't end the next one early.
    /// Callbacks may come on any queue (PM-280: a main-actor closure called
    /// off the main queue crashes), so they are nonisolated and locked.
    nonisolated private final class Waiter: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var waiting: (key: AnyObject, continuation: CheckedContinuation<Void, Never>)?
        /// Finished before anyone waited on them. Held, so no new object
        /// takes an old one's place in here.
        private var done: [AnyObject] = []

        @MainActor func wait(for key: AnyObject) async {
            await withCheckedContinuation { c in
                lock.lock()
                if let i = done.firstIndex(where: { $0 === key }) {
                    done.remove(at: i)
                    lock.unlock()
                    c.resume()
                    return
                }
                let old = waiting
                waiting = (key, c)
                lock.unlock()
                old?.continuation.resume()
            }
        }

        nonisolated func finish(_ key: AnyObject) {
            lock.lock()
            guard let w = waiting, w.key === key else {
                done.append(key)
                if done.count > 16 { done.removeFirst() }
                lock.unlock()
                return
            }
            waiting = nil
            lock.unlock()
            w.continuation.resume()
        }

        nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) { finish(player) }
        nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) { finish(player) }
        nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finish(utterance) }
        nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { finish(utterance) }
    }
}

// MARK: - The speaker

/// Beside her last bubble: read this reply, or stop.
struct SpeakButton: View {
    let id: String
    let text: String
    @Environment(AppModel.self) private var app: AppModel?
    private let voice = VoiceOut.shared

    var body: some View {
        let phase = voice.phase(of: id)
        Button {
            Haptics.selection()
            voice.toggle(id: id, text: text, source: app?.api.map { MacVoice(backend: $0.backend) })
        } label: {
            ZStack {
                switch phase {
                case .idle:
                    Image(systemName: "speaker.wave.2")
                case .loading:
                    Spinner(size: .mini)
                case .speaking:
                    Image(systemName: "stop.fill")
                }
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(phase == .idle ? Theme.Personal.muted : Theme.accent)
            .frame(width: 28, height: 28)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(phase == .idle ? "Read Aloud" : "Stop Reading")
    }
}
