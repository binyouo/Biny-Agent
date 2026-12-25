import XCTest
@testable import Biny

/// "Fit to phone screen": what the phone tells the Mac, and when.
final class ScreenPhoneFitTests: XCTestCase {
    private let phone = CGSize(width: 393, height: 852)

    func testTurnedOnAsksOnceForTheStageShape() {
        var f = ScreenPhoneFit()
        // The stage isn't laid out yet: nothing to ask for.
        XCTAssertNil(f.ask(on: true, offered: true))
        f.canvas = phone
        XCTAssertEqual(f.ask(on: true, offered: true), .some(phone))
        // Every status after it: asked already.
        XCTAssertNil(f.ask(on: true, offered: true))
        XCTAssertNil(f.ask(on: true, offered: true))
    }

    func testTurnedOffSaysSoOnceAndNeverIfItWasNeverOn() {
        var f = ScreenPhoneFit(canvas: phone)
        // The Mac starts off: a phone with it off says nothing.
        XCTAssertNil(f.ask(on: false, offered: true))
        XCTAssertEqual(f.ask(on: true, offered: true), .some(phone))
        XCTAssertEqual(f.ask(on: false, offered: true), .some(nil))
        XCTAssertNil(f.ask(on: false, offered: true))
    }

    /// The keyboard up takes the room's bottom: the Mac's display keeps its
    /// shape, and gets the room's again only if it is another once it is
    /// down (an open Duo remade it on every keyboard, 2026-12-02).
    func testTheKeyboardNeverReshapes() {
        var f = ScreenPhoneFit(canvas: phone)
        XCTAssertEqual(f.ask(on: true, offered: true), .some(phone))
        f.keyboardUp = true
        f.canvas = CGSize(width: 393, height: 520)
        XCTAssertNil(f.ask(on: true, offered: true))
        f.canvas = CGSize(width: 393, height: 300)
        XCTAssertNil(f.ask(on: true, offered: true))
        // Turned while it is up: another shape, told.
        f.canvas = CGSize(width: 852, height: 200)
        XCTAssertEqual(f.ask(on: true, offered: true), .some(CGSize(width: 852, height: 200)))
        f.canvas = CGSize(width: 393, height: 300)
        XCTAssertEqual(f.ask(on: true, offered: true), .some(CGSize(width: 393, height: 300)))
        f.canvas = CGSize(width: 393, height: 500)
        XCTAssertNil(f.ask(on: true, offered: true))
        // Down: the room as it was, told only because it differs from the last told.
        f.keyboardUp = false
        f.canvas = phone
        XCTAssertEqual(f.ask(on: true, offered: true), .some(phone))
        // Up and down again with nothing else changed: nothing told.
        f.keyboardUp = true
        f.canvas = CGSize(width: 393, height: 520)
        XCTAssertNil(f.ask(on: true, offered: true))
        f.keyboardUp = false
        f.canvas = phone
        XCTAssertNil(f.ask(on: true, offered: true))
        // Switched off while it is up: told.
        f.keyboardUp = true
        XCTAssertEqual(f.ask(on: false, offered: true), .some(nil))
    }

    func testTurningTheStageReshapes() {
        var f = ScreenPhoneFit(canvas: phone)
        _ = f.ask(on: true, offered: true)
        f.canvas = CGSize(width: 852, height: 393)
        XCTAssertEqual(f.ask(on: true, offered: true), .some(CGSize(width: 852, height: 393)))
    }

    func testThePageOnTopSaysTheShapeAndHandsItBack() {
        var f = ScreenPhoneFit()
        let tab = UUID(), page = UUID()
        let lid = CGSize(width: 820, height: 560)
        XCTAssertEqual(f.note(phone, from: tab), phone)
        // The full page (the fold opened it) comes up over the tab.
        XCTAssertEqual(f.note(lid, from: page), lid)
        // The keyboard moving the tab under it: the tab's room changes, the shape doesn't.
        XCTAssertNil(f.note(CGSize(width: 393, height: 500), from: tab))
        XCTAssertNil(f.note(phone, from: tab))
        XCTAssertEqual(f.canvas, lid)
        // The page goes: the tab's room again.
        XCTAssertEqual(f.drop(page), phone)
        XCTAssertEqual(f.canvas, phone)
    }

    func testAStageUnderThePageTellsNothing() {
        var f = ScreenPhoneFit()
        let tab = UUID(), page = UUID()
        _ = f.note(phone, from: tab)
        // Under the page the tab stops telling; none up between them keeps the shape.
        XCTAssertNil(f.drop(tab))
        XCTAssertEqual(f.canvas, phone)
        XCTAssertEqual(f.note(CGSize(width: 820, height: 560), from: page), CGSize(width: 820, height: 560))
        // The page goes and the tab tells again: last up, it says.
        XCTAssertNil(f.drop(page))
        XCTAssertEqual(f.note(phone, from: tab), phone)
    }

    func testTinyOrUnroundedRoomsAreRoundedOrIgnored() {
        var f = ScreenPhoneFit()
        XCTAssertNil(f.note(CGSize(width: 80, height: 600), from: UUID()))
        XCTAssertEqual(f.note(CGSize(width: 392.6, height: 851.7), from: UUID()), phone)
    }

    func testFoldingOverAndOverWaitsForTheHandToRest() {
        var f = ScreenPhoneFit(canvas: phone)
        let t0 = Date()
        func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }
        // Nothing made lately: told a moment after a change.
        XCTAssertEqual(f.hold(now: at(0)), ScreenPhoneFit.calmHold)
        XCTAssertNotNil(f.ask(on: true, offered: true, now: at(0)))
        // A new shape a second after the Mac made a display: it holds a while.
        XCTAssertEqual(f.hold(now: at(1)), ScreenPhoneFit.busyHold)
        // Still on the move after that, though the display is older: still.
        XCTAssertEqual(f.hold(now: at(4.5)), ScreenPhoneFit.busyHold)
        // The hand still for a few seconds: a moment again.
        XCTAssertEqual(f.hold(now: at(9)), ScreenPhoneFit.calmHold)
        // Turning it off makes no display: it doesn't count.
        XCTAssertEqual(f.ask(on: false, offered: true, now: at(9.5)), .some(nil))
        XCTAssertEqual(f.hold(now: at(10)), ScreenPhoneFit.calmHold)
    }

    /// The Duo on mac2 (e2e, 2026-11-29): the Screen tab with the keyboard
    /// up, folded into the laptop and held 8s, then opened and folded five
    /// times a second apart, left folded. Each fold passes the page's
    /// rooms (sides, then the lid) in a breath. The Mac made 13 displays
    /// for it; it should make one per shape the hand rested on.
    func testTheDuoFoldedFiveTimesMakesADisplayPerRest() {
        let tab = CGSize(width: 450, height: 389), sides = CGSize(width: 382, height: 678)
        let lid = CGSize(width: 382, height: 334), flat = CGSize(width: 466, height: 678)
        var trace: [(TimeInterval, CGSize)] = [(0, tab), (11, sides), (11.1, lid), (20, sides), (20.38, flat)]
        var t = 21.7
        for _ in 0..<5 {
            trace += [(t, sides), (t + 0.3, lid)]; t += 1.65
            trace += [(t, sides), (t + 0.38, flat)]; t += 1.65
        }
        trace += [(t, sides), (t + 0.3, lid)]
        let told = Self.replay(trace)
        XCTAssertEqual(told.map(\.1), [tab, lid, flat, lid])
        XCTAssertGreaterThan(told.last!.0, t + 0.3 + 2.9) // after the hand rested
    }

    /// Plays shapes through ScreenPhoneFit as ScreenLiveModel does (the
    /// first at once, each later one after its hold, a newer one starting
    /// the hold again), on a made-up clock: what the Mac was told, and when.
    static func replay(_ trace: [(TimeInterval, CGSize)]) -> [(TimeInterval, CGSize)] {
        let t0 = Date(timeIntervalSince1970: 0), stage = UUID()
        var f = ScreenPhoneFit(), told: [(TimeInterval, CGSize)] = [], due: TimeInterval?
        func fire(_ at: TimeInterval) {
            if case .some(.some(let s)) = f.ask(on: true, offered: true, now: t0.addingTimeInterval(at)) { told.append((at, s)) }
        }
        for (at, size) in trace {
            if let d = due, d <= at { fire(d); due = nil }
            let first = f.canvas == nil
            guard f.note(size, from: stage) != nil else { continue }
            if first { fire(at); continue }
            let h = f.hold(now: t0.addingTimeInterval(at))
            due = at + Double(h.components.seconds) + Double(h.components.attoseconds) / 1e18
        }
        if let d = due { fire(d) }
        return told
    }

    func testANewSocketAsksAgain() {
        var f = ScreenPhoneFit(canvas: phone)
        _ = f.ask(on: true, offered: true)
        f.sent = nil // reconnected: the Mac took the display away when the old socket went
        XCTAssertEqual(f.ask(on: true, offered: true), .some(phone))
    }

    func testAMacThatCantIsNeverAsked() {
        var f = ScreenPhoneFit(canvas: phone)
        XCTAssertNil(f.ask(on: true, offered: false))
        XCTAssertNil(f.sent)
    }

    func testFallbackReasonsInThePhonesWords() {
        XCTAssertNotEqual(ScreenLiveModel.phoneDisplayReason("Another phone is showing its own display"), "Another phone is showing its own display")
        // (In the simulator's language: compare with the table, not English.)
        XCTAssertEqual(ScreenLiveModel.phoneDisplayReason("unsupported: this Mac can't make a virtual display"),
                       String(localized: "This computer can't make a display at the phone's shape. It needs a Mac with the latest Biny."))
        XCTAssertTrue(ScreenLiveModel.phoneDisplayReason("display 7: CGVirtualDisplay failed").contains("CGVirtualDisplay failed"))
        // The helper gave up: something keeps making the display the main one.
        // (And an older Mac's refusal beside another app's virtual display.)
        XCTAssertEqual(ScreenLiveModel.phoneDisplayReason("this Mac keeps making the phone's display its main one: put back beside the main display 3 times, undone each time (another app, such as a remote-desktop tool, rearranges the displays); the Mac's own display is shown"),
                       String(localized: "Something on the Mac kept making the phone's display its main one (a remote-desktop app, perhaps). Biny put it back 3 times, then stopped, so the Mac's own display is shown."))
        XCTAssertEqual(ScreenLiveModel.phoneDisplayReason("this Mac's screen is another app's virtual display (a remote-desktop tool's, perhaps); a display of Biny's beside it can make that app drop it"),
                       String(localized: "The Mac's Biny is too old to put the display beside another app's virtual display (a remote-desktop app's). Update Biny on the Mac."))
    }

    func testTheOldShapeHoldsUntilAFrameOfTheNewOne() {
        let mac = CGSize(width: 1512, height: 982), vd = CGSize(width: 786, height: 1704)
        XCTAssertTrue(ScreenPhoneFit.reshapes(from: mac, to: vd))
        XCTAssertFalse(ScreenPhoneFit.reshapes(from: mac, to: mac))
        XCTAssertFalse(ScreenPhoneFit.reshapes(from: .zero, to: vd))
        // The old display's frames still arriving don't end it; the new one's do (even pixels).
        XCTAssertFalse(ScreenPhoneFit.drawn(CGSize(width: 3024, height: 1964), fits: vd))
        XCTAssertTrue(ScreenPhoneFit.drawn(CGSize(width: 1572, height: 3408), fits: vd))
        XCTAssertTrue(ScreenPhoneFit.drawn(CGSize(width: 786, height: 1702), fits: vd))
    }

    func testTheDisplaySizeKeepsTheShapeWithMoreRoom() {
        let lid = CGSize(width: 466, height: 526)
        XCTAssertEqual(ScreenFitSize.larger.points(for: lid), lid)
        XCTAssertEqual(ScreenFitSize.balanced.points(for: lid), CGSize(width: 606, height: 684))
        XCTAssertEqual(ScreenFitSize.more.points(for: lid), CGSize(width: 746, height: 842))
        // A big iPad stays within the Mac's 4096-pixel display at 2×.
        let pad = ScreenFitSize.more.points(for: CGSize(width: 1376, height: 1032))
        XCTAssertEqual(pad.width, 2000)
        XCTAssertEqual(pad.height, 1500)
        // A new size is a new ask for the same canvas.
        var f = ScreenPhoneFit(canvas: lid)
        XCTAssertEqual(f.ask(on: true, offered: true, size: .larger), .some(lid))
        XCTAssertEqual(f.ask(on: true, offered: true, size: .balanced), .some(CGSize(width: 606, height: 684)))
        XCTAssertNil(f.ask(on: true, offered: true, size: .balanced))
    }

    /// The `?fit=` a new socket asks with before its stage has said its room:
    /// the room last noted in a window of the same size, never another's.
    @MainActor func testRemembersTheStageRoomPerWindowSize() {
        let d = UserDefaults(suiteName: "ScreenPhoneFitTests.remember")!
        d.removePersistentDomain(forName: "ScreenPhoneFitTests.remember")
        let window = CGSize(width: 402, height: 874)
        XCTAssertNil(ScreenLiveModel.rememberedCanvas(window: window, in: d))
        ScreenLiveModel.rememberCanvas(CGSize(width: 358, height: 806), window: window, in: d)
        XCTAssertEqual(ScreenLiveModel.rememberedCanvas(window: window, in: d), CGSize(width: 358, height: 806))
        // Turned, or another window (split view, iPad): not this room.
        XCTAssertNil(ScreenLiveModel.rememberedCanvas(window: CGSize(width: 874, height: 402), in: d))
        d.set("garbage", forKey: "screen.fitPhoneCanvas")
        XCTAssertNil(ScreenLiveModel.rememberedCanvas(window: window, in: d))
    }
}
