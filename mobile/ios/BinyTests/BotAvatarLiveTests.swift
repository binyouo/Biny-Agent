import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The live bot avatars (BotAvatarLive.swift), as desktop's
/// bots_avatar_live_test.go: profiles, poses, morphs, and screenshots of
/// every mood for the eye (written to /tmp/bot-moods).
@MainActor
final class BotAvatarLiveTests: XCTestCase {
    func testProfilesFollowTheShapes() {
        for (i, sh) in BotAvatarShape.allCases.enumerated() {
            for (k, r) in BotLive.shapeProfiles[i].enumerated() {
                XCTAssert(r >= 6 && r <= 17, "\(sh.rawValue): radius \(k) is \(r)")
            }
        }
        for r in BotLive.shapeProfiles[0] { XCTAssertEqual(r, 12.4, accuracy: 0.05) }
        let m = BotLive.markProfile
        XCTAssert(m[54] > 3 * m[0] && m[18] > 3 * m[0], "the exclamation bar stands up")
    }

    func testMoodPoses() {
        let idle = BotLive.pose(.idle, shape: 0, t: 1, still: false)
        XCTAssertEqual(idle.eyes, 1)
        let n = BotLive.pose(.notify, shape: 0, t: 1, still: false)
        XCTAssert(n.badge.a == 1 && n.badge.x > 16 && n.badge.y < 16)
        let th = BotLive.pose(.thinking, shape: 0, t: 1, still: false)
        XCTAssert(th.eyes == 0 && th.dots.allSatisfy { $0.a > 0 })
        let e0 = BotLive.pose(.error, shape: 0, t: 0.04, still: false)
        let e2 = BotLive.pose(.error, shape: 0, t: 2, still: false)
        XCTAssert(abs(e0.cx) > 0.1 && e2.cx == 0 && e2.danger == 1)
        XCTAssert(BotLive.pose(.sleep, shape: 0, t: 1, still: false).r.allSatisfy { $0 < 3 })
    }

    func testMorphSettles() {
        let t0 = Date(timeIntervalSince1970: 1000)
        let (from, _) = BotLiveAnim(mood: .idle, since: .distantPast, from: nil).pose(shape: 0, at: t0, still: false)
        let b = BotLiveAnim(mood: .notify, since: t0, from: from)
        let (mid, morphing) = b.pose(shape: 0, at: t0.addingTimeInterval(0.1), still: false)
        XCTAssert(morphing && mid.badge.a > 0 && mid.badge.a < 1)
        XCTAssert(b.moving(at: t0.addingTimeInterval(0.3)))
        XCTAssertFalse(b.moving(at: t0.addingTimeInterval(1)), "a settled badge stops the timeline")
        XCTAssertFalse(BotLiveAnim(mood: .idle, since: .distantPast, from: nil).moving(at: t0))
    }

    /// A list row's face never keeps the main thread busy for a mood that
    /// lasts: asleep it holds still once the change has played, thinking
    /// pulses at 30 (postmortem 331, 371).
    func testLastingMoodsAreCheap() {
        let t0 = Date(timeIntervalSince1970: 1000)
        let sleep = BotLiveAnim(mood: .sleep, since: t0, from: nil)
        XCTAssert(sleep.moving(at: t0.addingTimeInterval(0.2)))
        XCTAssertFalse(sleep.moving(at: t0.addingTimeInterval(1)), "a sleeping face stops its timeline")
        XCTAssertFalse(BotLiveAnim(mood: .sleep, since: .distantPast, from: nil).moving(at: t0))
        XCTAssertEqual(BotLive.pose(.sleep, shape: 0, t: 1, still: false).cy, BotLive.pose(.sleep, shape: 0, t: 7, still: false).cy)
        let thinking = BotLiveAnim(mood: .thinking, since: t0, from: nil)
        XCTAssertEqual(thinking.frameInterval(at: t0.addingTimeInterval(0.2)), 1.0 / 60, accuracy: 1e-9)
        XCTAssertEqual(thinking.frameInterval(at: t0.addingTimeInterval(5)), 1.0 / 30, accuracy: 1e-9)
    }

    func testMoodShots() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let dir = "/tmp/bot-moods"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let moods: [BotMood] = [.idle, .thinking, .notify, .error, .sleep]
        let names = ["Writer", "Translator", "Reviewer", "Planner", "Scout"]
        let colors = ["#7c8cf8", "#e8a33d", "#4bb39a", "#d8d4cc", "#2b2b30", "#c46ad8"]
        let shapes = Array(BotAvatarShape.allCases.prefix(6))
        for style in [UIUserInterfaceStyle.light, .dark] {
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 560)
            window.rootViewController = UIHostingController(rootView: VStack(alignment: .leading, spacing: 14) {
                ForEach(moods, id: \.rawValue) { mood in
                    HStack(spacing: 14) {
                        ForEach(0..<shapes.count, id: \.self) { si in
                            BotAvatarCircle(avatar: "f:\(shapes[si].rawValue):calm", colorHex: colors[si], size: 44, mood: mood)
                        }
                    }
                }
                Divider()
                ForEach(0..<moods.count, id: \.self) { mi in
                    BotAuthorHeader(author: BotAuthorMeta(.object([
                        "botId": .string("b\(mi)"), "slug": .string(names[mi].lowercased()), "name": .string(names[mi]),
                        "avatar": .string("f:\(shapes[mi].rawValue):happy"), "color": .string(colors[mi]),
                    ]))!, mood: moods[mi])
                }
                Spacer(minLength: 0)
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Theme.Personal.page))
            window.makeKeyAndVisible()
            RunLoop.main.run(until: Date().addingTimeInterval(1.2))
            window.layoutIfNeeded()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/ios-\(style == .dark ? "dark" : "light").png"))
            window.isHidden = true
        }
    }
}
