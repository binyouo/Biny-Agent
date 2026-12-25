import CryptoKit
import XCTest
@testable import Biny

/// Strict order (`so: 1`): a frame lost on the way, as a Mac relay link that
/// dropped and resumed may lose one, fails the next frame instead of going
/// unnoticed. electron/server-go relaye2e pins the same rule.
final class AeadStreamOrderTests: XCTestCase {
    func testOpenInOrderFailsAfterALostFrame() throws {
        let key = SymmetricKey(size: .bits256)
        var tx = AeadStream(key: key)
        var rx = AeadStream(key: key)
        let a = try tx.seal(Data("a".utf8))
        _ = try tx.seal(Data("lost".utf8))
        let c = try tx.seal(Data("c".utf8))
        XCTAssertEqual(try rx.openInOrder(a), Data("a".utf8))
        XCTAssertThrowsError(try rx.openInOrder(c)) { error in
            XCTAssertTrue("\(error)".contains("expected #1, got #2"), "\(error)")
        }
        // Plain open still takes any frame, as with a Mac without strict order.
        XCTAssertEqual(try rx.open(c), Data("c".utf8))
    }

    func testOpenInOrderTakesFramesInSequence() throws {
        let key = SymmetricKey(size: .bits256)
        var tx = AeadStream(key: key)
        var rx = AeadStream(key: key)
        for i in 0..<5 {
            XCTAssertEqual(try rx.openInOrder(try tx.seal(Data([UInt8(i)]))), Data([UInt8(i)]))
        }
        // A replayed frame is dropped (nil), not a failure: the relay must
        // not get a kill switch out of it (yetone/alma-relay#2).
        let again = try tx.seal(Data("x".utf8))
        XCTAssertEqual(try rx.openInOrder(again), Data("x".utf8))
        XCTAssertNil(try rx.openInOrder(again))
        let next = try tx.seal(Data("y".utf8))
        XCTAssertEqual(try rx.openInOrder(next), Data("y".utf8))
    }
}

/// The replay window (yetone/alma-relay#2): a frame the relay sends again,
/// or one older than the window, is dropped; reordering inside the window
/// and gaps go through.
final class AeadStreamReplayWindowTests: XCTestCase {
    func testWindow() throws {
        let key = SymmetricKey(size: .bits256)
        var tx = AeadStream(key: key)
        var rx = AeadStream(key: key)
        let size = Int(ReplayWindow.size)
        var sealed: [Data] = []
        for i in 0..<(size + 10) { sealed.append(try tx.seal(Data([UInt8(i & 0xff), UInt8(i >> 8)]))) }
        func open(_ i: Int) throws -> Bool {
            guard let pt = try rx.open(sealed[i]) else { return false }
            XCTAssertEqual(pt, Data([UInt8(i & 0xff), UInt8(i >> 8)]))
            return true
        }
        for i in 0..<3 { XCTAssertTrue(try open(i), "in order \(i)") }
        XCTAssertFalse(try open(1), "duplicate")
        XCTAssertTrue(try open(5), "5 before 4")
        XCTAssertTrue(try open(4), "4 after 5")
        XCTAssertFalse(try open(4), "4 again")
        XCTAssertFalse(try open(5), "5 again")
        XCTAssertTrue(try open(size + 2), "a gap")
        XCTAssertTrue(try open(3), "late, still inside the window")
        XCTAssertFalse(try open(2), "more than a window old")
        // A forged frame neither passes nor moves the window.
        var forged = sealed[size + 9]
        forged[forged.endIndex - 1] ^= 1
        XCTAssertThrowsError(try rx.open(forged))
        XCTAssertTrue(try open(size + 9), "the real frame after a forged copy")
        XCTAssertThrowsError(try rx.open(sealed[0].prefix(27)))
    }
}
