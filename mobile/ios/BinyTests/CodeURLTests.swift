@testable import Biny
import XCTest

/// The same cases as the desktop's codeurl_test.go and Android's
/// CodeUrlTest.kt: the three must agree on what code opens.
final class CodeURLTests: XCTestCase {
    func testWholeCodeOnly() {
        let cases: [String: String?] = [
            "http://10.0.0.111:8788/": "http://10.0.0.111:8788/",
            "http://my.local:8788/": "http://my.local:8788/",
            "https://example.com/a?b=1#c": "https://example.com/a?b=1#c",
            " http://localhost:3000 ": "http://localhost:3000",
            "my.local:8788": "http://my.local:8788",
            "my.local:8788/api?x=1": "http://my.local:8788/api?x=1",
            "localhost:3000": "http://localhost:3000",
            "LOCALHOST:3000": "http://LOCALHOST:3000",
            "127.0.0.1:5173": "http://127.0.0.1:5173",
            "10.0.0.111:8788": "http://10.0.0.111:8788",
            "10.36.64.187:9090": "http://10.36.64.187:9090",
            "[::1]:8080": "http://[::1]:8080",
            "nas.home.arpa:5000": "http://nas.home.arpa:5000",
            "router.lan:80": "http://router.lan:80",
            "api.internal:8443/health": "http://api.internal:8443/health",
            "app.localhost:3000": "http://app.localhost:3000",
            "curl http://x": nil,
            "~/path/to/file": nil,
            "app.py:3": nil,
            "main.rs:12:4": nil,
            "src/app.ts:10": nil,
            "example.com:8080": nil,
            "0.0.0.0:8788": nil,
            "*:8788": nil,
            "localhost": nil,
            "localhost:0": nil,
            "localhost:70000": nil,
            "999.1.1.1:80": nil,
            "my.local": nil,
            "my.local:8788 and more": nil,
            "http://": nil,
            "ftp://my.local/": nil,
            "PID 71516": nil,
            "http://my.local:8788/\nnext": nil,
        ]
        for (code, want) in cases {
            XCTAssertEqual(CodeURL.url(code)?.absoluteString, want, code)
        }
    }

    func testOutputWords() {
        let text = "Serving on http://localhost:3000/ (LAN: my.local:8788, 10.0.0.111:8788).\nbind 0.0.0.0:8788 *:8788 app.py:3 \"http://x.test/a\""
        let got = CodeURL.words(in: text).map { "\(text[$0.range]) → \($0.url.absoluteString)" }
        XCTAssertEqual(got, [
            "http://localhost:3000/ → http://localhost:3000/",
            "my.local:8788 → http://my.local:8788",
            "10.0.0.111:8788 → http://10.0.0.111:8788",
            "http://x.test/a → http://x.test/a",
        ])
        XCTAssertTrue(CodeURL.words(in: "no addresses here").isEmpty)
    }

    @MainActor func testMarkdownSpans() {
        let md = "Open `my.local:8788` or `http://10.0.0.111:8788/`; not `curl http://x` or ``app.py:3``, and [`localhost:3000`](http://localhost:3000) is already a link."
        XCTAssertEqual(CodeURL.linkCode(md),
                       "Open [`my.local:8788`](<http://my.local:8788>) or [`http://10.0.0.111:8788/`](<http://10.0.0.111:8788/>); not `curl http://x` or ``app.py:3``, and [`localhost:3000`](http://localhost:3000) is already a link.")
        XCTAssertTrue(CodeURL.isMade(URL(string: "http://my.local:8788")!))
        XCTAssertEqual(CodeURL.linkCode("no code here: none"), "no code here: none")
        // A block with a link isn't selectable, or the link wouldn't open.
        XCTAssertTrue(MarkdownCache.hasLink("open `my.local:8788`"))
        XCTAssertTrue(MarkdownCache.hasLink("see https://x.test"))
        XCTAssertFalse(MarkdownCache.hasLink("run `curl http` and `app.py:3`"))
        // The favicon marks leave the destination alone (one written into
        // it broke the link: accent colour, and a tap opened nothing).
        XCTAssertEqual(WebLinks.decorate(CodeURL.linkCode("Open `http://10.0.0.111:8788/` now")),
                       "Open [`http://10.0.0.111:8788/`](<http://10.0.0.111:8788/>) now")
    }
}
