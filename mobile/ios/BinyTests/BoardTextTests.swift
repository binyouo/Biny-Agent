import XCTest
@testable import Biny

/// A card's Markdown in a board row (X: @JonahFu): its words on one line,
/// rule for rule as the Mac's bdPlain and Android's BoardText.plain.
final class BoardTextTests: XCTestCase {
    func testPlain() {
        let cases: [(String, String)] = [
            ("## Steps\n\n- Open **Settings**\n- [ ] Click [the docs](https://x.dev/d)", "Steps Open Settings Click the docs"),
            ("Run:\n```sh\npnpm test\n```\nthen `go vet`", "Run: pnpm test then go vet"),
            ("<!-- template: describe the bug -->\n> quoted *note* and ~~old~~ __new__\n\n---\n1. one", "quoted note and old new one"),
            ("![shot](https://x.dev/a.png) snake_case_name stays", "snake_case_name stays"),
            ("plain text", "plain text"),
        ]
        for (input, want) in cases {
            XCTAssertEqual(BoardText.plain(input), want, input)
        }
    }
}
