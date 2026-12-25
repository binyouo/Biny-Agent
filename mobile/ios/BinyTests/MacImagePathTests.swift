import XCTest
@testable import Biny

/// Images in a reply that live on the Mac (`![](/Users/…/x.png)`) load
/// through the backend's host-file route instead of drawing a grey box.
final class MacImagePathTests: XCTestCase {
    private func path(_ src: String) -> String? { BinyAPI.backendImagePath(for: src) }

    func testAbsolutePathGoesThroughHostFileRoute() {
        XCTAssertEqual(path("/Users/me/outputs/meta-skills-current.png"),
                       "/api/files-abs-binary?path=/Users/me/outputs/meta-skills-current.png")
    }

    func testMarkdownURLIsDecodedThenReencodedForTheQuery() {
        // MarkdownUI hands the src over as a URL: spaces and CJK arrive encoded.
        let src = URL(string: "/Users/me/my outputs/图 1&2.png")!.absoluteString
        XCTAssertEqual(BinyAPI.macFilePath(of: src), "/Users/me/my outputs/图 1&2.png")
        let p = path(src)!
        XCTAssertTrue(p.hasPrefix("/api/files-abs-binary?path="))
        let query = URLComponents(string: p)!.queryItems!
        XCTAssertEqual(query, [URLQueryItem(name: "path", value: "/Users/me/my outputs/图 1&2.png")])
    }

    func testFileURLs() {
        XCTAssertEqual(BinyAPI.macFilePath(of: "file:///Users/me/a%20b.png"), "/Users/me/a b.png")
        XCTAssertEqual(BinyAPI.macFilePath(of: "file://localhost/Users/me/a.png"), "/Users/me/a.png")
        XCTAssertEqual(BinyAPI.macFilePath(of: "file:///C:/Work/a.png"), "C:/Work/a.png")
        XCTAssertEqual(path("file:///Users/me/a.png"), "/api/files-abs-binary?path=/Users/me/a.png")
    }

    func testWindowsDrivePaths() {
        XCTAssertEqual(BinyAPI.macFilePath(of: "C:/Work/a.png"), "C:/Work/a.png")
        XCTAssertEqual(BinyAPI.macFilePath(of: "C:%5CWork%5Ca.png"), "C:\\Work\\a.png")
    }

    func testBackendRoutesAndRemoteURLsKeepTheirOldPaths() {
        XCTAssertEqual(path("/api/gallery/cache/x.png"), "/api/gallery/cache/x.png")
        XCTAssertEqual(path("http://localhost:23001/api/gallery/cache/x.png?v=2"), "/api/gallery/cache/x.png?v=2")
        XCTAssertNil(path("https://example.com/x.png"))
        XCTAssertNil(path("//cdn.example.com/x.png"))
        XCTAssertNil(path("cat.png"))
        XCTAssertNil(BinyAPI.macFilePath(of: "/api/gallery/cache/x.png"))
    }
}
