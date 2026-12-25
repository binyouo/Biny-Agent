import XCTest
@testable import Biny

/// Image paths in agent text, shown as the pictures they name.
final class HerdrMediaTests: XCTestCase {
    func testFindsAPathAfterCJKPunctuationAndStopsAtIt() {
        XCTAssertEqual(HerdrMedia.imagePaths(in: "- 全开：/private/tmp/a-b/wide-top.png\n- 半开：/tmp/book.png。"), ["/private/tmp/a-b/wide-top.png", "/tmp/book.png"])
        XCTAssertEqual(HerdrMedia.imagePaths(in: "截图在 `/tmp/a.png`，和 ~/Desktop/b.JPG"), ["/tmp/a.png", "~/Desktop/b.JPG"])
        XCTAssertEqual(HerdrMedia.imagePaths(in: "(/tmp/x.webp)"), ["/tmp/x.webp"])
    }

    func testLeavesURLsWordsAndOtherFilesAlone() {
        XCTAssertEqual(HerdrMedia.imagePaths(in: "https://example.com/a.png and src/b.png and /tmp/a.png.bak and /tmp/notes.txt"), [])
    }

    /// The quick check before the pattern lets every extension through, in any case.
    func testEveryExtensionInAnyCase() {
        for ext in ["png", "JPG", "Jpeg", "gif", "WEBP", "heic"] {
            XCTAssertEqual(HerdrMedia.imagePaths(in: "see /tmp/a.\(ext)"), ["/tmp/a.\(ext)"], ext)
        }
        XCTAssertEqual(HerdrMedia.imagePaths(in: "rg -n \"step 1\" src/ and a.pn"), [])
        XCTAssertEqual(HerdrMedia.imagePaths(in: "/tmp/a."), [])
    }
}
