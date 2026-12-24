import XCTest
import SwiftUI
@testable import Biny

/// The status dots breathe on the render server, not by re-rendering
/// SwiftUI every frame (that kept phones warm for as long as a run went on).
@MainActor
final class BreathingDotTests: XCTestCase {
    func testBreathesOnlyInAWindowAndWhileAsked() {
        let dot = BreathingDot.DotView()
        dot.set(breathing: true, low: 0.35)
        XCTAssertFalse(dot.isBreathing, "no animation while off screen")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        window.addSubview(dot)
        XCTAssertTrue(dot.isBreathing)
        dot.set(breathing: false, low: 0.35)
        XCTAssertFalse(dot.isBreathing)
        dot.set(breathing: true, low: 0.35)
        dot.removeFromSuperview()
        XCTAssertFalse(dot.isBreathing)
    }

    /// The marks that run for as long as something is at work: each plays only
    /// on screen, on the render server, and no faster than it needs.
    func testMarksPlayOnlyInAWindowAndKeepThePanelSlow() {
        let mask = BreathingMask.BreathView()
        mask.set(breathing: true, low: 0.5, period: 0.9)
        let spinner = RingSpinner.RingView()
        let sweep = SweepLine.SweepView(SweepLine(color: .blue))
        let halo = HaloPulse.HaloView()
        halo.set(size: 6, phase: 0.2)
        for (view, name, most) in [(mask, "mask", 30), (spinner, "spinner", 60), (sweep, "sweep", 60), (halo, "halo", 30)] as [(AmbientView, String, Float)] {
            view.frame = CGRect(x: 0, y: 0, width: 100, height: 16)
            XCTAssertFalse(view.isPlaying, "\(name): no animation while off screen")
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
            window.addSubview(view)
            window.layoutIfNeeded()
            XCTAssertTrue(view.isPlaying, name)
            XCTAssertEqual(view.motion()?.animation.preferredFrameRateRange.maximum, most, name)
            view.removeFromSuperview()
            XCTAssertFalse(view.isPlaying, "\(name): stops off screen")
        }
        mask.set(breathing: false, low: 0.5, period: 0.9)
        XCTAssertNil(mask.motion(), "still under Reduce Motion")
        spinner.still = true
        XCTAssertEqual((spinner.motion()?.animation as? CABasicAnimation)?.keyPath, "opacity", "a fade instead of a turn")
    }

    /// The typing bubble's dots rise one after the other, a beat apart.
    func testDotsStartWhereTheirPhaseSays() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        let dots = (0..<3).map { i in
            let d = BreathingDot.DotView()
            d.set(breathing: true, low: 0.3, period: 0.6, phase: 0.6 - Double(i) * 0.15)
            window.addSubview(d)
            return d
        }
        let offsets = dots.compactMap { $0.layer.animation(forKey: BreathingDot.DotView.key)?.timeOffset }
        XCTAssertEqual(offsets.count, 3)
        for (got, want) in zip(offsets, [0.6, 0.45, 0.3]) { XCTAssertEqual(got, want, accuracy: 1e-9) }
    }

    /// The waiting dot's ring runs on Core Animation too, so a hosting view
    /// torn down under it (a navigation bar's title as the phone turns)
    /// has no SwiftUI animation left to trip over on iOS 17.
    func testRingPulsesOnlyInAWindow() {
        let ring = PulseRing.RingView()
        XCTAssertFalse(ring.isPulsing, "no animation while off screen")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        window.addSubview(ring)
        XCTAssertTrue(ring.isPulsing)
        ring.set(scale: 3, opacity: 0.5, duration: 1)
        XCTAssertTrue(ring.isPulsing)
        ring.removeFromSuperview()
        XCTAssertFalse(ring.isPulsing)
    }

    /// A waiting dot in a hosting view that goes while the ring is out.
    func testWaitingDotSurvivesItsHostGoing() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
        var host: UIHostingController<AgentStatusDot>? = UIHostingController(rootView: AgentStatusDot(status: .blocked))
        window.rootViewController = host
        window.isHidden = false
        host?.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertTrue(Self.rings(in: host!.view).contains { $0.isPulsing }, "the ring is out")
        window.rootViewController = nil
        host = nil
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        XCTAssertNil(host)
    }

    private static func rings(in view: UIView) -> [PulseRing.RingView] {
        (view as? PulseRing.RingView).map { [$0] } ?? view.subviews.flatMap { rings(in: $0) }
    }
}
