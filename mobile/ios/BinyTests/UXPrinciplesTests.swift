import XCTest
@testable import Biny

final class UXPrinciplesTests: XCTestCase {
    // MARK: - Coyote Time + Liveness (Stop ↔ Send)

    func testStopSendGuardExplicitStopAndPatience() {
        var guardState = StopSendGuard()
        let t0 = Date(timeIntervalSince1970: 1000)

        XCTAssertTrue(guardState.beginStop(isGenerating: true, now: t0))
        XCTAssertTrue(guardState.isStopping(isGenerating: true, now: t0))
        // Duplicate tap within patience is ignored.
        XCTAssertFalse(guardState.beginStop(isGenerating: true, now: t0.addingTimeInterval(0.5)))

        // Past patience (liveness): Stop is offered again.
        XCTAssertFalse(guardState.isStopping(isGenerating: true, now: t0.addingTimeInterval(StopSendGuard.stopPatience)))

        // Turn ends after Stop: newly-morphed Send button is guarded for stopGuard (450ms).
        let tEnd = t0.addingTimeInterval(1.0)
        guardState.generationChanged(wasGenerating: true, isGenerating: false, now: tEnd)
        XCTAssertFalse(guardState.isStopping(isGenerating: false, now: tEnd))
        XCTAssertTrue(guardState.isTapGuarded(isGenerating: false, now: tEnd.addingTimeInterval(0.20)))
        XCTAssertFalse(guardState.isTapGuarded(isGenerating: false, now: tEnd.addingTimeInterval(StopSendGuard.stopGuard + 0.01)))
    }

    func testStopSendGuardNaturalTurnEndCoyote() {
        var guardState = StopSendGuard()
        let t0 = Date(timeIntervalSince1970: 2000)

        // Generation ends naturally without tapping Stop.
        guardState.generationChanged(wasGenerating: true, isGenerating: false, now: t0)
        XCTAssertTrue(guardState.isTapGuarded(isGenerating: false, now: t0.addingTimeInterval(0.15)))
        XCTAssertFalse(guardState.isTapGuarded(isGenerating: false, now: t0.addingTimeInterval(StopSendGuard.naturalEndGuard + 0.01)))
    }

    // MARK: - Coyote Time (Hold-to-Talk Aim Lift-off)

    func testHoldToTalkAimCoyotePreservesCancelOnLiftJitter() {
        var coyote = HoldToTalk.AimCoyote()
        let t0 = Date(timeIntervalSince1970: 3000)

        coyote.record(.cancelButton, now: t0)
        // Finger slips off Cancel to `.none` 80ms before touch-up: still cancels!
        XCTAssertEqual(coyote.resolve(.none, now: t0.addingTimeInterval(0.08)), .cancelButton)
        // Past coyote window (150ms): genuinely returned to send zone.
        XCTAssertEqual(coyote.resolve(.none, now: t0.addingTimeInterval(0.15)), .none)
        // Direct aim on Edit overrides immediately.
        XCTAssertEqual(coyote.resolve(.editButton, now: t0.addingTimeInterval(0.05)), .editButton)
    }

    // MARK: - Progressive Disclosure (Error Formatting)

    func testErrorDisclosureSplitsRawPayloadsAndKeepsShortPlain() {
        let short = ErrorDisclosure.split("Model not found")
        XCTAssertEqual(short.headline, "Model not found")
        XCTAssertNil(short.detail)

        let raw429 = #"HTTP 429: {"error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}"#
        let split429 = ErrorDisclosure.split(raw429)
        XCTAssertTrue(split429.headline.contains("Rate limit"))
        XCTAssertEqual(split429.detail, raw429)

        let multi = "Upstream failure\n  at socket.ts:91"
        let splitMulti = ErrorDisclosure.split(multi)
        XCTAssertEqual(splitMulti.headline, "Upstream failure")
        XCTAssertEqual(splitMulti.detail, multi)
    }

    // MARK: - Information Scent (Drafts)

    func testComposerDraftsHasDraftAndSet() {
        let suite = UserDefaults(suiteName: "biny.ux.principles.\(UUID().uuidString)")!
        XCTAssertFalse(ComposerDrafts.hasDraft("t1", mac: "m1", defaults: suite))
        ComposerDrafts.save("t1", "   ", mac: "m1", defaults: suite)
        XCTAssertFalse(ComposerDrafts.hasDraft("t1", mac: "m1", defaults: suite))
        ComposerDrafts.save("t1", "hello draft", mac: "m1", defaults: suite)
        XCTAssertTrue(ComposerDrafts.hasDraft("t1", mac: "m1", defaults: suite))
        XCTAssertEqual(ComposerDrafts.draftThreadIds(mac: "m1", defaults: suite), ["t1"])
        ComposerDrafts.save("t1", "", mac: "m1", defaults: suite)
        XCTAssertFalse(ComposerDrafts.hasDraft("t1", mac: "m1", defaults: suite))
    }

    // MARK: - Vacuously True Guards

    func testActivityPhaseEmptyIsNotVacuouslySettled() {
        let empty = ActivityPhase(kind: .running, parts: [])
        XCTAssertFalse(empty.settled, "empty phase must not be vacuously settled")
    }

    func testASRModelEmptyFilesIsNotVacuouslyInstalled() {
        let empty = ASRModel(id: "empty", title: "Empty", repo: "test/empty", folder: "Empty", files: [])
        XCTAssertFalse(empty.isInstalled, "model with zero files must not be vacuously installed")
    }

    func testLiveTranslateBlankTextNotVacuouslyTranslated() {
        XCTAssertFalse(LiveChunks.worthTranslating(""))
        XCTAssertFalse(LiveChunks.worthTranslating("   \n\t\n  "))
    }
}
