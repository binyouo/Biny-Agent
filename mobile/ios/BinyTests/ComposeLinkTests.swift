import XCTest
@testable import Biny

/// A reply's compose links open on the phone as on the desktop (Discord: Been).
final class ComposeLinkTests: XCTestCase {
    private func parse(_ s: String) -> ComposeLink? { URL(string: s).flatMap(ComposeLink.parse) }

    func testNewChatWithWordsStaged() throws {
        let c = try XCTUnwrap(parse("biny://compose?thread=new&text=%E7%A0%94%E7%A9%B6%20NVDA%0A%E7%AC%AC%E4%BA%8C%E8%A1%8C%20%26%20more"))
        XCTAssertEqual(c.target, .new)
        XCTAssertEqual(c.text, "研究 NVDA\n第二行 & more")
    }

    func testTargets() {
        XCTAssertEqual(parse("biny://compose?text=hi")?.target, .here)
        XCTAssertEqual(parse("biny://compose?thread=abc123&text=hi")?.target, .thread("abc123"))
        XCTAssertEqual(parse("biny://thread/new")?.target, .new)
        XCTAssertEqual(parse("biny://thread/new")?.text, "")
    }

    func testPlusIsASpaceAsOnTheDesktop() {
        XCTAssertEqual(parse("biny://compose?thread=new&text=a+b%2Bc")?.text, "a b+c")
    }

    func testOtherLinksAreNotCompose() {
        XCTAssertNil(parse("biny://thread/abc123"))
        XCTAssertNil(parse("biny://settings/general"))
        XCTAssertNil(parse("https://compose.example.com/?text=x"))
        XCTAssertNil(parse("biny://compose?text=" + String(repeating: "x", count: 4097)))
    }
}
