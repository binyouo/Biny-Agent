@testable import Biny
import XCTest

/// A link in a message to a file on the computer opens in the file
/// preview (Discord: TheSiren); the cases match the desktop's
/// mxFileLinkPath for absolute paths and file:// URLs.
final class FileLinkTests: XCTestCase {
    func testFileLinks() {
        let cases: [String: String?] = [
            "/Users/me/notes/plan.md": "/Users/me/notes/plan.md",
            "/Users/me/notes/plan.md#L12": "/Users/me/notes/plan.md",
            "file:///Users/me/README.md#L7": "/Users/me/README.md",
            "file:///Users/me/%E8%AE%A1%E5%88%92%20v2.md": "/Users/me/计划 v2.md",
            "/Users/me/My%20Notes.md": "/Users/me/My Notes.md",
            "file:///C:/work/a.md": "C:/work/a.md",
            "/Users/me/sessions": nil, // a folder
            "https://example.com/a.md": nil,
            "biny://thread/abc": nil,
            "mailto:a@b.c": nil,
            "/api/gallery/cache/x.mp4": nil,
        ]
        for (link, want) in cases {
            let url = URL(string: link)!
            XCTAssertEqual(FileLink.path(url), want, link)
        }
    }

    func testVideoNames() {
        XCTAssertTrue(ChatFilePart.isVideoName("clip.MP4"))
        XCTAssertTrue(ChatFilePart.isVideoName("a.mov"))
        XCTAssertFalse(ChatFilePart.isVideoName("a.webm"))
        XCTAssertFalse(ChatFilePart.isVideoName("plan.md"))
    }
}
