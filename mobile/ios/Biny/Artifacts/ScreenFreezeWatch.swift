// Whether the phone's picture of the computer stands still while the
// computer is still sending: a frozen picture (postmortem 351). It used to
// look exactly like a still screen; nothing said the picture was old, and
// nothing brought it back.
//
// The computer says it is alive once a second ({type:'pulse'}): the JPEG
// frames it has sent (seq) and, with video, the frames its encoder sent.
//   - JPEG: a frame it sent that is not drawn FREEZE_AFTER later, with no
//     picture drawn meanwhile, is a freeze;
//   - video: its frame count grew between two pulses that both came well
//     after the last frame drawn (the count is the bridge's, every 2 s),
//     so frames were sent that never arrived;
//   - no pulse for PULSE_GONE on a socket that had them: the link under it
//     is stuck.
// A freeze shows on the picture, and one that lasts REBUILD_AFTER rebuilds
// what carries it (the model: the video, or the socket).

import Foundation
import WebRTC

struct ScreenFreezeWatch {
    static let freezeAfter: TimeInterval = 2
    static let pulseGone: TimeInterval = 3.5
    static let rebuildAfter: TimeInterval = 6
    /// A bridge count measured this long before the pulse that carried it,
    /// at most (stats every 2 s, pulses every 1 s, and the way over).
    static let videoCountLag: TimeInterval = 3.5

    enum Cause: String, Equatable {
        case notDrawn = "not drawn"
        case videoLost = "video lost"
        case quiet = "no pulse"
    }

    struct State: Equatable {
        var cause: Cause
        /// When the picture stopped: the last one drawn (quiet: or the last pulse, if later).
        var since: Date
    }

    private(set) var pictureAt: Date?
    private(set) var pulseAt: Date?
    private(set) var pictures = 0
    private(set) var drawnSeq = 0
    /// A JPEG frame the computer said it sent and that is not drawn yet.
    private var pendingSeq = 0
    private var pendingAt: Date?
    /// The video frame counts the pulses carried since the last picture.
    private var counts: [(at: Date, frames: Int)] = []
    private(set) var state: State?
    private(set) var freezes = 0
    private(set) var worstFreeze: TimeInterval = 0
    private var checkedAt: Date?

    /// A new socket: nothing is owed yet.
    mutating func reset(now: Date) {
        pulseAt = nil
        pendingSeq = 0
        pendingAt = nil
        counts = []
        drawnSeq = 0
        end(now: now)
        pictureAt = now
    }

    /// A picture was drawn: a JPEG (its seq) or a video frame (nil).
    mutating func drew(seq: Int?, now: Date) {
        pictures += 1
        pictureAt = now
        counts = []
        if let seq {
            drawnSeq = max(drawnSeq, seq)
            if drawnSeq >= pendingSeq { pendingAt = nil }
        } else {
            pendingAt = nil
        }
        end(now: now)
    }

    /// The computer's pulse.
    mutating func pulse(mode: String, seq: Int, frames: Int?, now: Date) {
        pulseAt = now
        if state?.cause == .quiet { end(now: now) }
        if mode == "jpeg" {
            counts = []
            if seq > drawnSeq, pendingAt == nil {
                pendingSeq = seq
                pendingAt = now
            }
        } else {
            // The stills stopped: only the video is owed.
            pendingAt = nil
            if let frames {
                if let last = counts.last, frames < last.frames { counts = [] } // a new video
                counts.append((now, frames))
                if counts.count > 8 { counts.removeFirst() }
            } else {
                counts = []
            }
        }
    }

    /// One look, every half second or so. Returns the freeze, if any.
    mutating func check(now: Date) -> State? {
        // The app was away (the socket and the timers with it): start over
        // from now rather than call the time away a freeze.
        if let c = checkedAt, now.timeIntervalSince(c) > 2 {
            pictureAt = now
            if pulseAt != nil { pulseAt = now }
            pendingAt = nil
            counts = []
            end(now: now)
        }
        checkedAt = now
        let picture = pictureAt ?? now
        var cause: Cause?
        if let p = pulseAt, now.timeIntervalSince(p) >= Self.pulseGone {
            cause = .quiet
        } else if let at = pendingAt, now.timeIntervalSince(at) >= Self.freezeAfter, now.timeIntervalSince(picture) >= Self.freezeAfter {
            cause = .notDrawn
        } else if videoLost(after: picture) {
            cause = .videoLost
        }
        guard let cause else {
            end(now: now)
            return nil
        }
        if state == nil {
            freezes += 1
            // Quiet: from whichever came last, the picture or the pulse (a
            // still screen over video draws nothing for minutes).
            state = State(cause: cause, since: cause == .quiet ? max(picture, pulseAt ?? picture) : picture)
        } else {
            state?.cause = cause
        }
        return state
    }

    /// How long the current freeze has lasted.
    func frozenFor(now: Date) -> TimeInterval {
        state.map { now.timeIntervalSince($0.since) } ?? 0
    }

    private func videoLost(after picture: Date) -> Bool {
        // Counts measured after the last picture for certain, the later one
        // at least two frames up: those frames never came.
        let after = counts.filter { $0.at.timeIntervalSince(picture) >= Self.videoCountLag }
        guard let first = after.first, let last = after.last else { return false }
        return last.frames - first.frames >= 2
    }

    private mutating func end(now: Date) {
        guard let s = state else { return }
        worstFreeze = max(worstFreeze, now.timeIntervalSince(s.since))
        state = nil
    }
}

/// Tracks whether inputs sent to the computer are acknowledged (`input_ack`
/// or `pulse.inputSeq`). Catches silent WebRTC DataChannel black holes
/// (bypassing the channel and rebuilding WebRTC) and half-open WebSockets
/// (reconnecting the socket) automatically. Stays inert against older servers
/// that do not include `inputSeq` in `pulse`.
struct ScreenInputWatch: Equatable {
    static let rtcAckTimeout: TimeInterval = 1.8
    static let socketAckTimeout: TimeInterval = 3.5

    enum Action: Equatable {
        /// An input sent over WebRTC DataChannel was not acknowledged in time.
        case bypassAndRebuildRTC
        /// An input sent over WebSocket was not acknowledged in time.
        case reconnectSocket
    }

    struct Pending: Equatable {
        var seq: Int
        var viaRTC: Bool
        var sentAt: Date
    }

    private(set) var supported = false
    private(set) var rtcInputBypassed = false
    private(set) var lastAckedSeq = 0
    private(set) var pending: Pending?
    private var checkedAt: Date?

    mutating func resetForSocket() {
        supported = false
        rtcInputBypassed = false
        lastAckedSeq = 0
        pending = nil
        checkedAt = nil
    }

    mutating func resetForRTC() {
        rtcInputBypassed = false
        if pending?.viaRTC == true { pending = nil }
    }

    mutating func noteServerSupported() {
        supported = true
    }

    mutating func noteSent(seq: Int, viaRTC: Bool, now: Date) {
        guard seq > lastAckedSeq else { return }
        // Keep the earliest unacked input on the same transport so rapid clicks
        // do not repeatedly postpone recovery.
        if let p = pending, p.viaRTC == viaRTC { return }
        pending = Pending(seq: seq, viaRTC: viaRTC, sentAt: now)
    }

    mutating func noteAck(seq: Int) {
        supported = true
        if seq > lastAckedSeq { lastAckedSeq = seq }
        if let p = pending, lastAckedSeq >= p.seq {
            pending = nil
        }
    }

    mutating func check(now: Date) -> Action? {
        if let c = checkedAt, now.timeIntervalSince(c) > 2 {
            if pending != nil { pending?.sentAt = now }
        }
        checkedAt = now
        guard supported, let p = pending else { return nil }
        let elapsed = now.timeIntervalSince(p.sentAt)
        if p.viaRTC {
            guard elapsed >= Self.rtcAckTimeout else { return nil }
            rtcInputBypassed = true
            pending = nil
            return .bypassAndRebuildRTC
        } else {
            guard elapsed >= Self.socketAckTimeout else { return nil }
            pending = nil
            return .reconnectSocket
        }
    }
}

/// Counts the video frames the phone actually put on screen: handed to a
/// video surface that is in a window and not hidden under the still. It
/// used to count the frames the track received, and a picture stuck on
/// the phone while those kept coming (the surface hidden under an old
/// still, or a surface that stopped showing) read as a moving picture:
/// nothing said frozen and nothing rebuilt it, until the Screen page was
/// left and opened again (2026-12-20). Surfaces call in on WebRTC's
/// thread; the model reads on its own.
nonisolated final class ScreenVideoCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    private var up = Set<ObjectIdentifier>()

    /// Frames shown so far.
    var count: Int {
        lock.lock(); defer { lock.unlock() }
        return n
    }

    /// Surfaces in a window now (shown or under the still).
    var surfacesUp: Int {
        lock.lock(); defer { lock.unlock() }
        return up.count
    }

    func shown() {
        lock.lock()
        n += 1
        lock.unlock()
    }

    func surface(_ id: ObjectIdentifier, up isUp: Bool) {
        lock.lock()
        if isUp { up.insert(id) } else { up.remove(id) }
        lock.unlock()
    }
}
