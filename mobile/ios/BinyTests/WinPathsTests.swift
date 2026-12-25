import XCTest
@testable import Biny

/// A Windows path keeps the backslash before a punctuation mark: it read
/// C:\Users\Administrator.config (yetone/alma-releases#959). Escapes
/// outside a path still escape. Mirrors the desktop winpath_test.go.
final class WinPathsTests: XCTestCase {
    private func text(_ md: String) throws -> String {
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return String(try AttributedString(markdown: WinPaths.protect(md), options: opts).characters)
    }

    func testPathsKeepTheirBackslashes() throws {
        for p in [
            #"C:\Users\Administrator\.config\biny"#,
            #"路径C:\用户\.config\x"#,
            ##"D:\_build\#1\[a]"##,
            #"\\server\share\.git"#,
            #".\scripts\.env"#,
            #"..\up\.env"#,
            #"~\.biny"#,
            #"%APPDATA%\.biny\x"#,
        ] { XCTAssertEqual(try text(p), p) }
        XCTAssertEqual(try text(#"**C:\Users\me\.ssh**"#), #"C:\Users\me\.ssh"#)
        let line = #"read it as "C:\Users\Administrator\.config\biny\skills\doc-read/templates/viewer.html"."#
        XCTAssertEqual(try text(line), line)
    }

    func testEscapesOutsidePathsStillEscape() throws {
        XCTAssertEqual(try text(#"snake\_case\_name"#), "snake_case_name")
        XCTAssertEqual(try text(#"\*not bold\*"#), "*not bold*")
        XCTAssertEqual(try text(#"C:\ then \*x\*"#), #"C:\ then *x*"#)
        XCTAssertEqual(try text(#"abc:\*x\*"#), "abc:*x*")
        XCTAssertEqual(try text(#"a \\ b"#), #"a \ b"#)
        XCTAssertEqual(try text(#"100%\*"#), "100%*")
    }

    func testCodeIsLeftAlone() {
        let src = "see `C:\\a\\.b`\n```\nC:\\a\\.b\n```"
        XCTAssertEqual(WinPaths.protect(src), src)
        XCTAssertEqual(WinPaths.protect("plain text"), "plain text")
    }
}
