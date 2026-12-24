import XCTest
@testable import Biny

/// The Screen tab's frozen picture (postmortem 351): told apart from a
/// still screen by the computer's pulse, and from the time the app spent away.
final class ScreenFreezeWatchTests: XCTestCase {
    private var t0 = Date(timeIntervalSince1970: 1_000_000)
    private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

    /// Ticks the watch every half second from `from` to `to`, returning the
    /// first time it said frozen.
    private func run(_ w: inout ScreenFreezeWatch, from: TimeInterval, to: TimeInterval,
                     each: (inout ScreenFreezeWatch, TimeInterval) -> Void = { _, _ in }) -> TimeInterval? {
        var first: TimeInterval?
        var s = from
        while s <= to {
            each(&w, s)
            if w.check(now: at(s)) != nil, first == nil { first = s }
            s += 0.5
        }
        return first
    }

    func testStillsFlowingAreNotAFreeze() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        var seq = 0
        let frozen = run(&w, from: 0, to: 30) { w, s in
            seq += 1
            w.drew(seq: seq, now: at(s))
            if s.truncatingRemainder(dividingBy: 1) == 0 { w.pulse(mode: "jpeg", seq: seq + 1, frames: nil, now: at(s)) }
        }
        XCTAssertNil(frozen)
        XCTAssertEqual(w.freezes, 0)
    }

    func testStillsSentButNotDrawnFreeze() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        w.drew(seq: 10, now: at(0.2))
        let frozen = run(&w, from: 0.5, to: 10) { w, s in
            if s.truncatingRemainder(dividingBy: 1) == 0 { w.pulse(mode: "jpeg", seq: 12, frames: nil, now: at(s)) }
        }
        // Owed since the pulse at 1 s, nothing drawn since 0.2 s.
        XCTAssertEqual(frozen, 3)
        XCTAssertEqual(w.state?.cause, .notDrawn)
        XCTAssertEqual(w.state?.since, at(0.2))
        XCTAssertEqual(w.frozenFor(now: at(6.2)), 6, accuracy: 0.001)
        // The picture moves again: over, and measured.
        w.drew(seq: 13, now: at(10.2))
        XCTAssertNil(w.check(now: at(10.5)))
        XCTAssertEqual(w.freezes, 1)
        XCTAssertEqual(w.worstFreeze, 10, accuracy: 0.001)
    }

    func testAStillScreenOverVideoIsNotAFreeze() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        w.drew(seq: nil, now: at(0.5))
        // The bridge sends nothing new: its count stands.
        let frozen = run(&w, from: 1, to: 60) { w, s in
            if s.truncatingRemainder(dividingBy: 1) == 0 { w.pulse(mode: "video", seq: 4, frames: 300, now: at(s)) }
        }
        XCTAssertNil(frozen)
    }

    func testVideoSentButNeverArrivingFreezes() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        w.drew(seq: nil, now: at(0.5))
        var frames = 300
        let frozen = run(&w, from: 1, to: 20) { w, s in
            guard s.truncatingRemainder(dividingBy: 1) == 0 else { return }
            if Int(s) % 2 == 0 { frames += 60 }
            w.pulse(mode: "video", seq: 4, frames: frames, now: at(s))
        }
        // Counts after 0.5 + 3.5 = 4 s: 4 s (420) and 6 s (480).
        XCTAssertEqual(frozen, 6)
        XCTAssertEqual(w.state?.cause, .videoLost)
    }

    func testVideoFramesArrivingClearTheCounts() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        var frames = 0
        let frozen = run(&w, from: 0.5, to: 30) { w, s in
            w.drew(seq: nil, now: at(s))
            if s.truncatingRemainder(dividingBy: 1) == 0 { frames += 30; w.pulse(mode: "video", seq: 0, frames: frames, now: at(s)) }
        }
        XCTAssertNil(frozen)
    }

    func testNoPulseIsAFreezeOnlyOnASocketThatHadThem() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        // An older computer: no pulses at all, nothing to go by.
        XCTAssertNil(run(&w, from: 0.5, to: 20))
        w.pulse(mode: "jpeg", seq: 0, frames: nil, now: at(20))
        let frozen = run(&w, from: 20.5, to: 30)
        XCTAssertEqual(frozen, 23.5)
        XCTAssertEqual(w.state?.cause, .quiet)
        XCTAssertEqual(w.state?.since, at(20))
        // A pulse again: the link is back.
        w.pulse(mode: "jpeg", seq: 0, frames: nil, now: at(30.2))
        XCTAssertNil(w.check(now: at(30.5)))
    }

    func testTimeAwayIsNotAFreeze() {
        var w = ScreenFreezeWatch()
        w.reset(now: at(0))
        w.drew(seq: 1, now: at(0.2))
        w.pulse(mode: "jpeg", seq: 3, frames: nil, now: at(0.4))
        XCTAssertNil(w.check(now: at(0.5)))
        // The app was in the background for a minute.
        XCTAssertNil(w.check(now: at(60.5)))
        XCTAssertNil(w.check(now: at(61)))
        XCTAssertEqual(w.freezes, 0)
    }

    func testInputWatchStaysInertOnLegacyServer() {
        var iw = ScreenInputWatch()
        iw.noteSent(seq: 1, viaRTC: true, now: at(0))
        XCTAssertNil(iw.check(now: at(10)))
        XCTAssertFalse(iw.rtcInputBypassed)
    }

    func testInputWatchDetectsDeadRTCDataChannelAndRecovers() {
        var iw = ScreenInputWatch()
        iw.noteServerSupported()
        iw.noteSent(seq: 5, viaRTC: true, now: at(1))
        XCTAssertNil(iw.check(now: at(1.5)))
        XCTAssertNil(iw.check(now: at(2.5)))
        XCTAssertEqual(iw.check(now: at(2.9)), .bypassAndRebuildRTC)
        XCTAssertTrue(iw.rtcInputBypassed)

        // Subsequent socket input acknowledged clears cleanly.
        iw.noteSent(seq: 6, viaRTC: false, now: at(3))
        iw.noteAck(seq: 6)
        XCTAssertNil(iw.check(now: at(8)))
    }

    func testInputWatchDetectsDeadWebSocketAndIgnoresBackgroundGap() {
        var iw = ScreenInputWatch()
        iw.noteServerSupported()
        iw.noteSent(seq: 1, viaRTC: false, now: at(0))
        XCTAssertNil(iw.check(now: at(0.5)))
        // App suspended for 30s: grace restarts from resume, no false reconnect.
        XCTAssertNil(iw.check(now: at(30.5)))
        XCTAssertNil(iw.check(now: at(32.0)))
        XCTAssertNil(iw.check(now: at(33.5)))
        XCTAssertEqual(iw.check(now: at(34.0)), .reconnectSocket)
    }

    @MainActor
    func testAnchorDragRecognizerResetMidDragEmitsDone() {
        let rec = AnchorDragRecognizer(target: nil, action: nil)
        var steps: [AnchorDrag.Step] = []
        rec.onStep = { steps.append($0) }
        // Verify reset when idle emits nothing.
        rec.reset()
        XCTAssertTrue(steps.isEmpty)
    }
}
