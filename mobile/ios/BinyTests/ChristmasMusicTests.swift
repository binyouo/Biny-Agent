import AVFoundation
import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The Christmas music: when it plays, and what it makes way for. Every
/// player here has two silent seconds of its own to go round.
@MainActor
final class ChristmasMusicTests: XCTestCase {
    /// The phone around the music, as a test wants it.
    @MainActor
    final class Phone {
        var othersPlay = false
        var busy = false
        var front = true
        var fetches: [Bool] = []
        var online = true

        var world: ChristmasMusic.World {
            .init(othersPlay: { self.othersPlay }, busy: { self.busy }, front: { self.front },
                  file: { asked in
                      self.fetches.append(asked)
                      return self.online ? ChristmasMusicTests.silence : nil
                  },
                  volume: 0, patience: .milliseconds(50))
        }
    }

    /// Two seconds of nothing, as a wav.
    static let silence: URL = {
        let rate: UInt32 = 8000, bytes = rate * 2 * 2
        var d = Data("RIFF".utf8)
        func put(_ v: some FixedWidthInteger) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        put(36 + bytes); d.append(Data("WAVEfmt ".utf8)); put(UInt32(16)); put(UInt16(1)); put(UInt16(1))
        put(rate); put(rate * 2); put(UInt16(2)); put(UInt16(16)); d.append(Data("data".utf8)); put(bytes)
        d.append(Data(count: Int(bytes)))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("xmas-silence.wav")
        try! d.write(to: url)
        return url
    }()

    private var suite = ""
    private var defaults: UserDefaults!
    /// Its own: the app under test isn't in the background.
    private let center = NotificationCenter()
    private var kept: ChristmasMusic.World!

    override func setUp() async throws {
        suite = "xmas-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        kept = ChristmasMusic.shared.world
        DevFlags.christmas = Self.day(25)
    }

    override func tearDown() async throws {
        ChristmasMusic.shared.world = kept
        DevFlags.christmas = nil
        defaults.removePersistentDomain(forName: suite)
    }

    private static func day(_ d: Int, _ h: Int = 20, _ m: Int = 0) -> Date {
        Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: d, hour: h, minute: m))!
    }

    private func settle(_ ms: Int = 400) async throws { try await Task.sleep(for: .milliseconds(ms)) }

    private let chat = NSObject()
    private var id: ObjectIdentifier { ObjectIdentifier(chat) }

    func testItPlaysWhileTheChatIsOnScreen() async throws {
        let phone = Phone()
        let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
        XCTAssertTrue(music.isOn)
        try await settle()
        XCTAssertFalse(music.isPlaying, "no chat yet")
        music.show(id, true)
        XCTAssertFalse(music.isPlaying, "the page slides in first")
        try await settle()
        XCTAssertTrue(music.isPlaying)
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .ambient, "by itself it keeps to the silent switch")
        try await settle(2200)
        XCTAssertTrue(music.isPlaying, "round and round")
        music.show(id, false)
        XCTAssertFalse(music.isPlaying)
        phone.front = false
        music.show(id, true)
        try await settle()
        XCTAssertFalse(music.isPlaying, "in the background")
        phone.front = true
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        try await settle()
        XCTAssertTrue(music.isPlaying)
        phone.front = false
        center.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        XCTAssertFalse(music.isPlaying)
        music.show(id, false)
    }

    func testOnlyAtChristmas() async throws {
        for (at, plays) in [(Self.day(24, 18, 29), false), (Self.day(24, 18, 30), true), (Self.day(25, 23, 59), true), (Self.day(26, 0, 0), false)] {
            DevFlags.christmas = at
            let phone = Phone()
            let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
            music.show(id, true)
            try await settle()
            XCTAssertEqual(music.isPlaying, plays, "\(at)")
            XCTAssertEqual(phone.fetches.isEmpty, !plays, "\(at): nothing is fetched on another day")
            music.show(id, false)
        }
    }

    func testTheSwitch() async throws {
        let phone = Phone()
        let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
        music.show(id, true)
        try await settle()
        music.toggle()
        XCTAssertFalse(music.isOn)
        XCTAssertFalse(music.isPlaying)
        XCTAssertFalse(ChristmasMusic(world: phone.world, defaults: defaults, center: center).isOn, "kept")
        music.show(id, false)
        music.show(id, true)
        try await settle()
        XCTAssertFalse(music.isPlaying, "off is off")
        music.toggle()
        try await settle()
        XCTAssertTrue(music.isPlaying)
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .playback, "asked for, it is heard on a silenced phone")
        music.show(id, false)
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .soloAmbient, "the session is given back")
        XCTAssertTrue(ChristmasMusic(world: phone.world, defaults: defaults, center: center).isOn)
    }

    /// A podcast goes on: the switch shows off, and a tap still plays.
    func testAnotherAppsMusicGoesFirst() async throws {
        let phone = Phone()
        phone.othersPlay = true
        let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
        music.show(id, true)
        try await settle()
        XCTAssertFalse(music.isPlaying)
        XCTAssertFalse(music.isOn)
        XCTAssertTrue(phone.fetches.isEmpty)
        music.toggle()
        XCTAssertTrue(music.isOn)
        try await settle()
        XCTAssertTrue(music.isPlaying)
        XCTAssertFalse(defaults.bool(forKey: ChristmasMusic.mutedKey))
        music.show(id, false)
        phone.othersPlay = false
        music.show(id, true)
        try await settle()
        XCTAssertTrue(music.isPlaying, "the next visit looks again")
        center.post(name: AVAudioSession.routeChangeNotification, object: nil,
                                        userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
        XCTAssertFalse(music.isPlaying, "the headphones came out")
        XCTAssertFalse(music.isOn)
        music.show(id, false)
    }

    func testItMakesWay() async throws {
        let phone = Phone()
        let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
        music.show(id, true)
        try await settle()
        phone.busy = true
        music.refresh()
        XCTAssertFalse(music.isPlaying, "Biny reads aloud, or listens")
        XCTAssertTrue(music.isOn, "it will be back")
        phone.busy = false
        music.refresh()
        try await settle()
        XCTAssertTrue(music.isPlaying)
        music.hush(true)
        XCTAssertFalse(music.isPlaying, "a video over the chat")
        music.hush(false)
        try await settle()
        XCTAssertTrue(music.isPlaying)

        func interruption(_ type: AVAudioSession.InterruptionType) {
            center.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue])
        }
        interruption(.began)
        XCTAssertFalse(music.isPlaying, "a call")
        try await settle()
        XCTAssertFalse(music.isPlaying)
        interruption(.ended)
        try await settle()
        XCTAssertTrue(music.isPlaying)

        // Answered in the phone's own app, which may not say when it ends.
        interruption(.began)
        phone.front = false
        center.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        phone.front = true
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        try await settle()
        XCTAssertTrue(music.isPlaying)
        music.show(id, false)
    }

    /// No network: tried again, not given up.
    func testATuneThatCouldNotBeFetched() async throws {
        let phone = Phone()
        phone.online = false
        let music = ChristmasMusic(world: phone.world, defaults: defaults, center: center)
        music.show(id, true)
        try await settle()
        XCTAssertFalse(music.isPlaying)
        XCTAssertTrue(music.isOn)
        phone.online = true
        music.refresh()
        try await settle()
        XCTAssertTrue(music.isPlaying)
        XCTAssertEqual(phone.fetches, [false, false])
        music.show(id, false)
    }

    /// The chat itself: the greeting starts it, a page pushed over stops it,
    /// dictation too.
    func testAGreetingPlaysIt() async throws {
        let phone = Phone()
        var world = phone.world
        world.busy = { Dictation.anyActive }
        let music = ChristmasMusic.shared
        music.world = world
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let app = AppModel()
        let model = ThreadModel(threadId: "xmas-music", app: app)
        let nav = UINavigationController(rootViewController: UIHostingController(rootView: ChatView(model: model).environment(app)))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = nav
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        try await settle(800)
        XCTAssertFalse(music.isPlaying, "nobody said it yet")
        model.handle(try XCTUnwrap(ThreadEvent(.object(["type": .string("message_added"), "data": .object([
            "id": .string("a"),
            "message": .object(["role": "assistant", "parts": .array([.object(["type": "text", "text": "<span christmas>\n\n圣诞快乐！"])])]),
        ])]))))
        try await settle(1000)
        XCTAssertTrue(music.isPlaying)

        let dictation = Dictation()
        dictation.testPipe = { SilentPipe() }
        await dictation.start()
        XCTAssertFalse(music.isPlaying, "the microphone is open")
        dictation.cancel()
        try await settle()
        XCTAssertTrue(music.isPlaying)

        nav.pushViewController(UIViewController(), animated: false)
        try await settle()
        XCTAssertFalse(music.isPlaying, "another page is on top")
        nav.popViewController(animated: false)
        try await settle()
        XCTAssertTrue(music.isPlaying)

        for on in [true, false] {
            if music.isOn != on { music.toggle() }
            try await settle()
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
            try? FileManager.default.createDirectory(atPath: "/tmp/biny-xmas", withIntermediateDirectories: true)
            try img.pngData()?.write(to: URL(fileURLWithPath: "/tmp/biny-xmas/ios-music-\(on ? "on" : "off").png"))
        }
        music.toggle()
        UserDefaults.standard.removeObject(forKey: ChristmasMusic.mutedKey)
    }
}

private final class SilentPipe: DictationPipe, @unchecked Sendable {
    func start(onText: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {}
    func stop() {}
}
