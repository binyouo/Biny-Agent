// A voice message (Telegram-style voice capsule) as messages carry it in
// `metadata.voice`: `{url, mediaType, durationMs, waveform}`. The user's
// own voice messages in Biny's conversation, and her replies read aloud by
// the Mac, which arrive later through `message_updated`. The url is a
// gallery-cache path on the Mac, fetched through the backend like images;
// a bubble not yet sent plays its recording from the phone (a file:// url).

import CryptoKit
import Foundation

struct VoiceNote: Sendable, Equatable, Codable {
    var url: String
    var mediaType: String
    var durationMs: Int
    /// 0…1 loudness, at most `VoiceWaveform.maxPoints` values; may be empty.
    var waveform: [Double]

    init(url: String, mediaType: String = "audio/mp4", durationMs: Int, waveform: [Double]) {
        self.url = url
        self.mediaType = mediaType
        self.durationMs = max(0, durationMs)
        self.waveform = VoiceWaveform.clipped(waveform)
    }

    /// Nil without a url; everything else is optional on the wire.
    init?(_ json: JSONValue?) {
        guard let j = json, let url = j["url"]?.string?.trimmingCharacters(in: .whitespaces), !url.isEmpty else { return nil }
        self.init(url: url,
                  mediaType: j["mediaType"]?.string ?? "audio/mp4",
                  durationMs: j["durationMs"]?.double.map { Int($0.rounded()) } ?? 0,
                  waveform: j["waveform"]?.array?.compactMap(\.double) ?? [])
    }

    var json: JSONValue {
        [
            "url": .string(url),
            "mediaType": .string(mediaType),
            "durationMs": .number(Double(durationMs)),
            "waveform": .array(waveform.map { .number(($0 * 100).rounded() / 100) }),
        ]
    }

    /// The recording on this phone, for a bubble whose upload is still to come.
    var localFile: URL? { Self.localFile(url) }

    static func localFile(_ url: String) -> URL? {
        guard url.hasPrefix("file://"), let u = URL(string: url), u.isFileURL else { return nil }
        return u
    }

    /// A recording kept from an earlier launch: the app's container moves
    /// between installs and updates, so the file is looked up by name in
    /// today's recordings folder. Nil once the file is gone (the clip can't
    /// be sent any more); a clip already on the Mac is returned as is.
    func relocated(in directory: URL = VoiceNoteFiles.directory) -> VoiceNote? {
        guard let file = localFile else { return self }
        let here = directory.appendingPathComponent(file.lastPathComponent)
        guard FileManager.default.fileExists(atPath: here.path) else { return nil }
        var v = self
        v.url = here.absoluteString
        return v
    }

    /// Where the backend serves the clip: a gallery path as is, a
    /// `http://localhost:<port>/api/…` url as its path. Nil for a file on the
    /// phone, and for anything outside the backend's `/api/` routes.
    static func backendPath(for url: String) -> String? {
        if localFile(url) != nil { return nil }
        if let path = BinyAPI.localPath(of: url), path.hasPrefix("/api/") { return path }
        if url.hasPrefix("/api/") { return url }
        return nil
    }

    /// "0:04", "1:05", "1:02:03".
    static func clock(_ seconds: Double) -> String {
        let s = max(0, Int(seconds.rounded(.down)))
        if s >= 3600 { return String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) }
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /// The file extension for a media type, for the cached copy.
    static func fileExtension(_ mediaType: String) -> String {
        switch mediaType.lowercased() {
        case "audio/wav", "audio/x-wav", "audio/wave": return "wav"
        case "audio/mpeg", "audio/mp3": return "mp3"
        case "audio/aac": return "aac"
        default: return "m4a"
        }
    }
}

extension MessageMetadata {
    /// The message's voice capsule, if it has one.
    var voice: VoiceNote? { VoiceNote(raw["voice"]) }
}

enum VoiceWaveform {
    static let maxPoints = 64

    /// Loudness of one stretch of audio as the meter reads it: speech sits
    /// around -45…-10 dBFS, mapped onto 0…1.
    static func level(rms: Float) -> Double {
        let db = 20 * log10(max(rms, 1e-6))
        return Double(min(1, max(0, (db + 45) / 35)))
    }

    /// Values kept in 0…1 (NaN dropped), at most `maxPoints` of them.
    static func clipped(_ values: [Double]) -> [Double] {
        let clean = values.map { $0.isFinite ? min(1, max(0, $0)) : 0 }
        return clean.count > maxPoints ? downsample(clean, to: maxPoints) : clean
    }

    /// `count` values from many: each the loudest of its stretch, so short
    /// syllables still show. Fewer than `count` come back as they are.
    static func downsample(_ levels: [Double], to count: Int = maxPoints) -> [Double] {
        guard count > 0 else { return [] }
        guard levels.count > count else { return levels }
        return (0..<count).map { i in
            let lo = i * levels.count / count
            let hi = max(lo + 1, (i + 1) * levels.count / count)
            return levels[lo..<hi].max() ?? 0
        }
    }

    /// Exactly `bars` heights for drawing: fewer points are stretched
    /// (interpolated), more are folded (loudest of each stretch). An empty
    /// waveform is a flat row.
    static func bars(_ waveform: [Double], count bars: Int) -> [Double] {
        guard bars > 0 else { return [] }
        guard !waveform.isEmpty else { return Array(repeating: 0, count: bars) }
        if waveform.count == bars { return waveform }
        if waveform.count > bars { return downsample(waveform, to: bars) }
        if waveform.count == 1 { return Array(repeating: waveform[0], count: bars) }
        return (0..<bars).map { i in
            let x = Double(i) * Double(waveform.count - 1) / Double(bars - 1)
            let lo = Int(x.rounded(.down))
            let hi = min(waveform.count - 1, lo + 1)
            let t = x - Double(lo)
            return waveform[lo] * (1 - t) + waveform[hi] * t
        }
    }
}

/// Voice clips on the phone: recordings waiting to go up (and kept for
/// their bubble), and copies of the Mac's clips, keyed by url.
enum VoiceNoteFiles {
    static var directory: URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("VoiceNotes", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// A fresh file for a recording.
    static func newRecording() -> URL {
        directory.appendingPathComponent("rec-\(UUID().uuidString).m4a")
    }

    /// Where the clip behind `url` is kept once fetched.
    static func cached(_ url: String, mediaType: String) -> URL {
        let key = SHA256.hash(data: Data(url.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("clip-\(key).\(VoiceNote.fileExtension(mediaType))")
    }

    /// The recording just uploaded is the Mac's clip: no fetch when its
    /// bubble comes back from the Mac.
    static func seed(_ url: String, mediaType: String, from local: URL) {
        let dest = cached(url, mediaType: mediaType)
        guard !FileManager.default.fileExists(atPath: dest.path) else { return }
        try? FileManager.default.copyItem(at: local, to: dest)
    }
}
