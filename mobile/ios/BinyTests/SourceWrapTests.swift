import XCTest
@testable import Biny

/// The file preview wraps a long line at the phone's width instead of making
/// the page scroll sideways (X: @LinChristi58144). Same rules as Android's
/// SourceWrapTest.
final class SourceWrapTests: XCTestCase {
    private func rows(_ s: String, _ columns: CGFloat, wide: CGFloat = 2) -> [String] {
        let chars = Array(s)
        var start = 0
        return SourceWrap.rows(chars, columns: columns, wide: wide).map { n in
            defer { start += n }
            return String(chars[start..<start + n])
        }
    }

    func testShortAndEmptyLinesAreOneRow() {
        XCTAssertEqual(rows("abc", 10), ["abc"])
        XCTAssertEqual(rows("", 10), [""])
    }

    func testLongLinesBreakAtASpaceNearTheEnd() {
        XCTAssertEqual(rows("2026-12-04 23:00:12 [INFO] ok", 12), ["2026-12-04 ", "23:00:12 ", "[INFO] ok"])
        XCTAssertEqual(rows("abcdefghijklmnopqr", 8), ["abcdefgh", "ijklmnop", "qr"])
    }

    func testWideCharactersTakeTwoColumns() {
        let line = "这是一段很长的中文会议纪要没有手动换行"
        let r = rows(line, 10)
        XCTAssertTrue(r.allSatisfy { $0.count <= 5 })
        XCTAssertEqual(r.joined(), line)
        XCTAssertEqual(rows("这是一段很长的中文会", 9, wide: 1.7), ["这是一段很", "长的中文会"])
    }

    func testASpaceAtTheBreakEndsTheRowInsteadOfStartingTheNext() {
        XCTAssertEqual(rows("controlled remotely", 10), ["controlled ", "remotely"])
    }

    func testARowNeverStartsWithAClosingMark() {
        XCTAssertEqual(rows("一二三四，五", 8), ["一二三", "四，五"])
        XCTAssertEqual(rows("abcd) e", 4), ["abc", "d) e"])
    }

    func testEmojiAreWholeCharacters() {
        XCTAssertEqual(rows("ab😀😀😀😀", 4), ["ab😀", "😀😀", "😀"])
    }
}
