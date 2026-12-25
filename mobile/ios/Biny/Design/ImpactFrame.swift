// Quiet monochrome hitstop & impact-frame primitives (iOS).
//
// Strictly honors Biny's visual language: monochrome foreground alpha +
// hairline border only — zero gradients, zero neon glow, zero saturated wash.
// Respects Reduce Motion by collapsing hitstop to 0ms and skipping sharp pulses.

import SwiftUI

enum Hitstop {
    /// Crisp 3-frame (45ms) tactile commit pause on high-commitment decisions
    /// (tool approvals, user questions) before the card transitions away.
    static let commitDuration: Duration = .milliseconds(45)

    static func commit(reduceMotion: Bool) async {
        guard !reduceMotion else { return }
        try? await Task.sleep(for: commitDuration)
    }
}

/// A 2-frame quiet monochrome hairline rim + subtle foreground surface lift
/// that locks the eye onto a jumped-to row (Turn Rail, quote jump, search land)
/// and decays cleanly over ~280ms.
struct ImpactFrame: View {
    let token: Int
    var cornerRadius: CGFloat = 16
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rimAlpha: Double = 0
    @State private var fillAlpha: Double = 0

    static let peakRimAlpha: Double = 0.28
    static let peakFillAlpha: Double = 0.06
    static let peakDurationMs: Int = 45
    static let decayDuration: Double = 0.28

    var body: some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .fill(Theme.Text.primary.opacity(fillAlpha))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(Theme.Text.primary.opacity(rimAlpha), lineWidth: 1)
            )
            .padding(.horizontal, 6)
            .padding(.vertical, -4)
            .allowsHitTesting(false)
            .task(id: token) {
                guard token > 0 else {
                    rimAlpha = 0
                    fillAlpha = 0
                    return
                }
                if reduceMotion {
                    rimAlpha = 0.20
                    fillAlpha = 0.04
                    try? await Task.sleep(for: .milliseconds(180))
                    guard !Task.isCancelled else { return }
                    withAnimation(.easeOut(duration: 0.18)) {
                        rimAlpha = 0
                        fillAlpha = 0
                    }
                    return
                }
                // Impact frames 1–3: crisp monochrome hairline lock-in.
                rimAlpha = Self.peakRimAlpha
                fillAlpha = Self.peakFillAlpha
                try? await Task.sleep(for: .milliseconds(Self.peakDurationMs))
                guard !Task.isCancelled else { return }
                withAnimation(.timingCurve(0.22, 1, 0.36, 1, duration: Self.decayDuration)) {
                    rimAlpha = 0
                    fillAlpha = 0
                }
            }
    }
}
