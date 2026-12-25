// Coyote-time guard and stopping-patience state machine for the morphing
// Stop ↔ Send button in ComposerView (mirrors desktop ux1_stop.go and Android
// StopSendGuard.kt).
//
//   - Tapping Stop enters `stopping` immediately (zero-frame feedback,
//     suppresses duplicate taps) for up to `stopPatience` (10s), after which
//     Stop is offered again (liveness).
//   - When generation ends (either after Stop or naturally), button taps on
//     the newly-morphed Send slot are ignored briefly (`stopGuard` 450ms /
//     `naturalEndGuard` 350ms) so a finger already in flight toward Stop
//     cannot accidentally send a draft. Deliberate hardware Return is never
//     blocked.

import Foundation

struct StopSendGuard: Sendable, Equatable {
    static let stopPatience: TimeInterval = 10.0
    static let stopGuard: TimeInterval = 0.45
    static let naturalEndGuard: TimeInterval = 0.35

    private(set) var stoppedAt: Date?
    private(set) var endedAt: Date?
    private(set) var endedByStop = false

    /// Whether a Stop request is currently in flight within patience.
    func isStopping(isGenerating: Bool, now: Date = Date()) -> Bool {
        guard isGenerating, let at = stoppedAt else { return false }
        return now.timeIntervalSince(at) < Self.stopPatience
    }

    /// Record a Stop tap; returns false if already stopping within patience.
    @discardableResult
    mutating func beginStop(isGenerating: Bool, now: Date = Date()) -> Bool {
        guard isGenerating, !isStopping(isGenerating: true, now: now) else { return false }
        stoppedAt = now
        endedAt = nil
        endedByStop = false
        return true
    }

    /// Notify the guard of a `model.isGenerating` transition.
    mutating func generationChanged(wasGenerating: Bool, isGenerating: Bool, now: Date = Date()) {
        if isGenerating {
            endedAt = nil
            endedByStop = false
            return
        }
        if wasGenerating {
            endedAt = now
            endedByStop = stoppedAt != nil
            stoppedAt = nil
        }
    }

    /// Whether a pointer/touch tap on the morphing Send button should be
    /// swallowed by the coyote window.
    func isTapGuarded(isGenerating: Bool, now: Date = Date()) -> Bool {
        guard !isGenerating, let ended = endedAt else { return false }
        let window = endedByStop ? Self.stopGuard : Self.naturalEndGuard
        return now.timeIntervalSince(ended) < window
    }

    /// Remaining seconds until the current coyote guard expires (nil if none).
    func remainingGuard(isGenerating: Bool, now: Date = Date()) -> TimeInterval? {
        guard !isGenerating, let ended = endedAt else { return nil }
        let window = endedByStop ? Self.stopGuard : Self.naturalEndGuard
        let rem = window - now.timeIntervalSince(ended)
        return rem > 0 ? rem : nil
    }

    mutating func reset() {
        stoppedAt = nil
        endedAt = nil
        endedByStop = false
    }
}
