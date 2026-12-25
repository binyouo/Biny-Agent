import XCTest
@testable import Biny

/// How a press on the composer's field is read (HoldToTalk.swift).
final class HoldToTalkTests: XCTestCase {
    private let still = CGSize.zero
    /// The card's two capsules, as drawn on an iPhone 17 Pro Max.
    private let cancel = CGRect(x: 300, y: 600, width: 56, height: 30)
    private let edit = CGRect(x: 362, y: 600, width: 56, height: 30)

    private func aim(_ x: CGFloat, _ y: CGFloat, up: CGFloat = 200) -> HoldToTalk.Aim {
        HoldToTalk.aim(at: CGPoint(x: x, y: y), translation: CGSize(width: 0, height: -up), cancel: cancel, edit: edit)
    }

    func testAPressLetGoBeforeTheHoldBeganIsATap() {
        XCTAssertEqual(HoldToTalk.outcome(holding: false, heldFor: 0.1, aim: .none), .tap)
        XCTAssertEqual(HoldToTalk.outcome(holding: false, heldFor: 0.1, aim: .slideCancel), .tap,
                       "a quick flick up is still a tap")
    }

    func testAHoldUnderHalfASecondIsASlip() {
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 0.3, aim: .none), .tooShort)
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 0.49, aim: .editButton), .tooShort)
    }

    func testAHoldOfHalfASecondOrMoreSends() {
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 0.5, aim: .none), .send)
    }

    func testCancelWhateverTheLength() {
        for a in [HoldToTalk.Aim.slideCancel, .cancelButton] {
            XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 5, aim: a), .cancel)
            XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 0.4, aim: a), .cancel)
        }
    }

    func testLetGoOnEditEdits() {
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 3, aim: .editButton), .edit)
    }

    func testTheCancelZoneIsAboveTheFieldOnly() {
        XCTAssertTrue(HoldToTalk.inCancelZone(CGSize(width: 0, height: -61)))
        XCTAssertFalse(HoldToTalk.inCancelZone(CGSize(width: 0, height: -59)))
        XCTAssertFalse(HoldToTalk.inCancelZone(CGSize(width: 0, height: 200)), "sliding down doesn't cancel")
    }

    func testTheButtonsWinOverTheSlideUp() {
        XCTAssertEqual(aim(cancel.midX, cancel.midY), .cancelButton)
        XCTAssertEqual(aim(edit.midX, edit.midY), .editButton)
        XCTAssertEqual(aim(100, 500), .slideCancel, "up, but off the buttons")
        XCTAssertEqual(aim(100, 800, up: 20), .none)
        XCTAssertEqual(HoldToTalk.aim(at: CGPoint(x: edit.midX, y: edit.midY), translation: still, cancel: .null, edit: .null), .none,
                       "no card, no buttons")
    }

    func testTheButtonsAreAFingerWideAndMore() {
        let area = HoldToTalk.hitArea(cancel)
        XCTAssertGreaterThanOrEqual(area.height, HoldToTalk.minimumTarget + 2 * HoldToTalk.targetSlop)
        XCTAssertGreaterThanOrEqual(area.width, HoldToTalk.minimumTarget)
        XCTAssertEqual(aim(cancel.midX, cancel.minY - 14), .cancelButton, "just above the capsule, under the finger's pad")
        XCTAssertEqual(aim(edit.maxX + 6, edit.maxY + 14), .editButton)
        // Between the two, the nearer one.
        XCTAssertEqual(aim(cancel.maxX + 2, cancel.midY), .cancelButton)
        XCTAssertEqual(aim(edit.minX - 2, edit.midY), .editButton)
    }

    // The semicircle panel (Discord: Alex): Cancel, Edit, Polish over a
    // semicircle that rises under the finger, on an iPhone 17 Pro (402 wide).
    private let pCancel = CGRect(x: 47, y: 560, width: 64, height: 64)
    private let pEdit = CGRect(x: 169, y: 560, width: 64, height: 64)
    private let pPolish = CGRect(x: 291, y: 560, width: 64, height: 64)
    /// The whole ellipse; its top half shows, 210 tall, above the bottom edge (874).
    private let arc = CGRect(x: -40, y: 664, width: 482, height: 420)

    private func panelAim(_ x: CGFloat, _ y: CGFloat, from start: CGPoint = CGPoint(x: 201, y: 830)) -> HoldToTalk.Aim {
        HoldToTalk.aim(at: CGPoint(x: x, y: y), translation: CGSize(width: x - start.x, height: y - start.y),
                       cancel: pCancel, edit: pEdit, polish: pPolish, arc: arc)
    }

    func testThePanelsThreeButtons() {
        XCTAssertEqual(panelAim(pCancel.midX, pCancel.midY), .cancelButton)
        XCTAssertEqual(panelAim(pEdit.midX, pEdit.midY), .editButton)
        XCTAssertEqual(panelAim(pPolish.midX, pPolish.midY), .polishButton)
        XCTAssertTrue(HoldToTalk.Aim.polishButton.onButton)
        XCTAssertFalse(HoldToTalk.Aim.polishButton.cancels)
    }

    func testLetGoOnPolishPolishes() {
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 3, aim: .polishButton), .polish)
        XCTAssertEqual(HoldToTalk.outcome(holding: true, heldFor: 0.3, aim: .polishButton), .tooShort)
    }

    func testInsideTheSemicircleLettingGoSends() {
        XCTAssertEqual(panelAim(201, 830), .none, "where the finger went down")
        XCTAssertEqual(panelAim(201, 700), .none, "slid up 130, still in the semicircle")
        XCTAssertEqual(panelAim(60, 860), .none, "low on the left, still in it")
    }

    func testOutOfTheSemicircleAndOffTheButtonsCancels() {
        XCTAssertEqual(panelAim(201, 400), .slideCancel, "above the buttons")
        XCTAssertEqual(panelAim(10, 680), .slideCancel, "out past the semicircle's shoulder")
        // Started above it (the keyboard was up): a small move is not a cancel.
        XCTAssertEqual(panelAim(201, 470, from: CGPoint(x: 201, y: 500)), .none)
    }

    func testTheCoyoteRemembersPolish() {
        var c = HoldToTalk.AimCoyote()
        let t = Date()
        c.record(.polishButton, now: t)
        XCTAssertEqual(c.resolve(.none, now: t.addingTimeInterval(0.05)), .polishButton)
        XCTAssertEqual(c.resolve(.none, now: t.addingTimeInterval(0.5)), .none)
    }
}
