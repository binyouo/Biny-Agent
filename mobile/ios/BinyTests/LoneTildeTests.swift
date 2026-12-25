import XCTest
@testable import Biny

/// Select Text shows a message's tildes as typed: a lone `~` is not
/// strikethrough syntax there (after T3Code #35859).
@MainActor
final class LoneTildeTests: XCTestCase {
    func testHomePathsKeepTheirTildes() {
        let s = "Install as ~/a/x, then read (~/a/guide.md)."
        XCTAssertEqual(SelectableText.styled(s).string, s)
    }

    func testDoubleTildesAndCodeAreLeftAlone() {
        XCTAssertEqual(SelectableText.keepLoneTildes("~~gone~~"), "~~gone~~")
        XCTAssertEqual(SelectableText.keepLoneTildes("`~/a` and ~b"), "`~/a` and \\~b")
        XCTAssertEqual(SelectableText.keepLoneTildes("already \\~ escaped"), "already \\~ escaped")
        XCTAssertEqual(SelectableText.styled("run `cd ~/a` now").string, "run cd ~/a now")
    }
}

/// A URL typed into a message is a link in its bubble (after T3Code #36966).
@MainActor
final class UserLinkTests: XCTestCase {
    func testWebLinksAreLinked() {
        let s = "see https://biny.online/docs, or biny.online, not ~/a.txt"
        let a = MentionTextLinks.linked(s)
        let links = a.runs.compactMap { run in run.link.map { ($0.absoluteString, String(a[run.range].characters)) } }
        XCTAssertEqual(links.first?.0, "https://biny.online/docs")
        XCTAssertEqual(links.first?.1, "https://biny.online/docs")
        XCTAssertEqual(String(a.characters), s)
        XCTAssertNil(MentionTextLinks.linked("no links here").runs.first?.link)
    }
}
