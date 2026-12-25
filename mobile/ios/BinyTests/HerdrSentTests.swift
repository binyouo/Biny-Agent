import XCTest
@testable import Biny

/// Files an agent sends with `biny send file|photo …`, read from its shell
/// calls as server-go's SentFiles (internal/herdr/sent_test.go) and the
/// desktop's hdcSentFiles do. `~/…` stays as written: the Mac expands it.
final class HerdrSentTests: XCTestCase {
    func testSentFilesMirrorsTheServer() {
        let cases: [(String, [String])] = [
            (#"biny send file "/tmp/a b.pdf" "cap""#, ["/tmp/a b.pdf"]),
            (#"biny send photo /tmp/x.png && biny send file '/tmp/y.zip'"#, ["/tmp/x.png", "/tmp/y.zip"]),
            (#"~/.local/bin/biny send file ~/Downloads/r.pdf"#, ["~/Downloads/r.pdf"]),
            (#"biny send file relative.pdf"#, []),
            (#"echo biny send file /tmp/a.pdf"#, []),
            (#"biny send text hello"#, []),
            (#"biny send file --chat c1 /tmp/a.pdf"#, ["/tmp/a.pdf"]),
        ]
        for (cmd, want) in cases {
            XCTAssertEqual(HerdrSent.files(command: cmd), want, cmd)
        }
    }

    func testCommandsAroundTheSend() {
        XCTAssertEqual(HerdrSent.files(command: "cd /x && biny send file \"/Users/me/out/报告 (v2).pdf\" \"the report\""), ["/Users/me/out/报告 (v2).pdf"])
        XCTAssertEqual(HerdrSent.files(command: "make pdf; biny send document /tmp/r.pdf\nbiny send video /tmp/v.mp4 | cat"), ["/tmp/r.pdf", "/tmp/v.mp4"])
        XCTAssertEqual(HerdrSent.files(command: "biny send file --text 'see this' /tmp/a\\ b.key"), ["/tmp/a b.key"])
        XCTAssertEqual(HerdrSent.files(command: "biny send file"), [])
        XCTAssertEqual(HerdrSent.files(command: "biny send file && ls /tmp"), [])
        XCTAssertEqual(HerdrSent.files(command: "xbiny send file /tmp/a.pdf"), [])
    }

    func testWidget() {
        XCTAssertEqual(HerdrSent.sends(command: "biny send widget \"/tmp/w/sales.html\" Q3 sales && biny send file /tmp/r.pdf"),
                       [HerdrSent.Sent(path: "/tmp/w/sales.html", widget: true, title: "Q3 sales"), HerdrSent.Sent(path: "/tmp/r.pdf")])
        XCTAssertEqual(HerdrSent.files(command: "biny send widget '/tmp/w/chart.html'"), ["/tmp/w/chart.html"])
    }

    func testShellWords() {
        XCTAssertEqual(HerdrSent.shellWords(#"a "b \"c\" \$d \e" 'f\g'"#), ["a", #"b "c" $d \e"#, #"f\g"#])
        XCTAssertEqual(HerdrSent.shellWords("a&&b||c;d|e&f\ng"), ["a", "&&", "b", "||", "c", ";", "d", "|", "e", "&", "f", ";", "g"])
        XCTAssertEqual(HerdrSent.shellWords("a\\\nb \\ c \"\" x\\"), ["ab", " c", "", "x\\"])
    }

    func testOnlyAFinishedSuccessfulShellCallCounts() {
        func tool(name: String = "Bash", done: Bool = true, isError: Bool = false) -> HerdrToolCall {
            HerdrToolCall(["id": "t1", "name": .string(name), "done": .bool(done), "is_error": .bool(isError),
                           "input": ["command": "biny send file /tmp/a.pdf"]])!
        }
        XCTAssertEqual(HerdrSent.files(tool()), ["/tmp/a.pdf"])
        XCTAssertEqual(HerdrSent.files(tool(done: false)), [])
        XCTAssertEqual(HerdrSent.files(tool(isError: true)), [])
        XCTAssertEqual(HerdrSent.files(tool(name: "Read")), [])
    }

    func testRouteKeepsTheWholePath() throws {
        let url = HerdrSent.url(pane: "p1", path: "~/out/C++ & co=1.pdf")
        XCTAssertTrue(url.hasPrefix("/api/herdr/sent?"), url)
        XCTAssertFalse(url.contains("+"), url)
        let items = try XCTUnwrap(URLComponents(string: url)?.queryItems)
        XCTAssertEqual(items.first { $0.name == "pane" }?.value, "p1")
        XCTAssertEqual(items.first { $0.name == "path" }?.value, "~/out/C++ & co=1.pdf")
        XCTAssertEqual(HerdrSent.name("/Users/me/out/报告.pdf"), "报告.pdf")
        XCTAssertEqual(HerdrSent.name(#"C:\Users\me\r.pdf"#), "r.pdf")
    }
}
