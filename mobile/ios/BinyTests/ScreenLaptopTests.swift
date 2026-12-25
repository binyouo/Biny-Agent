import XCTest
@testable import Biny

/// The laptop layout of the computer screen (iPhone Duo half folded): when
/// it comes on, where the page is cut, and what the keys send.
final class ScreenLaptopTests: XCTestCase {
    private let portrait = CGSize(width: 669, height: 951)
    private let across = CGRect(x: 0, y: 440, width: 669, height: 30)
    private let down = CGRect(x: 320, y: 0, width: 30, height: 951)

    func testHalfOpenWithHingeAcrossIsTheLaptop() {
        XCTAssertTrue(ScreenLaptopPosture.isLaptop(hinge: .partiallyOpen, divisions: [across], size: portrait))
    }

    func testHingeRunningDownIsTheBookNotTheLaptop() {
        XCTAssertFalse(ScreenLaptopPosture.isLaptop(hinge: .partiallyOpen, divisions: [down], size: portrait))
    }

    func testFlatClosedOrNoHingeIsNotTheLaptop() {
        for hinge: ScreenLaptopPosture.Hinge? in [.fullyOpen, .closed, .unknown, nil] {
            XCTAssertFalse(ScreenLaptopPosture.isLaptop(hinge: hinge, divisions: [across], size: portrait), "\(String(describing: hinge))")
        }
    }

    func testWithoutARegionTheScreensShapeSaysWhichWayTheHingeRuns() {
        XCTAssertTrue(ScreenLaptopPosture.isLaptop(hinge: .partiallyOpen, divisions: [], size: portrait))
        XCTAssertFalse(ScreenLaptopPosture.isLaptop(hinge: .partiallyOpen, divisions: [],
                                                    size: CGSize(width: 951, height: 669)))
    }

    func testSplitLeavesTheHingeEmpty() {
        let s = ScreenLaptopSplit.make(height: 951, divisions: [across], middle: nil)
        XCTAssertEqual(s, ScreenLaptopSplit(top: 440, gap: 30, bottom: 481))
    }

    func testSplitWithoutAHingeCutsAtTheScreensMiddle() {
        let s = ScreenLaptopSplit.make(height: 900, divisions: [], middle: 430)
        XCTAssertEqual(s.top + s.gap + s.bottom, 900)
        XCTAssertEqual(s.top + s.gap / 2, 430, accuracy: 1)
        // A vertical region (not a laptop hinge) is no cut either.
        XCTAssertEqual(ScreenLaptopSplit.make(height: 900, divisions: [down], middle: 430), s)
        // A middle far off (a short page) still leaves both halves room.
        XCTAssertGreaterThanOrEqual(ScreenLaptopSplit.make(height: 900, divisions: [], middle: 50).top, 900 * 0.3 - ScreenLaptopSplit.seam)
    }

    func testEveryRowIsAsWideAsTheKeyboard() {
        for row in ScreenLaptopKeys.rows(function: true, mac: true) + [ScreenLaptopKeys.functionPlain, ScreenLaptopKeys.home] {
            XCTAssertEqual(ScreenLaptopKeys.units(row), ScreenLaptopKeys.rowUnits, accuracy: 0.0001, "\(row.map(\.id))")
        }
    }

    func testKeyIDsAreUnique() {
        let ids = ScreenLaptopKeys.rows(function: true, mac: true).flatMap { $0.map(\.id) }
            + [ScreenLaptopKeys.left, ScreenLaptopKeys.up, ScreenLaptopKeys.down, ScreenLaptopKeys.right].map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    private func key(_ id: String) -> ScreenLaptopKey {
        let all = ScreenLaptopKeys.rows.flatMap { $0 }
            + [ScreenLaptopKeys.left, ScreenLaptopKeys.up, ScreenLaptopKeys.down, ScreenLaptopKeys.right]
        return all.first { $0.id == id }!
    }

    func testKeysSendTheHelpersNames() {
        XCTAssertEqual(key("q").name(fn: false), "q")
        XCTAssertEqual(key("1").name(fn: false), "1")
        XCTAssertEqual(key("esc").name(fn: false), "Escape")
        XCTAssertEqual(key("tab").name(fn: false), "Tab")
        XCTAssertEqual(key("return").name(fn: false), "Enter")
        XCTAssertEqual(key("backspace").name(fn: false), "Backspace")
        XCTAssertEqual(key("space").name(fn: false), "space")
        XCTAssertEqual(key("up").name(fn: false), "up")
        XCTAssertNil(key("shift").name(fn: false))
        XCTAssertNil(key("cmd.r").name(fn: false))
        XCTAssertNil(key("fn").name(fn: false))
    }

    func testFnTurnsTheNumberRowIntoFunctionKeys() {
        let fs = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "="].map { key($0).name(fn: true) }
        XCTAssertEqual(fs, (1...12).map { "f\($0)" })
        XCTAssertEqual(key("1").caption(fn: true, shift: false), "F1")
        XCTAssertEqual(key("backspace").name(fn: true), "forwarddelete")
        XCTAssertEqual(key("left").name(fn: true), "home")
        XCTAssertEqual(key("right").name(fn: true), "end")
        XCTAssertEqual(key("up").name(fn: true), "pageup")
        XCTAssertEqual(key("down").name(fn: true), "pagedown")
        // The arrows read what they send with fn, the delete key keeps a symbol.
        XCTAssertNil(key("left").glyph(fn: true))
        XCTAssertEqual(key("left").caption(fn: true, shift: false), "home")
        XCTAssertEqual(key("left").glyph(fn: false), "arrowtriangle.left.fill")
        XCTAssertEqual(key("backspace").glyph(fn: true), "delete.right")
        // Letters do not change.
        XCTAssertEqual(key("q").name(fn: true), "q")
    }

    func testShiftShowsTheShiftedCharacterAndSendsShiftKey() {
        XCTAssertEqual(key("1").caption(fn: false, shift: false), "1")
        XCTAssertEqual(key("1").caption(fn: false, shift: true), "!")
        XCTAssertEqual(key("'").caption(fn: false, shift: true), "\"")
        XCTAssertEqual(key("q").caption(fn: false, shift: false), "Q")
        // The bar's modifiers join the key as the hardware keyboard's do.
        XCTAssertEqual(RemoteKeyMap.join(key("1").name(fn: false)!, adding: [.shift]), "shift+1")
        XCTAssertEqual(RemoteKeyMap.join(key("left").name(fn: false)!, adding: [.cmd, .shift]), "cmd+shift+left")
    }

    func testModifiersLatchLikeTheBar() {
        var m = ScreenModifiers()
        m.tap(.shift)
        XCTAssertEqual(m.hold(.shift), .once)
        m.consume()
        XCTAssertNil(m.hold(.shift))
        m.tap(.cmd); m.tap(.cmd)
        m.consume()
        XCTAssertEqual(m.hold(.cmd), .locked)
    }

    func testDuoHalfGetsTheWholeDeck() {
        let m = ScreenLaptopMetrics(size: CGSize(width: 669, height: 450))
        XCTAssertTrue(m.function)
        XCTAssertGreaterThan(m.strip, 0)
        XCTAssertGreaterThan(m.dock, 0)
        XCTAssertGreaterThanOrEqual(m.keyHeight, 30)
        XCTAssertLessThan(m.functionHeight, m.keyHeight)
        XCTAssertEqual(m.width(ScreenLaptopKeys.rowUnits), m.keyboardWidth, accuracy: 0.01)
        XCTAssertLessThanOrEqual(m.keysHeight, m.area.height + 0.01)
        let used = m.top + m.strip + m.gap + m.area.height + m.gap + m.dock
        XCTAssertLessThanOrEqual(used, 450)
    }

    func testShortHalfKeepsOnlyTheKeys() {
        let m = ScreenLaptopMetrics(size: CGSize(width: 852, height: 170))
        XCTAssertFalse(m.function)
        XCTAssertEqual(m.strip, 0)
        XCTAssertEqual(m.dock, 0)
        XCTAssertLessThanOrEqual(m.top + m.keysHeight, 170)
        XCTAssertGreaterThanOrEqual(m.keyHeight, 26)
    }

    func testDeckZoomKeepsThePointerAndTheEdges() {
        let room = CGSize(width: 600, height: 400)
        let aspect: CGFloat = 16.0 / 10
        // About the middle: the box fills the room, the picture centred.
        let z = ScreenDeckZoom.zoom(PageZoom(), to: 2, about: CGPoint(x: 0.5, y: 0.5), aspect: aspect, room: room)
        XCTAssertEqual(z.scale, 2)
        let l = ScreenStage.layout(aspect, room: room, steady: room, scale: 2)
        XCTAssertEqual(z.offset.width, (l.viewport.width - l.fit.width * 2) / 2, accuracy: 0.5)
        // About a corner: clamped, never past the picture's edge.
        let c = ScreenDeckZoom.zoom(PageZoom(), to: 3, about: CGPoint(x: 0, y: 0), aspect: aspect, room: room)
        XCTAssertEqual(c.offset.width, 0, accuracy: 0.01)
        XCTAssertEqual(c.offset.height, 0, accuracy: 0.01)
        // Barely zoomed is 1×.
        XCTAssertEqual(ScreenDeckZoom.zoom(z, to: 1.01, about: .zero, aspect: aspect, room: room), PageZoom())
        XCTAssertEqual(ScreenDeckZoom.zoom(z, to: 9, about: .zero, aspect: aspect, room: room).scale, PageTouchSurface.maxScale)
    }

    func testDockShowsOneWindowPerApp() {
        func w(_ id: Int, _ app: String) -> ScreenWindowChoice? {
            ScreenWindowChoice(decoding: .object(["id": .number(Double(id)), "app": .string(app), "bundleId": .string("b." + app)]))
        }
        let all = [w(1, "Safari"), w(2, "Safari"), w(3, "Mail"), w(4, "Notes")].compactMap { $0 }
        XCTAssertEqual(ScreenLaptopDeck.apps(all, count: 2).map(\.id), [1, 3])
        XCTAssertEqual(ScreenLaptopDeck.apps(all, count: 9).map(\.id), [1, 3, 4])
    }

    func testDockMagnifiesUnderTheFingerAndSpreadsWithoutOverlap() {
        typealias D = ScreenDockApps
        let icon: CGFloat = 28
        // No finger, or not magnified: all at their size.
        XCTAssertEqual(D.scales(count: 4, icon: icon, finger: nil, magnify: 1), [1, 1, 1, 1])
        XCTAssertEqual(D.scales(count: 4, icon: icon, finger: D.center(1, icon: icon), magnify: 0), [1, 1, 1, 1])
        // On the second icon: it is the biggest, its neighbours less, falling off.
        let s = D.scales(count: 5, icon: icon, finger: D.center(1, icon: icon), magnify: 1)
        XCTAssertEqual(s[1], D.peak, accuracy: 0.001)
        XCTAssertEqual(s[0], s[2], accuracy: 0.001)
        XCTAssertGreaterThan(s[2], s[3])
        XCTAssertGreaterThanOrEqual(s[3], s[4])
        XCTAssertEqual(s[4], 1, accuracy: 0.001)
        // Past the end, the end icon stays the big one.
        XCTAssertEqual(D.scales(count: 3, icon: icon, finger: -40, magnify: 1)[0], D.peak, accuracy: 0.001)
        // Spread: grown, neighbouring icons only touch, never overlap.
        let dx = D.shifts(s, icon: icon)
        for i in 1..<s.count {
            let rightOfLast = D.center(i - 1, icon: icon) + dx[i - 1] + icon * s[i - 1] / 2
            let leftOfThis = D.center(i, icon: icon) + dx[i] - icon * s[i] / 2
            XCTAssertGreaterThanOrEqual(leftOfThis - rightOfLast, D.gap - 0.001, "icons \(i - 1) and \(i) overlap")
        }
        // The leading end stays put (the zoom button is beside it).
        let first = D.shifts(D.scales(count: 3, icon: icon, finger: 0, magnify: 1), icon: icon)
        XCTAssertEqual(D.center(0, icon: icon) + first[0] - icon * D.peak / 2, D.pad, accuracy: 0.001)
        // The nearest icon is picked; past the ends, the end ones.
        XCTAssertEqual(D.pick(count: 5, icon: icon, x: D.center(3, icon: icon) + 10), 3)
        XCTAssertEqual(D.pick(count: 5, icon: icon, x: -100), 0)
        XCTAssertEqual(D.pick(count: 5, icon: icon, x: 900), 4)
    }

    func testWideHalfCapsTheKeyboard() {
        let m = ScreenLaptopMetrics(size: CGSize(width: 1366, height: 500))
        XCTAssertLessThanOrEqual(m.keyboardWidth, ScreenLaptopKeys.rowUnits * 72)
    }

    func testTheHingeAngleSaysHowFarIntoTheLaptop() {
        typealias P = ScreenLaptopPosture
        XCTAssertEqual(P.progress(angle: 180), 0)
        XCTAssertEqual(P.progress(angle: P.flatAngle), 0)
        XCTAssertEqual(P.progress(angle: P.lidAngle), 1)
        XCTAssertEqual(P.progress(angle: 90), 1)
        XCTAssertEqual(P.progress(angle: (P.flatAngle + P.lidAngle) / 2), 0.5, accuracy: 1e-9)
    }

    func testWithTheAngleKnownTheLaptopHoldsAcrossAHandRestingPartWay() {
        typealias P = ScreenLaptopPosture
        let across = [CGRect(x: 0, y: 470, width: 400, height: 10)]
        let size = CGSize(width: 400, height: 950)
        // On the way in: not yet below half, yes past it.
        XCTAssertFalse(P.isLaptop(hinge: .partiallyOpen, divisions: across, size: size, progress: 0.4, was: false))
        XCTAssertTrue(P.isLaptop(hinge: .partiallyOpen, divisions: across, size: size, progress: 0.6, was: false))
        // Already the laptop: a lid eased back to 0.4 still is; most of the way down is not.
        XCTAssertTrue(P.isLaptop(hinge: .partiallyOpen, divisions: across, size: size, progress: 0.4, was: true))
        XCTAssertFalse(P.isLaptop(hinge: .partiallyOpen, divisions: across, size: size, progress: 0.2, was: true))
    }

    func testTheInverseCurveFindsWhenTheKeysLight() {
        let c = ScreenLaptopMotion.move
        for y in [0.1, 0.35, 0.5, 0.8] {
            XCTAssertEqual(c.value(at: c.time(at: y)), y, accuracy: 1e-4)
        }
    }

    func testTheDockSeesWhetherTheAppCameWhereThePhoneLooks() {
        func w(_ focused: Bool, _ display: Int?) -> ScreenWindowChoice {
            var o: [String: JSONValue] = ["id": .number(7), "app": .string("Safari"), "focused": .bool(focused)]
            if let display { o["displayId"] = .number(Double(display)) }
            return ScreenWindowChoice(decoding: .object(o))!
        }
        // The Mac's own display shown: in front is enough.
        XCTAssertTrue(ScreenLiveModel.dockLanded(w(true, 1), phoneDisplay: nil))
        XCTAssertFalse(ScreenLiveModel.dockLanded(w(false, 1), phoneDisplay: nil))
        // The phone's own display shown: in front, and on it.
        XCTAssertTrue(ScreenLiveModel.dockLanded(w(true, 323), phoneDisplay: 323))
        XCTAssertFalse(ScreenLiveModel.dockLanded(w(true, 1), phoneDisplay: 323))
        XCTAssertTrue(ScreenLiveModel.dockLanded(w(true, nil), phoneDisplay: 323))
        XCTAssertTrue(ScreenLiveModel.dockMiss(app: "Safari", supported: true).contains("Safari"))
        // An old Biny: the ask itself is what's missing, whichever app.
        XCTAssertFalse(ScreenLiveModel.dockMiss(app: "Safari", supported: false).contains("Safari"))
    }
}
