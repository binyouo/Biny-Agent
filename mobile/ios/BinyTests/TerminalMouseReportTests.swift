import XCTest
@testable import Biny

/// What the mirrored terminal lets up from the emulator: the mouse reports
/// the phone makes (a tap, a swipe's wheel), never the replies the Mac's
/// terminal gives itself.
final class TerminalMouseReportTests: XCTestCase {
    private func report(_ s: String) -> Bool { MirrorTerminalView.isMouseReport(ArraySlice(Array(s.utf8))) }

    func testMouseReportsGoUp() {
        XCTAssertTrue(report("\u{1b}[<64;10;5M"), "SGR wheel up")
        XCTAssertTrue(report("\u{1b}[<0;3;4m"), "SGR release")
        XCTAssertTrue(report("\u{1b}[M`*%"), "X10")
        XCTAssertTrue(report("\u{1b}[96;10;5M"), "urxvt")
    }

    func testRepliesStayHere() {
        XCTAssertFalse(report("\u{1b}[12;40R"), "cursor report")
        XCTAssertFalse(report("\u{1b}[?1;2c"), "device attributes")
        XCTAssertFalse(report("\u{1b}P>|SwiftTerm 1.20.0\u{1b}\\"), "XTVERSION")
        XCTAssertFalse(report("\u{1b}]11;rgb:0000/0000/0000\u{1b}\\"), "colour query")
        XCTAssertFalse(report("\u{1b}[0n"), "status report")
    }
}
