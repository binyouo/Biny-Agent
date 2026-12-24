import XCTest
@testable import Biny
import AVFoundation

/// A recognizer stand-in: reports a level at once, then takes `startDelay`
/// to come up (a model loading behind an open microphone); `finish` can
/// hang forever.
private final class FakePipe: DictationPipe, @unchecked Sendable {
    let startDelay: Duration
    let levels: Bool
    let hangsOnFinish: Bool
    var stopped = false

    init(startDelay: Duration = .zero, levels: Bool = true, hangsOnFinish: Bool = false) {
        self.startDelay = startDelay
        self.levels = levels
        self.hangsOnFinish = hangsOnFinish
    }

    func start(onText: @escaping @Sendable (String) -> Void,
               onLevel: @escaping @Sendable (Double) -> Void,
               onError: @escaping @Sendable (String) -> Void) async throws {
        if levels { onLevel(0.5) }
        onText("你好")
        try? await Task.sleep(for: startDelay)
    }

    func finish() async -> String? {
        if hangsOnFinish { try? await Task.sleep(for: .seconds(3600)) }
        return "你好。"
    }

    func stop() { stopped = true }
}

@MainActor
final class DictationTests: XCTestCase {
    private func wait(_ timeout: TimeInterval = 2, until condition: () -> Bool) async {
        let end = Date().addingTimeInterval(timeout)
        while !condition(), Date() < end { try? await Task.sleep(for: .milliseconds(10)) }
    }

    /// The meter and clock go live on the microphone's first audio, not
    /// when the recognizer has finished loading.
    func testListeningOnFirstAudioWhileTheRecognizerLoads() async {
        let d = Dictation()
        d.testPipe = { FakePipe(startDelay: .seconds(2)) }
        let began = Date()
        let starting = Task { await d.start() }
        await wait { d.state == .listening }
        XCTAssertEqual(d.state, .listening)
        XCTAssertLessThan(Date().timeIntervalSince(began), 0.2)
        XCTAssertGreaterThan(d.level, 0)
        d.cancel()
        await starting.value
        XCTAssertEqual(d.state, .idle)
    }

    /// Let go before the recognizer is up: the words still come back.
    func testFinishWaitsForAStartStillLoading() async {
        let d = Dictation()
        d.testPipe = { FakePipe(startDelay: .milliseconds(400)) }
        let starting = Task { await d.start() }
        await wait { d.state == .listening }
        let words = await d.finish()
        XCTAssertEqual(words, "你好。")
        XCTAssertEqual(d.state, .idle)
        await starting.value
    }

    /// A recognizer that never settles gives back what was shown.
    func testAHungFinishKeepsTheShownWords() async {
        let d = Dictation()
        d.settleTimeout = .milliseconds(300)
        d.testPipe = { FakePipe(hangsOnFinish: true) }
        await d.start()
        XCTAssertEqual(d.state, .listening)
        let began = Date()
        let words = await d.finish()
        XCTAssertEqual(words, "你好")
        XCTAssertLessThan(Date().timeIntervalSince(began), 1.5)
        XCTAssertEqual(d.state, .idle)
    }

    /// A call takes the microphone: the dictation fails instead of
    /// listening to nothing, and the next start goes through.
    func testAnInterruptionFailsAndTheNextStartWorks() async {
        let d = Dictation()
        let pipe = FakePipe()
        d.testPipe = { pipe }
        await d.start()
        XCTAssertEqual(d.state, .listening)
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
        await wait { if case .failed = d.state { true } else { false } }
        guard case .failed = d.state else { return XCTFail("still \(d.state)") }
        XCTAssertTrue(pipe.stopped)
        d.testPipe = { FakePipe() }
        await d.start()
        XCTAssertEqual(d.state, .listening)
        d.cancel()
    }

    /// A start that never gets the microphone going is failed, so the next
    /// tap isn't ignored as "already active".
    func testAStuckStartIsFailed() async {
        let d = Dictation()
        d.startTimeout = .milliseconds(300)
        d.testPipe = { FakePipe(startDelay: .seconds(3600), levels: false) }
        Task { await d.start() }
        await wait { d.state == .starting }
        await wait(3) { if case .failed = d.state { true } else { false } }
        guard case .failed = d.state else { return XCTFail("still \(d.state)") }
        d.testPipe = { FakePipe() }
        await d.start()
        XCTAssertEqual(d.state, .listening)
        d.cancel()
    }
}
