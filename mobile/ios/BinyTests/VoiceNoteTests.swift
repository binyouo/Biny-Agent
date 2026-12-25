import AVFoundation
import XCTest
@testable import Biny

/// Voice messages ride in `metadata.voice` as `{url, mediaType, durationMs,
/// waveform}` (the contract shared with the Mac and the other clients).
final class VoiceNoteTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suite: String!

    override func setUp() {
        super.setUp()
        suite = "VoiceNoteTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func message(_ id: String, role: MessageRole, metadata: JSONValue = .object([:])) -> ChatMessage {
        ChatMessage(.object([
            "id": .string(id),
            "threadId": "t1",
            "message": .object(["role": .string(role.rawValue), "parts": .array([["type": "text", "text": "hello"]])]),
            "metadata": metadata,
        ]))!
    }

    // MARK: Metadata

    func testVoiceIsReadFromMetadata() {
        let m = message("t1--u1", role: .user, metadata: [
            "voice": ["url": "/api/gallery/cache/abc.m4a", "mediaType": "audio/mp4", "durationMs": 4200, "waveform": [0, .number(0.5), 1]],
        ])
        XCTAssertEqual(m.metadata.voice, VoiceNote(url: "/api/gallery/cache/abc.m4a", mediaType: "audio/mp4", durationMs: 4200, waveform: [0, 0.5, 1]))
        XCTAssertNil(message("t1--u2", role: .user).metadata.voice)
    }

    func testOnlyTheUrlIsRequired() {
        XCTAssertNil(VoiceNote(["mediaType": "audio/mp4", "durationMs": 1000]))
        XCTAssertNil(VoiceNote(["url": "  "]))
        let bare = VoiceNote(["url": "/api/gallery/cache/x.wav"])
        XCTAssertEqual(bare?.mediaType, "audio/mp4")
        XCTAssertEqual(bare?.durationMs, 0)
        XCTAssertEqual(bare?.waveform, [])
    }

    func testOutOfRangeValuesAreClipped() {
        let v = VoiceNote(["url": "/api/x", "durationMs": -5, "waveform": [-1, .number(0.4), 3, "loud"]])
        XCTAssertEqual(v?.durationMs, 0)
        XCTAssertEqual(v?.waveform, [0, 0.4, 1])
        let long = VoiceNote(url: "/api/x", durationMs: 1, waveform: Array(repeating: 0.5, count: 200))
        XCTAssertEqual(long.waveform.count, VoiceWaveform.maxPoints)
    }

    func testRoundTripsThroughJSON() {
        let v = VoiceNote(url: "/api/gallery/cache/a.m4a", mediaType: "audio/mp4", durationMs: 3100, waveform: [0.123, 0.5, 0.987])
        let back = VoiceNote(v.json)
        XCTAssertEqual(back?.url, v.url)
        XCTAssertEqual(back?.durationMs, 3100)
        // Two decimals are plenty for a bar's height and keep the frame small.
        XCTAssertEqual(back?.waveform, [0.12, 0.5, 0.99])
        XCTAssertEqual(v.json["durationMs"]?.double, 3100)
    }

    func testOptimisticMessageCarriesTheVoiceAndTheReply() {
        let reply = ReplyTo(messageId: "t1--a1", threadId: "t1", role: .assistant, excerpt: "Pick one.")
        let v = VoiceNote(url: "file:///tmp/rec.m4a", durationMs: 2000, waveform: [0.2])
        let m = ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "B", files: [], replyTo: reply, voice: v)
        XCTAssertEqual(m.metadata.voice, v)
        XCTAssertEqual(m.metadata.replyTo, reply)
        XCTAssertEqual(m.plainText, "B")
        XCTAssertNil(ChatMessage(optimisticId: "optimistic-2", threadId: "t1", text: "x", files: []).metadata.voice)
    }

    func testTheMacsEchoKeepsTheCapsule() {
        var ledger = ThreadLedger()
        var list: [ChatMessage] = []
        let local = VoiceNote(url: "file:///tmp/rec.m4a", durationMs: 2000, waveform: [0.2])
        ledger.merge(ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "hello", files: [], voice: local), into: &list)
        let echo = message("t1--u1", role: .user, metadata: [
            "optimisticId": "optimistic-1",
            "voice": ["url": "/api/gallery/cache/abc.m4a", "mediaType": "audio/mp4", "durationMs": 2000, "waveform": [.number(0.2)]],
        ])
        ledger.merge(echo, into: &list)
        XCTAssertEqual(list.map(\.id), ["t1--u1"])
        XCTAssertEqual(list.first?.metadata.voice?.url, "/api/gallery/cache/abc.m4a")
    }

    // MARK: Where the clip is

    func testBackendPath() {
        XCTAssertEqual(VoiceNote.backendPath(for: "/api/gallery/cache/a.m4a"), "/api/gallery/cache/a.m4a")
        XCTAssertEqual(VoiceNote.backendPath(for: "http://localhost:23001/api/gallery/cache/a.m4a"), "/api/gallery/cache/a.m4a")
        XCTAssertEqual(VoiceNote.backendPath(for: "http://127.0.0.1:23001/api/gallery/cache/a.m4a?v=2"), "/api/gallery/cache/a.m4a?v=2")
        XCTAssertNil(VoiceNote.backendPath(for: "file:///var/mobile/rec.m4a"))
        XCTAssertNil(VoiceNote.backendPath(for: "https://example.com/a.m4a"))
        XCTAssertNil(VoiceNote.backendPath(for: "/Users/a/clip.m4a"))
    }

    func testLocalFile() {
        XCTAssertNotNil(VoiceNote(url: "file:///tmp/rec.m4a", durationMs: 0, waveform: []).localFile)
        XCTAssertNil(VoiceNote(url: "/api/gallery/cache/a.m4a", durationMs: 0, waveform: []).localFile)
    }

    func testCachedFileIsKeyedByUrlWithTheRightExtension() {
        let a = VoiceNoteFiles.cached("/api/gallery/cache/a.m4a", mediaType: "audio/mp4")
        XCTAssertEqual(a, VoiceNoteFiles.cached("/api/gallery/cache/a.m4a", mediaType: "audio/mp4"))
        XCTAssertNotEqual(a, VoiceNoteFiles.cached("/api/gallery/cache/b.m4a", mediaType: "audio/mp4"))
        XCTAssertEqual(a.pathExtension, "m4a")
        XCTAssertEqual(VoiceNoteFiles.cached("/api/x", mediaType: "audio/wav").pathExtension, "wav")
        XCTAssertEqual(VoiceNoteFiles.cached("/api/x", mediaType: "audio/mpeg").pathExtension, "mp3")
    }

    func testRelocatedFindsTheRecordingInTodaysFolder() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try Data([1, 2, 3]).write(to: dir.appendingPathComponent("rec-1.m4a"))
        // Written by an earlier install, whose container had another path.
        let old = VoiceNote(url: "file:///var/mobile/Containers/OLD/Library/Caches/VoiceNotes/rec-1.m4a", durationMs: 1000, waveform: [])
        XCTAssertEqual(old.relocated(in: dir)?.localFile?.standardizedFileURL, dir.appendingPathComponent("rec-1.m4a").standardizedFileURL)
        let gone = VoiceNote(url: "file:///x/rec-2.m4a", durationMs: 1000, waveform: [])
        XCTAssertNil(gone.relocated(in: dir))
        let uploaded = VoiceNote(url: "/api/gallery/cache/a.m4a", durationMs: 1000, waveform: [])
        XCTAssertEqual(uploaded.relocated(in: dir), uploaded)
    }

    // MARK: Outbox

    func testOutboxKeepsTheVoice() {
        let v = VoiceNote(url: "/api/gallery/cache/a.m4a", durationMs: 2500, waveform: [0.1, 0.9])
        SendOutbox.put("t1", id: "o1", text: "said", voice: v, mac: "a", defaults: defaults)
        SendOutbox.put("t1", id: "o2", text: "typed", mac: "a", defaults: defaults)
        let entries = SendOutbox.entries("t1", mac: "a", defaults: defaults)
        XCTAssertEqual(entries.map(\.voice), [v, nil])
    }

    func testOutboxWrittenBeforeVoiceStillReads() throws {
        let old = #"{"t1":[{"id":"o1","text":"old","at":\#(Date().timeIntervalSinceReferenceDate)}]}"#
        defaults.set(Data(old.utf8), forKey: MacScope.key("chat.outbox", "a"))
        let entries = SendOutbox.entries("t1", mac: "a", defaults: defaults)
        XCTAssertEqual(entries.map(\.text), ["old"])
        XCTAssertNil(entries.first?.voice)
    }

    // MARK: Waveform

    func testLevelMapsSpeechLoudnessOntoZeroToOne() {
        XCTAssertEqual(VoiceWaveform.level(rms: 0), 0)
        XCTAssertEqual(VoiceWaveform.level(rms: 1), 1)
        let mid = VoiceWaveform.level(rms: 0.02) // about -34 dBFS
        XCTAssertGreaterThan(mid, 0.2)
        XCTAssertLessThan(mid, 0.5)
    }

    func testDownsampleKeepsTheLoudestOfEachStretch() {
        let levels = (0..<640).map { $0 % 10 == 3 ? 1.0 : 0.1 }
        let out = VoiceWaveform.downsample(levels)
        XCTAssertEqual(out.count, 64)
        XCTAssertTrue(out.allSatisfy { $0 == 1 }, "a short syllable in every stretch still shows")
        XCTAssertEqual(VoiceWaveform.downsample([0.1, 0.2]), [0.1, 0.2])
        XCTAssertEqual(VoiceWaveform.downsample([0.3, 0.1, 0.2, 0.8, 0.5], to: 2), [0.3, 0.8])
        XCTAssertEqual(VoiceWaveform.downsample([0.5], to: 0), [])
    }

    func testBarsAlwaysHaveTheCountAsked() {
        XCTAssertEqual(VoiceWaveform.bars([], count: 5), [0, 0, 0, 0, 0])
        XCTAssertEqual(VoiceWaveform.bars([0.4], count: 3), [0.4, 0.4, 0.4])
        XCTAssertEqual(VoiceWaveform.bars([0, 1], count: 3), [0, 0.5, 1])
        XCTAssertEqual(VoiceWaveform.bars([0.1, 0.9, 0.2, 0.3], count: 2), [0.9, 0.3])
        XCTAssertEqual(VoiceWaveform.bars([0.1, 0.2], count: 2), [0.1, 0.2])
        XCTAssertEqual(VoiceWaveform.bars(Array(repeating: 0.5, count: 64), count: 33).count, 33)
    }

    func testClock() {
        XCTAssertEqual(VoiceNote.clock(0), "0:00")
        XCTAssertEqual(VoiceNote.clock(4.9), "0:04")
        XCTAssertEqual(VoiceNote.clock(65), "1:05")
        XCTAssertEqual(VoiceNote.clock(3723), "1:02:03")
        XCTAssertEqual(VoiceNote.clock(-1), "0:00")
    }

    func testCapsuleGeometry() {
        XCTAssertEqual(VoiceCapsule.waveformWidth(seconds: 0), 96)
        XCTAssertEqual(VoiceCapsule.waveformWidth(seconds: 10), 114)
        XCTAssertEqual(VoiceCapsule.waveformWidth(seconds: 600), 168)
        // 2.5pt bars with 2pt gaps.
        XCTAssertEqual(VoiceCapsule.barCount(width: 96), 21)
    }

    // MARK: Recording

    func testRecorderWritesAacWithLevels() async throws {
        let sampled = await VoiceNoteRecorder.sample(seconds: 2)
        let rec = try XCTUnwrap(sampled)
        defer { try? FileManager.default.removeItem(at: rec.file) }
        XCTAssertEqual(Double(rec.durationMs), 2000, accuracy: 60)
        XCTAssertFalse(rec.waveform.isEmpty)
        XCTAssertLessThanOrEqual(rec.waveform.count, VoiceWaveform.maxPoints)
        XCTAssertGreaterThan(rec.waveform.max() ?? 0, 0.3)
        let file = try AVAudioFile(forReading: rec.file)
        XCTAssertEqual(file.fileFormat.channelCount, 1)
        XCTAssertEqual(file.fileFormat.sampleRate, VoiceNoteRecorder.sampleRate)
        XCTAssertEqual(file.fileFormat.streamDescription.pointee.mFormatID, kAudioFormatMPEG4AAC)
        XCTAssertEqual(rec.note.mediaType, "audio/mp4")
        XCTAssertNotNil(rec.note.localFile)
    }

    func testRecorderTakesTheMicrophonesFormat() async throws {
        // A 48 kHz stereo tap buffer, as a phone's microphone delivers it.
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 2, interleaved: false))
        let rec = try VoiceNoteRecorder()
        for _ in 0..<48 {
            let b = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
            b.frameLength = 1024
            for c in 0..<2 {
                for i in 0..<1024 { b.floatChannelData![c][i] = Float(0.2 * sin(Double(i) * 0.05)) }
            }
            MicTee.shared.attach(rec)
            MicTee.shared.feed(b)
        }
        MicTee.shared.detach(rec)
        let finished = await rec.finish()
        let out = try XCTUnwrap(finished)
        defer { try? FileManager.default.removeItem(at: out.file) }
        // 48 × 1024 frames at 48 kHz is 1.024s.
        XCTAssertEqual(Double(out.durationMs), 1024, accuracy: 80)
    }

    func testNothingRecordedIsNoRecording() async throws {
        let rec = try VoiceNoteRecorder()
        let url = rec.url
        let out = await rec.finish()
        XCTAssertNil(out)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
}
